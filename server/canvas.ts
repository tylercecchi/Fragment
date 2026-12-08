import type Database from "better-sqlite3";
import type { Canvas, Concept, Manifestation, Relationship, Tangent, UsedManifestation } from "../shared/types.js";
import { now } from "./db.js";
import { listNotes } from "./queries.js";

type Row = Record<string, any>;

const toManifestation = (r: Row): Manifestation => ({
  id: r.id, conceptId: r.concept_id, description: r.description, source: r.source, status: r.status,
});

export const toConcept = (r: Row, manifestations: Manifestation[]): Concept => ({
  id: r.id,
  name: r.name,
  summary: r.summary,
  noteIds: JSON.parse(r.note_ids),
  x: r.x ?? 0,
  y: r.y ?? 0,
  width: r.width ?? 320,
  height: r.height ?? 240,
  source: r.source,
  status: r.status,
  question: r.question,
  manifestations: manifestations.filter((m) => m.conceptId === r.id),
});

export const toRelationship = (r: Row): Relationship => ({
  id: r.id,
  from: { kind: r.from_kind, id: r.from_id },
  to: { kind: r.to_kind, id: r.to_id },
  kind: r.kind,
  label: r.label,
  source: r.source,
  status: r.status,
  question: r.question,
});

const GRID = { x: 80, y: 80, columnWidth: 340, rowHeight: 170, columns: 4 };

/** Notes from before the canvas have no position. They start in a plain grid, newest first. */
function placeUnpositioned(db: Database.Database) {
  const loose = db
    .prepare(`SELECT id FROM notes WHERE deleted_at IS NULL AND x IS NULL ORDER BY created_at DESC, rowid DESC`)
    .all() as Row[];
  if (loose.length === 0) return;
  const bottom = (db.prepare(`SELECT MAX(y) y FROM notes WHERE x IS NOT NULL AND deleted_at IS NULL`).get() as Row).y;
  const top = bottom === null ? GRID.y : bottom + GRID.rowHeight * 1.5;
  const place = db.prepare(`UPDATE notes SET x=?, y=? WHERE id=?`);
  db.transaction(() => {
    loose.forEach((n, i) => {
      place.run(GRID.x + (i % GRID.columns) * GRID.columnWidth, top + Math.floor(i / GRID.columns) * GRID.rowHeight, n.id);
    });
  })();
}

export function liveNoteIds(db: Database.Database): Set<string> {
  return new Set((db.prepare(`SELECT id FROM notes WHERE deleted_at IS NULL`).all() as Row[]).map((r) => r.id));
}

export function getCanvas(db: Database.Database, projectId: string): Canvas {
  placeUnpositioned(db);
  const manifestations = (
    db.prepare(`SELECT * FROM manifestations WHERE status != 'dismissed' ORDER BY created_at`).all() as Row[]
  ).map(toManifestation);
  const live = liveNoteIds(db);
  const concepts = (db.prepare(`SELECT * FROM concepts WHERE status != 'dismissed' ORDER BY created_at`).all() as Row[])
    .map((r) => toConcept(r, manifestations))
    .map((c) => ({ ...c, noteIds: c.noteIds.filter((id) => live.has(id)) }));
  const conceptIds = new Set(concepts.map((c) => c.id));
  const exists = (kind: string, id: string) => (kind === "note" ? live.has(id) : conceptIds.has(id));
  const relationships = (
    db.prepare(`SELECT * FROM relationships WHERE status != 'dismissed' ORDER BY created_at`).all() as Row[]
  )
    .filter((r) => exists(r.from_kind, r.from_id) && exists(r.to_kind, r.to_id))
    .map(toRelationship);
  const tangents = (db.prepare(`SELECT * FROM tangents WHERE status != 'discarded' AND target_kind != 'draft' ORDER BY created_at`).all() as Row[]).map(
    (t): Tangent => ({
      id: t.id, target: { kind: t.target_kind, id: t.target_id }, move: t.move, text: t.text,
      status: t.status, noteId: t.note_id, createdAt: t.created_at,
    }),
  );
  return { notes: listNotes(db, projectId), concepts, relationships, tangents };
}

/** The manifestations each interpretation says it uses, as the designer will read them. */
export function usedManifestations(db: Database.Database, ids: string[]): UsedManifestation[] {
  if (ids.length === 0) return [];
  const get = db.prepare(
    `SELECT manifestations.id, manifestations.description, concepts.name FROM manifestations
     JOIN concepts ON concepts.id = manifestations.concept_id WHERE manifestations.id=?`,
  );
  return ids.flatMap((id) => {
    const r = get.get(id) as Row | undefined;
    return r ? [{ id: r.id, conceptName: r.name, description: r.description }] : [];
  });
}

export const pairKey = (a: { kind: string; id: string }, b: { kind: string; id: string }) =>
  [`${a.kind}:${a.id}`, `${b.kind}:${b.id}`].sort().join("|");

/**
 * The designer's structure wins. When the designer links two things, any tool-made link
 * between the same two is discarded, whether it was only suggested or already confirmed.
 */
export function discardToolLinksBetween(db: Database.Database, a: { kind: string; id: string }, b: { kind: string; id: string }) {
  const rows = db.prepare(`SELECT * FROM relationships WHERE source='tool' AND status != 'dismissed'`).all() as Row[];
  const key = pairKey(a, b);
  for (const r of rows) {
    if (pairKey({ kind: r.from_kind, id: r.from_id }, { kind: r.to_kind, id: r.to_id }) === key) {
      db.prepare(`UPDATE relationships SET status='dismissed' WHERE id=?`).run(r.id);
    }
  }
}

export { now };
