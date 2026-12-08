import type Database from "better-sqlite3";
import type { ThreadGoal, ThreadTask } from "../shared/types.js";
import { buildBundle, noteBlocks, toContent } from "./context.js";
import { newId, now, projectDb } from "./db.js";
import { GenerationError, generate, prompt } from "./model.js";
import { screenIsBusy, startRound } from "./pipeline.js";

/**
 * A thread's goals, and each screen's tasks.
 *
 * Goals are what every design in the thread is shooting for. They go to the model with every
 * round, and each design says how it meets them.
 *
 * Tasks break one screen's design into parts, worked in order. Each is worked in the usual
 * rounds. When the designer marks one done, the design they settled on and a line saying what
 * it settled carry into the next: its first round starts from that design, and every later
 * round knows what's been settled. The last task arrives at the design.
 */

type Row = Record<string, any>;

const clip = (s: unknown, n: number) => (typeof s === "string" ? s.trim().slice(0, n) : "");
const nextPosition = (db: Database.Database, table: string, threadId: string) =>
  (db.prepare(`SELECT COALESCE(MAX(position), 0) + 1 n FROM ${table} WHERE thread_id=?`).get(threadId) as Row).n as number;

const toGoal = (r: Row): ThreadGoal => ({
  id: r.id, threadId: r.thread_id, text: r.text, status: r.status, source: r.source, origin: r.origin ?? null, ref: r.ref ?? null,
});

function toTask(db: Database.Database, r: Row): ThreadTask {
  const screen = r.screen_id ? (db.prepare(`SELECT name FROM screens WHERE id=?`).get(r.screen_id) as Row | undefined) : undefined;
  const done = r.done_round_id ? (db.prepare(`SELECT number FROM rounds WHERE id=?`).get(r.done_round_id) as Row | undefined) : undefined;
  return {
    id: r.id, threadId: r.thread_id, text: r.text, screenId: screen ? r.screen_id : null, screenName: screen?.name ?? r.screen_name ?? "A screen",
    status: r.status, source: r.source, origin: r.origin ?? null, ref: r.ref ?? null,
    doneRoundId: done ? r.done_round_id : null, doneRoundNumber: done?.number ?? null, doneDraftId: r.done_draft_id ?? null,
    settled: r.settled ?? null, settledSource: r.settled_source ?? null,
  };
}

export function listGoals(db: Database.Database, threadId: string): ThreadGoal[] {
  return (db.prepare(`SELECT * FROM thread_goals WHERE thread_id=? ORDER BY position, created_at`).all(threadId) as Row[]).map(toGoal);
}

/** A thread's tasks, every screen's or one screen's, in order. */
export function listTasks(db: Database.Database, threadId: string, screenId?: string): ThreadTask[] {
  const rows = screenId
    ? db.prepare(`SELECT * FROM thread_tasks WHERE thread_id=? AND screen_id=? ORDER BY position, created_at`).all(threadId, screenId)
    : db.prepare(`SELECT * FROM thread_tasks WHERE thread_id=? ORDER BY position, created_at`).all(threadId);
  return (rows as Row[]).map((r) => toTask(db, r));
}

const requireThread = (db: Database.Database, threadId: string) => {
  if (!db.prepare(`SELECT 1 FROM threads WHERE id=?`).get(threadId)) throw new GenerationError("Thread not found.");
};
const refTaken = (db: Database.Database, table: string, threadId: string, ref: unknown) =>
  typeof ref === "string" && ref && !!db.prepare(`SELECT 1 FROM ${table} WHERE thread_id=? AND ref=?`).get(threadId, ref);

// Goals.

export function addGoal(db: Database.Database, threadId: string, body: { text?: string; origin?: string; ref?: string }): void {
  requireThread(db, threadId);
  const text = clip(body.text, 300);
  if (!text) throw new GenerationError("Write the goal first.");
  if (refTaken(db, "thread_goals", threadId, body.ref)) throw new GenerationError("That's already a goal.");
  db.prepare(`INSERT INTO thread_goals (id, thread_id, text, status, source, origin, ref, position, created_at) VALUES (?, ?, ?, 'kept', ?, ?, ?, ?, ?)`)
    .run(newId(), threadId, text, body.origin ? "promoted" : "yours", clip(body.origin, 200) || null, clip(body.ref, 200) || null, nextPosition(db, "thread_goals", threadId), now());
}

