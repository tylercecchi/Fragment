import type Database from "better-sqlite3";
import type { ContextBundle, DraftSources, SourceCite } from "../shared/types.js";

/**
 * Which parts of a draft came from the designer and which the model decided.
 *
 * The model reports this itself, so the server checks every claim against what the
 * model was actually sent: a cited note must be in the bundle, and a quote must appear
 * in it. A claim with nothing left to stand on moves to the model's side, so the
 * designer is never credited for something they didn't ask for.
 */

type Row = Record<string, any>;

const CITE_KINDS = ["thread", "note", "concept", "connection", "reaction", "tangent", "reference", "start_draft", "interpretation", "set_aside", "recipe"] as const;
type CiteKind = (typeof CITE_KINDS)[number];

export interface StoredCite {
  kind: CiteKind;
  id?: string;
  quote?: string;
}

export interface StoredSources {
  fromYou: { what: string; because: StoredCite[]; at?: string[] }[];
  fromModel: { what: string; why: string; at?: string[] }[];
}

/** data-mark labels, as given: short lowercase names. Anything else is dropped. */
export function marksOf(v: unknown): string[] {
  return [...new Set((Array.isArray(v) ? v : []).map((m) => String(m ?? "").trim().toLowerCase()).filter((m) => /^[a-z0-9][a-z0-9_-]{0,39}$/.test(m)))].slice(0, 6);
}

const MAX_ITEMS = 12;
const clip = (s: unknown, n: number) => (typeof s === "string" ? s.trim().slice(0, n) : "");
const normalize = (s: string) => s.toLowerCase().replace(/[\s"“”'‘’]+/g, " ").trim();

/** Splits the `<sources>` block off a render reply. The rest is the HTML reply. */
export function splitSources(reply: string): { rest: string; raw: string | null } {
  const match = reply.match(/<sources>([\s\S]*?)<\/sources>/i);
  if (!match) return { rest: reply.replace(/<sources>[\s\S]*$/i, ""), raw: null };
  return { rest: reply.replace(match[0], ""), raw: match[1] ?? null };
}

export interface CheckContext {
  bundle: ContextBundle;
  /** The round started from a draft the designer picked, nudged or mixed. */
  hasStartDraft: boolean;
  /** The designer wrote or edited the interpretation being drawn. */
  designerInterpretation: boolean;
}

export function checkSources(raw: string | null, ctx: CheckContext): StoredSources | null {
  if (raw === null) return null;
  let parsed: any;
  try {
    parsed = JSON.parse(raw.replace(/```(?:json)?/gi, "").trim());
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;

  const text = ctx.bundle.blocks.flatMap((b) => (b.kind === "text" ? [b.text] : [])).join("\n");
  const haystack = normalize(text);
  const noteIds = new Set([...text.matchAll(/<(?:note|summary) id="([a-f0-9]+)"[^>]*>/g)].map((m) => m[1]));

  const valid = (c: any): StoredCite | null => {
    if (!c || !CITE_KINDS.includes(c.kind)) return null;
    if (c.kind === "note") return typeof c.id === "string" && noteIds.has(c.id) ? { kind: "note", id: c.id } : null;
    if (c.kind === "start_draft") return ctx.hasStartDraft ? { kind: c.kind } : null;
    if (c.kind === "interpretation") return ctx.designerInterpretation ? { kind: c.kind } : null;
    const quote = clip(c.quote, 200);
    return quote.length >= 3 && haystack.includes(normalize(quote)) ? { kind: c.kind, quote } : null;
  };

  const out: StoredSources = { fromYou: [], fromModel: [] };
  for (const item of Array.isArray(parsed.fromYou) ? parsed.fromYou : []) {
    const what = clip(item?.what, 240);
    if (!what) continue;
    const because = (Array.isArray(item.because) ? item.because : []).map(valid).filter(Boolean) as StoredCite[];
    const at = marksOf(item.at);
    if (because.length) out.fromYou.push({ what, because, ...(at.length ? { at } : {}) });
    else out.fromModel.push({ what, why: "The model credited this to you, but couldn't point to anything you wrote that asked for it.", ...(at.length ? { at } : {}) });
  }
  for (const item of Array.isArray(parsed.fromModel) ? parsed.fromModel : []) {
    const what = clip(item?.what, 240);
    const at = marksOf(item?.at);
    if (what) out.fromModel.push({ what, why: clip(item.why, 300), ...(at.length ? { at } : {}) });
  }
  out.fromYou = out.fromYou.slice(0, MAX_ITEMS);
  out.fromModel = out.fromModel.slice(0, MAX_ITEMS);
  return out;
}

/** Turns stored sources into what the designer sees, with notes read as they are now. */
export function resolveSources(db: Database.Database, json: string | null): DraftSources | null {
  if (!json) return null;
  const stored = JSON.parse(json) as StoredSources;
  const getNote = db.prepare(`SELECT text, kind, deleted_at, from_aspect_id, from_tangent_id FROM notes WHERE id=?`);
  const getTangent = db.prepare(`SELECT text FROM tangents WHERE id=?`);
  const getAspect = db.prepare(`SELECT text FROM aspects WHERE id=?`);
  const cite = (c: StoredCite): SourceCite => {
    if (c.kind === "note") {
      const note = getNote.get(c.id) as Row | undefined;
      // A kept tangent used before it was written: cited in the tool's words, as a tangent.
      const tangent = note && !note.deleted_at && !note.text.trim() && note.from_tangent_id
        ? (getTangent.get(note.from_tangent_id) as Row | undefined) : undefined;
      if (tangent) {
        const t = String(tangent.text).replace(/\s+/g, " ").trim();
        return { kind: "tangent", noteId: c.id!, text: t.length > 80 ? `${t.slice(0, 79)}…` : t };
      }
      const text = note && !note.deleted_at ? note.text.replace(/\s+/g, " ").trim() : "";
      // A kept aspect still in the model's words was the designer's choice, but not their words.
      const aspect = note?.from_aspect_id ? (getAspect.get(note.from_aspect_id) as Row | undefined) : undefined;
      const modelWords = !!aspect && aspect.text.trim() === note!.text.trim();
      return {
        kind: note?.kind === "summary" ? "summary" : modelWords ? "inspiration" : "note",
        noteId: note && !note.deleted_at ? c.id! : null,
        text: text ? (text.length > 80 ? `${text.slice(0, 79)}…` : text) : "A note you've since deleted",
      };
    }
    return { kind: c.kind, noteId: null, text: c.quote ?? "" };
  };
  return {
    fromYou: stored.fromYou.map((i) => ({ what: i.what, because: i.because.map(cite) })),
    fromModel: stored.fromModel,
  };
}
