import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { ExportCandidate, Note, Project, ProjectExport, RecipeItem, ScreenDetail, Thread } from "../shared/types.js";
import { startFakeAnthropic, type FakeControls } from "./fake-anthropic.js";

let call: <T = any>(url: string, method?: string, body?: unknown) => Promise<T>;
let fetchRaw: (url: string, init?: RequestInit) => Response | Promise<Response>;
let cleanup: () => Promise<void>;
let fake: FakeControls;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fragment-flows-"));
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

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

async function screen() {
  const p = await call<Project>("/api/projects", "POST", { name: "Flows", device: "mobile" });
  const base = `/api/projects/${p.id}`;
  await call(base, "PATCH", { flow: "immediate" });
  const n = await call<Note>(`${base}/notes`, "POST", { text: "Show what is safe to spend" });
  const { screen } = await call<ScreenDetail>(`${base}/screens`, "POST", { name: "Home", purpose: "p", includedNoteIds: [n.id], excludedNoteIds: [] });
  const url = `${base}/screens/${screen.id}`;
  await until(url, 1);
  const [main] = await call<Thread[]>(`${base}/threads?screen=${screen.id}`);
  return { base, url, main: main!, screenId: screen.id };
}

async function until(url: string, rounds: number) {
  for (let i = 0; i < 400; i++) {
    const d = await call<ScreenDetail>(url);
    if (d.rounds.length >= rounds && d.rounds.every((r) => r.status === "done")) return d;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("Timed out");
}

const bundleOf = async (base: string, roundId: string) => JSON.stringify(await call(`${base}/rounds/${roundId}/bundle`));

async function waitFor<T>(get: () => Promise<T>, ok: (v: T) => boolean): Promise<T> {
  for (let i = 0; i < 400; i++) {
    const v = await get();
    if (ok(v)) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("Timed out");
}

test("flows: made beside screens, drawn as a strip of steps, and can start from a design", async () => {
  const { base, url } = await screen();
  const home = await call<ScreenDetail>(url);
  const n = await call<Note[]>(`${base}/notes`);
  const before = fake.requests.length;
  const { screen: flow } = await call<ScreenDetail>(`${base}/screens`, "POST", {
    kind: "flow", name: "Move money", purpose: "Get money from savings into checking", includedNoteIds: [n[0]!.id], excludedNoteIds: [],
  });
  assert.equal(flow.kind, "flow");
  const d = await until(`${base}/screens/${flow.id}`, 1);
  const renders = fake.requests.slice(before).filter((r) => !r.output_config?.format).map((r) => JSON.stringify(r));
  assert.ok(renders.length > 0 && renders.every((r) => r.includes("This is a flow, not a single screen")), "drawn as a strip");
  const interpret = fake.requests.slice(before).find((r) => JSON.stringify(r).includes("each option is a different way through its task"));
  assert.ok(interpret, "the options are told to differ in the path");
  const draft = d.rounds[0]!.drafts[0]!;
  assert.ok(draft.docWidth! > 390 * 3, `the strip is wider than three steps (${draft.docWidth})`);
  assert.match(await bundleOf(base, d.rounds[0]!.id), /<flow>\\nName: Move money/);
  const screens = await call<{ id: string; kind: string }[]>(`${base}/screens`);
  assert.deepEqual(screens.map((s) => s.kind).sort(), ["flow", "screen"]);

  // From a design: no notes needed, and the flow starts on that screen.
  const from = home.rounds[0]!.drafts[1]!;
  const summary = await call<{ name: string }>(`${base}/drafts/${from.id}/summary`);
  assert.match(summary.name, /“Balance hidden behind a tap”, round 1/);
  const { screen: started } = await call<ScreenDetail>(`${base}/screens`, "POST", {
    kind: "flow", name: "Send again", purpose: "Repeat a payment", includedNoteIds: [], excludedNoteIds: [], fromDraftId: from.id,
  });
  assert.equal(started.fromDraftId, from.id);
  const s2 = await until(`${base}/screens/${started.id}`, 1);
  const bundle = await bundleOf(base, s2.rounds[0]!.id);
  assert.match(bundle, /<flow_start from=\\"Home screen, draft B of round 1/);
  await assert.rejects(call(`${base}/screens`, "POST", { kind: "screen", name: "X", purpose: "p", includedNoteIds: [], excludedNoteIds: [], fromDraftId: from.id }),
    /at least one note/, "only a flow starts from a design");
});

test("questions after a pick: asked about the pick, answered or skipped, and sent on as the designer's words", async () => {
  const { base, url, main } = await screen();
  let d = await call<ScreenDetail>(url);
  const round = d.rounds[0]!;
  const [a, b] = round.drafts;
  await call(`${base}/drafts/${a!.id}/pick`, "POST");
  d = await waitFor(() => call<ScreenDetail>(url), (x) => x.rounds[0]!.asking === null && x.rounds[0]!.questions.length > 0);
  let qs = d.rounds[0]!.questions;
  assert.equal(qs.length, 2, "empty questions are dropped");
  assert.deepEqual(qs[0]!.choices, ["The forecast", "The headline"], "empty choices are dropped");
  assert.equal(qs[0]!.draftId, a!.id);
  const asked = JSON.stringify(fake.requests.at(-1));
  assert.match(asked, /picked_draft/, "asked with the pick in view");

  // Picking another replaces the questions still waiting; answered ones stay.
  await call(`${base}/questions/${qs[0]!.id}/answer`, "POST", { answer: "The forecast" });
  await call(`${base}/drafts/${b!.id}/pick`, "POST");
  d = await waitFor(() => call<ScreenDetail>(url), (x) => x.rounds[0]!.asking === null && x.rounds[0]!.questions.some((q) => q.status === "open"));
  qs = d.rounds[0]!.questions;
  assert.equal(qs.filter((q) => q.status === "answered").length, 1);
  assert.ok(qs.filter((q) => q.status === "open").every((q) => q.draftId === b!.id));
  assert.match(JSON.stringify(fake.requests.at(-1)), /answered: The forecast/, "earlier answers aren't asked again");
  const open = qs.filter((q) => q.status === "open");
  await call(`${base}/questions/${open[0]!.id}/skip`, "POST");
  await assert.rejects(call(`${base}/questions/${open[1]!.id}/answer`, "POST", { answer: " " }), /Write an answer/);

  // The next round is given the answer, as the designer's.
  await call(`${base}/rounds/${round.id}/next`, "POST", {});
  d = await until(url, 2);
  assert.match(await bundleOf(base, d.rounds[0]!.id), /<answers>[\s\S]*The designer answered: The forecast/);

  // Unpicking leaves nothing waiting.
  await call(`${base}/drafts/${d.rounds[0]!.drafts[0]!.id}/pick`, "POST");
  await waitFor(() => call<ScreenDetail>(url), (x) => x.rounds[0]!.asking === null && x.rounds[0]!.questions.length > 0);
  await call(`${base}/drafts/${d.rounds[0]!.drafts[0]!.id}/pick`, "POST");
  d = await call<ScreenDetail>(url);
  assert.equal(d.rounds[0]!.questions.filter((q) => q.status === "open").length, 0);
  void main;
});

test("tangents on a design: asked with its screenshot, shown on the design, kept as a note", async () => {
  const { base, url } = await screen();
  let d = await call<ScreenDetail>(url);
  const draft = d.rounds[0]!.drafts[2]!;
  await call(`${base}/tangents`, "POST", { target: { kind: "draft", id: draft.id }, moves: ["invert", "analogy"] });
  const asked = JSON.stringify(fake.requests.at(-1));
  assert.match(asked, /<target kind=\\"design\\"/);
  assert.match(asked, /image/, "the design's screenshot is sent");
  d = await call<ScreenDetail>(url);
  const tangents = d.rounds[0]!.drafts[2]!.tangents;
  assert.deepEqual(tangents.map((t) => t.move).sort(), ["analogy", "invert"]);
  const canvas = await call<{ tangents: unknown[] }>(`${base}/canvas`);
  assert.equal(canvas.tangents.length, 0, "the canvas doesn't list a design's tangents");
  const note = await call<Note>(`${base}/tangents/${tangents[0]!.id}/keep`, "POST", {});
  assert.deepEqual(note.fromTangent, { move: tangents[0]!.move, text: tangents[0]!.text });
});

test("handoff: choose screens and threads, the model drafts the brief, the designer edits, a coding agent gets a folder", async () => {
  const { base, url, main, screenId } = await screen();
  let d = await call<ScreenDetail>(url);
  await call(`${base}/drafts/${d.rounds[0]!.drafts[1]!.id}/pick`, "POST");
  await call(`${base}/drafts/${d.rounds[0]!.drafts[2]!.id}/reject`, "POST", { text: "Reads like a spreadsheet" });
  await call(`${base}/threads/${main.id}`, "PATCH", { statement: "Calm money: nothing is urgent" });
  await call(`${base}/threads/${main.id}/recipe`, "POST", { kind: "rule", polarity: "dont", text: "Never a table of numbers" });

  const candidates = await call<ExportCandidate[]>(`${base}/export/candidates`);
  const home = candidates.find((c) => c.screenId === screenId)!;
  assert.equal(home.defaultThreadId, main.id);
  assert.match(home.threads[0]!.builds!, /“Balance hidden behind a tap”, round 1/);
  await assert.rejects(call(`${base}/exports`, "POST", { items: [] }), /at least one/);

  const started = await call<ProjectExport>(`${base}/exports`, "POST", { items: [{ screenId, threadId: main.id }] });
  assert.equal(started.status, "writing");
  const ready = await waitFor(() => call<ProjectExport>(`${base}/exports/${started.id}`), (x) => x.status !== "writing");
  assert.equal(ready.status, "ready", ready.error ?? "");
  const s = ready.synthesis!;
  assert.ok(s.concept.cites.length > 0 && !s.concept.cites.includes("note:deadbeef00"), "only real sources are cited");
  assert.equal(s.strategy.length, 1, "empty principles are dropped");
  assert.equal(s.items[0]!.screenId, screenId);
  const sent = JSON.stringify(fake.requests.at(-1));
  assert.match(sent, /Reads like a spreadsheet/, "the designer's reasons are sent");
  assert.match(sent, /\(Designer\)/, "and marked as theirs");

  // The designer's edit makes that part theirs.
  const edited = await call<ProjectExport>(`${base}/exports/${started.id}`, "PATCH", {
    synthesis: { ...s, concept: { ...s.concept, text: "Money that speaks when you ask, and never before." } },
  });
  assert.equal(edited.synthesis!.concept.edited, true);
  assert.equal(edited.synthesis!.strategy[0]!.edited, false);
  assert.equal((await call<{ export: ProjectExport }>(`${base}/exports/latest`)).export.id, started.id);

  const res = await fetchRaw(`${base}/exports/${started.id}/download`);
  assert.equal(res.headers.get("content-type"), "application/zip");
  const zipped = Buffer.from(await res.arrayBuffer());
  const file = path.join(tmp, "handoff.zip");
  fs.writeFileSync(file, zipped);
  const { execFileSync } = await import("node:child_process");
  execFileSync("unzip", ["-tq", file]);
  const listing = execFileSync("unzip", ["-Z1", file], { encoding: "utf8" }).trim().split("\n");
  assert.match(listing[0]!, /flows-handoff\/AGENTS\.md$/, "the instructions come first");
  for (const want of ["BRIEF.md", "brief.json", "designs/01-home/design.html", "designs/01-home/design.png"]) {
    assert.ok(listing.some((n) => n.endsWith(want)), `has ${want}`);
  }
  const brief = execFileSync("unzip", ["-p", file, listing.find((n) => n.endsWith("BRIEF.md"))!], { encoding: "utf8" });
  assert.match(brief, /\*Designer\.\* Money that speaks when you ask/, "the edited concept is the designer's");
  assert.match(brief, /\*Model's synthesis\.\* One number leads/, "the unedited direction is the model's synthesis");
  assert.match(brief, /Don't: Never a table of numbers \*\(Designer\)\*/);
  assert.match(brief, /rejected C[^\n]*Reads like a spreadsheet/);
  assert.match(brief, /- \[ \] Home: doesn't: Never a table of numbers/);
  assert.match(brief, /DESIGN-SYSTEM\.md` exists/, "the craft bar is in the checks");
  assert.match(brief, /screenshotted every screen and state/);
  const agents = execFileSync("unzip", ["-p", file, listing[0]!], { encoding: "utf8" });
  fs.writeFileSync(path.join(os.tmpdir(), "fragment-AGENTS.md"), agents);
  for (const want of [/## Building it to its highest fidelity/, /### 1\. Make a visual system before any screen/, /DESIGN-SYSTEM\.md/, /Run the prototype at 390×844/, /### 3\. Make every interaction rich and real/, /Don't: Cream or off-white backgrounds/]) {
    assert.match(agents, want);
  }
  const json = JSON.parse(execFileSync("unzip", ["-p", file, listing.find((n) => n.endsWith("brief.json"))!], { encoding: "utf8" }));
  assert.equal(json.items[0].thread.goal, "Calm money: nothing is urgent");
  assert.equal(json.items[0].build.pickedBy, "designer");
});
