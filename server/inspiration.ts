import type Database from "better-sqlite3";
import path from "node:path";
import { ASPECT_CATEGORIES, type Aspect, type AspectCategory, type Breakdown, type Region } from "../shared/types.js";
import { toContent } from "./context.js";
import { newId, now, projectDb } from "./db.js";
import { GenerationError, generate, prompt } from "./model.js";

/**
 * Inspiration images. The designer adds one; the model says what it is, what it's for, and
 * what it's doing, aspect by aspect, each tied to an area of the image. The designer keeps
 * the aspects worth working with, and each becomes a note. Nothing else reaches drafts.
 */

type Row = Record<string, any>;

const CATEGORIES = Object.keys(ASPECT_CATEGORIES) as AspectCategory[];

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["of", "for", "aspects"],
  properties: {
    of: { type: "string" },
    for: { type: "string" },
    aspects: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["category", "text", "region"],
        properties: {
          category: { type: "string", enum: CATEGORIES },
          text: { type: "string" },
          region: {
            type: "object",
            additionalProperties: false,
            required: ["x", "y", "width", "height"],
            properties: { x: { type: "number" }, y: { type: "number" }, width: { type: "number" }, height: { type: "number" } },
          },
        },
      },
    },
  },
};

const clamp = (n: number) => Math.min(1, Math.max(0, Number.isFinite(n) ? n : 0));

/** A region inside the image, or none if the model's box makes no sense. */
export function cleanRegion(r: Partial<Region> | null | undefined): Region | null {
  if (!r) return null;
  const x = clamp(Number(r.x));
  const y = clamp(Number(r.y));
  const width = Math.min(clamp(Number(r.width)), 1 - x);
  const height = Math.min(clamp(Number(r.height)), 1 - y);
  return width >= 0.02 && height >= 0.02 ? { x, y, width, height } : null;
}

export const toAspect = (r: Row): Aspect => ({
  id: r.id,
  category: r.category,
  text: r.text,
  region: r.region ? JSON.parse(r.region) : null,
  status: r.status,
  noteId: r.note_id,
});

export function getBreakdown(db: Database.Database, noteId: string): Breakdown | null {
  const b = db.prepare(`SELECT * FROM breakdowns WHERE note_id=?`).get(noteId) as Row | undefined;
  if (!b) return null;
  const aspects = (db.prepare(`SELECT * FROM aspects WHERE inspiration_id=? AND status != 'dismissed' ORDER BY created_at, rowid`).all(noteId) as Row[]).map(toAspect);
  return { of: b.subject, for: b.purpose, edited: !!b.edited, aspects };
}

/** Breaks an inspiration down. Asked again, it adds aspects it hasn't offered yet. */
export async function breakDown(projectId: string, noteId: string): Promise<void> {
  const db = projectDb(projectId);
  const note = db.prepare(`SELECT * FROM notes WHERE id=? AND deleted_at IS NULL AND kind='inspiration'`).get(noteId) as Row | undefined;
  if (!note) throw new GenerationError("That inspiration is no longer on the canvas.");
  const image = db.prepare(`SELECT * FROM attachments WHERE note_id=? ORDER BY created_at LIMIT 1`).get(noteId) as Row | undefined;
  if (!image) throw new GenerationError("Add an image to break down first.");

  const existing = db.prepare(`SELECT * FROM breakdowns WHERE note_id=?`).get(noteId) as Row | undefined;
  const earlier = (db.prepare(`SELECT category, text, status FROM aspects WHERE inspiration_id=? ORDER BY created_at`).all(noteId) as Row[])
    .map((a) => `- (${a.status === "suggested" ? "offered" : a.status}) ${a.category}: ${a.text}`);
  const known = existing?.edited
    ? `<designer_reading>\nThe designer says it is: ${existing.subject}\nAnd that it's for: ${existing.purpose}\n</designer_reading>`
    : "";

  const reply = await generate({
    step: "breakdown",
    schema: SCHEMA,
    content: [
      ...toContent(projectId, [{ kind: "image", file: path.join("attachments", image.file), mediaType: image.media_type }]),
      {
        type: "text",
        text: [
          note.text.trim() ? `<drawn_to>\n${note.text.trim()}\n</drawn_to>` : "",
          known,
          `<earlier>\n${earlier.join("\n") || "(none)"}\n</earlier>`,
          prompt("breakdown"),
        ].filter(Boolean).join("\n\n"),
      },
    ],
  });

  const parsed = JSON.parse(reply) as { of: string; for: string; aspects: { category: AspectCategory; text: string; region: Region }[] };
  const seen = new Set((db.prepare(`SELECT text FROM aspects WHERE inspiration_id=?`).all(noteId) as Row[]).map((a) => a.text.trim().toLowerCase()));
  const fresh = parsed.aspects.filter((a) => {
    const key = a.text?.trim().toLowerCase();
    if (!key || !CATEGORIES.includes(a.category) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (fresh.length === 0 && existing) throw new GenerationError("The model found nothing new in this image.");
  if (!parsed.of?.trim() || fresh.length === 0) throw new GenerationError("The model couldn't break this image down. Try again.");

  const insert = db.prepare(
    `INSERT INTO aspects (id, inspiration_id, category, text, region, status, created_at) VALUES (?, ?, ?, ?, ?, 'suggested', ?)`,
  );
  db.transaction(() => {
    // The designer's own reading of the image is never overwritten.
    if (!existing) {
      db.prepare(`INSERT INTO breakdowns (note_id, subject, purpose, created_at) VALUES (?, ?, ?, ?)`)
        .run(noteId, parsed.of.trim().slice(0, 300), (parsed.for ?? "").trim().slice(0, 300), now());
    } else if (!existing.edited) {
      db.prepare(`UPDATE breakdowns SET subject=?, purpose=? WHERE note_id=?`).run(parsed.of.trim().slice(0, 300), (parsed.for ?? "").trim().slice(0, 300), noteId);
    }
    for (const a of fresh) {
      const region = cleanRegion(a.region);
      insert.run(newId(), noteId, a.category, a.text.trim().slice(0, 400), region ? JSON.stringify(region) : null, now());
    }
  })();
}

/**
 * How a note kept from an inspiration reads to the model: where it came from, and whose
 * words they are. While unchanged they're the model's description; once rewritten, the designer's.
 */
export function inspirationOrigin(db: Database.Database, note: Row): string {
  if (!note.from_aspect_id) return "";
  const aspect = db.prepare(`SELECT * FROM aspects WHERE id=?`).get(note.from_aspect_id) as Row | undefined;
  if (!aspect) return "";
  const b = db.prepare(`SELECT * FROM breakdowns WHERE note_id=?`).get(aspect.inspiration_id) as Row | undefined;
  const source = b ? `${b.subject}${b.purpose ? `, made for: ${b.purpose}` : ""}` : "an image";
  const whose = note.text.trim() === aspect.text.trim()
    ? "These words are the tool's description of it, which the designer chose to keep."
    : "The designer rewrote it in their own words.";
  return `(Kept from an inspiration image the designer added: ${source}. ${ASPECT_CATEGORIES[aspect.category as AspectCategory] ?? aspect.category}. ${whose})`;
}
