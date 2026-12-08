import type Database from "better-sqlite3";
import type { GuideScope, RecipeItem, RecipeKind } from "../shared/types.js";
import { newId, now } from "./db.js";
import { threadFidelity } from "./threads.js";
import { isStructural } from "../shared/types.js";

/**
 * A thread's recipe: the standing instructions every round in it follows when making options.
 * It starts from Fragment's defaults (one exaggerated option, a list of clichés to avoid), and
 * the designer shapes it by promoting things from their rounds, rewriting, and removing.
 * The axis and slots shape fresh rounds of options; rules and guidance shape every round.
 */

type Row = Record<string, any>;

const KINDS: RecipeKind[] = ["axis", "slot", "rule", "guide"];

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

/** A thread starts from the defaults, once. Removing them later doesn't bring them back. */
function seed(db: Database.Database, threadId: string) {
  const t = db.prepare(`SELECT recipe_seeded FROM threads WHERE id=?`).get(threadId) as Row | undefined;
  if (!t || t.recipe_seeded) return;
  db.transaction(() => {
    DEFAULTS.forEach((d, i) => insert(db, threadId, { ...d, source: "default", position: i }));
    db.prepare(`UPDATE threads SET recipe_seeded=1 WHERE id=?`).run(threadId);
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
  return (db.prepare(`SELECT * FROM recipe_items WHERE thread_id=? ORDER BY position, created_at`).all(threadId) as Row[]).map(toItem);
}

/** The items in force for one screen: those for every screen in the thread, and those for it. */
export function recipeFor(db: Database.Database, threadId: string | null, screenId: string): RecipeItem[] {
  if (!threadId) return [];
  return listRecipe(db, threadId).filter((i) => i.screenId === null || i.screenId === screenId);
}

/** Adds an item: written by the designer, or promoted from a round. An axis replaces the one already in force there. */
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
    // One axis at a time for any screen: a new one takes the place of the last.
    if (kind === "axis") db.prepare(`DELETE FROM recipe_items WHERE thread_id=? AND kind='axis' AND screen_id IS ?`).run(threadId, screenId);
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
    if (row.kind === "axis") db.prepare(`DELETE FROM recipe_items WHERE thread_id=? AND kind='axis' AND screen_id IS ? AND id != ?`).run(row.thread_id, screenId, id);
    db.prepare(`UPDATE recipe_items SET screen_id=? WHERE id=?`).run(screenId, id);
  }
}

export function removeRecipeItem(db: Database.Database, id: string) {
  db.prepare(`DELETE FROM recipe_items WHERE id=?`).run(id);
}

/** Brings back any of Fragment's defaults the designer removed. */
export function restoreDefaults(db: Database.Database, threadId: string) {
  seed(db, threadId);
  const have = new Set((db.prepare(`SELECT key FROM recipe_items WHERE thread_id=? AND key IS NOT NULL`).all(threadId) as Row[]).map((r) => r.key));
  DEFAULTS.filter((d) => !have.has(d.key)).forEach((d) => insert(db, threadId, { ...d, source: "default" }));
}

/** Whether a fresh round should include an exaggerated option: the slot is still in the recipe. */
export function wantsExaggerated(db: Database.Database, threadId: string | null, screenId: string): boolean {
  if (!threadId) return true;
  return recipeFor(db, threadId, screenId).some((i) => i.kind === "slot" && i.key === "exaggerated");
}

/** The recipe as the model reads it, at the top of every round's context. */
export function recipeBlock(db: Database.Database, threadId: string | null, screenId: string): string {
  const items = recipeFor(db, threadId, screenId);
  if (items.length === 0) return "";
  const axis = items.find((i) => i.kind === "axis");
  const slots = items.filter((i) => i.kind === "slot");
  const rules = items.filter((i) => i.kind === "rule");
  // A wireframe has no opinion on visual design, so defaults about it wait for whoever designs it next.
  const structural = isStructural(threadFidelity(db, threadId));
  const guide = items.filter((i) => i.kind === "guide" && !(structural && i.scope === "visual"));
  const polar = (i: RecipeItem) => (i.polarity === "do" ? "Do: " : i.polarity === "dont" ? "Don't: " : "");
  const lines = [
    "<recipe>",
    "How the designer wants options made in this thread. These are standing instructions, in their words where marked; follow them in every round.",
  ];
  if (axis || slots.length) lines.push("", "For a fresh round of options (not variations of a pick):");
  if (axis) lines.push(`- The options differ on: ${axis.text}`);
  for (const s of slots) lines.push(`- Slot${s.key === "exaggerated" ? " [exaggerated]" : ""}: ${s.text}`);
  if (rules.length) lines.push("", "Rules every design follows:", ...rules.map((r) => `- ${polar(r)}${r.text}${r.source !== "default" ? " (the designer's)" : ""}`));
  if (guide.length) lines.push("", "Style defaults, which the notes override where they disagree:", ...guide.map((g) => `- ${polar(g)}${g.text}`));
  lines.push("</recipe>");
  return lines.join("\n");
}
