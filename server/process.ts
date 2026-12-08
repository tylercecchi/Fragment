import type Database from "better-sqlite3";
import path from "node:path";
import {
  CANDIDATE_LAYERS, DRAW_COUNT, LAYERS, LAYER_ORDER, MAX_FRAMES, PROCESS_PART_NAMES, SHOW_COUNT, planFrames,
  type AgentProcess, type CheckResult, type ContextBundle, type CoverageItem, type DraftChecks, type Finding, type LayerKey,
  type ProcessCite, type ProcessLayer, type ProcessPart, type ProcessPartKind,
} from "../shared/types.js";
import { buildBundle, toContent, type RoundStart } from "./context.js";
import { newId, now, projectDb } from "./db.js";
import { GenerationError, generate, prompt } from "./model.js";
import { getProject } from "./queries.js";
import { nextNumber, renderDraft, screenIsBusy } from "./pipeline.js";

/**
 * Agent processes: a ladder of layers of design work, designed from the designer's notes.
 * Direction and interaction model find a direction; structure, UI, states and correctness
 * build up its fidelity. Each layer runs as rounds of the screen.
 *
 * Inside a round the agent works alone first: it draws more designs than it will show,
 * critiques each against the designer's concepts and its own gates, revises, and drops the
 * weakest. The designer judges only what survives, then takes their turn: pick, reject,
 * react, judge their own gates; another round of this layer, or on to the next.
 */

type Row = Record<string, any>;

const KINDS = Object.keys(PROCESS_PART_NAMES) as ProcessPartKind[];
const CITE_KINDS = ["note", "concept", "connection", "thread", "set_aside", "reaction", "reference"] as const;
type CiteKind = (typeof CITE_KINDS)[number];
const JUDGED: ProcessPartKind[] = ["gate", "loop", "check"];

/** Most model calls running at once in a round. */
const CONCURRENCY = 4;
/** Critique-and-revise passes on a candidate before it's ranked. */
const HARDEN_REVISIONS = 2;

type StageKind = LayerKey | "key-frame" | "rest" | "rework";

const CITES_SCHEMA = {
  type: "array",
  items: {
    type: "object",
    additionalProperties: false,
    required: ["kind", "id", "quote"],
    properties: { kind: { type: "string", enum: [...CITE_KINDS] }, id: { type: "string" }, quote: { type: "string" } },
  },
};

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["concept", "goals", "baseline", "thin", "layers", "parts"],
  properties: {
    concept: {
      type: "object", additionalProperties: false, required: ["text", "cites"],
      properties: { text: { type: "string" }, cites: CITES_SCHEMA },
    },
    goals: {
      type: "array",
      items: {
        type: "object", additionalProperties: false, required: ["id", "text", "cites"],
        properties: { id: { type: "string" }, text: { type: "string" }, cites: CITES_SCHEMA },
      },
    },
    baseline: { type: "array", items: { type: "string" } },
    thin: { type: "string" },
    layers: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["key", "include", "goal", "cites"],
        properties: { key: { type: "string", enum: LAYER_ORDER }, include: { type: "boolean" }, goal: { type: "string" }, cites: CITES_SCHEMA },
      },
    },
    parts: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "kind", "layer", "title", "detail", "values", "maxPasses", "options", "cites", "generic", "owner"],
        properties: {
          id: { type: "string" },
          kind: { type: "string", enum: KINDS },
          layer: { type: "string", enum: ["", ...LAYER_ORDER] },
          title: { type: "string" },
          detail: { type: "string" },
          values: { type: "array", items: { type: "string" } },
          maxPasses: { type: "integer" },
          options: { type: "array", items: { type: "string" } },
          cites: CITES_SCHEMA,
          generic: { type: "boolean" },
          owner: { type: "string", enum: ["agent", "designer"] },
        },
      },
    },
  },
};

const RESULTS_SCHEMA = {
  type: "array",
  items: {
    type: "object",
    additionalProperties: false,
    required: ["partId", "pass", "note"],
    properties: { partId: { type: "string" }, pass: { type: "boolean" }, note: { type: "string" } },
  },
};

const CHECK_SCHEMA = { type: "object", additionalProperties: false, required: ["results"], properties: { results: RESULTS_SCHEMA } };

const CRITIQUE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["coverage", "results", "problems", "score"],
  properties: {
    coverage: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["concept", "status", "how"],
        properties: { concept: { type: "string" }, status: { type: "string", enum: ["expressed", "partial", "missing"] }, how: { type: "string" } },
      },
    },
    results: RESULTS_SCHEMA,
    problems: { type: "array", items: { type: "string" } },
    score: { type: "integer" },
  },
};

const TAKES_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["axis", "takes"],
  properties: {
    axis: { type: "string" },
    takes: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["label", "rationale", "wildcard"],
        properties: { label: { type: "string" }, rationale: { type: "string" }, wildcard: { type: "boolean" } },
      },
    },
  },
};

const FINDING_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["summary", "worked", "rejected", "open"],
  properties: {
    summary: { type: "string" },
    worked: { type: "array", items: { type: "string" } },
    rejected: { type: "array", items: { type: "string" } },
    open: { type: "array", items: { type: "string" } },
  },
};

/** What a part or layer stands on, as stored: a note by id, anything else by an exact quote. */
interface StoredCite {
  kind: CiteKind;
  id?: string;
  quote?: string;
}
type StoredPart = Omit<ProcessPart, "cites"> & { cites: StoredCite[] };
type StoredLayer = Omit<ProcessLayer, "cites"> & { cites: StoredCite[] };
interface StoredGoal { id: string; text: string; cites: StoredCite[]; source: "model" | "designer" }
interface StoredConcept { text: string; cites: StoredCite[]; source: "model" | "designer" }
const storedConcept = (row: Row): StoredConcept => ({ text: "", cites: [], source: "model", ...JSON.parse(row.concept ?? "{}") });
const storedGoals = (row: Row) => JSON.parse(row.goals ?? "[]") as StoredGoal[];

