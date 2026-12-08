import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { Canvas, ContextBundle, Note, Project, ScreenDetail } from "../shared/types.js";
import { startFakeAnthropic, type FakeControls } from "./fake-anthropic.js";

let fake: FakeControls;
let call: <T = any>(url: string, method?: string, body?: unknown) => Promise<T>;
let cleanup: () => Promise<void>;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fragment-p4-"));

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
      method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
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
  const p = await call<Project>("/api/projects", "POST", { name: "P4", device: "mobile" });
  const base = `/api/projects/${p.id}`;
  await call(base, "PATCH", { flow: "immediate" });
  return base;
}

const note = (base: string, text: string) => call<Note>(`${base}/notes`, "POST", { text, x: 0, y: 0 });

async function until(base: string, screenId: string, predicate: (d: ScreenDetail) => boolean) {
  for (let i = 0; i < 300; i++) {
    const d = await call<ScreenDetail>(`${base}/screens/${screenId}`);
    if (predicate(d)) return d;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("Timed out");
}

test("tangents: one per move, labelled, on a note, a concept or a connection", async () => {
  const base = await project();
  const a = await note(base, "Show what is safe to spend");
  const b = await note(base, "weekly, not daily");
  let canvas = await call<Canvas>(`${base}/tangents`, "POST", { target: { kind: "note", id: a.id } });
  const onNote = canvas.tangents.filter((t) => t.target.id === a.id);
  assert.deepEqual(onNote.map((t) => t.move).sort(), ["adjacent", "analogy", "contrast", "exaggerate", "invert"]);
  assert.ok(onNote.every((t) => t.status === "suggested" && t.text.startsWith("What if")), "duplicates and invented moves dropped");
  const sent = JSON.stringify(fake.requests.at(-1));
  assert.ok(sent.includes('<target kind=\\"note\\">\\nShow what is safe to spend'));

  const { id: conceptId } = await call(`${base}/concepts`, "POST", { name: "Reassurance", summary: "No anxiety", noteIds: [a.id, b.id], x: 0, y: 0, width: 300, height: 200 });
  canvas = await call<Canvas>(`${base}/tangents`, "POST", { target: { kind: "concept", id: conceptId }, moves: ["exaggerate"] });
  assert.equal(canvas.tangents.filter((t) => t.target.kind === "concept").length, 1, "a single move can be asked for");
  assert.ok(JSON.stringify(fake.requests.at(-1)).includes("The designer's summary: No anxiety"));

  const { id: linkId } = await call(`${base}/relationships`, "POST", { from: { kind: "note", id: a.id }, to: { kind: "note", id: b.id }, kind: "tension" });
  canvas = await call<Canvas>(`${base}/tangents`, "POST", { target: { kind: "relationship", id: linkId }, moves: ["invert", "analogy"] });
  assert.equal(canvas.tangents.filter((t) => t.target.kind === "relationship").length, 2);
  assert.ok(JSON.stringify(fake.requests.at(-1)).includes("is in tension with"));
});

test("keep makes an empty note linked to the tangent; discard is remembered and never repeated", async () => {
  const base = await project();
  const a = await note(base, "calm");
  let canvas = await call<Canvas>(`${base}/tangents`, "POST", { target: { kind: "note", id: a.id }, moves: ["exaggerate", "invert"] });
  const [keep, drop] = canvas.tangents;
  const kept = await call<Note>(`${base}/tangents/${keep!.id}/keep`, "POST", { x: 300, y: 40 });
  assert.equal(kept.text, "", "the tool fills in nothing");
  assert.deepEqual(kept.fromTangent, { move: keep!.move, text: keep!.text });
  assert.deepEqual([kept.x, kept.y], [300, 40]);
  const again = await call<Note>(`${base}/tangents/${keep!.id}/keep`, "POST", {});
  assert.equal(again.id, kept.id, "keeping twice doesn't make two notes");

  await call(`${base}/tangents/${drop!.id}/discard`, "POST");
  canvas = await call<Canvas>(`${base}/canvas`);
  assert.equal(canvas.tangents.find((t) => t.id === keep!.id)!.status, "kept");
  assert.equal(canvas.tangents.find((t) => t.id === keep!.id)!.noteId, kept.id);
  assert.ok(!canvas.tangents.some((t) => t.id === drop!.id), "discarded tangents leave the canvas");

  await call(`${base}/tangents`, "POST", { target: { kind: "note", id: a.id } });
  const sent = JSON.stringify(fake.requests.at(-1));
  assert.ok(sent.includes(`(discarded) ${drop!.move}: ${drop!.text}`) && sent.includes(`(kept) ${keep!.move}`), "history is sent so nothing repeats");

  // Once written, the kept note travels like any of the designer's notes. The tangent's own words never do.
  await call(`${base}/notes/${kept.id}`, "PATCH", { text: "No numbers until you ask" });
  const { screen } = await call<ScreenDetail>(`${base}/screens`, "POST", { name: "Home", purpose: "p", includedNoteIds: [a.id, kept.id], excludedNoteIds: [] });
  const done = await until(base, screen.id, (d) => d.rounds[0]?.status === "done");
  const text = JSON.stringify(await call<ContextBundle>(`${base}/rounds/${done.rounds[0]!.id}/bundle`));
  assert.ok(text.includes("No numbers until you ask"));
  assert.ok(!text.includes(keep!.text), "the tangent text itself is not sent as a note");
});

test("a kept tangent can be used before it's written: sent in the tool's words, marked as such", async () => {
  const base = await project();
  const a = await note(base, "calm");
  const canvas = await call<Canvas>(`${base}/tangents`, "POST", { target: { kind: "note", id: a.id }, moves: ["invert"] });
  const tangent = canvas.tangents[0]!;
  const kept = await call<Note>(`${base}/tangents/${tangent.id}/keep`, "POST", {});
  const { screen } = await call<ScreenDetail>(`${base}/screens`, "POST", { name: "Home", purpose: "p", includedNoteIds: [a.id, kept.id], excludedNoteIds: [] });
  const done = await until(base, screen.id, (d) => d.rounds[0]?.status === "done");
  const bundle = await call<ContextBundle>(`${base}/rounds/${done.rounds[0]!.id}/bundle`);
  const block = bundle.blocks.find((b) => b.kind === "text" && b.text.includes(`<note id="${kept.id}" from="tangent">`));
  assert.ok(block && block.kind === "text", "the unwritten tangent is sent as a note");
  assert.ok(block.text.includes(tangent.text), "in the tangent's words");
  assert.ok(block.text.includes("not theirs"), "marked as the tool's words, not the designer's");
});

test("see it drawn: one provocation draft, marked, not pickable, and described as such later", async () => {
  const base = await project();
  const a = await note(base, "calm");
  const { screen } = await call<ScreenDetail>(`${base}/screens`, "POST", { name: "Home", purpose: "p", includedNoteIds: [a.id], excludedNoteIds: [] });
  const first = (await until(base, screen.id, (d) => d.rounds[0]?.status === "done")).rounds[0]!;
  const canvas = await call<Canvas>(`${base}/tangents`, "POST", { target: { kind: "note", id: a.id }, moves: ["exaggerate"] });
  const tangent = canvas.tangents[0]!;

  await call(`${base}/tangents/${tangent.id}/draw`, "POST", { screenId: screen.id });
  const detail = await until(base, screen.id, (d) => d.rounds[0]?.number === 2 && d.rounds[0].status === "done");
  const provocation = detail.rounds[0]!;
  assert.equal(provocation.trigger, "tangent");
  assert.deepEqual(provocation.tangent, { move: "exaggerate", text: tangent.text });
  assert.equal(provocation.drafts.length, 1);
  assert.equal(provocation.drafts[0]!.status, "ready");
  assert.ok(JSON.stringify(fake.requests.at(-1)).includes("Draw this screen as a provocation"));
  await assert.rejects(call(`${base}/drafts/${provocation.drafts[0]!.id}/pick`, "POST"), /isn't a candidate/);

  await call(`${base}/drafts/${provocation.drafts[0]!.id}/comments`, "POST", { text: "too far, but the emptiness is right" });
  await call(`${base}/drafts/${first.drafts[0]!.id}/pick`, "POST");
  await call(`${base}/rounds/${first.id}/next`, "POST");
  const next = (await until(base, screen.id, (d) => d.rounds[0]?.number === 3 && d.rounds[0].status === "done")).rounds[0]!;
  const text = JSON.stringify(await call(`${base}/rounds/${next.id}/bundle`));
  assert.ok(text.includes("a provocation drawn from a tangent the designer asked for, not a candidate"));
  assert.ok(text.includes("too far, but the emptiness is right"));
});
