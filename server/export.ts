import type Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import {
  FLOW_FRAMES, FRAMES, type BriefSection, type BriefSynthesis, type DraftSources, type ExportCandidate, type ExportItem,
  type ProjectExport, type RecipeItem,
} from "../shared/types.js";
import { letter, toContent } from "./context.js";
import { newId, now, projectDb, projectDir } from "./db.js";
import { GenerationError, generate, prompt } from "./model.js";
import { fileUrl, getProject, getScreen, tradeoffsOf } from "./queries.js";
import { recipeFor } from "./recipe.js";
import { resolveSources } from "./sources.js";
import { listThreads, notesForNextRound, threadFidelity } from "./threads.js";
import { zip } from "./zip.js";
import { designTitle, isStructural, type Fidelity, type Tradeoff } from "../shared/types.js";

/**
 * Handing off to a coding agent. The designer chooses screens and flows, each with a thread.
 * Fragment gathers everything behind them, marked by whose it is: the designer's words, the
 * designer's choice of the model's words, the model's synthesis, the model's own choices.
 * The model drafts the concept and strategy from it, citing what it drew on; the designer edits
 * that before downloading a folder an agent can build a full-fidelity working prototype from.
 */

type Row = Record<string, any>;

// Whose something is. The agent is told to weigh them in this order.
type Who = "designer" | "chosen" | "synthesis" | "model";
const WHO: Record<Who, string> = {
  designer: "Designer",
  chosen: "Designer's choice, model's words",
  synthesis: "Model's synthesis",
  model: "Model's choice",
};

/** Something the brief can cite, by id. */
interface Source {
  id: string;
  kind: string;
  who: Who;
  text: string;
}

interface Design {
  draftId: string;
  name: string;
  round: number;
  label: string;
  rationale: string;
  rationaleWho: Who;
  parti: string | null;
  grid: string | null;
  interactions: { what: string; does: string }[];
  tradeoffs: Tradeoff[];
  sources: DraftSources | null;
  screenshot: string | null;
  html: string;
  pickedBy: "designer" | "agent" | null;
  folder: string;
}

interface Collected {
  project: { name: string; device: string; goal: string };
  sources: Map<string, Source>;
  notes: { id: string; text: string; who: Who; concept: string | null; attachments: { file: string; mediaType: string }[]; kind: string }[];
  concepts: { name: string; summary: string; who: Who }[];
  connections: { text: string; who: Who }[];
  items: CollectedItem[];
}

