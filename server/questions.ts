import type Database from "better-sqlite3";
import { buildBundle, toContent } from "./context.js";
import { newId, now, projectDb } from "./db.js";
import { liveDirection } from "./direction.js";
import { GenerationError, generate, prompt } from "./model.js";
import type { TradeoffVerdict } from "../shared/types.js";

/**
 * Questions between rounds, like the canvas's: once the designer picks the closest, the tool asks
 * a few probing questions about where to take it. The designer answers, skips, or turns an answer
 * into a rule, a goal or a note. Answers go into the next rounds in the designer's words.
 */

type Row = Record<string, any>;

const MAX_QUESTIONS = 3;

const QUESTIONS_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["questions"],
  properties: {
    questions: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["text", "choices"],
        properties: { text: { type: "string" }, choices: { type: "array", items: { type: "string" } } },
      },
    },
  },
};

const pickedIn = (db: Database.Database, roundId: string) =>
  (db.prepare(
    `SELECT reactions.draft_id id, reactions.by FROM reactions JOIN drafts ON drafts.id = reactions.draft_id WHERE drafts.round_id=? AND reactions.kind='pick'`,
  ).get(roundId) as Row | undefined);

/** Questions still waiting go when the pick changes: they were about a different design. */
export function clearOpenQuestions(db: Database.Database, roundId: string) {
  db.prepare(`DELETE FROM questions WHERE round_id=? AND status='open'`).run(roundId);
  db.prepare(`UPDATE rounds SET asking=NULL WHERE id=?`).run(roundId);
}

/** Asks about the design the designer picked. Runs in the background; the round shows it's asking. */
export async function askAfterPick(projectId: string, roundId: string): Promise<void> {
  const db = projectDb(projectId);
  const round = db.prepare(`SELECT * FROM rounds WHERE id=?`).get(roundId) as Row | undefined;
  const pick = round && pickedIn(db, roundId);
  if (!round || !pick || pick.by === "agent") return;
  db.prepare(`UPDATE rounds SET asking='asking' WHERE id=?`).run(roundId);
  try {
    const bundle = buildBundle(db, round.screen_id, { trigger: "pick", parentDraftId: pick.id, triggerReactionId: null, threadId: round.thread_id });
    const before = (db.prepare(
      `SELECT questions.text, questions.answer, questions.status FROM questions JOIN rounds ON rounds.id = questions.round_id
       WHERE rounds.screen_id=? AND rounds.thread_id IS ? ORDER BY questions.created_at`,
    ).all(round.screen_id, round.thread_id) as Row[])
      .map((q) => `- ${q.text}${q.status === "answered" ? ` (answered: ${q.answer})` : q.status === "skipped" ? " (skipped)" : ""}`);
    const reply = await generate({
      step: "suggest",
      schema: QUESTIONS_SCHEMA,
      content: [
        ...toContent(projectId, bundle.blocks),
        { type: "text", text: `<asked_before>\n${before.join("\n") || "(none)"}\n</asked_before>\n\n${prompt("questions", { max: MAX_QUESTIONS })}` },
      ],
    });
    // The designer may have picked something else while this was written. Then it's about the wrong design.
    if (pickedIn(db, roundId)?.id !== pick.id) return;
    const asked = (JSON.parse(reply).questions as { text: string; choices: string[] }[])
      .filter((q) => typeof q.text === "string" && q.text.trim())
      .slice(0, MAX_QUESTIONS);
    const insert = db.prepare(`INSERT INTO questions (id, round_id, draft_id, text, choices, created_at) VALUES (?, ?, ?, ?, ?, ?)`);
    db.transaction(() => {
      db.prepare(`DELETE FROM questions WHERE round_id=? AND status='open'`).run(roundId);
      for (const q of asked) {
        const choices = (Array.isArray(q.choices) ? q.choices : []).map((c) => String(c).trim().slice(0, 80)).filter(Boolean).slice(0, 3);
        insert.run(newId(), roundId, pick.id, q.text.trim().slice(0, 400), JSON.stringify(choices), now());
      }
      db.prepare(`UPDATE rounds SET asking=NULL WHERE id=?`).run(roundId);
    })();
  } catch (error) {
    console.error(`Questions failed for round ${roundId}:`, (error as Error).message);
    db.prepare(`UPDATE rounds SET asking='failed' WHERE id=?`).run(roundId);
  }
}

