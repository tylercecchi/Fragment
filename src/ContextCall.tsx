import { useState } from "react";
import type { Draft } from "../shared/types";
import { request, useAction } from "./api";
import { Icon } from "./icons";
import { Promote } from "./Promote";
import { useScreen, type Promotion } from "./screenContext";
import { ThumbIcon } from "./ThumbIcon";

/** How an answer leans: keeps what the model did, turns it down, or goes another way. */
export type Tone = "yes" | "no" | "other";
const MARK: Record<Tone, "check" | "close" | "plus"> = { yes: "check", no: "close", other: "plus" };

/** One way to answer a piece of context. Every answer in a design's details is one of these. */
export function AnswerChip({ tone, label, tag, title, disabled, onClick }: {
  tone: Tone; label: string; tag?: string; title?: string; disabled?: boolean; onClick: () => void;
}) {
  return (
    <button type="button" className={`call-chip is-${tone} ${tag ? "has-tag" : ""}`} title={title} disabled={disabled} onClick={onClick}>
      <Icon name={MARK[tone]} />
      <span className="call-chip-text">{tag && <span className="call-chip-tag">{tag}</span>}{label}</span>
    </button>
  );
}

/** What the designer answered, the same everywhere: the mark, their words, Change, Make it a rule. */
export function Said({ tone, label, why, note, busy, onChange, rule, className = "" }: {
  tone: Tone; label: string; why?: string | null; note?: string; busy?: boolean; onChange: () => void; rule?: Promotion; className?: string;
}) {
  return (
    <span className={`context-call is-said is-${tone} ${className}`}>
      <span className="call-said-mark" aria-hidden="true"><Icon name={MARK[tone]} /></span>
      <span className="ctx-label">You said</span>
      <span className="call-said-text"><strong>{label}</strong>{why && <>: <span className="designer">{why}</span></>}{note && <span className="call-said-note">{note}</span>}</span>
      {" "}<button className="link ctx-change" disabled={busy} onClick={onChange}>Change</button>
      {rule && <>{" "}<Promote label="Make it a rule" title="Every round in this thread follows this" item={rule} /></>}
    </span>
  );
}

/**
 * Every piece of context a design gives the designer can be reacted to with a thumb: up keeps it,
 * down says not this. No words needed. The thumbs sit at the line's right edge, faint until you
 * point at the line, and stay shown once chosen; choosing the same thumb again takes it back. A
 * thumb is kept as a call, so it steers the next rounds as direction (and can become a rule there).
 */
export function ContextCall({ draft, at, about, claim, yes = "I like this", no = "I don’t like this", origin: _origin }: {
  draft: Draft;
  /** Which piece: "change:0", "goal:1"… */
  at: string;
  /** What kind of piece it is, read as "On {about}, the model said…": "a change from 7B". */
  about: string;
  /** What the design says, which the designer is reacting to. */
  claim: string;
  /** What each thumb means here, for its tooltip. */
  yes?: string;
  no?: string;
  /** Kept for callers; rules are made from Your direction. */
  ask?: string;
  origin?: string;
}) {
  const { base, reload } = useScreen();
  const action = useAction();
  const mine = draft.calls.find((c) => c.ref === at);
  const call = (verdict: "yes" | "no") => action.run(async () => {
    const next = mine?.verdict === verdict ? null : verdict;
    await request(`${base}/drafts/${draft.id}/calls`, "POST", { ref: at, about, claim, verdict: next });
    await reload();
  });
  return (
    <span className={`thumbs ${mine ? `is-set is-${mine.verdict}` : ""}`} role="group" aria-label={`React to: ${claim}`}>
      <button type="button" className={`thumb ${mine?.verdict === "yes" ? "is-on" : ""}`} aria-pressed={mine?.verdict === "yes"}
        title={mine?.verdict === "yes" ? "You like this. Click to take it back." : "I like this"}
        disabled={action.busy} onClick={() => void call("yes")}>
        <ThumbIcon filled={mine?.verdict === "yes"} />
      </button>
      <button type="button" className={`thumb ${mine?.verdict === "no" ? "is-on" : ""}`} aria-pressed={mine?.verdict === "no"}
        title={mine?.verdict === "no" ? "You don’t like this. Click to take it back." : "I don’t like this"}
        disabled={action.busy} onClick={() => void call("no")}>
        <ThumbIcon down filled={mine?.verdict === "no"} />
      </button>
      {action.error && <span className="error">{action.error}</span>}
    </span>
  );
}
