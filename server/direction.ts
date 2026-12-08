import type Database from "better-sqlite3";
import { designTitle, type DirectionItem } from "../shared/types.js";
import { now } from "./db.js";

/**
 * Direction is what the designer says to steer a thread: comments, points, rejections' reasons,
 * nudges, answers to questions, and calls on what a round told them. Unlike rules (the harness,
 * which hold until removed), direction belongs to its moment: it reaches the next few rounds and
 * then expires, unless the designer renews it or makes it a rule.
 */

type Row = Record<string, any>;

/** How many rounds a piece of direction reaches after it's given. */
export const DIRECTION_ROUNDS = Number(process.env.FRAGMENT_DIRECTION_ROUNDS) || 6;

const KINDS = ["comment", "point", "reject", "nudge"] as const;

/**
 * The rounds that count toward expiry: candidates in this thread, not provocations. With `drawn`,
 * only rounds already drawn, so a round being built isn't counted against what it's sent.
 */
function roundTimes(db: Database.Database, screenId: string, threadId: string | null, drawn: boolean): string[] {
  return (db.prepare(
    `SELECT created_at FROM rounds WHERE screen_id=? AND thread_id IS ? AND trigger != 'tangent' AND status ${drawn ? "= 'done'" : "!= 'failed'"}`,
  ).all(screenId, threadId) as Row[]).map((r) => r.created_at as string);
}

const since = (times: string[], at: string) => times.filter((t) => t > at).length;

/** First sentence: "Worth it. Keep favouring…" reads as "Worth it". */
const firstSentence = (s: string) => s.split(/(?<=[.!?])\s/)[0]!.replace(/[.!?]$/, "");