export function answerQuestion(db: Database.Database, id: string, answer: string) {
  const text = answer.trim().slice(0, 1000);
  if (!text) throw new GenerationError("Write an answer first, or skip it.");
  const r = db.prepare(`UPDATE questions SET answer=?, status='answered', answered_at=? WHERE id=?`).run(text, now(), id);
  if (r.changes === 0) throw new GenerationError("That question is gone.");
}

/** Answers given in a round's context (assumptions settled, readings corrected) are marked so, and shown where they were given. */
export const CONTEXT_MARK = '["#context"]';

/**
 * Keeps the designer's answer to something a design told them as an answered question, so it
 * reaches every later round in their words. Changing it replaces the one before, so the rounds
 * after hear only the latest; null takes it back.
 */
/** Marks a call made with a thumb: a lighter signal, which the rounds after weigh rather than follow. */
const THUMB_CHOICES = '["#context","#thumb"]';

function keepAnswer(db: Database.Database, roundId: string, draftId: string, questionId: string | undefined, text: string, answer: string | null, thumb = false): string | undefined {
  if (questionId) db.prepare(`DELETE FROM questions WHERE id=?`).run(questionId);
  if (answer === null) return undefined;
  const id = newId();
  db.prepare(`INSERT INTO questions (id, round_id, draft_id, text, choices, answer, status, created_at, answered_at) VALUES (?, ?, ?, ?, ?, ?, 'answered', ?, ?)`)
    .run(id, roundId, draftId, text, thumb ? THUMB_CHOICES : '["#context"]', answer, now(), now());
  return id;
}

type StoredAssumption = { question: string; assumed: string; alternative?: string | null; answer: string | null; questionId?: string };

/**
 * The designer settles something a design assumed: "yes" keeps it, anything else is their answer,
 * and null takes the answer back. With a thumb, it's a lighter signal (see answerLine).
 */
export function answerAssumption(db: Database.Database, draftId: string, index: number, answer: string | null, thumb = false) {
  const text = answer === null ? null : answer.trim().slice(0, 1000);
  if (text === "") throw new GenerationError("Write an answer first.");
  const draft = db.prepare(`SELECT round_id, assumptions FROM drafts WHERE id=?`).get(draftId) as Row | undefined;
  const list = draft?.assumptions ? (JSON.parse(draft.assumptions) as StoredAssumption[]) : [];
  const item = list[index];
  if (!draft || !item) throw new GenerationError("That assumption is gone.");
  db.transaction(() => {
    item.answer = text;
    item.questionId = keepAnswer(db, draft.round_id, draftId, item.questionId, `${item.question} (a design assumed: ${item.assumed})`,
      text === null ? null : text === "yes" ? `Yes: ${item.assumed}` : text, thumb);
    if (!item.questionId) delete item.questionId;
    db.prepare(`UPDATE drafts SET assumptions=? WHERE id=?`).run(JSON.stringify(list), draftId);
  })();
}

type StoredTradeoff = { favours: string; cost: string | null; verdict?: TradeoffVerdict | null; against?: unknown; questionId?: string };

/** How each way of weighing a trade-off reads to the rounds after, in plain words. */
const VERDICT_ANSWER: Record<TradeoffVerdict, (t: StoredTradeoff) => string> = {
  worth: (t) => `Worth it. Keep favouring ${t.favours}${t.cost ? `; giving up ${t.cost} is fine` : ""}.`,
  not: (t) => `Not worth it. ${t.cost ? `Don't give up ${t.cost}; get it back, even if that means less of ${t.favours}` : `Don't favour ${t.favours}`}.`,
  both: (t) => `Have both. Keep ${t.favours}${t.cost ? ` without giving up ${t.cost}` : ""}; find a design that doesn't make this trade.`,
};

/** The designer weighs a trade-off a design makes. Null takes it back. With a thumb, it's a lighter signal. */
export function weighTradeoff(db: Database.Database, draftId: string, index: number, verdict: TradeoffVerdict | null, thumb = false) {
  if (verdict !== null && !(verdict in VERDICT_ANSWER)) throw new GenerationError("Say whether it's worth it, not worth it, or both.");
  const draft = db.prepare(`SELECT round_id, tradeoffs, bet, cost FROM drafts WHERE id=?`).get(draftId) as Row | undefined;
  // A design drawn before several were named has its one bet and cost, kept from now on as a list.
  const list: StoredTradeoff[] = draft?.tradeoffs ? JSON.parse(draft.tradeoffs) : draft?.bet ? [{ favours: draft.bet, cost: draft.cost ?? null }] : [];
  const item = list[index];
  if (!draft || !item) throw new GenerationError("That trade-off is gone.");
  db.transaction(() => {
    item.verdict = verdict;
    item.questionId = keepAnswer(db, draft.round_id, draftId, item.questionId,
      `A design favoured ${item.favours}${item.cost ? `, at the cost of ${item.cost}` : ""}. Is that trade worth it?`,
      verdict === null ? null : VERDICT_ANSWER[verdict](item), thumb);
    if (!item.questionId) delete item.questionId;
    db.prepare(`UPDATE drafts SET tradeoffs=? WHERE id=?`).run(JSON.stringify(list), draftId);
  })();
}