interface CollectedItem {
  screenId: string;
  name: string;
  kind: "screen" | "flow";
  purpose: string;
  slug: string;
  thread: { id: string; name: string; goal: string; fidelity: Fidelity };
  frame: { width: number; height: number };
  /** The design to build from: the latest Closest. Without one, the latest round's designs. */
  build: Design | null;
  candidates: Design[];
  rounds: string[];
  rules: RecipeItem[];
  styleDefaults: RecipeItem[];
  setAside: { id: string; name: string; goal: string; reason: string }[];
  flowStart: string | null;
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "untitled";
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

// What can be exported

export function exportCandidates(db: Database.Database, projectId: string): ExportCandidate[] {
  const screens = db.prepare(`SELECT * FROM screens ORDER BY created_at`).all() as Row[];
  return screens.map((s) => {
    const threads = listThreads(db, false, s.id).map((t) => {
      const last = db.prepare(`SELECT MAX(created_at) at FROM rounds WHERE screen_id=? AND thread_id=?`).get(s.id, t.id) as Row;
      const pick = latestPick(db, s.id, t.id);
      return { id: t.id, name: t.name, builds: pick ? `“${designTitle(pick.label, pick.i_answer, 40)}”, round ${pick.number}` : null, lastActive: (last.at as string | null) ?? null };
    });
    const recent = [...threads].filter((t) => t.lastActive).sort((a, b) => (b.lastActive! > a.lastActive! ? 1 : -1))[0];
    const thumb = (recent && latestPick(db, s.id, recent.id)?.screenshot) as string | undefined;
    return {
      screenId: s.id, name: s.name, kind: s.kind === "flow" ? "flow" : "screen",
      thumbUrl: fileUrl(projectId, "screenshots", thumb ?? null), threads, defaultThreadId: recent?.id ?? threads[0]?.id ?? null,
    };
  });
}

/** The latest Closest in a thread, the designer's or Autopilot's. */
function latestPick(db: Database.Database, screenId: string, threadId: string): Row | undefined {
  return db.prepare(
    `SELECT drafts.*, interpretations.position, interpretations.label, interpretations.answer i_answer, interpretations.rationale, interpretations.source isource,
            rounds.number, reactions.by picked_by, reactions.text pick_text
     FROM reactions JOIN drafts ON drafts.id = reactions.draft_id JOIN rounds ON rounds.id = drafts.round_id
     JOIN interpretations ON interpretations.id = drafts.interpretation_id
     WHERE reactions.kind='pick' AND rounds.screen_id=? AND rounds.thread_id=? AND drafts.status='ready'
     ORDER BY rounds.number DESC LIMIT 1`,
  ).get(screenId, threadId) as Row | undefined;
}

// Gathering

function collect(db: Database.Database, projectId: string, items: ExportItem[]): Collected {
  const project = getProject(db);
  const sources = new Map<string, Source>();
  const add = (s: Source) => { sources.set(s.id, s); return s.id; };
  if (project.goal.trim()) add({ id: "goal:project", kind: "project goal", who: "designer", text: project.goal.trim() });

  const usedNotes = new Set<string>();
  const collectedItems: CollectedItem[] = [];
  items.forEach((item, index) => {
    const screen = getScreen(db, item.screenId);
    const thread = listThreads(db, true, item.screenId).find((t) => t.id === item.threadId);
    if (!screen || !thread) return;
    for (const id of notesForNextRound(db, screen, thread.id)) usedNotes.add(id);
    if (thread.statement.trim()) add({ id: `goal:${thread.id}`, kind: `thread goal (${screen.name})`, who: "designer", text: thread.statement.trim() });
    const folder = `designs/${String(index + 1).padStart(2, "0")}-${slug(screen.name)}`;

    // The decisions, round by round: what was picked and why, what was turned down and why.
    const rounds = db.prepare(
      `SELECT * FROM rounds WHERE screen_id=? AND thread_id=? AND status='done' AND trigger != 'tangent' ORDER BY number`,
    ).all(screen.id, thread.id) as Row[];
    const trail: string[] = [];
    for (const r of rounds) {
      const names = new Map((db.prepare(
        `SELECT drafts.id, interpretations.position, interpretations.label FROM drafts JOIN interpretations ON interpretations.id = drafts.interpretation_id WHERE drafts.round_id=?`,
      ).all(r.id) as Row[]).map((d) => [d.id as string, `${letter(d.position)} (“${d.label}”)`]));
      const reactions = db.prepare(
        `SELECT reactions.* FROM reactions JOIN drafts ON drafts.id = reactions.draft_id WHERE drafts.round_id=? AND reactions.kind != 'mix' ORDER BY reactions.created_at`,
      ).all(r.id) as Row[];
      const lines: string[] = [];
      for (const x of reactions) {
        const on = names.get(x.draft_id) ?? "a design";
        const text = String(x.text ?? "").trim();
        if (x.kind === "pick") {
          if (x.by === "agent") lines.push(`Autopilot picked ${on}${text ? `, because: ${text}` : ""} [${add({ id: `pick:${x.id}`, kind: "Autopilot's pick", who: "model", text: `${on}: ${text}` })}]`);
          else lines.push(`Designer picked ${on} as closest [${add({ id: `pick:${x.id}`, kind: "pick", who: "designer", text: `Picked ${on} in round ${r.number}` })}]`);
        } else if (text) {
          const kind = x.kind === "reject" ? "rejected" : x.kind === "point" ? "pointed at" : x.kind === "nudge" ? "nudged" : "commented on";
          const where = x.kind === "point" && x.element_path ? ` (at ${clip(String(x.element_path), 80)})` : "";
          lines.push(`Designer ${kind} ${on}${where}: “${text}” [${add({ id: `${x.kind}:${x.id}`, kind: x.kind, who: "designer", text })}]`);
        }
      }
      const answers = db.prepare(`SELECT * FROM questions WHERE round_id=? AND status='answered' ORDER BY answered_at`).all(r.id) as Row[];
      for (const q of answers) {
        // A like or dislike on a piece of a design reads plainly; other answers keep their question.
        const piece = String(q.text).match(/^On (.+?), the model said: (.*)\. Is that right\?$/s);
        if (piece) {
          const likes = /^(Yes|I like)/.test(String(q.answer));
          const said = `${likes ? "Liked" : "Didn't like"} (${piece[1]}): “${piece[2]}”`;
          lines.push(`Designer ${said} [${add({ id: `answer:${q.id}`, kind: likes ? "like" : "dislike", who: "designer", text: said })}]`);
          continue;
        }
        lines.push(`Asked “${q.text}”; the designer answered “${q.answer}” [${add({ id: `answer:${q.id}`, kind: "answer", who: "designer", text: `${q.text} → ${q.answer}` })}]`);
      }
      const goal = r.axis ? ` — round goal${r.goal_source === "designer" ? " (designer's)" : " (model's)"}: ${r.axis}` : "";
      if (lines.length || goal) trail.push(`Round ${r.number}${goal}\n${lines.map((l) => `  - ${l}`).join("\n")}`);
    }

    const toDesign = (d: Row, file: string): Design => ({
      draftId: d.id, name: `“${designTitle(d.label, d.i_answer, 48)}”, round ${d.number}`, round: d.number, label: d.label, rationale: d.rationale,
      rationaleWho: d.isource === "designer" ? "designer" : "model",
      parti: d.parti ? (JSON.parse(d.parti) as { idea: string }).idea : null, grid: d.grid ?? null,
      interactions: d.interactions ? JSON.parse(d.interactions) : [], tradeoffs: tradeoffsOf(d), sources: resolveSources(db, d.sources ?? null),
      screenshot: d.screenshot ?? null, html: d.html ?? "", pickedBy: d.picked_by ?? null, folder: file,
    });
    const pick = latestPick(db, screen.id, thread.id);
    const build = pick ? toDesign(pick, folder) : null;
    const latest = rounds.at(-1);
    const candidates = !pick && latest
      ? (db.prepare(
          `SELECT drafts.*, interpretations.position, interpretations.label, interpretations.answer i_answer, interpretations.rationale, interpretations.source isource, ? number
           FROM drafts JOIN interpretations ON interpretations.id = drafts.interpretation_id WHERE drafts.round_id=? AND drafts.status='ready' ORDER BY interpretations.position`,
        ).all(latest.number, latest.id) as Row[]).map((d) => toDesign(d, `${folder}/candidate-${letter(d.position)}`))
      : [];

    const recipe = recipeFor(db, thread.id, screen.id);
    for (const rule of recipe.filter((x) => x.kind === "rule")) {
      add({ id: `rule:${rule.id}`, kind: "rule", who: rule.source === "default" ? "model" : "designer", text: `${rule.polarity === "do" ? "Do: " : rule.polarity === "dont" ? "Don't: " : ""}${rule.text}` });
    }
    const setAside = listThreads(db, true, screen.id).filter((t) => t.archived && t.setAsideReason.trim());
    for (const t of setAside) add({ id: `setaside:${t.id}`, kind: "direction set aside", who: "designer", text: `${t.name}: ${t.setAsideReason}` });
    const start = screen.kind === "flow" && screen.fromDraftId
      ? (db.prepare(`SELECT screens.name, interpretations.position, rounds.number FROM drafts JOIN rounds ON rounds.id = drafts.round_id JOIN screens ON screens.id = rounds.screen_id JOIN interpretations ON interpretations.id = drafts.interpretation_id WHERE drafts.id=?`).get(screen.fromDraftId) as Row | undefined)
      : undefined;

    collectedItems.push({
      screenId: screen.id, name: screen.name, kind: screen.kind, purpose: screen.purpose, slug: slug(screen.name),
      thread: { id: thread.id, name: thread.name, goal: thread.statement.trim(), fidelity: threadFidelity(db, thread.id) },
      frame: screen.kind === "flow" ? FLOW_FRAMES[project.device] : FRAMES[project.device],
      build, candidates, rounds: trail,
      rules: recipe.filter((x) => x.kind === "rule"), styleDefaults: recipe.filter((x) => x.kind === "guide"),
      setAside: setAside.map((t) => ({ id: t.id, name: t.name, goal: t.statement, reason: t.setAsideReason })),
      flowStart: start ? `${letter(start.position)} of round ${start.number} on ${start.name}` : null,
    });
  });

  // The thinking behind them: the notes the chosen threads use, and how the designer connected them.
  const noteRows = (db.prepare(`SELECT * FROM notes WHERE deleted_at IS NULL`).all() as Row[]).filter((n) => usedNotes.has(n.id));
  const conceptRows = (db.prepare(`SELECT * FROM concepts WHERE status != 'dismissed' AND NOT (source='tool' AND status='suggested')`).all() as Row[]);
  const conceptOf = (noteId: string) => conceptRows.find((c) => (JSON.parse(c.note_ids) as string[]).includes(noteId))?.name ?? null;
  const notes = noteRows.map((n) => {
    const tangent = n.from_tangent_id ? (db.prepare(`SELECT text FROM tangents WHERE id=?`).get(n.from_tangent_id) as Row | undefined) : undefined;
    const aspect = n.from_aspect_id ? (db.prepare(`SELECT text FROM aspects WHERE id=?`).get(n.from_aspect_id) as Row | undefined) : undefined;
    const unwritten = !n.text.trim() && tangent;
    const text = unwritten ? String(tangent!.text) : String(n.text);
    const who: Who = unwritten || (aspect && aspect.text.trim() === n.text.trim()) ? "chosen" : "designer";
    const attachments = (db.prepare(`SELECT file, media_type FROM attachments WHERE note_id=? ORDER BY created_at`).all(n.id) as Row[])
      .map((a) => ({ file: a.file as string, mediaType: a.media_type as string }));
    // A kept inspiration aspect's picture is its inspiration's.
    if (attachments.length === 0 && aspect) {
      const insp = db.prepare(`SELECT attachments.file, attachments.media_type FROM aspects JOIN attachments ON attachments.note_id = aspects.inspiration_id WHERE aspects.id=? LIMIT 1`).get(n.from_aspect_id) as Row | undefined;
      if (insp) attachments.push({ file: insp.file, mediaType: insp.media_type });
    }
    add({ id: `note:${n.id}`, kind: n.kind === "summary" ? "summary" : "note", who, text });
    return { id: n.id, text, who, concept: conceptOf(n.id), attachments, kind: n.kind as string };
  });
  const concepts = conceptRows
    .filter((c) => (JSON.parse(c.note_ids) as string[]).some((id) => usedNotes.has(id)))
    .map((c) => ({ name: c.name as string, summary: (c.summary as string) ?? "", who: (c.source === "designer" ? "designer" : "chosen") as Who }));
  const label = (kind: string, id: string) =>
    kind === "note" ? (notes.find((n) => n.id === id)?.text ? `“${clip(notes.find((n) => n.id === id)!.text, 80)}”` : null) : (conceptRows.find((c) => c.id === id)?.name ?? null);
  const PHRASE: Record<string, string> = { supports: "supports", tension: "is in tension with", example: "is an example of", refines: "refines", opposite: "is the opposite of" };
  const connections = (db.prepare(`SELECT * FROM relationships WHERE status != 'dismissed' AND NOT (source='tool' AND status='suggested')`).all() as Row[])
    .flatMap((r) => {
      const a = label(r.from_kind, r.from_id);
      const b = label(r.to_kind, r.to_id);
      if (!a || !b) return [];
      return [{ text: `${a} ${r.kind === "custom" ? `— ${r.label} —` : PHRASE[r.kind] ?? r.kind} ${b}`, who: (r.source === "designer" ? "designer" : "chosen") as Who }];
    });

  return { project: { name: project.name, device: project.device, goal: project.goal.trim() }, sources, notes, concepts, connections, items: collectedItems };
}

// The model's draft

const SECTION = {
  type: "object", additionalProperties: false, required: ["text", "cites"],
  properties: { text: { type: "string" }, cites: { type: "array", items: { type: "string" } } },
};
const BRIEF_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["concept", "strategy", "items", "openQuestions"],
  properties: {
    concept: SECTION,
    strategy: {
      type: "array",
      items: { type: "object", additionalProperties: false, required: ["title", "text", "cites"], properties: { title: { type: "string" }, ...SECTION.properties } },
    },
    items: {
      type: "array",
      items: {
        type: "object", additionalProperties: false, required: ["screenId", "direction", "settled", "open"],
        properties: { screenId: { type: "string" }, direction: SECTION, settled: { type: "array", items: SECTION }, open: { type: "array", items: SECTION } },
      },
    },
    openQuestions: { type: "array", items: SECTION },
  },
};

