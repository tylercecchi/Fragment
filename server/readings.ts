import type Database from "better-sqlite3";
import { projectDb } from "./db.js";
import { generate, prompt } from "./model.js";
import { tradeoffsOf } from "./queries.js";
import { answerAssumption, callOnContext, weighTradeoff } from "./questions.js";
import { resolveSources } from "./sources.js";

/**
 * Reading a reaction as calls. A designer reacts in their own words ("I'd rather keep the confirm
 * tap"); Fragment works out which pieces of the design's context that answers — a trade-off, an
 * assumption, a change, a step — and records those calls, linked to the reaction so they show beside
 * it and can be undone. Only pieces still open are offered, and only what the reaction clearly
 * answers is read; most reactions settle nothing, and that's fine.
 */

type Row = Record<string, any>;
const letter = (n: number) => String.fromCharCode(65 + n);
const MAX_READS = 3;

const READS_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["reads"],
  properties: {
    reads: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["ref", "verdict"],
        properties: { ref: { type: "string" }, verdict: { type: "string", enum: ["like", "dislike"] } },
      },
    },
  },
};

/** One piece of a design's context that a reaction could answer, and how to record the answer. */
interface Piece {
  ref: string;
  /** How it's shown to the model. */
  text: string;
  apply: (like: boolean) => string | null | undefined;
}

/** The open pieces of a design's context: the ones the designer hasn't already answered. */
function openPieces(db: Database.Database, draftId: string): Piece[] {
  const d = db.prepare(
    `SELECT drafts.*, interpretations.rationale, interpretations.source, rounds.parent_draft_id parent
     FROM drafts JOIN interpretations ON interpretations.id = drafts.interpretation_id JOIN rounds ON rounds.id = drafts.round_id WHERE drafts.id=?`,
  ).get(draftId) as Row | undefined;
  if (!d) return [];
  const called = new Set((db.prepare(`SELECT ref FROM questions WHERE draft_id=? AND ref IS NOT NULL AND status='answered'`).all(draftId) as Row[]).map((q) => q.ref as string));
  const pieces: Piece[] = [];
  const call = (ref: string, about: string, claim: string) => {
    if (called.has(ref) || !claim.trim()) return;
    pieces.push({ ref, text: `${about}: ${claim}`, apply: (like) => callOnContext(db, draftId, { ref, about, claim, verdict: like ? "yes" : "no" }) });
  };

  tradeoffsOf(d).forEach((t, i) => {
    if (!t.cost || t.verdict) return;
    pieces.push({
      ref: `tradeoff:${i}`, text: `A trade-off: it gets ${t.favours}, and gives up ${t.cost}`,
      apply: (like) => {
        weighTradeoff(db, draftId, i, like ? "worth" : "not", true);
        return (JSON.parse((db.prepare(`SELECT tradeoffs FROM drafts WHERE id=?`).get(draftId) as Row).tradeoffs)[i] as Row)?.questionId;
      },
    });
  });
  (d.assumptions ? (JSON.parse(d.assumptions) as Row[]) : []).forEach((a, i) => {
    if (a.answer) return;
    pieces.push({
      ref: `assumption:${i}`, text: `An assumption (${a.question}): it went with ${a.assumed}`,
      apply: (like) => {
        answerAssumption(db, draftId, i, like ? "yes" : `I don't like this: ${a.assumed}`, true);
        return (JSON.parse((db.prepare(`SELECT assumptions FROM drafts WHERE id=?`).get(draftId) as Row).assumptions)[i] as Row)?.questionId;
      },
    });
  });
  const parent = d.parent ? db.prepare(
    `SELECT rounds.number, interpretations.position FROM drafts JOIN rounds ON rounds.id = drafts.round_id JOIN interpretations ON interpretations.id = drafts.interpretation_id WHERE drafts.id=?`,
  ).get(d.parent) as Row | undefined : undefined;
  const from = parent ? `${parent.number}${letter(parent.position)}` : "the design it builds on";
  (d.changes ? (JSON.parse(d.changes) as string[]) : []).forEach((c, i) => call(`change:${i}`, `a change from ${from}`, c));
  (d.interactions ? (JSON.parse(d.interactions) as Row[]) : []).forEach((x, i) => call(`interaction:${i}`, `what using “${x.what}” does`, x.does));
  if (d.source !== "designer" && d.rationale) call("why", "why this design is the way it is", d.rationale);
  resolveSources(db, d.sources ?? null)?.fromModel.forEach((m, i) => call(`from-model:${i}`, "a choice the model made on its own", m.what));
  return pieces;
}

/**
 * Reads one reaction against its design's open context and records what it answers. Returns how many
 * calls it made. Safe to call more than once: what's already answered isn't offered again.
 */
export async function readReaction(projectId: string, reactionId: string): Promise<number> {
  const db = projectDb(projectId);
  const r = db.prepare(`SELECT * FROM reactions WHERE id=?`).get(reactionId) as Row | undefined;
  if (!r || !["comment", "point", "reject", "nudge"].includes(r.kind) || !String(r.text ?? "").trim()) return 0;
  const pieces = openPieces(db, r.draft_id);
  if (pieces.length === 0) return 0;
  const what = r.kind === "reject" ? "rejected the design, saying" : r.kind === "nudge" ? "nudged the design" : r.kind === "point" ? `pointed at part of the design${r.element_path ? ` (${r.element_path})` : ""} and said` : "said about the design";
  const reply = await generate({
    step: "readReaction",
    schema: READS_SCHEMA,
    content: [{
      type: "text",
      text: `<reaction>\nThe designer ${what}: “${String(r.text).trim()}”\n</reaction>\n\n<context>\n${pieces.map((p) => `[${p.ref}] ${p.text}`).join("\n")}\n</context>\n\n${prompt("read-reaction", { max: MAX_READS })}`,
    }],
  });
  const byRef = new Map(pieces.map((p) => [p.ref, p]));
  const reads = (JSON.parse(reply).reads as { ref: string; verdict: string }[])
    .filter((x) => byRef.has(x.ref) && (x.verdict === "like" || x.verdict === "dislike"))
    .slice(0, MAX_READS);
  let made = 0;
  for (const read of reads) {
    const id = byRef.get(read.ref)!.apply(read.verdict === "like");
    if (id) {
      db.prepare(`UPDATE questions SET from_reaction=? WHERE id=?`).run(reactionId, id);
      made++;
    }
  }
  return made;
}
