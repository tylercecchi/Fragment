import type Database from "better-sqlite3";
import type { Assumption, ContextCall, GoalCheck, Tradeoff, Region, Understood, Attachment, Bookmark, Draft, Interpretation, MixPart, Note, Project, Question, Reaction, Round, SavedPart, Screen, ScreenDetail, ScreenSummary, TangentMove, ThreadComparison } from "../shared/types.js";

import { usedManifestations } from "./canvas.js";
import { resolveSources } from "./sources.js";
import { listThreads, notesForNextRound, wentPast } from "./threads.js";
import { getBreakdown } from "./inspiration.js";
import { latestProcess, toProcess } from "./process.js";
import { listTasks } from "./plan.js";
import { latestRun } from "./autopilot.js";
import { asFidelity, designTitle } from "../shared/types.js";
import { readAnswer } from "./direction.js";
import { ruleSuggestionsFor } from "./ruleSuggestions.js";
import { DIRECTION_ROUNDS, directionFor } from "./direction.js";

type Row = Record<string, any>;
const ids = (json: string): string[] => JSON.parse(json);
export const fileUrl = (projectId: string, kind: string, file: string | null) =>
  file ? `/api/projects/${projectId}/files/${kind}/${file}` : null;

export function getProject(db: Database.Database): Project {
  const r = db.prepare(`SELECT * FROM project LIMIT 1`).get() as Row;
  return { id: r.id, name: r.name, device: r.device, flow: r.flow, fidelity: asFidelity(r.fidelity), goal: r.goal ?? "", createdAt: r.created_at };
}

const toAttachment = (projectId: string, r: Row): Attachment => ({
  id: r.id,
  noteId: r.note_id,
  mediaType: r.media_type,
  url: fileUrl(projectId, "attachments", r.file)!,
});

export function listNotes(db: Database.Database, projectId: string): Note[] {
  const notes = db
    .prepare(`SELECT * FROM notes WHERE deleted_at IS NULL ORDER BY created_at DESC, rowid DESC`)
    .all() as Row[];
  const attachments = db.prepare(`SELECT * FROM attachments ORDER BY created_at`).all() as Row[];
  const tangent = db.prepare(`SELECT move, text FROM tangents WHERE id=?`);
  const aspect = db.prepare(`SELECT inspiration_id, category, text FROM aspects WHERE id=?`);
  return notes.map((n) => ({
    id: n.id,
    kind: n.kind,
    fromTangent: n.from_tangent_id ? ((tangent.get(n.from_tangent_id) as { move: TangentMove; text: string } | undefined) ?? null) : null,
    fromInspiration: (() => {
      const a = n.from_aspect_id ? (aspect.get(n.from_aspect_id) as Row | undefined) : undefined;
      return a ? { inspirationId: a.inspiration_id, category: a.category, modelWords: n.text.trim() === a.text.trim() } : null;
    })(),
    breakdown: n.kind === "inspiration" ? getBreakdown(db, n.id) : null,
    x: n.x ?? 0,
    y: n.y ?? 0,
    text: n.text,
    createdAt: n.created_at,
    updatedAt: n.updated_at,
    attachments: attachments.filter((a) => a.note_id === n.id).map((a) => toAttachment(projectId, a)),
  }));
}

export function listScreens(db: Database.Database, projectId?: string): ScreenSummary[] {
  // Each screen's latest look: the Closest in its newest round with one, or else its newest design.
  const thumb = db.prepare(
    `SELECT drafts.screenshot FROM drafts JOIN rounds ON rounds.id = drafts.round_id
     LEFT JOIN reactions ON reactions.draft_id = drafts.id AND reactions.kind = 'pick'
     WHERE rounds.screen_id=? AND drafts.status='ready' AND drafts.screenshot IS NOT NULL
     ORDER BY rounds.created_at DESC, reactions.id IS NULL, drafts.created_at DESC LIMIT 1`,
  );
  return (db.prepare(`SELECT * FROM screens ORDER BY created_at`).all() as Row[]).map((r) => ({
    id: r.id, name: r.name, purpose: r.purpose, createdAt: r.created_at, kind: r.kind === "flow" ? "flow" : "screen", fromDraftId: r.from_draft_id ?? null,
    thumbUrl: projectId ? fileUrl(projectId, "screenshots", ((thumb.get(r.id) as Row | undefined)?.screenshot as string | undefined) ?? null) : null,
    referenceDraftIds: ids(r.reference_draft_ids), referencePartIds: ids(r.reference_part_ids ?? "[]"),
  }));
}

