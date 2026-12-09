import type Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import type { BundleBlock, ContextBundle, MixPart } from "../shared/types.js";
import { projectDir } from "./db.js";
import { getScreen } from "./queries.js";
import { getThread, inThread, notesForNextRound, wentPast } from "./threads.js";
import { inspirationOrigin } from "./inspiration.js";
import { recipeBlock } from "./recipe.js";
import { planBlocks } from "./plan.js";
import { answerBlock } from "./questions.js";
import { liveDirection } from "./direction.js";

type Row = Record<string, any>;

/** Letters name drafts within a round: A, B, C, D. */
export const letter = (position: number) => String.fromCharCode(65 + position);

// Point crops add up across many rounds. Older ones keep their words and lose the picture.
const MAX_CROP_IMAGES = 12;

export interface RoundStart {
  trigger: "first" | "pick" | "nudge" | "mix" | "tangent" | "step";
  parentDraftId: string | null;
  triggerReactionId: string | null;
  tangentId?: string | null;
  /** The thread the round is drawn in. Notes tied to other threads stay out. */
  threadId: string | null;
  /** The thread's task the round is drawn for, if any. */
  taskId?: string | null;
  /** What the designer set this round to settle. It becomes the round's axis. */
  roundGoal?: string | null;
  /** Whose words the round goal is, when it's carried over from another round. Defaults to the designer's. */
  goalSource?: "designer" | "model";
  /** None of this round's designs were close: the new round draws different ones. */
  retryOf?: string | null;
  /** What the designer said was missing from them, if anything. */
  missing?: string | null;
  /** The Autopilot run the round belongs to. Its rounds draw straight away. */
  runId?: string | null;
}

/**
 * Assembles what the model sees, highest weight first, following the spec's order:
 *   1. Concepts the designer made, with their summaries and confirmed manifestations
 *   2. Relationships the designer drew
 *   3. The screen's purpose and included notes and summaries, verbatim, then bookmarked
 *      drafts from other screens that the designer brought in as reference
 *   4. Reactions from previous rounds of this screen, rejected drafts included
 *   5. Concepts and relationships the tool suggested and the designer confirmed
 * Then what started this round: the picked, nudged or bookmarked draft, or the mix.
 * The spec's settled decisions were tried in Phase 2 and replaced by bookmarks.
 * Only structure that touches this screen's notes is sent. Excluded notes, dismissed and
 * unconfirmed suggestions never enter. The result is stored on the round as sent.
 */
export function buildBundle(db: Database.Database, screenId: string, start: RoundStart | null): ContextBundle {
  const screen = getScreen(db, screenId);
  if (!screen) throw new Error(`Screen ${screenId} not found`);

  const threadId = start?.threadId ?? null;
  const visible = inThread(db, threadId);
  const included = notesForNextRound(db, screen, threadId);
  const structure = structureFor(db, included, (id) => visible("concept", id));

  const thread = getThread(db, threadId);
  const blocks: BundleBlock[] = [];
  if (thread?.statement.trim()) {
    blocks.push({
      kind: "text",
      text: `<thread name=${JSON.stringify(thread.name)}>\n${thread.statement.trim()}\n</thread>`,
    });
  }
  blocks.push(...setAsideBlocks(db, screenId));
  const recipe = recipeBlock(db, threadId, screenId);
  if (recipe) blocks.push({ kind: "text", text: recipe });
  for (const text of planBlocks(db, threadId, screenId, start?.taskId)) blocks.push({ kind: "text", text });
  const answers = answerBlock(db, screenId, threadId);
  if (answers) blocks.push({ kind: "text", text: answers });
  blocks.push(
    ...structureBlocks(structure, "designer"),
    screen.kind === "flow"
      ? { kind: "text", text: `<flow>\nName: ${screen.name}\nThe task it takes someone through: ${screen.purpose}\n</flow>` }
      : { kind: "text", text: `<screen>\nName: ${screen.name}\nPurpose: ${screen.purpose}\n</screen>` },
  );
  if (screen.kind === "flow" && screen.fromDraftId) blocks.push(...flowStartBlocks(db, screen.fromDraftId));
  blocks.push(...noteBlocks(db, included));
  blocks.push(...referenceBlocks(db, screen.referenceDraftIds));
  blocks.push(...referencePartBlocks(db, screen.referencePartIds));
  blocks.push(...historyBlocks(db, screenId, threadId));
  blocks.push(...structureBlocks(structure, "tool"));
  if (start) blocks.push(...startBlocks(db, start));
  return { blocks };
}

