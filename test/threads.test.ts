import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { Note, Project, Round, ScreenDetail, Thread, ThreadComparison } from "../shared/types.js";
import { startFakeAnthropic, type FakeControls } from "./fake-anthropic.js";

let call: <T = any>(url: string, method?: string, body?: unknown) => Promise<T>;
let cleanup: () => Promise<void>;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fragment-threads-"));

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
  const p = await call<Project>("/api/projects", "POST", { name: "Threads", device: "mobile" });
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

test("threads: each screen starts with one of its own, and directions draw the screen separately", async () => {
  const base = await project();
  const shared = await note(base, "Show what is safe to spend");
  const onlyCalm = await note(base, "Nothing is ever urgent");
  const { screen } = await call<ScreenDetail>(`${base}/screens`, "POST", {
    name: "Home", purpose: "p", includedNoteIds: [shared.id, onlyCalm.id], excludedNoteIds: [],
  });
  const mainHome = await until(`${base}/screens/${screen.id}`, done(1));
  const [main] = await call<Thread[]>(`${base}/threads?screen=${screen.id}`);
  assert.deepEqual([main!.name, main!.screenId], ["Main", screen.id]);
  const { screen: other } = await call<ScreenDetail>(`${base}/screens`, "POST", { name: "Settings", purpose: "p", includedNoteIds: [shared.id], excludedNoteIds: [] });
  const [otherMain] = await call<Thread[]>(`${base}/threads?screen=${other.id}`);
  assert.notEqual(otherMain!.id, main!.id, "another screen has threads of its own");
  await assert.rejects(call(`${base}/threads`, "POST", { name: "Nowhere" }), /which screen/);

  const calm = await call<Thread>(`${base}/threads`, "POST", { name: "Calm money", statement: "The app speaks once a week.", screenId: screen.id });
  await call(`${base}/threads/${calm.id}/items`, "PUT", { kind: "note", id: onlyCalm.id, member: true });

  // Not drawn in the new thread yet; drawing there doesn't wait for Main.
  assert.equal((await call<ScreenDetail>(`${base}/screens/${screen.id}?thread=${calm.id}`)).rounds.length, 0);
  await call(`${base}/screens/${screen.id}/start`, "POST", { threadId: calm.id });
  const calmHome = await until(`${base}/screens/${screen.id}?thread=${calm.id}`, done(1));
  assert.equal(calmHome.rounds[0]!.number, 1, "rounds are numbered within the thread");
  assert.equal(calmHome.rounds[0]!.threadId, calm.id);

  const calmBundle = JSON.stringify(await call(`${base}/rounds/${calmHome.rounds[0]!.id}/bundle`));
  assert.ok(calmBundle.includes('<thread name=\\"Calm money\\">\\nThe app speaks once a week.'));
  assert.ok(calmBundle.includes("Nothing is ever urgent"));
  assert.ok(!calmBundle.includes("previous_rounds"), "Main's rounds are not this thread's history");

  // Main no longer sees the note tied to Calm money.
  await call(`${base}/drafts/${mainHome.rounds[0]!.drafts[0]!.id}/variations`, "POST");
  const mainNext = await until(`${base}/screens/${screen.id}`, done(2));
  const mainBundle = JSON.stringify(await call(`${base}/rounds/${mainNext.rounds[0]!.id}/bundle`));
  assert.ok(!mainBundle.includes("Nothing is ever urgent") && !mainBundle.includes("<thread"));
  assert.ok(mainBundle.includes("Show what is safe to spend") && mainBundle.includes("previous_rounds"));

  const compare = await call<ThreadComparison[]>(`${base}/screens/${screen.id}/compare`);
  assert.deepEqual(compare.map((c) => [c.thread.name, c.round?.number]), [["Main", 2], ["Calm money", 1]]);
});