/**
 * The designer's call on any other piece of context a design gave them: a change, a goal it says
 * it meets, an interaction, where a choice came from. "yes" says it's right; "no" says it isn't,
 * with what they'd have instead if they say. It's kept like any answer, so it steers the next
 * rounds as direction. null takes it back.
 */
export function callOnContext(db: Database.Database, draftId: string, call: { ref: string; about: string; claim: string; verdict: "yes" | "no" | null; why?: string }): string | null {
  const ref = call.ref.trim().slice(0, 80);
  const about = call.about.trim().replace(/[.:]+$/, "").slice(0, 200);
  const claim = call.claim.trim().replace(/[.!?]+$/, "").slice(0, 1000);
  if (!ref || !about || !claim) throw new GenerationError("Say which part of the design it's about.");
  if (call.verdict !== null && call.verdict !== "yes" && call.verdict !== "no") throw new GenerationError("Say whether it's right or not quite.");
  const draft = db.prepare(`SELECT round_id FROM drafts WHERE id=?`).get(draftId) as Row | undefined;
  if (!draft) throw new GenerationError("That design is gone.");
  const why = (call.why ?? "").trim().slice(0, 1000);
  return db.transaction(() => {
    const before = db.prepare(`SELECT id FROM questions WHERE draft_id=? AND ref=?`).all(draftId, ref) as Row[];
    for (const q of before) db.prepare(`DELETE FROM questions WHERE id=?`).run(q.id);
    if (call.verdict === null) return null;
    const id = newId();
    db.prepare(`INSERT INTO questions (id, round_id, draft_id, text, choices, answer, status, created_at, answered_at, ref) VALUES (?, ?, ?, ?, '["#context","#thumb"]', ?, 'answered', ?, ?, ?)`)
      .run(id, draft.round_id, draftId, `On ${about}, the model said: ${claim}. Is that right?`,
        call.verdict === "yes" ? "I like this." : `I don't like this.${why ? ` ${why}` : ""}`, now(), now(), ref);
    return id;
  })();
}

/** The designer corrects how the tool read something of theirs. Kept as an answer, in their words. */
export function correctReading(db: Database.Database, roundId: string, index: number, correction: string) {
  const text = correction.trim().slice(0, 1000);
  if (!text) throw new GenerationError("Write what you meant first.");
  const round = db.prepare(`SELECT understood FROM rounds WHERE id=?`).get(roundId) as Row | undefined;
  const list = round?.understood ? (JSON.parse(round.understood) as { heard: string; took: string; correction: string | null }[]) : [];
  const item = list[index];
  if (!round || !item) throw new GenerationError("That reading is gone.");
  item.correction = text;
  db.transaction(() => {
    db.prepare(`UPDATE rounds SET understood=? WHERE id=?`).run(JSON.stringify(list), roundId);
    db.prepare(`INSERT INTO questions (id, round_id, draft_id, text, choices, answer, status, created_at, answered_at) VALUES (?, ?, NULL, ?, '["#context"]', ?, 'answered', ?, ?)`)
      .run(newId(), roundId, `The tool read "${item.heard}" as: ${item.took}. Is that right?`, `Not quite. ${text}`, now(), now());
  })();
}

const ALTERNATIVES_SCHEMA = {
  type: "object", additionalProperties: false, required: ["alternatives"],
  properties: { alternatives: { type: "array", items: { type: "string" } } },
};

/**
 * For assumptions recorded before each came with a second choice: asks the model, once, for the
 * most likely other answer to each, so the designer always has two to choose between.
 */