export function getScreen(db: Database.Database, id: string): Screen | null {
  const r = db.prepare(`SELECT * FROM screens WHERE id=?`).get(id) as Row | undefined;
  if (!r) return null;
  return {
    id: r.id,
    name: r.name,
    purpose: r.purpose,
    kind: r.kind === "flow" ? "flow" : "screen",
    fromDraftId: r.from_draft_id ?? null,
    createdAt: r.created_at,
    includedNoteIds: ids(r.included_note_ids),
    excludedNoteIds: ids(r.excluded_note_ids),
    referenceDraftIds: ids(r.reference_draft_ids),
    referencePartIds: ids(r.reference_part_ids ?? "[]"),
  };
}

export const toInterpretation = (r: Row, db?: Database.Database): Interpretation => ({
  id: r.id,
  roundId: r.round_id,
  position: r.position,
  label: r.label,
  rationale: r.rationale,
  noteIds: ids(r.note_ids),
  manifestations: db ? usedManifestations(db, ids(r.manifestation_ids ?? "[]")) : [],
  exaggerated: !!r.exaggerated,
  slot: r.slot ?? null,
  source: r.source,
  status: r.status,
  answer: r.answer ?? null,
});

const toDraft = (projectId: string, r: Row, db: Database.Database): Draft => ({
  id: r.id,
  roundId: r.round_id,
  interpretationId: r.interpretation_id,
  status: r.status,
  error: r.error,
  htmlUrl: r.html ? `/api/projects/${projectId}/drafts/${r.id}/html` : null,
  screenshotUrl: fileUrl(projectId, "screenshots", r.screenshot),
  docHeight: r.doc_height,
  docWidth: r.doc_width ?? null,
  tangents: db
    ? (db.prepare(`SELECT * FROM tangents WHERE target_kind='draft' AND target_id=? AND status != 'discarded' ORDER BY created_at`).all(r.id) as Row[]).map((t) => ({
        id: t.id, target: { kind: "draft" as const, id: t.target_id }, move: t.move, text: t.text, status: t.status, noteId: t.note_id ?? null, createdAt: t.created_at,
      }))
    : [],
  bookmarked: !!r.bookmarked,
  sources: resolveSources(db, r.sources ?? null),
  parti: r.parti ? (JSON.parse(r.parti) as { idea: string; svg: string }) : null,
  grid: r.grid ?? null,
  interactions: r.interactions ? (JSON.parse(r.interactions) as { what: string; does: string }[]) : null,
  checks: r.checks ? JSON.parse(r.checks) : null,
  dropped: !!r.dropped,
  goals: r.goals ? withMarks(JSON.parse(r.goals), r.goal_marks ? JSON.parse(r.goal_marks) : []) : null,
  changes: r.changes ? (JSON.parse(r.changes) as string[]) : [],
  tradeoffs: tradeoffsOf(r),
  calls: callsOf(db, r.id),
  readings: readingsOf(db, r.id),
  assumptions: r.assumptions ? (JSON.parse(r.assumptions) as Assumption[]) : [],
  marks: marksOf(r),
});

/** Where each piece of context shows on the design: its ref → the boxes of the parts it named. */
function marksOf(r: Row): Record<string, Region[]> {
  if (!r.mark_refs || !r.mark_boxes) return {};
  const refs = JSON.parse(r.mark_refs) as Record<string, string[]>;
  const boxes = JSON.parse(r.mark_boxes) as Record<string, Region[]>;
  const out: Record<string, Region[]> = {};
  for (const [ref, names] of Object.entries(refs)) {
    const found = names.flatMap((n) => boxes[n] ?? []);
    if (found.length) out[ref] = found;
  }
  return out;
}