/**
 * Directions the designer tried and set aside, with why, so other threads don't drift back.
 * Only those with a reason: setting a thread aside without one may just be tidying up.
 */
function setAsideBlocks(db: Database.Database, screenId: string): BundleBlock[] {
  // Set-aside directions are this screen's: its threads are its own.
  const rows = db
    .prepare(`SELECT name, statement, set_aside_reason FROM threads WHERE screen_id=? AND archived_at IS NOT NULL AND trim(set_aside_reason) != '' ORDER BY archived_at`)
    .all(screenId) as Row[];
  if (rows.length === 0) return [];
  const lines = rows.map((r) =>
    [`<direction name=${JSON.stringify(r.name)}>`, r.statement.trim() && `The direction: ${r.statement.trim()}`, `Why the designer set it aside: ${r.set_aside_reason.trim()}`, `</direction>`]
      .filter(Boolean)
      .join("\n"),
  );
  return [{
    kind: "text",
    text: `<set_aside>\nDirections the designer tried in other threads and set aside, in their words. Don't drift back into what didn't work, unless the thread above asks for it.\n${lines.join("\n")}\n</set_aside>`,
  }];
}

/** Saved parts from anywhere in the product: the area as it looks, the markup there, and the designer's note. */
function referencePartBlocks(db: Database.Database, partIds: string[]): BundleBlock[] {
  const blocks: BundleBlock[] = [];
  for (const id of partIds) {
    const part = db.prepare(`SELECT * FROM parts WHERE id=?`).get(id) as Row | undefined;
    const source = part && draftSource(db, part.draft_id);
    if (!part || !source) continue;
    const at = part.element_path ? `, at ${part.element_path}` : "";
    blocks.push({
      kind: "text",
      text: `<reference_part from="${source.screen_name} screen, draft ${letter(source.position)} of round ${source.round_number}${at}" label=${JSON.stringify(source.label)}>${part.note ? `\nThe designer's note: ${part.note}` : ""}\nMarkup there:\n${part.element_html ?? ""}\n</reference_part>`,
    });
    blocks.push({ kind: "image", file: path.join("screenshots", part.crop), mediaType: "image/png" });
  }
  return blocks;
}

interface Structure {
  concepts: Row[];
  relationships: Row[];
  manifestations: Row[];
  conceptNames: Map<string, string>;
}

/**
 * The confirmed concepts and relationships that touch a screen's notes. A concept is in when
 * any of its notes is. A relationship is in when both of its ends are, so the model never
 * meets an id it can't see.
 */
export function structureFor(db: Database.Database, includedNoteIds: string[], conceptVisible: (id: string) => boolean = () => true): Structure {
  const notes = new Set(includedNoteIds);
  const live = new Set((db.prepare(`SELECT id FROM notes WHERE deleted_at IS NULL`).all() as Row[]).map((r) => r.id));
  const concepts = (db.prepare(`SELECT * FROM concepts WHERE status='confirmed' ORDER BY created_at`).all() as Row[]).filter(
    (c) => conceptVisible(c.id) && (JSON.parse(c.note_ids) as string[]).some((id) => notes.has(id)),
  );
  const conceptIds = new Set(concepts.map((c) => c.id));
  const inScope = (kind: string, id: string) => (kind === "note" ? notes.has(id) && live.has(id) : conceptIds.has(id));
  const relationships = (db.prepare(`SELECT * FROM relationships WHERE status='confirmed' ORDER BY created_at`).all() as Row[]).filter(
    (r) => inScope(r.from_kind, r.from_id) && inScope(r.to_kind, r.to_id),
  );
  const manifestations = (
    db.prepare(`SELECT * FROM manifestations WHERE status='confirmed' ORDER BY created_at`).all() as Row[]
  ).filter((m) => conceptIds.has(m.concept_id));
  return { concepts, relationships, manifestations, conceptNames: new Map(concepts.map((c) => [c.id, c.name])) };
}

