import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { LAYER_ORDER, planFrames, type Note, type Project, type Round, type ScreenDetail } from "../shared/types.js";
import { startFakeAnthropic, type FakeControls } from "./fake-anthropic.js";

let call: <T = any>(url: string, method?: string, body?: unknown) => Promise<T>;
let fetchRaw: (url: string, init?: RequestInit) => Response | Promise<Response>;
let cleanup: () => Promise<void>;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fragment-process-"));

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

async function until(url: string, ok: (d: ScreenDetail) => boolean) {
  for (let i = 0; i < 600; i++) {
    const d = await call<ScreenDetail>(url);
    if (ok(d)) return d;
    await new Promise((r) => setTimeout(r, 50));
  }
  const last = await call<ScreenDetail>(url);
  throw new Error(`Timed out: ${last.process?.status} ${last.process?.error ?? ""} ${last.rounds[0]?.stage} ${last.rounds[0]?.status} ${last.rounds[0]?.error ?? ""}`);
}

async function screenWithProcess() {
  const p = await call<Project>("/api/projects", "POST", { name: "Agents", device: "mobile" });
  const base = `/api/projects/${p.id}`;
  await call(base, "PATCH", { flow: "immediate" });
  const a = await call<Note>(`${base}/notes`, "POST", { text: "a trading day is a defined timeframe" });
  const b = await call<Note>(`${base}/notes`, "POST", { text: "data is constantly evolving" });
  const { screen } = await call<ScreenDetail>(`${base}/screens`, "POST", { name: "Dashboard", purpose: "p", includedNoteIds: [a.id, b.id], excludedNoteIds: [] });
  const url = `${base}/screens/${screen.id}`;
  await until(url, (d) => d.rounds[0]?.status === "done");
  await call(`${url}/processes`, "POST", {});
  const d = await until(url, (d) => d.process?.status === "ready");
  return { base, url, notes: [a, b], process: d.process! };
}

const turn = (base: string, id: string, body: object) => call(`${base}/processes/${id}/turn`, "POST", body);
const waiting = (d: ScreenDetail) => d.process?.status === "waiting" && d.rounds[0]?.status === "done";
const shown = (round: Round) => round.drafts.filter((d) => !d.dropped);
const labelOf = (round: Round, draftId: string) => round.interpretations.find((i) => i.id === round.drafts.find((d) => d.id === draftId)!.interpretationId)!.label;

test("ladder: the model picks the layers and their goals from the notes; parts belong to a layer or every layer", async () => {
  const { process, notes } = await screenWithProcess();
  assert.equal(process.concept.text, "A dashboard that tells one simple story about the trading day, through how its tickers move.");
  assert.equal(process.concept.cites[0]!.noteId, notes[0]!.id, "the concept says what in the notes it stands on");
  assert.deepEqual(process.goals.map((g) => g.text), ["One value leads, and the rest of the screen explains it.", "Change shows through motion in the tickers, not colour."], "empty goals are dropped");
  assert.equal(process.goals[1]!.cites[0]!.noteId, notes[1]!.id);
  assert.deepEqual(process.layers.map((l) => l.key), LAYER_ORDER, "every layer, in order, and nothing made up");
  assert.deepEqual(process.layers.filter((l) => l.included).map((l) => l.key), ["direction", "interaction", "ui", "states", "correctness"]);
  assert.equal(process.layers[0]!.goal, "Decide whether the dashboard explains a moment or shows the change.");
  assert.equal(process.layers[0]!.cites[0]!.noteId, notes[0]!.id);
  const by = (title: string) => process.parts.find((p) => p.title === title)!;
  assert.equal(by("A moment or a stream?").layer, "direction");
  assert.equal(by("Moment or stream").layer, "states", "a fork only means anything at States");
  assert.equal(by("No colour-only change").layer, null, "a gate for every layer");
  assert.equal(by("Feels calm").owner, "designer");
  assert.equal(by("Accessible contrast").included, false);
  assert.equal(planFrames(process.parts).length, 6);
});

