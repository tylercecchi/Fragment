import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { Bookmark, Canvas, ContextBundle, Note, Project, ScreenDetail } from "../shared/types.js";
import { startFakeAnthropic, type FakeControls } from "./fake-anthropic.js";

let fake: FakeControls;
let call: <T = any>(url: string, method?: string, body?: unknown) => Promise<T>;
let cleanup: () => Promise<void>;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fragment-p3-"));

before(async () => {
  fake = await startFakeAnthropic();
  process.env.ANTHROPIC_BASE_URL = fake.url;
  process.env.ANTHROPIC_API_KEY = "test-key";
  process.env.FRAGMENT_DATA_DIR = tmp;
  const { app } = await import("../server/app.js");
  const { closeBrowser } = await import("../server/screenshot.js");
  const { closeAll } = await import("../server/db.js");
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

async function project() {
  const p = await call<Project>("/api/projects", "POST", { name: "P3", device: "mobile" });
  const base = `/api/projects/${p.id}`;
  await call(base, "PATCH", { flow: "immediate" });
  return base;
}

const note = (base: string, text: string, extra: object = {}) => call<Note>(`${base}/notes`, "POST", { text, ...extra });
const frame = { x: 0, y: 0, width: 400, height: 300 };

async function drawScreen(base: string, noteIds: string[], name = "Home") {
  const { screen } = await call<ScreenDetail>(`${base}/screens`, "POST", { name, purpose: "p", includedNoteIds: noteIds, excludedNoteIds: [] });
  for (let i = 0; i < 300; i++) {
    const d = await call<ScreenDetail>(`${base}/screens/${screen.id}`);
    if (d.rounds[0]?.status === "done") return d;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("Round did not finish");
}

const bundleText = async (base: string, roundId: string) => {
  const bundle = await call<ContextBundle>(`${base}/rounds/${roundId}/bundle`);
  return bundle.blocks.map((b) => (b.kind === "text" ? b.text : `[image ${b.file}]`)).join("\n\n");
};

test("canvas: positions persist, unplaced notes get a grid, summaries are a kind of note", async () => {
  const base = await project();
  const a = await note(base, "unplaced");
  const b = await note(base, "placed", { x: 500, y: 120 });
  const s = await note(base, "This whole area is about calm", { kind: "summary", x: 40, y: 900 });
  let canvas = await call<Canvas>(`${base}/canvas`);
  const byId = (id: string) => canvas.notes.find((n) => n.id === id)!;
  assert.ok(Number.isFinite(byId(a.id).x), "an unplaced note is given a position");
  assert.deepEqual([byId(b.id).x, byId(b.id).y], [500, 120]);
  assert.equal(byId(s.id).kind, "summary");

  await call(`${base}/canvas/positions`, "PATCH", { notes: [{ id: b.id, x: 10, y: 20 }] });
  canvas = await call<Canvas>(`${base}/canvas`);
  assert.deepEqual([byId(b.id).x, byId(b.id).y], [10, 20]);
});

test("structure: the designer's concepts and links come first; only what touches the screen is sent", async () => {
  const base = await project();
  const calm = await note(base, "calm, like a friend who did the math");
  const weekly = await note(base, "weekly, not daily");
  const verdict = await note(base, "a verdict every morning");
  const other = await note(base, "OUT-OF-SCREEN note");
  const summary = await note(base, "Everything here is about not feeling watched", { kind: "summary" });
  const { id: conceptId } = await call(`${base}/concepts`, "POST", {
    name: "Reassurance", summary: "Money without the anxiety", noteIds: [calm.id, weekly.id], ...frame,
  });
  await call(`${base}/relationships`, "POST", { from: { kind: "note", id: weekly.id }, to: { kind: "note", id: verdict.id }, kind: "tension" });
  await call(`${base}/relationships`, "POST", { from: { kind: "note", id: verdict.id }, to: { kind: "concept", id: conceptId }, kind: "opposite" });
  await call(`${base}/relationships`, "POST", { from: { kind: "note", id: other.id }, to: { kind: "note", id: calm.id }, kind: "supports" });
  await call(`${base}/relationships`, "POST", { from: { kind: "note", id: calm.id }, to: { kind: "note", id: summary.id }, kind: "custom", label: "sums up" });

  const detail = await drawScreen(base, [calm.id, weekly.id, verdict.id, summary.id]);
  const text = await bundleText(base, detail.rounds[0]!.id);
  assert.ok(text.indexOf("<structure>") < text.indexOf("<screen>"), "the designer's structure leads");
  assert.ok(text.includes(`Concept "Reassurance": notes ${calm.id}, ${weekly.id}`));
  assert.ok(text.includes("The designer's summary: Money without the anxiety"));
  assert.ok(text.includes(`note ${weekly.id} is in tension with note ${verdict.id}`));
  assert.ok(text.includes(`note ${verdict.id} is the opposite of concept "Reassurance"`));
  assert.ok(text.includes(`note ${calm.id} — sums up — note ${summary.id}`));
  assert.ok(text.includes(`<summary id="${summary.id}">`), "summaries are tagged as the designer's summaries");
  assert.ok(!text.includes("OUT-OF-SCREEN") && !text.includes(other.id), "links to notes outside the screen stay out");
});

test("suggestions: at most 3 open, invented ids dropped, dismissed never return, the designer's link wins", async () => {
  const base = await project();
  const notes = [];
  for (const t of ["calm", "weekly", "trust", "receipts", "no red"]) notes.push(await note(base, t));
  let canvas = await call<Canvas>(`${base}/suggestions/refresh`, "POST");
  const open = () => [
    ...canvas.concepts.filter((c) => c.status === "suggested"),
    ...canvas.relationships.filter((r) => r.status === "suggested"),
  ];
  assert.equal(open().length, 3, "throttled to 3");
  assert.ok(!JSON.stringify(canvas).includes("deadbeef00"), "invented ids are dropped");
  assert.ok(open().every((x) => x.source === "tool" && x.question), "each is a question from the tool");

  const before = fake.requests.length;
  await call(`${base}/suggestions/refresh`, "POST");
  assert.equal(fake.requests.length, before, "no model call while 3 are open");

  const tension = canvas.relationships.find((r) => r.kind === "tension")!;
  const group = canvas.concepts.find((c) => c.status === "suggested")!;
  await call(`${base}/relationships/${tension.id}`, "PATCH", { status: "dismissed" });
  await call(`${base}/concepts/${group.id}`, "PATCH", { status: "dismissed" });
  canvas = await call<Canvas>(`${base}/suggestions/refresh`, "POST");
  assert.ok(!canvas.relationships.some((r) => r.kind === "tension"), "a dismissed relationship never returns");
  assert.ok(!canvas.concepts.some((c) => c.name === "Trust"), "a dismissed concept never returns");
  const sent = JSON.stringify(fake.requests.at(-1));
  assert.ok(sent.includes("<turned_down>") && sent.includes("Trust"), "the model is told what was turned down");

  // The designer draws their own link between a pair the tool suggested: the tool's goes.
  const toolLink = canvas.relationships.find((r) => r.source === "tool" && r.status === "suggested")!;
  await call(`${base}/relationships`, "POST", { from: toolLink.to, to: toolLink.from, kind: "refines" });
  canvas = await call<Canvas>(`${base}/canvas`);
  assert.ok(!canvas.relationships.some((r) => r.id === toolLink.id), "the tool's version is discarded");
  assert.equal(canvas.relationships.filter((r) => r.source === "designer").length, 1);
});

test("confirmed suggestions travel, but after the designer's own structure and history; open ones never do", async () => {
  const base = await project();
  const a = await note(base, "calm");
  const b = await note(base, "weekly");
  const c = await note(base, "trust");
  fake.suggestReplies.push({
    concepts: [],
    relationships: [
      { from: { kind: "note", id: a.id }, to: { kind: "note", id: b.id }, kind: "supports", question: "Does calm support weekly?" },
      { from: { kind: "note", id: b.id }, to: { kind: "note", id: c.id }, kind: "tension", question: "Are these in tension?" },
    ],
  });
  const canvas = await call<Canvas>(`${base}/suggestions/refresh`, "POST");
  const supports = canvas.relationships.find((r) => r.kind === "supports")!;
  await call(`${base}/relationships/${supports.id}`, "PATCH", { status: "confirmed" });

  const detail = await drawScreen(base, [a.id, b.id, c.id]);
  const text = await bundleText(base, detail.rounds[0]!.id);
  assert.ok(text.includes("<confirmed_suggestions>") && text.includes(`note ${a.id} supports note ${b.id}`));
  assert.ok(text.indexOf("<confirmed_suggestions>") > text.indexOf("<previous_rounds>") || !text.includes("<previous_rounds>"));
  assert.ok(text.indexOf("<confirmed_suggestions>") > text.indexOf("<screen>"), "tool items weigh least");
  assert.ok(!text.includes("in tension"), "an unconfirmed suggestion is never sent");
});

test("manifestations: proposed as suggestions, confirmed ones reach drafts and bookmarks", async () => {
  const base = await project();
  const a = await note(base, "calm");
  const b = await note(base, "no surprises");
  const { id: conceptId } = await call(`${base}/concepts`, "POST", { name: "Reassurance", noteIds: [a.id, b.id], ...frame });
  let canvas = await call<Canvas>(`${base}/concepts/${conceptId}/manifestations`, "POST");
  let concept = canvas.concepts.find((x) => x.id === conceptId)!;
  assert.equal(concept.manifestations.length, 4);
  assert.ok(concept.manifestations.every((m) => m.status === "suggested" && m.source === "tool"));

  const [restraint, motion] = concept.manifestations;
  await call(`${base}/manifestations/${restraint!.id}`, "PATCH", { status: "confirmed" });
  await call(`${base}/manifestations/${motion!.id}`, "PATCH", { status: "dismissed" });
  await call(`${base}/concepts/${conceptId}/manifestations/own`, "POST", { description: "Quiet: no badges anywhere" });

  // Asking again offers only new ones.
  canvas = await call<Canvas>(`${base}/concepts/${conceptId}/manifestations`, "POST").catch(() => canvas);
  concept = canvas.concepts.find((x) => x.id === conceptId)!;
  assert.equal(concept.manifestations.filter((m) => m.description.startsWith("Restraint")).length, 1);

  const detail = await drawScreen(base, [a.id, b.id]);
  const round = detail.rounds[0]!;
  const text = await bundleText(base, round.id);
  assert.ok(text.includes(`[manifestation ${restraint!.id}] Restraint`), "confirmed manifestations are sent");
  assert.ok(text.includes("Quiet: no badges anywhere"), "the designer's own manifestation is sent");
  assert.ok(!text.includes("Slow motion"), "dismissed manifestations are not sent");
  assert.ok(!text.includes("Plain words"), "unconfirmed manifestations are not sent");

  const used = round.interpretations[0]!.manifestations;
  assert.equal(used.length, 1, "invented manifestation ids are dropped");
  assert.equal(used[0]!.conceptName, "Reassurance");
  const renderTask = JSON.stringify(fake.requests.filter((r) => !r.output_config?.format).at(-1));
  assert.ok(renderTask.includes("It uses these ways the designer"), "the render prompt names its manifestations");

  const draft = round.drafts.find((d) => d.interpretationId === round.interpretations[0]!.id)!;
  await call(`${base}/drafts/${draft.id}/bookmark`, "POST");
  const shelf = await call<Bookmark[]>(`${base}/bookmarks`);
  assert.equal(shelf[0]!.manifestations[0]!.conceptName, "Reassurance", "bookmarks show the manifestations they used");
});

test("frames: removing one keeps its notes and stops it travelling", async () => {
  const base = await project();
  const a = await note(base, "calm");
  const { id } = await call(`${base}/concepts`, "POST", { name: "Gone", noteIds: [a.id], ...frame });
  await call(`${base}/concepts/${id}`, "DELETE");
  const canvas = await call<Canvas>(`${base}/canvas`);
  assert.equal(canvas.concepts.length, 0);
  assert.equal(canvas.notes.length, 1);
  const detail = await drawScreen(base, [a.id]);
  assert.ok(!(await bundleText(base, detail.rounds[0]!.id)).includes("Gone"));
});
