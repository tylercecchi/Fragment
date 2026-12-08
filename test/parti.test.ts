import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { Note, Project, Round, ScreenDetail, Thread, ThreadComparison } from "../shared/types.js";
import { startFakeAnthropic, type FakeControls } from "./fake-anthropic.js";

let call: <T = any>(url: string, method?: string, body?: unknown) => Promise<T>;
let cleanup: () => Promise<void>;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fragment-parti-"));

before(async () => {
  const fake: FakeControls = await startFakeAnthropic();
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
  const p = await call<Project>("/api/projects", "POST", { name: "Parti", device: "mobile" });
  const base = `/api/projects/${p.id}`;
  await call(base, "PATCH", { flow: "immediate" });
  return base;
}

const note = (base: string, text: string) => call<Note>(`${base}/notes`, "POST", { text, x: 0, y: 0 });

async function until(url: string, predicate: (d: ScreenDetail) => boolean) {
  for (let i = 0; i < 300; i++) {
    const d = await call<ScreenDetail>(url);
    if (predicate(d)) return d;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("Timed out");
}
const done = (n: number) => (d: ScreenDetail) => d.rounds.length >= n && d.rounds.every((r: Round) => r.status === "done");


test("parti: only plain shapes survive, in one colour", async () => {
  const { sanitizeSvg, parseParti } = await import("../server/parti.js");
  const svg = sanitizeSvg(`<svg width="300" viewBox="0 0 120 80" onload="alert(1)"><script>alert(1)</script>
    <g transform="translate(2,2)"><circle cx="60" cy="40" r="14" fill="#ff0000" onclick="x()"/></g>
    <rect x="1" y="2" width="3" height="4" fill="url(#a)" style="fill:red"></rect><a href="javascript:x"><path d="M0 0L10 10"/></a>
    <foreignObject><div>hi</div></foreignObject><image href="http://x/y.png"/><text>words</text></svg>`)!;
  assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 80">'), svg);
  for (const bad of ["script", "onload", "onclick", "url(", "style", "foreignObject", "image", "href", "<text", "words", "width=\"300\"", "#ff0000"]) {
    assert.ok(!svg.includes(bad), `${bad} removed: ${svg}`);
  }
  assert.match(svg, /<circle cx="60" cy="40" r="14" fill="currentColor"\/>/);
  assert.match(svg, /<path d="M0 0L10 10"\/>/, "shapes inside a dropped element are kept");
  assert.equal(sanitizeSvg(`<svg viewBox="0 0 1 1"><text>only words</text></svg>`), null, "no shapes, no diagram");
  assert.equal(parseParti(`<svg><circle r="1"/></svg>`), null, "an idea is required");
  assert.equal(parseParti(`<idea>x</idea><svg><circle r="1"/></svg>`)?.idea, "x");
});

test("parti: drawn with each draft, and sketched on request for older ones", async () => {
  const base = await project();
  const n = await note(base, "One number leads the screen");
  const { screen } = await call<ScreenDetail>(`${base}/screens`, "POST", { name: "Home", purpose: "Overview", includedNoteIds: [n.id], excludedNoteIds: [] });
  const drawn = await until(`${base}/screens/${screen.id}`, done(1));
  const draft = drawn.rounds[0]!.drafts[0]! as any;
  assert.match(draft.parti.idea, /one thing leads/);
  assert.ok(!draft.parti.svg.includes("script") && !draft.parti.svg.includes("url("), draft.parti.svg);
  assert.ok(draft.sources, "sources still read after the parti block");

  const { projectDb } = await import("../server/db.js");
  const pid = base.split("/").pop()!;
  projectDb(pid).prepare(`UPDATE drafts SET parti=NULL WHERE id=?`).run(draft.id);
  const sketched = await call<{ idea: string; svg: string }>(`${base}/drafts/${draft.id}/parti`, "POST");
  assert.match(sketched.idea, /one thing leads/);
  const after = await call<ScreenDetail>(`${base}/screens/${screen.id}`);
  assert.equal((after.rounds[0]!.drafts[0] as any).parti.idea, sketched.idea);
});
