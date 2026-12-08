import type Database from "better-sqlite3";
import { liveNoteIds, pairKey } from "./canvas.js";
import { noteBlocks, toContent } from "./context.js";
import { newId, now, projectDb } from "./db.js";
import { GenerationError, generate, prompt } from "./model.js";

type Row = Record<string, any>;

/** The spec's throttle: never more than this many tool suggestions waiting at once. */
export const MAX_OPEN_SUGGESTIONS = 3;
const KINDS = ["supports", "tension", "example", "refines", "opposite"];

const endpointSchema = {
  type: "object",
  additionalProperties: false,
  required: ["kind", "id"],
  properties: { kind: { type: "string", enum: ["note", "concept"] }, id: { type: "string" } },
};

const SUGGEST_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["concepts", "relationships"],
  properties: {
    concepts: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["name", "noteIds", "question"],
        properties: { name: { type: "string" }, noteIds: { type: "array", items: { type: "string" } }, question: { type: "string" } },
      },
    },
    relationships: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["from", "to", "kind", "question"],
        properties: {
          from: endpointSchema,
          to: endpointSchema,
          kind: { type: "string", enum: KINDS },
          question: { type: "string" },
        },
      },
    },
  },
};

const MANIFEST_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["manifestations"],
  properties: { manifestations: { type: "array", items: { type: "string" } } },
};

export function openSuggestionCount(db: Database.Database): number {
  const c = (db.prepare(`SELECT COUNT(*) n FROM concepts WHERE source='tool' AND status='suggested'`).get() as Row).n;
  const r = (db.prepare(`SELECT COUNT(*) n FROM relationships WHERE source='tool' AND status='suggested'`).get() as Row).n;
  return c + r;
}

const running = new Set<string>();

interface Proposed {
  concepts: { name: string; noteIds: string[]; question: string }[];
  relationships: { from: { kind: string; id: string }; to: { kind: string; id: string }; kind: string; question: string }[];
}

/**
 * Asks the model to notice structure the designer hasn't drawn. Suggestions wait in the
 * margin as questions. Anything already drawn, already suggested, or ever dismissed is
 * filtered out here, whatever the model says, so dismissed suggestions never return.
 */
export async function refreshSuggestions(projectId: string): Promise<void> {
  if (running.has(projectId)) return;
  const db = projectDb(projectId);
  const slots = MAX_OPEN_SUGGESTIONS - openSuggestionCount(db);
  const live = liveNoteIds(db);
  if (slots <= 0 || live.size < 2) return;
  running.add(projectId);
  try {
    const concepts = db.prepare(`SELECT * FROM concepts ORDER BY created_at`).all() as Row[];
    const relationships = db.prepare(`SELECT * FROM relationships ORDER BY created_at`).all() as Row[];
    const conceptName = new Map(concepts.map((c) => [c.id, c.name as string]));
    const end = (kind: string, id: string) => (kind === "note" ? `note ${id}` : `concept ${id} ("${conceptName.get(id)}")`);
    const describeConcept = (c: Row) => `- concept ${c.id} "${c.name}": notes ${JSON.parse(c.note_ids).join(", ")}${c.summary ? `. Summary: ${c.summary}` : ""}`;
    const describeLink = (r: Row) => `- ${end(r.from_kind, r.from_id)} ${r.kind === "custom" ? r.label : r.kind} ${end(r.to_kind, r.to_id)}`;

    const current = (rows: Row[]) => rows.filter((r) => r.status !== "dismissed");
    const turnedDown = [
      ...concepts.filter((c) => c.status === "dismissed" && c.source === "tool").map(describeConcept),
      ...relationships.filter((r) => r.status === "dismissed" && r.source === "tool").map(describeLink),
    ];
    const text = [
      `<concepts>\n${current(concepts).map(describeConcept).join("\n") || "(none yet)"}\n</concepts>`,
      `<connections>\n${current(relationships).map(describeLink).join("\n") || "(none yet)"}\n</connections>`,
      `<turned_down>\n${turnedDown.join("\n") || "(none)"}\n</turned_down>`,
      prompt("suggest", { count: slots }),
    ].join("\n\n");

    const reply = await generate({
      step: "suggest",
      schema: SUGGEST_SCHEMA,
      content: [...toContent(projectId, noteBlocks(db, [...live])), { type: "text", text }],
    });
    const proposed = JSON.parse(reply) as Proposed;
    storeSuggestions(db, proposed, slots, concepts, relationships, live);
  } finally {
    running.delete(projectId);
  }
}