test("ladder: the designer's layers and parts are theirs, and survive a revision", async () => {
  const { base, url, process } = await screenWithProcess();
  await call(`${base}/processes/${process.id}/layers/structure`, "PATCH", { included: true, goal: "Which number leads, and what waits." });
  await call(`${base}/processes/${process.id}/layers/correctness`, "PATCH", { included: false });
  await call(`${base}/processes/${process.id}/parts`, "POST", { kind: "gate", title: "One leading value", detail: "Fail without one.", layer: "structure" });
  await call(`${base}/processes/${process.id}`, "PATCH", { concept: "A calm ticker board for one day of trading." });
  await call(`${base}/processes/${process.id}/goals/${process.goals[0]!.id}`, "PATCH", { text: "The day's single theme leads." });
  await call(`${base}/processes/${process.id}/goals`, "POST", { text: "Nothing blinks." });
  await call(`${base}/processes/${process.id}/goals/${process.goals[1]!.id}`, "DELETE");
  await call(`${base}/processes/${process.id}/revise`, "POST", { instruction: "Add a gate" });
  const p = (await until(url, (d) => d.process?.status === "ready")).process!;
  assert.deepEqual([p.concept.text, p.concept.source], ["A calm ticker board for one day of trading.", "designer"], "the designer's concept survives");
  assert.deepEqual(p.goals.filter((g) => g.source === "designer").map((g) => g.text), ["The day's single theme leads.", "Nothing blinks."]);
  const brief = JSON.stringify(await (await fetchRaw(`${base}/processes/${process.id}/handoff`)).text());
  assert.match(brief, /## The concept\\n\\nA calm ticker board/);
  const structure = p.layers.find((l) => l.key === "structure")!;
  assert.deepEqual([structure.included, structure.goal, structure.source], [true, "Which number leads, and what waits.", "designer"]);
  assert.equal(p.layers.find((l) => l.key === "correctness")!.included, false, "a layer the designer turned off stays off");
  const mine = p.parts.find((x) => x.title === "One leading value")!;
  assert.deepEqual([mine.layer, mine.owner, mine.source], ["structure", "designer", "designer"]);
  assert.ok(p.parts.some((x) => x.title === "From the revision"));
  await assert.rejects(
    Promise.all(["direction", "interaction", "structure", "ui", "states"].map((k) => call(`${base}/processes/${process.id}/layers/${k}`, "PATCH", { included: false }))),
    /Keep at least one layer/,
  );
});

test("ladder: each candidate layer hardens 4 designs and shows the best 2; the designer builds layer on layer", async () => {
  const { base, url, process } = await screenWithProcess();
  const calm = process.parts.find((p) => p.title === "Feels calm")!;
  await turn(base, process.id, { action: "begin" });
  let d = await until(url, waiting);
  const direction = d.rounds[0]!;
  assert.equal(direction.stage, "Direction");
  assert.equal(direction.drafts.length, 4, "it draws 4");
  assert.equal(shown(direction).length, 2, "and shows the best 2");
  assert.deepEqual(shown(direction).map((x) => labelOf(direction, x.id)).sort(), ["Direction fresh 1", "Direction fresh 2"], "ranked by its critique");
  const best = shown(direction)[0]!;
  assert.equal(best.checks!.passes, 2, "revised once for what its critique found");
  assert.match(best.checks!.log[0]!, /Pass 1: found 1 thing to fix: The leading number is too small to lead/);
  assert.equal(best.checks!.coverage!.find((c) => c.concept === "Time as a organizing principle")!.status, "expressed");
  assert.deepEqual(best.checks!.unresolved, []);

  await assert.rejects(turn(base, process.id, { action: "next" }), /Pick the one to build on first/);
  await call(`${base}/drafts/${best.id}/pick`, "POST");
  await turn(base, process.id, { action: "next" });
  d = await until(url, waiting);
  const interaction = d.rounds[0]!;
  assert.equal(interaction.stage, "Interaction model");
  assert.equal(interaction.parentDraftId, best.id);
  const bundle = JSON.stringify(await call(`${base}/rounds/${interaction.id}/bundle`));
  assert.match(bundle, /<agent_process layer=\\"Interaction model\\">/);
  assert.match(bundle, /storyboards/);
  assert.doesNotMatch(bundle, /Direction fresh 3|Direction fresh 4/, "the designer never saw the dropped ones, so neither does the next round");

  await turn(base, process.id, { action: "again" });
  d = await until(url, waiting);
  assert.equal(d.rounds[0]!.stage, "Interaction model, round 2");
  assert.equal(d.rounds[0]!.parentDraftId, best.id, "with nothing new picked, it keeps building on the last pick");
  const flow = shown(d.rounds[0]!)[0]!;
  await call(`${base}/drafts/${flow.id}/pick`, "POST");
  await turn(base, process.id, { action: "next" });
  d = await until(url, waiting);
  assert.equal(d.rounds[0]!.stage, "UI", "Structure is off, so it's skipped");
  assert.equal(d.process!.layer, "ui");
  const ui = shown(d.rounds[0]!)[0]!;
  await call(`${base}/drafts/${ui.id}/judgements`, "PUT", { partId: calm.id, pass: true });
  await call(`${base}/drafts/${ui.id}/pick`, "POST");

  await turn(base, process.id, { action: "next" });
  d = await until(url, waiting);
  assert.equal(d.rounds[0]!.stage, "States · key frame");
  assert.equal(d.rounds[0]!.parentDraftId, ui.id);
  await turn(base, process.id, { action: "standard" });
  d = await until(url, waiting);
  const rest = d.rounds[0]!;
  assert.equal(rest.drafts.length, 5);
  await call(`${base}/drafts/${rest.drafts[0]!.id}/reject`, "POST", { text: "Too busy for the open" });
  await turn(base, process.id, { action: "send-back" });
  d = await until(url, waiting);
  assert.equal(d.rounds[0]!.stage, "States · rework");

  await turn(base, process.id, { action: "next" });
  d = await until(url, waiting);
  const correctness = d.rounds[0]!;
  assert.equal(correctness.stage, "Correctness");
  assert.equal(correctness.drafts.length, 6, "it goes over the latest version of every state");
  assert.ok(correctness.drafts.every((x) => !x.dropped), "nothing is dropped when correcting");
  await assert.rejects(turn(base, process.id, { action: "next" }), /last layer/);
  await turn(base, process.id, { action: "finish" });
  d = await until(url, (x) => x.process?.status === "done");
  assert.ok(d.process!.finding!.summary);
});

test("ladder: starting at a later layer builds on the designer's latest pick on the screen", async () => {
  const { base, url, process } = await screenWithProcess();
  const first = (await call<ScreenDetail>(url)).rounds[0]!;
  await call(`${base}/drafts/${first.drafts[2]!.id}/pick`, "POST");
  await turn(base, process.id, { action: "begin", layer: "ui" });
  const d = await until(url, waiting);
  assert.equal(d.rounds[0]!.stage, "UI");
  assert.equal(d.rounds[0]!.parentDraftId, first.drafts[2]!.id);
});

test("ladder: handed off layer by layer, with the stops for the designer", async () => {
  const { base, process } = await screenWithProcess();
  const brief = await (await fetchRaw(`${base}/processes/${process.id}/handoff`)).text();
  assert.match(brief, /### 1\. Direction\n\n\*\*Goal:\*\* Decide whether the dashboard explains a moment/);
  assert.match(brief, /show the designer the best 2/);
  assert.match(brief, /### 2\. Interaction model[\s\S]*storyboard/);
  assert.doesNotMatch(brief, /### \d\. Structure/, "a layer that's off isn't handed off");
  assert.match(brief, /Feels calm\.\*\*[\s\S]*\*\*Judged by the designer\.\*\*/);
  assert.match(brief, /## At every layer[\s\S]*No colour-only change/);
});