/** What a stored answer was about and what the designer said, for each kind of answer. */
export function readAnswer(text: string, answer: string): Pick<DirectionItem, "kind" | "about" | "said" | "rule"> {
  const trade = text.match(/^A design favoured (.*?)(?:, at the cost of (.*?))?\. Is that trade worth it\?$/);
  if (trade) {
    const [, favours, cost] = trade;
    const said = firstSentence(answer);
    const rule = said === "Worth it" ? `Favour ${favours}${cost ? ` over ${cost}` : ""}`
      : said === "Not worth it" ? (cost ? `Don't give up ${cost} for ${favours}` : `Don't favour ${favours}`)
      : `Keep ${favours}${cost ? ` without giving up ${cost}` : ""}`;
    return { kind: "tradeoff", about: `Gets ${favours}${cost ? `, gives up ${cost}` : ""}`, said, rule };
  }
  const reading = text.match(/^The tool read "(.*)" as: (.*)\. Is that right\?$/s);
  if (reading) {
    const said = answer.replace(/^Not quite\.\s*/, "");
    return { kind: "reading", about: `It read “${reading[1]}” as: ${reading[2]}`, said, rule: said };
  }
  const assumed = text.match(/^(.*) \(a design assumed: (.*)\)$/s);
  if (assumed) {
    const said = answer.replace(/^Yes: /, "");
    return { kind: "assumption", about: assumed[1]!, said, rule: `${assumed[1]} ${said}` };
  }
  const context = text.match(/^On (.+?), the model said: (.*)\. Is that right\?$/s);
  if (context) {
    const yes = /^(Yes|I like)/.test(answer);
    const why = answer.replace(/^(Not quite|No, not this|I don't like this)\.\s*/, "");
    const about = `${context[1]![0]!.toUpperCase()}${context[1]!.slice(1)}: ${context[2]}`;
    return { kind: "context", about, said: yes ? "Liked" : why ? `Didn’t like: ${why}` : "Didn’t like", rule: yes || !why ? context[2]! : why };
  }
  return { kind: "answer", about: text, said: answer, rule: `${text} ${answer}` };
}

/** Everything said to steer this thread on this screen, with how long each has left. */
export function directionFor(db: Database.Database, screenId: string, threadId: string | null, drawn = false): DirectionItem[] {
  const times = roundTimes(db, screenId, threadId, drawn);
  const left = (at: string) => Math.max(0, DIRECTION_ROUNDS - since(times, at));
  const items: DirectionItem[] = [];
  const reactions = db.prepare(
    `SELECT reactions.*, rounds.number, rounds.id round_id, interpretations.position, interpretations.label i_label, interpretations.answer i_answer FROM reactions
     JOIN drafts ON drafts.id = reactions.draft_id JOIN rounds ON rounds.id = drafts.round_id
     JOIN interpretations ON interpretations.id = drafts.interpretation_id
     WHERE rounds.screen_id=? AND rounds.thread_id IS ? AND reactions.kind IN (${KINDS.map(() => "?").join(",")}) AND trim(reactions.text) != '' AND reactions.dropped_at IS NULL`,
  ).all(screenId, threadId, ...KINDS) as Row[];
  for (const r of reactions) {
    const givenAt = r.renewed_at ?? r.created_at;
    const said = String(r.text).trim();
    items.push({
      id: r.id, source: "reaction", kind: r.kind, about: null, said, rule: said.replace(/\n/g, "; "), ruleIsDont: r.kind === "reject",
      round: r.number, roundId: r.round_id, draftId: r.draft_id, letter: designTitle(r.i_label, r.i_answer, 40),
      givenAt, roundsLeft: left(givenAt), expired: left(givenAt) === 0, viaReaction: false,
    });
  }
  const answers = db.prepare(
    `SELECT questions.*, rounds.number, interpretations.position, interpretations.label i_label, interpretations.answer i_answer FROM questions JOIN rounds ON rounds.id = questions.round_id
     LEFT JOIN drafts ON drafts.id = questions.draft_id LEFT JOIN interpretations ON interpretations.id = drafts.interpretation_id
     WHERE rounds.screen_id=? AND rounds.thread_id IS ? AND questions.status='answered' AND questions.dropped_at IS NULL`,
  ).all(screenId, threadId) as Row[];
  for (const q of answers) {
    const givenAt = q.renewed_at ?? q.answered_at ?? q.created_at;
    const read = readAnswer(q.text, q.answer ?? "");
    // An answer after a pick is about the round, not one design.
    const onDesign = read.kind !== "answer" && read.kind !== "reading" && q.draft_id;
    items.push({
      id: q.id, source: "question", ...read, ruleIsDont: read.kind === "context" && read.said === "Didn’t like",
      round: q.number, roundId: q.round_id, draftId: onDesign ? q.draft_id : null, letter: onDesign && q.position != null ? designTitle(q.i_label, q.i_answer, 40) : null,
      givenAt, roundsLeft: left(givenAt), expired: left(givenAt) === 0, viaReaction: !!q.from_reaction,
    });
  }
  return items.sort((a, b) => Number(a.expired) - Number(b.expired) || b.givenAt.localeCompare(a.givenAt));
}

/** The ids of what the next round is still sent. */
export function liveDirection(db: Database.Database, screenId: string, threadId: string | null): Set<string> {
  return new Set(directionFor(db, screenId, threadId, true).filter((d) => !d.expired).map((d) => d.id));
}

/** Starts a piece of direction's count again. */
export function renewDirection(db: Database.Database, source: "reaction" | "question", id: string): boolean {
  const table = source === "reaction" ? "reactions" : "questions";
  return db.prepare(`UPDATE ${table} SET renewed_at=? WHERE id=?`).run(now(), id).changes > 0;
}

/**
 * Takes a piece of direction out: it stops steering and leaves the list. A call on a design's
 * trade-off or assumption is cleared from the design too, so it doesn't still read "You said…".
 */
export function removeDirection(db: Database.Database, source: "reaction" | "question", id: string): boolean {
  if (source === "reaction") return db.prepare(`UPDATE reactions SET dropped_at=? WHERE id=?`).run(now(), id).changes > 0;
  const q = db.prepare(`SELECT draft_id, ref FROM questions WHERE id=?`).get(id) as Row | undefined;
  if (!q) return false;
  // A call on a piece of context is cleared from the design with it.
  if (q.ref) return db.prepare(`DELETE FROM questions WHERE id=?`).run(id).changes > 0;
  return db.transaction(() => {
    if (q.draft_id) {
      const d = db.prepare(`SELECT tradeoffs, assumptions FROM drafts WHERE id=?`).get(q.draft_id) as Row | undefined;
      for (const col of ["tradeoffs", "assumptions"] as const) {
        if (!d?.[col]) continue;
        const list = JSON.parse(d[col]) as Row[];
        const item = list.find((x) => x.questionId === id);
        if (!item) continue;
        delete item.questionId;
        if (col === "tradeoffs") item.verdict = null; else item.answer = null;
        db.prepare(`UPDATE drafts SET ${col}=? WHERE id=?`).run(JSON.stringify(list), q.draft_id);
        db.prepare(`DELETE FROM questions WHERE id=?`).run(id);
        return true;
      }
    }
    return db.prepare(`UPDATE questions SET dropped_at=? WHERE id=?`).run(now(), id).changes > 0;
  })();
}