/** Keeps a suggested goal, or rewrites one (it becomes the designer's). */
export function patchGoal(db: Database.Database, id: string, body: { text?: string; status?: string }): void {
  const row = db.prepare(`SELECT * FROM thread_goals WHERE id=?`).get(id) as Row | undefined;
  if (!row) throw new GenerationError("That goal is gone.");
  if (body.status === "kept") db.prepare(`UPDATE thread_goals SET status='kept' WHERE id=?`).run(id);
  if (typeof body.text === "string" && body.text.trim() && body.text.trim() !== row.text) {
    db.prepare(`UPDATE thread_goals SET text=?, source='yours', status='kept' WHERE id=?`).run(clip(body.text, 300), id);
  }
}

export function removeGoal(db: Database.Database, id: string): void {
  db.prepare(`DELETE FROM thread_goals WHERE id=?`).run(id);
}

// Tasks.

export function addTask(db: Database.Database, threadId: string, body: { text?: string; screenId?: string | null; origin?: string; ref?: string }): void {
  requireThread(db, threadId);
  const text = clip(body.text, 300);
  if (!text) throw new GenerationError("Say what the task is.");
  if (typeof body.screenId !== "string" || !db.prepare(`SELECT 1 FROM screens WHERE id=?`).get(body.screenId)) throw new GenerationError("Say which screen it's for.");
  if (refTaken(db, "thread_tasks", threadId, body.ref)) throw new GenerationError("That's already a task.");
  db.prepare(
    `INSERT INTO thread_tasks (id, thread_id, text, screen_id, status, source, origin, ref, position, created_at) VALUES (?, ?, ?, ?, 'todo', ?, ?, ?, ?, ?)`,
  ).run(newId(), threadId, text, body.screenId, body.origin ? "promoted" : "yours", clip(body.origin, 200) || null, clip(body.ref, 200) || null, nextPosition(db, "thread_tasks", threadId), now());
}

/** Keeps a suggested task, rewrites one or what it settled, skips one, brings it back, or moves it in its screen's order. */
export function patchTask(db: Database.Database, id: string, body: { text?: string; status?: string; move?: "up" | "down"; settled?: string }): void {
  const row = db.prepare(`SELECT * FROM thread_tasks WHERE id=?`).get(id) as Row | undefined;
  if (!row) throw new GenerationError("That task is gone.");
  if (typeof body.text === "string" && body.text.trim() && body.text.trim() !== row.text) {
    db.prepare(`UPDATE thread_tasks SET text=?, source='yours' WHERE id=?`).run(clip(body.text, 300), id);
  }
  // What a task settled, in the designer's words; empty means it settled nothing worth carrying.
  if (typeof body.settled === "string") {
    const settled = clip(body.settled, 400);
    db.prepare(`UPDATE thread_tasks SET settled=?, settled_source=? WHERE id=?`).run(settled || null, settled ? "yours" : null, id);
  }
  if (body.status === "todo" && ["suggested", "skipped", "done"].includes(row.status)) {
    db.prepare(`UPDATE thread_tasks SET status='todo', done_at=NULL WHERE id=?`).run(id);
  }
  if (body.status === "skipped" && row.status !== "active") db.prepare(`UPDATE thread_tasks SET status='skipped' WHERE id=?`).run(id);
  if (body.move) {
    const list = db.prepare(`SELECT id FROM thread_tasks WHERE thread_id=? AND screen_id IS ? ORDER BY position, created_at`).all(row.thread_id, row.screen_id) as Row[];
    const i = list.findIndex((t) => t.id === id);
    const j = body.move === "up" ? i - 1 : i + 1;
    if (j >= 0 && j < list.length) {
      const order = list.map((t) => t.id as string);
      [order[i], order[j]] = [order[j]!, order[i]!];
      const set = db.prepare(`UPDATE thread_tasks SET position=? WHERE id=?`);
      db.transaction(() => order.forEach((tid, k) => set.run(k, tid)))();
    }
  }
}

export function removeTask(db: Database.Database, id: string): void {
  const row = db.prepare(`SELECT status FROM thread_tasks WHERE id=?`).get(id) as Row | undefined;
  if (row?.status === "active") throw new GenerationError("Finish or skip this task first.");
  db.prepare(`DELETE FROM thread_tasks WHERE id=?`).run(id);
}

/** The task being worked on a screen in a thread, if there is one. */
const activeOn = (db: Database.Database, threadId: string | null, screenId: string) =>
  threadId ? (db.prepare(`SELECT * FROM thread_tasks WHERE thread_id=? AND screen_id=? AND status='active'`).get(threadId, screenId) as Row | undefined) : undefined;

/** The task a new round on a screen belongs to: the one being worked there. */
export function taskForRound(db: Database.Database, threadId: string | null, screenId: string): string | null {
  return activeOn(db, threadId, screenId)?.id ?? null;
}