/** Everything gathered, written out for the model, each citable thing with its id and whose it is. */
function sourceText(c: Collected): string {
  const tag = (id: string) => {
    const s = c.sources.get(id)!;
    return `[${id}] (${WHO[s.who]})`;
  };
  const out: string[] = [`<project name=${JSON.stringify(c.project.name)} device="${c.project.device}">`];
  if (c.project.goal) out.push(`Project goal ${tag("goal:project")}: ${c.project.goal}`);
  out.push("</project>", "", "<thinking>");
  for (const n of c.notes) out.push(`${tag(`note:${n.id}`)}${n.concept ? ` in concept “${n.concept}”` : ""}${n.attachments.length ? " (with an image)" : ""}: ${n.text}`);
  if (c.concepts.length) out.push("", "Concepts the designer grouped notes into:", ...c.concepts.map((x) => `- ${x.name}${x.summary ? `: ${x.summary}` : ""}`));
  if (c.connections.length) out.push("", "Connections between them:", ...c.connections.map((x) => `- ${x.text}`));
  out.push("</thinking>");
  for (const item of c.items) {
    out.push("", `<${item.kind} id="${item.screenId}" name=${JSON.stringify(item.name)}>`, `${item.kind === "flow" ? "The task" : "Purpose"}: ${item.purpose}`);
    out.push(`Thread: ${item.thread.name}${item.thread.goal ? `. Its goal ${tag(`goal:${item.thread.id}`)}: ${item.thread.goal}` : ""}`);
    if (item.flowStart) out.push(`The flow starts from ${item.flowStart}.`);
    if (item.build) {
      out.push(`The design to build from: ${item.build.name}, “${item.build.label}”${item.build.pickedBy === "agent" ? " (picked by Autopilot)" : ""}. What it tries (${WHO[item.build.rationaleWho]}): ${item.build.rationale}`);
      if (item.build.parti) out.push(`Its organizing idea (Model's choice): ${item.build.parti}`);
      if (item.build.interactions.length) out.push(`What it does when used (Model's choice):\n${item.build.interactions.map((i) => `- ${i.what}: ${i.does}`).join("\n")}`);
      if (item.build.tradeoffs.length) out.push(`The trade-offs it makes, which the designer saw when they picked it (Model's reading):\n${item.build.tradeoffs.map(tradeoffLine).join("\n")}`);
      out.push("Its screenshot follows this block.");
    } else if (item.candidates.length) out.push(`Nothing picked yet. The latest round's designs: ${item.candidates.map((d) => `${d.name} “${d.label}”`).join("; ")}.`);
    if (item.rounds.length) out.push("How the designer got here:", ...item.rounds);
    const rules = item.rules.map((r) => `- ${tag(`rule:${r.id}`)} ${r.polarity === "do" ? "Do: " : r.polarity === "dont" ? "Don't: " : ""}${r.text}`);
    if (rules.length) out.push("Rules:", ...rules);
    for (const t of item.setAside) out.push(`A direction set aside ${tag(`setaside:${t.id}`)}: ${t.name}. Why: ${t.reason}`);
    out.push(`</${item.kind}>`);
  }
  return out.join("\n");
}