const filling = new Set<string>();
export async function fillAlternatives(projectId: string, draftId: string): Promise<void> {
  if (filling.has(draftId)) return;
  const db = projectDb(projectId);
  const row = db.prepare(`SELECT assumptions FROM drafts WHERE id=?`).get(draftId) as Row | undefined;
  const list = row?.assumptions ? (JSON.parse(row.assumptions) as StoredAssumption[]) : [];
  const missing = list.map((a, i) => ({ a, i })).filter(({ a }) => !a.alternative && !a.answer);
  if (missing.length === 0) return;
  filling.add(draftId);
  try {
    const reply = await generate({
      step: "parti",
      schema: ALTERNATIVES_SCHEMA,
      content: [{ type: "text", text: [
        "A design made these choices without the designer, and asks them to settle each one. For each, give the most likely other answer: the one the designer would pick if they disagree. A few words each, in the same order. Make each a real alternative, not a hedge.",
        ...missing.map(({ a }, n) => `${n + 1}. ${a.question}\n   It went with: ${a.assumed}`),
      ].join("\n\n") }],
    });
    const alternatives = (JSON.parse(reply).alternatives ?? []) as unknown[];
    const fresh = JSON.parse((db.prepare(`SELECT assumptions FROM drafts WHERE id=?`).get(draftId) as Row).assumptions) as typeof list;
    missing.forEach(({ i }, n) => {
      const alt = alternatives[n];
      if (fresh[i] && !fresh[i]!.alternative && typeof alt === "string" && alt.trim()) fresh[i]!.alternative = alt.trim().slice(0, 160);
    });
    db.prepare(`UPDATE drafts SET assumptions=? WHERE id=?`).run(JSON.stringify(fresh), draftId);
  } finally {
    filling.delete(draftId);
  }
}

export function skipQuestion(db: Database.Database, id: string) {
  db.prepare(`UPDATE questions SET status='skipped', answered_at=? WHERE id=?`).run(now(), id);
}

/** The designer's answers in this thread on this screen, for every round after. Their words. */
export function answerBlock(db: Database.Database, screenId: string, threadId: string | null): string {
  // Every answer still live, however many: answers are direction, and expire by rounds, not by count.
  const live = liveDirection(db, screenId, threadId);
  const rows = (db.prepare(
    `SELECT questions.id, questions.text, questions.answer, questions.choices, rounds.number FROM questions JOIN rounds ON rounds.id = questions.round_id
     WHERE rounds.screen_id=? AND rounds.thread_id IS ? AND questions.status='answered' ORDER BY coalesce(questions.renewed_at, questions.answered_at) DESC`,
  ).all(screenId, threadId) as Row[]).filter((r) => live.has(r.id));
  if (rows.length === 0) return "";
  return [
    "<answers>",
    "The designer's calls, newest first: what they liked and didn't like in the designs so far, and how they answered the tool's questions. Answers they chose or wrote are their own direction: follow them as firmly as their notes. Likes and dislikes (a quick thumbs up or down) are lighter: weigh them, and lean the way they point unless this round's goal calls for something else. Where a newer call disagrees with an older one, the newer wins.",
    ...rows.map(answerLine),
    "</answers>",
  ].join("\n");
}

/**
 * One call, in plain words for the model. A thumb (a like or dislike on a piece of a design) is an
 * input to weigh: lean toward keeping it, or away from it. Anything else is the question and the
 * designer's answer, which is followed.
 */
const LEAN_TOWARD = "Lean toward keeping it.";
const LEAN_AWAY = "Lean away from it, unless this round's goal calls for it";
function answerLine(r: Row): string {
  const answer = String(r.answer);
  const piece = String(r.text).match(/^On (.+?), the model said: (.*)\. Is that right\?$/s);
  if (piece) {
    const [, about, claim] = piece;
    const likes = /^(Yes|I like)/.test(answer);
    const why = answer.replace(/^(Yes[^.]*|I like this|I don't like this|No, not this|Not quite)\.\s*/, "").trim();
    return likes
      ? `- After round ${r.number}, the designer liked this (${about}): "${claim}". ${LEAN_TOWARD}`
      : `- After round ${r.number}, the designer didn't like this (${about}): "${claim}". ${LEAN_AWAY}${why ? `; they'd rather: ${why}` : ""}.`;
  }
  if (String(r.choices ?? "").includes("#thumb")) {
    // A trade-off or assumption, with a thumb: what the design did, and which way the designer leans.
    const likes = /^(Yes|Worth it|I like)/.test(answer);
    const what = String(r.text).replace(/\s*Is that trade worth it\?$/, "").trim();
    return likes
      ? `- After round ${r.number}, the designer liked this: ${what} ${LEAN_TOWARD}`
      : `- After round ${r.number}, the designer didn't like this: ${what} ${LEAN_AWAY}.`;
  }
  return `- After round ${r.number}, asked: ${r.text}\n  The designer answered: ${answer}`;
}
