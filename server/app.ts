import { sketchParti } from "./parti.js";
import { breakDown } from "./inspiration.js";
import { addPart, handoff, judge, patchLayer, patchPart, patchSettings, removePart, reviseProcess, setGoal, startProcess, takeTurn, type TurnAction } from "./process.js";
import { Hono } from "hono";
import fs from "node:fs";
import path from "node:path";
import type { BriefSynthesis, Device, Endpoint, Flow, RelationKind, Region, Status, TangentMove, TradeoffVerdict } from "../shared/types.js";
import { closeProject, DATA_DIR, newId, now, projectDb, projectDir, projectExists, projectsDir } from "./db.js";
import { planStatus } from "./claudeCode.js";
import { hasCredentials, modelChoice, provider, setModelChoice, setProvider } from "./model.js";
import {
  capturePoint, drawRound, locateIn, measureDraft, planNotes, retryDraft, retryInterpret, screenIsBusy, startProvocation, startRound,
} from "./pipeline.js";
import { discardToolLinksBetween, getCanvas, pairKey } from "./canvas.js";
import { compareThreads, draftLabel, fileUrl, getProject, listBookmarks, listNotes, listParts, listScreens, screenDetail } from "./queries.js";
import { defaultThreadId, deleteThread, listThreads, resolveThread, setThreadFidelity, threadFidelity, threadScreen } from "./threads.js";
import { startAutopilot, stopAutopilot } from "./autopilot.js";
import { editExport, exportCandidates, exportSources, exportZip, getExport, latestExport, redraftExport, startExport } from "./export.js";
import { removeDirection, renewDirection } from "./direction.js";
import { readReaction } from "./readings.js";
import { acceptRuleSuggestion, dismissRuleSuggestion, suggestRules } from "./ruleSuggestions.js";
import { answerAssumption, answerQuestion, askAfterPick, clearOpenQuestions, callOnContext, correctReading, fillAlternatives, skipQuestion, weighTradeoff } from "./questions.js";
import { addRecipeItem, defaultsLibrary, deleteDefaultsSet, listRecipe, patchRecipeItem, removeRecipeItem, renameDefaultsSet, restoreCovered, restoreDefaults, saveDefaultsSet, startWithDefaultsSet, useDefaultsSet } from "./recipe.js";
import { addGoal, addTask, finishTask, listGoals, listTasks, patchGoal, patchTask, removeGoal, removeTask, skipTask, startTask, suggestGoals, suggestTasks } from "./plan.js";
import { proposeManifestations, refreshSuggestions } from "./suggest.js";
import { askForTangents, type TargetKind } from "./tangents.js";
import { FIDELITIES, MODEL_CHOICES, type Fidelity, type ModelChoice } from "../shared/types.js";

type Row = Record<string, any>;

const IMAGE_TYPES: Record<string, string> = {
  "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp",
};
// The API limits base64 images to 5 MB. The client downsizes before uploading, so this is a backstop.
const MAX_IMAGE_BYTES = 3.7 * 1024 * 1024;

/** Drafts are model-written HTML. They get no scripts, no network and an opaque origin. */
const DRAFT_CSP =
  "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:";

export const app = new Hono();

// Any website can send requests to localhost. Only this app may spend the designer's API budget.
app.use("/api/*", async (c, next) => {
  const origin = c.req.header("origin");
  if (origin && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) {
    return c.json({ error: "Requests from other sites are not allowed." }, 403);
  }
  await next();
});

app.onError((error, c) => {
  console.error(error);
  return c.json({ error: error.message }, 500);
});

app.get("/api/status", async (c) => {
  const runsOn = provider();
  const plan = runsOn === "plan" ? await planStatus() : null;
  return c.json({ provider: runsOn, hasCredentials: runsOn === "plan" ? !plan!.problem : hasCredentials(), plan });
});

/** What model calls run on, for the whole app: the designer's Claude plan, or API credits. */
app.get("/api/settings", async (c) => c.json({ provider: provider(), model: modelChoice(), hasApiKey: hasCredentials(), plan: await planStatus(c.req.query("fresh") === "1") }));

/** The defaults library from the profile menu (no project): list, rename, delete, and what new threads start with. */
app.get("/api/defaults-library", (c) => c.json(defaultsLibrary(null, null)));
app.patch("/api/defaults-sets/:set", async (c) => {
  const { name } = await c.req.json<{ name?: string }>();
  try { renameDefaultsSet(c.req.param("set"), String(name ?? "")); } catch (e) { return c.json({ error: (e as Error).message }, 400); }
  return c.json(defaultsLibrary(null, null));
});
app.delete("/api/defaults-sets/:set", (c) => { deleteDefaultsSet(c.req.param("set")); return c.json(defaultsLibrary(null, null)); });
app.post("/api/defaults-sets/:set/start-with", (c) => {
  try { startWithDefaultsSet(c.req.param("set")); } catch (e) { return c.json({ error: (e as Error).message }, 400); }
  return c.json(defaultsLibrary(null, null));
});

app.patch("/api/settings", async (c) => {
  const { provider: next, model } = await c.req.json<{ provider?: string; model?: string }>();
  if (next !== undefined) {
    if (next !== "plan" && next !== "api") return c.json({ error: "Choose your Claude plan or API credits." }, 400);
    setProvider(next);
  }
  if (model !== undefined) {
    if (!MODEL_CHOICES.some((m) => m.value === model)) return c.json({ error: "Choose one of the models offered." }, 400);
    setModelChoice(model as ModelChoice);
  }
  return c.json({ provider: provider(), model: modelChoice(), hasApiKey: hasCredentials(), plan: await planStatus(next !== undefined) });
});

app.get("/api/projects", (c) => {
  fs.mkdirSync(projectsDir(), { recursive: true });
  const projects = fs
    .readdirSync(projectsDir())
    .filter(projectExists)
    .map((id) => getProject(projectDb(id)))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return c.json(projects);
});

/**
 * Deletes a project: its folder moves to the data folder's "deleted" folder (with when it was deleted),
 * so it can be recovered by moving it back. Not while one of its rounds is being drawn.
 */
app.delete("/api/projects/:id", (c) => {
  const id = c.req.param("id");
  if (!projectExists(id)) return c.json({ error: "Project not found." }, 404);
  const drawing = projectDb(id).prepare(`SELECT 1 FROM rounds WHERE status IN ('interpreting', 'drawing') LIMIT 1`).get();
  if (drawing) return c.json({ error: "A round is being drawn in this project. Delete it once it's done." }, 409);
  closeProject(id);
  const bin = path.join(DATA_DIR, "deleted");
  fs.mkdirSync(bin, { recursive: true });
  fs.renameSync(projectDir(id), path.join(bin, `${id}-${new Date().toISOString().replace(/[:.]/g, "-")}`));
  return c.json({ ok: true });
});

app.post("/api/projects", async (c) => {
  const { name, device } = await c.req.json<{ name: string; device: Device }>();
  if (!name?.trim()) return c.json({ error: "Give the project a name." }, 400);
  if (device !== "mobile" && device !== "desktop") return c.json({ error: "Pick mobile or desktop." }, 400);
  const id = newId();
  projectDb(id)
    .prepare(`INSERT INTO project (id, name, device, created_at) VALUES (?, ?, ?, ?)`)
    .run(id, name.trim(), device, now());
  return c.json(getProject(projectDb(id)));
});

const api = new Hono<{ Variables: { db: ReturnType<typeof projectDb>; pid: string } }>();

api.use("*", async (c, next) => {
  const pid = c.req.param("pid") as string;
  if (!projectExists(pid)) return c.json({ error: "Project not found." }, 404);
  c.set("pid", pid);
  c.set("db", projectDb(pid));
  await next();
});

api.get("/", (c) => c.json(getProject(c.var.db)));

api.patch("/", async (c) => {
  const { flow, goal, fidelity, name, device } = await c.req.json<{ flow?: Flow; goal?: string; fidelity?: string; name?: string; device?: string }>();
  // Mobile or desktop can change only before the first screen: every design after is drawn at its size.
  if (device !== undefined) {
    if (device !== "mobile" && device !== "desktop") return c.json({ error: "Pick mobile or desktop." }, 400);
    if ((c.var.db.prepare(`SELECT COUNT(*) n FROM screens`).get() as Row).n > 0) return c.json({ error: "Designs are already drawn at this size, so it can't change now." }, 400);
    c.var.db.prepare(`UPDATE project SET device=?`).run(device);
  }
  if (name !== undefined) {
    const clean = String(name).trim().slice(0, 120);
    if (!clean) return c.json({ error: "Give the project a name." }, 400);
    c.var.db.prepare(`UPDATE project SET name=?`).run(clean);
  }
  if (flow !== undefined) {
    if (flow !== "review" && flow !== "immediate") return c.json({ error: "Unknown flow." }, 400);
    c.var.db.prepare(`UPDATE project SET flow=?`).run(flow);
  }
  // How finished the next drafts are. Drafts already drawn keep the fidelity they were drawn at.
  if (fidelity !== undefined) {
    if (!FIDELITIES.includes(fidelity as Fidelity)) return c.json({ error: "Unknown fidelity." }, 400);
    c.var.db.prepare(`UPDATE project SET fidelity=?`).run(fidelity);
  }
  // The project's goal, in the designer's words: what the whole product is working toward.
  if (typeof goal === "string") c.var.db.prepare(`UPDATE project SET goal=?`).run(goal.trim().slice(0, 1000));
  return c.json(getProject(c.var.db));
});

// Notes

const noteById = (c: { var: { db: ReturnType<typeof projectDb>; pid: string } }, id: string) =>
  listNotes(c.var.db, c.var.pid).find((n) => n.id === id);