/** Writes the brief's draft in the background. The export shows it's writing until done. */
async function draftBrief(projectId: string, exportId: string) {
  const db = projectDb(projectId);
  const row = db.prepare(`SELECT * FROM exports WHERE id=?`).get(exportId) as Row;
  try {
    const items = JSON.parse(row.items) as ExportItem[];
    const c = collect(db, projectId, items);
    const images = c.items.flatMap((item) => item.build?.screenshot
      ? toContent(projectId, [{ kind: "text", text: `Screenshot of the design to build from for ${item.name}:` }, { kind: "image", file: path.join("screenshots", item.build.screenshot), mediaType: "image/png" }])
      : []);
    const reply = await generate({
      step: "brief",
      schema: BRIEF_SCHEMA,
      content: [{ type: "text", text: sourceText(c) }, ...images, { type: "text", text: prompt("brief", { ids: c.items.map((i) => `"${i.screenId}" (${i.name})`).join(", ") }) }],
    });
    const raw = JSON.parse(reply);
    const section = (s: any, title?: string): BriefSection => ({
      ...(title !== undefined ? { title } : {}),
      text: String(s?.text ?? "").trim(),
      cites: (Array.isArray(s?.cites) ? s.cites : []).map(String).filter((id: string) => c.sources.has(id)),
      edited: false,
    });
    const list = (xs: unknown) => (Array.isArray(xs) ? xs : []).map((x) => section(x)).filter((s) => s.text);
    const synthesis: BriefSynthesis = {
      concept: section(raw.concept),
      strategy: (Array.isArray(raw.strategy) ? raw.strategy : []).map((s: any) => section(s, String(s?.title ?? "").trim())).filter((s: BriefSection) => s.text).slice(0, 8),
      items: c.items.map((item) => {
        const r = (Array.isArray(raw.items) ? raw.items : []).find((x: any) => x?.screenId === item.screenId);
        return { screenId: item.screenId, direction: section(r?.direction), settled: list(r?.settled), open: list(r?.open) };
      }),
      openQuestions: list(raw.openQuestions),
    };
    if (!synthesis.concept.text) throw new GenerationError("The model didn't write the concept. Try again.");
    db.prepare(`UPDATE exports SET status='ready', synthesis=?, error=NULL, updated_at=? WHERE id=?`).run(JSON.stringify(synthesis), now(), exportId);
  } catch (error) {
    db.prepare(`UPDATE exports SET status='failed', error=?, updated_at=? WHERE id=?`).run((error as Error).message, now(), exportId);
  }
}

// Exports

const toExport = (r: Row): ProjectExport => ({
  id: r.id, items: JSON.parse(r.items), status: r.status, synthesis: r.synthesis ? JSON.parse(r.synthesis) : null,
  error: r.error ?? null, createdAt: r.created_at, updatedAt: r.updated_at,
});

export function latestExport(db: Database.Database): ProjectExport | null {
  const r = db.prepare(`SELECT * FROM exports ORDER BY created_at DESC, rowid DESC LIMIT 1`).get() as Row | undefined;
  return r ? toExport(r) : null;
}

export function getExport(db: Database.Database, id: string): ProjectExport | null {
  const r = db.prepare(`SELECT * FROM exports WHERE id=?`).get(id) as Row | undefined;
  return r ? toExport(r) : null;
}

export function startExport(projectId: string, items: unknown): ProjectExport {
  const db = projectDb(projectId);
  const chosen = (Array.isArray(items) ? items : []).flatMap((x: any) => {
    const ok = typeof x?.screenId === "string" && typeof x?.threadId === "string"
      && db.prepare(`SELECT 1 FROM threads WHERE id=? AND screen_id=?`).get(x.threadId, x.screenId);
    return ok ? [{ screenId: x.screenId as string, threadId: x.threadId as string }] : [];
  });
  if (chosen.length === 0) throw new GenerationError("Choose at least one screen or flow to hand off.");
  const id = newId();
  const t = now();
  db.prepare(`INSERT INTO exports (id, items, status, created_at, updated_at) VALUES (?, ?, 'writing', ?, ?)`).run(id, JSON.stringify(chosen), t, t);
  void draftBrief(projectId, id);
  return getExport(db, id)!;
}

