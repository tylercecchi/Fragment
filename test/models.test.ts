import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { Note, Project, ScreenDetail } from "../shared/types.js";
import { startFakeAnthropic, type FakeControls } from "./fake-anthropic.js";

let call: <T = any>(url: string, method?: string, body?: unknown) => Promise<T>;
let cleanup: () => Promise<void>;
let fake: FakeControls;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fragment-models-"));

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

async function drawOnce(name: string) {
  const p = await call<Project>("/api/projects", "POST", { name, device: "mobile" });
  const base = `/api/projects/${p.id}`;
  await call(base, "PATCH", { flow: "immediate" });
  const n = await call<Note>(`${base}/notes`, "POST", { text: "Show what is safe to spend" });
  const { screen } = await call<ScreenDetail>(`${base}/screens`, "POST", { name: "Home", purpose: "p", includedNoteIds: [n.id], excludedNoteIds: [] });
  for (let i = 0; i < 400; i++) {
    const d = await call<ScreenDetail>(`${base}/screens/${screen.id}`);
    if (d.rounds.length && d.rounds.every((r) => r.status === "done")) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("Timed out");
}

test("the model choice is stored for the whole app and every round runs on it", async () => {
  assert.equal((await call("/api/settings")).model, "claude-opus-5-5", "Opus 5.5 by default");
  await assert.rejects(call("/api/settings", "PATCH", { model: "gpt-something" }), /Choose one of the models/);

  const set = await call("/api/settings", "PATCH", { model: "claude-sonnet-5-5" });
  assert.equal(set.model, "claude-sonnet-5-5");
  assert.equal(set.provider, "api", "changing the model leaves where calls run alone");
  fake.requests.length = 0;
  await drawOnce("Sonnet");
  const models = new Set(fake.requests.map((r) => r.model));
  assert.deepEqual([...models], ["claude-sonnet-5-5"]);
  assert.ok(fake.requests.every((r) => r.fallbacks === "default"), "Sonnet keeps the refusal fallback");

  // Haiku has no server-side fallback, so none is sent.
  await call("/api/settings", "PATCH", { model: "claude-haiku-5-5" });
  fake.requests.length = 0;
  await drawOnce("Haiku");
  assert.ok(fake.requests.length > 0 && fake.requests.every((r) => r.model === "claude-haiku-5-5" && r.fallbacks === undefined));
});

test("Balanced draws on Opus and does the quick steps on Sonnet", async () => {
  await call("/api/settings", "PATCH", { model: "balanced" });
  const { modelFor } = await import("../server/model.js");
  for (const step of ["selectNotes", "manifest", "parti", "processCheck"] as const) assert.equal(modelFor(step), "claude-sonnet-5-5", step);
  for (const step of ["interpret", "render", "tangent", "brief", "processDesign"] as const) assert.equal(modelFor(step), "claude-opus-5-5", step);
  fake.requests.length = 0;
  await drawOnce("Balanced");
  assert.ok(fake.requests.length > 0 && fake.requests.every((r) => r.model === "claude-opus-5-5"), "a round's designs are drawn on Opus");
  await call("/api/settings", "PATCH", { model: "claude-opus-5-5" });
});

test("a project can be renamed, but not to nothing", async () => {
  const p = await call<Project>("/api/projects", "POST", { name: "Old name", device: "mobile" });
  const renamed = await call<Project>(`/api/projects/${p.id}`, "PATCH", { name: "  New name  " });
  assert.equal(renamed.name, "New name");
  await assert.rejects(call(`/api/projects/${p.id}`, "PATCH", { name: "   " }), /Give the project a name/);
  assert.equal((await call<Project>(`/api/projects/${p.id}`)).name, "New name");
});
