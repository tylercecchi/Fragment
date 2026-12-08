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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fragment-readings-"));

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

async function screenWithRound(name: string) {
  const p = await call<Project>("/api/projects", "POST", { name, device: "mobile" });
  const base = `/api/projects/${p.id}`;
  await call(base, "PATCH", { flow: "immediate" });
  const n = await call<Note>(`${base}/notes`, "POST", { text: "Show what is safe to spend" });
  const { screen } = await call<ScreenDetail>(`${base}/screens`, "POST", { name: "Home", purpose: "p", includedNoteIds: [n.id], excludedNoteIds: [] });
  const url = `${base}/screens/${screen.id}`;
  for (let i = 0; i < 400; i++) {
    const d = await call<ScreenDetail>(url);
    if (d.rounds.length && d.rounds.every((r) => r.status === "done")) return { base, url, d };
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("Timed out");
}

test("a reaction is read as calls on its design's context, shown beside it, and can be undone", async () => {
  const { base, url, d } = await screenWithRound("Readings");
  const draft = d.rounds[0]!.drafts[0]!;
  const posted = await call<{ id: string }>(`${base}/drafts/${draft.id}/comments`, "POST", { text: "I'd rather not lose the breakdown" });
  assert.ok(posted.id, "posting a reaction returns its id");

  const read = await call<{ made: number }>(`${base}/reactions/${posted.id}/read`, "POST");
  assert.equal(read.made, 1, "the invented id is dropped; the real piece is read");
  let now = await call<ScreenDetail>(url);
  const readings = now.rounds[0]!.drafts[0]!.readings;
  assert.equal(readings.length, 1);
  assert.equal(readings[0]!.reactionId, posted.id);
  assert.match(readings[0]!.label, /^Not worth it: gets /, "the first open piece is the trade-off, read as not worth it");
  assert.equal(now.rounds[0]!.drafts[0]!.tradeoffs[0]!.verdict, "not", "the trade-off is weighed");
  const item = now.direction.find((x) => x.id === readings[0]!.questionId)!;
  assert.equal(item.viaReaction, true, "Your direction says it came from a reaction");

  // Read again: what's already answered isn't offered, so the next open piece is read instead.
  assert.equal((await call<{ made: number }>(`${base}/reactions/${posted.id}/read`, "POST")).made, 1);

  // Undo: removing it clears the call from the design.
  await call(`${base}/direction/question/${readings[0]!.questionId}`, "DELETE");
  now = await call<ScreenDetail>(url);
  assert.equal(now.rounds[0]!.drafts[0]!.tradeoffs[0]!.verdict, null);
  assert.equal(now.rounds[0]!.drafts[0]!.readings.length, 1, "only the second reading is left");
});

test("likes and dislikes reach the next round in plain words", async () => {
  const { base, d } = await screenWithRound("Plain");
  const draft = d.rounds[0]!.drafts[0]!;
  await call(`${base}/drafts/${draft.id}/calls`, "POST", { ref: "change:0", about: "a change from 1A", claim: "Moved the total up", verdict: "no" });
  await call(`${base}/drafts/${draft.id}/calls`, "POST", { ref: "interaction:0", about: "what using “The amount” does", claim: "Tap to edit it in place", verdict: "yes" });
  // A trade-off: a thumb is a lean, the same choice made in Needs you is followed.
  await call(`${base}/drafts/${draft.id}/tradeoffs/0`, "POST", { verdict: "not", thumb: true });
  await call(`${base}/drafts/${d.rounds[0]!.drafts[1]!.id}/tradeoffs/0`, "POST", { verdict: "not" });
  // Draw the next round: it's the one sent these calls.
  await call(`${base}/drafts/${draft.id}/pick`, "POST");
  await call(`${base}/rounds/${d.rounds[0]!.id}/next`, "POST", {});
  const url = `${base}/screens/${d.screen.id}`;
  let next = d;
  for (let i = 0; i < 400; i++) {
    next = await call<ScreenDetail>(url);
    if (next.rounds.length >= 2 && next.rounds.every((r) => r.status === "done")) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  const bundle = JSON.stringify(await call(`${base}/rounds/${next.rounds[0]!.id}/bundle`));
  assert.match(bundle, /the designer didn't like this \(a change from 1A\): \\"Moved the total up\\"\. Lean away from it, unless this round's goal calls for it/);
  assert.match(bundle, /the designer didn't like this: A design favoured [^"]+\. Lean away from it/, "a trade-off thumb is a lean");
  assert.match(bundle, /The designer answered: Not worth it\. Don't give up/, "a trade-off weighed in Needs you is followed");
  assert.match(bundle, /the designer liked this \(what using “The amount” does\): \\"Tap to edit it in place\\"\. Lean toward keeping it/);
});

test("direction said three times is offered as a rule, which can be made a rule or put away", async () => {
  const { base, url, d } = await screenWithRound("Suggestions");
  const draft = d.rounds[0]!.drafts[0]!;
  const thread = d.rounds[0]!.threadId;
  for (const text of ["Too busy", "Less on the screen", "Keep it calm"]) await call(`${base}/drafts/${draft.id}/comments`, "POST", { text });

  const made = await call<{ added: number }>(`${base}/screens/${d.screen.id}/rule-suggestions?thread=${thread}`, "POST");
  assert.equal(made.added, 1, "the suggestion based on one item is dropped");
  let now = await call<ScreenDetail>(url);
  assert.equal(now.ruleSuggestions.length, 1);
  const sug = now.ruleSuggestions[0]!;
  assert.equal(sug.count, 3);
  assert.equal(sug.polarity, "do");

  // Asking again doesn't offer the same rule twice.
  assert.equal((await call<{ added: number }>(`${base}/screens/${d.screen.id}/rule-suggestions?thread=${thread}`, "POST")).added, 0);

  await call(`${base}/rule-suggestions/${sug.id}/accept`, "POST");
  now = await call<ScreenDetail>(url);
  assert.equal(now.ruleSuggestions.length, 0, "an accepted suggestion is gone");
  const recipe = await call<{ kind: string; ref: string | null; text: string }[]>(`${base}/threads/${thread}/recipe`);
  const rule = recipe.find((r) => r.ref === `suggestion:${sug.id}`);
  assert.ok(rule, "it's a rule in the thread's harness");
  assert.equal(rule!.kind, "rule");

  // A dismissed one goes away and isn't offered again.
  const db = (await import("../server/db.js")).projectDb(base.split("/").pop()!);
  db.prepare(`INSERT INTO rule_suggestions (id, screen_id, thread_id, text, polarity, based_on, key, status, created_at) VALUES ('s2', ?, ?, 'One idea per screen', 'do', '["a","b","c"]', 'one idea per screen', 'suggested', '2026-01-01')`).run(d.screen.id, thread);
  assert.equal((await call<ScreenDetail>(url)).ruleSuggestions.length, 1);
  await call(`${base}/rule-suggestions/s2/dismiss`, "POST");
  assert.equal((await call<ScreenDetail>(url)).ruleSuggestions.length, 0);
});

test("none close: a round is drawn again, keeping its question, steered away from its designs", async () => {
  const { base, url, d } = await screenWithRound("Again");
  const first = d.rounds[0]!;
  await call(`${base}/rounds/${first.id}/again`, "POST", { missing: "nothing feels like cash", sameQuestion: true });
  let now = d;
  for (let i = 0; i < 400; i++) {
    now = await call<ScreenDetail>(url);
    if (now.rounds.length >= 2 && now.rounds.every((r) => r.status === "done")) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  const again = now.rounds[0]!;
  assert.equal(again.trigger, "first");
  assert.deepEqual(again.noneClose, { round: first.number, missing: "nothing feels like cash" });
  assert.equal(again.axis, first.axis, "the same question carries over");
  assert.equal(again.goalSource, first.goalSource, "in whoever's words it was");
  const asked = fake.requests.map((r) => JSON.stringify(r)).filter((r) => r.includes("none of round 1's designs were close"));
  assert.ok(asked.length > 0, "the model is told none were close");
  assert.ok(asked.some((r) => r.includes(first.interpretations[0]!.label) && r.includes("nothing feels like cash")), "and which designs, and what's missing");
});

test("defaults library: Fragment's set, sets of your own, using one with undo, and what new threads start with", async () => {
  const { base, d } = await screenWithRound("Library");
  const thread = d.rounds[0]!.threadId;
  type Item = { id: string; kind: string; text: string; source: string; screenId: string | null };
  type Lib = { sets: { id: string; name: string; count: number; builtIn: boolean }[]; startWith: string; current: { id: string; name: string; edited: boolean; changedIds: string[]; removed: number } | null };
  const recipe = (t = thread) => call<Item[]>(`${base}/threads/${t}/recipe`);
  const lib = (t = thread) => call<Lib>(`${base}/defaults-library?thread=${t}`);

  const start = await recipe();
  let now = await lib();
  assert.deepEqual(now.sets.map((s) => s.name), ["Fragment’s defaults"]);
  assert.deepEqual(now.current, { id: "fragment", name: "Fragment’s defaults", edited: false, changedIds: [], removed: 0 }, "a thread starts on Fragment's set");

  // Change the thread: it's now edited from Fragment's.
  await call(`${base}/recipe/${start.find((i) => i.text.startsWith("Cream"))!.id}`, "DELETE");
  const added = await call<Item>(`${base}/threads/${thread}/recipe`, "POST", { kind: "rule", text: "Money is always in the user's currency", polarity: "do" });
  const edited = (await lib()).current!;
  assert.equal(edited.edited, true);
  assert.deepEqual(edited.changedIds, [added.id], "the new rule is marked");
  assert.equal(edited.removed, 1, "and the removed default counted");

  // Save it as a set of your own; the thread is now on it, unedited.
  now = await call<Lib>(`${base}/threads/${thread}/defaults-sets`, "POST", { name: "Calm fintech" });
  const calm = now.sets.find((s) => s.name === "Calm fintech")!;
  assert.equal(calm.count, start.length);
  assert.deepEqual(now.current, { id: calm.id, name: "Calm fintech", edited: false, changedIds: [], removed: 0 });

  // Use Fragment's on it, then undo.
  const used = await call<{ before: unknown[]; priorSet: string }>(`${base}/threads/${thread}/defaults-sets/fragment/use`, "POST");
  assert.ok((await recipe()).some((i) => i.text.startsWith("Cream")) && !(await recipe()).some((i) => i.kind === "rule"));
  assert.equal((await lib()).current!.id, "fragment");
  await call(`${base}/threads/${thread}/defaults-sets/undo`, "POST", { items: used.before, priorSet: used.priorSet });
  assert.ok((await recipe()).some((i) => i.kind === "rule"), "undo puts the rule back");
  assert.equal((await lib()).current!.id, calm.id);

  // New threads start with the chosen set.
  await call(`${base}/defaults-sets/${calm.id}/start-with`, "POST");
  const fresh = await call<{ id: string }>(`${base}/threads`, "POST", { screenId: d.screen.id, name: "Second", statement: "Another way" });
  const seeded = await recipe(fresh.id);
  assert.ok(seeded.some((i) => i.kind === "rule" && i.source === "mine"));
  assert.equal((await lib(fresh.id)).current!.id, calm.id);

  // Rename, then delete: new threads go back to Fragment's.
  now = await call<Lib>(`${base}/defaults-sets/${calm.id}`, "PATCH", { name: "Calm" });
  assert.ok(now.sets.some((s) => s.name === "Calm"));
  now = await call<Lib>(`${base}/defaults-sets/${calm.id}`, "DELETE");
  assert.equal(now.startWith, "fragment");
  const third = await call<{ id: string }>(`${base}/threads`, "POST", { screenId: d.screen.id, name: "Third", statement: "Yet another" });
  assert.ok((await recipe(third.id)).every((i) => i.source === "default"));
});

test("deleting a project moves it to the deleted folder, out of the list", async () => {
  const p = await call<Project>("/api/projects", "POST", { name: "To delete", device: "mobile" });
  assert.ok((await call<Project[]>("/api/projects")).some((x) => x.id === p.id));
  await call(`/api/projects/${p.id}`, "DELETE");
  assert.ok(!(await call<Project[]>("/api/projects")).some((x) => x.id === p.id), "gone from the list");
  const bin = path.join(tmp, "deleted");
  assert.ok(fs.readdirSync(bin).some((d) => d.startsWith(`${p.id}-`)), "kept in the deleted folder, recoverable");
  await assert.rejects(call(`/api/projects/${p.id}`, "DELETE"), /404/);
});