/** What a brief's parts can cite, with whose each is, so the designer sees what the draft drew on. */
export function exportSources(projectId: string, id: string): Record<string, { kind: string; whose: string; text: string }> {
  const db = projectDb(projectId);
  const ex = getExport(db, id);
  if (!ex) return {};
  const c = collect(db, projectId, ex.items);
  return Object.fromEntries([...c.sources.values()].map((s) => [s.id, { kind: s.kind, whose: WHO[s.who], text: s.text }]));
}

/** Saves the designer's edits. Whatever they changed is theirs from then on. */
export function editExport(db: Database.Database, id: string, next: BriefSynthesis): ProjectExport {
  const current = getExport(db, id);
  if (!current?.synthesis) throw new GenerationError("There's no brief to edit yet.");
  const mark = (was: BriefSection | undefined, now: BriefSection): BriefSection => {
    const text = String(now?.text ?? "").trim().slice(0, 4000);
    const title = now?.title !== undefined ? String(now.title).trim().slice(0, 200) : undefined;
    const changed = !was || was.text !== text || (title !== undefined && was.title !== title);
    return { ...(title !== undefined ? { title } : {}), text, cites: was?.cites ?? [], edited: (was?.edited ?? false) || changed };
  };
  const list = (was: BriefSection[], now: BriefSection[]) => (Array.isArray(now) ? now : []).map((s, i) => mark(was[i], s)).filter((s) => s.text);
  const prev = current.synthesis;
  const synthesis: BriefSynthesis = {
    concept: mark(prev.concept, next.concept),
    strategy: list(prev.strategy, next.strategy),
    items: prev.items.map((item) => {
      const n = next.items?.find((x) => x.screenId === item.screenId) ?? item;
      return { screenId: item.screenId, direction: mark(item.direction, n.direction), settled: list(item.settled, n.settled), open: list(item.open, n.open) };
    }),
    openQuestions: list(prev.openQuestions, next.openQuestions),
  };
  db.prepare(`UPDATE exports SET synthesis=?, updated_at=? WHERE id=?`).run(JSON.stringify(synthesis), now(), id);
  return getExport(db, id)!;
}

/** Writes the brief again from scratch. The designer's edits go with the old draft. */
export function redraftExport(projectId: string, id: string) {
  const db = projectDb(projectId);
  db.prepare(`UPDATE exports SET status='writing', error=NULL, updated_at=? WHERE id=?`).run(now(), id);
  void draftBrief(projectId, id);
}

// The folder

export function exportZip(projectId: string, id: string): { name: string; data: Buffer } {
  const db = projectDb(projectId);
  const ex = getExport(db, id);
  if (!ex?.synthesis) throw new GenerationError("Write the brief before downloading it.");
  const c = collect(db, projectId, ex.items);
  const root = `${slug(c.project.name)}-handoff`;
  const files: { name: string; data: Buffer | string }[] = [];
  const dir = projectDir(projectId);
  const read = (sub: string, file: string) => {
    const p = path.join(dir, sub, file);
    return fs.existsSync(p) ? fs.readFileSync(p) : null;
  };

  // Designs: the one to build from, or the latest round's when nothing's picked.
  for (const item of c.items) {
    for (const d of item.build ? [item.build] : item.candidates) {
      files.push({ name: `${root}/${d.folder}/design.html`, data: d.html });
      const png = d.screenshot ? read("screenshots", d.screenshot) : null;
      if (png) files.push({ name: `${root}/${d.folder}/design.png`, data: png });
    }
  }
  // Visual references: the images on the notes the chosen threads use.
  const refs: { note: (typeof c.notes)[number]; file: string }[] = [];
  for (const n of c.notes) {
    n.attachments.forEach((a, i) => {
      const data = read("attachments", a.file);
      if (!data) return;
      const ext = path.extname(a.file) || ".png";
      const file = `references/${String(refs.length + 1).padStart(2, "0")}-${slug(n.text || "reference")}${i ? `-${i + 1}` : ""}${ext}`;
      files.push({ name: `${root}/${file}`, data });
      refs.push({ note: n, file });
    });
  }

  const json = {
    format: "fragment-handoff/1",
    exportedAt: now(),
    whose: WHO,
    project: c.project,
    brief: ex.synthesis,
    items: c.items.map((item) => ({
      name: item.name, kind: item.kind, purpose: item.purpose, thread: item.thread, frame: item.frame, flowStart: item.flowStart,
      build: item.build && designJson(item.build),
      candidates: item.candidates.map(designJson),
      rules: item.rules.map((r) => ({ polarity: r.polarity, text: r.text, whose: r.source === "default" ? "model" : "designer" })),
      styleDefaults: item.styleDefaults.map((g) => ({ polarity: g.polarity, text: g.text, about: g.scope, whose: g.source === "default" ? "model" : "designer" })),
      setAside: item.setAside.map(({ id: _id, ...t }) => t),
      history: item.rounds,
    })),
    notes: c.notes.map((n) => ({ text: n.text, whose: n.who, concept: n.concept, references: refs.filter((r) => r.note.id === n.id).map((r) => r.file) })),
    concepts: c.concepts,
    connections: c.connections,
    sources: Object.fromEntries([...c.sources.values()].map((s) => [s.id, { kind: s.kind, whose: s.who, text: s.text }])),
  };
  files.push({ name: `${root}/brief.json`, data: JSON.stringify(json, null, 2) });
  files.push({ name: `${root}/BRIEF.md`, data: briefMarkdown(c, ex.synthesis, refs) });
  files.push({ name: `${root}/AGENTS.md`, data: agentsMarkdown(c) });
  // The instructions first, so a listing shows where to start.
  files.sort((a, b) => order(a.name) - order(b.name) || a.name.localeCompare(b.name));
  return { name: `${root}.zip`, data: zip(files) };
}

const order = (name: string) => (name.endsWith("/AGENTS.md") ? 0 : name.endsWith("/BRIEF.md") ? 1 : name.endsWith("/brief.json") ? 2 : 3);

