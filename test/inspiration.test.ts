import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { Canvas, Note, Project, ScreenDetail } from "../shared/types.js";
import { startFakeAnthropic, type FakeControls } from "./fake-anthropic.js";

let call: <T = any>(url: string, method?: string, body?: unknown) => Promise<T>;
let fetchRaw: (url: string, init?: RequestInit) => Response | Promise<Response>;
let cleanup: () => Promise<void>;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fragment-inspiration-"));
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

before(async () => {
  const fake: FakeControls = await startFakeAnthropic();
  process.env.ANTHROPIC_BASE_URL = fake.url;
  process.env.ANTHROPIC_API_KEY = "test-key";
  process.env.FRAGMENT_DATA_DIR = tmp;
  const { app } = await import("../server/app.js");
  const { closeBrowser } = await import("../server/screenshot.js");
  const { closeAll } = await import("../server/db.js");
  fetchRaw = (url, init) => app.request(url, init);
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

async function inspiration() {
  const p = await call<Project>("/api/projects", "POST", { name: "Inspired", device: "mobile" });
  const base = `/api/projects/${p.id}`;
  await call(base, "PATCH", { flow: "immediate" });
  const image = await call<Note>(`${base}/notes`, "POST", { kind: "inspiration", x: 0, y: 0 });
  await fetchRaw(`${base}/notes/${image.id}/attachments`, { method: "POST", headers: { "content-type": "image/png" }, body: PNG });
  return { base, image };
}

test("inspiration: broken down into what it is, what it's for, and aspects tied to areas", async () => {
  const { base, image } = await inspiration();
  assert.equal(image.kind, "inspiration");
  assert.equal(image.breakdown, null);

  const broken = await call<Note>(`${base}/notes/${image.id}/breakdown`, "POST");
  const b = broken.breakdown!;
  assert.equal(b.of, "A train timetable printed on a station wall");
  assert.equal(b.for, "Lets a hurried traveller find their next train in seconds.");
  assert.equal(b.edited, false);
  assert.deepEqual(b.aspects.map((a) => a.category), ["type", "colour", "layout"], "unknown categories and repeats are dropped");
  const layout = b.aspects[2]!;
  assert.ok(layout.region!.x >= 0 && layout.region!.x + layout.region!.width <= 1, "regions stay inside the image");

  // Asked again: new aspects only. The designer's reading, once written, is kept.
  await call(`${base}/breakdowns/${image.id}`, "PATCH", { of: "A wall timetable", for: "Calm at a glance" });
  const again = (await call<Note>(`${base}/notes/${image.id}/breakdown`, "POST")).breakdown!;
  assert.equal(again.aspects.length, 6);
  assert.equal(again.of, "A wall timetable");
  assert.equal(again.edited, true);
});

test("inspiration: kept aspects become notes and reach drafts; the image and the rest never do", async () => {
  const { base, image } = await inspiration();
  const { breakdown } = await call<Note>(`${base}/notes/${image.id}/breakdown`, "POST");
  const [type, colour] = breakdown!.aspects;

  const kept = await call<Note>(`${base}/aspects/${type!.id}/keep`, "POST", { x: 300, y: 0 });
  assert.equal(kept.text, type!.text);
  assert.deepEqual(kept.fromInspiration, { inspirationId: image.id, category: "type", modelWords: true });
  await call(`${base}/aspects/${colour!.id}/dismiss`, "POST");
  const canvas = await call<Canvas>(`${base}/canvas`);
  const after = canvas.notes.find((n) => n.id === image.id)!.breakdown!;
  assert.equal(after.aspects.find((a) => a.id === type!.id)!.noteId, kept.id);
  assert.ok(!after.aspects.some((a) => a.id === colour!.id), "a left-out aspect isn't shown again");

  const own = await call<Note>(`${base}/notes`, "POST", { text: "Show what is safe to spend" });
  const { screen } = await call<ScreenDetail>(`${base}/screens`, "POST", {
    name: "Home", purpose: "p", includedNoteIds: [own.id, kept.id, image.id], excludedNoteIds: [],
  });
  let detail: ScreenDetail;
  for (;;) {
    detail = await call<ScreenDetail>(`${base}/screens/${screen.id}`);
    if (detail.rounds[0]?.status === "done") break;
    await new Promise((r) => setTimeout(r, 50));
  }
  const bundle = JSON.stringify(await call(`${base}/rounds/${detail.rounds[0]!.id}/bundle`));
  assert.match(bundle, new RegExp(`<note id=\\\\"${kept.id}\\\\" from=\\\\"inspiration\\\\">`));
  assert.match(bundle, /A train timetable printed on a station wall/);
  assert.match(bundle, /the tool's description of it, which the designer chose to keep/);
  assert.doesNotMatch(bundle, new RegExp(image.id), "the inspiration image itself isn't sent");
  assert.doesNotMatch(bundle, /one yellow band/i, "a left-out aspect isn't sent");
  assert.deepEqual(detail.rounds[0]!.noteIds.sort(), [own.id, kept.id].sort());

  // Rewritten, the words are the designer's.
  const rewritten = await call<Note>(`${base}/notes/${kept.id}`, "PATCH", { text: "Times huge, labels tiny" });
  assert.equal(rewritten.fromInspiration!.modelWords, false);

  // Deleting the kept note and keeping the aspect again brings the same note back.
  await call(`${base}/notes/${kept.id}`, "DELETE");
  assert.equal((await call<Note>(`${base}/aspects/${type!.id}/keep`, "POST")).id, kept.id);
});
