import fs from "node:fs";
import path from "node:path";
import type Database from "better-sqlite3";
import type { DefaultsLibrary, GuideScope, RecipeItem, RecipeKind } from "../shared/types.js";
import { DATA_DIR, newId, now } from "./db.js";
import { threadFidelity } from "./threads.js";
import { isStructural } from "../shared/types.js";

/**
 * A thread's recipe: the standing instructions every round in it follows when making options.
 * It starts from Fragment's defaults (one exaggerated option, a list of clichés to avoid), and
 * the designer shapes it by promoting things from their rounds, rewriting, and removing.
 * The slot shapes fresh rounds of options; rules and guidance shape every round.
 */

type Row = Record<string, any>;

const KINDS: RecipeKind[] = ["slot", "rule", "guide"];

const DEFAULTS: { key: string; kind: RecipeKind; text: string; polarity: "do" | "dont" | null; scope?: GuideScope }[] = [
  { key: "exaggerated", kind: "slot", text: "One pushes the idea to an extreme you probably wouldn't ship, to show where it breaks.", polarity: null },
  { key: "cream", kind: "guide", text: "Cream or off-white backgrounds", polarity: "dont", scope: "visual" },
  { key: "serif-italic", kind: "guide", text: "Serif display headlines with one italic word", polarity: "dont", scope: "wireframe" },
  { key: "numbered", kind: "guide", text: "Numbered “01 / 02 / 03” labels", polarity: "dont", scope: "wireframe" },
  { key: "mono", kind: "guide", text: "Monospace labels", polarity: "dont", scope: "wireframe" },
  { key: "eyebrow", kind: "guide", text: "All-caps eyebrow labels", polarity: "dont", scope: "wireframe" },
  { key: "pills", kind: "guide", text: "Pill-shaped buttons", polarity: "dont", scope: "visual" },
  { key: "cards", kind: "guide", text: "Rows of identical rounded cards", polarity: "dont", scope: "wireframe" },
];

/**
 * Whether a style default is about visual design (colour, shape, surface, imagery, brand), which a
 * wireframe leaves alone, or about the wireframe itself. A first guess from its words; the designer can move it.
 */
export function guessScope(text: string): GuideScope {
  return /colou?r|background|shadow|gradient|pill|rounded|radius|corner|texture|brand|palette|illustrat|icon|photo|imagery|surface|border/i.test(text)
    ? "visual" : "wireframe";
}

const clip = (s: unknown, n: number) => (typeof s === "string" ? s.trim().slice(0, n) : "");

const toItem = (r: Row): RecipeItem => ({
  id: r.id, threadId: r.thread_id, kind: r.kind, text: r.text, polarity: r.polarity ?? null, screenId: r.screen_id ?? null,
  source: r.source, origin: r.origin ?? null, ref: r.ref ?? null, key: r.key ?? null,
  scope: r.kind === "guide" ? (r.scope === "visual" ? "visual" : "wireframe") : null,
});

/**
 * The defaults library: named sets of kinds of option, rules and style defaults, kept for the whole
 * app (every project) beside its settings. Fragment's own set is always there and can't be changed;
 * the designer saves any thread's approach as a set of their own, uses a set on a thread, and chooses
 * which set new threads start with.
 */
type SavedItem = { kind: RecipeKind; text: string; polarity: "do" | "dont" | null; scope?: GuideScope | null; key?: string | null };
type StoredSet = { id: string; name: string; items: SavedItem[]; savedAt: string };
type Library = { sets: StoredSet[]; startWith: string };
export const FRAGMENT_SET = "fragment";
const libraryFile = () => path.join(DATA_DIR, "defaults-library.json");
const SAVED_KINDS: RecipeKind[] = ["slot", "rule", "guide"];
const clean = (items: SavedItem[]) => (items ?? []).filter((i) => SAVED_KINDS.includes(i.kind) && typeof i.text === "string" && i.text.trim());