/** The design the last finished task on a screen settled on, for the next to build from. */
function settledDesign(db: Database.Database, threadId: string, screenId: string): string | null {
  const last = db.prepare(
    `SELECT done_draft_id FROM thread_tasks WHERE thread_id=? AND screen_id=? AND status='done' AND done_draft_id IS NOT NULL ORDER BY done_at DESC LIMIT 1`,
  ).get(threadId, screenId) as Row | undefined;
  return last?.done_draft_id && db.prepare(`SELECT 1 FROM drafts WHERE id=? AND status='ready'`).get(last.done_draft_id) ? last.done_draft_id : null;
}

/**
 * Starts a task. Its first round builds on the design the last finished task on this screen
 * settled on; with nothing settled yet, it's a fresh round from the notes.
 */
export function startTask(projectId: string, taskId: string): void {
  const db = projectDb(projectId);
  const task = db.prepare(`SELECT * FROM thread_tasks WHERE id=?`).get(taskId) as Row | undefined;
  if (!task) throw new GenerationError("That task is gone.");
  if (!task.screen_id || !db.prepare(`SELECT 1 FROM screens WHERE id=?`).get(task.screen_id)) throw new GenerationError("That task's screen is gone.");
  const other = activeOn(db, task.thread_id, task.screen_id);
  if (other && other.id !== taskId) throw new GenerationError("Finish or skip the task you're on first.");
  if (screenIsBusy(db, task.screen_id, task.thread_id)) throw new GenerationError("Finish the round in progress on this screen first.");
  db.prepare(`UPDATE thread_tasks SET status='active' WHERE id=?`).run(taskId);
  const from = settledDesign(db, task.thread_id, task.screen_id);
  startRound(projectId, task.screen_id, from
    ? { trigger: "step", parentDraftId: from, triggerReactionId: null, threadId: task.thread_id, taskId }
    : { trigger: "first", parentDraftId: null, triggerReactionId: null, threadId: task.thread_id, taskId });
}

/** The design a task settled on: the Closest in its latest round that has one. */
function finishingDesign(db: Database.Database, taskId: string): { draftId: string; roundId: string } | null {
  const row = db.prepare(
    `SELECT reactions.draft_id, rounds.id round_id FROM reactions JOIN drafts ON drafts.id = reactions.draft_id JOIN rounds ON rounds.id = drafts.round_id
     WHERE rounds.task_id=? AND reactions.kind='pick' ORDER BY rounds.number DESC LIMIT 1`,
  ).get(taskId) as Row | undefined;
  return row ? { draftId: row.draft_id, roundId: row.round_id } : null;
}

const SETTLE_SCHEMA = { type: "object", additionalProperties: false, required: ["settled"], properties: { settled: { type: "string" } } };

/**
 * Marks a task done on the design the designer picked as Closest, proposes a line saying what
 * it settled, and starts the next task, which builds on both.
 */
export async function finishTask(projectId: string, taskId: string): Promise<void> {
  const db = projectDb(projectId);
  const task = db.prepare(`SELECT * FROM thread_tasks WHERE id=?`).get(taskId) as Row | undefined;
  if (!task) throw new GenerationError("That task is gone.");
  const design = finishingDesign(db, taskId);
  if (!design) throw new GenerationError("Pick the design this task settled on as Closest first.");
  let settled: string | null = null;
  try {
    const screen = (db.prepare(`SELECT name FROM screens WHERE id=?`).get(task.screen_id) as Row).name;
    const bundle = buildBundle(db, task.screen_id, { trigger: "pick", parentDraftId: design.draftId, triggerReactionId: null, threadId: task.thread_id, taskId });
    const reply = await generate({
      step: "suggest",
      schema: SETTLE_SCHEMA,
      content: [...toContent(projectId, bundle.blocks), { type: "text", text: prompt("settle", { screen, task: task.text }) }],
    });
    settled = clip(JSON.parse(reply).settled, 400) || null;
  } catch {
    // Without the model's line, the task still finishes; the designer can write what it settled.
  }
  db.prepare(`UPDATE thread_tasks SET status='done', done_round_id=?, done_draft_id=?, settled=?, settled_source=?, done_at=? WHERE id=?`)
    .run(design.roundId, design.draftId, settled, settled ? "model" : null, now(), taskId);
  const next = db.prepare(`SELECT id FROM thread_tasks WHERE thread_id=? AND screen_id=? AND status='todo' ORDER BY position, created_at LIMIT 1`)
    .get(task.thread_id, task.screen_id) as Row | undefined;
  if (next) {
    try {
      startTask(projectId, next.id);
    } catch {
      // The next task waits if it can't start yet; the designer starts it.
    }
  }
}

/** Stops working a task without finishing it. */
export function skipTask(db: Database.Database, taskId: string): void {
  db.prepare(`UPDATE thread_tasks SET status='skipped' WHERE id=?`).run(taskId);
}

