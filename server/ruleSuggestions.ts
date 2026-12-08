import type Database from "better-sqlite3";
import { newId, now, projectDb } from "./db.js";
import { directionFor } from "./direction.js";
import { generate, prompt } from "./model.js";
import { addRecipeItem } from "./recipe.js";

/**
 * Patterns into rules. Direction expires; when the designer keeps saying the same thing (three times
 * or more, across their reactions, likes, dislikes and answers), Fragment offers to make it a rule,
 * which lives in the harness until removed. Accepting adds the rule; "not now" puts it away for good.
 */

type Row = Record<string, any>;
const MAX_NEW = 2;
const AT_LEAST = 3;

const SUGGESTIONS_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["suggestions"],
  properties: {
    suggestions: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["text", "polarity", "basedOn"],
        properties: {
          text: { type: "string" },
          polarity: { type: "string", enum: ["do", "dont"] },
          basedOn: { type: "array", items: { type: "string" } },
        },
      },
    },
  },
};

/** Two suggestions are the same if their words are, ignoring case and punctuation. */
const keyOf = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export interface RuleSuggestion { id: string; text: string; polarity: "do" | "dont" | null; count: number }

/** The suggestions waiting for an answer on this screen and thread. */
export function ruleSuggestionsFor(db: Database.Database, screenId: string, threadId: string | null): RuleSuggestion[] {
  return (db.prepare(`SELECT * FROM rule_suggestions WHERE screen_id=? AND thread_id IS ? AND status='suggested' ORDER BY created_at`).all(screenId, threadId) as Row[])
    .map((s) => ({ id: s.id, text: s.text, polarity: s.polarity === "dont" ? "dont" : s.polarity === "do" ? "do" : null, count: (JSON.parse(s.based_on) as string[]).length }));
}

/** Looks for direction the designer keeps repeating and suggests rules for it. Returns how many it added. */
export async function suggestRules(projectId: string, screenId: string, threadId: string | null): Promise<number> {
  const db = projectDb(projectId);
  const items = directionFor(db, screenId, threadId);
  if (items.length < AT_LEAST) return 0;
  const rules = threadId
    ? (db.prepare(`SELECT text, polarity FROM recipe_items WHERE thread_id=? AND kind='rule'`).all(threadId) as Row[])
    : [];
  const asked = db.prepare(`SELECT text, status FROM rule_suggestions WHERE screen_id=? AND thread_id IS ?`).all(screenId, threadId) as Row[];
  const known = new Set([...rules.map((r) => keyOf(r.text)), ...asked.map((a) => keyOf(a.text))]);
  const line = (d: (typeof items)[number]) =>
    `[${d.id}] ${d.kind === "context" ? d.said : `${d.kind}: ${d.said}`}${d.about ? ` (about: ${d.about})` : ""}`;
  const reply = await generate({
    step: "suggestRules",
    schema: SUGGESTIONS_SCHEMA,
    content: [{
      type: "text",
      text: [
        "<direction>", ...items.map(line), "</direction>",
        "<rules>", ...(rules.length ? rules.map((r) => `- ${r.polarity === "dont" ? "Don't: " : r.polarity === "do" ? "Do: " : ""}${r.text}`) : ["(none)"]), "</rules>",
        "<already_suggested>", ...(asked.length ? asked.map((a) => `- ${a.text} (${a.status})`) : ["(none)"]), "</already_suggested>",
        "", prompt("rule-suggestions", { atLeast: AT_LEAST, max: MAX_NEW }),
      ].join("\n"),
    }],
  });
  const ids = new Set(items.map((d) => d.id));
  let added = 0;
  for (const s of (JSON.parse(reply).suggestions as { text: string; polarity: string; basedOn: string[] }[]).slice(0, MAX_NEW)) {
    const text = String(s.text ?? "").trim().replace(/[.!]+$/, "").slice(0, 200);
    const basedOn = [...new Set((s.basedOn ?? []).filter((id) => ids.has(id)))];
    const key = keyOf(text);
    if (!text || basedOn.length < AT_LEAST || known.has(key)) continue;
    known.add(key);
    db.prepare(`INSERT INTO rule_suggestions (id, screen_id, thread_id, text, polarity, based_on, key, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'suggested', ?)`)
      .run(newId(), screenId, threadId, text, s.polarity === "dont" ? "dont" : "do", JSON.stringify(basedOn), key, now());
    added++;
  }
  return added;
}

/** Makes a suggestion a rule in the thread's harness. */
export function acceptRuleSuggestion(db: Database.Database, id: string): boolean {
  const s = db.prepare(`SELECT * FROM rule_suggestions WHERE id=? AND status='suggested'`).get(id) as Row | undefined;
  if (!s || !s.thread_id) return false;
  const count = (JSON.parse(s.based_on) as string[]).length;
  db.transaction(() => {
    addRecipeItem(db, s.thread_id, { kind: "rule", text: s.text, polarity: s.polarity, origin: `your direction, said ${count} times`, ref: `suggestion:${id}` });
    db.prepare(`UPDATE rule_suggestions SET status='accepted' WHERE id=?`).run(id);
  })();
  return true;
}

/** Puts a suggestion away; it isn't suggested again. */
export function dismissRuleSuggestion(db: Database.Database, id: string): boolean {
  return db.prepare(`UPDATE rule_suggestions SET status='dismissed' WHERE id=? AND status='suggested'`).run(id).changes > 0;
}
