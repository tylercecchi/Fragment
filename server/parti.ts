import fs from "node:fs";
import path from "node:path";
import { projectDir, projectDb } from "./db.js";
import { generate, GenerationError, prompt } from "./model.js";

/**
 * A parti is the one organizing idea behind a design, as an architect sketches it before any
 * detail: a line naming it and a small abstract diagram. The model writes both, so the
 * designer sees them as the model's reading of its own design.
 *
 * The diagram is model-written SVG, so only a few shape elements and plain attributes are
 * kept, and the client shows it as an image, where SVG can't run anything.
 */

export interface StoredParti {
  idea: string;
  svg: string;
}

const TAGS = new Set(["svg", "g", "rect", "circle", "ellipse", "line", "polyline", "polygon", "path"]);
const SHAPES = new Set(["rect", "circle", "ellipse", "line", "polyline", "polygon", "path"]);
const ATTRS = new Set([
  "viewBox", "x", "y", "width", "height", "cx", "cy", "r", "rx", "ry", "x1", "y1", "x2", "y2", "points", "d",
  "fill", "stroke", "stroke-width", "stroke-dasharray", "stroke-linecap", "stroke-linejoin",
  "opacity", "fill-opacity", "stroke-opacity", "transform",
]);
const SAFE_VALUE = /^[0-9a-zA-Z .,\-()%]*$/;
const MAX_ELEMENTS = 60;

/** Keeps only plain shapes from model-written SVG. Null if nothing drawable is left. */
export function sanitizeSvg(raw: string): string | null {
  const body = raw.match(/<svg\b[\s\S]*<\/svg>/i)?.[0];
  if (!body || body.length > 20000) return null;
  const out: string[] = [];
  const stack: string[] = [];
  let shapes = 0;
  let elements = 0;
  let root = false;
  for (const m of body.matchAll(/<\s*(\/?)\s*([a-zA-Z]+)([^>]*?)(\/?)\s*>/g)) {
    const [, closing, rawName, attrText = "", selfClosing] = m;
    const name = rawName!;
    if (!TAGS.has(name)) continue;
    if (closing) {
      if (stack[stack.length - 1] === name) {
        stack.pop();
        out.push(`</${name}>`);
      }
      continue;
    }
    if (name === "svg" && root) continue;
    if (name !== "svg" && !root) continue;
    if (++elements > MAX_ELEMENTS) break;
    const attrs: string[] = [];
    for (const a of attrText.matchAll(/([a-zA-Z][\w:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      const key = a[1]!;
      let value = (a[2] ?? a[3] ?? "").trim();
      if (!ATTRS.has(key)) continue;
      // One colour only, whatever the model wrote.
      if (key === "fill" || key === "stroke") value = value === "none" ? "none" : "currentColor";
      if (!SAFE_VALUE.test(value) || /url|script|expression/i.test(value)) continue;
      if (name === "svg" && (key === "width" || key === "height")) continue;
      attrs.push(`${key}="${value}"`);
    }
    if (name === "svg") {
      root = true;
      if (!attrs.some((a) => a.startsWith("viewBox="))) attrs.push(`viewBox="0 0 120 80"`);
      attrs.unshift(`xmlns="http://www.w3.org/2000/svg"`);
    }
    if (SHAPES.has(name)) shapes++;
    // Shapes never hold children, so they're always closed at once and their end tags skipped.
    if (selfClosing || SHAPES.has(name)) {
      out.push(`<${name} ${attrs.join(" ")}/>`);
    } else {
      out.push(`<${name} ${attrs.join(" ")}>`);
      stack.push(name);
    }
  }
  while (stack.length) out.push(`</${stack.pop()}>`);
  return root && shapes > 0 ? out.join("") : null;
}

/** Reads a `<parti>` block: an `<idea>` line and an `<svg>`. Null if either is unusable. */
export function parseParti(raw: string | null): StoredParti | null {
  if (!raw) return null;
  const idea = (raw.match(/<idea>([\s\S]*?)<\/idea>/i)?.[1] ?? "").replace(/\s+/g, " ").trim().slice(0, 160);
  const svg = sanitizeSvg(raw);
  return idea && svg ? { idea, svg } : null;
}

/** Splits the `<parti>` block off a render reply. */
export function splitParti(reply: string): { rest: string; parti: StoredParti | null } {
  const match = reply.match(/<parti>([\s\S]*?)<\/parti>/i);
  if (!match) return { rest: reply, parti: null };
  return { rest: reply.replace(match[0], ""), parti: parseParti(match[1] ?? null) };
}

/** Sketches the parti of a draft drawn before partis existed, from its screenshot and HTML. */
export async function sketchParti(projectId: string, draftId: string): Promise<StoredParti> {
  const db = projectDb(projectId);
  const row = db
    .prepare(
      `SELECT drafts.html, drafts.screenshot, interpretations.label, interpretations.rationale FROM drafts
       JOIN interpretations ON interpretations.id = drafts.interpretation_id WHERE drafts.id=?`,
    )
    .get(draftId) as Record<string, any> | undefined;
  if (!row?.html) throw new GenerationError("This draft hasn't been drawn, so it has no parti yet.");
  const shot = row.screenshot ? path.join(projectDir(projectId), "screenshots", row.screenshot) : null;
  const reply = await generate({
    step: "parti",
    content: [
      ...(shot && fs.existsSync(shot)
        ? [{ type: "image" as const, source: { type: "base64" as const, media_type: "image/png" as const, data: fs.readFileSync(shot).toString("base64") } }]
        : []),
      { type: "text", text: `<draft label="${row.label}">\n${row.html}\n</draft>` },
      { type: "text", text: `${prompt("parti-sketch", { label: row.label, rationale: row.rationale })}\n\n${prompt("parti")}` },
    ],
  });
  const parti = splitParti(reply).parti;
  if (!parti) throw new GenerationError("The model's parti couldn't be read. Try again.");
  db.prepare(`UPDATE drafts SET parti=? WHERE id=?`).run(JSON.stringify(parti), draftId);
  return parti;
}
