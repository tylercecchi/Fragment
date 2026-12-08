import type Database from "better-sqlite3";
import path from "node:path";
import type { AutopilotRun } from "../shared/types.js";
import { buildBundle, letter, toContent } from "./context.js";
import { newId, now, projectDb } from "./db.js";
import { GenerationError, generate, prompt } from "./model.js";
import { screenIsBusy, startRound } from "./pipeline.js";

/**
 * Autopilot: the designer queues round goals, and the agent works through them on its own.
 * Each round builds on the one before. Between rounds the agent picks the closest itself,
 * from the notes and goals, and says why; its reason goes with the pick into the next round,
 * so its decisions compound. When the queue is done it hands back, and the designer reviews
 * the run, reacting to any round or continuing from any design in it.
 */

type Row = Record<string, any>;

const toRun = (r: Row): AutopilotRun => ({
  id: r.id, screenId: r.screen_id, threadId: r.thread_id, goals: JSON.parse(r.goals), step: r.step, status: r.status, error: r.error ?? null,
});

export function latestRun(db: Database.Database, screenId: string, threadId: string): AutopilotRun | null {
  const r = db.prepare(`SELECT * FROM autopilot_runs WHERE screen_id=? AND thread_id=? ORDER BY created_at DESC, rowid DESC LIMIT 1`).get(screenId, threadId) as Row | undefined;
  return r ? toRun(r) : null;
}

/** The pick a run starts from: the latest Closest on the screen in this thread, the designer's or an earlier run's. */
const latestPick = (db: Database.Database, screenId: string, threadId: string) =>
  (db.prepare(
    `SELECT reactions.draft_id id FROM reactions JOIN drafts ON drafts.id = reactions.draft_id JOIN rounds ON rounds.id = drafts.round_id
     WHERE rounds.screen_id=? AND rounds.thread_id=? AND reactions.kind='pick' ORDER BY rounds.number DESC LIMIT 1`,
  ).get(screenId, threadId) as Row | undefined)?.id as string | undefined;

export function startAutopilot(projectId: string, screenId: string, threadId: string, goals: string[]): AutopilotRun {
  const db = projectDb(projectId);
  const queue = goals.map((g) => (typeof g === "string" ? g.trim().slice(0, 300) : "")).filter(Boolean).slice(0, 8);
  if (queue.length === 0) throw new GenerationError("Queue at least one round goal.");
  if (screenIsBusy(db, screenId, threadId)) throw new GenerationError("Finish the round in progress on this screen first.");
  if (db.prepare(`SELECT 1 FROM autopilot_runs WHERE screen_id=? AND thread_id=? AND status='running'`).get(screenId, threadId)) {
    throw new GenerationError("Autopilot is already running here.");
  }
  const id = newId();
  const t = now();
  db.prepare(`INSERT INTO autopilot_runs (id, screen_id, thread_id, goals, step, status, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 'running', ?, ?)`)
    .run(id, screenId, threadId, JSON.stringify(queue), t, t);
  void run(projectId, id);
  return toRun(db.prepare(`SELECT * FROM autopilot_runs WHERE id=?`).get(id) as Row);
}

/** Stops after the round being drawn. What it drew stays. */
export function stopAutopilot(db: Database.Database, runId: string) {
  db.prepare(`UPDATE autopilot_runs SET status='stopped', updated_at=? WHERE id=? AND status='running'`).run(now(), runId);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitForRound(db: Database.Database, roundId: string): Promise<Row> {
  for (;;) {
    const round = db.prepare(`SELECT * FROM rounds WHERE id=?`).get(roundId) as Row;
    if (round.status === "done" || round.status === "failed") return round;
    await sleep(500);
  }
}

async function run(projectId: string, runId: string) {
  const db = projectDb(projectId);
  try {
    for (;;) {
      const r = db.prepare(`SELECT * FROM autopilot_runs WHERE id=?`).get(runId) as Row;
      const goals = JSON.parse(r.goals) as string[];
      if (r.status !== "running" || r.step >= goals.length) break;
      const from = latestPick(db, r.screen_id, r.thread_id);
      const roundId = startRound(projectId, r.screen_id, from
        ? { trigger: "pick", parentDraftId: from, triggerReactionId: null, threadId: r.thread_id, roundGoal: goals[r.step], runId }
        : { trigger: "first", parentDraftId: null, triggerReactionId: null, threadId: r.thread_id, roundGoal: goals[r.step], runId });
      const round = await waitForRound(db, roundId);
      if (round.status === "failed") throw new GenerationError(round.error ?? "A round failed to draw.");
      await agentPick(projectId, roundId);
      db.prepare(`UPDATE autopilot_runs SET step=step+1, updated_at=? WHERE id=?`).run(now(), runId);
    }
    db.prepare(`UPDATE autopilot_runs SET status='done', updated_at=? WHERE id=? AND status='running'`).run(now(), runId);
  } catch (error) {
    db.prepare(`UPDATE autopilot_runs SET status='failed', error=?, updated_at=? WHERE id=?`).run((error as Error).message, now(), runId);
  }
}

const PICK_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["letter", "reason"],
  properties: { letter: { type: "string" }, reason: { type: "string" } },
};

/**
 * The agent picks the closest in a round, as the designer would: against the goals, the notes,
 * the designer's reactions so far, and its own earlier reasons. The reason is recorded with the pick.
 */
async function agentPick(projectId: string, roundId: string) {
  const db = projectDb(projectId);
  const round = db.prepare(`SELECT * FROM rounds WHERE id=?`).get(roundId) as Row;
  const drafts = db.prepare(
    `SELECT drafts.id, drafts.html, drafts.screenshot, interpretations.label, interpretations.rationale, interpretations.position
     FROM drafts JOIN interpretations ON interpretations.id = drafts.interpretation_id WHERE drafts.round_id=? AND drafts.status='ready' ORDER BY interpretations.position`,
  ).all(roundId) as Row[];
  if (drafts.length === 0) throw new GenerationError("No design in the round came out to pick from.");
  const bundle = buildBundle(db, round.screen_id, { trigger: "first", parentDraftId: null, triggerReactionId: null, threadId: round.thread_id });
  const content = [
    ...toContent(projectId, bundle.blocks),
    ...drafts.flatMap((d) => [
      { type: "text" as const, text: `<option letter="${letter(d.position)}" label=${JSON.stringify(d.label)}>\nWhat it tries: ${d.rationale}\n</option>` },
      ...(d.screenshot ? toContent(projectId, [{ kind: "image", file: path.join("screenshots", d.screenshot), mediaType: "image/png" }]) : []),
    ]),
    { type: "text" as const, text: prompt("autopilot-pick", { goal: round.axis ?? "", letters: drafts.map((d) => letter(d.position)).join(", ") }) },
  ];
  const value = JSON.parse(await generate({ step: "suggest", schema: PICK_SCHEMA, content }));
  const chosen = drafts.find((d) => letter(d.position) === String(value.letter).trim().toUpperCase()) ?? drafts[0]!;
  const reason = String(value.reason ?? "").trim().slice(0, 600) || "It best answered the round's goal.";
  db.transaction(() => {
    db.prepare(`DELETE FROM reactions WHERE kind='pick' AND draft_id IN (SELECT id FROM drafts WHERE round_id=?)`).run(roundId);
    db.prepare(`INSERT INTO reactions (id, draft_id, kind, text, by, created_at) VALUES (?, ?, 'pick', ?, 'agent', ?)`).run(newId(), chosen.id, reason, now());
  })();
}