api.get("/notes", (c) => c.json(listNotes(c.var.db, c.var.pid)));

const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);

api.post("/notes", async (c) => {
  const body = await c.req
    .json<{ text?: string; kind?: string; x?: number; y?: number }>()
    .catch(() => ({}) as { text?: string; kind?: string; x?: number; y?: number });
  const id = newId();
  const t = now();
  c.var.db
    .prepare(`INSERT INTO notes (id, text, kind, x, y, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(id, body.text ?? "", body.kind === "summary" || body.kind === "inspiration" ? body.kind : "note", finite(body.x) ? body.x : null, finite(body.y) ? body.y : null, t, t);
  return c.json(noteById(c, id));
});

api.patch("/notes/:id", async (c) => {
  const body = await c.req.json<{ text?: string; x?: number; y?: number }>();
  const id = c.req.param("id");
  if (typeof body.text === "string") c.var.db.prepare(`UPDATE notes SET text=?, updated_at=? WHERE id=?`).run(body.text, now(), id);
  if (finite(body.x) && finite(body.y)) c.var.db.prepare(`UPDATE notes SET x=?, y=? WHERE id=?`).run(body.x, body.y, id);
  return c.json(noteById(c, id) ?? null);
});

api.delete("/notes/:id", (c) => {
  c.var.db.prepare(`UPDATE notes SET deleted_at=? WHERE id=?`).run(now(), c.req.param("id"));
  return c.json({ ok: true });
});

// Agent processes

/** Starts designing the ladder of work an agent will do on this screen with the designer. */
api.post("/screens/:id/processes", async (c) => {
  const body = await c.req.json<{ threadId?: string; fromProcessId?: string }>().catch(() => ({}) as { threadId?: string; fromProcessId?: string });
  if (!c.var.db.prepare(`SELECT 1 FROM screens WHERE id=?`).get(c.req.param("id"))) return c.json({ error: "Screen not found." }, 404);
  return c.json({ id: startProcess(c.var.pid, c.req.param("id"), resolveThread(c.var.db, body.threadId, c.req.param("id")), body.fromProcessId ?? null) });
});

api.post("/processes/:id/revise", async (c) => {
  const { instruction = "" } = await c.req.json<{ instruction?: string }>().catch(() => ({}) as { instruction?: string });
  reviseProcess(c.var.pid, c.req.param("id"), instruction);
  return c.json({ ok: true });
});

api.patch("/processes/:id", async (c) => {
  patchSettings(c.var.db, c.req.param("id"), await c.req.json());
  return c.json({ ok: true });
});

/** Adds a goal in the designer's words. */
api.post("/processes/:id/goals", async (c) => {
  const { text } = await c.req.json<{ text?: string }>();
  setGoal(c.var.db, c.req.param("id"), null, text ?? "");
  return c.json({ ok: true });
});

/** Rewrites a goal, making it the designer's. */
api.patch("/processes/:id/goals/:goalId", async (c) => {
  const { text } = await c.req.json<{ text?: string }>();
  setGoal(c.var.db, c.req.param("id"), c.req.param("goalId"), text ?? "");
  return c.json({ ok: true });
});

api.delete("/processes/:id/goals/:goalId", (c) => {
  setGoal(c.var.db, c.req.param("id"), c.req.param("goalId"), null);
  return c.json({ ok: true });
});

/** Turns a layer on or off, or puts its goal in the designer's words. */
api.patch("/processes/:id/layers/:key", async (c) => {
  patchLayer(c.var.db, c.req.param("id"), c.req.param("key"), await c.req.json());
  return c.json({ ok: true });
});

api.patch("/processes/:id/parts/:partId", async (c) => {
  patchPart(c.var.db, c.req.param("id"), c.req.param("partId"), await c.req.json());
  return c.json({ ok: true });
});

api.post("/processes/:id/parts", async (c) => {
  addPart(c.var.db, c.req.param("id"), await c.req.json());
  return c.json({ ok: true });
});

api.delete("/processes/:id/parts/:partId", (c) => {
  removePart(c.var.db, c.req.param("id"), c.req.param("partId"));
  return c.json({ ok: true });
});

/** The process written out for an agent somewhere else. */
api.get("/processes/:id/handoff", (c) => {
  const text = handoff(c.var.db, c.req.param("id"));
  return c.body(text, 200, { "content-type": "text/markdown; charset=utf-8" });
});

/** Starts the process, or moves it on from the designer's turn. */
api.post("/processes/:id/turn", async (c) => {
  const turn = await c.req.json<TurnAction>();
  try {
    takeTurn(c.var.pid, c.req.param("id"), turn);
  } catch (error) {
    return c.json({ error: (error as Error).message }, 409);
  }
  return c.json({ ok: true });
});

/** The designer's judgment of one of their own gates on a design. */
api.put("/drafts/:id/judgements", async (c) => {
  judge(c.var.db, c.req.param("id"), await c.req.json());
  return c.json({ ok: true });
});

// Inspiration images

/** Breaks an inspiration image down into what it is, what it's for, and what it's doing. */
api.post("/notes/:id/breakdown", async (c) => {
  await breakDown(c.var.pid, c.req.param("id"));
  return c.json(noteById(c, c.req.param("id")) ?? null);
});

/** The designer's own reading of what an inspiration is and is for. It's theirs from then on. */
api.patch("/breakdowns/:noteId", async (c) => {
  const body = await c.req.json<{ of?: string; for?: string }>();
  const db = c.var.db;
  const row = db.prepare(`SELECT * FROM breakdowns WHERE note_id=?`).get(c.req.param("noteId")) as Row | undefined;
  if (!row) return c.json({ error: "Break the image down first." }, 404);
  db.prepare(`UPDATE breakdowns SET subject=?, purpose=?, edited=1 WHERE note_id=?`)
    .run(String(body.of ?? row.subject).trim().slice(0, 300), String(body.for ?? row.purpose).trim().slice(0, 300), row.note_id);
  return c.json(noteById(c, row.note_id) ?? null);
});

/** Keeps an aspect: it becomes a note, in the model's words until the designer rewrites them. */
api.post("/aspects/:id/keep", async (c) => {
  const { x, y } = await c.req.json<{ x?: number; y?: number }>().catch(() => ({}) as { x?: number; y?: number });
  const db = c.var.db;
  const aspect = db.prepare(`SELECT * FROM aspects WHERE id=?`).get(c.req.param("id")) as Row | undefined;
  if (!aspect) return c.json({ error: "That aspect is gone." }, 404);
  if (aspect.note_id && db.prepare(`SELECT 1 FROM notes WHERE id=?`).get(aspect.note_id)) {
    // Kept before and since deleted: bring that note back rather than making another.
    db.prepare(`UPDATE notes SET deleted_at=NULL WHERE id=?`).run(aspect.note_id);
    db.prepare(`UPDATE aspects SET status='kept' WHERE id=?`).run(aspect.id);
    return c.json(noteById(c, aspect.note_id));
  }
  const noteId = newId();
  const t = now();
  db.transaction(() => {
    db.prepare(`INSERT INTO notes (id, text, kind, x, y, from_aspect_id, created_at, updated_at) VALUES (?, ?, 'note', ?, ?, ?, ?, ?)`)
      .run(noteId, aspect.text, finite(x) ? x : null, finite(y) ? y : null, aspect.id, t, t);
    db.prepare(`UPDATE aspects SET status='kept', note_id=? WHERE id=?`).run(noteId, aspect.id);
  })();
  return c.json(noteById(c, noteId));
});

/** Leaves an aspect out. It's remembered so it isn't offered again. */
api.post("/aspects/:id/dismiss", (c) => {
  c.var.db.prepare(`UPDATE aspects SET status='dismissed' WHERE id=? AND status='suggested'`).run(c.req.param("id"));
  return c.json({ ok: true });
});

api.post("/notes/:id/restore", (c) => {
  c.var.db.prepare(`UPDATE notes SET deleted_at=NULL WHERE id=?`).run(c.req.param("id"));
  return c.json(noteById(c, c.req.param("id")) ?? null);
});

api.post("/notes/:id/attachments", async (c) => {
  const mediaType = c.req.header("content-type") ?? "";
  const extension = IMAGE_TYPES[mediaType];
  if (!extension) return c.json({ error: "Attach a PNG, JPEG, GIF or WebP image." }, 400);
  const bytes = Buffer.from(await c.req.arrayBuffer());
  if (bytes.length > MAX_IMAGE_BYTES) return c.json({ error: "That image is over 3.7 MB. Use a smaller one." }, 400);
  const id = newId();
  const file = `${id}.${extension}`;
  fs.writeFileSync(path.join(projectDir(c.var.pid), "attachments", file), bytes);
  c.var.db
    .prepare(`INSERT INTO attachments (id, note_id, file, media_type, created_at) VALUES (?, ?, ?, ?, ?)`)
    .run(id, c.req.param("id"), file, mediaType, now());
  return c.json(noteById(c, c.req.param("id")));
});

api.delete("/attachments/:id", (c) => {
  const row = c.var.db.prepare(`SELECT file FROM attachments WHERE id=?`).get(c.req.param("id")) as Row | undefined;
  if (row) {
    // The file stays: rounds that already used this image store a path to it in their bundle.
    c.var.db.prepare(`DELETE FROM attachments WHERE id=?`).run(c.req.param("id"));
  }
  return c.json({ ok: true });
});

api.get("/files/:kind/:file", (c) => {
  const { kind, file } = c.req.param();
  if ((kind !== "attachments" && kind !== "screenshots") || !/^[a-f0-9]{10}\.(png|jpg|gif|webp)$/.test(file)) {
    return c.json({ error: "File not found." }, 404);
  }
  const full = path.join(projectDir(c.var.pid), kind, file);
  if (!fs.existsSync(full)) return c.json({ error: "File not found." }, 404);
  const type = Object.entries(IMAGE_TYPES).find(([, ext]) => file.endsWith(ext))?.[0] ?? "image/png";
  return c.body(fs.readFileSync(full), 200, { "content-type": type, "x-content-type-options": "nosniff" });
});

// Screens

api.get("/screens", (c) => c.json(listScreens(c.var.db, c.var.pid)));

api.post("/screens/plan", async (c) => {
  const { name, purpose } = await c.req.json<{ name: string; purpose: string }>();
  return c.json(await planNotes(c.var.pid, name, purpose));
});

const savedParts = (db: ReturnType<typeof projectDb>, ids: unknown): string[] =>
  Array.isArray(ids) ? ids.filter((id) => typeof id === "string" && db.prepare(`SELECT 1 FROM parts WHERE id=?`).get(id)) : [];

/** Only drawn drafts can be referenced. Unknown ids are dropped rather than refused. */
const drawnDrafts = (db: ReturnType<typeof projectDb>, ids: unknown): string[] =>
  Array.isArray(ids)
    ? ids.filter((id) => typeof id === "string" && db.prepare(`SELECT 1 FROM drafts WHERE id=? AND html IS NOT NULL`).get(id))
    : [];

api.post("/screens", async (c) => {
  const body = await c.req.json<{
    name: string; purpose: string; includedNoteIds: string[]; excludedNoteIds: string[]; referenceDraftIds?: string[]; referencePartIds?: string[];
    threadId?: string; fidelity?: string; kind?: string; fromDraftId?: string;
  }>();
  const kind = body.kind === "flow" ? "flow" : "screen";
  if (!body.name?.trim() || !body.purpose?.trim()) {
    return c.json({ error: kind === "flow" ? "A flow needs a name and the task it covers." : "A screen needs a name and a purpose." }, 400);
  }
  const references = drawnDrafts(c.var.db, body.referenceDraftIds);
  const parts = savedParts(c.var.db, body.referencePartIds);
  // A flow can start from a design on a screen: its first step is that design.
  const from = kind === "flow" ? drawnDrafts(c.var.db, body.fromDraftId ? [body.fromDraftId] : [])[0] ?? null : null;
  if (!body.includedNoteIds?.length && references.length === 0 && parts.length === 0 && !from) {
    return c.json({ error: "Include at least one note or bookmark." }, 400);
  }
  const id = newId();
  c.var.db
    .prepare(
      `INSERT INTO screens (id, name, purpose, included_note_ids, excluded_note_ids, reference_draft_ids, reference_part_ids, kind, from_draft_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(id, body.name.trim(), body.purpose.trim(), JSON.stringify(body.includedNoteIds ?? []), JSON.stringify(body.excludedNoteIds ?? []),
      JSON.stringify(references), JSON.stringify(parts), kind, from, now());
  // A new screen starts with a thread of its own, at the fidelity chosen for it.
  const threadId = defaultThreadId(c.var.db, id);
  setThreadFidelity(c.var.db, threadId, body.fidelity);
  startRound(c.var.pid, id, { trigger: "first", parentDraftId: null, triggerReactionId: null, threadId });
  return c.json(screenDetail(c.var.db, c.var.pid, id, threadId));
});

/** A screen as drawn in one thread. With no thread named, the first one. */
api.get("/screens/:id", (c) => {
  if (!c.var.db.prepare(`SELECT 1 FROM screens WHERE id=?`).get(c.req.param("id"))) return c.json({ error: "Screen not found." }, 404);
  const detail = screenDetail(c.var.db, c.var.pid, c.req.param("id"), resolveThread(c.var.db, c.req.query("thread"), c.req.param("id")));
  return detail ? c.json(detail) : c.json({ error: "Screen not found." }, 404);
});

/** Every thread's latest round of this screen, side by side. */
api.get("/screens/:id/compare", (c) => {
  if (!c.var.db.prepare(`SELECT 1 FROM screens WHERE id=?`).get(c.req.param("id"))) return c.json({ error: "Screen not found." }, 404);
  return c.json(compareThreads(c.var.db, c.var.pid, c.req.param("id")));
});

/** Draws a screen's first round in a thread that hasn't drawn it yet, or starts it over there. */
api.post("/screens/:id/start", async (c) => {
  const { threadId } = await c.req.json<{ threadId?: string }>();
  const screenId = c.req.param("id");
  if (!c.var.db.prepare(`SELECT 1 FROM screens WHERE id=?`).get(screenId)) return c.json({ error: "Screen not found." }, 404);
  const thread = resolveThread(c.var.db, threadId, screenId);
  const blocked = busy(c, screenId, thread);
  if (blocked) return c.json({ error: blocked }, 409);
  startRound(c.var.pid, screenId, { trigger: "first", parentDraftId: null, triggerReactionId: null, threadId: thread });
  return c.json({ ok: true });
});

/** Changes which notes and bookmarks the next round uses. Earlier rounds keep the bundle they were sent. */
api.patch("/screens/:id", async (c) => {
  const body = await c.req.json<{ includedNoteIds?: string[]; excludedNoteIds?: string[]; referenceDraftIds?: string[]; referencePartIds?: string[] }>();
  const db = c.var.db;
  const id = c.req.param("id");
  if (body.includedNoteIds && body.excludedNoteIds) {
    db.prepare(`UPDATE screens SET included_note_ids=?, excluded_note_ids=? WHERE id=?`)
      .run(JSON.stringify(body.includedNoteIds), JSON.stringify(body.excludedNoteIds), id);
  }
  if (body.referenceDraftIds) {
    db.prepare(`UPDATE screens SET reference_draft_ids=? WHERE id=?`).run(JSON.stringify(drawnDrafts(db, body.referenceDraftIds)), id);
  }
  if (body.referencePartIds) {
    db.prepare(`UPDATE screens SET reference_part_ids=? WHERE id=?`).run(JSON.stringify(savedParts(db, body.referencePartIds)), id);
  }
  return c.json(screenDetail(c.var.db, c.var.pid, c.req.param("id"), resolveThread(c.var.db, c.req.query("thread"), c.req.param("id"))));
});

/** Gives one bookmark or saved part to a screen as reference, or takes it away. Used from the bookmarks panel. */
api.put("/screens/:id/references", async (c) => {
  const body = await c.req.json<{ kind?: string; id?: string; member?: boolean }>();
  const db = c.var.db;
  const screenId = c.req.param("id");
  const row = db.prepare(`SELECT reference_draft_ids, reference_part_ids FROM screens WHERE id=?`).get(screenId) as Record<string, any> | undefined;
  if (!row) return c.json({ error: "That screen no longer exists." }, 404);
  if (body.kind !== "draft" && body.kind !== "part") return c.json({ error: "Say whether it's a draft or a part." }, 400);
  const column = body.kind === "draft" ? "reference_draft_ids" : "reference_part_ids";
  const current: string[] = JSON.parse(row[column] ?? "[]");
  const next = body.member ? [...new Set([...current, String(body.id)])] : current.filter((x) => x !== body.id);
  const clean = body.kind === "draft" ? drawnDrafts(db, next) : savedParts(db, next);
  db.prepare(`UPDATE screens SET ${column}=? WHERE id=?`).run(JSON.stringify(clean), screenId);
  return c.json({ ok: true });
});

// Rounds and interpretations

api.get("/rounds/:id/bundle", (c) => {
  const row = c.var.db.prepare(`SELECT bundle FROM rounds WHERE id=?`).get(c.req.param("id")) as Row | undefined;
  return c.json(row?.bundle ? JSON.parse(row.bundle) : null);
});

api.post("/rounds/:id/retry", (c) => {
  const round = c.var.db.prepare(`SELECT trigger FROM rounds WHERE id=?`).get(c.req.param("id")) as Row | undefined;
  if (round?.trigger === "process") return c.json({ error: "Start this stage again from the agent work view." }, 409);
  retryInterpret(c.var.pid, c.req.param("id"));
  return c.json({ ok: true });
});

api.post("/rounds/:id/draw", (c) => {
  const db = c.var.db;
  const roundId = c.req.param("id");
  const round = db.prepare(`SELECT status FROM rounds WHERE id=?`).get(roundId) as Row | undefined;
  if (round?.status !== "review") return c.json({ error: "This round is not waiting for review." }, 409);
  const { kept } = db
    .prepare(`SELECT COUNT(*) kept FROM interpretations WHERE round_id=? AND status != 'dismissed'`)
    .get(roundId) as Row;
  if (kept === 0) return c.json({ error: "Keep at least one interpretation to draw." }, 400);
  db.prepare(`UPDATE interpretations SET status='confirmed' WHERE round_id=? AND status='suggested'`).run(roundId);
  void drawRound(c.var.pid, roundId);
  return c.json({ ok: true });
});

api.patch("/interpretations/:id", async (c) => {
  const body = await c.req.json<{ label?: string; rationale?: string; status?: Status }>();
  const db = c.var.db;
  const id = c.req.param("id");
  if (body.label !== undefined || body.rationale !== undefined) {
    // Once edited, these words are the designer's.
    db.prepare(
      `UPDATE interpretations SET label=COALESCE(?, label), rationale=COALESCE(?, rationale), source='designer' WHERE id=?`,
    ).run(body.label ?? null, body.rationale ?? null, id);
  }
  if (body.status) db.prepare(`UPDATE interpretations SET status=? WHERE id=?`).run(body.status, id);
  return c.json({ ok: true });
});

// Drafts and reactions

/** A drawn design, named for display, as when a flow starts from it. */
api.get("/drafts/:id/summary", (c) => {
  const db = c.var.db;
  const draft = draftRow(db, c.req.param("id"));
  if (!draft || draft.status !== "ready") return c.json({ error: "That design isn't drawn." }, 404);
  return c.json({ id: draft.id, name: draftLabel(db, draft.id, null), screenshotUrl: fileUrl(c.var.pid, "screenshots", draft.screenshot ?? null) });
});

api.get("/drafts/:id/html", (c) => {
  const row = c.var.db.prepare(`SELECT html FROM drafts WHERE id=?`).get(c.req.param("id")) as Row | undefined;
  if (!row?.html) return c.json({ error: "Draft not found." }, 404);
  return c.html(row.html, 200, { "content-security-policy": DRAFT_CSP, "x-content-type-options": "nosniff" });
});

api.post("/drafts/:id/retry", (c) => {
  retryDraft(c.var.pid, c.req.param("id"));
  return c.json({ ok: true });
});

const isRegion = (r: unknown): r is Region =>
  !!r && typeof r === "object" &&
  ["x", "y", "width", "height"].every((k) => typeof (r as Record<string, unknown>)[k] === "number" && Number.isFinite((r as Record<string, number>)[k]) && (r as Record<string, number>)[k]! >= 0);

const draftRow = (db: ReturnType<typeof projectDb>, id: string) =>
  db.prepare(
    `SELECT drafts.*, rounds.screen_id, rounds.thread_id FROM drafts JOIN rounds ON rounds.id = drafts.round_id WHERE drafts.id=?`,
  ).get(id) as Row | undefined;

const insertReaction = (db: ReturnType<typeof projectDb>, draftId: string, kind: string, text: string, extra: Row = {}) => {
  const id = (extra.id as string) ?? newId();
  db.prepare(
    `INSERT INTO reactions (id, draft_id, kind, text, created_at, region, element_path, element_html, crop, mix_sources)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id, draftId, kind, text, now(),
    extra.region ? JSON.stringify(extra.region) : null, extra.elementPath ?? null, extra.elementHtml ?? null,
    extra.crop ?? null, extra.mixSources ? JSON.stringify(extra.mixSources) : null,
  );
  return id;
};

/** One pick per round. Picking again moves it, and picking the same draft clears it. Picking undoes a rejection. */
api.post("/drafts/:id/pick", (c) => {
  const db = c.var.db;
  const draftId = c.req.param("id");
  const draft = draftRow(db, draftId);
  if (!draft) return c.json({ error: "Draft not found." }, 404);
  const trigger = (db.prepare(`SELECT trigger FROM rounds WHERE id=?`).get(draft.round_id) as Row).trigger;
  if (trigger === "tangent") return c.json({ error: "A provocation isn't a candidate, so it can't be picked." }, 400);
  const unpicked = db.transaction(() => {
    const had = db.prepare(`SELECT id FROM reactions WHERE draft_id=? AND kind='pick'`).get(draftId);
    db.prepare(
      `DELETE FROM reactions WHERE kind='pick' AND draft_id IN (SELECT id FROM drafts WHERE round_id=?)`,
    ).run(draft.round_id);
    if (!had) {
      db.prepare(`DELETE FROM reactions WHERE draft_id=? AND kind='reject'`).run(draftId);
      insertReaction(db, draftId, "pick", "");
      db.prepare(`UPDATE interpretations SET status='confirmed' WHERE id=?`).run(draft.interpretation_id);
    }
    clearOpenQuestions(db, draft.round_id);
    return !!had;
  })();
  // A new pick gets questions about it; unpicking leaves the round without any waiting.
  if (!unpicked) void askAfterPick(c.var.pid, draft.round_id);
  return c.json({ ok: true });
});

// Context back: settling what a design assumed, and correcting how a round read the designer

api.post("/drafts/:id/assumptions/alternatives", async (c) => {
  try {
    await fillAlternatives(c.var.pid, c.req.param("id"));
  } catch (error) {
    return c.json({ error: (error as Error).message }, 400);
  }
  return c.json({ ok: true });
});

api.post("/drafts/:id/assumptions/:index", async (c) => {
  const { answer, thumb } = await c.req.json<{ answer?: string | null; thumb?: boolean }>();
  try {
    answerAssumption(c.var.db, c.req.param("id"), Number(c.req.param("index")), answer === null ? null : String(answer ?? ""), thumb === true);
  } catch (error) {
    return c.json({ error: (error as Error).message }, 400);
  }
  return c.json({ ok: true });
});

api.post("/drafts/:id/tradeoffs/:index", async (c) => {
  const { verdict, thumb } = await c.req.json<{ verdict?: TradeoffVerdict | null; thumb?: boolean }>();
  try {
    weighTradeoff(c.var.db, c.req.param("id"), Number(c.req.param("index")), verdict ?? null, thumb === true);
  } catch (error) {
    return c.json({ error: (error as Error).message }, 400);
  }
  return c.json({ ok: true });
});

api.post("/drafts/:id/calls", async (c) => {
  const body = await c.req.json<{ ref?: string; about?: string; claim?: string; verdict?: "yes" | "no" | null; why?: string }>();
  try {
    callOnContext(c.var.db, c.req.param("id"), { ref: String(body.ref ?? ""), about: String(body.about ?? ""), claim: String(body.claim ?? ""), verdict: body.verdict ?? null, why: body.why });
  } catch (error) {
    return c.json({ error: (error as Error).message }, 400);
  }
  return c.json({ ok: true });
});

api.post("/rounds/:id/understood/:index", async (c) => {
  const { correction } = await c.req.json<{ correction?: string }>();
  try {
    correctReading(c.var.db, c.req.param("id"), Number(c.req.param("index")), String(correction ?? ""));
  } catch (error) {
    return c.json({ error: (error as Error).message }, 400);
  }
  return c.json({ ok: true });
});

// Direction: renewing what's about to expire

api.post("/direction/:source/:id/renew", (c) => {
  const source = c.req.param("source");
  if (source !== "reaction" && source !== "question") return c.json({ error: "Not something that can be renewed." }, 400);
  if (!renewDirection(c.var.db, source, c.req.param("id"))) return c.json({ error: "That's gone." }, 404);
  return c.json({ ok: true });
});

// Rules suggested from repeated direction
api.post("/rule-suggestions/:id/accept", (c) => {
  if (!acceptRuleSuggestion(c.var.db, c.req.param("id"))) return c.json({ error: "That suggestion is gone." }, 404);
  return c.json({ ok: true });
});
api.post("/rule-suggestions/:id/dismiss", (c) => {
  if (!dismissRuleSuggestion(c.var.db, c.req.param("id"))) return c.json({ error: "That suggestion is gone." }, 404);
  return c.json({ ok: true });
});
/** Looks for repeated direction now, rather than waiting for the next round to finish. */
api.post("/screens/:id/rule-suggestions", async (c) => {
  const thread = c.req.query("thread") ?? null;
  try {
    return c.json({ added: await suggestRules(c.var.pid, c.req.param("id"), thread) });
  } catch (error) {
    return c.json({ error: (error as Error).message }, 400);
  }
});

api.delete("/direction/:source/:id", (c) => {
  const source = c.req.param("source");
  if (source !== "reaction" && source !== "question") return c.json({ error: "Not something that can be removed." }, 400);
  if (!removeDirection(c.var.db, source, c.req.param("id"))) return c.json({ error: "That's gone." }, 404);
  return c.json({ ok: true });
});

// Questions after a pick

api.post("/questions/:id/answer", async (c) => {
  const { answer } = await c.req.json<{ answer?: string }>();
  try {
    answerQuestion(c.var.db, c.req.param("id"), String(answer ?? ""));
  } catch (error) {
    return c.json({ error: (error as Error).message }, 400);
  }
  return c.json({ ok: true });
});

api.post("/questions/:id/skip", (c) => {
  skipQuestion(c.var.db, c.req.param("id"));
  return c.json({ ok: true });
});

/** Asks again about the round's pick: after a failure, or for fresh questions. */
api.post("/rounds/:id/questions", (c) => {
  const roundId = c.req.param("id");
  if (!c.var.db.prepare(`SELECT 1 FROM rounds WHERE id=?`).get(roundId)) return c.json({ error: "Round not found." }, 404);
  void askAfterPick(c.var.pid, roundId);
  return c.json({ ok: true });
});

api.post("/drafts/:id/comments", async (c) => {
  const { text } = await c.req.json<{ text: string }>();
  if (!text?.trim()) return c.json({ error: "Write a comment first." }, 400);
  const id = insertReaction(c.var.db, c.req.param("id"), "comment", text);
  return c.json({ ok: true, id });
});

/**
 * Reads a reaction as calls on its design's context (what it likes, what it doesn't), recorded beside
 * the reaction with an undo. The client asks for this after posting a reaction, so posting never waits.
 */
api.post("/reactions/:id/read", async (c) => {
  try {
    return c.json({ made: await readReaction(c.var.pid, c.req.param("id")) });
  } catch (error) {
    return c.json({ error: (error as Error).message }, 400);
  }
});

/** Rejected drafts become negative context. A rejection always says why. */
api.post("/drafts/:id/reject", async (c) => {
  const { text } = await c.req.json<{ text: string }>();
  if (!text?.trim()) return c.json({ error: "Say in a line why it's wrong." }, 400);
  const db = c.var.db;
  const draftId = c.req.param("id");
  const id = db.transaction(() => {
    db.prepare(`DELETE FROM reactions WHERE draft_id=? AND kind IN ('pick', 'reject')`).run(draftId);
    return insertReaction(db, draftId, "reject", text.trim());
  })();
  return c.json({ ok: true, id });
});

/** Says what a click or drag lands on, before the designer writes about it. */
api.post("/drafts/:id/locate", async (c) => {
  const { region } = await c.req.json<{ region: Region }>();
  if (!isRegion(region)) return c.json({ error: "Point at the draft first." }, 400);
  return c.json(await locateIn(c.var.pid, c.req.param("id"), region));
});

api.post("/drafts/:id/points", async (c) => {
  const { region, text } = await c.req.json<{ region: Region; text: string }>();
  if (!isRegion(region)) return c.json({ error: "Point at the draft first." }, 400);
  if (!text?.trim()) return c.json({ error: "Say what you see there." }, 400);
  const id = newId();
  const { located, area, crop } = await capturePoint(c.var.pid, c.req.param("id"), region, id);
  insertReaction(c.var.db, c.req.param("id"), "point", text.trim(), {
    id, region: area, elementPath: located.elementPath, elementHtml: located.elementHtml, crop,
  });
  return c.json({ ok: true, id });
});

/** Re-measures a draft drawn before pointing existed, or whose screenshot failed. */
/** Sketches the parti of a draft drawn before partis existed. */
api.post("/drafts/:id/parti", async (c) => {
  return c.json(await sketchParti(c.var.pid, c.req.param("id")));
});

api.post("/drafts/:id/measure", async (c) => {
  await measureDraft(c.var.pid, c.req.param("id"));
  return c.json({ ok: true });
});

const busy = (c: { var: { db: ReturnType<typeof projectDb> } }, screenId: string, threadId: string) =>
  screenIsBusy(c.var.db, screenId, threadId) ? "Finish the round in progress first." : null;

api.post("/drafts/:id/nudge", async (c) => {
  // One nudge or several drawn together. Several are stored as one reaction, a line each.
  // A nudge can be about one part of the design (a region selected on it), like a point.
  const body = await c.req.json<{ text?: string; texts?: string[]; region?: Region }>();
  const texts = (body.texts ?? [body.text ?? ""]).filter((t) => typeof t === "string").map((t) => t.replace(/\s+/g, " ").trim()).filter(Boolean);
  if (texts.length === 0) return c.json({ error: "Say how to nudge it." }, 400);
  const text = texts.join("\n");
  const draft = draftRow(c.var.db, c.req.param("id"));
  if (!draft) return c.json({ error: "Draft not found." }, 404);
  const blocked = busy(c, draft.screen_id, draft.thread_id);
  if (blocked) return c.json({ error: blocked }, 409);
  let at: Parameters<typeof insertReaction>[4] | undefined;
  if (body.region && isRegion(body.region)) {
    const id = newId();
    const { located, area, crop } = await capturePoint(c.var.pid, draft.id, body.region, id);
    at = { id, region: area, elementPath: located.elementPath, elementHtml: located.elementHtml, crop };
  }
  const reactionId = insertReaction(c.var.db, draft.id, "nudge", text, at);
  startRound(c.var.pid, draft.screen_id, { trigger: "nudge", parentDraftId: draft.id, triggerReactionId: reactionId, threadId: draft.thread_id });
  return c.json({ ok: true, id: reactionId });
});

// Saved parts

api.get("/parts", (c) => c.json(listParts(c.var.db, c.var.pid)));

/** Saves a selected area of a draft. A click saves the whole element under it. Nothing is asked. */
api.post("/drafts/:id/parts", async (c) => {
  const { region, note = "" } = await c.req.json<{ region: Region; note?: string }>();
  if (!isRegion(region)) return c.json({ error: "Select part of the draft first." }, 400);
  const draft = draftRow(c.var.db, c.req.param("id"));
  if (!draft?.html) return c.json({ error: "That draft has no HTML to save from." }, 400);
  const id = newId();
  const { located, area, crop } = await capturePoint(c.var.pid, draft.id, region, id);
  c.var.db
    .prepare(
      `INSERT INTO parts (id, draft_id, region, element_path, element_html, crop, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(id, draft.id, JSON.stringify(area), located.elementPath, located.elementHtml, crop, note.trim(), now());
  return c.json(listParts(c.var.db, c.var.pid).find((p) => p.id === id));
});

api.patch("/parts/:id", async (c) => {
  const { note } = await c.req.json<{ note: string }>();
  c.var.db.prepare(`UPDATE parts SET note=? WHERE id=?`).run((note ?? "").trim(), c.req.param("id"));
  return c.json({ ok: true });
});

/** Mixes already drawn keep their own copy of the part, so removing it here changes nothing there. */
api.delete("/parts/:id", (c) => {
  const db = c.var.db;
  const id = c.req.param("id");
  db.transaction(() => {
    db.prepare(`DELETE FROM parts WHERE id=?`).run(id);
    for (const s of db.prepare(`SELECT id, reference_part_ids FROM screens`).all() as Row[]) {
      const ids = (JSON.parse(s.reference_part_ids) as string[]).filter((x) => x !== id);
      db.prepare(`UPDATE screens SET reference_part_ids=? WHERE id=?`).run(JSON.stringify(ids), s.id);
    }
  })();
  return c.json({ ok: true });
});

interface MixRequest {
  partIds?: string[];
  /** Bookmarked or other drawn drafts, used whole. */
  draftIds?: string[];
  text?: string;
  /** The thread to draw the mix in. The first thread if not named. */
  threadId?: string;
}

/** Draws a round on this screen that combines saved parts and whole drafts, from any screen. */
api.post("/screens/:id/mix", async (c) => {
  const { partIds = [], draftIds = [], text = "", threadId: requested } = await c.req.json<MixRequest>();
  const screenId = c.req.param("id");
  const db = c.var.db;
  if (!db.prepare(`SELECT 1 FROM screens WHERE id=?`).get(screenId)) return c.json({ error: "Screen not found." }, 404);

  const sources: Row[] = [];
  for (const id of partIds) {
    const part = db.prepare(`SELECT * FROM parts WHERE id=?`).get(id) as Row | undefined;
    if (!part) return c.json({ error: "A saved part is missing." }, 400);
    sources.push({
      draftId: part.draft_id, region: JSON.parse(part.region), elementPath: part.element_path,
      elementHtml: part.element_html, crop: part.crop, text: part.note,
    });
  }
  for (const id of draftIds) {
    const draft = draftRow(db, id);
    if (!draft?.html) return c.json({ error: "A draft in the mix is missing." }, 400);
    sources.push({ draftId: id, region: null, elementPath: null, elementHtml: null, crop: null, text: "" });
  }
  if (new Set(sources.map((s) => s.draftId)).size < 2) return c.json({ error: "Choose things from at least two drafts." }, 400);
  const threadId = resolveThread(db, requested, screenId);
  const blocked = busy(c, screenId, threadId);
  if (blocked) return c.json({ error: blocked }, 409);

  const reactionId = insertReaction(db, sources[0]!.draftId as string, "mix", text.trim(), { mixSources: sources });
  startRound(c.var.pid, screenId, { trigger: "mix", parentDraftId: null, triggerReactionId: reactionId, threadId });
  return c.json({ ok: true });
});

api.delete("/reactions/:id", (c) => {
  c.var.db.prepare(`DELETE FROM reactions WHERE id=? AND kind IN ('comment', 'point', 'reject')`).run(c.req.param("id"));
  return c.json({ ok: true });
});

// Autopilot: a queue of round goals the agent works through, picking between rounds and saying why.

api.post("/screens/:id/autopilot", async (c) => {
  const { threadId, goals } = await c.req.json<{ threadId?: string; goals?: string[] }>();
  try {
    return c.json(startAutopilot(c.var.pid, c.req.param("id"), resolveThread(c.var.db, threadId, c.req.param("id")), Array.isArray(goals) ? goals : []));
  } catch (error) {
    return c.json({ error: (error as Error).message }, 409);
  }
});

api.post("/autopilot/:id/stop", (c) => {
  stopAutopilot(c.var.db, c.req.param("id"));
  return c.json({ ok: true });
});

api.post("/rounds/:id/next", async (c) => {
  const { roundGoal } = await c.req.json<{ roundGoal?: string }>().catch(() => ({}) as { roundGoal?: string });
  const db = c.var.db;
  const round = db.prepare(`SELECT screen_id, thread_id FROM rounds WHERE id=?`).get(c.req.param("id")) as Row | undefined;
  if (!round) return c.json({ error: "Round not found." }, 404);
  const pick = db
    .prepare(
      `SELECT reactions.draft_id id FROM reactions JOIN drafts ON drafts.id = reactions.draft_id
       WHERE drafts.round_id=? AND reactions.kind='pick'`,
    )
    .get(c.req.param("id")) as Row | undefined;
  if (!pick) return c.json({ error: "Pick the closest draft first." }, 400);
  const blocked = busy(c, round.screen_id, round.thread_id);
  if (blocked) return c.json({ error: blocked }, 409);
  startRound(c.var.pid, round.screen_id, { trigger: "pick", parentDraftId: pick.id, triggerReactionId: null, threadId: round.thread_id, roundGoal });
  return c.json({ ok: true });
});

/**
 * None close: none of a round's designs is close to what the designer wants. Draws a fresh round from
 * the notes that steers away from them: the same question again (sameQuestion), or a new one in the
 * designer's words (roundGoal), with what they said was missing.
 */
api.post("/rounds/:id/again", async (c) => {
  const body = await c.req.json<{ missing?: string; roundGoal?: string; sameQuestion?: boolean }>().catch(() => ({}) as { missing?: string; roundGoal?: string; sameQuestion?: boolean });
  const db = c.var.db;
  const round = db.prepare(`SELECT id, screen_id, thread_id, axis, goal_source FROM rounds WHERE id=?`).get(c.req.param("id")) as Row | undefined;
  if (!round) return c.json({ error: "Round not found." }, 404);
  const blocked = busy(c, round.screen_id, round.thread_id);
  if (blocked) return c.json({ error: blocked }, 409);
  const own = body.roundGoal?.trim();
  const keep = !own && body.sameQuestion !== false && round.axis;
  startRound(c.var.pid, round.screen_id, {
    trigger: "first", parentDraftId: null, triggerReactionId: null, threadId: round.thread_id,
    roundGoal: own || (keep ? round.axis : null), goalSource: own ? "designer" : round.goal_source === "designer" ? "designer" : "model",
    retryOf: round.id, missing: body.missing ?? null,
  });
  return c.json({ ok: true });
});

// Canvas: concepts, relationships, manifestations and the tool's suggestions

api.get("/canvas", (c) => c.json(getCanvas(c.var.db, c.var.pid)));

/** Saves positions after a drag, a tidy or an arrangement. Position never reaches the model. */
api.patch("/canvas/positions", async (c) => {
  const body = await c.req.json<{
    notes?: { id: string; x: number; y: number }[];
    concepts?: { id: string; x: number; y: number; width: number; height: number; noteIds?: string[] }[];
  }>();
  const db = c.var.db;
  db.transaction(() => {
    for (const n of body.notes ?? []) {
      if (finite(n.x) && finite(n.y)) db.prepare(`UPDATE notes SET x=?, y=? WHERE id=?`).run(n.x, n.y, n.id);
    }
    for (const f of body.concepts ?? []) {
      if ([f.x, f.y, f.width, f.height].every(finite)) {
        db.prepare(`UPDATE concepts SET x=?, y=?, width=?, height=? WHERE id=?`).run(f.x, f.y, f.width, f.height, f.id);
      }
      if (Array.isArray(f.noteIds)) db.prepare(`UPDATE concepts SET note_ids=? WHERE id=?`).run(JSON.stringify(f.noteIds), f.id);
    }
  })();
  return c.json({ ok: true });
});

api.post("/concepts", async (c) => {
  const body = await c.req.json<{ name: string; summary?: string; noteIds: string[]; x: number; y: number; width: number; height: number }>();
  if (![body.x, body.y, body.width, body.height].every(finite)) return c.json({ error: "A frame needs a position and size." }, 400);
  const id = newId();
  c.var.db
    .prepare(
      `INSERT INTO concepts (id, name, summary, note_ids, x, y, width, height, source, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'designer', 'confirmed', ?)`,
    )
    .run(id, body.name?.trim() ?? "", body.summary ?? "", JSON.stringify(body.noteIds ?? []), body.x, body.y, body.width, body.height, now());
  return c.json({ id });
});

/**
 * Edits a concept. Renaming a tool's concept makes it the designer's. Confirming a suggestion
 * comes with the frame's position, because the frame is only drawn once it's accepted.
 */
api.patch("/concepts/:id", async (c) => {
  const body = await c.req.json<{ name?: string; summary?: string; noteIds?: string[]; status?: Status; x?: number; y?: number; width?: number; height?: number }>();
  const db = c.var.db;
  const id = c.req.param("id");
  if (!db.prepare(`SELECT 1 FROM concepts WHERE id=?`).get(id)) return c.json({ error: "That concept no longer exists." }, 404);
  if (typeof body.name === "string") db.prepare(`UPDATE concepts SET name=?, source='designer' WHERE id=?`).run(body.name.trim(), id);
  if (typeof body.summary === "string") db.prepare(`UPDATE concepts SET summary=? WHERE id=?`).run(body.summary, id);
  if (Array.isArray(body.noteIds)) db.prepare(`UPDATE concepts SET note_ids=? WHERE id=?`).run(JSON.stringify(body.noteIds), id);
  if ([body.x, body.y, body.width, body.height].every(finite)) {
    db.prepare(`UPDATE concepts SET x=?, y=?, width=?, height=? WHERE id=?`).run(body.x, body.y, body.width, body.height, id);
  }
  if (body.status) {
    if (!["confirmed", "dismissed"].includes(body.status)) return c.json({ error: "Unknown status." }, 400);
    db.prepare(`UPDATE concepts SET status=? WHERE id=?`).run(body.status, id);
  }
  return c.json({ ok: true });
});

/** Removing a frame keeps its notes. Kept as dismissed so the tool never suggests it again. */
api.delete("/concepts/:id", (c) => {
  c.var.db.prepare(`UPDATE concepts SET status='dismissed' WHERE id=?`).run(c.req.param("id"));
  return c.json({ ok: true });
});

const RELATION_KINDS: RelationKind[] = ["supports", "tension", "example", "refines", "opposite", "custom"];
const isEndpoint = (e: unknown): e is Endpoint =>
  !!e && typeof e === "object" && ["note", "concept"].includes((e as Endpoint).kind) && typeof (e as Endpoint).id === "string";

/** One link per pair. Drawing a new one between the same two replaces the designer's old one. */
api.post("/relationships", async (c) => {
  const body = await c.req.json<{ from: Endpoint; to: Endpoint; kind: RelationKind; label?: string }>();
  if (!isEndpoint(body.from) || !isEndpoint(body.to) || !RELATION_KINDS.includes(body.kind)) {
    return c.json({ error: "A connection needs two ends and a kind." }, 400);
  }
  if (body.from.kind === body.to.kind && body.from.id === body.to.id) return c.json({ error: "Connect two different things." }, 400);
  const db = c.var.db;
  const id = newId();
  db.transaction(() => {
    discardToolLinksBetween(db, body.from, body.to);
    const key = pairKey(body.from, body.to);
    const own = (db.prepare(`SELECT * FROM relationships WHERE source='designer' AND status='confirmed'`).all() as Row[]).filter(
      (r) => pairKey({ kind: r.from_kind, id: r.from_id }, { kind: r.to_kind, id: r.to_id }) === key,
    );
    for (const r of own) db.prepare(`DELETE FROM relationships WHERE id=?`).run(r.id);
    db.prepare(
      `INSERT INTO relationships (id, from_kind, from_id, to_kind, to_id, kind, label, source, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'designer', 'confirmed', ?)`,
    ).run(id, body.from.kind, body.from.id, body.to.kind, body.to.id, body.kind, body.kind === "custom" ? (body.label ?? "").trim() : "", now());
  })();
  return c.json({ id });
});

/** Confirming, dismissing or relabelling. A relabelled link is the designer's. */
api.patch("/relationships/:id", async (c) => {
  const body = await c.req.json<{ kind?: RelationKind; label?: string; status?: Status }>();
  const db = c.var.db;
  const id = c.req.param("id");
  if (body.kind) {
    if (!RELATION_KINDS.includes(body.kind)) return c.json({ error: "Unknown kind." }, 400);
    db.prepare(`UPDATE relationships SET kind=?, label=?, source='designer' WHERE id=?`)
      .run(body.kind, body.kind === "custom" ? (body.label ?? "").trim() : "", id);
  }
  if (body.status) {
    if (!["confirmed", "dismissed"].includes(body.status)) return c.json({ error: "Unknown status." }, 400);
    db.prepare(`UPDATE relationships SET status=? WHERE id=?`).run(body.status, id);
  }
  return c.json({ ok: true });
});

api.delete("/relationships/:id", (c) => {
  c.var.db.prepare(`UPDATE relationships SET status='dismissed' WHERE id=?`).run(c.req.param("id"));
  return c.json({ ok: true });
});

api.post("/suggestions/refresh", async (c) => {
  await refreshSuggestions(c.var.pid);
  return c.json(getCanvas(c.var.db, c.var.pid));
});

api.post("/concepts/:id/manifestations", async (c) => {
  await proposeManifestations(c.var.pid, c.req.param("id"));
  return c.json(getCanvas(c.var.db, c.var.pid));
});

/** A manifestation the designer writes is theirs, so it starts confirmed. */
api.post("/concepts/:id/manifestations/own", async (c) => {
  const { description } = await c.req.json<{ description: string }>();
  if (!description?.trim()) return c.json({ error: "Describe how it shows up." }, 400);
  c.var.db
    .prepare(`INSERT INTO manifestations (id, concept_id, description, source, status, created_at) VALUES (?, ?, ?, 'designer', 'confirmed', ?)`)
    .run(newId(), c.req.param("id"), description.trim(), now());
  return c.json({ ok: true });
});

api.patch("/manifestations/:id", async (c) => {
  const body = await c.req.json<{ description?: string; status?: Status }>();
  const db = c.var.db;
  const id = c.req.param("id");
  if (typeof body.description === "string" && body.description.trim()) {
    db.prepare(`UPDATE manifestations SET description=?, source='designer' WHERE id=?`).run(body.description.trim(), id);
  }
  if (body.status) {
    if (!["confirmed", "dismissed"].includes(body.status)) return c.json({ error: "Unknown status." }, 400);
    db.prepare(`UPDATE manifestations SET status=? WHERE id=?`).run(body.status, id);
  }
  return c.json({ ok: true });
});

// Tangents

const TARGET_KINDS: TargetKind[] = ["note", "concept", "relationship", "draft"];

api.post("/tangents", async (c) => {
  const body = await c.req.json<{ target: { kind: TargetKind; id: string }; moves?: TangentMove[] }>();
  if (!body.target || !TARGET_KINDS.includes(body.target.kind) || typeof body.target.id !== "string") {
    return c.json({ error: "Choose a note, concept or connection first." }, 400);
  }
  await askForTangents(c.var.pid, body.target.kind, body.target.id, Array.isArray(body.moves) ? body.moves : []);
  // Tangents on a design show with it in its round; the screen reloads to see them.
  if (body.target.kind === "draft") return c.json({ ok: true });
  return c.json(getCanvas(c.var.db, c.var.pid));
});

/**
 * Keeping a tangent gives the designer an empty note to write it in their own words.
 * The tool fills in nothing beyond the link back to the tangent.
 */
api.post("/tangents/:id/keep", async (c) => {
  const { x, y } = await c.req.json<{ x?: number; y?: number }>().catch(() => ({}) as { x?: number; y?: number });
  const db = c.var.db;
  const tangent = db.prepare(`SELECT * FROM tangents WHERE id=?`).get(c.req.param("id")) as Row | undefined;
  if (!tangent) return c.json({ error: "Tangent not found." }, 404);
  if (tangent.note_id) return c.json(noteById(c, tangent.note_id) ?? null);
  const noteId = newId();
  const t = now();
  db.transaction(() => {
    db.prepare(`INSERT INTO notes (id, text, kind, x, y, from_tangent_id, created_at, updated_at) VALUES (?, '', 'note', ?, ?, ?, ?, ?)`)
      .run(noteId, finite(x) ? x : null, finite(y) ? y : null, tangent.id, t, t);
    db.prepare(`UPDATE tangents SET status='kept', note_id=? WHERE id=?`).run(noteId, tangent.id);
  })();
  return c.json(noteById(c, noteId));
});

/** Discarded tangents stay on record so they are never offered again. */
api.post("/tangents/:id/discard", (c) => {
  c.var.db.prepare(`UPDATE tangents SET status='discarded' WHERE id=?`).run(c.req.param("id"));
  return c.json({ ok: true });
});

api.post("/tangents/:id/draw", async (c) => {
  const { screenId, threadId: requested } = await c.req.json<{ screenId: string; threadId?: string }>();
  const db = c.var.db;
  if (!db.prepare(`SELECT 1 FROM tangents WHERE id=?`).get(c.req.param("id"))) return c.json({ error: "Tangent not found." }, 404);
  if (!db.prepare(`SELECT 1 FROM screens WHERE id=?`).get(screenId)) return c.json({ error: "Choose a screen to draw it on." }, 400);
  const threadId = resolveThread(db, requested, screenId);
  const blocked = busy(c, screenId, threadId);
  if (blocked) return c.json({ error: blocked }, 409);
  startProvocation(c.var.pid, screenId, threadId, c.req.param("id"));
  return c.json({ ok: true });
});

// Handing off to a coding agent

api.get("/export/candidates", (c) => c.json(exportCandidates(c.var.db, c.var.pid)));

api.get("/exports/latest", (c) => c.json({ export: latestExport(c.var.db) }));

api.post("/exports", async (c) => {
  const { items } = await c.req.json<{ items?: unknown }>();
  try {
    return c.json(startExport(c.var.pid, items));
  } catch (error) {
    return c.json({ error: (error as Error).message }, 400);
  }
});

api.get("/exports/:id", (c) => {
  const ex = getExport(c.var.db, c.req.param("id"));
  return ex ? c.json(ex) : c.json({ error: "Export not found." }, 404);
});

/** The designer's edits to the brief. What they change becomes theirs. */
api.patch("/exports/:id", async (c) => {
  const { synthesis } = await c.req.json<{ synthesis: BriefSynthesis }>();
  try {
    return c.json(editExport(c.var.db, c.req.param("id"), synthesis));
  } catch (error) {
    return c.json({ error: (error as Error).message }, 400);
  }
});

api.get("/exports/:id/sources", (c) => c.json(exportSources(c.var.pid, c.req.param("id"))));

api.post("/exports/:id/redraft", (c) => {
  if (!getExport(c.var.db, c.req.param("id"))) return c.json({ error: "Export not found." }, 404);
  redraftExport(c.var.pid, c.req.param("id"));
  return c.json(getExport(c.var.db, c.req.param("id")));
});

api.get("/exports/:id/download", (c) => {
  try {
    const { name, data } = exportZip(c.var.pid, c.req.param("id"));
    return new Response(new Uint8Array(data), {
      headers: { "content-type": "application/zip", "content-disposition": `attachment; filename="${name}"` },
    });
  } catch (error) {
    return c.json({ error: (error as Error).message }, 400);
  }
});

// Bookmarks

api.get("/bookmarks", (c) => c.json(listBookmarks(c.var.db, c.var.pid)));

/** Bookmarking again removes it. Screens that took it as reference keep it until the designer removes it there. */
api.post("/drafts/:id/bookmark", (c) => {
  const db = c.var.db;
  const draft = draftRow(db, c.req.param("id"));
  if (!draft || draft.status !== "ready") return c.json({ error: "Only a drawn draft can be bookmarked." }, 400);
  const existing = db.prepare(`SELECT id FROM bookmarks WHERE draft_id=?`).get(draft.id) as Row | undefined;
  if (existing) db.prepare(`DELETE FROM bookmarks WHERE id=?`).run(existing.id);
  else db.prepare(`INSERT INTO bookmarks (id, draft_id, created_at) VALUES (?, ?, ?)`).run(newId(), draft.id, now());
  return c.json({ bookmarked: !existing });
});

/** Builds on any drawn draft, however old: 3 close variations of it, like a pick. */
api.post("/drafts/:id/variations", (c) => {
  const draft = draftRow(c.var.db, c.req.param("id"));
  if (!draft || draft.status !== "ready") return c.json({ error: "Only a drawn draft can be built on." }, 400);
  const blocked = busy(c, draft.screen_id, draft.thread_id);
  if (blocked) return c.json({ error: blocked }, 409);
  startRound(c.var.pid, draft.screen_id, { trigger: "pick", parentDraftId: draft.id, triggerReactionId: null, threadId: draft.thread_id });
  return c.json({ ok: true });
});

// Threads

/** Threads, every screen's or one screen's (`?screen=`). */
api.get("/threads", (c) => c.json(listThreads(c.var.db, c.req.query("all") === "1", c.req.query("screen") ?? null)));

/**
 * Starts a new direction. From a draft, it's a branch: it begins where that draft is, with
 * 3 variations of it drawn in the new thread, and keeps the old thread's direction and the
 * notes and frames tied to it, for the designer to change from there.
 */
api.post("/threads", async (c) => {
  const db = c.var.db;
  const { name, statement = "", fromDraftId, screenId: asked, fidelity } = await c.req.json<{ name?: string; statement?: string; fromDraftId?: string; screenId?: string; fidelity?: string }>();
  const draft = fromDraftId ? draftRow(db, fromDraftId) : undefined;
  if (fromDraftId && (!draft || draft.status !== "ready")) return c.json({ error: "Only a drawn draft can start a thread." }, 400);
  // A thread belongs to a screen: the one named, or the one the branched draft is on.
  const screenId = draft?.screen_id ?? asked;
  if (!screenId || !db.prepare(`SELECT 1 FROM screens WHERE id=?`).get(screenId)) return c.json({ error: "Say which screen the thread is for." }, 400);
  const count = (db.prepare(`SELECT COUNT(*) n FROM threads WHERE screen_id=?`).get(screenId) as Row).n as number;
  const id = newId();
  const from = draft ? (db.prepare(`SELECT * FROM threads WHERE id=?`).get(draft.thread_id) as Row | undefined) : undefined;
  const origin = draft && (db.prepare(
    `SELECT rounds.number, interpretations.position FROM drafts JOIN rounds ON rounds.id = drafts.round_id
     JOIN interpretations ON interpretations.id = drafts.interpretation_id WHERE drafts.id=?`,
  ).get(draft.id) as Row);
  const branchName = from && origin ? `${from.name}, from round ${origin.number}` : "";
  db.transaction(() => {
    // Its fidelity: the one chosen, else its parent's for a branch, else the project's default.
    db.prepare(`INSERT INTO threads (id, name, statement, position, screen_id, fidelity, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(id, name?.trim() || branchName || `Thread ${count + 1}`, statement.trim() || (from?.statement ?? ""), count, screenId,
        from ? threadFidelity(db, from.id) : threadFidelity(db, null), now());
    setThreadFidelity(db, id, fidelity);
    if (from) {
      db.prepare(`INSERT OR IGNORE INTO thread_items (thread_id, kind, item_id) SELECT ?, kind, item_id FROM thread_items WHERE thread_id=?`)
        .run(id, from.id);
      // A branch makes options the way its parent did, from there on its own.
      for (const item of listRecipe(db, from.id)) {
        db.prepare(
          `INSERT INTO recipe_items (id, thread_id, kind, text, polarity, screen_id, source, origin, ref, key, scope, position, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT COUNT(*) FROM recipe_items WHERE thread_id=?), ?)`,
        ).run(newId(), id, item.kind, item.text, item.polarity, item.screenId, item.source, item.origin, item.ref, item.key, item.scope, id, now());
      }
      db.prepare(`UPDATE threads SET recipe_seeded=1, defaults_set=(SELECT defaults_set FROM threads WHERE id=?) WHERE id=?`).run(from.id, id);
    }
  })();
  if (draft) startRound(c.var.pid, draft.screen_id, { trigger: "pick", parentDraftId: draft.id, triggerReactionId: null, threadId: id });
  return c.json(listThreads(db).find((t) => t.id === id));
});

api.patch("/threads/:id", async (c) => {
  const db = c.var.db;
  const id = c.req.param("id");
  const body = await c.req.json<{ name?: string; statement?: string; archived?: boolean; reason?: string; fidelity?: string }>();
  if (!db.prepare(`SELECT 1 FROM threads WHERE id=?`).get(id)) return c.json({ error: "Thread not found." }, 404);
  if (body.fidelity !== undefined && !setThreadFidelity(db, id, body.fidelity)) return c.json({ error: "Unknown fidelity." }, 400);
  if (typeof body.name === "string" && body.name.trim()) db.prepare(`UPDATE threads SET name=? WHERE id=?`).run(body.name.trim(), id);
  if (typeof body.statement === "string") db.prepare(`UPDATE threads SET statement=? WHERE id=?`).run(body.statement, id);
  if (body.archived === true) {
    const live = (db.prepare(`SELECT COUNT(*) n FROM threads WHERE archived_at IS NULL AND id != ? AND screen_id = (SELECT screen_id FROM threads WHERE id=?)`).get(id, id) as Row).n;
    if (live === 0) return c.json({ error: "Keep at least one thread on this screen." }, 400);
    db.prepare(`UPDATE threads SET archived_at=?, set_aside_reason=? WHERE id=?`).run(now(), String(body.reason ?? "").trim().slice(0, 2000), id);
  }
  // Picked back up, other threads stop being told it. The designer's words are kept.
  if (body.archived === false) db.prepare(`UPDATE threads SET archived_at=NULL WHERE id=?`).run(id);
  return c.json(listThreads(db, true).find((t) => t.id === id));
});

// A thread's goals and tasks.

const planRoute = (fn: () => void) => {
  try {
    fn();
    return null;
  } catch (error) {
    return (error as Error).message;
  }
};

api.get("/threads/:id/plan", (c) => c.json({ goals: listGoals(c.var.db, c.req.param("id")), tasks: listTasks(c.var.db, c.req.param("id")) }));

/** Offers goals from the notes, for the designer to keep or dismiss. */
api.post("/threads/:id/goals/suggest", async (c) => {
  await suggestGoals(c.var.pid, c.req.param("id"));
  return c.json({ ok: true });
});

/** Offers a breakdown of a screen's design into tasks, in a thread. */
api.post("/screens/:id/tasks/suggest", async (c) => {
  const { threadId } = await c.req.json<{ threadId?: string }>().catch(() => ({}) as { threadId?: string });
  await suggestTasks(c.var.pid, resolveThread(c.var.db, threadId, c.req.param("id")), c.req.param("id"));
  return c.json({ ok: true });
});

api.post("/threads/:id/goals", async (c) => {
  const body = await c.req.json();
  const problem = planRoute(() => addGoal(c.var.db, c.req.param("id"), body));
  return problem ? c.json({ error: problem }, 400) : c.json({ ok: true });
});
api.patch("/goals/:id", async (c) => {
  const body = await c.req.json();
  const problem = planRoute(() => patchGoal(c.var.db, c.req.param("id"), body));
  return problem ? c.json({ error: problem }, 400) : c.json({ ok: true });
});
api.delete("/goals/:id", (c) => {
  removeGoal(c.var.db, c.req.param("id"));
  return c.json({ ok: true });
});

api.post("/threads/:id/tasks", async (c) => {
  const body = await c.req.json();
  const problem = planRoute(() => addTask(c.var.db, c.req.param("id"), body));
  return problem ? c.json({ error: problem }, 400) : c.json({ ok: true });
});
api.patch("/tasks/:id", async (c) => {
  const body = await c.req.json();
  const problem = planRoute(() => patchTask(c.var.db, c.req.param("id"), body));
  return problem ? c.json({ error: problem }, 400) : c.json({ ok: true });
});
api.delete("/tasks/:id", (c) => {
  const problem = planRoute(() => removeTask(c.var.db, c.req.param("id")));
  return problem ? c.json({ error: problem }, 400) : c.json({ ok: true });
});
/** Starts a task: a round on its screen, built on what the last task settled. */
api.post("/tasks/:id/start", (c) => {
  const problem = planRoute(() => startTask(c.var.pid, c.req.param("id")));
  return problem ? c.json({ error: problem }, 409) : c.json(listTasks(c.var.db, (c.var.db.prepare(`SELECT thread_id FROM thread_tasks WHERE id=?`).get(c.req.param("id")) as Row).thread_id));
});
/** Marks a task done on the design picked as Closest, writes what it settled, and starts the next. */
api.post("/tasks/:id/done", async (c) => {
  try {
    await finishTask(c.var.pid, c.req.param("id"));
  } catch (error) {
    return c.json({ error: (error as Error).message }, 409);
  }
  return c.json({ ok: true });
});
api.post("/tasks/:id/skip", (c) => {
  skipTask(c.var.db, c.req.param("id"));
  return c.json({ ok: true });
});

// Recipes: how a thread's rounds of options get made.

api.get("/threads/:id/recipe", (c) => c.json(listRecipe(c.var.db, c.req.param("id"))));

/** Adds to a thread's recipe: in the designer's words, or promoted from one of their rounds. */
api.post("/threads/:id/recipe", async (c) => {
  try {
    return c.json(addRecipeItem(c.var.db, c.req.param("id"), await c.req.json()));
  } catch (error) {
    return c.json({ error: (error as Error).message }, 400);
  }
});

api.post("/threads/:id/recipe/defaults", (c) => {
  restoreDefaults(c.var.db, c.req.param("id"), c.req.query("which") || undefined);
  return c.json(listRecipe(c.var.db, c.req.param("id")));
});

/**
 * The defaults library (for every project): its sets, and where a thread stands. Save a thread's
 * approach as a set (new, or over one of yours), use a set on a thread (with what it replaced, for
 * Undo), rename, delete, and choose the set new threads start with.
 */
const libraryErr = (c: any, e: unknown) => c.json({ error: (e as Error).message }, 400);
api.get("/defaults-library", (c) => c.json(defaultsLibrary(c.var.db, c.req.query("thread") ?? null)));
api.post("/threads/:id/defaults-sets", async (c) => {
  const body = await c.req.json<{ name?: string; replaceId?: string }>().catch(() => ({}));
  saveDefaultsSet(c.var.db, c.req.param("id"), body);
  return c.json(defaultsLibrary(c.var.db, c.req.param("id")));
});
api.post("/threads/:id/defaults-sets/:set/use", (c) => {
  try {
    const before = useDefaultsSet(c.var.db, c.req.param("id"), c.req.param("set")) as unknown as { priorSet: string | null };
    return c.json({ before: [...(before as unknown as unknown[])], priorSet: before.priorSet });
  } catch (e) { return libraryErr(c, e); }
});
api.post("/threads/:id/defaults-sets/undo", async (c) => {
  const body = await c.req.json<{ items: unknown[]; priorSet: string | null }>();
  restoreCovered(c.var.db, c.req.param("id"), body.items as never, body.priorSet ?? null);
  return c.json({ ok: true });
});
api.patch("/defaults-sets/:set", async (c) => {
  const { name } = await c.req.json<{ name?: string }>();
  try { renameDefaultsSet(c.req.param("set"), String(name ?? "")); } catch (e) { return libraryErr(c, e); }
  return c.json(defaultsLibrary(c.var.db, c.req.query("thread") ?? null));
});
api.delete("/defaults-sets/:set", (c) => {
  deleteDefaultsSet(c.req.param("set"));
  return c.json(defaultsLibrary(c.var.db, c.req.query("thread") ?? null));
});
api.post("/defaults-sets/:set/start-with", (c) => {
  try { startWithDefaultsSet(c.req.param("set")); } catch (e) { return libraryErr(c, e); }
  return c.json(defaultsLibrary(c.var.db, c.req.query("thread") ?? null));
});

api.patch("/recipe/:id", async (c) => {
  try {
    patchRecipeItem(c.var.db, c.req.param("id"), await c.req.json());
  } catch (error) {
    return c.json({ error: (error as Error).message }, 404);
  }
  return c.json({ ok: true });
});

api.delete("/recipe/:id", (c) => {
  removeRecipeItem(c.var.db, c.req.param("id"));
  return c.json({ ok: true });
});

/** Deletes a thread and what was drawn in it. Its notes stay on the canvas. */
api.delete("/threads/:id", (c) => {
  const db = c.var.db;
  if (!db.prepare(`SELECT 1 FROM threads WHERE id=?`).get(c.req.param("id"))) return c.json({ error: "Thread not found." }, 404);
  if (db.prepare(`SELECT 1 FROM rounds WHERE thread_id=? AND status IN ('interpreting', 'drawing')`).get(c.req.param("id"))) {
    return c.json({ error: "Wait for the round being drawn in this thread to finish." }, 409);
  }
  const screenId = threadScreen(db, c.req.param("id"));
  try {
    deleteThread(db, c.req.param("id"));
  } catch (error) {
    return c.json({ error: (error as Error).message }, 400);
  }
  return c.json(listThreads(db, false, screenId));
});

/** Ties a note or concept to a thread, or unties it. Untied from every thread, it's shared again. */
api.put("/threads/:id/items", async (c) => {
  const db = c.var.db;
  const { kind, id, member } = await c.req.json<{ kind: "note" | "concept"; id: string; member: boolean }>();
  if (kind !== "note" && kind !== "concept") return c.json({ error: "Only notes and frames belong to threads." }, 400);
  if (!db.prepare(`SELECT 1 FROM threads WHERE id=?`).get(c.req.param("id"))) return c.json({ error: "Thread not found." }, 404);
  if (member) db.prepare(`INSERT OR IGNORE INTO thread_items (thread_id, kind, item_id) VALUES (?, ?, ?)`).run(c.req.param("id"), kind, id);
  else db.prepare(`DELETE FROM thread_items WHERE thread_id=? AND kind=? AND item_id=?`).run(c.req.param("id"), kind, id);
  return c.json(listThreads(db));
});

app.route("/api/projects/:pid", api);
