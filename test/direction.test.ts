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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fragment-direction-"));

before(async () => {
  fake = await startFakeAnthropic();
  process.env.ANTHROPIC_BASE_URL = fake.url;
  process.env.ANTHROPIC_API_KEY = "test-key";
  process.env.FRAGMENT_DATA_DIR = tmp;
  // Two rounds, so expiry can be seen without drawing many.
  process.env.FRAGMENT_DIRECTION_ROUNDS = "2";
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

test("direction reaches a set number of rounds, then expires unless renewed", async () => {
  const p = await call<Project>("/api/projects", "POST", { name: "Direction", device: "mobile" });
  const base = `/api/projects/${p.id}`;
  await call(base, "PATCH", { flow: "immediate" });
  const n = await call<Note>(`${base}/notes`, "POST", { text: "Show what is safe to spend" });
  const { screen } = await call<ScreenDetail>(`${base}/screens`, "POST", { name: "Home", purpose: "p", includedNoteIds: [n.id], excludedNoteIds: [] });
  const url = `${base}/screens/${screen.id}`;
  let d = await until(url, 1);
  const first = d.rounds[0]!;
  const draft = first.drafts[0]!;
  await call(`${base}/drafts/${draft.id}/comments`, "POST", { text: "The amount feels too small" });
  await call(`${base}/drafts/${draft.id}/tradeoffs/0`, "POST", { verdict: "not" });
  d = await call<ScreenDetail>(url);
  assert.equal(d.directionRounds, 2);
  const comment = d.direction.find((x) => x.kind === "comment")!;
  const trade = d.direction.find((x) => x.kind === "tradeoff")!;
  assert.deepEqual([comment.roundsLeft, comment.expired, comment.round, comment.letter], [2, false, 1, "One sentence, no number"]);
  assert.equal(trade.said, "Not worth it");
  assert.match(trade.about!, /^Gets one number/);
  assert.match(trade.rule, /^Don't give up the breakdown, a tap away for one number/);

  const draw = async (count: number) => {
    const latest = (await call<ScreenDetail>(url)).rounds[0]!;
    await call(`${base}/drafts/${latest.drafts[0]!.id}/pick`, "POST");
    await call(`${base}/rounds/${latest.id}/next`, "POST", {});
    return until(url, count);
  };
  const sent = async (roundIndex = 0) => JSON.stringify(await call(`${base}/rounds/${(await call<ScreenDetail>(url)).rounds[roundIndex]!.id}/bundle`));

  // Rounds 2 and 3 are sent it; then it has expired.
  d = await draw(2);
  assert.match(await sent(), /Designer's comment: The amount feels too small/);
  assert.equal(d.direction.find((x) => x.id === comment.id)!.roundsLeft, 1);
  d = await draw(3);
  assert.match(await sent(), /Designer's comment: The amount feels too small/);
  assert.match(await sent(), /Not worth it\. Don't give up/);
  const gone = d.direction.find((x) => x.id === comment.id)!;
  assert.deepEqual([gone.roundsLeft, gone.expired], [0, true]);
  assert.equal(d.direction.at(-1)!.expired, true, "expired direction is listed last");

  // Renewing the call keeps it going; the comment, not renewed, isn't sent to round 4.
  await call(`${base}/direction/question/${trade.id}/renew`, "POST");
  await assert.rejects(call(`${base}/direction/nope/${trade.id}/renew`, "POST"), /renewed/);
  d = await draw(4);
  const bundle = await sent();
  assert.doesNotMatch(bundle, /The amount feels too small/, "expired direction isn't sent");
  assert.match(bundle, /Not worth it\. Don't give up/, "renewed direction is");
  assert.match(bundle, /\[designer picked this as closest\]/, "picks stay in the history");

  // Removing it stops it now: it leaves the list, and the call is cleared from the design.
  await call(`${base}/direction/question/${trade.id}`, "DELETE");
  d = await call<ScreenDetail>(url);
  assert.ok(!d.direction.some((x) => x.id === trade.id), "removed direction leaves the list");
  const weighed = d.rounds.find((r) => r.id === first.id)!.drafts[0]!;
  assert.equal(weighed.tradeoffs[0]!.verdict, null, "the call is cleared from the design");
  await call(`${base}/direction/reaction/${comment.id}`, "DELETE");
  d = await call<ScreenDetail>(url);
  assert.ok(!d.direction.some((x) => x.id === comment.id));
  assert.ok(d.rounds.find((r) => r.id === first.id)!.reactions.some((r) => r.id === comment.id), "a removed comment stays on the design");
  await assert.rejects(call(`${base}/direction/question/${trade.id}`, "DELETE"), /gone/);
  await draw(5);
  assert.doesNotMatch(await sent(), /Not worth it\. Don't give up/, "removed direction isn't sent");
});

test("any piece of a design's context can be answered, and the answer steers as direction", async () => {
  const p = await call<Project>("/api/projects", "POST", { name: "Calls", device: "mobile" });
  const base = `/api/projects/${p.id}`;
  await call(base, "PATCH", { flow: "immediate" });
  const n = await call<Note>(`${base}/notes`, "POST", { text: "Show what is safe to spend" });
  const { screen } = await call<ScreenDetail>(`${base}/screens`, "POST", { name: "Home", purpose: "p", includedNoteIds: [n.id], excludedNoteIds: [] });
  const url = `${base}/screens/${screen.id}`;
  const d = await until(url, 1);
  const draft = d.rounds[0]!.drafts[0]!;
  const at = `${base}/drafts/${draft.id}/calls`;
  await call(at, "POST", { ref: "interaction:0", about: "what using “The amount” does", claim: "Tap to edit it in place.", verdict: "yes" });
  await call(at, "POST", { ref: "change:0", about: "a change from 1A", claim: "Moved the total up", verdict: "no", why: "Keep the total at the bottom" });
  await assert.rejects(call(at, "POST", { ref: "", about: "x", claim: "y", verdict: "yes" }), /which part/);

  let now = await call<ScreenDetail>(url);
  const calls = now.rounds[0]!.drafts[0]!.calls;
  assert.deepEqual(calls.map((c) => [c.ref, c.verdict, c.why]).sort(), [["change:0", "no", "Keep the total at the bottom"], ["interaction:0", "yes", null]]);
  const said = now.direction.filter((x) => x.kind === "context");
  assert.equal(said.length, 2);
  const undo = said.find((x) => x.about!.startsWith("A change from 1A"))!;
  assert.deepEqual([undo.said, undo.rule, undo.letter], ["Didn’t like: Keep the total at the bottom", "Keep the total at the bottom", "One sentence, no number"]);
  assert.equal(said.find((x) => x.about!.startsWith("What using"))!.rule, "Tap to edit it in place");

  // Changing a call replaces it; taking it back clears it.
  await call(at, "POST", { ref: "interaction:0", about: "what using “The amount” does", claim: "Tap to edit it in place", verdict: "no" });
  now = await call<ScreenDetail>(url);
  const flipped = now.direction.find((x) => x.kind === "context" && x.about!.startsWith("What using"))!;
  assert.deepEqual([flipped.said, flipped.ruleIsDont], ["Didn’t like", true]);
  assert.equal(now.direction.filter((x) => x.kind === "context").length, 2);

  // Removing it from direction clears it from the design too.
  await call(`${base}/direction/question/${undo.id}`, "DELETE");
  now = await call<ScreenDetail>(url);
  assert.deepEqual(now.rounds[0]!.drafts[0]!.calls.map((c) => c.ref), ["interaction:0"]);
  await call(at, "POST", { ref: "interaction:0", about: "x", claim: "y", verdict: null });
  now = await call<ScreenDetail>(url);
  assert.equal(now.rounds[0]!.drafts[0]!.calls.length, 0);
});