const PHRASES: Record<string, string> = {
  supports: "supports",
  tension: "is in tension with",
  example: "is an example of",
  refines: "refines",
  opposite: "is the opposite of",
};

function structureBlocks(structure: Structure, source: "designer" | "tool"): BundleBlock[] {
  const end = (kind: string, id: string) =>
    kind === "note" ? `note ${id}` : `concept "${structure.conceptNames.get(id) ?? id}"`;
  const concepts = structure.concepts.filter((c) => c.source === source);
  const relationships = structure.relationships.filter((r) => r.source === source);
  if (concepts.length === 0 && relationships.length === 0) return [];

  const lines: string[] = [];
  for (const c of concepts) {
    lines.push(`Concept "${c.name}": notes ${(JSON.parse(c.note_ids) as string[]).join(", ")}`);
    if (c.summary.trim()) lines.push(`  The designer's summary: ${c.summary.trim()}`);
    const ways = structure.manifestations.filter((m) => m.concept_id === c.id);
    if (ways.length) {
      lines.push(`  Ways the designer confirmed it can show up on screen:`);
      for (const m of ways) lines.push(`  - [manifestation ${m.id}] ${m.description}`);
    }
  }
  for (const r of relationships) {
    const phrase = r.kind === "custom" ? `— ${r.label || "relates to"} —` : PHRASES[r.kind];
    lines.push(`- ${end(r.from_kind, r.from_id)} ${phrase} ${end(r.to_kind, r.to_id)}`);
  }
  const tag = source === "designer" ? "structure" : "confirmed_suggestions";
  const intro =
    source === "designer"
      ? "How the designer connected their notes."
      : "Connections the tool suggested and the designer confirmed. They weigh less than the designer's own.";
  return [{ kind: "text", text: `<${tag}>\n${intro}\n${lines.join("\n")}\n</${tag}>` }];
}

/** The design a flow was started from: its first step is that screen, as the designer chose it. */
function flowStartBlocks(db: Database.Database, draftId: string): BundleBlock[] {
  const source = draftSource(db, draftId);
  if (!source?.html) return [];
  const blocks: BundleBlock[] = [{
    kind: "text",
    text: `<flow_start from="${source.screen_name} screen, draft ${letter(source.position)} of round ${source.round_number}" label=${JSON.stringify(source.label)}>\nThe designer started this flow from this design: the flow begins on this screen.\n${source.html}\n</flow_start>`,
  }];
  if (source.screenshot) blocks.push({ kind: "image", file: path.join("screenshots", source.screenshot), mediaType: "image/png" });
  return blocks;
}

/** Bookmarked drafts from elsewhere in the product, with how they look and how they're built. */
function referenceBlocks(db: Database.Database, draftIds: string[]): BundleBlock[] {
  const blocks: BundleBlock[] = [];
  for (const id of draftIds) {
    const source = draftSource(db, id);
    if (!source?.html) continue;
    blocks.push({
      kind: "text",
      text: `<reference_draft from="${source.screen_name} screen, draft ${letter(source.position)} of round ${source.round_number}" label=${JSON.stringify(source.label)}>\n${source.html}\n</reference_draft>`,
    });
    if (source.screenshot) blocks.push({ kind: "image", file: path.join("screenshots", source.screenshot), mediaType: "image/png" });
  }
  return blocks;
}