test("threads: start one from a draft, rename, archive, and keep at least one", async () => {
  const base = await project();
  const n = await note(base, "calm");
  const { screen } = await call<ScreenDetail>(`${base}/screens`, "POST", { name: "Home", purpose: "p", includedNoteIds: [n.id], excludedNoteIds: [] });
  const home = await until(`${base}/screens/${screen.id}`, done(1));
  const draft = home.rounds[0]!.drafts[1]!;

  const branch = await call<Thread>(`${base}/threads`, "POST", { fromDraftId: draft.id });
  assert.equal(branch.name, "Main, from round 1", "a branch is named for where it came from");
  const branched = await until(`${base}/screens/${screen.id}?thread=${branch.id}`, done(1));
  assert.equal(branched.rounds[0]!.trigger, "pick");
  assert.equal(branched.rounds[0]!.parentDraftId, draft.id, "the new thread builds on the draft it came from");

  await call(`${base}/threads/${branch.id}`, "PATCH", { name: "Bare ledger", statement: "Numbers only." });
  assert.equal(branch.screenId, screen.id, "a branch belongs to the screen it came from");
  const [main] = await call<Thread[]>(`${base}/threads?screen=${screen.id}`);
  await call(`${base}/threads/${main!.id}`, "PATCH", { archived: true });
  assert.deepEqual((await call<Thread[]>(`${base}/threads?screen=${screen.id}`)).map((t) => t.name), ["Bare ledger"]);
  await assert.rejects(call(`${base}/threads/${branch.id}`, "PATCH", { archived: true }), /Keep at least one thread/);
  // With Main archived, a screen asked for without a thread opens in the live one.
  assert.equal((await call<ScreenDetail>(`${base}/screens/${screen.id}`)).rounds[0]!.threadId, branch.id);
});

test("bookmarks panel: a draft can be given to another screen as reference, and taken back", async () => {
  const base = await project();
  const n = await note(base, "One number leads the screen");
  const home = await call<ScreenDetail>(`${base}/screens`, "POST", { name: "Home", purpose: "Overview", includedNoteIds: [n.id], excludedNoteIds: [] });
  const drawn = await until(`${base}/screens/${home.screen.id}`, done(1));
  const draftId = drawn.rounds[0]!.drafts[0]!.id;
  const other = await call<ScreenDetail>(`${base}/screens`, "POST", { name: "Settings", purpose: "Preferences", includedNoteIds: [n.id], excludedNoteIds: [] });
  const otherId = other.screen.id;

  await call(`${base}/screens/${otherId}/references`, "PUT", { kind: "draft", id: draftId, member: true });
  await call(`${base}/screens/${otherId}/references`, "PUT", { kind: "draft", id: draftId, member: true });
  let list = await call<any[]>(`${base}/screens`);
  assert.deepEqual(list.find((s) => s.id === otherId).referenceDraftIds, [draftId], "added once, and the list shows it");
  const detail = await call<ScreenDetail>(`${base}/screens/${otherId}`);
  assert.deepEqual(detail.screen.referenceDraftIds, [draftId]);

  await call(`${base}/screens/${otherId}/references`, "PUT", { kind: "draft", id: "nope", member: true });
  list = await call<any[]>(`${base}/screens`);
  assert.deepEqual(list.find((s) => s.id === otherId).referenceDraftIds, [draftId], "unknown drafts are dropped");

  await call(`${base}/screens/${otherId}/references`, "PUT", { kind: "draft", id: draftId, member: false });
  list = await call<any[]>(`${base}/screens`);
  assert.deepEqual(list.find((s) => s.id === otherId).referenceDraftIds, []);
  await assert.rejects(call(`${base}/screens/${otherId}/references`, "PUT", { kind: "thing", id: draftId, member: true }), /400/);
});

test("redraw: a round records the notes it was sent, and a fresh round uses the new selection", async () => {
  const base = await project();
  const a = await note(base, "One number leads the screen");
  const b = await note(base, "Nothing is urgent");
  const { screen } = await call<ScreenDetail>(`${base}/screens`, "POST", { name: "Home", purpose: "Overview", includedNoteIds: [a.id], excludedNoteIds: [b.id] });
  let d = await until(`${base}/screens/${screen.id}`, done(1));
  assert.deepEqual(d.rounds[0]!.noteIds, [a.id]);
  assert.deepEqual(d.nextNoteIds, [a.id], "nothing changed yet");

  await call(`${base}/screens/${screen.id}`, "PATCH", { includedNoteIds: [b.id], excludedNoteIds: [a.id] });
  d = await call<ScreenDetail>(`${base}/screens/${screen.id}`);
  assert.deepEqual(d.nextNoteIds, [b.id]);
  assert.deepEqual(d.rounds[0]!.noteIds, [a.id], "earlier rounds keep what they were sent");

  await call(`${base}/screens/${screen.id}/start`, "POST", {});
  d = await until(`${base}/screens/${screen.id}`, done(2));
  assert.equal(d.rounds[0]!.number, 2);
  assert.equal(d.rounds[0]!.trigger, "first");
  assert.deepEqual(d.rounds[0]!.noteIds, [b.id]);
});

