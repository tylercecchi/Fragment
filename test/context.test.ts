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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fragment-context-"));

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

async function until(url: string, rounds: number) {
  for (let i = 0; i < 400; i++) {
    const d = await call<ScreenDetail>(url);
    if (d.rounds.length >= rounds && d.rounds.every((r) => r.status === "done")) return d;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("Timed out");
}

test("the agent gives context back, and the designer's answers to it go into the next round", async () => {
  const p = await call<Project>("/api/projects", "POST", { name: "Context", device: "mobile" });
  const base = `/api/projects/${p.id}`;
  await call(base, "PATCH", { flow: "immediate", goal: "One value leads; the rest explains it" });
  const n = await call<Note>(`${base}/notes`, "POST", { text: "Show what is safe to spend" });
  const { screen } = await call<ScreenDetail>(`${base}/screens`, "POST", { name: "Home", purpose: "p", includedNoteIds: [n.id], excludedNoteIds: [] });
  const url = `${base}/screens/${screen.id}`;
  let d = await until(url, 1);
  const round = d.rounds[0]!;

  // The round: what it took from the designer (empty readings dropped), and each option's answer to its question.
  assert.deepEqual(round.understood, [{ heard: "Show what is safe to spend", took: "You want one number that answers whether you can spend.", correction: null }]);
  assert.deepEqual(round.interpretations.map((i) => i.answer), ["One sentence, no number", "Balance hidden behind a tap", "The week drawn as a shape", "Nothing numeric at all"]);

  // Each design: its trade-offs, what it assumed (empty ones dropped), no changes in a fresh round, and where its goal shows.
  const draft = round.drafts[0]!;
  assert.deepEqual(draft.tradeoffs, [
    { favours: "one number that's enough to decide whether to spend", cost: "the breakdown, a tap away", verdict: null, against: null },
    { favours: "a calm first screen", cost: "recent activity below the fold", verdict: null, against: { round: 1, said: "Not worth it. Something." } },
  ], "a design names every trade-off it makes, and owns up to one the designer turned down");
  assert.deepEqual(draft.assumptions.map((a) => a.question), ["Should the amount update as soon as a payment clears?", "Does the week matter more than the month?"]);
  assert.equal(draft.assumptions[0]!.alternative, "Once a day", "each assumption offers the likely other choice");
  assert.equal(draft.assumptions[1]!.alternative, null);
  assert.deepEqual(draft.changes, [], "a fresh round has nothing to change from");
  // Where each piece shows: the parts it named, measured on the design. A label with no part shows nowhere.
  assert.equal(draft.interactions![0]!.what, "The amount", "the label is taken off the step's name");
  const amount = draft.marks["interaction:0"]![0]!;
  assert.ok(amount.width > 100 && amount.y >= 0 && amount.y < 200, `the step is marked where the labelled headline is (${JSON.stringify(amount)})`);
  assert.deepEqual(draft.marks["tradeoff:0"], draft.marks["interaction:0"], "a trade-off about the same part marks the same place");
  assert.ok(draft.marks["interaction:1"]![0]!.y >= 390, "the week is marked lower down");
  assert.equal(draft.marks["from-model:0"], undefined, "a label on nothing in the design marks nothing");

  // The designer settles an assumption and corrects a reading.
  await call(`${base}/drafts/${draft.id}/assumptions/0`, "POST", { answer: "yes" });
  await call(`${base}/drafts/${draft.id}/assumptions/1`, "POST", { answer: "The month, rent is monthly" });
  await assert.rejects(call(`${base}/drafts/${draft.id}/assumptions/5`, "POST", { answer: "x" }), /gone/);
  await call(`${base}/rounds/${round.id}/understood/0`, "POST", { correction: "I mean what's safe after bills, not a balance" });
  // The designer weighs the trade-offs, changes their mind on one, and takes another back.
  await call(`${base}/drafts/${draft.id}/tradeoffs/0`, "POST", { verdict: "worth" });
  await call(`${base}/drafts/${draft.id}/tradeoffs/0`, "POST", { verdict: "not" });
  await call(`${base}/drafts/${draft.id}/tradeoffs/1`, "POST", { verdict: "both" });
  await call(`${base}/drafts/${draft.id}/tradeoffs/1`, "POST", { verdict: null });
  await assert.rejects(call(`${base}/drafts/${draft.id}/tradeoffs/0`, "POST", { verdict: "maybe" }), /worth it/);
  // An assumption answered, then changed.
  await call(`${base}/drafts/${draft.id}/assumptions/0`, "POST", { answer: null });
  await call(`${base}/drafts/${draft.id}/assumptions/0`, "POST", { answer: "yes" });
  d = await call<ScreenDetail>(url);
  assert.equal(d.rounds[0]!.drafts[0]!.assumptions[1]!.answer, "The month, rent is monthly");
  assert.equal(d.rounds[0]!.understood[0]!.correction, "I mean what's safe after bills, not a balance");
  assert.deepEqual(d.rounds[0]!.drafts[0]!.tradeoffs.map((t) => t.verdict), ["not", null]);
  assert.equal(d.rounds[0]!.questions.length, 0, "context answers stay with what they answer, not in the round's question list");

  // The next round is sent them, in the designer's words, and says what changed from the pick.
  await call(`${base}/drafts/${draft.id}/pick`, "POST");
  await call(`${base}/rounds/${round.id}/next`, "POST", {});
  d = await until(url, 2);
  const bundle = JSON.stringify(await call(`${base}/rounds/${d.rounds[0]!.id}/bundle`));
  assert.match(bundle, /The designer answered: Yes: As soon as it clears/);
  assert.match(bundle, /The designer answered: The month, rent is monthly/);
  assert.match(bundle, /The designer answered: Not quite\. I mean what's safe after bills/);
  assert.match(bundle, /The designer answered: Not worth it\. Don't give up the breakdown, a tap away; get it back, even if that means less of one number/);
  assert.doesNotMatch(bundle, /Worth it\. Keep favouring/, "a changed call replaces the one before");
  assert.doesNotMatch(bundle, /Have both/, "a call taken back is gone");
  assert.equal(bundle.match(/Yes: As soon as it clears/g)?.length, 1, "a changed answer is sent once");
  assert.deepEqual(d.rounds[0]!.drafts[0]!.changes, ["The amount moved into the header", "The tab bar is gone"]);
});