/** The designer's calls on a design's context, newest kept per piece. */
const callsOf = (db: Database.Database, draftId: string): ContextCall[] =>
  db ? (db.prepare(`SELECT id, ref, answer FROM questions WHERE draft_id=? AND ref IS NOT NULL AND status='answered' AND dropped_at IS NULL`).all(draftId) as Row[]).map((q) => {
    const yes = /^(Yes|I like)/.test(String(q.answer));
    return { ref: q.ref, verdict: yes ? "yes" : "no", why: yes ? null : String(q.answer).replace(/^(Not quite|No, not this|I don't like this)\.\s*/, "") || null, questionId: q.id };
  }) : [];

/** Calls read from the designer's reactions on a design, labelled as they read. */
const readingsOf = (db: Database.Database, draftId: string) =>
  db ? (db.prepare(`SELECT id, text, answer, from_reaction FROM questions WHERE draft_id=? AND from_reaction IS NOT NULL AND status='answered' AND dropped_at IS NULL ORDER BY answered_at`).all(draftId) as Row[]).map((q) => {
    const read = readAnswer(q.text, q.answer ?? "");
    const label = read.kind === "assumption"
      ? (/^Yes/.test(String(q.answer)) ? `Kept what it chose: ${read.said}` : `Didn’t like: ${read.said.replace(/^I don't like this:\s*/, "")}`)
      : read.kind === "tradeoff" ? `${read.said}: ${(read.about ?? "").replace(/^Gets /, "gets ")}`
      : `${read.said}: ${read.about ?? ""}`;
    return { reactionId: q.from_reaction as string, questionId: q.id as string, label: label.replace(/:\s*$/, "") };
  }) : [];

/** The trade-offs a design makes. One drawn before a design could name several has its one bet and cost. */
export const tradeoffsOf = (r: Row): Tradeoff[] =>
  (r.tradeoffs ? (JSON.parse(r.tradeoffs) as Partial<Tradeoff>[]) : r.bet ? [{ favours: r.bet, cost: r.cost ?? null } as Partial<Tradeoff>] : [])
    .map((t) => ({ favours: t.favours ?? "", cost: t.cost ?? null, verdict: t.verdict ?? null, against: t.against ?? null }));

/** Each goal check with where on the design it shows, when the model tagged that part. */
const withMarks = (goals: GoalCheck[], marks: (Region | null)[]): GoalCheck[] => goals.map((g, i) => ({ ...g, box: marks[i] ?? null }));

/**
 * Names a draft for display: "B of round 2", plus " on Home" when it's from another screen
 * and " in Calm money" when it's from another thread.
 */
export function draftLabel(db: Database.Database, draftId: string, screenId: string | null, threadId: string | null = null): string {
  const r = db
    .prepare(
      `SELECT interpretations.position, interpretations.label, interpretations.answer, rounds.number, rounds.trigger, rounds.thread_id, screens.id screen_id, screens.name, threads.name thread_name FROM drafts
       JOIN interpretations ON interpretations.id = drafts.interpretation_id
       JOIN rounds ON rounds.id = drafts.round_id JOIN screens ON screens.id = rounds.screen_id
       LEFT JOIN threads ON threads.id = rounds.thread_id WHERE drafts.id=?`,
    )
    .get(draftId) as Row | undefined;
  if (!r) return "a draft";
  let name = `“${designTitle(r.label, r.answer, 40)}”, round ${r.number}`;
  if (r.screen_id !== screenId) name += ` on ${r.name}`;
  if (threadId && r.thread_id && r.thread_id !== threadId && r.thread_name) name += ` in ${r.thread_name}`;
  return name;
}

export const toReaction = (projectId: string, x: Row, db?: Database.Database, screenId: string | null = null, threadId: string | null = null): Reaction => ({
  id: x.id,
  draftId: x.draft_id,
  kind: x.kind,
  text: x.text,
  by: x.by === "agent" ? "agent" : "designer",
  createdAt: x.created_at,
  region: x.region ? JSON.parse(x.region) : null,
  elementPath: x.element_path,
  cropUrl: fileUrl(projectId, "screenshots", x.crop),
  mixSources: x.mix_sources
    ? (JSON.parse(x.mix_sources) as (MixPart & { crop: string | null })[]).map((p) => ({
        draftId: p.draftId,
        sourceName: db ? draftLabel(db, p.draftId, screenId, threadId) : "a draft",
        region: p.region,
        elementPath: p.elementPath,
        cropUrl: fileUrl(projectId, "screenshots", p.crop),
        text: p.text,
      }))
    : null,
});

export function listBookmarks(db: Database.Database, projectId: string): Bookmark[] {
  const rows = db
    .prepare(
      `SELECT bookmarks.id, bookmarks.draft_id, bookmarks.created_at, drafts.screenshot, drafts.html IS NOT NULL has_html,
              screens.id screen_id, screens.name screen_name, rounds.number round_number,
              threads.id thread_id, threads.name thread_name,
              interpretations.position, interpretations.label, interpretations.answer, interpretations.rationale, interpretations.manifestation_ids
       FROM bookmarks JOIN drafts ON drafts.id = bookmarks.draft_id
       JOIN rounds ON rounds.id = drafts.round_id JOIN screens ON screens.id = rounds.screen_id
       LEFT JOIN threads ON threads.id = rounds.thread_id
       JOIN interpretations ON interpretations.id = drafts.interpretation_id
       ORDER BY screens.created_at, bookmarks.created_at`,
    )
    .all() as Row[];
  return rows.map((r) => ({
    id: r.id,
    draftId: r.draft_id,
    screenId: r.screen_id,
    screenName: r.screen_name,
    threadId: r.thread_id ?? "",
    threadName: r.thread_name ?? "",
    roundNumber: r.round_number,
    letter: designTitle(r.label, r.answer, 40),
    label: r.label,
    rationale: r.rationale,
    manifestations: usedManifestations(db, ids(r.manifestation_ids)),
    screenshotUrl: fileUrl(projectId, "screenshots", r.screenshot),
    htmlUrl: r.has_html ? `/api/projects/${projectId}/drafts/${r.draft_id}/html` : null,
    createdAt: r.created_at,
  }));
}

export function listParts(db: Database.Database, projectId: string): SavedPart[] {
  const rows = db
    .prepare(
      `SELECT parts.*, screens.id screen_id, screens.name screen_name, rounds.number round_number,
              threads.id thread_id, threads.name thread_name,
              interpretations.position, interpretations.label, interpretations.answer
       FROM parts JOIN drafts ON drafts.id = parts.draft_id
       JOIN rounds ON rounds.id = drafts.round_id JOIN screens ON screens.id = rounds.screen_id
       LEFT JOIN threads ON threads.id = rounds.thread_id
       JOIN interpretations ON interpretations.id = drafts.interpretation_id
       ORDER BY screens.created_at, parts.created_at`,
    )
    .all() as Row[];
  return rows.map((r) => ({
    id: r.id,
    draftId: r.draft_id,
    screenId: r.screen_id,
    screenName: r.screen_name,
    threadId: r.thread_id ?? "",
    threadName: r.thread_name ?? "",
    roundNumber: r.round_number,
    letter: designTitle(r.label, r.answer, 40),
    label: r.label,
    region: JSON.parse(r.region),
    elementPath: r.element_path,
    cropUrl: fileUrl(projectId, "screenshots", r.crop)!,
    note: r.note,
    createdAt: r.created_at,
  }));
}

/** A screen as drawn in one thread: its rounds there, newest first. */
export function screenDetail(db: Database.Database, projectId: string, screenId: string, threadId: string): ScreenDetail | null {
  const screen = getScreen(db, screenId);
  if (!screen) return null;
  const rows = db
    .prepare(`SELECT * FROM rounds WHERE screen_id=? AND thread_id=? ORDER BY number DESC`)
    .all(screenId, threadId) as Row[];
  const past = wentPast(db, screenId, threadId);
  const process = latestProcess(db, screenId, threadId);
  return {
    screen,
    process: process ? toProcess(db, process) : null,
    tasks: listTasks(db, threadId, screenId),
    autopilot: latestRun(db, screenId, threadId),
    rounds: rows.map((r) => toRound(db, projectId, screenId, r, past)),
    nextNoteIds: notesForNextRound(db, screen, threadId),
    direction: directionFor(db, screenId, threadId),
    directionRounds: DIRECTION_ROUNDS,
    ruleSuggestions: ruleSuggestionsFor(db, screenId, threadId),
  };
}

/** Each live thread's latest round of a screen, so directions can be compared side by side. */
export function compareThreads(db: Database.Database, projectId: string, screenId: string): ThreadComparison[] {
  return listThreads(db, false, screenId).map((thread) => {
    const r = db
      .prepare(`SELECT * FROM rounds WHERE screen_id=? AND thread_id=? ORDER BY number DESC LIMIT 1`)
      .get(screenId, thread.id) as Row | undefined;
    return { thread, round: r ? toRound(db, projectId, screenId, r) : null };
  });
}

/** The notes and summaries a round was sent, read from its stored bundle. */
function sentNoteIds(bundle: string | null): string[] {
  if (!bundle) return [];
  const blocks = (JSON.parse(bundle) as { blocks: { kind: string; text?: string }[] }).blocks;
  const text = blocks.map((b) => b.text ?? "").join("\n");
  return [...new Set([...text.matchAll(/<(?:note|summary) id="([a-f0-9]+)"[^>]*>/g)].map((m) => m[1]!))];
}

function toRound(db: Database.Database, projectId: string, screenId: string, r: Row, past?: Map<string, string>): Round {
  {
    const drafts = db
      .prepare(
        `SELECT drafts.*, bookmarks.id IS NOT NULL bookmarked FROM drafts
         LEFT JOIN bookmarks ON bookmarks.draft_id = drafts.id WHERE round_id=?`,
      )
      .all(r.id) as Row[];
    const reactions = db
      .prepare(
        `SELECT reactions.* FROM reactions JOIN drafts ON drafts.id = reactions.draft_id
         WHERE drafts.round_id=? AND reactions.kind != 'mix' ORDER BY reactions.created_at, reactions.rowid`,
      )
      .all(r.id) as Row[];
    const trigger = r.trigger_reaction_id
      ? (db.prepare(`SELECT * FROM reactions WHERE id=?`).get(r.trigger_reaction_id) as Row | undefined)
      : undefined;
    const started = r.draw_started_at ? Date.parse(r.draw_started_at) : null;
    const finished = r.draw_finished_at ? Date.parse(r.draw_finished_at) : null;
    return {
      id: r.id,
      screenId: r.screen_id,
      threadId: r.thread_id,
      parentDraftId: r.parent_draft_id,
      parentName: r.parent_draft_id ? draftLabel(db, r.parent_draft_id, screenId, r.thread_id) : null,
      noteIds: sentNoteIds(r.bundle),
      wentPastTo: past?.get(r.id) ?? null,
      goalSource: r.goal_source === "designer" ? "designer" : "model",
      noneClose: r.retry_of
        ? { round: (db.prepare(`SELECT number FROM rounds WHERE id=?`).get(r.retry_of) as { number: number } | undefined)?.number ?? null, missing: r.missing ?? null }
        : null,
      runId: r.run_id ?? null,
      task: r.task_id ? ((db.prepare(`SELECT id, text FROM thread_tasks WHERE id=?`).get(r.task_id) as { id: string; text: string } | undefined) ?? null) : null,
      processId: r.process_id ?? null,
      stage: r.stage ?? null,
      stageKind: r.stage_kind ?? null,
      trigger: r.trigger,
      triggerReaction: trigger ? toReaction(projectId, trigger, db, screenId, r.thread_id) : null,
      tangent: r.tangent_id
        ? ((db.prepare(`SELECT move, text FROM tangents WHERE id=?`).get(r.tangent_id) as { move: TangentMove; text: string } | undefined) ?? null)
        : null,
      number: r.number,
      flow: r.flow,
      status: r.status,
      axis: r.axis,
      understood: r.understood ? (JSON.parse(r.understood) as Understood[]) : [],
      error: r.error,
      createdAt: r.created_at,
      drawMs: started !== null && finished !== null ? finished - started : null,
      interpretations: (
        db.prepare(`SELECT * FROM interpretations WHERE round_id=? ORDER BY position`).all(r.id) as Row[]
      ).map((i) => toInterpretation(i, db)),
      drafts: drafts.map((d) => toDraft(projectId, d, db)),
      reactions: reactions.map((x) => toReaction(projectId, x)),
      questions: (db.prepare(`SELECT * FROM questions WHERE round_id=? AND choices != '["#context"]' ORDER BY created_at, rowid`).all(r.id) as Row[]).map(toQuestion),
      asking: r.asking === "asking" || r.asking === "failed" ? r.asking : null,
    };
  }
}

export const toQuestion = (q: Row): Question => ({
  id: q.id, roundId: q.round_id, draftId: q.draft_id ?? null, text: q.text, choices: JSON.parse(q.choices ?? "[]"),
  answer: q.answer ?? null, status: q.status === "answered" || q.status === "skipped" ? q.status : "open",
});
