import { useEffect, useState, type ReactNode } from "react";
import { designTitle, type Note, type Reaction, type Round, type ScreenDetail, type UsedManifestation } from "../shared/types";

export const letter = (position: number) => String.fromCharCode(65 + position);
export const isActive = (round: Round) => round.status === "interpreting" || round.status === "drawing";

/** Counts up while mounted. Long waits feel shorter when something visibly moves. */
export function Elapsed() {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  return <span className="elapsed">{seconds}s</span>;
}

export function formatMs(ms: number): string {
  const seconds = Math.round(ms / 1000);
  return seconds < 90 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

/** Names a draft the way the sheets show it: "B of round 2". */
export function draftName(detail: ScreenDetail, draftId: string): string {
  for (const round of detail.rounds) {
    const draft = round.drafts.find((d) => d.id === draftId);
    if (draft) {
      const i = round.interpretations.find((x) => x.id === draft.interpretationId);
      return `“${designTitle(i?.label, i?.answer, 40)}”, round ${round.number}`;
    }
  }
  return "a draft";
}

export function findDraft(detail: ScreenDetail, draftId: string) {
  for (const round of detail.rounds) {
    const draft = round.drafts.find((d) => d.id === draftId);
    if (draft) return { round, draft, interpretation: round.interpretations.find((i) => i.id === draft.interpretationId)! };
  }
  return null;
}

/** Every reaction on the screen, including the nudges and mixes that started rounds. */
export function allReactions(detail: ScreenDetail): Map<string, Reaction> {
  const map = new Map<string, Reaction>();
  for (const round of detail.rounds) {
    for (const r of round.reactions) map.set(r.id, r);
    if (round.triggerReaction) map.set(round.triggerReaction.id, round.triggerReaction);
  }
  return map;
}

/** The last part of an element path is what a designer recognises. */
export function shortPath(path: string | null): string {
  if (!path) return "";
  const parts = path.split(" > ").filter((p) => !/^(html|body)\b/.test(p));
  return (parts.length ? parts : ["the page"]).slice(-2).join(" › ");
}

/** A short verbatim excerpt of a note's words, for places that point back to it. */
export function excerpt(note: Note, length = 90): string {
  if (note.kind === "inspiration") return `Inspiration: ${note.breakdown?.of ?? "an image"}`;
  const text = note.text.trim();
  const prefix = note.kind === "summary" ? "Summary: " : "";
  if (!text && note.fromTangent) return `Kept tangent: ${note.fromTangent.text.length > length ? `${note.fromTangent.text.slice(0, length).trimEnd()}…` : note.fromTangent.text}`;
  if (!text) return note.attachments.length ? `${prefix}(image)` : `${prefix}(empty)`;
  return prefix + (text.length > length ? `${text.slice(0, length).trimEnd()}…` : text);
}

/** Which of the designer's concepts a draft says it shows, and how. */
export function Manifests({ items, after }: { items: UsedManifestation[]; after?: (m: UsedManifestation) => ReactNode }) {
  if (items.length === 0) return null;
  return (
    <ul className="manifests" aria-label="Concepts it shows">
      {items.map((m) => (
        <li key={m.id}>
          <span><span className="manifests-concept designer">{m.conceptName}</span> {m.description}</span>
          {after?.(m)}
        </li>
      ))}
    </ul>
  );
}

/** The round being worked on: the newest that isn't a provocation. Older rounds are gone back to. */
export function currentRoundId(detail: ScreenDetail): string | undefined {
  return detail.rounds.find((r) => r.trigger !== "tangent")?.id;
}

/** A draft's short name: its title, shortened ("“In the bottom toolbar…”"). */
export function shortDraftName(detail: ScreenDetail, draftId: string): string {
  const found = findDraft(detail, draftId);
  return found ? `“${designTitle(found.interpretation?.label, found.interpretation?.answer, 28)}”` : "a draft";
}

/**
 * Words that say the model is working, with light sweeping through them. Use it for anything
 * that waits on the model, so waiting always looks the same.
 */
export function Thinking({ children }: { children: React.ReactNode }) {
  return <span className="thinking">{children}</span>;
}

/** Lower-cases a goal's first word when it reads on from "Round N explores" or "Exploring", like "how" or "what". */
export function leadIn(goal: string): string {
  return /^(How|What|Where|Which|Whether|Why|When|Who|The|A|An)\b/.test(goal) ? goal[0]!.toLowerCase() + goal.slice(1) : `“${goal}”`;
}

/**
 * What a selected part of a design is, in words a designer reads: its visible text and what kind of
 * thing it is (“Add both · $9.75” button, an image, a list), falling back to its position in the page.
 */
export function partName(located: { elementPath: string; elementHtml: string } | null): string {
  if (!located) return "";
  const html = located.elementHtml ?? "";
  const tag = (html.match(/^\s*<([a-z0-9-]+)/i)?.[1] ?? "").toLowerCase();
  const kinds: Record<string, string> = {
    button: "button", a: "link", input: "field", textarea: "field", select: "menu", img: "image", svg: "graphic", nav: "navigation",
    ul: "list", ol: "list", li: "item", header: "header", footer: "footer", form: "form", table: "table", label: "label",
    h1: "heading", h2: "heading", h3: "heading", h4: "heading", h5: "heading", h6: "heading",
  };
  const kind = kinds[tag] ?? "";
  const text = html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
  if (text) {
    const clipped = text.length > 44 ? `${text.slice(0, 43).trimEnd()}…` : text;
    return kind ? `“${clipped}” ${kind}` : `“${clipped}”`;
  }
  return kind ? `A ${kind}` : shortPath(located.elementPath);
}