test("going back: continuing from an earlier draft folds the rounds in between, and the model is told", async () => {
  const base = await project();
  const n = await note(base, "calm");
  const { screen } = await call<ScreenDetail>(`${base}/screens`, "POST", { name: "Home", purpose: "p", includedNoteIds: [n.id], excludedNoteIds: [] });
  const url = `${base}/screens/${screen.id}`;
  let d = await until(url, done(1));
  const oneB = d.rounds[0]!.drafts[1]!;
  await call(`${base}/drafts/${oneB.id}/pick`, "POST");
  await call(`${base}/rounds/${d.rounds[0]!.id}/next`, "POST");
  d = await until(url, done(2));
  await call(`${base}/drafts/${d.rounds[0]!.drafts[0]!.id}/pick`, "POST");
  await call(`${base}/rounds/${d.rounds[0]!.id}/next`, "POST");
  d = await until(url, done(3));
  assert.ok(d.rounds.every((r) => r.wentPastTo === null), "a straight line goes past nothing");

  // Back to round 1's C, past rounds 2 and 3.
  const oneC = d.rounds.find((r) => r.number === 1)!.drafts[2]!;
  await call(`${base}/drafts/${oneC.id}/variations`, "POST");
  d = await until(url, done(4));
  const by = (num: number) => d.rounds.find((r) => r.number === num)!;
  assert.equal(by(2).wentPastTo, "“The week drawn as a shape”, round 1");
  assert.equal(by(3).wentPastTo, "“The week drawn as a shape”, round 1");
  assert.equal(by(1).wentPastTo, null);
  assert.equal(by(4).wentPastTo, null);
  const bundle = JSON.stringify(await call(`${base}/rounds/${by(4).id}/bundle`));
  assert.match(bundle, /The designer went back past this round, to draft C of round 1/);

  // Picking up a gone-past round again puts it back on the line.
  await call(`${base}/drafts/${by(3).drafts[0]!.id}/variations`, "POST");
  d = await until(url, done(5));
  assert.equal(by(2).wentPastTo, null);
  assert.equal(by(3).wentPastTo, null);
  assert.equal(by(4).wentPastTo, "“One sentence, no number”, round 3");
});