/** A note's words go through untouched. Its images follow it. */
export function noteBlocks(db: Database.Database, noteIds: string[]): BundleBlock[] {
  const blocks: BundleBlock[] = [];
  const getNote = db.prepare(`SELECT * FROM notes WHERE id=? AND deleted_at IS NULL`);
  const getAttachments = db.prepare(`SELECT * FROM attachments WHERE note_id=? ORDER BY created_at`);
  const getTangent = db.prepare(`SELECT move, text FROM tangents WHERE id=?`);
  for (const id of noteIds) {
    const note = getNote.get(id) as Row | undefined;
    if (!note) continue;
    // An inspiration image reaches drafts only through the aspects the designer kept from it.
    if (note.kind === "inspiration") continue;
    const attachments = getAttachments.all(id) as Row[];
    if (!note.text.trim() && attachments.length === 0) {
      // A kept tangent the designer chose to use before writing it up: the model's words, their choice.
      const t = note.from_tangent_id ? (getTangent.get(note.from_tangent_id) as Row | undefined) : undefined;
      if (t) {
        blocks.push({
          kind: "text",
          text: `<note id="${id}" from="tangent">\n${t.text}\n(A tangent the tool offered, ${t.move}, which the designer kept and chose to use as it is. These are the tool's words, not theirs.)\n</note>`,
        });
      }
      continue;
    }
    const tag = note.kind === "summary" ? "summary" : "note";
    const origin = inspirationOrigin(db, note);
    const from = origin ? ` from="inspiration"` : "";
    const after = origin ? `\n${origin}${attachments.length ? " The area of the image it's about follows." : ""}` : "";
    blocks.push({ kind: "text", text: `<${tag} id="${id}"${from}>\n${note.text}${after}\n</${tag}>` });
    for (const a of attachments) {
      blocks.push({ kind: "image", file: path.join("attachments", a.file), mediaType: a.media_type });
    }
  }
  return blocks;
}

const describeRegion = (r: Row) =>
  r.element_path ? ` at ${r.element_path}` : "";