const clip = (s: unknown, n: number) => (typeof s === "string" ? s.trim().slice(0, n) : "");
const normalize = (s: string) => s.toLowerCase().replace(/[\s"“”'‘’]+/g, " ").trim();
const bundleText = (bundle: ContextBundle) => bundle.blocks.flatMap((b) => (b.kind === "text" ? [b.text] : [])).join("\n");
const strings = (v: unknown, n: number, max: number) =>
  [...new Set((Array.isArray(v) ? v : []).map((x) => clip(x, n)).filter(Boolean))].slice(0, max) as string[];
const isLayer = (v: unknown): v is LayerKey => typeof v === "string" && (LAYER_ORDER as string[]).includes(v);

/** Keeps only cites that stand on something the model was actually sent. */
function checkCites(raw: any[], bundle: ContextBundle): StoredCite[] {
  const text = bundleText(bundle);
  const haystack = normalize(text);
  const noteIds = new Set([...text.matchAll(/<(?:note|summary) id="([a-f0-9]+)"[^>]*>/g)].map((m) => m[1]));
  const out: StoredCite[] = [];
  for (const c of Array.isArray(raw) ? raw : []) {
    if (!c || !CITE_KINDS.includes(c.kind)) continue;
    if (c.kind === "note") {
      if (typeof c.id === "string" && noteIds.has(c.id) && !out.some((o) => o.id === c.id)) out.push({ kind: "note", id: c.id });
      continue;
    }
    const quote = clip(c.quote, 200);
    if (quote.length >= 3 && haystack.includes(normalize(quote))) out.push({ kind: c.kind, quote });
  }
  return out;
}

/** Turns the model's parts into ones the designer can trust: valid, bounded, and honest about where they come from. */
function cleanParts(raw: any[], bundle: ContextBundle, keep: StoredPart[] = []): StoredPart[] {
  const designer = new Map(keep.filter((p) => p.source === "designer").map((p) => [p.id, p]));
  const known = new Set(keep.map((p) => p.id));
  const parts: StoredPart[] = [];
  for (const p of Array.isArray(raw) ? raw : []) {
    if (!p || !KINDS.includes(p.kind)) continue;
    // The designer's own parts come back exactly as they left them.
    if (typeof p.id === "string" && designer.has(p.id)) {
      parts.push(designer.get(p.id)!);
      designer.delete(p.id);
      continue;
    }
    const title = clip(p.title, 80);
    if (!title) continue;
    const kind = p.kind as ProcessPartKind;
    const cites = checkCites(p.cites, bundle);
    // A part with nothing of the designer's under it is the model's, whatever it claims.
    const generic = !!p.generic || cites.length === 0;
    const values = kind === "structure" || kind === "fork" ? strings(p.values, 60, 8) : [];
    if ((kind === "structure" || kind === "fork") && values.length < 2) continue;
    const options = kind === "pause" ? strings(p.options, 80, 4) : [];
    if (kind === "pause" && options.length < 2) continue;
    // States and forks only mean anything at the States layer, and questions at Direction.
    const layer: LayerKey | null = kind === "structure" || kind === "fork" ? "states" : kind === "question" ? "direction" : isLayer(p.layer) ? p.layer : null;
    parts.push({
      id: typeof p.id === "string" && known.has(p.id) ? p.id : newId(), kind, layer, title, detail: clip(p.detail, 400), values,
      maxPasses: kind === "loop" ? Math.min(3, Math.max(1, Number(p.maxPasses) || 2)) : 0,
      options, answer: null, cites, source: "model", generic, included: !generic,
      owner: JUDGED.includes(kind) && p.owner === "designer" ? "designer" : "agent",
    });
  }
  // Anything of the designer's the model dropped is kept anyway.
  return [...parts, ...designer.values()];
}

/** The ladder the model proposed, in order, every layer present. A layer the designer wrote keeps their words. */
function cleanLayers(raw: any[], bundle: ContextBundle, keep: StoredLayer[]): StoredLayer[] {
  const given = new Map((Array.isArray(raw) ? raw : []).filter((l) => isLayer(l?.key)).map((l) => [l.key as LayerKey, l]));
  const before = new Map(keep.map((l) => [l.key, l]));
  return LAYER_ORDER.map((key) => {
    const old = before.get(key);
    if (old?.source === "designer") return old;
    const l = given.get(key);
    return {
      key,
      included: old ? old.included : l ? !!l.include : false,
      goal: clip(l?.goal, 300) || LAYERS[key].does,
      cites: l ? checkCites(l.cites, bundle) : [],
      source: "model",
    };
  });
}

function resolveCites(db: Database.Database, cites: StoredCite[]): ProcessCite[] {
  const getNote = db.prepare(`SELECT text, deleted_at FROM notes WHERE id=?`);
  return cites.map((c) => {
    if (c.kind === "note") {
      const note = getNote.get(c.id) as Row | undefined;
      const text = note && !note.deleted_at ? note.text.replace(/\s+/g, " ").trim() : "";
      return { kind: "note", noteId: note && !note.deleted_at ? c.id! : null, text: text ? (text.length > 90 ? `${text.slice(0, 89)}…` : text) : "A note you've since deleted" };
    }
    return { kind: c.kind, noteId: null, text: c.quote ?? "" };
  });
}

/** Processes from before layers had a mode instead. Read as the layers they amounted to. */
function storedLayers(row: Row): StoredLayer[] {
  const layers = JSON.parse(row.layers ?? "[]") as StoredLayer[];
  if (layers.length) return layers;
  const only: LayerKey = row.mode === "explore" ? "direction" : "states";
  return LAYER_ORDER.map((key) => ({ key, included: key === only, goal: LAYERS[key].does, cites: [], source: "model" }));
}

export function toProcess(db: Database.Database, r: Row): AgentProcess {
  const parts = JSON.parse(r.parts) as StoredPart[];
  return {
    id: r.id, screenId: r.screen_id, threadId: r.thread_id, task: r.task, mode: r.mode ?? "ladder", status: r.status, error: r.error,
    concept: (() => { const c = storedConcept(r); return { ...c, cites: resolveCites(db, c.cites) }; })(),
    goals: storedGoals(r).map((g) => ({ ...g, cites: resolveCites(db, g.cites) })),
    layers: storedLayers(r).map((l) => ({ ...l, cites: resolveCites(db, l.cites) })),
    layer: isLayer(r.layer) ? r.layer : null,
    takes: r.takes ?? 3, wildcard: !!r.wildcard, keepGoing: !!r.keep_going,
    finding: r.finding ? JSON.parse(r.finding) : null, fromProcessId: r.from_process_id ?? null,
    parts: parts.map((p) => ({ ...p, owner: p.owner ?? "agent", layer: p.layer ?? null, cites: resolveCites(db, p.cites) })),
    baseline: JSON.parse(r.baseline), thin: r.thin, roundId: r.round_id, createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

export function latestProcess(db: Database.Database, screenId: string, threadId: string): Row | undefined {
  return db.prepare(`SELECT * FROM processes WHERE screen_id=? AND thread_id=? ORDER BY created_at DESC, rowid DESC LIMIT 1`)
    .get(screenId, threadId) as Row | undefined;
}

const processRow = (db: Database.Database, id: string) => {
  const row = db.prepare(`SELECT * FROM processes WHERE id=?`).get(id) as Row | undefined;
  if (!row) throw new GenerationError("That process is gone.");
  return row;
};
const storedParts = (row: Row) => JSON.parse(row.parts) as StoredPart[];
const BUSY = ["designing", "running", "finishing"];

// Designing it.

/** Starts designing a process. Returns at once; the design arrives in the background. */
export function startProcess(projectId: string, screenId: string, threadId: string, fromProcessId: string | null = null): string {
  const db = projectDb(projectId);
  const id = newId();
  const t = now();
  db.prepare(
    `INSERT INTO processes (id, screen_id, thread_id, task, mode, status, from_process_id, created_at, updated_at) VALUES (?, ?, ?, 'states', 'ladder', 'designing', ?, ?, ?)`,
  ).run(id, screenId, threadId, fromProcessId, t, t);
  void design(projectId, id, null);
  return id;
}

/** Asks the model to revise a process the designer's way. Their own parts and layers are kept as they are. */
export function reviseProcess(projectId: string, processId: string, instruction: string) {
  const db = projectDb(projectId);
  const row = processRow(db, processId);
  if (BUSY.includes(row.status)) throw new GenerationError("Wait for it to finish first.");
  db.prepare(`UPDATE processes SET status='designing', error=NULL, updated_at=? WHERE id=?`).run(now(), processId);
  void design(projectId, processId, instruction);
}

/** A finding the process builds on, as the model will read it. */
function findingBlock(db: Database.Database, processId: string | null): string {
  if (!processId) return "";
  const from = db.prepare(`SELECT finding FROM processes WHERE id=?`).get(processId) as Row | undefined;
  if (!from?.finding) return "";
  const f = JSON.parse(from.finding) as Finding;
  return [
    "<finding>",
    "Earlier agent work on this screen that the designer closed. This is what it found, in the model's words; the designer chose to build on it.",
    f.summary,
    f.worked.length ? `What worked:\n${f.worked.map((x) => `- ${x}`).join("\n")}` : "",
    f.rejected.length ? `What the designer turned down:\n${f.rejected.map((x) => `- ${x}`).join("\n")}` : "",
    f.open.length ? `Still open:\n${f.open.map((x) => `- ${x}`).join("\n")}` : "",
    "</finding>",
  ].filter(Boolean).join("\n");
}

async function design(projectId: string, processId: string, instruction: string | null) {
  const db = projectDb(projectId);
  const row = processRow(db, processId);
  // A revision mid-run goes back to the designer's turn; one before the run, to ready.
  const settled = row.round_id ? "waiting" : "ready";
  try {
    const screen = db.prepare(`SELECT name FROM screens WHERE id=?`).get(row.screen_id) as Row;
    const bundle = buildBundle(db, row.screen_id, { trigger: "first", parentDraftId: null, triggerReactionId: null, threadId: row.thread_id });
    const finding = findingBlock(db, row.from_process_id);
    if (finding) bundle.blocks.push({ kind: "text", text: finding });
    const current = storedParts(row);
    const currentLayers = JSON.parse(row.layers ?? "[]") as StoredLayer[];
    const revision = instruction !== null
      ? [
          "This is a revision of the process below. The designer asked:",
          `<revision>\n${instruction.trim() || "(no instruction: improve it)"}\n</revision>`,
          "Return the whole process again. Keep each part's `id` if you keep the part, and use \"\" for new ones. Parts and layers marked `\"source\": \"designer\"` are the designer's: return them unchanged.",
          `<current_process>\n${JSON.stringify({
            concept: storedConcept(row),
            goals: storedGoals(row).map((g) => ({ id: g.id, text: g.text, source: g.source })),
            layers: currentLayers.map((l) => ({ key: l.key, included: l.included, goal: l.goal, source: l.source })),
            parts: current.map((p) => ({ id: p.id, kind: p.kind, layer: p.layer, title: p.title, detail: p.detail, values: p.values, maxPasses: p.maxPasses, options: p.options, answer: p.answer, owner: p.owner, source: p.source, generic: p.generic, included: p.included })),
          }, null, 1)}\n</current_process>`,
        ].join("\n")
      : "Use \"\" for each part's `id`.";
    const reply = await generate({
      step: "processDesign",
      schema: SCHEMA,
      content: [
        ...toContent(projectId, bundle.blocks),
        { type: "text", text: prompt("process-design", { screen: screen.name, maxFrames: MAX_FRAMES, revision }) },
      ],
    });
    const parsed = JSON.parse(reply);
    const kept = new Map(current.map((p) => [p.id, p]));
    const parts = cleanParts(parsed.parts, bundle, current).map((p) => {
      const before = kept.get(p.id);
      if (!before || p.source !== "model") return p;
      // A kept part keeps the designer's choices about it, and what it stood on if the model didn't re-cite it.
      const cited = p.cites.length ? {} : { cites: before.cites, generic: before.generic };
      return { ...p, ...cited, included: before.included, answer: before.answer, owner: before.owner ?? p.owner };
    });
    const layers = cleanLayers(parsed.layers, bundle, currentLayers);
    // The designer's own concept and goals come back as they left them.
    const before = storedConcept(row);
    const concept: StoredConcept = before.source === "designer"
      ? before
      : { text: clip(parsed.concept?.text, 500), cites: checkCites(parsed.concept?.cites, bundle), source: "model" };
    const oldGoals = storedGoals(row);
    const theirs = oldGoals.filter((g) => g.source === "designer");
    const known = new Set(oldGoals.map((g) => g.id));
    const goals: StoredGoal[] = [
      ...(Array.isArray(parsed.goals) ? parsed.goals : []).flatMap((g: any): StoredGoal[] => {
        const text = clip(g?.text, 300);
        if (!text || theirs.some((t) => t.id === g.id)) return [];
        return [{ id: typeof g.id === "string" && known.has(g.id) ? g.id : newId(), text, cites: checkCites(g.cites, bundle), source: "model" }];
      }).slice(0, 5),
      ...theirs,
    ];
    if (!layers.some((l) => l.included)) throw new GenerationError("The model didn't choose any layers of work. Try again.");
    db.prepare(`UPDATE processes SET status=?, concept=?, goals=?, parts=?, layers=?, baseline=?, thin=?, bundle=?, updated_at=? WHERE id=?`).run(
      settled, JSON.stringify(concept), JSON.stringify(goals), JSON.stringify(parts), JSON.stringify(layers), JSON.stringify(strings(parsed.baseline, 60, 8)), clip(parsed.thin, 400),
      JSON.stringify(bundle), now(), processId,
    );
  } catch (error) {
    // A failed revision leaves the process as it was.
    const had = storedParts(row).length > 0 || JSON.parse(row.layers ?? "[]").length > 0;
    db.prepare(`UPDATE processes SET status=?, error=?, updated_at=? WHERE id=?`)
      .run(had ? settled : "failed", (error as Error).message, now(), processId);
  }
}

/** The designer's change to one layer: in or out, or its goal in their words. */
export function patchLayer(db: Database.Database, processId: string, key: string, body: { included?: boolean; goal?: string }): void {
  const row = processRow(db, processId);
  if (!isLayer(key)) throw new GenerationError("That isn't a layer.");
  const layers = storedLayers(row);
  const layer = layers.find((l) => l.key === key)!;
  if (typeof body.included === "boolean") layer.included = body.included;
  if (typeof body.goal === "string" && body.goal.trim()) {
    layer.goal = clip(body.goal, 300);
    layer.source = "designer";
  }
  if (!layers.some((l) => l.included)) throw new GenerationError("Keep at least one layer.");
  db.prepare(`UPDATE processes SET layers=?, updated_at=? WHERE id=?`).run(JSON.stringify(layers), now(), processId);
}

/** The designer's change to one part. Changing what it says makes it theirs. */
export function patchPart(db: Database.Database, processId: string, partId: string, body: Partial<ProcessPart>): void {
  const row = processRow(db, processId);
  const parts = storedParts(row);
  const part = parts.find((p) => p.id === partId);
  if (!part) throw new GenerationError("That part is gone.");
  const words = (["title", "detail", "values", "maxPasses", "options"] as const).some((k) => body[k] !== undefined);
  if (typeof body.title === "string" && body.title.trim()) part.title = clip(body.title, 80);
  if (typeof body.detail === "string") part.detail = clip(body.detail, 400);
  if (Array.isArray(body.values)) part.values = strings(body.values, 60, 8);
  if (Array.isArray(body.options)) part.options = strings(body.options, 80, 4);
  if (typeof body.maxPasses === "number") part.maxPasses = Math.min(3, Math.max(1, Math.round(body.maxPasses)));
  if (body.answer !== undefined) part.answer = body.answer ? clip(body.answer, 200) : null;
  if (typeof body.included === "boolean") part.included = body.included;
  if ((body.owner === "agent" || body.owner === "designer") && JUDGED.includes(part.kind)) part.owner = body.owner;
  if (body.layer !== undefined && part.kind !== "structure" && part.kind !== "fork" && part.kind !== "question") part.layer = isLayer(body.layer) ? body.layer : null;
  if (words) {
    part.source = "designer";
    part.generic = false;
  }
  db.prepare(`UPDATE processes SET parts=?, updated_at=? WHERE id=?`).run(JSON.stringify(parts), now(), processId);
}

/** A part the designer adds in their own words. A gate made from a reaction stands on that reaction. */
export function addPart(db: Database.Database, processId: string, body: Partial<ProcessPart> & { fromReaction?: string }): void {
  const row = processRow(db, processId);
  if (!body.kind || !KINDS.includes(body.kind)) throw new GenerationError("Say what kind of part it is.");
  const title = clip(body.title, 80);
  if (!title) throw new GenerationError("Give it a title.");
  const parts = storedParts(row);
  const judged = JUDGED.includes(body.kind);
  parts.push({
    id: newId(), kind: body.kind, title, detail: clip(body.detail, 400),
    layer: body.kind === "structure" || body.kind === "fork" ? "states" : body.kind === "question" ? "direction" : isLayer(body.layer) ? body.layer : null,
    values: strings(body.values ?? [], 60, 8),
    maxPasses: body.kind === "loop" ? Math.min(3, Math.max(1, Number(body.maxPasses) || 2)) : 0,
    options: strings(body.options ?? [], 80, 4),
    answer: null, cites: body.fromReaction ? [{ kind: "reaction", quote: clip(body.fromReaction, 200) }] : [],
    source: "designer", generic: false, included: true,
    // The designer's own gates are theirs to judge unless they hand them to the agent.
    owner: judged && body.owner === "agent" ? "agent" : judged ? "designer" : "agent",
  });
  db.prepare(`UPDATE processes SET parts=?, updated_at=? WHERE id=?`).run(JSON.stringify(parts), now(), processId);
}

export function removePart(db: Database.Database, processId: string, partId: string): void {
  const row = processRow(db, processId);
  const parts = storedParts(row).filter((p) => p.id !== partId);
  db.prepare(`UPDATE processes SET parts=?, updated_at=? WHERE id=?`).run(JSON.stringify(parts), now(), processId);
}

/** A wildcard among the directions, and whether States stops at its key frame. */
export function patchSettings(db: Database.Database, processId: string, body: { wildcard?: boolean; keepGoing?: boolean; concept?: string }) {
  processRow(db, processId);
  // The concept in the designer's words is theirs: revisions leave it alone.
  if (typeof body.concept === "string" && body.concept.trim()) {
    db.prepare(`UPDATE processes SET concept=? WHERE id=?`).run(JSON.stringify({ text: clip(body.concept, 500), cites: [], source: "designer" }), processId);
  }
  if (typeof body.wildcard === "boolean") db.prepare(`UPDATE processes SET wildcard=? WHERE id=?`).run(body.wildcard ? 1 : 0, processId);
  if (typeof body.keepGoing === "boolean") db.prepare(`UPDATE processes SET keep_going=? WHERE id=?`).run(body.keepGoing ? 1 : 0, processId);
}

/** Adds a goal in the designer's words, rewrites one (making it theirs), or removes one. */
export function setGoal(db: Database.Database, processId: string, goalId: string | null, text: string | null) {
  const row = processRow(db, processId);
  const goals = storedGoals(row);
  if (goalId === null) {
    if (!text?.trim()) throw new GenerationError("Write the goal first.");
    goals.push({ id: newId(), text: clip(text, 300), cites: [], source: "designer" });
  } else {
    const goal = goals.find((g) => g.id === goalId);
    if (!goal) throw new GenerationError("That goal is gone.");
    if (text === null) goals.splice(goals.indexOf(goal), 1);
    else if (text.trim()) Object.assign(goal, { text: clip(text, 300), source: "designer" });
  }
  db.prepare(`UPDATE processes SET goals=?, updated_at=? WHERE id=?`).run(JSON.stringify(goals), now(), processId);
}

// Writing the process out, for the agent here or one elsewhere.

const describeCite = (c: ProcessCite) => (c.kind === "note" ? `the designer's note "${c.text}"` : `the designer's ${c.kind.replace("_", "-")}: "${c.text}"`);
const ORDER: ProcessPartKind[] = ["question", "structure", "fork", "gate", "loop", "check", "reference", "pause"];
/** The parts in force at a layer: those for every layer, and those for it. */
const atLayer = (parts: ProcessPart[], layer: LayerKey | null) => parts.filter((p) => p.included && (p.layer === null || p.layer === layer));

/** The process as the agent reads it at one layer: the ladder, then the parts in force there, with what they stand on. */
export function processBrief(process: AgentProcess, layer: LayerKey | null): string {
  const lines: string[] = [];
  if (process.concept.text) lines.push(`The concept of this screen${process.concept.source === "designer" ? ", in the designer's words" : ", as read from the designer's notes"}: ${process.concept.text}`, "");
  if (process.goals.length) {
    lines.push("What the design has to achieve:", ...process.goals.map((g) => `- ${g.text}${g.source === "designer" ? " (the designer's words)" : ""}`), "");
  }
  lines.push("The layers of this work, in order:");
  for (const l of process.layers.filter((x) => x.included)) {
    lines.push(`- ${LAYERS[l.key].name}${l.key === layer ? " (this layer)" : ""}: ${l.goal}${l.source === "designer" ? " (the designer's words)" : ""}`);
  }
  lines.push("", "The process at this layer:");
  for (const kind of ORDER) {
    for (const p of atLayer(process.parts, layer).filter((x) => x.kind === kind)) {
      let line = `- ${PROCESS_PART_NAMES[kind]} [${p.id}] ${p.title}: ${p.detail}`;
      if (p.values.length) line += ` (${p.values.join(" / ")})`;
      if (kind === "loop") line += ` Repeat until it holds, at most ${p.maxPasses} times.`;
      if (kind === "pause") line += p.answer ? ` The designer answered: ${p.answer}.` : ` Not answered yet. Options: ${p.options.join(" / ")}.`;
      if (JUDGED.includes(kind) && p.owner === "designer") line += " The designer judges this one themselves at their turn; aim to meet it.";
      if (p.cites.length) line += `\n  From ${p.cites.map(describeCite).join("; ")}.`;
      lines.push(line);
    }
  }
  return lines.join("\n");
}

/** The whole process as a Markdown brief an agent elsewhere can follow, layer by layer, stopping for the designer. */
export function handoff(db: Database.Database, processId: string): string {
  const row = processRow(db, processId);
  const p = toProcess(db, row);
  const screen = (db.prepare(`SELECT name FROM screens WHERE id=?`).get(p.screenId) as Row).name;
  const project = getProject(db);
  const frames = planFrames(p.parts);
  const describe = (x: ProcessPart) => {
    const out = [`- **${PROCESS_PART_NAMES[x.kind]}: ${x.title}.** ${x.detail}`];
    if (x.values.length) out.push(`  ${x.values.join(" / ")}`);
    if (x.kind === "loop") out.push(`  Repeat until it holds, at most ${x.maxPasses} times; then stop and report it.`);
    if (x.kind === "pause") out.push(x.answer ? `  **The designer chose:** ${x.answer}` : `  Not answered. Options: ${x.options.join("; ")}.`);
    if (JUDGED.includes(x.kind)) out.push(x.owner === "designer" ? "  **Judged by the designer.** Don't check it yourself: show the designs and ask." : "  You check this one.");
    if (x.cites.length) out.push(`  *Stands on:* ${x.cites.map((c) => (c.text ? `“${c.text}”` : c.kind)).join("; ")}`);
    if (x.source === "designer") out.push("  *Written by the designer.*");
    return out.join("\n");
  };
  const everywhere = p.parts.filter((x) => x.included && x.layer === null);
  const layerSections = p.layers.filter((l) => l.included).flatMap((l, i) => {
    const own = p.parts.filter((x) => x.included && x.layer === l.key);
    const how = l.key === "states"
      ? [`Draw one key frame first (${frames[0]?.label ?? "the screen"}). **Stop and show the designer** to set it as the standard. Then make the rest (${frames.length} in all: ${frames.map((f) => f.label).join("; ")}), checking your own gates, and **stop for the designer to review**. Rework only what they send back.`]
      : l.key === "correctness"
        ? ["Go over what the last layer produced: copy, realistic data, accessibility, consistency. Fix what you can, and **show the designer** only what you changed or couldn't fix."]
        : [
            `Draw ${DRAW_COUNT} candidates${l.key === "direction" && p.wildcard ? ", one a wildcard the notes don't obviously suggest" : ""}. Critique each against every concept in the designer's thinking below and against your own gates; revise up to ${HARDEN_REVISIONS} times. Drop the weakest and **show the designer the best ${SHOW_COUNT}**, each with what it covers and what you couldn't fix.`,
            l.key === "interaction" ? "Show each as a storyboard: 3 or 4 frames of the core interaction, in order, each with one line saying what just happened." : "",
            l.key === "structure" ? "Draw in grey boxes: no colour, no imagery, one plain typeface. The designer is judging structure, not style." : "",
            "The designer picks one, rejects with reasons, and reacts. Then they ask for another round of this layer, or move on with their pick.",
          ].filter(Boolean);
    return [`### ${i + 1}. ${LAYERS[l.key].name}`, "", `**Goal:** ${l.goal}`, "", ...how, "", ...(own.length ? [own.map(describe).join("\n"), ""] : [])];
  });
  const bundle = row.bundle ? (JSON.parse(row.bundle) as ContextBundle) : null;
  return [
    `# ${screen}, for ${project.name}`,
    "",
    `Design the **${screen}** screen (${project.device}), layer by layer. This process was designed with the designer in Fragment, from their notes. Follow it as written, and stop for them where it says. Every part says what it stands on.`,
    "",
    ...(p.concept.text ? ["## The concept", "", p.concept.text, ""] : []),
    ...(p.goals.length ? ["## Goals", "", ...p.goals.map((g) => `- ${g.text}`), ""] : []),
    "## Layers",
    "",
    ...layerSections,
    ...(everywhere.length ? ["## At every layer", "", everywhere.map(describe).join("\n"), ""] : []),
    "## The designer's thinking",
    "",
    "Everything the process stands on, as Fragment sends it to its own model. The designer's words are verbatim.",
    "",
    bundle ? bundle.blocks.flatMap((b) => (b.kind === "text" ? [b.text] : [`(image: ${path.basename(b.file)})`])).join("\n\n") : "",
    "",
  ].join("\n");
}

// Running it: a layer at a time, each round of it a round of the screen, the designer's turn between.

/** What each kind of stage asks of the agent, beyond the layer's goal. */
const STAGE_TASK: Record<StageKind, string> = {
  states: "",
  direction: "Draw directions: each a key screen that takes a clear position on the open questions. Judge them as ideas, not as finished UI.",
  interaction: "Draw interaction models as storyboards: one document per option, 3 or 4 frames of the core interaction stacked top to bottom, each frame the full screen at that moment with a one-line caption above it saying what just happened. The designer judges how it behaves, not how it looks.",
  structure: "Draw structure in grey boxes: greys only, no imagery (a grey box with a label where an image goes), one plain system typeface, real labels and content. The designer judges hierarchy and grouping, not style.",
  ui: "Draw finished UI: type, colour, density, components and the motion the notes ask for, built on the structure and interaction the designer chose.",
  correctness: "Go over this design for correctness: copy that says exactly what it means, realistic and consistent data, accessible contrast and sizes, consistency with the designer's other screens. Fix what's wrong and change nothing else.",
  "key-frame": "Draw the key frame of the States layer: one representative state the designer will set as the standard for the rest.",
  rest: "Make the rest of the states. The draft in <picked_draft> is the key frame the designer set as the standard: match its quality, structure and voice, changing only what each state needs.",
  rework: "Rework the designs the designer sent back, following their reactions.",
};

const STAGE_LABEL: Record<StageKind, string> = {
  direction: "Direction", interaction: "Interaction model", structure: "Structure", ui: "UI", correctness: "Correctness",
  states: "States", "key-frame": "States · key frame", rest: "States · the rest", rework: "States · rework",
};

const layerOf = (kind: StageKind): LayerKey => (kind === "key-frame" || kind === "rest" || kind === "rework" ? "states" : kind);

interface NewStage {
  kind: StageKind;
  parentDraftId: string | null;
  /** Fixed designs to draw. Candidate layers leave this out; the model writes their candidates. */
  frames?: { label: string; rationale: string; feedback?: string }[];
}

/** Starts a round of a layer: makes it, and works on it in the background. */
function startStage(projectId: string, processId: string, stage: NewStage): string {
  const db = projectDb(projectId);
  const row = processRow(db, processId);
  if (screenIsBusy(db, row.screen_id, row.thread_id)) throw new GenerationError("Finish the round in progress on this screen first.");
  const process = toProcess(db, row);
  const layer = layerOf(stage.kind);
  const repeat = (db.prepare(`SELECT COUNT(*) n FROM rounds WHERE process_id=? AND stage_kind=?`).get(processId, stage.kind) as Row).n as number;
  const start: RoundStart = stage.parentDraftId
    ? { trigger: "pick", parentDraftId: stage.parentDraftId, triggerReactionId: null, threadId: row.thread_id }
    : { trigger: "first", parentDraftId: null, triggerReactionId: null, threadId: row.thread_id };
  const bundle = buildBundle(db, row.screen_id, start);
  const finding = findingBlock(db, row.from_process_id);
  if (finding) bundle.blocks.push({ kind: "text", text: finding });
  const goal = process.layers.find((l) => l.key === layer)?.goal ?? LAYERS[layer].does;
  bundle.blocks.push({
    kind: "text",
    text: `<agent_process layer="${LAYERS[layer].name}">\nThe process the designer set up for this work.\n${processBrief(process, layer)}\n\nThis round is the ${LAYERS[layer].name} layer. Its goal on this screen: ${goal}\n${STAGE_TASK[stage.kind]}${stage.parentDraftId ? "\nThe draft in <picked_draft> is what the designer chose to build on." : ""}\n</agent_process>`,
  });
  const roundId = newId();
  const t = now();
  db.transaction(() => {
    db.prepare(
      `INSERT INTO rounds (id, screen_id, thread_id, parent_draft_id, trigger, number, flow, status, bundle, process_id, stage, stage_kind, created_at)
       VALUES (?, ?, ?, ?, 'process', ?, 'immediate', ?, ?, ?, ?, ?, ?)`,
    ).run(
      roundId, row.screen_id, row.thread_id, stage.parentDraftId, nextNumber(db, row.screen_id, row.thread_id),
      stage.frames ? "drawing" : "interpreting", JSON.stringify(bundle), processId,
      `${STAGE_LABEL[stage.kind]}${repeat > 0 && CANDIDATE_LAYERS.includes(stage.kind as LayerKey) ? `, round ${repeat + 1}` : ""}`, stage.kind, t,
    );
    if (stage.frames) {
      const insert = db.prepare(
        `INSERT INTO interpretations (id, round_id, position, label, rationale, note_ids, status, source) VALUES (?, ?, ?, ?, ?, '[]', 'confirmed', 'tool')`,
      );
      stage.frames.forEach((f, i) => insert.run(newId(), roundId, i, f.label, f.rationale));
    }
    db.prepare(`UPDATE processes SET status='running', error=NULL, round_id=?, layer=?, updated_at=? WHERE id=?`).run(roundId, layer, t, processId);
  })();
  const feedback = new Map((stage.frames ?? []).flatMap((f) => (f.feedback ? [[f.label, f.feedback] as const] : [])));
  void runStage(projectId, processId, roundId, feedback);
  return roundId;
}

/** Writes a candidate layer's candidates. The designer's reactions so far are in the bundle's history. */
async function writeCandidates(projectId: string, processId: string, roundId: string) {
  const db = projectDb(projectId);
  const process = toProcess(db, processRow(db, processId));
  const round = db.prepare(`SELECT * FROM rounds WHERE id=?`).get(roundId) as Row;
  const bundle = JSON.parse(round.bundle) as ContextBundle;
  const layer = round.stage_kind as LayerKey;
  const wildcard = layer === "direction" && process.wildcard;
  const content = [
    ...toContent(projectId, bundle.blocks),
    {
      type: "text" as const,
      text: prompt("interpret-layer", {
        count: DRAW_COUNT,
        layer: LAYERS[layer].name,
        show: SHOW_COUNT,
        building: round.parent_draft_id
          ? "Build on the draft in <picked_draft>, which the designer chose: every candidate keeps what they kept and differs only in what this layer decides."
          : "Nothing has been chosen at this layer yet.",
        wildcard: wildcard
          ? "Make exactly one of them a wildcard: a candidate the notes don't obviously point to, that could change how the designer sees the question. Mark it `wildcard: true` and the rest `false`."
          : "Mark every one `wildcard: false`.",
      }),
    },
  ];
  let takes: { label: string; rationale: string; wildcard: boolean }[] | null = null;
  let axis = "";
  for (let attempt = 0; attempt < 2 && !takes; attempt++) {
    const value = JSON.parse(await generate({ step: "interpret", schema: TAKES_SCHEMA, content }));
    const list = (value.takes ?? []).filter((t: any) => clip(t.label, 120) && clip(t.rationale, 600));
    const wild = list.filter((t: any) => t.wildcard).length;
    if (list.length === DRAW_COUNT && wild === (wildcard ? 1 : 0)) {
      takes = list;
      axis = clip(value.axis, 200);
    }
  }
  if (!takes) throw new GenerationError("The model didn't return the candidates asked for. Try again.");
  const insert = db.prepare(
    `INSERT INTO interpretations (id, round_id, position, label, rationale, note_ids, status, source, exaggerated) VALUES (?, ?, ?, ?, ?, '[]', 'confirmed', 'tool', ?)`,
  );
  db.transaction(() => {
    db.prepare(`DELETE FROM interpretations WHERE round_id=?`).run(roundId);
    takes!.forEach((t, i) => insert.run(newId(), roundId, i, clip(t.label, 120), clip(t.rationale, 600), t.wildcard ? 1 : 0));
    db.prepare(`UPDATE rounds SET axis=?, status='drawing' WHERE id=?`).run(axis || null, roundId);
  })();
}

async function runStage(projectId: string, processId: string, roundId: string, feedback: Map<string, string>) {
  const db = projectDb(projectId);
  try {
    const round = db.prepare(`SELECT * FROM rounds WHERE id=?`).get(roundId) as Row;
    const candidates = CANDIDATE_LAYERS.includes(round.stage_kind);
    if (round.status === "interpreting") await writeCandidates(projectId, processId, roundId);
    db.prepare(`UPDATE rounds SET draw_started_at=? WHERE id=?`).run(now(), roundId);
    const interpretations = db.prepare(`SELECT * FROM interpretations WHERE round_id=? ORDER BY position`).all(roundId) as Row[];
    const insert = db.prepare(`INSERT INTO drafts (id, round_id, interpretation_id, status, created_at) VALUES (?, ?, ?, 'drawing', ?)`);
    const queue = interpretations.map((i) => {
      const id = newId();
      insert.run(id, roundId, i.id, now());
      return { draftId: id, label: i.label as string, feedback: feedback.get(i.label) ?? "" };
    });
    const hardenOne = candidates || round.stage_kind === "correctness";
    const worker = async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        if (hardenOne) await harden(projectId, processId, roundId, next.draftId, next.label, next.feedback);
        else await makeDesign(projectId, processId, next.draftId, next.label, next.feedback);
      }
    };
    await Promise.allSettled(Array.from({ length: CONCURRENCY }, worker));
    if (candidates) dropWeakest(db, roundId);
    const t = now();
    db.prepare(`UPDATE rounds SET status='done', draw_finished_at=? WHERE id=?`).run(t, roundId);
    db.prepare(`UPDATE processes SET status='waiting', updated_at=? WHERE id=?`).run(t, processId);
    maybeKeepGoing(projectId, processId, roundId);
  } catch (error) {
    db.prepare(`UPDATE rounds SET status='failed', error=? WHERE id=?`).run((error as Error).message, roundId);
    db.prepare(`UPDATE processes SET status='waiting', error=?, updated_at=? WHERE id=?`).run((error as Error).message, now(), processId);
  }
}

/** Keeps the strongest candidates for the designer. The rest stay, folded away. */
function dropWeakest(db: Database.Database, roundId: string) {
  const drafts = (db.prepare(`SELECT id, status, checks FROM drafts WHERE round_id=?`).all(roundId) as Row[]).map((d) => {
    const c = d.checks ? (JSON.parse(d.checks) as DraftChecks) : null;
    const failing = (c?.results ?? []).filter((r) => !r.pass).length;
    return { id: d.id as string, ready: d.status === "ready", score: (c?.score ?? 0) - failing - (c?.unresolved?.length ?? 0) * 0.5 };
  });
  const ranked = drafts.filter((d) => d.ready).sort((a, b) => b.score - a.score);
  const keep = new Set(ranked.slice(0, SHOW_COUNT).map((d) => d.id));
  const mark = db.prepare(`UPDATE drafts SET dropped=? WHERE id=?`);
  for (const d of drafts) mark.run(d.ready && !keep.has(d.id) ? 1 : 0, d.id);
}

/** States can carry on past the key frame on its own, if the designer allowed it and the key frame passed. */
function maybeKeepGoing(projectId: string, processId: string, roundId: string) {
  const db = projectDb(projectId);
  const row = processRow(db, processId);
  const round = db.prepare(`SELECT stage_kind FROM rounds WHERE id=?`).get(roundId) as Row;
  if (!row.keep_going || round.stage_kind !== "key-frame") return;
  const draft = db.prepare(`SELECT id, status, checks FROM drafts WHERE round_id=?`).get(roundId) as Row | undefined;
  const checks = draft?.checks ? (JSON.parse(draft.checks) as DraftChecks) : null;
  // Gates the designer judges always need them, so it never carries on past those.
  const hasOwn = atLayer(toProcess(db, row).parts, "states").some((p) => JUDGED.includes(p.kind) && p.owner === "designer");
  if (draft?.status !== "ready" || hasOwn || checks?.results.some((r) => !r.pass)) return;
  takeTurn(projectId, processId, { action: "standard" });
}

const partsFor = (db: Database.Database, processId: string, roundId: string) => {
  const kind = (db.prepare(`SELECT stage_kind FROM rounds WHERE id=?`).get(roundId) as Row).stage_kind as StageKind;
  return atLayer(toProcess(db, processRow(db, processId)).parts, layerOf(kind));
};

/**
 * Hardens one design before the designer sees it: draw, critique against the designer's
 * concepts and the agent's own gates, revise what falls short, up to a limit.
 */
async function harden(projectId: string, processId: string, roundId: string, draftId: string, label: string, firstFeedback: string) {
  const db = projectDb(projectId);
  const parts = partsFor(db, processId, roundId);
  const checked = parts.filter((p) => JUDGED.includes(p.kind) && p.owner === "agent");
  const name = (id: string) => parts.find((p) => p.id === id)?.title ?? "a check";
  const log: string[] = [];
  let feedback = firstFeedback;
  for (let pass = 1; pass <= 1 + HARDEN_REVISIONS; pass++) {
    if (pass > 1) db.prepare(`UPDATE drafts SET status='drawing' WHERE id=?`).run(draftId);
    await renderDraft(projectId, draftId, feedback);
    if ((db.prepare(`SELECT status FROM drafts WHERE id=?`).get(draftId) as Row).status !== "ready") return;
    let critique: { coverage: CoverageItem[]; results: CheckResult[]; problems: string[]; score: number };
    try {
      critique = await critiqueDesign(projectId, roundId, draftId, label, checked);
    } catch (error) {
      log.push(`Pass ${pass}: drawn, but the agent couldn't critique it. ${(error as Error).message}`);
      saveChecks(db, draftId, { passes: pass, results: [], log });
      return;
    }
    const failing = critique.results.filter((r) => !r.pass);
    const problems = [...failing.map((f) => `${name(f.partId)}: ${f.note}`), ...critique.problems];
    const missing = critique.coverage.filter((c) => c.status !== "expressed").map((c) => `${c.concept} is ${c.status}: ${c.how}`);
    const done = problems.length === 0 || pass === 1 + HARDEN_REVISIONS;
    log.push(problems.length === 0
      ? `Pass ${pass}: nothing left to fix.`
      : `Pass ${pass}: found ${problems.length === 1 ? "1 thing" : `${problems.length} things`} to fix: ${problems.join("; ")}.`);
    saveChecks(db, draftId, {
      passes: pass, results: critique.results, log, coverage: critique.coverage, score: critique.score,
      unresolved: done ? problems : [],
    });
    if (done) return;
    feedback = [
      firstFeedback,
      "<harden>",
      "Before the designer sees this design, fix what your critique found. Keep everything that works.",
      ...problems.map((p) => `- ${p}`),
      ...(missing.length ? ["Concepts of the designer's it doesn't fully express yet:", ...missing.map((m) => `- ${m}`)] : []),
      "</harden>",
    ].filter(Boolean).join("\n");
  }
}

async function critiqueDesign(projectId: string, roundId: string, draftId: string, label: string, parts: ProcessPart[]) {
  const db = projectDb(projectId);
  const round = db.prepare(`SELECT bundle, stage_kind FROM rounds WHERE id=?`).get(roundId) as Row;
  const d = db.prepare(`SELECT html, screenshot FROM drafts WHERE id=?`).get(draftId) as Row;
  const bundle = JSON.parse(round.bundle) as ContextBundle;
  const layer = layerOf(round.stage_kind);
  const reply = await generate({
    step: "processCheck",
    schema: CRITIQUE_SCHEMA,
    content: [
      ...toContent(projectId, bundle.blocks.filter((b) => b.kind === "text")),
      ...(d.screenshot ? toContent(projectId, [{ kind: "image", file: path.join("screenshots", d.screenshot), mediaType: "image/png" }]) : []),
      { type: "text", text: `<design label=${JSON.stringify(label)}>\n${d.html}\n</design>` },
      {
        type: "text",
        text: prompt("process-critique", {
          layer: LAYERS[layer].name,
          parts: parts.map((p) => `- [${p.id}] ${PROCESS_PART_NAMES[p.kind]}: ${p.title}. ${p.detail}`).join("\n") || "(none)",
        }),
      },
    ],
  });
  const value = JSON.parse(reply);
  const ids = new Set(parts.map((p) => p.id));
  const seen = new Set<string>();
  return {
    coverage: (Array.isArray(value.coverage) ? value.coverage : []).flatMap((c: any): CoverageItem[] =>
      clip(c?.concept, 80) && ["expressed", "partial", "missing"].includes(c.status) ? [{ concept: clip(c.concept, 80), status: c.status, how: clip(c.how, 300) }] : []).slice(0, 12),
    results: (Array.isArray(value.results) ? value.results : []).filter((r: any) => {
      if (!ids.has(r?.partId) || seen.has(r.partId)) return false;
      seen.add(r.partId);
      return true;
    }).map((r: any): CheckResult => ({ partId: r.partId, pass: !!r.pass, note: clip(r.note, 300), by: "agent" })),
    problems: strings(value.problems, 300, 6),
    score: Math.min(10, Math.max(0, Math.round(Number(value.score) || 0))),
  };
}

/** For States: draws one design, checks the agent's own gates, and reworks it while one fails and passes remain. */
async function makeDesign(projectId: string, processId: string, draftId: string, label: string, firstFeedback: string) {
  const db = projectDb(projectId);
  const parts = atLayer(toProcess(db, processRow(db, processId)).parts, "states");
  const checked = parts.filter((p) => JUDGED.includes(p.kind) && p.owner === "agent");
  const reworkers = checked.filter((p) => p.kind === "gate" || p.kind === "loop");
  // Gates allow one rework; a loop allows as many as it says.
  const maxPasses = 1 + Math.max(reworkers.some((p) => p.kind === "gate") ? 1 : 0, ...reworkers.filter((p) => p.kind === "loop").map((p) => p.maxPasses));
  const log: string[] = [];
  let feedback = firstFeedback;
  const name = (id: string) => parts.find((p) => p.id === id)?.title ?? "a check";
  for (let pass = 1; pass <= maxPasses; pass++) {
    if (pass > 1) db.prepare(`UPDATE drafts SET status='drawing' WHERE id=?`).run(draftId);
    await renderDraft(projectId, draftId, feedback);
    if ((db.prepare(`SELECT status FROM drafts WHERE id=?`).get(draftId) as Row).status !== "ready" || checked.length === 0) return;
    let results: CheckResult[];
    try {
      results = await checkDesign(projectId, draftId, label, checked);
    } catch (error) {
      log.push(`Pass ${pass}: drawn, but the agent couldn't check it. ${(error as Error).message}`);
      saveChecks(db, draftId, { passes: pass, results: [], log });
      return;
    }
    const failing = results.filter((r) => !r.pass && reworkers.some((p) => p.id === r.partId));
    if (failing.length === 0) {
      log.push(`Pass ${pass}: passed the agent's gates.`);
      saveChecks(db, draftId, { passes: pass, results, log });
      return;
    }
    log.push(`Pass ${pass}: failed ${failing.map((f) => `“${name(f.partId)}” (${f.note})`).join(", ")}.`);
    if (pass === maxPasses) {
      log.push(`Stopped after ${pass} passes. It still fails, so it's flagged for you.`);
      saveChecks(db, draftId, { passes: pass, results, log, unresolved: failing.map((f) => `${name(f.partId)}: ${f.note}`) });
      return;
    }
    saveChecks(db, draftId, { passes: pass, results, log });
    feedback = [
      firstFeedback,
      "<rework>",
      "Your last version of this design failed these parts of the process. Redraw it so it passes them, keeping what already worked:",
      ...failing.map((f) => `- ${name(f.partId)}: ${f.note}`),
      "</rework>",
    ].filter(Boolean).join("\n");
  }
}

function saveChecks(db: Database.Database, draftId: string, checks: DraftChecks) {
  // The designer's own judgments survive the agent's later passes.
  const before = (db.prepare(`SELECT checks FROM drafts WHERE id=?`).get(draftId) as Row | undefined)?.checks;
  const theirs = before ? (JSON.parse(before) as DraftChecks).results.filter((r) => r.by === "designer") : [];
  db.prepare(`UPDATE drafts SET checks=? WHERE id=?`).run(JSON.stringify({ ...checks, results: [...checks.results, ...theirs] }), draftId);
}

async function checkDesign(projectId: string, draftId: string, label: string, parts: ProcessPart[]): Promise<CheckResult[]> {
  const db = projectDb(projectId);
  const d = db.prepare(
    `SELECT drafts.html, drafts.screenshot, screens.name FROM drafts JOIN rounds ON rounds.id = drafts.round_id
     JOIN screens ON screens.id = rounds.screen_id WHERE drafts.id=?`,
  ).get(draftId) as Row;
  const list = parts.map((p) => `- [${p.id}] ${PROCESS_PART_NAMES[p.kind]}: ${p.title}. ${p.detail}`).join("\n");
  const reply = await generate({
    step: "processCheck",
    schema: CHECK_SCHEMA,
    content: [
      ...(d.screenshot ? toContent(projectId, [{ kind: "image", file: path.join("screenshots", d.screenshot), mediaType: "image/png" }]) : []),
      { type: "text", text: `<design>\n${d.html}\n</design>` },
      { type: "text", text: prompt("process-check", { screen: d.name, label, parts: list }) },
    ],
  });
  const ids = new Set(parts.map((p) => p.id));
  const seen = new Set<string>();
  return (JSON.parse(reply).results as CheckResult[]).filter((r) => {
    if (!ids.has(r.partId) || seen.has(r.partId)) return false;
    seen.add(r.partId);
    return true;
  }).map((r) => ({ partId: r.partId, pass: !!r.pass, note: clip(r.note, 300), by: "agent" as const }));
}

/** The designer judges one of their own gates on a design. Their judgment sits beside the agent's. */
export function judge(db: Database.Database, draftId: string, body: { partId?: string; pass?: boolean | null; note?: string }) {
  const draft = db.prepare(`SELECT checks FROM drafts WHERE id=?`).get(draftId) as Row | undefined;
  if (!draft) throw new GenerationError("That design is gone.");
  if (typeof body.partId !== "string") throw new GenerationError("Say which gate.");
  const checks: DraftChecks = draft.checks ? JSON.parse(draft.checks) : { passes: 1, results: [], log: [] };
  checks.results = checks.results.filter((r) => !(r.partId === body.partId && r.by === "designer"));
  if (typeof body.pass === "boolean") checks.results.push({ partId: body.partId, pass: body.pass, note: clip(body.note, 300), by: "designer" });
  db.prepare(`UPDATE drafts SET checks=? WHERE id=?`).run(JSON.stringify(checks), draftId);
}

// The designer's turn.

export type TurnAction =
  | { action: "begin"; layer?: LayerKey }
  | { action: "again" }
  | { action: "next" }
  | { action: "finish" }
  | { action: "standard"; draftId?: string }
  | { action: "redraw" }
  | { action: "send-back" };

/** What the designer did to a design at their turn, and what failed, as words the agent can act on. */
function reactionsOn(db: Database.Database, draftId: string, parts: ProcessPart[]): string[] {
  const out: string[] = [];
  for (const r of db.prepare(`SELECT kind, text, element_path FROM reactions WHERE draft_id=? AND kind IN ('comment', 'point', 'reject') ORDER BY created_at`).all(draftId) as Row[]) {
    if (r.kind === "reject") out.push(`The designer rejected it: ${r.text}`);
    if (r.kind === "comment") out.push(`The designer said: ${r.text}`);
    if (r.kind === "point") out.push(`The designer pointed${r.element_path ? ` at ${r.element_path}` : ""}: ${r.text}`);
  }
  const checks = (db.prepare(`SELECT checks FROM drafts WHERE id=?`).get(draftId) as Row).checks;
  for (const c of checks ? (JSON.parse(checks) as DraftChecks).results : []) {
    const part = parts.find((p) => p.id === c.partId);
    if (!c.pass && part) out.push(`${c.by === "designer" ? "The designer judged" : "The agent found"} it fails “${part.title}”${c.note ? `: ${c.note}` : "."}`);
  }
  return out;
}

const pickedIn = (db: Database.Database, roundId: string) =>
  (db.prepare(`SELECT reactions.draft_id id FROM reactions JOIN drafts ON drafts.id = reactions.draft_id WHERE drafts.round_id=? AND reactions.kind='pick'`).get(roundId) as Row | undefined)?.id as string | undefined;

/** The next layer in, after this one. */
export function nextLayer(process: AgentProcess, from: LayerKey | null): LayerKey | null {
  const included = process.layers.filter((l) => l.included).map((l) => l.key);
  if (!from) return included[0] ?? null;
  return included.find((k) => LAYER_ORDER.indexOf(k) > LAYER_ORDER.indexOf(from)) ?? null;
}

/** The latest version of each design the States layer made, for Correctness to go over. */
function latestStates(db: Database.Database, processId: string): Row[] {
  const rows = db.prepare(
    `SELECT drafts.id, drafts.html, interpretations.label, rounds.number FROM drafts JOIN rounds ON rounds.id = drafts.round_id
     JOIN interpretations ON interpretations.id = drafts.interpretation_id
     WHERE rounds.process_id=? AND rounds.stage_kind IN ('key-frame', 'rest', 'rework') AND drafts.status='ready' ORDER BY rounds.number`,
  ).all(processId) as Row[];
  const latest = new Map<string, Row>();
  for (const r of rows) latest.set(r.label, r);
  return [...latest.values()];
}

/** Starts a layer, from the design the designer chose to build on. */
function enterLayer(projectId: string, processId: string, layer: LayerKey, parentDraftId: string | null) {
  const db = projectDb(projectId);
  const process = toProcess(db, processRow(db, processId));
  if (layer === "states") {
    const frames = planFrames(process.parts);
    if (frames.length === 0) throw new GenerationError("The States layer has no states yet. Add some first.");
    if (frames.length > MAX_FRAMES) throw new GenerationError(`That's ${frames.length} states. Trim them to ${MAX_FRAMES} or fewer.`);
    startStage(projectId, processId, {
      kind: "key-frame", parentDraftId,
      frames: [{ label: frames[0]!.label, rationale: `The key frame: ${frames[0]!.label}. It sets the standard for the other ${frames.length - 1}.` }],
    });
    return;
  }
  if (layer === "correctness") {
    const fromStates = latestStates(db, processId);
    const sources = fromStates.length
      ? fromStates
      : parentDraftId
        ? (db.prepare(`SELECT drafts.id, drafts.html, interpretations.label FROM drafts JOIN interpretations ON interpretations.id = drafts.interpretation_id WHERE drafts.id=?`).all(parentDraftId) as Row[])
        : [];
    if (sources.length === 0) throw new GenerationError("Choose a design to go over first.");
    startStage(projectId, processId, {
      kind: "correctness", parentDraftId: fromStates.length ? null : parentDraftId,
      frames: sources.map((s) => ({
        label: s.label, rationale: `${s.label}, gone over for correctness.`,
        feedback: `<correct>\nThe design to go over, as the designer last saw it:\n${s.html}\n</correct>`,
      })),
    });
    return;
  }
  startStage(projectId, processId, { kind: layer, parentDraftId });
}

/** Moves the process on from the designer's turn. Everything they did at their turn goes with it. */
export function takeTurn(projectId: string, processId: string, turn: TurnAction): void {
  const db = projectDb(projectId);
  const row = processRow(db, processId);
  const process = toProcess(db, row);
  if (BUSY.includes(row.status)) throw new GenerationError("Wait for it to finish first.");
  const round = row.round_id ? (db.prepare(`SELECT * FROM rounds WHERE id=?`).get(row.round_id) as Row | undefined) : undefined;

  if (turn.action === "begin") {
    const layer = turn.layer && process.layers.some((l) => l.key === turn.layer && l.included) ? turn.layer : nextLayer(process, null);
    if (!layer) throw new GenerationError("Turn on a layer first.");
    // Starting later than the top builds on whatever the designer last picked on this screen.
    const parent = layer === LAYER_ORDER.find((k) => process.layers.some((l) => l.key === k && l.included))
      ? null
      : ((db.prepare(
          `SELECT reactions.draft_id id FROM reactions JOIN drafts ON drafts.id = reactions.draft_id JOIN rounds ON rounds.id = drafts.round_id
           WHERE rounds.screen_id=? AND rounds.thread_id=? AND reactions.kind='pick' ORDER BY rounds.number DESC LIMIT 1`,
        ).get(row.screen_id, row.thread_id) as Row | undefined)?.id ?? null);
    enterLayer(projectId, processId, layer, parent);
    return;
  }
  if (!round || row.status !== "waiting") throw new GenerationError("It isn't your turn yet.");
  const kind = round.stage_kind as StageKind;
  const layer = layerOf(kind);

  if (turn.action === "again") {
    if (!CANDIDATE_LAYERS.includes(layer)) throw new GenerationError("Another round is for the layers that draw candidates.");
    startStage(projectId, processId, { kind: layer, parentDraftId: pickedIn(db, round.id) ?? round.parent_draft_id ?? null });
    return;
  }
  if (turn.action === "next") {
    const target = nextLayer(process, layer);
    if (!target) throw new GenerationError("This is the last layer. Say you're done instead.");
    const picked = pickedIn(db, round.id);
    if (CANDIDATE_LAYERS.includes(layer) && !picked) throw new GenerationError(`Pick the one to build on first.`);
    enterLayer(projectId, processId, target, picked ?? (kind === "correctness" ? null : round.parent_draft_id ?? null));
    return;
  }
  if (turn.action === "finish") {
    db.prepare(`UPDATE processes SET status='finishing', error=NULL, updated_at=? WHERE id=?`).run(now(), processId);
    void writeFinding(projectId, processId);
    return;
  }
  if (turn.action === "standard") {
    const key = turn.draftId ?? (db.prepare(`SELECT id FROM drafts WHERE round_id=? AND status='ready' LIMIT 1`).get(round.id) as Row | undefined)?.id;
    if (!key) throw new GenerationError("There's no key frame to set as the standard.");
    // Setting the standard is the designer's pick, recorded like any other.
    if (!db.prepare(`SELECT 1 FROM reactions WHERE draft_id=? AND kind='pick'`).get(key)) {
      db.prepare(`DELETE FROM reactions WHERE kind='pick' AND draft_id IN (SELECT id FROM drafts WHERE round_id=?)`).run(round.id);
      db.prepare(`INSERT INTO reactions (id, draft_id, kind, text, created_at) VALUES (?, ?, 'pick', '', ?)`).run(newId(), key, now());
    }
    const keyLabel = (db.prepare(`SELECT interpretations.label FROM drafts JOIN interpretations ON interpretations.id = drafts.interpretation_id WHERE drafts.id=?`).get(key) as Row).label as string;
    const rest = planFrames(process.parts).filter((f) => f.label !== keyLabel);
    if (rest.length === 0) {
      const after = nextLayer(process, "states");
      if (after) enterLayer(projectId, processId, after, key);
      else db.prepare(`UPDATE processes SET status='done', updated_at=? WHERE id=?`).run(now(), processId);
      return;
    }
    startStage(projectId, processId, { kind: "rest", parentDraftId: key, frames: rest.map((f) => ({ label: f.label, rationale: `One of the states this process makes: ${f.label}.` })) });
    return;
  }
  if (turn.action === "redraw" || turn.action === "send-back") {
    const drafts = db.prepare(
      `SELECT drafts.id, drafts.html, interpretations.label FROM drafts JOIN interpretations ON interpretations.id = drafts.interpretation_id
       WHERE drafts.round_id=? AND drafts.status IN ('ready', 'failed') AND drafts.dropped=0 ORDER BY interpretations.position`,
    ).all(round.id) as Row[];
    const parts = atLayer(process.parts, layer);
    const back = drafts.flatMap((d) => {
      const said = reactionsOn(db, d.id, parts);
      if (said.length === 0) return [];
      return [{
        label: d.label as string,
        rationale: `Reworked from round ${round.number}: ${d.label}.`,
        feedback: [
          "<rework>",
          `The designer sent this design back after round ${round.number}. Redraw it, acting on everything below and keeping what they didn't object to.`,
          ...said.map((s) => `- ${s}`),
          d.html ? `The version they reacted to:\n${d.html}` : "",
          "</rework>",
        ].filter(Boolean).join("\n"),
      }];
    });
    if (back.length === 0) {
      throw new GenerationError(turn.action === "redraw"
        ? "Say what to change first: comment on it, point at part of it, or judge a gate."
        : "React to the designs you want changed first: reject, comment, point, or judge a gate.");
    }
    const reworkKind: StageKind = kind === "correctness" ? "correctness" : turn.action === "redraw" ? "key-frame" : "rework";
    startStage(projectId, processId, { kind: reworkKind, parentDraftId: kind === "key-frame" ? round.parent_draft_id : null, frames: back });
  }
}

/** Writes up what the work found, from its rounds and the designer's reactions to them. */
async function writeFinding(projectId: string, processId: string) {
  const db = projectDb(projectId);
  const row = processRow(db, processId);
  try {
    const bundle = buildBundle(db, row.screen_id, { trigger: "first", parentDraftId: null, triggerReactionId: null, threadId: row.thread_id });
    const stages = (db.prepare(`SELECT number, stage FROM rounds WHERE process_id=? ORDER BY number`).all(processId) as Row[])
      .map((r) => `Round ${r.number}: ${r.stage}`).join("\n");
    const reply = await generate({
      step: "processDesign",
      schema: FINDING_SCHEMA,
      content: [...toContent(projectId, bundle.blocks), { type: "text", text: prompt("process-finding", { stages }) }],
    });
    const f = JSON.parse(reply);
    const finding: Finding = {
      summary: clip(f.summary, 800), worked: strings(f.worked, 300, 6), rejected: strings(f.rejected, 300, 6), open: strings(f.open, 300, 6),
    };
    db.prepare(`UPDATE processes SET status='done', finding=?, updated_at=? WHERE id=?`).run(JSON.stringify(finding), now(), processId);
  } catch (error) {
    db.prepare(`UPDATE processes SET status='waiting', error=?, updated_at=? WHERE id=?`).run((error as Error).message, now(), processId);
  }
}
