import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { Bookmark, ContextBundle, Note, Project, SavedPart, ScreenDetail } from "../shared/types.js";
import { startFakeAnthropic, type FakeControls } from "./fake-anthropic.js";

let fake: FakeControls;
let call: <T = any>(url: string, method?: string, body?: unknown) => Promise<T>;
let fetchRaw: (url: string, init?: RequestInit) => Response | Promise<Response>;
let cleanup: () => Promise<void>;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fragment-p2-"));

before(async () => {
  fake = await startFakeAnthropic();
  process.env.ANTHROPIC_BASE_URL = fake.url;
  process.env.ANTHROPIC_API_KEY = "test-key";
  process.env.FRAGMENT_DATA_DIR = tmp;
  const { app } = await import("../server/app.js");
  const { closeBrowser } = await import("../server/screenshot.js");
  const { closeAll } = await import("../server/db.js");
  fetchRaw = (url, init) => app.request(url, init);
  call = async (url, method = "GET", body) => {
    const response = await app.request(url, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(`${response.status}: ${(data as any).error}`);
    return data as any;
  };
  cleanup = async () => {
    await closeBrowser();
    closeAll();
    await fake.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  };
});

after(() => cleanup());

async function until(base: string, screenId: string, predicate: (d: ScreenDetail) => boolean): Promise<ScreenDetail> {
  for (let i = 0; i < 400; i++) {
    const detail = await call<ScreenDetail>(`${base}/screens/${screenId}`);
    if (predicate(detail)) return detail;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("Timed out");
}

const latestDone = (n: number) => (d: ScreenDetail) => d.rounds[0]?.number === n && d.rounds[0].status === "done";

async function screenWithRound(name = "Home") {
  const p = await call<Project>("/api/projects", "POST", { name: "P2", device: "mobile" });
  const base = `/api/projects/${p.id}`;
  await call(base, "PATCH", { flow: "immediate" });
  const note = await call<Note>(`${base}/notes`, "POST", { text: "weekly, not daily" });
  const { screen } = await call<ScreenDetail>(`${base}/screens`, "POST", {
    name, purpose: "p", includedNoteIds: [note.id], excludedNoteIds: [],
  });
  const detail = await until(base, screen.id, latestDone(1));
  return { base, screenId: screen.id, round: detail.rounds[0]!, noteId: note.id };
}

test("drafts become ready already measured, so they can be pointed at", async () => {
  const { round } = await screenWithRound();
  for (const d of round.drafts) {
    assert.equal(d.status, "ready");
    assert.ok(d.screenshotUrl, "screenshot taken before ready");
    assert.ok(d.docHeight && d.docHeight >= 844, "document height recorded");
  }
  const tall = round.drafts.find((d) => d.docHeight! > 2000);
  assert.ok(tall, "a long draft reports its full height");
});

test("point: a click resolves to its element, is cropped, and reaches the next round's context", async () => {
  const { base, screenId, round } = await screenWithRound();
  const draft = round.drafts[1]!;
  const located = await call(`${base}/drafts/${draft.id}/locate`, "POST", { region: { x: 60, y: 90, width: 0, height: 0 } });
  assert.match(located.elementPath, /h1$/);
  assert.ok(located.box.width > 100);

  await call(`${base}/drafts/${draft.id}/points`, "POST", {
    region: { x: 60, y: 90, width: 0, height: 0 }, text: "this brings the anxiety back",
  });
  await call(`${base}/drafts/${draft.id}/points`, "POST", {
    region: { x: 40, y: 420, width: 250, height: 60 }, text: "the week shape is right",
  });
  const after = (await call<ScreenDetail>(`${base}/screens/${screenId}`)).rounds[0]!;
  const points = after.reactions.filter((r) => r.kind === "point");
  assert.equal(points.length, 2);
  assert.match(points[0]!.elementPath!, /h1$/);
  assert.deepEqual(points[0]!.region, located.box, "a click becomes the element's box");
  assert.match(points[1]!.elementPath!, /section#week/, "a drag takes the smallest element containing it");
  const crop = await fetchRaw(points[0]!.cropUrl!);
  assert.equal(crop.headers.get("content-type"), "image/png");

  await call(`${base}/drafts/${draft.id}/pick`, "POST");
  await call(`${base}/rounds/${round.id}/next`, "POST");
  const next = (await until(base, screenId, latestDone(2))).rounds[0]!;
  const bundle = await call<ContextBundle>(`${base}/rounds/${next.id}/bundle`);
  const text = JSON.stringify(bundle);
  assert.ok(text.includes("this brings the anxiety back"));
  assert.match(text, /pointed at [^"]*h1/);
  assert.ok(bundle.blocks.some((b) => b.kind === "image" && b.file.endsWith(`${points[0]!.id}.png`)), "crop image is sent");
});

test("reject needs a reason, clears a pick, and becomes negative context", async () => {
  const { base, screenId, round } = await screenWithRound();
  const [a, b] = round.drafts;
  await assert.rejects(call(`${base}/drafts/${a!.id}/reject`, "POST", { text: "  " }), /why/);
  await call(`${base}/drafts/${a!.id}/pick`, "POST");
  await call(`${base}/drafts/${a!.id}/reject`, "POST", { text: "feels like a bank statement" });
  const r = (await call<ScreenDetail>(`${base}/screens/${screenId}`)).rounds[0]!;
  assert.ok(!r.reactions.some((x) => x.kind === "pick"), "rejecting removes the pick");
  await call(`${base}/drafts/${b!.id}/pick`, "POST");
  await call(`${base}/rounds/${round.id}/next`, "POST");
  const next = (await until(base, screenId, latestDone(2))).rounds[0]!;
  const text = JSON.stringify(await call(`${base}/rounds/${next.id}/bundle`));
  assert.ok(text.includes("[designer rejected this]"));
  assert.ok(text.includes("Rejected because: feels like a bank statement"));
});

test("nudge draws 3 variations of that draft with the nudge in context", async () => {
  const { base, screenId, round } = await screenWithRound();
  const draft = round.drafts[2]!;
  await call(`${base}/drafts/${draft.id}/nudge`, "POST", { text: "same, but airier" });
  const detail = await until(base, screenId, latestDone(2));
  const next = detail.rounds[0]!;
  assert.equal(next.trigger, "nudge");
  assert.equal(next.parentDraftId, draft.id);
  assert.equal(next.triggerReaction?.text, "same, but airier");
  assert.equal(next.drafts.length, 3);
  const text = JSON.stringify(await call(`${base}/rounds/${next.id}/bundle`));
  assert.ok(text.includes("<nudged_draft") && text.includes("<nudge>\\nsame, but airier"));
  const renderTask = JSON.stringify(fake.requests.at(-1));
  assert.ok(renderTask.includes("<nudged_draft>"), "the render prompt names the nudged draft");
});

test("several nudges are drawn together in one round, each listed in context", async () => {
  const { base, screenId, round } = await screenWithRound();
  const draft = round.drafts[1]!;
  await assert.rejects(call(`${base}/drafts/${draft.id}/nudge`, "POST", { texts: ["  ", ""] }), /400/);
  await call(`${base}/drafts/${draft.id}/nudge`, "POST", { texts: ["same, but airier", " move the  balance up "] });
  const next = (await until(base, screenId, latestDone(2))).rounds[0]!;
  assert.equal(next.triggerReaction?.text, "same, but airier\nmove the balance up");
  assert.equal(next.drafts.length, 3);
  const text = JSON.stringify(await call(`${base}/rounds/${next.id}/bundle`));
  assert.ok(text.includes("<nudge>\\n- same, but airier\\n- move the balance up\\n</nudge>"));

  // A later round sees each nudge on its own line in the history.
  await call(`${base}/drafts/${next.drafts[0]!.id}/pick`, "POST");
  await call(`${base}/rounds/${next.id}/next`, "POST");
  const later = (await until(base, screenId, latestDone(3))).rounds[0]!;
  const history = JSON.stringify(await call(`${base}/rounds/${later.id}/bundle`));
  assert.ok(history.includes("Designer nudged it: same, but airier") && history.includes("Designer nudged it: move the balance up"));
});

test("one round at a time: a nudge during an active round is refused", async () => {
  const { base, round } = await screenWithRound();
  fake.delayMs = 400;
  await call(`${base}/drafts/${round.drafts[0]!.id}/nudge`, "POST", { text: "quieter" });
  await assert.rejects(call(`${base}/drafts/${round.drafts[1]!.id}/nudge`, "POST", { text: "louder" }), /409/);
  fake.delayMs = 0;
});

test("saved parts: saved without being asked anything, listed, noted, and removable", async () => {
  const { base, round } = await screenWithRound();
  const a = round.drafts[0]!;
  const part = await call<SavedPart>(`${base}/drafts/${a.id}/parts`, "POST", { region: { x: 60, y: 90, width: 0, height: 0 } });
  assert.match(part.elementPath!, /h1$/, "a click saves the whole element");
  assert.ok(part.region.width > 100);
  assert.equal(part.note, "");
  assert.equal((await fetchRaw(part.cropUrl)).headers.get("content-type"), "image/png");

  await call(`${base}/parts/${part.id}`, "PATCH", { note: "  the forecast sentence  " });
  let shelf = await call<SavedPart[]>(`${base}/parts`);
  assert.equal(shelf.length, 1);
  assert.equal(shelf[0]!.note, "the forecast sentence");
  assert.equal(shelf[0]!.screenName, "Home");

  await call(`${base}/parts/${part.id}`, "DELETE");
  shelf = await call<SavedPart[]>(`${base}/parts`);
  assert.equal(shelf.length, 0);
});

test("mix from the shelf: parts and whole drafts, across screens, drawn on the chosen screen", async () => {
  const { base, screenId, round, noteId } = await screenWithRound();
  const [a, , c] = round.drafts;
  const part = await call<SavedPart>(`${base}/drafts/${a!.id}/parts`, "POST", {
    region: { x: 20, y: 60, width: 340, height: 90 }, note: "the forecast sentence",
  });
  await assert.rejects(call(`${base}/screens/${screenId}/mix`, "POST", { partIds: [part.id], draftIds: [a!.id] }), /two drafts/);

  const other = await call<ScreenDetail>(`${base}/screens`, "POST", { name: "Settings", purpose: "p", includedNoteIds: [noteId], excludedNoteIds: [] });
  const otherRound = (await until(base, other.screen.id, latestDone(1))).rounds[0]!;

  // Into the Settings screen: a part from Home and a whole draft from each screen.
  await call(`${base}/screens/${other.screen.id}/mix`, "POST", {
    partIds: [part.id], draftIds: [c!.id, otherRound.drafts[1]!.id], text: "Home's sentence on a quiet page",
  });
  const next = (await until(base, other.screen.id, latestDone(2))).rounds[0]!;
  assert.equal(next.trigger, "mix");
  const sources = next.triggerReaction!.mixSources!;
  assert.equal(sources.length, 3);
  assert.ok(sources[0]!.cropUrl && sources[0]!.elementPath && sources[0]!.text === "the forecast sentence");
  const text = JSON.stringify(await call(`${base}/rounds/${next.id}/bundle`));
  assert.ok(text.includes("Home's sentence on a quiet page") && text.includes("The designer wants: the forecast sentence"));
  assert.ok(text.includes("on the Home screen") && text.includes("on the Settings screen"), "sources name their screens");
  assert.equal((text.match(/<source_draft /g) ?? []).length, 3);
  assert.ok(JSON.stringify(fake.requests.at(-1)).includes("Combination to draw"));

  // The part can go; the mix that used it keeps its copy.
  await call(`${base}/parts/${part.id}`, "DELETE");
  const kept = (await call<ScreenDetail>(`${base}/screens/${other.screen.id}`)).rounds[0]!.triggerReaction!.mixSources!;
  assert.ok(kept[0]!.cropUrl);
});

test("reference parts: a saved part is sent to another screen with its crop, markup and note", async () => {
  const { base, round, noteId } = await screenWithRound();
  const part = await call<SavedPart>(`${base}/drafts/${round.drafts[1]!.id}/parts`, "POST", {
    region: { x: 40, y: 420, width: 250, height: 60 }, note: "this calm week shape",
  });
  const other = await call<ScreenDetail>(`${base}/screens`, "POST", {
    name: "Week", purpose: "p", includedNoteIds: [noteId], excludedNoteIds: [], referencePartIds: [part.id, "deadbeef00"],
  });
  assert.deepEqual(other.screen.referencePartIds, [part.id]);
  const first = (await until(base, other.screen.id, latestDone(1))).rounds[0]!;
  const bundle = await call<ContextBundle>(`${base}/rounds/${first.id}/bundle`);
  const i = bundle.blocks.findIndex((x) => x.kind === "text" && x.text.startsWith('<reference_part from="Home screen, draft B of round 1, at'));
  assert.ok(i > 0);
  assert.ok((bundle.blocks[i] as { text: string }).text.includes("The designer's note: this calm week shape"));
  assert.ok((bundle.blocks[i] as { text: string }).text.includes('id="week"'), "the markup there is sent");
  const image = bundle.blocks[i + 1]!;
  assert.ok(image.kind === "image" && image.file.endsWith(`${part.id}.png`));

  await call(`${base}/parts/${part.id}`, "DELETE");
  assert.deepEqual((await call<ScreenDetail>(`${base}/screens/${other.screen.id}`)).screen.referencePartIds, [], "removing a part drops it from screens");
});

test("bookmarks: any number per screen, toggled, listed across screens", async () => {
  const { base, screenId, round, noteId } = await screenWithRound();
  const [a, b] = round.drafts;
  assert.deepEqual(await call(`${base}/drafts/${a!.id}/bookmark`, "POST"), { bookmarked: true });
  await call(`${base}/drafts/${b!.id}/bookmark`, "POST");
  let detail = await call<ScreenDetail>(`${base}/screens/${screenId}`);
  assert.deepEqual(detail.rounds[0]!.drafts.filter((d) => d.bookmarked).map((d) => d.id).sort(), [a!.id, b!.id].sort());

  const other = await call<ScreenDetail>(`${base}/screens`, "POST", {
    name: "Settings", purpose: "p", includedNoteIds: [noteId], excludedNoteIds: [],
  });
  const second = (await until(base, other.screen.id, latestDone(1))).rounds[0]!;
  await call(`${base}/drafts/${second.drafts[3]!.id}/bookmark`, "POST");

  const shelf = await call<Bookmark[]>(`${base}/bookmarks`);
  assert.deepEqual(shelf.map((x) => `${x.screenName} ${x.letter}${x.roundNumber}`), ["Home One sentence, no number1", "Home Balance hidden behind a tap1", "Settings Nothing numeric at all1"]);
  assert.ok(shelf.every((x) => x.screenshotUrl && x.htmlUrl));

  assert.deepEqual(await call(`${base}/drafts/${a!.id}/bookmark`, "POST"), { bookmarked: false });
  detail = await call<ScreenDetail>(`${base}/screens/${screenId}`);
  assert.equal(detail.rounds[0]!.drafts.filter((d) => d.bookmarked).length, 1);
});

test("continue: variations from a bookmarked draft in an old round, with the mark in context", async () => {
  const { base, screenId, round } = await screenWithRound();
  const kept = round.drafts[2]!;
  await call(`${base}/drafts/${kept.id}/bookmark`, "POST");
  await call(`${base}/drafts/${round.drafts[0]!.id}/nudge`, "POST", { text: "quieter" });
  await until(base, screenId, latestDone(2));

  await call(`${base}/drafts/${kept.id}/variations`, "POST");
  const next = (await until(base, screenId, latestDone(3))).rounds[0]!;
  assert.equal(next.parentDraftId, kept.id, "builds on the round 1 bookmark, not the latest round");
  assert.equal(next.trigger, "pick");
  assert.equal(next.drafts.length, 3);
  const text = JSON.stringify(await call(`${base}/rounds/${next.id}/bundle`));
  assert.ok(text.includes("[designer bookmarked this to keep]"));
  assert.ok(text.includes("<picked_draft"));
});

test("reference: a bookmark from another screen is sent with its HTML and screenshot", async () => {
  const { base, round, noteId } = await screenWithRound();
  const kept = round.drafts[1]!;
  await call(`${base}/drafts/${kept.id}/bookmark`, "POST");
  const keptHtml = await (await fetchRaw(kept.htmlUrl!)).text();

  const other = await call<ScreenDetail>(`${base}/screens`, "POST", {
    name: "Settings", purpose: "p", includedNoteIds: [noteId], excludedNoteIds: [],
    referenceDraftIds: [kept.id, "deadbeef00"],
  });
  assert.deepEqual(other.screen.referenceDraftIds, [kept.id], "unknown ids are dropped");
  const first = (await until(base, other.screen.id, latestDone(1))).rounds[0]!;
  const bundle = await call<ContextBundle>(`${base}/rounds/${first.id}/bundle`);
  const reference = bundle.blocks.findIndex((x) => x.kind === "text" && x.text.startsWith('<reference_draft from="Home screen, draft B of round 1"'));
  assert.ok(reference > 0, "reference block present");
  assert.ok((bundle.blocks[reference] as { text: string }).text.includes(keptHtml));
  const image = bundle.blocks[reference + 1]!;
  assert.ok(image.kind === "image" && image.file.endsWith(`${kept.id}.png`), "its screenshot follows");

  // A screen can be called from bookmarks alone, and references can be removed later.
  const fromBookmark = await call<ScreenDetail>(`${base}/screens`, "POST", {
    name: "Onboarding", purpose: "p", includedNoteIds: [], excludedNoteIds: [], referenceDraftIds: [kept.id],
  });
  await call(`${base}/screens/${fromBookmark.screen.id}`, "PATCH", { referenceDraftIds: [] });
  assert.deepEqual((await call<ScreenDetail>(`${base}/screens/${fromBookmark.screen.id}`)).screen.referenceDraftIds, []);
});

test("settling and decisions are gone from the API", async () => {
  const { base, round } = await screenWithRound();
  assert.equal((await fetchRaw(`${base}/drafts/${round.drafts[0]!.id}/settle`, { method: "POST" })).status, 404);
});

test("a Phase 1 database migrates in place with a backup", async () => {
  const { DATA_DIR, closeAll, projectDb } = await import("../server/db.js");
  const Database = (await import("better-sqlite3")).default;
  const id = "abcdef0123";
  const dir = path.join(DATA_DIR, "projects", id);
  fs.mkdirSync(dir, { recursive: true });
  const old = new Database(path.join(dir, "project.db"));
  old.exec(`
    CREATE TABLE project (id TEXT PRIMARY KEY, name TEXT NOT NULL, device TEXT NOT NULL, flow TEXT NOT NULL DEFAULT 'review', created_at TEXT NOT NULL);
    CREATE TABLE rounds (id TEXT PRIMARY KEY, screen_id TEXT NOT NULL, parent_draft_id TEXT, number INTEGER NOT NULL, flow TEXT NOT NULL, status TEXT NOT NULL, axis TEXT, error TEXT, bundle TEXT, created_at TEXT NOT NULL, draw_started_at TEXT, draw_finished_at TEXT);
    INSERT INTO project VALUES ('${id}', 'Old', 'mobile', 'review', '2026-11-01');
    INSERT INTO rounds (id, screen_id, parent_draft_id, number, flow, status, created_at) VALUES ('r1', 's', NULL, 1, 'review', 'done', 'x'), ('r2', 's', 'd1', 2, 'review', 'done', 'x');
    CREATE TABLE screens (id TEXT PRIMARY KEY, name TEXT NOT NULL, purpose TEXT NOT NULL, included_note_ids TEXT NOT NULL, excluded_note_ids TEXT NOT NULL, created_at TEXT NOT NULL);
    INSERT INTO screens VALUES ('s', 'Home', 'p', '[]', '[]', '2026-11-01');
    CREATE TABLE drafts (id TEXT PRIMARY KEY, round_id TEXT NOT NULL, interpretation_id TEXT NOT NULL, status TEXT NOT NULL, error TEXT, html TEXT, screenshot TEXT, created_at TEXT NOT NULL);
    INSERT INTO drafts VALUES ('d1', 'r1', 'i1', 'ready', NULL, '<html></html>', NULL, 'x');
  `);
  old.close();
  // Phase 1 schema, then a screen settled in Phase 2 (version 1), then upgraded to bookmarks.
  const v1 = new Database(path.join(dir, "project.db"));
  v1.pragma("user_version = 0");
  v1.close();
  const db = projectDb(id);
  assert.equal(db.pragma("user_version", { simple: true }), 33);
  assert.deepEqual(db.prepare(`SELECT trigger FROM rounds ORDER BY number`).all(), [{ trigger: "first" }, { trigger: "pick" }]);
  assert.ok(fs.existsSync(path.join(dir, "project.before-v33.db")));
  void closeAll;
});

test("a settled Phase 2 screen becomes a bookmark when upgraded", async () => {
  const { DATA_DIR, projectDb } = await import("../server/db.js");
  const Database = (await import("better-sqlite3")).default;
  const id = "abcdef0124";
  const dir = path.join(DATA_DIR, "projects", id);
  fs.mkdirSync(dir, { recursive: true });
  // Build a version-1 database through the real migrations, then rewind to version 1 with a settled screen.
  const fresh = projectDb(id);
  fresh.exec(`
    INSERT INTO project (id, name, device, created_at) VALUES ('${id}', 'P', 'mobile', 'x');
    INSERT INTO screens (id, name, purpose, included_note_ids, excluded_note_ids, created_at, settled_draft_id, settled_at)
      VALUES ('s', 'Home', 'p', '[]', '[]', 'x', 'd1', '2026-11-06');
    INSERT INTO rounds (id, screen_id, number, flow, status, created_at) VALUES ('r1', 's', 1, 'review', 'done', 'x');
    INSERT INTO interpretations (id, round_id, position, label, rationale, note_ids) VALUES ('i1', 'r1', 0, 'L', 'R', '[]');
    INSERT INTO drafts (id, round_id, interpretation_id, status, html, created_at) VALUES ('d1', 'r1', 'i1', 'ready', '<html></html>', 'x');
    DROP TABLE bookmarks;
    ALTER TABLE screens DROP COLUMN reference_draft_ids;
    DROP TABLE manifestations; DROP TABLE relationships; DROP TABLE concepts;
    ALTER TABLE notes DROP COLUMN kind; ALTER TABLE notes DROP COLUMN x; ALTER TABLE notes DROP COLUMN y;
    ALTER TABLE interpretations DROP COLUMN manifestation_ids;
    DROP TABLE parts; ALTER TABLE screens DROP COLUMN reference_part_ids;
    DROP TABLE tangents; ALTER TABLE notes DROP COLUMN from_tangent_id; ALTER TABLE rounds DROP COLUMN tangent_id;
    ALTER TABLE drafts DROP COLUMN sources;
    ALTER TABLE recipe_items DROP COLUMN scope; DROP TABLE recipe_items; ALTER TABLE threads DROP COLUMN fidelity; DROP TABLE thread_goals; DROP TABLE thread_tasks; DROP TABLE thread_items; DROP TABLE threads; ALTER TABLE rounds DROP COLUMN thread_id;
    ALTER TABLE drafts DROP COLUMN parti;
    DROP TABLE aspects; DROP TABLE breakdowns; ALTER TABLE notes DROP COLUMN from_aspect_id;
    DROP TABLE processes; ALTER TABLE drafts DROP COLUMN checks; ALTER TABLE rounds DROP COLUMN process_id;
    ALTER TABLE rounds DROP COLUMN stage; ALTER TABLE rounds DROP COLUMN stage_kind; ALTER TABLE drafts DROP COLUMN dropped; ALTER TABLE rounds DROP COLUMN task_id; ALTER TABLE drafts DROP COLUMN goals; ALTER TABLE project DROP COLUMN goal; ALTER TABLE rounds DROP COLUMN goal_source; ALTER TABLE rounds DROP COLUMN run_id; ALTER TABLE reactions DROP COLUMN by; DROP TABLE autopilot_runs; ALTER TABLE project DROP COLUMN fidelity; ALTER TABLE drafts DROP COLUMN grid; ALTER TABLE drafts DROP COLUMN interactions; ALTER TABLE screens DROP COLUMN kind; ALTER TABLE screens DROP COLUMN from_draft_id; ALTER TABLE drafts DROP COLUMN doc_width; ALTER TABLE rounds DROP COLUMN asking; DROP TABLE questions; DROP TABLE exports; ALTER TABLE rounds DROP COLUMN understood; ALTER TABLE interpretations DROP COLUMN answer; ALTER TABLE drafts DROP COLUMN changes; ALTER TABLE drafts DROP COLUMN bet; ALTER TABLE drafts DROP COLUMN cost; ALTER TABLE drafts DROP COLUMN assumptions; ALTER TABLE drafts DROP COLUMN goal_marks; ALTER TABLE drafts DROP COLUMN tradeoffs; ALTER TABLE reactions DROP COLUMN renewed_at; ALTER TABLE reactions DROP COLUMN dropped_at; DROP TABLE rule_suggestions; ALTER TABLE drafts DROP COLUMN mark_refs; ALTER TABLE drafts DROP COLUMN mark_boxes; ALTER TABLE rounds DROP COLUMN retry_of; ALTER TABLE rounds DROP COLUMN missing; ALTER TABLE interpretations DROP COLUMN slot;
  `);
  fresh.pragma("user_version = 1");
  const { closeAll } = await import("../server/db.js");
  closeAll();
  const db = projectDb(id);
  assert.deepEqual(db.prepare(`SELECT draft_id, created_at FROM bookmarks`).all(), [{ draft_id: "d1", created_at: "2026-11-06" }]);
  void Database;
});