function readLibrary(): Library {
  try {
    const parsed = JSON.parse(fs.readFileSync(libraryFile(), "utf8")) as Partial<Library>;
    const sets = (parsed.sets ?? []).map((s) => ({ ...s, items: clean(s.items) }));
    const startWith = sets.some((s) => s.id === parsed.startWith) ? parsed.startWith! : FRAGMENT_SET;
    return { sets, startWith };
  } catch {
    // Before the library: a single saved set of "my defaults" becomes its first set, and what new threads start with.
    try {
      const old = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "my-defaults.json"), "utf8")) as { items?: SavedItem[]; savedAt?: string };
      const set = { id: newId(), name: "My defaults", items: clean(old.items ?? []), savedAt: old.savedAt ?? now() };
      const library = { sets: [set], startWith: set.id };
      writeLibrary(library);
      fs.rmSync(path.join(DATA_DIR, "my-defaults.json"), { force: true });
      return library;
    } catch {
      return { sets: [], startWith: FRAGMENT_SET };
    }
  }
}

function writeLibrary(library: Library) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(libraryFile(), JSON.stringify(library, null, 2));
}

const setItems = (id: string): SavedItem[] | null =>
  id === FRAGMENT_SET ? DEFAULTS : readLibrary().sets.find((s) => s.id === id)?.items ?? null;
const setName = (id: string | null) => (!id ? null : id === FRAGMENT_SET ? "Fragment’s defaults" : readLibrary().sets.find((s) => s.id === id)?.name ?? null);

/** Two items are the same default if they're the same kind and say the same thing (or share a key). */
const sameDefault = (a: { kind: string; text: string; key?: string | null; polarity?: string | null }, b: { kind: string; text: string; key?: string | null; polarity?: string | null }) =>
  (!!a.key && a.key === b.key) || (a.kind === b.kind && a.text.trim().toLowerCase() === b.text.trim().toLowerCase());

/** A thread's approach items that a set covers: kinds of option, rules and style defaults for every screen. */
const coveredItems = (db: Database.Database, threadId: string) =>
  listRecipe(db, threadId).filter((i) => SAVED_KINDS.includes(i.kind) && i.screenId === null);

/** The library, and where this thread stands in it: which set it's on, and whether it's been changed since. */
export function defaultsLibrary(db: Database.Database | null, threadId: string | null): DefaultsLibrary {
  const library = readLibrary();
  const sets = [
    { id: FRAGMENT_SET, name: "Fragment’s defaults", count: DEFAULTS.length, builtIn: true, savedAt: null },
    ...library.sets.map((s) => ({ id: s.id, name: s.name, count: s.items.length, builtIn: false, savedAt: s.savedAt })),
  ];
  let current: DefaultsLibrary["current"] = null;
  if (db && threadId) {
    const t = db.prepare(`SELECT defaults_set FROM threads WHERE id=?`).get(threadId) as Row | undefined;
    // A thread from before the library started from Fragment's set.
    const id = t?.defaults_set && setItems(t.defaults_set) ? t.defaults_set as string : FRAGMENT_SET;
    const want = setItems(id)!;
    const have = coveredItems(db, threadId);
    const same = (h: { kind: string; text: string; key?: string | null; polarity?: string | null }, w: SavedItem) =>
      sameDefault(h, w) && h.text.trim() === w.text.trim() && (h.polarity ?? null) === (w.polarity ?? null);
    // New or changed since the set: in the thread, but not as the set has it.
    const changedIds = have.filter((h) => !want.some((w) => same(h, w))).map((h) => h.id);
    // Removed: in the set, with nothing like it left in the thread.
    const removed = want.filter((w) => !have.some((h) => sameDefault(h, w))).length;
    current = { id, name: setName(id)!, edited: changedIds.length > 0 || removed > 0, changedIds, removed };
  }
  return { sets, startWith: library.startWith, current };
}