/** Every round so far, with what the designer did to each draft. */
function historyBlocks(db: Database.Database, screenId: string, threadId: string | null): BundleBlock[] {
  const rounds = db
    .prepare(`SELECT * FROM rounds WHERE screen_id=? AND status='done' AND (? IS NULL OR thread_id=?) ORDER BY number`)
    .all(screenId, threadId, threadId) as Row[];
  if (rounds.length === 0) return [];

  const pointRows = db
    .prepare(
      `SELECT reactions.id FROM reactions JOIN drafts ON drafts.id = reactions.draft_id JOIN rounds ON rounds.id = drafts.round_id
       WHERE rounds.screen_id=? AND (? IS NULL OR rounds.thread_id=?) AND reactions.kind='point' AND reactions.crop IS NOT NULL
       ORDER BY reactions.created_at DESC LIMIT ?`,
    )
    .all(screenId, threadId, threadId, MAX_CROP_IMAGES) as Row[];
  const showCrop = new Set(pointRows.map((r) => r.id));

  const past = threadId ? wentPast(db, screenId, threadId, true) : new Map<string, string>();
  // What the designer said expires after a few rounds: what they picked and rejected stays as
  // history, but only direction still live is sent in their words.
  const live = liveDirection(db, screenId, threadId);
  const blocks: BundleBlock[] = [];
  let lines: string[] = [];
  const flush = () => {
    if (lines.length) blocks.push({ kind: "text", text: lines.join("\n") });
    lines = [];
  };

  lines.push("<previous_rounds>");
  for (const round of rounds) {
    if (round.trigger === "tangent") {
      const t = db.prepare(`SELECT move, text FROM tangents WHERE id=?`).get(round.tangent_id) as Row | undefined;
      lines.push(`Round ${round.number}: a provocation drawn from a tangent the designer asked for, not a candidate${t ? ` (${t.move}: ${t.text})` : ""}`);
    } else {
      const stage = round.stage ? `, a stage of an agent process the designer set up (${round.stage})` : "";
      lines.push(`Round ${round.number}${stage}${round.axis ? ` (explored: ${round.axis})` : ""}`);
      const back = past.get(round.id);
      if (back) lines.push(`  The designer went back past this round, to draft ${back}.`);
    }
    // In an agent stage, the designer's judgments of their own gates are reactions too.
    const partTitles = new Map<string, string>(
      round.process_id
        ? (JSON.parse((db.prepare(`SELECT parts FROM processes WHERE id=?`).get(round.process_id) as Row | undefined)?.parts ?? "[]") as Row[]).map((p) => [p.id, p.title])
        : [],
    );
    const drafts = db
      .prepare(
        `SELECT drafts.id, drafts.checks, interpretations.label, interpretations.position
         FROM drafts JOIN interpretations ON interpretations.id = drafts.interpretation_id
         WHERE drafts.round_id=? AND drafts.status='ready' AND drafts.dropped=0 ORDER BY interpretations.position`,
      )
      .all(round.id) as Row[];
    for (const d of drafts) {
      const reactions = db
        .prepare(`SELECT * FROM reactions WHERE draft_id=? AND kind != 'mix' ORDER BY created_at, rowid`)
        .all(d.id) as Row[];
      const picked = reactions.some((r) => r.kind === "pick");
      const rejected = reactions.find((r) => r.kind === "reject");
      const bookmarked = !!db.prepare(`SELECT 1 FROM bookmarks WHERE draft_id=?`).get(d.id);
      const agentPick = reactions.find((r) => r.kind === "pick" && r.by === "agent");
      const mark =
        (agentPick ? " [the agent picked this as closest, on Autopilot]" : picked ? " [designer picked this as closest]" : rejected ? " [designer rejected this]" : "") +
        (bookmarked ? " [designer bookmarked this to keep]" : "");
      lines.push(`- Draft ${letter(d.position)}: "${d.label}"${mark}`);
      if (agentPick?.text) lines.push(`    The agent's reason for picking it: ${agentPick.text}`);
      for (const c of d.checks ? (JSON.parse(d.checks).results as Row[]) : []) {
        if (c.by !== "designer") continue;
        lines.push(`    Designer judged it ${c.pass ? "passes" : "fails"} “${partTitles.get(c.partId) ?? "a gate"}”${c.note ? `: ${c.note}` : ""}`);
      }
      for (const r of reactions) {
        if (["comment", "reject", "nudge", "point"].includes(r.kind) && !live.has(r.id)) continue;
        if (r.kind === "comment") lines.push(`    Designer's comment: ${r.text}`);
        if (r.kind === "reject") lines.push(`    Rejected because: ${r.text}`);
        if (r.kind === "nudge") for (const line of r.text.split("\n")) lines.push(`    Designer nudged it: ${line}`);
        if (r.kind === "point") {
          lines.push(`    Designer pointed${describeRegion(r)}: ${r.text}`);
          if (showCrop.has(r.id)) {
            lines.push(`    (The area they pointed at follows.)`);
            flush();
            blocks.push({ kind: "image", file: path.join("screenshots", r.crop), mediaType: "image/png" });
          }
        }
      }
    }
    const mix = round.trigger === "mix" && db.prepare(`SELECT * FROM reactions WHERE id=?`).get(round.trigger_reaction_id) as Row | undefined;
    if (mix) lines.push(`  This round mixed parts of earlier drafts${mix.text ? `: ${mix.text}` : ""}`);
  }
  lines.push("</previous_rounds>");
  flush();
  return blocks;
}

function draftSource(db: Database.Database, draftId: string): Row | undefined {
  return db
    .prepare(
      `SELECT drafts.html, drafts.screenshot, interpretations.label, interpretations.rationale, interpretations.position,
              rounds.number round_number, screens.name screen_name
       FROM drafts JOIN interpretations ON interpretations.id = drafts.interpretation_id
       JOIN rounds ON rounds.id = drafts.round_id JOIN screens ON screens.id = rounds.screen_id WHERE drafts.id=?`,
    )
    .get(draftId) as Row | undefined;
}