// What the model reads.

/**
 * What every design is working toward, as the model reads it: the project's goal and the
 * thread's. Each design says how it meets each one.
 */
export function planBlocks(db: Database.Database, threadId: string | null, _screenId: string, _taskId?: string | null): string[] {
  const project = db.prepare(`SELECT goal FROM project LIMIT 1`).get() as Row | undefined;
  const thread = threadId ? (db.prepare(`SELECT name, statement FROM threads WHERE id=?`).get(threadId) as Row | undefined) : undefined;
  const goals: string[] = [];
  if (project?.goal?.trim()) goals.push(...goalLines(project.goal));
  if (thread?.statement?.trim()) goals.push(...goalLines(thread.statement));
  if (goals.length === 0) return [];
  return [`<goals>\nWhat every design is working toward, in the designer's words: the project's goal, then this thread's.\n${goals.map((g) => `- ${g}`).join("\n")}\n</goals>`];
}

/** A goal written as a sentence is one goal; written as a list, each line is one. */
export function goalLines(text: string): string[] {
  const lines = text.split("\n").map((l) => l.replace(/^\s*[-•*]\s*/, "").trim()).filter(Boolean);
  return lines.length ? lines : [text.trim()];
}

// Suggestions.

/** Offers goals for the thread, read from the notes, for the designer to keep or dismiss. */
export async function suggestGoals(projectId: string, threadId: string): Promise<void> {
  const db = projectDb(projectId);
  requireThread(db, threadId);
  const thread = db.prepare(`SELECT name, statement FROM threads WHERE id=?`).get(threadId) as Row;
  const live = (db.prepare(`SELECT id FROM notes WHERE deleted_at IS NULL`).all() as Row[]).map((r) => r.id as string);
  const blocks = noteBlocks(db, live);
  if (blocks.length === 0) throw new GenerationError("Write some notes first.");
  const reply = await generate({
    step: "suggest",
    schema: { type: "object", additionalProperties: false, required: ["goals"], properties: { goals: { type: "array", items: { type: "string" } } } },
    content: [
      ...toContent(projectId, blocks),
      {
        type: "text",
        text: [
          thread.statement?.trim() ? `<thread name=${JSON.stringify(thread.name)}>\n${thread.statement.trim()}\n</thread>` : "",
          `<already>\n${listGoals(db, threadId).map((g) => `- ${g.text}`).join("\n") || "(none)"}\n</already>`,
          prompt("suggest-plan"),
        ].filter(Boolean).join("\n\n"),
      },
    ],
  });
  const goals = (JSON.parse(reply).goals ?? []) as unknown[];
  db.transaction(() => {
    for (const g of goals.slice(0, 4)) {
      const text = clip(g, 300);
      if (text) {
        db.prepare(`INSERT INTO thread_goals (id, thread_id, text, status, source, position, created_at) VALUES (?, ?, ?, 'suggested', 'suggested', ?, ?)`)
          .run(newId(), threadId, text, nextPosition(db, "thread_goals", threadId), now());
      }
    }
  })();
}

/** Offers a breakdown of one screen's design into tasks, in order, for the designer to keep or dismiss. */
export async function suggestTasks(projectId: string, threadId: string, screenId: string): Promise<void> {
  const db = projectDb(projectId);
  requireThread(db, threadId);
  const screen = db.prepare(`SELECT name FROM screens WHERE id=?`).get(screenId) as Row | undefined;
  if (!screen) throw new GenerationError("Screen not found.");
  const bundle = buildBundle(db, screenId, { trigger: "first", parentDraftId: null, triggerReactionId: null, threadId });
  const already = listTasks(db, threadId, screenId).map((t) => `- ${t.text}`).join("\n") || "(none)";
  const reply = await generate({
    step: "suggest",
    schema: { type: "object", additionalProperties: false, required: ["steps"], properties: { steps: { type: "array", items: { type: "string" } } } },
    content: [
      ...toContent(projectId, bundle.blocks),
      { type: "text", text: `<already>\n${already}\n</already>\n\n${prompt("suggest-steps", { screen: screen.name })}` },
    ],
  });
  const steps = (JSON.parse(reply).steps ?? []) as unknown[];
  db.transaction(() => {
    for (const s of steps.slice(0, 6)) {
      const text = clip(s, 300);
      if (text) {
        db.prepare(`INSERT INTO thread_tasks (id, thread_id, text, screen_id, status, source, position, created_at) VALUES (?, ?, ?, ?, 'suggested', 'suggested', ?, ?)`)
          .run(newId(), threadId, text, screenId, nextPosition(db, "thread_tasks", threadId), now());
      }
    }
  })();
}
