import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { ContextBundle, Note, NotePlan, Project, Round, ScreenDetail } from "../shared/types.js";
import { startFakeAnthropic, type FakeControls } from "./fake-anthropic.js";

let fake: FakeControls;
let call: <T = any>(url: string, method?: string, body?: unknown, headers?: Record<string, string>) => Promise<T>;
let fetchRaw: (url: string, init?: RequestInit) => Response | Promise<Response>;
let cleanup: () => Promise<void>;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fragment-test-"));

// A 1×1 PNG.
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
  call = async (url, method = "GET", body, headers = {}) => {
    const response = await app.request(url, {
      method,
      headers: { "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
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

async function settled(base: string, screenId: string, predicate: (r: Round) => boolean): Promise<ScreenDetail> {
  for (let i = 0; i < 300; i++) {
    const detail = await call<ScreenDetail>(`${base}/screens/${screenId}`);
    if (detail.rounds[0] && predicate(detail.rounds[0])) return detail;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("Round did not settle");
}

const isDone = (r: Round) => r.status === "done" || r.status === "failed";

async function project(flow: "review" | "immediate", device: "mobile" | "desktop" = "mobile") {
  const p = await call<Project>("/api/projects", "POST", { name: `Test ${flow}`, device });
  await call(`/api/projects/${p.id}`, "PATCH", { flow });
  return `/api/projects/${p.id}`;
}

const newNote = (base: string, text: string) => call<Note>(`${base}/notes`, "POST", { text });

test("first round: 4 labeled drafts from verbatim notes, excluded notes never sent", async () => {
  const base = await project("immediate");
  const quirky = "weekly,   not daily!!  (reassure, don't alarm)\n\nsecond line";
  const kept = await newNote(base, quirky);
  const secret = await newNote(base, "EXCLUDED-NOTE-MARKER");
  const attached = await newNote(base, "this reference feels calm");
  const upload = await fetchRaw(`${base}/notes/${attached.id}/attachments`, {
    method: "POST", headers: { "content-type": "image/png" }, body: PNG,
  });
  assert.equal(upload.status, 200);

  const detail = await call<ScreenDetail>(`${base}/screens`, "POST", {
    name: "Home", purpose: "The first thing you see",
    includedNoteIds: [kept.id, attached.id], excludedNoteIds: [secret.id],
  });
  const done = await settled(base, detail.screen.id, isDone);
  const round = done.rounds[0]!;

  assert.equal(round.status, "done");
  assert.equal(round.drafts.length, 4);
  assert.ok(round.drafts.every((d) => d.status === "ready"));
  assert.equal(round.interpretations.filter((i) => i.exaggerated).length, 1);
  assert.ok(round.axis);
  assert.ok(round.drawMs !== null);

  const bundle = await call<ContextBundle>(`${base}/rounds/${round.id}/bundle`);
  const bundleText = JSON.stringify(bundle);
  assert.ok(bundle.blocks.some((b) => b.kind === "text" && b.text.includes(quirky)), "note text is verbatim");
  assert.ok(bundle.blocks.some((b) => b.kind === "image"), "image goes with its note");
  assert.ok(!bundleText.includes("EXCLUDED-NOTE-MARKER"));

  const sinceRound = fake.requests.slice(-5);
  assert.ok(sinceRound.every((r) => !JSON.stringify(r).includes("EXCLUDED-NOTE-MARKER")), "excluded note never reaches the API");
  assert.ok(sinceRound.every((r) => r.model === "claude-opus-5-5" && r.fallbacks === "default"));
  assert.ok(JSON.stringify(sinceRound[0].messages).includes('"type":"image"'));
  assert.ok(String(fake.headers.at(-1)!["anthropic-beta"]).includes("server-side-fallback-2026-07-01"));
});

test("draft HTML is served locked down, stripped of code fences, and screenshotted", async () => {
  const base = await project("immediate");
  const note = await newNote(base, "calm");
  const { screen } = await call<ScreenDetail>(`${base}/screens`, "POST", {
    name: "Home", purpose: "p", includedNoteIds: [note.id], excludedNoteIds: [],
  });
  const done = await settled(base, screen.id, isDone);
  const draft = done.rounds[0]!.drafts[0]!;

  const response = await fetchRaw(draft.htmlUrl!);
  const csp = response.headers.get("content-security-policy") ?? "";
  assert.match(csp, /sandbox/);
  assert.match(csp, /default-src 'none'/);
  assert.match(await response.text(), /^<!doctype html>/);

  for (let i = 0; i < 200; i++) {
    const again = await call<ScreenDetail>(`${base}/screens/${screen.id}`);
    const url = again.rounds[0]!.drafts[0]!.screenshotUrl;
    if (url) {
      const png = await fetchRaw(url);
      assert.equal(png.status, 200);
      assert.equal(png.headers.get("content-type"), "image/png");
      return;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.fail("Screenshot never arrived");
});

test("next round: 3 variations carrying the pick, comments and parent draft", async () => {
  const base = await project("immediate");
  const note = await newNote(base, "calm");
  const { screen } = await call<ScreenDetail>(`${base}/screens`, "POST", {
    name: "Home", purpose: "p", includedNoteIds: [note.id], excludedNoteIds: [],
  });
  const first = (await settled(base, screen.id, isDone)).rounds[0]!;
  const picked = first.drafts[1]!;
  const other = first.drafts[2]!;

  await assert.rejects(call(`${base}/rounds/${first.id}/next`, "POST"), /Pick the closest/);

  await call(`${base}/drafts/${picked.id}/pick`, "POST");
  await call(`${base}/drafts/${picked.id}/comments`, "POST", { text: "love the sentence, too loud though" });
  await call(`${base}/drafts/${other.id}/comments`, "POST", { text: "the empty space here is right" });
  await call(`${base}/rounds/${first.id}/next`, "POST");

  const done = await settled(base, screen.id, (r) => r.number === 2 && isDone(r));
  const second = done.rounds[0]!;
  assert.deepEqual(done.rounds.map((r) => r.number), [2, 1], "newest first");
  assert.equal(second.parentDraftId, picked.id);
  assert.equal(second.drafts.length, 3);
  assert.equal(second.interpretations.filter((i) => i.exaggerated).length, 0);

  const bundle = JSON.stringify(await call(`${base}/rounds/${second.id}/bundle`));
  assert.ok(bundle.includes("love the sentence, too loud though"));
  assert.ok(bundle.includes("the empty space here is right"));
  assert.ok(bundle.includes("designer picked this as closest"));
  assert.ok(bundle.includes("<picked_draft"));
  assert.ok(bundle.includes("safe to spend"), "parent HTML is in context");
});

test("one pick per round: picking moves it, picking again clears it", async () => {
  const base = await project("immediate");
  const note = await newNote(base, "calm");
  const { screen } = await call<ScreenDetail>(`${base}/screens`, "POST", {
    name: "Home", purpose: "p", includedNoteIds: [note.id], excludedNoteIds: [],
  });
  const round = (await settled(base, screen.id, isDone)).rounds[0]!;
  const picks = async () =>
    (await call<ScreenDetail>(`${base}/screens/${screen.id}`)).rounds[0]!.reactions.filter((r) => r.kind === "pick");

  await call(`${base}/drafts/${round.drafts[0]!.id}/pick`, "POST");
  await call(`${base}/drafts/${round.drafts[1]!.id}/pick`, "POST");
  assert.deepEqual((await picks()).map((p) => p.draftId), [round.drafts[1]!.id]);
  await call(`${base}/drafts/${round.drafts[1]!.id}/pick`, "POST");
  assert.equal((await picks()).length, 0);
});

test("review flow waits, lets the designer drop and edit, and draws only what's kept", async () => {
  const base = await project("review");
  const note = await newNote(base, "calm");
  const renderCalls = () => fake.requests.filter((r) => !r.output_config?.format).length;
  const before = renderCalls();
  const { screen } = await call<ScreenDetail>(`${base}/screens`, "POST", {
    name: "Home", purpose: "p", includedNoteIds: [note.id], excludedNoteIds: [],
  });
  const reviewing = (await settled(base, screen.id, (r) => r.status === "review")).rounds[0]!;
  assert.equal(reviewing.drafts.length, 0);
  assert.equal(renderCalls(), before, "nothing draws before the designer asks");

  const [a, b] = reviewing.interpretations;
  await call(`${base}/interpretations/${a!.id}`, "PATCH", { status: "dismissed" });
  await call(`${base}/interpretations/${b!.id}`, "PATCH", { label: "My own words" });
  await call(`${base}/rounds/${reviewing.id}/draw`, "POST");

  const done = (await settled(base, screen.id, isDone)).rounds[0]!;
  assert.equal(done.drafts.length, 3);
  assert.ok(!done.drafts.some((d) => d.interpretationId === a!.id));
  const edited = done.interpretations.find((i) => i.id === b!.id)!;
  assert.equal(edited.label, "My own words");
  assert.equal(edited.source, "designer");
  assert.equal(done.interpretations.find((i) => i.id === a!.id)!.status, "dismissed");
  assert.ok(fake.requests.at(-1) && JSON.stringify(fake.requests.slice(-3)).includes("My own words"));
});

test("one failed draft leaves the others standing and can be redrawn", async () => {
  const base = await project("immediate");
  const note = await newNote(base, "calm");
  fake.failRenders = 1;
  const { screen } = await call<ScreenDetail>(`${base}/screens`, "POST", {
    name: "Home", purpose: "p", includedNoteIds: [note.id], excludedNoteIds: [],
  });
  const round = (await settled(base, screen.id, isDone)).rounds[0]!;
  const failed = round.drafts.filter((d) => d.status === "failed");
  assert.equal(failed.length, 1);
  assert.match(failed[0]!.error!, /400/);
  assert.equal(round.drafts.filter((d) => d.status === "ready").length, 3);

  await call(`${base}/drafts/${failed[0]!.id}/retry`, "POST");
  const again = (await settled(base, screen.id, (r) => r.status === "done" && r.drafts.every((d) => d.status === "ready"))).rounds[0]!;
  assert.equal(again.drafts.length, 4);
});

test("a malformed interpret reply retries once, then fails with a readable error", async () => {
  const base = await project("immediate");
  const note = await newNote(base, "calm");
  const three = { axis: "x", interpretations: [1, 2, 3].map((n) => ({ label: `L${n}`, rationale: "r", noteIds: [], exaggerated: n === 1 })) };
  fake.interpretReplies.push(three, three);
  const { screen } = await call<ScreenDetail>(`${base}/screens`, "POST", {
    name: "Home", purpose: "p", includedNoteIds: [note.id], excludedNoteIds: [],
  });
  const failed = (await settled(base, screen.id, isDone)).rounds[0]!;
  assert.equal(failed.status, "failed");
  assert.match(failed.error!, /3 interpretations instead of 4/);

  await call(`${base}/rounds/${failed.id}/retry`, "POST");
  const ok = (await settled(base, screen.id, (r) => r.status === "done")).rounds[0]!;
  assert.equal(ok.drafts.length, 4);
});

test("hallucinated note ids are dropped from an interpretation's sources", async () => {
  const base = await project("immediate");
  const note = await newNote(base, "calm");
  fake.interpretReplies.push({
    axis: "x",
    interpretations: [0, 1, 2, 3].map((n) => ({ label: `L${n}`, rationale: "r", noteIds: [note.id, "deadbeef00"], exaggerated: n === 0 })),
  });
  const { screen } = await call<ScreenDetail>(`${base}/screens`, "POST", {
    name: "Home", purpose: "p", includedNoteIds: [note.id], excludedNoteIds: [],
  });
  const round = (await settled(base, screen.id, isDone)).rounds[0]!;
  assert.deepEqual(round.interpretations[0]!.noteIds, [note.id]);
});

test("note plan comes from the model, and falls back to every note on failure", async () => {
  const base = await project("immediate");
  await newNote(base, "one");
  await newNote(base, "two");
  const plan = await call<NotePlan>(`${base}/screens/plan`, "POST", { name: "Home", purpose: "p" });
  assert.equal(plan.plannedNoteIds.length, 1);
  assert.equal(plan.fallbackReason, null);

  fake.failPlans = 1;
  const fallback = await call<NotePlan>(`${base}/screens/plan`, "POST", { name: "Home", purpose: "p" });
  assert.equal(fallback.plannedNoteIds.length, 2);
  assert.match(fallback.fallbackReason!, /Every note is listed instead/);
});

test("notes: edit, soft delete and restore", async () => {
  const base = await project("immediate");
  const note = await newNote(base, "first");
  await call(`${base}/notes/${note.id}`, "PATCH", { text: "second" });
  assert.equal((await call<Note[]>(`${base}/notes`))[0]!.text, "second");
  await call(`${base}/notes/${note.id}`, "DELETE");
  assert.equal((await call<Note[]>(`${base}/notes`)).length, 0);
  await call(`${base}/notes/${note.id}/restore`, "POST");
  assert.equal((await call<Note[]>(`${base}/notes`)).length, 1);
});

test("requests from other websites are refused, and bad ids and files are not served", async () => {
  await assert.rejects(call("/api/projects", "POST", { name: "x", device: "mobile" }, { origin: "https://evil.example" }), /403/);
  await call("/api/projects", "POST", { name: "ok", device: "mobile" }, { origin: "http://127.0.0.1:5173" });
  assert.equal((await fetchRaw("/api/projects/..%2F..%2Fetc/notes")).status, 404);
  const base = await project("immediate");
  assert.equal((await fetchRaw(`${base}/files/attachments/..%2Fproject.db`)).status, 404);
  const note = await newNote(base, "x");
  const svg = await fetchRaw(`${base}/notes/${note.id}/attachments`, {
    method: "POST", headers: { "content-type": "image/svg+xml" }, body: "<svg/>",
  });
  assert.equal(svg.status, 400);
});

test("sources: claims about the designer's input are checked, and unbacked ones move to the model's side", async () => {
  const base = await project("immediate");
  const note = await newNote(base, "Show what's safe to spend first");
  const { screen } = await call<ScreenDetail>(`${base}/screens`, "POST", {
    name: "Home", purpose: "p", includedNoteIds: [note.id], excludedNoteIds: [],
  });
  const round = (await settled(base, screen.id, isDone)).rounds[0]!;
  const sources = round.drafts[0]!.sources!;
  assert.equal(sources.fromYou.length, 1);
  assert.deepEqual(sources.fromYou[0]!.because, [{ kind: "note", noteId: note.id, text: "Show what's safe to spend first" }]);
  assert.deepEqual(sources.fromModel.map((m) => m.what), ["A green header", "A bottom tab bar"]);
  assert.match(sources.fromModel[0]!.why, /couldn't point to anything you wrote/);

  // The sources block never leaks into the HTML.
  const html = await (await fetchRaw(round.drafts[0]!.htmlUrl!)).text();
  assert.doesNotMatch(html, /<sources>|fromYou/);

  // A note edited later shows as it reads now; a deleted one says so.
  await call(`${base}/notes/${note.id}`, "DELETE");
  const after = (await call<ScreenDetail>(`${base}/screens/${screen.id}`)).rounds[0]!.drafts[0]!.sources!;
  assert.deepEqual(after.fromYou[0]!.because[0], { kind: "note", noteId: null, text: "A note you've since deleted" });
});