function startBlocks(db: Database.Database, start: RoundStart): BundleBlock[] {
  if (start.trigger === "first") return [];
  if (start.trigger === "tangent") {
    const t = db.prepare(`SELECT * FROM tangents WHERE id=?`).get(start.tangentId) as Row | undefined;
    return t ? [{ kind: "text", text: `<tangent move="${t.move}">\n${t.text}\n</tangent>` }] : [];
  }
  if (start.trigger === "pick" || start.trigger === "nudge" || start.trigger === "step") {
    const parent = start.parentDraftId ? draftSource(db, start.parentDraftId) : undefined;
    if (!parent) return [];
    const tag = start.trigger === "nudge" ? "nudged_draft" : "picked_draft";
    // On Autopilot the agent picked it, and its reason carries forward with it.
    const agentPick = start.parentDraftId
      ? (db.prepare(`SELECT text FROM reactions WHERE draft_id=? AND kind='pick' AND by='agent'`).get(start.parentDraftId) as Row | undefined)
      : undefined;
    const why = agentPick ? `\nThe agent picked it on Autopilot because: ${agentPick.text}` : "";
    const blocks: BundleBlock[] = [
      {
        kind: "text",
        text: `<${tag} label=${JSON.stringify(parent.label)}>\nRationale: ${parent.rationale}${why}\n\n${parent.html}\n</${tag}>`,
      },
    ];
    if (parent.screenshot) blocks.push({ kind: "image", file: path.join("screenshots", parent.screenshot), mediaType: "image/png" });
    if (start.trigger === "nudge") {
      const nudge = db.prepare(`SELECT text, element_path, element_html FROM reactions WHERE id=?`).get(start.triggerReactionId) as Row | undefined;
      const said: string[] = String(nudge?.text ?? "").split("\n");
      // About one part: which element, and its markup, so the change lands there.
      const about = nudge?.element_path ? ` about="${String(nudge.element_path).replace(/"/g, "'")}"` : "";
      const markup = nudge?.element_html ? `\nThe part they mean, in the design's markup:\n${nudge.element_html}` : "";
      blocks.push({ kind: "text", text: `<nudge${about}>\n${said.length > 1 ? said.map((t) => `- ${t}`).join("\n") : said[0]}${markup}\n</nudge>` });
    }
    return blocks;
  }

  // A mix: each part as the designer selected it, then the full source drafts it came from.
  const mix = db.prepare(`SELECT * FROM reactions WHERE id=?`).get(start.triggerReactionId) as Row | undefined;
  if (!mix) return [];
  const parts = JSON.parse(mix.mix_sources) as (MixPart & { crop: string | null; elementHtml: string | null })[];
  const blocks: BundleBlock[] = [{ kind: "text", text: `<mix>\nThe designer's instruction: ${mix.text || "(none)"}` }];
  parts.forEach((part, i) => {
    const source = draftSource(db, part.draftId);
    const name = source
      ? `draft ${letter(source.position)} of round ${source.round_number} on the ${source.screen_name} screen ("${source.label}")`
      : "a draft";
    const what = part.region ? `the area${part.elementPath ? ` at ${part.elementPath}` : ""}` : "the whole draft";
    blocks.push({
      kind: "text",
      text: `Part ${i + 1}: ${what} from ${name}.${part.text ? ` The designer wants: ${part.text}` : ""}${part.elementHtml ? `\nMarkup there:\n${part.elementHtml}` : ""}`,
    });
    if (part.crop) blocks.push({ kind: "image", file: path.join("screenshots", part.crop), mediaType: "image/png" });
  });
  blocks.push({ kind: "text", text: "</mix>" });
  const seen = new Set<string>();
  for (const part of parts) {
    if (seen.has(part.draftId)) continue;
    seen.add(part.draftId);
    const source = draftSource(db, part.draftId);
    if (source) {
      blocks.push({
        kind: "text",
        text: `<source_draft name="${letter(source.position)} of round ${source.round_number} on the ${source.screen_name} screen" label=${JSON.stringify(source.label)}>\n${source.html}\n</source_draft>`,
      });
    }
  }
  return blocks;
}

/** Turns stored blocks into API content blocks by reading image files from disk. */
export function toContent(projectId: string, blocks: BundleBlock[]) {
  return blocks.map((b) =>
    b.kind === "text"
      ? { type: "text" as const, text: b.text }
      : {
          type: "image" as const,
          source: {
            type: "base64" as const,
            media_type: b.mediaType as "image/png" | "image/jpeg" | "image/gif" | "image/webp",
            data: fs.readFileSync(path.join(projectDir(projectId), b.file)).toString("base64"),
          },
        },
  );
}