/** Saves a thread's kinds of option, rules and style defaults as a new set, or over one of the designer's sets. */
export function saveDefaultsSet(db: Database.Database, threadId: string, body: { name?: string; replaceId?: string }): string {
  const items: SavedItem[] = coveredItems(db, threadId).map((i) => ({ kind: i.kind, text: i.text, polarity: i.polarity, scope: i.scope, key: i.key }));
  const library = readLibrary();
  let id = body.replaceId;
  const existing = id ? library.sets.find((s) => s.id === id) : undefined;
  if (existing) {
    existing.items = items;
    existing.savedAt = now();
  } else {
    const name = clip(body.name, 80) || `Defaults ${library.sets.length + 1}`;
    id = newId();
    library.sets.push({ id, name, items, savedAt: now() });
  }
  writeLibrary(library);
  db.prepare(`UPDATE threads SET defaults_set=? WHERE id=?`).run(id, threadId);
  return id!;
}

export function renameDefaultsSet(id: string, name: string) {
  const library = readLibrary();
  const set = library.sets.find((s) => s.id === id);
  const clean = clip(name, 80);
  if (!set) throw new Error("That set is gone.");
  if (!clean) throw new Error("Give the set a name.");
  set.name = clean;
  writeLibrary(library);
}

export function deleteDefaultsSet(id: string) {
  const library = readLibrary();
  library.sets = library.sets.filter((s) => s.id !== id);
  if (library.startWith === id) library.startWith = FRAGMENT_SET;
  writeLibrary(library);
}

/** Which set new threads start with. */
export function startWithDefaultsSet(id: string) {
  if (!setItems(id)) throw new Error("That set is gone.");
  const library = readLibrary();
  library.startWith = id;
  writeLibrary(library);
}

/**
 * Uses a set on a thread: its kinds of option, rules and style defaults (for every screen) become the
 * set's. Returns what they were, so it can be undone. Screen-specific items stay.
 */
export function useDefaultsSet(db: Database.Database, threadId: string, id: string): SavedItem[] {
  const items = setItems(id);
  if (!items) throw new Error("That set is gone.");
  const before = coveredItems(db, threadId).map((i) => ({ kind: i.kind, text: i.text, polarity: i.polarity, scope: i.scope, key: i.key }));
  const prior = (db.prepare(`SELECT defaults_set FROM threads WHERE id=?`).get(threadId) as Row | undefined)?.defaults_set ?? null;
  replaceCovered(db, threadId, items, id === FRAGMENT_SET ? "default" : "mine", id);
  return Object.assign(before, { priorSet: prior }) as SavedItem[] & { priorSet: string | null };
}

/** Puts a thread's covered items back to a given list (Undo after using a set). */
export function restoreCovered(db: Database.Database, threadId: string, items: SavedItem[], setId: string | null) {
  replaceCovered(db, threadId, clean(items), "yours", setId);
}

function replaceCovered(db: Database.Database, threadId: string, items: SavedItem[], source: string, setId: string | null) {
  seed(db, threadId);
  db.transaction(() => {
    db.prepare(`DELETE FROM recipe_items WHERE thread_id=? AND screen_id IS NULL AND kind IN ('slot','rule','guide')`).run(threadId);
    items.forEach((d, i) => insert(db, threadId, { ...d, source: source === "yours" && d.key && DEFAULTS.some((x) => x.key === d.key) ? "default" : source, position: i }));
    db.prepare(`UPDATE threads SET defaults_set=? WHERE id=?`).run(setId, threadId);
  })();
}

/** A thread starts from the set new threads start with (Fragment's, unless the designer chose one of theirs); once. Removing items later doesn't bring them back. */
function seed(db: Database.Database, threadId: string) {
  const t = db.prepare(`SELECT recipe_seeded FROM threads WHERE id=?`).get(threadId) as Row | undefined;
  if (!t || t.recipe_seeded) return;
  const { startWith } = readLibrary();
  const items = setItems(startWith) ?? DEFAULTS;
  const from = setItems(startWith) ? startWith : FRAGMENT_SET;
  db.transaction(() => {
    items.forEach((d, i) => insert(db, threadId, { ...d, source: from === FRAGMENT_SET ? "default" : "mine", position: i }));
    db.prepare(`UPDATE threads SET recipe_seeded=1, defaults_set=? WHERE id=?`).run(from, threadId);
  })();
}

