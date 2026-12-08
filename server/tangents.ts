import type Database from "better-sqlite3";
import path from "node:path";
import { TANGENT_MOVES, type TangentMove } from "../shared/types.js";
import { noteBlocks, toContent } from "./context.js";
import { newId, now, projectDb } from "./db.js";
import { GenerationError, generate, prompt } from "./model.js";

type Row = Record<string, any>;

export const MOVES = Object.keys(TANGENT_MOVES) as TangentMove[];

const PHRASES: Record<string, string> = {
  supports: "supports", tension: "is in tension with", example: "is an example of", refines: "refines", opposite: "is the opposite of",
};

const TANGENT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["tangents"],
  properties: {
    tangents: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["move", "text"],
        properties: { move: { type: "string", enum: MOVES }, text: { type: "string" } },
      },
    },
  },
};

export type TargetKind = "note" | "concept" | "relationship" | "draft";

/** What the tangents are about, written out for the model. Returns null if it no longer exists. */
function describeTarget(db: Database.Database, kind: TargetKind, id: string): string | null {
  const noteText = (noteId: string) =>
    (db.prepare(`SELECT text FROM notes WHERE id=? AND deleted_at IS NULL`).get(noteId) as Row | undefined)?.text as string | undefined;
  const conceptName = (conceptId: string) =>
    (db.prepare(`SELECT name FROM concepts WHERE id=?`).get(conceptId) as Row | undefined)?.name as string | undefined;

  if (kind === "note") {
    const text = noteText(id);
    return text === undefined ? null : `<target kind="note">\n${text}\n</target>`;
  }
  if (kind === "concept") {
    const c = db.prepare(`SELECT * FROM concepts WHERE id=? AND status != 'dismissed'`).get(id) as Row | undefined;
    if (!c) return null;
    const notes = (JSON.parse(c.note_ids) as string[]).flatMap((n) => (noteText(n) !== undefined ? [`- ${noteText(n)}`] : []));
    const ways = (db.prepare(`SELECT description FROM manifestations WHERE concept_id=? AND status='confirmed'`).all(id) as Row[])
      .map((m) => `- ${m.description}`);
    return [
      `<target kind="concept" name=${JSON.stringify(c.name)}>`,
      c.summary ? `The designer's summary: ${c.summary}` : "",
      notes.length ? `Its notes:\n${notes.join("\n")}` : "",
      ways.length ? `Ways it already shows up on screen:\n${ways.join("\n")}` : "",
      `</target>`,
    ].filter(Boolean).join("\n");
  }
  if (kind === "draft") {
    const d = db.prepare(
      `SELECT interpretations.label, interpretations.rationale, drafts.parti, drafts.interactions FROM drafts
       JOIN interpretations ON interpretations.id = drafts.interpretation_id WHERE drafts.id=? AND drafts.status='ready'`,
    ).get(id) as Row | undefined;
    if (!d) return null;
    const parti = d.parti ? (JSON.parse(d.parti) as { idea: string }).idea : "";
    const interactions = d.interactions ? (JSON.parse(d.interactions) as { what: string; does: string }[]).map((i) => `- ${i.what}: ${i.does}`) : [];
    return [
      `<target kind="design" label=${JSON.stringify(d.label)}>`,
      `What it tries: ${d.rationale}`,
      parti ? `Its organizing idea: ${parti}` : "",
      interactions.length ? `What it does when used:\n${interactions.join("\n")}` : "",
      "Its screenshot follows.",
      `</target>`,
    ].filter(Boolean).join("\n");
  }
  const r = db.prepare(`SELECT * FROM relationships WHERE id=? AND status != 'dismissed'`).get(id) as Row | undefined;
  if (!r) return null;
  const end = (k: string, i: string) => (k === "note" ? `"${noteText(i) ?? "a note"}"` : `the concept "${conceptName(i) ?? "?"}"`);
  const phrase = r.kind === "custom" ? `— ${r.label} —` : PHRASES[r.kind];
  return `<target kind="connection">\n${end(r.from_kind, r.from_id)} ${phrase} ${end(r.to_kind, r.to_id)}\n</target>`;
}

/** Asks for tangents on a note, concept or connection: one per requested move, labelled with it. */
export async function askForTangents(projectId: string, kind: TargetKind, id: string, moves: TangentMove[]): Promise<void> {
  const db = projectDb(projectId);
  const target = describeTarget(db, kind, id);
  if (!target) throw new GenerationError(kind === "draft" ? "That design isn't drawn." : "That is no longer on the canvas.");
  const shot = kind === "draft" ? (db.prepare(`SELECT screenshot FROM drafts WHERE id=?`).get(id) as Row | undefined)?.screenshot as string | undefined : undefined;
  const wanted = moves.length ? [...new Set(moves.filter((m) => MOVES.includes(m)))] : MOVES;
  const earlier = (db.prepare(`SELECT move, text, status FROM tangents WHERE target_kind=? AND target_id=? ORDER BY created_at`).all(kind, id) as Row[])
    .map((t) => `- (${t.status === "suggested" ? "offered" : t.status}) ${t.move}: ${t.text}`);
  const live = (db.prepare(`SELECT id FROM notes WHERE deleted_at IS NULL`).all() as Row[]).map((r) => r.id as string);

  const reply = await generate({
    step: "tangent",
    schema: TANGENT_SCHEMA,
    content: [
      ...toContent(projectId, noteBlocks(db, live)),
      ...(shot ? toContent(projectId, [{ kind: "image", file: path.join("screenshots", shot), mediaType: "image/png" }]) : []),
      {
        type: "text",
        text: [
          target,
          `<earlier>\n${earlier.join("\n") || "(none)"}\n</earlier>`,
          prompt("tangent", { kind: kind === "relationship" ? "connection" : kind === "draft" ? "design" : kind, moves: wanted.join(", ") }),
        ].join("\n\n"),
      },
    ],
  });
  const seen = new Set<string>();
  const fresh = (JSON.parse(reply).tangents as { move: TangentMove; text: string }[]).filter((t) => {
    if (!wanted.includes(t.move) || !t.text.trim() || seen.has(t.move)) return false;
    seen.add(t.move);
    return true;
  });
  if (fresh.length === 0) throw new GenerationError("The model returned no tangents. Try again.");
  const insert = db.prepare(
    `INSERT INTO tangents (id, target_kind, target_id, move, text, status, created_at) VALUES (?, ?, ?, ?, ?, 'suggested', ?)`,
  );
  db.transaction(() => fresh.forEach((t) => insert.run(newId(), kind, id, t.move, t.text.trim(), now())))();
}