export function storeSuggestions(
  db: Database.Database, proposed: Proposed, slots: number, concepts: Row[], relationships: Row[], live: Set<string>,
) {
  const liveConcepts = new Set(concepts.filter((c) => c.status !== "dismissed").map((c) => c.id));
  const exists = (e: { kind: string; id: string }) => (e.kind === "note" ? live.has(e.id) : liveConcepts.has(e.id));
  const takenPairs = new Set(
    relationships.map((r) => pairKey({ kind: r.from_kind, id: r.from_id }, { kind: r.to_kind, id: r.to_id })),
  );
  const setKey = (ids: string[]) => [...new Set(ids)].sort().join(",");
  const takenSets = new Set(concepts.map((c) => setKey(JSON.parse(c.note_ids))));
  const grouped = concepts.filter((c) => c.status !== "dismissed").map((c) => new Set(JSON.parse(c.note_ids) as string[]));

  const insertConcept = db.prepare(
    `INSERT INTO concepts (id, name, note_ids, source, status, question, created_at) VALUES (?, ?, ?, 'tool', 'suggested', ?, ?)`,
  );
  const insertLink = db.prepare(
    `INSERT INTO relationships (id, from_kind, from_id, to_kind, to_id, kind, source, status, question, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'tool', 'suggested', ?, ?)`,
  );
  let left = slots;
  db.transaction(() => {
    for (const c of proposed.concepts ?? []) {
      if (left <= 0) break;
      const ids = [...new Set(c.noteIds.filter((id) => live.has(id)))];
      if (ids.length < 2 || !c.name.trim() || takenSets.has(setKey(ids))) continue;
      if (grouped.some((g) => ids.every((id) => g.has(id)))) continue;
      takenSets.add(setKey(ids));
      insertConcept.run(newId(), c.name.trim(), JSON.stringify(ids), c.question.trim() || `Group these as ${c.name.trim()}?`, now());
      left--;
    }
    for (const r of proposed.relationships ?? []) {
      if (left <= 0) break;
      if (!KINDS.includes(r.kind) || !exists(r.from) || !exists(r.to)) continue;
      if (r.from.kind === r.to.kind && r.from.id === r.to.id) continue;
      const key = pairKey(r.from, r.to);
      if (takenPairs.has(key)) continue;
      takenPairs.add(key);
      insertLink.run(newId(), r.from.kind, r.from.id, r.to.kind, r.to.id, r.kind, r.question.trim() || "Are these related?", now());
      left--;
    }
  })();
}

/** Concrete ways a concept could show up. They wait as suggestions until the designer confirms each. */
export async function proposeManifestations(projectId: string, conceptId: string): Promise<void> {
  const db = projectDb(projectId);
  const concept = db.prepare(`SELECT * FROM concepts WHERE id=?`).get(conceptId) as Row | undefined;
  if (!concept) throw new GenerationError("That concept no longer exists.");
  const existing = db.prepare(`SELECT description, status FROM manifestations WHERE concept_id=?`).all(conceptId) as Row[];
  const text = [
    `<concept name=${JSON.stringify(concept.name)}>\nThe designer's summary: ${concept.summary || "(none)"}\n</concept>`,
    `<existing>\n${existing.map((m) => `- (${m.status}) ${m.description}`).join("\n") || "(none)"}\n</existing>`,
    prompt("manifest", { name: concept.name }),
  ].join("\n\n");
  const reply = await generate({
    step: "manifest",
    schema: MANIFEST_SCHEMA,
    content: [...toContent(projectId, noteBlocks(db, JSON.parse(concept.note_ids))), { type: "text", text }],
  });
  const seen = new Set(existing.map((m) => (m.description as string).trim().toLowerCase()));
  const fresh = (JSON.parse(reply).manifestations as string[])
    .map((d) => d.trim())
    .filter((d) => d && !seen.has(d.toLowerCase()))
    .slice(0, 5);
  if (fresh.length === 0) throw new GenerationError("The model found nothing new. Try again later, or write your own.");
  const insert = db.prepare(
    `INSERT INTO manifestations (id, concept_id, description, source, status, created_at) VALUES (?, ?, ?, 'tool', 'suggested', ?)`,
  );
  db.transaction(() => fresh.forEach((d) => insert.run(newId(), conceptId, d, now())))();
}