test("branching carries the thread's direction and notes; setting aside tells other threads why", async () => {
  const base = await project();
  const shared = await note(base, "money");
  const tied = await note(base, "streaks and badges");
  const { screen } = await call<ScreenDetail>(`${base}/screens`, "POST", { name: "Home", purpose: "p", includedNoteIds: [shared.id, tied.id], excludedNoteIds: [] });
  await until(`${base}/screens/${screen.id}`, done(1));
  const [main] = await call<Thread[]>(`${base}/threads?screen=${screen.id}`);
  await call(`${base}/threads/${main!.id}`, "PATCH", { name: "Playful", statement: "Saving as a game." });
  const other = await call<Thread>(`${base}/threads`, "POST", { name: "Plain", screenId: screen.id });
  await call(`${base}/threads/${main!.id}/items`, "PUT", { kind: "note", id: tied.id, member: true });
  await call(`${base}/screens/${screen.id}/start`, "POST", { threadId: main!.id });
  const home = await until(`${base}/screens/${screen.id}?thread=${main!.id}`, done(2));

  const branch = await call<Thread>(`${base}/threads`, "POST", { fromDraftId: home.rounds[0]!.drafts[0]!.id });
  assert.equal(branch.statement, "Saving as a game.");
  assert.deepEqual(branch.noteIds, [tied.id], "notes tied to the old thread come along");
  const branched = await until(`${base}/screens/${screen.id}?thread=${branch.id}`, done(1));
  assert.ok(branched.rounds[0]!.noteIds.includes(tied.id));

  // Set aside with a reason: kept, listed, and told to the others in the designer's words.
  await call(`${base}/threads/${main!.id}`, "PATCH", { archived: true, reason: "Streaks made saving feel like a chore." });
  const all = await call<Thread[]>(`${base}/threads?all=1`);
  assert.equal(all.find((t) => t.id === main!.id)!.setAsideReason, "Streaks made saving feel like a chore.");
  await call(`${base}/screens/${screen.id}/start`, "POST", { threadId: other.id });
  const plain = await until(`${base}/screens/${screen.id}?thread=${other.id}`, done(1));
  const told = JSON.stringify(await call(`${base}/rounds/${plain.rounds[0]!.id}/bundle`));
  assert.match(told, /<set_aside>/);
  assert.match(told, /Why the designer set it aside: Streaks made saving feel like a chore\./);
  assert.match(told, /The direction: Saving as a game\./);

  // Picked back up, the others stop being told, and the reason is kept for the designer.
  await call(`${base}/threads/${main!.id}`, "PATCH", { archived: false });
  await call(`${base}/screens/${screen.id}/start`, "POST", { threadId: other.id });
  const again = await until(`${base}/screens/${screen.id}?thread=${other.id}`, done(2));
  assert.doesNotMatch(JSON.stringify(await call(`${base}/rounds/${again.rounds[0]!.id}/bundle`)), /<set_aside>/);
  assert.equal((await call<Thread[]>(`${base}/threads?screen=${screen.id}`)).find((t) => t.id === main!.id)!.setAsideReason, "Streaks made saving feel like a chore.");

  // Set aside without a reason: nobody is told.
  await call(`${base}/threads/${branch.id}`, "PATCH", { archived: true });
  await call(`${base}/screens/${screen.id}/start`, "POST", { threadId: other.id });
  const third = await until(`${base}/screens/${screen.id}?thread=${other.id}`, done(3));
  assert.doesNotMatch(JSON.stringify(await call(`${base}/rounds/${third.rounds[0]!.id}/bundle`)), /<set_aside>/);
});

test("deleting a thread takes what was drawn in it, keeps the notes, and lets go of anything pointing in", async () => {
  const base = await project();
  const n = await note(base, "calm");
  const tied = await note(base, "only in the doomed thread");
  const { screen } = await call<ScreenDetail>(`${base}/screens`, "POST", { name: "Home", purpose: "p", includedNoteIds: [n.id, tied.id], excludedNoteIds: [] });
  await until(`${base}/screens/${screen.id}`, done(1));
  const doomed = await call<Thread>(`${base}/threads`, "POST", { name: "Doomed", screenId: screen.id });
  await call(`${base}/threads/${doomed.id}/items`, "PUT", { kind: "note", id: tied.id, member: true });
  await call(`${base}/screens/${screen.id}/start`, "POST", { threadId: doomed.id });
  const there = await until(`${base}/screens/${screen.id}?thread=${doomed.id}`, done(1));
  const draft = there.rounds[0]!.drafts[0]!;
  await call(`${base}/drafts/${draft.id}/bookmark`, "POST");
  const other = await call<ScreenDetail>(`${base}/screens`, "POST", { name: "Other", purpose: "p", includedNoteIds: [n.id], excludedNoteIds: [] });
  await call(`${base}/screens/${other.screen.id}/references`, "PUT", { kind: "draft", id: draft.id, member: true });

  const left = await call<Thread[]>(`${base}/threads/${doomed.id}`, "DELETE");
  assert.deepEqual(left.map((t) => t.name), ["Main"]);
  assert.ok(!(await call<Thread[]>(`${base}/threads?all=1`)).some((t) => t.id === doomed.id));
  assert.ok(!(await call<any[]>(`${base}/bookmarks`)).some((b) => b.draftId === draft.id || b.draft?.id === draft.id), "its bookmarks go with it");
  const screens = await call<any[]>(`${base}/screens`);
  assert.deepEqual(screens.find((s) => s.id === other.screen.id).referenceDraftIds, [], "other screens let go of it");
  const notes = await call<{ id: string }[]>(`${base}/notes`);
  assert.ok(notes.some((x) => x.id === tied.id), "notes stay on the canvas");
  await until(`${base}/screens/${other.screen.id}`, done(1));
  await assert.rejects(call(`${base}/threads/${left[0]!.id}`, "DELETE"), /Keep at least one thread/);
  // Main still draws, with the once-tied note now shared again.
  assert.equal((await call<ScreenDetail>(`${base}/screens/${screen.id}`)).rounds.length, 1);
});