/** "- Favours X, at the cost of Y": what a design gives up is meant, not a gap to fill. */
const tradeoffLine = (t: Tradeoff) => `- Favours ${t.favours}${t.cost ? `, at the cost of ${t.cost}` : ""}`;

const designJson = (d: Design) => ({
  name: d.name, label: d.label, rationale: { text: d.rationale, whose: d.rationaleWho }, parti: d.parti, grid: d.grid, interactions: d.interactions, tradeoffs: d.tradeoffs,
  pickedBy: d.pickedBy, html: `${d.folder}/design.html`, image: d.screenshot ? `${d.folder}/design.png` : null,
  sources: d.sources,
});

// Writing it out

function briefMarkdown(c: Collected, s: BriefSynthesis, refs: { note: Collected["notes"][number]; file: string }[]): string {
  const whose = (sec: BriefSection) => (sec.edited ? WHO.designer : WHO.synthesis);
  const cites = (sec: BriefSection) => {
    const quoted = sec.cites.map((id) => c.sources.get(id)).filter(Boolean) as Source[];
    return quoted.length ? `\n\n<sub>Drawn from: ${quoted.map((q) => `${q.kind} (${WHO[q.who]}) “${clip(q.text, 120)}”`).join("; ")}</sub>` : "";
  };
  const para = (sec: BriefSection) => `*${whose(sec)}.* ${sec.text}${sec.edited ? "" : cites(sec)}`;
  const bullets = (xs: BriefSection[]) => xs.map((x) => `- ${x.text} *(${whose(x)})*`).join("\n");
  const out: string[] = [
    `# ${c.project.name}: design brief`,
    "",
    `For a coding agent building a full-fidelity, working ${c.project.device} prototype. Read \`AGENTS.md\` first.`,
    "",
    "Everything here is marked by whose it is. Weigh them in this order:",
    "",
    `1. **${WHO.designer}**: the designer's own words and decisions. Fixed. Build to them.`,
    `2. **${WHO.chosen}**: written by Fragment's model, kept by the designer as is. Treat as the designer's, worded loosely.`,
    `3. **${WHO.synthesis}**: Fragment's model summarising the designer's work, with what it drew on. Reliable direction; where it disagrees with 1 or 2, they win.`,
    `4. **${WHO.model}**: what the model decided while drawing. A reasonable start, open to change.`,
    "",
  ];
  if (c.project.goal) out.push("## The project goal", "", `*${WHO.designer}.* ${c.project.goal}`, "");
  out.push("## The concept", "", para(s.concept), "");
  if (s.strategy.length) {
    out.push("## Strategy", "");
    for (const p of s.strategy) out.push(`### ${p.title || "Principle"}`, "", para(p), "");
  }
  out.push("## Screens and flows", "");
  c.items.forEach((item, i) => {
    const syn = s.items.find((x) => x.screenId === item.screenId);
    out.push(`### ${i + 1}. ${item.name} (${item.kind === "flow" ? "flow" : "screen"})`, "");
    out.push(`- **${item.kind === "flow" ? "The task" : "Purpose"}** *(${WHO.designer})*: ${item.purpose}`);
    out.push(`- **Thread**: ${item.thread.name}${item.thread.goal ? `. **Goal** *(${WHO.designer})*: ${item.thread.goal.replace(/\n+/g, " / ")}` : ""}`);
    out.push(`- **Drawn as**: ${item.thread.fidelity === "wireframe" ? "wireframes (layout, grid, structure, type and copy; no visual design)" : item.thread.fidelity === "blueprint" ? "outline mockups (the real screen in thin lines: layout, grid, structure, type and copy; no visual design: the line style is the drawing's, not the product's)" : "full fidelity"}, ${item.kind === "flow" ? `each step ${item.frame.width}×${item.frame.height}` : `${item.frame.width}×${item.frame.height}`}`);
    if (item.flowStart) out.push(`- **Starts from**: ${item.flowStart}`);
    out.push("");
    if (syn?.direction.text) out.push("#### Direction", "", para(syn.direction), "");
    if (item.build) {
      const d = item.build;
      out.push("#### The design to build from", "");
      out.push(`${d.name}, “${d.label}”, ${d.pickedBy === "agent" ? "picked by Autopilot" : "picked by the designer"} as closest. Files: \`${d.folder}/design.png\`, \`${d.folder}/design.html\`.`, "");
      out.push(`- **What it tries** *(${WHO[d.rationaleWho]})*: ${d.rationale}`);
      if (d.parti) out.push(`- **Organizing idea** *(${WHO.model})*: ${d.parti}`);
      if (d.grid) out.push(`- **Grid** *(${WHO.model})*: ${d.grid}`);
      if (d.interactions.length) out.push(`- **Interactions** *(${WHO.model})*:`, ...d.interactions.map((x) => `  - ${x.what}: ${x.does}`));
      if (d.tradeoffs.length) out.push(`- **Trade-offs it makes on purpose** *(${WHO.model}, seen by the designer when they picked it)*:`, ...d.tradeoffs.map((t) => `  ${tradeoffLine(t)}`));
      if (d.sources?.fromYou.length) out.push(`- **On it because of the designer**:`, ...d.sources.fromYou.map((x) => `  - ${x.what} (because: ${x.because.map((b) => `“${clip(b.text, 80)}”`).join(", ")})`));
      if (d.sources?.fromModel.length) out.push(`- **The model's own choices on it** *(${WHO.model})*:`, ...d.sources.fromModel.map((x) => `  - ${x.what}: ${x.why}`));
      out.push("");
    } else if (item.candidates.length) {
      out.push("#### No design picked yet", "", `The latest round's designs are in \`designs/\`, as candidates. None is decided: build from the direction and what's settled.`, "");
      for (const d of item.candidates) out.push(`- ${d.name}, “${d.label}”: ${d.rationale} (\`${d.folder}/\`)`);
      out.push("");
    }
    if (syn?.settled.length) out.push("#### Settled", "", bullets(syn.settled), "");
    if (syn?.open.length) out.push("#### Open", "", "Not decided. Make a reasonable call and list it in `DECISIONS.md`.", "", bullets(syn.open), "");
    if (item.rules.length) {
      out.push("#### Rules", "", "Every screen of this must follow these.", "");
      for (const r of item.rules) out.push(`- ${r.polarity === "do" ? "Do: " : r.polarity === "dont" ? "Don't: " : ""}${r.text} *(${r.source === "default" ? "Fragment's default" : WHO.designer})*`);
      out.push("");
    }
    if (item.styleDefaults.length) {
      out.push("#### Style defaults", "", "Softer than rules: follow unless the notes say otherwise.", "");
      for (const g of item.styleDefaults) out.push(`- ${g.polarity === "do" ? "Do: " : g.polarity === "dont" ? "Don't: " : ""}${g.text} *(about ${g.scope === "visual" ? "visual design" : "layout, type and copy"}; ${g.source === "default" ? "Fragment's default" : WHO.designer})*`);
      out.push("");
    }
    if (item.setAside.length) {
      out.push("#### Directions set aside", "", "Tried and dropped by the designer. Don't drift back to them.", "");
      for (const t of item.setAside) out.push(`- **${t.name}**${t.goal ? ` (${t.goal.replace(/\n+/g, " / ")})` : ""}: ${t.reason}`);
      out.push("");
    }
    if (item.rounds.length) out.push("#### How the designer got here", "", "```", ...item.rounds, "```", "");
  });
  if (s.openQuestions.length) out.push("## Open questions", "", bullets(s.openQuestions), "");
  if (c.notes.length) {
    out.push("## The thinking: the designer's notes", "");
    const byConcept = new Map<string, typeof c.notes>();
    for (const n of c.notes) byConcept.set(n.concept ?? "", [...(byConcept.get(n.concept ?? "") ?? []), n]);
    for (const [concept, notes] of byConcept) {
      if (concept) out.push(`### ${concept}`, "");
      for (const n of notes) {
        const pics = refs.filter((r) => r.note.id === n.id).map((r) => `\`${r.file}\``);
        out.push(`- ${n.text.replace(/\n+/g, " ")} *(${WHO[n.who]})*${pics.length ? ` — image: ${pics.join(", ")}` : ""}`);
      }
      out.push("");
    }
    if (c.connections.length) out.push("### How they connect", "", ...c.connections.map((x) => `- ${x.text} *(${WHO[x.who]})*`), "");
  }
  if (refs.length) {
    out.push("## Visual references", "", "Images from the designer's notes. Use them for the visual design: the designs here may be wireframes.", "");
    for (const r of refs) out.push(`- \`${r.file}\`: ${clip(r.note.text.replace(/\n+/g, " "), 160)} *(${WHO[r.note.who]})*`);
    out.push("");
  }
  out.push("## Checks", "", "Before calling the prototype done:", "");
  if (c.project.goal) out.push(`- [ ] It serves the project goal: ${c.project.goal}`);
  for (const item of c.items) {
    if (item.thread.goal) out.push(`- [ ] ${item.name} works toward its goal: ${item.thread.goal.replace(/\n+/g, " / ")}`);
    for (const r of item.rules) out.push(`- [ ] ${item.name}: ${r.polarity === "do" ? "does" : r.polarity === "dont" ? "doesn't" : "follows"}: ${r.text}`);
    for (const x of item.build?.interactions ?? []) out.push(`- [ ] ${item.name}: ${x.what}: ${x.does}`);
    if (item.kind === "flow") out.push(`- [ ] ${item.name} can be completed end to end, step by step, as a working flow`);
  }
  for (const x of s.items.flatMap((i) => i.settled)) out.push(`- [ ] Settled: ${x.text}`);
  out.push(
    "- [ ] `DESIGN-SYSTEM.md` exists, says where each choice came from, and the prototype uses only its tokens",
    "- [ ] Every screen has one obvious first read, sits on its grid and spacing unit, and has nothing clipped or overflowing with real data",
    "- [ ] Text meets readable contrast, touch targets are at least 44px, focus is visible, and reduced motion is respected",
    "- [ ] Every action gets a response, and empty, loading, error and done states exist wherever they apply",
    "- [ ] You ran it, screenshotted every screen and state, and compared each to its `design.png` and the craft bar",
    "- [ ] Every open call you made is listed in `DECISIONS.md`",
    "",
  );
  return out.join("\n");
}

