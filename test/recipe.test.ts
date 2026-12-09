import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { Note, Project, RecipeItem, ScreenDetail, Thread } from "../shared/types.js";
import { startFakeAnthropic, type FakeControls } from "./fake-anthropic.js";

let call: <T = any>(url: string, method?: string, body?: unknown) => Promise<T>;
let fetchRaw: (url: string, init?: RequestInit) => Response | Promise<Response>;
let cleanup: () => Promise<void>;
let fake: FakeControls;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fragment-recipe-"));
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
  const p = await call<Project>("/api/projects", "POST", { name: "Recipe", device: "mobile" });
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

test("recipe: a thread starts from Fragment's defaults, and every round reads it", async () => {
  const { base, url, main } = await screen();
  const recipe = await call<RecipeItem[]>(`${base}/threads/${main.id}/recipe`);
  assert.equal(recipe.find((i) => i.kind === "slot")!.key, "exaggerated");
  assert.equal(recipe.filter((i) => i.kind === "guide").length, 7);
  const d = await call<ScreenDetail>(url);
  const bundle = await bundleOf(base, d.rounds[0]!.id);
  assert.match(bundle, /<recipe>/);
  assert.match(bundle, /Slot \[exaggerated\]/);
  // A new project draws wireframes, so defaults about visual design wait; those about the wireframe apply.
  assert.match(bundle, /Don't: Serif display headlines with one italic word/);
  assert.doesNotMatch(bundle, /Cream or off-white backgrounds/);
  assert.equal(d.rounds[0]!.interpretations.filter((i) => i.exaggerated).length, 1);
});

test("wireframes: drawn without visual design, each with its grid and interactions; Full draws everything", async () => {
  const { base, url, main } = await screen();
  assert.equal((await call<Project>(base)).fidelity, "wireframe", "new projects draw wireframes");
  const renders = () => fake.requests.filter((r) => !r.output_config?.format).map((r) => JSON.stringify(r));
  assert.ok(renders().some((r) => r.includes("Draw it as a high-fidelity wireframe")), "the drawing is asked for as a wireframe");

  const d = await call<ScreenDetail>(url);
  const draft = d.rounds[0]!.drafts[0]!;
  assert.equal(draft.grid, "4 columns, 16px margins, 12px gutters, 8px unit");
  assert.deepEqual(draft.interactions![0], { what: "The amount", does: "tap to edit it in place.", at: ["amount"] });
  assert.equal(draft.interactions!.length, 2, "lines not in the asked-for shape are dropped");
  const html = await (await fetchRaw(`${base}/drafts/${draft.id}/html`)).text();
  assert.doesNotMatch(html, /<grid>|<interactions>/, "they don't end up in the HTML");

  // Style defaults: Fragment's are sorted, a new one goes where its words suggest, and any can move.
  let recipe = await call<RecipeItem[]>(`${base}/threads/${main.id}/recipe`);
  assert.deepEqual(recipe.filter((i) => i.scope === "visual").map((i) => i.key).sort(), ["cream", "pills"]);
  const added = await call<RecipeItem>(`${base}/threads/${main.id}/recipe`, "POST", { kind: "guide", text: "Soft drop shadows", polarity: "dont" });
  assert.equal(added.scope, "visual");
  const typeOne = await call<RecipeItem>(`${base}/threads/${main.id}/recipe`, "POST", { kind: "guide", text: "Headlines longer than one line", polarity: "dont" });
  assert.equal(typeOne.scope, "wireframe");
  await call(`${base}/recipe/${typeOne.id}`, "PATCH", { scope: "visual" });
  recipe = await call<RecipeItem[]>(`${base}/threads/${main.id}/recipe`);
  assert.equal(recipe.find((i) => i.id === typeOne.id)!.scope, "visual");

  // Fidelity belongs to the thread: switching it draws that thread's next rounds in full.
  assert.equal(main.fidelity, "wireframe");
  await call(`${base}/threads/${main.id}`, "PATCH", { fidelity: "full" });
  await assert.rejects(call(`${base}/threads/${main.id}`, "PATCH", { fidelity: "sketch" }), /Unknown fidelity/);
  assert.equal((await call<Project>(base)).fidelity, "full", "the last choice becomes the default for new ones");
  const before = renders().length;
  await call(`${url}/start`, "POST", { threadId: main.id });
  const next = await until(url, 2);
  assert.ok(renders().slice(before).every((r) => !r.includes("Draw it as a high-fidelity wireframe")), "Full isn't asked for as a wireframe");
  const bundle = await bundleOf(base, next.rounds[0]!.id);
  assert.match(bundle, /Don't: Cream or off-white backgrounds/);
  assert.match(bundle, /Don't: Soft drop shadows/);
});

test("an outline mockup (stored as blueprint) is drawn in thin lines, and leaves visual design out like a wireframe", async () => {
  const renders = () => fake.requests.filter((r) => !r.output_config?.format).map((r) => JSON.stringify(r));
  const p = await call<Project>("/api/projects", "POST", { name: "Blueprint", device: "mobile" });
  const base = `/api/projects/${p.id}`;
  await call(base, "PATCH", { flow: "immediate" });
  const n = await call<Note>(`${base}/notes`, "POST", { text: "Holding the stack riffles notes off it" });
  const before = renders().length;
  const { screen: s } = await call<ScreenDetail>(`${base}/screens`, "POST", { name: "Amount", purpose: "p", includedNoteIds: [n.id], excludedNoteIds: [], fidelity: "blueprint" });
  const url = `${base}/screens/${s.id}`;
  const d = await until(url, 1);
  const [main] = await call<Thread[]>(`${base}/threads?screen=${s.id}`);
  assert.equal(main!.fidelity, "blueprint");
  assert.equal((await call<Project>(base)).fidelity, "blueprint", "it becomes the default for new threads");
  const asked = renders().slice(before);
  assert.ok(asked.length > 0 && asked.every((r) => r.includes("Draw it as an outline mockup")), "the drawing is asked for as a blueprint");
  assert.ok(asked.every((r) => !r.includes("Draw it as a high-fidelity wireframe")));
  const bundle = await bundleOf(base, d.rounds[0]!.id);
  assert.doesNotMatch(bundle, /Cream or off-white backgrounds/, "visual style defaults wait for whoever designs it next");
});

test("fidelity is chosen when a screen or thread starts; a branch keeps its parent's", async () => {
  const p = await call<Project>("/api/projects", "POST", { name: "Fidelity", device: "mobile" });
  const base = `/api/projects/${p.id}`;
  await call(base, "PATCH", { flow: "immediate" });
  const n = await call<Note>(`${base}/notes`, "POST", { text: "Show what is safe to spend" });
  const { screen: s } = await call<ScreenDetail>(`${base}/screens`, "POST", { name: "Home", purpose: "p", includedNoteIds: [n.id], excludedNoteIds: [], fidelity: "full" });
  const url = `${base}/screens/${s.id}`;
  const d = await until(url, 1);
  const [main] = await call<Thread[]>(`${base}/threads?screen=${s.id}`);
  assert.equal(main!.fidelity, "full", "the screen's first thread starts at the fidelity chosen");
  const before = fake.requests.length;
  const wire = await call<Thread>(`${base}/threads`, "POST", { screenId: s.id, statement: "Calm", fidelity: "wireframe" });
  assert.equal(wire.fidelity, "wireframe");
  await call(`${url}/start`, "POST", { threadId: wire.id });
  await until(`${url}?thread=${wire.id}`, 1);
  assert.ok(fake.requests.slice(before).some((r) => JSON.stringify(r).includes("high-fidelity wireframe")), "a wireframe thread draws wireframes");
  const branch = await call<Thread>(`${base}/threads`, "POST", { fromDraftId: d.rounds[0]!.drafts[0]!.id });
  assert.equal(branch.fidelity, "full", "a branch keeps its parent's fidelity unless told otherwise");

  // Switching mid-thread: the next round, built from a full pick, is asked to strip it to a wireframe.
  await until(`${url}?thread=${branch.id}`, 1);
  await call(`${base}/drafts/${d.rounds[0]!.drafts[1]!.id}/pick`, "POST");
  await call(`${base}/threads/${main!.id}`, "PATCH", { fidelity: "wireframe" });
  const mark = fake.requests.length;
  await call(`${base}/rounds/${d.rounds[0]!.id}/next`, "POST", {});
  await until(url, 2);
  const variations = fake.requests.slice(mark).filter((r) => !r.output_config?.format).map((r) => JSON.stringify(r));
  assert.ok(variations.length > 0 && variations.every((r) => r.includes("If the design you start from has visual design")), "variations convert to the thread's fidelity");
  assert.ok(fake.requests.slice(0, mark).some((r) => JSON.stringify(r).includes("Draw it at full fidelity")), "full rounds are told so");
});

test("recipe: promoting from rounds shapes the next ones; removing the exaggerated slot removes it; there is no standing axis", async () => {
  const { base, url, main, screenId } = await screen();
  let d = await call<ScreenDetail>(url);
  const round = d.rounds[0]!;
  const draft = round.drafts[1]!;
  await assert.rejects(call(`${base}/threads/${main.id}/recipe`, "POST", { kind: "axis", text: round.axis, screenId, ref: `axis:${round.id}`, origin: "Round 1 on Home" }), /what kind of item/);
  await call(`${base}/drafts/${draft.id}/reject`, "POST", { text: "Reads like a spreadsheet" });
  const reject = (await call<ScreenDetail>(url)).rounds[0]!.reactions.find((r) => r.kind === "reject")!;
  await call(`${base}/threads/${main.id}/recipe`, "POST", { kind: "rule", polarity: "dont", text: reject.text, ref: `rule:${reject.id}`, origin: "Your rejection of B, round 1 on Home" });
  await assert.rejects(call(`${base}/threads/${main.id}/recipe`, "POST", { kind: "rule", text: "again", ref: `rule:${reject.id}`, origin: "x" }), /already in the recipe/);

  let recipe = await call<RecipeItem[]>(`${base}/threads/${main.id}/recipe`);
  const rule = recipe.find((i) => i.kind === "rule")!;
  assert.deepEqual([rule.source, rule.polarity, rule.origin], ["promoted", "dont", "Your rejection of B, round 1 on Home"]);
  await call(`${base}/recipe/${rule.id}`, "PATCH", { text: "Never a table of numbers" });
  const slot = recipe.find((i) => i.key === "exaggerated")!;
  await call(`${base}/recipe/${slot.id}`, "DELETE");

  await call(`${url}/start`, "POST", { threadId: main.id });
  d = await until(url, 2);
  const fresh = d.rounds[0]!;
  assert.equal(fresh.interpretations.filter((i) => i.exaggerated).length, 0, "no exaggerated slot, no exaggerated option");
  const bundle = await bundleOf(base, fresh.id);
  assert.doesNotMatch(bundle, /The options differ on/);
  assert.match(bundle, /Don't: Never a table of numbers \(the designer's\)/);
  assert.doesNotMatch(bundle, /Slot \[exaggerated\]/);

  recipe = await call<RecipeItem[]>(`${base}/threads/${main.id}/recipe`);
  assert.equal(recipe.find((i) => i.kind === "rule")!.source, "yours", "rewritten, it's the designer's");
  await call(`${base}/threads/${main.id}/recipe/defaults`, "POST");
  assert.ok((await call<RecipeItem[]>(`${base}/threads/${main.id}/recipe`)).some((i) => i.key === "exaggerated"), "defaults can come back");
});

test("recipe: a branch makes options the way its parent did; other threads keep their own", async () => {
  const { base, url, main, screenId } = await screen();
  await call(`${base}/threads/${main.id}/recipe`, "POST", { kind: "slot", text: "One with no numbers at all" });
  const d = await call<ScreenDetail>(url);
  const branch = await call<Thread>(`${base}/threads`, "POST", { fromDraftId: d.rounds[0]!.drafts[0]!.id });
  const fresh = await call<Thread>(`${base}/threads`, "POST", { name: "Fresh", screenId });
  assert.ok((await call<RecipeItem[]>(`${base}/threads/${branch.id}/recipe`)).some((i) => i.text === "One with no numbers at all"));
  assert.ok(!(await call<RecipeItem[]>(`${base}/threads/${fresh.id}/recipe`)).some((i) => i.text === "One with no numbers at all"));
  await until(`${url}?thread=${branch.id}`, 1);
  await call(`${base}/threads/${branch.id}`, "DELETE");
  assert.ok(!(await call<Thread[]>(`${base}/threads?all=1`)).some((t) => t.id === branch.id), "a thread with a recipe deletes cleanly");
});

test("recipe: one slot at a time, and the option that fills it says so", async () => {
  const { base, url, main } = await screen();
  await call(`${base}/threads/${main.id}/recipe`, "POST", { kind: "slot", text: "One with no numbers at all" });
  const recipe = await call<RecipeItem[]>(`${base}/threads/${main.id}/recipe`);
  assert.deepEqual(recipe.filter((i) => i.kind === "slot").map((i) => i.text), ["One with no numbers at all"], "a new slot takes the last one's place");

  await call(`${url}/start`, "POST", { threadId: main.id });
  const fresh = (await until(url, 2)).rounds[0]!;
  const filling = fresh.interpretations.filter((i) => i.slot);
  assert.equal(filling.length, 1, "exactly one option fills it");
  assert.equal(filling[0]!.slot, "One with no numbers at all");
  assert.equal(fresh.interpretations.filter((i) => i.exaggerated).length, 0, "a slot of the designer's isn't the exaggerated one");
  assert.match(await bundleOf(base, fresh.id), /Slot, exactly one option fills it: One with no numbers at all/);

  // A reply where no option fills the slot is retried, then fails.
  const none = { axis: "x", understood: [], interpretations: [0, 1, 2, 3].map((n) => ({ label: `L${n}`, answer: "a", rationale: "r", noteIds: [], manifestationIds: [], fillsSlot: false })) };
  fake.interpretReplies.push(none, none);
  await call(`${url}/start`, "POST", { threadId: main.id });
  let failed = (await call<ScreenDetail>(url)).rounds[0]!;
  for (let i = 0; i < 400 && (failed.number !== 3 || failed.status !== "failed"); i++) {
    await new Promise((r) => setTimeout(r, 50));
    failed = (await call<ScreenDetail>(url)).rounds[0]!;
  }
  assert.equal(failed.status, "failed");
  assert.match(failed.error!, /0 options filling the slot instead of 1/);
});