function insert(db: Database.Database, threadId: string, item: { kind: RecipeKind; text: string; polarity?: string | null; screenId?: string | null; source: string; origin?: string | null; ref?: string | null; key?: string | null; position?: number; scope?: GuideScope | null }) {
  const position = item.position ?? ((db.prepare(`SELECT COALESCE(MAX(position), 0) + 1 n FROM recipe_items WHERE thread_id=?`).get(threadId) as Row).n as number);
  const id = newId();
  db.prepare(
    `INSERT INTO recipe_items (id, thread_id, kind, text, polarity, screen_id, source, origin, ref, key, position, scope, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, threadId, item.kind, item.text, item.polarity ?? null, item.screenId ?? null, item.source, item.origin ?? null, item.ref ?? null, item.key ?? null, position,
    item.kind === "guide" ? (item.scope ?? guessScope(item.text)) : null, now());
  return id;
}

export function listRecipe(db: Database.Database, threadId: string): RecipeItem[] {
  seed(db, threadId);
  oneSlot(db, threadId);
  return (db.prepare(`SELECT * FROM recipe_items WHERE thread_id=? ORDER BY position, created_at`).all(threadId) as Row[]).map(toItem);
}

/**
 * A fresh round has one slot at most, so it can be checked: the option that fills it says so.
 * If a thread has more (from before the cap, or a set brought in), the latest stays.
 */
function oneSlot(db: Database.Database, threadId: string) {
  const slots = db.prepare(`SELECT id FROM recipe_items WHERE thread_id=? AND kind='slot' ORDER BY position DESC, created_at DESC`).all(threadId) as Row[];
  for (const extra of slots.slice(1)) db.prepare(`DELETE FROM recipe_items WHERE id=?`).run(extra.id);
}

/** The slot a fresh round of this screen fills, if the thread has one. */
export function slotFor(db: Database.Database, threadId: string | null, screenId: string): RecipeItem | null {
  return recipeFor(db, threadId, screenId).find((i) => i.kind === "slot") ?? null;
}

/** The items in force for one screen: those for every screen in the thread, and those for it. */
export function recipeFor(db: Database.Database, threadId: string | null, screenId: string): RecipeItem[] {
  if (!threadId) return [];
  return listRecipe(db, threadId).filter((i) => i.screenId === null || i.screenId === screenId);
}

/** Adds an item: written by the designer, or promoted from a round. A slot replaces the one already there. */
export function addRecipeItem(db: Database.Database, threadId: string, body: Partial<RecipeItem>): RecipeItem {
  if (!db.prepare(`SELECT 1 FROM threads WHERE id=?`).get(threadId)) throw new Error("Thread not found.");
  const kind = body.kind as RecipeKind;
  if (!KINDS.includes(kind)) throw new Error("Say what kind of item it is.");
  const text = clip(body.text, 400);
  if (!text) throw new Error("Write it first.");
  seed(db, threadId);
  if (body.ref && db.prepare(`SELECT 1 FROM recipe_items WHERE thread_id=? AND ref=?`).get(threadId, body.ref)) {
    throw new Error("That's already in the recipe.");
  }
  const screenId = typeof body.screenId === "string" ? body.screenId : null;
  const id = db.transaction(() => {
    // One slot at a time, so it can be checked: a new one takes the place of the last.
    if (kind === "slot") db.prepare(`DELETE FROM recipe_items WHERE thread_id=? AND kind='slot'`).run(threadId);
    return insert(db, threadId, {
      kind, text, screenId,
      scope: body.scope === "visual" || body.scope === "wireframe" ? body.scope : null,
      polarity: body.polarity === "do" || body.polarity === "dont" ? body.polarity : null,
      source: body.origin ? "promoted" : "yours", origin: clip(body.origin, 200) || null, ref: clip(body.ref, 200) || null,
    });
  })();
  return toItem(db.prepare(`SELECT * FROM recipe_items WHERE id=?`).get(id) as Row);
}

/** Rewrites an item (it becomes the designer's), flips do and don't, or changes where it applies. */
export function patchRecipeItem(db: Database.Database, id: string, body: { text?: string; polarity?: "do" | "dont" | null; screenId?: string | null; scope?: GuideScope }) {
  const row = db.prepare(`SELECT * FROM recipe_items WHERE id=?`).get(id) as Row | undefined;
  if (!row) throw new Error("That's no longer in the recipe.");
  if (typeof body.text === "string" && body.text.trim() && body.text.trim() !== row.text) {
    db.prepare(`UPDATE recipe_items SET text=?, source='yours' WHERE id=?`).run(clip(body.text, 400), id);
  }
  if ((body.scope === "visual" || body.scope === "wireframe") && row.kind === "guide") db.prepare(`UPDATE recipe_items SET scope=? WHERE id=?`).run(body.scope, id);
  if (body.polarity !== undefined) db.prepare(`UPDATE recipe_items SET polarity=? WHERE id=?`).run(body.polarity === "do" || body.polarity === "dont" ? body.polarity : null, id);
  if (body.screenId !== undefined) {
    const screenId = typeof body.screenId === "string" ? body.screenId : null;
    db.prepare(`UPDATE recipe_items SET screen_id=? WHERE id=?`).run(screenId, id);
  }
}

export function removeRecipeItem(db: Database.Database, id: string) {
  db.prepare(`DELETE FROM recipe_items WHERE id=?`).run(id);
}

/** Brings back any items of a set (Fragment's, by default) that aren't in the thread now. */
export function restoreDefaults(db: Database.Database, threadId: string, which: string = FRAGMENT_SET) {
  seed(db, threadId);
  const have = listRecipe(db, threadId).filter((i) => i.screenId === null);
  const set = setItems(which) ?? DEFAULTS;
  set.filter((d) => !have.some((h) => sameDefault(h, d)))
    .forEach((d) => insert(db, threadId, { ...d, source: which === FRAGMENT_SET ? "default" : "mine" }));
}


/** The recipe as the model reads it, at the top of every round's context. */
export function recipeBlock(db: Database.Database, threadId: string | null, screenId: string): string {
  const items = recipeFor(db, threadId, screenId);
  if (items.length === 0) return "";
  const slots = items.filter((i) => i.kind === "slot").slice(0, 1);
  const rules = items.filter((i) => i.kind === "rule");
  // A wireframe has no opinion on visual design, so defaults about it wait for whoever designs it next.
  const structural = isStructural(threadFidelity(db, threadId));
  const guide = items.filter((i) => i.kind === "guide" && !(structural && i.scope === "visual"));
  const polar = (i: RecipeItem) => (i.polarity === "do" ? "Do: " : i.polarity === "dont" ? "Don't: " : "");
  const lines = [
    "<recipe>",
    "How the designer wants options made in this thread. These are standing instructions, in their words where marked; follow them in every round.",
  ];
  if (slots.length) lines.push("", "For a fresh round of options (not variations of a pick):");
  for (const s of slots) lines.push(`- Slot${s.key === "exaggerated" ? " [exaggerated]" : ""}, exactly one option fills it: ${s.text}`);
  if (rules.length) lines.push("", "Rules every design follows:", ...rules.map((r) => `- ${polar(r)}${r.text}${r.source !== "default" ? " (the designer's)" : ""}`));
  if (guide.length) lines.push("", "Style defaults, which the notes override where they disagree:", ...guide.map((g) => `- ${polar(g)}${g.text}`));
  lines.push("</recipe>");
  return lines.join("\n");
}