function agentsMarkdown(c: Collected): string {
  const anyWire = c.items.some((i) => isStructural(i.thread.fidelity));
  const anyFlow = c.items.some((i) => i.kind === "flow");
  const refs = c.notes.reduce((n, note) => n + note.attachments.length, 0);
  const frame = FRAMES[c.project.device as keyof typeof FRAMES] ?? FRAMES.mobile;
  const visualDefaults = [...new Map(c.items.flatMap((i) => i.styleDefaults).filter((g) => g.scope === "visual")
    .map((g) => [g.text, `${g.polarity === "do" ? "Do: " : g.polarity === "dont" ? "Don't: " : ""}${g.text}`])).values()];
  const setAside = c.items.flatMap((i) => i.setAside.map((t) => t.name));
  return [
    `# Building ${c.project.name}`,
    "",
    `You're building a full-fidelity, working ${c.project.device} prototype of ${c.project.name}, from a designer's work in Fragment. The designer has done the thinking: the concept, the strategy, and the structure of each screen and flow. Your job is to make it real: a runnable prototype that looks finished, feels considered in every interaction, and works.`,
    "",
    "## Read in this order",
    "",
    "1. This file.",
    "2. `BRIEF.md`: the concept, strategy, and each screen and flow, with what's settled and what's open.",
    "3. `designs/`: for each screen and flow, the design to build from, as `design.png` (how it looks) and `design.html` (its exact structure and copy).",
    `4. \`references/\`: ${refs ? `${refs} image${refs === 1 ? "" : "s"} from the designer's notes` : "images from the designer's notes, if any"}, for the visual design.`,
    "5. `brief.json`: the same, structured, if you'd rather read data.",
    "",
    "## How to weigh what you read",
    "",
    "Everything is marked by whose it is. The designer's words and decisions are fixed: build to them, and never contradict them. Rules must hold everywhere. Style defaults hold unless the designer's notes say otherwise. The model's synthesis is reliable direction. The model's own choices (organizing ideas, grids, interactions, anything marked “Model's choice”) are a reasonable start that you may improve, as long as you stay within what the designer decided.",
    "",
    "## What the designs decide",
    "",
    anyWire
      ? "Designs marked as wireframes or outline mockups decide layout, grid, structure, type hierarchy and copy, and nothing about visual design. Keep their structure and their words. Their greys and lines are how they were drawn, not the product's look. The visual design is yours to create: see below."
      : "The designs are full fidelity. Keep their structure, copy and look, and make them work.",
    "",
    "Use the copy as written: the designer's tone is in it. Keep realistic data like the designs show.",
    "",
    ...(anyFlow ? ["Flows are strips of steps, left to right, with the action that moves between them. Build each as a working sequence a person can complete.", ""] : []),
    "## Building it to its highest fidelity",
    "",
    "Aim for what a strong product team would ship, not a demo. Work in this order.",
    "",
    "### 1. Make a visual system before any screen",
    "",
    "Before building screens, write `DESIGN-SYSTEM.md` and build the tokens it describes. Derive every choice from this project, and say in a line where each came from:",
    "",
    "- **Character**: three or four words for how the product should feel, taken from the concept, the strategy and the notes. Every choice below should serve them.",
    `- **Type**: one or two typefaces chosen for that character, and a scale of at most five or six sizes that keeps the hierarchy the designs set.${anyWire ? " The wireframes' sizes and weights are the hierarchy to keep; the faces are yours." : ""}`,
    "- **Colour**: a small palette, with each colour given a job (surface, text, the primary action, meaning such as success or warning). Check text against its background for readable contrast.",
    "- **Space and grid**: the spacing unit and grid each design states, made into tokens, so every gap is a multiple of the unit and every edge lines up.",
    "- **Shape and surface**: one set of corner radii, borders and elevation, used consistently.",
    "- **Imagery and icons**: one icon style, drawn in code (inline SVG). Draw any illustration or imagery yourself in that style; don't load images from the web.",
    "- **Motion**: a few durations and easings, and what motion means in this product.",
    "",
    refs
      ? "Use `references/` for what the designer is drawn to: the qualities in them, not copies of them. A reference's note says what it's for."
      : "There are no visual references, so let the concept and the notes' language lead.",
    ...(visualDefaults.length ? ["", "Style defaults about visual design, to follow unless the notes say otherwise:", "", ...visualDefaults.map((d) => `- ${d}`)] : []),
    "",
    "Avoid the generic: a palette, type and card layout you'd make for any product of this kind is a miss. If a choice would look the same in any other app, choose again.",
    "",
    "### 2. Build each screen to a craft bar",
    "",
    "- **Hierarchy**: one obvious first read on every screen, and secondary things clearly quieter.",
    "- **Type**: sizes and weights from the scale only; comfortable line lengths and line heights; no orphaned single words in headings where you can avoid it.",
    "- **Spacing and alignment**: everything on the grid and the spacing unit. Related things grouped, unrelated things given room. No near-misses.",
    "- **Detail**: consistent radii, borders and icon strokes; touch targets at least 44px; nothing clipped, overflowing or cramped with real data.",
    "- **Real content**: the designs' copy and data. Add the awkward cases a real product meets: long names, zero and large amounts, empty lists, errors.",
    "",
    "### 3. Make every interaction rich and real",
    "",
    "- **Every listed interaction works** as described: the gesture, what moves, what changes, what it says.",
    "- **Every action gets a response**: pressed states, transitions between states, confirmation when something happens, and a way back.",
    "- **Motion carries meaning from the concept.** If the idea is physical (a stack, a dial, a hand-off), the motion should feel like it. Keep it quick, and respect reduced-motion settings.",
    ...(anyFlow ? ["- **Flows move**: each step transitions into the next instead of cutting, the person can go back, and the path ends somewhere clear."] : []),
    "- **States**: empty, loading, error and done for anything that has them, designed with the same care as the main state.",
    "- **Input**: works with touch and with a keyboard; focus is visible; forms validate in place, in the product's voice.",
    "",
    "### 4. Decide well when things pull different ways",
    "",
    "- What the designer decided wins over everything, then the rules, then the concept and strategy, then the designs' model choices, then your own taste.",
    "- Stay close to each design's structure: it's what the designer picked. Improve freely where the brief marks something open or as the model's choice, and when you do, say so in `DECISIONS.md`.",
    "- When the designs don't cover something, ask what the concept would do, using the strategy's principles, and build that.",
    setAside.length ? `- Directions the designer set aside (${setAside.join(", ")}) stay out, even where they'd be easier.` : "- Don't bring back anything the brief says the designer turned down.",
    "- List every real call you made in `DECISIONS.md`, with a line on why, so the designer can review them.",
    "",
    "### 5. Check it by looking at it",
    "",
    `Run the prototype at ${frame.width}×${frame.height}${anyFlow ? " and walk every flow end to end" : ""}. Screenshot every screen and state. Compare each to its \`design.png\` (is the structure and copy kept?) and to the craft bar above (would a strong team ship this?). Fix what falls short, and look again. Don't call it done from the code alone.`,
    "",
    "### If nothing says how to build it",
    "",
    `Make it a single runnable web app with a one-command start, sized to a ${frame.width}×${frame.height} ${c.project.device} frame${c.project.device === "mobile" ? " (centred in the browser on a larger screen)" : ""}, with no external network requests. A modern component framework is fine; keep the design system's tokens in one place.`,
    "",
    "## When something isn't decided",
    "",
    "Make a reasonable call that fits the concept and strategy, and keep going. List it in `DECISIONS.md`.",
    "",
    "## Done means",
    "",
    "The prototype runs, every screen and flow in the brief is there and works, it meets the craft bar, and everything under **Checks** at the end of `BRIEF.md` holds.",
    "",
  ].join("\n");
}
