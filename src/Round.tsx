import { useState, useEffect, useLayoutEffect, useRef, type CSSProperties } from "react";
import { designTitle, type Interpretation, type Round, type ScreenDetail } from "../shared/types";
import { request, useAction } from "./api";
import { DraftDetails, DraftTab, FocusDesign, ScreenSkeleton, SourceNotes } from "./Draft";
import { Frame } from "./Frame";
import { Icon } from "./icons";
import { PanelQuestions, RoundAnswers } from "./BetweenRounds";
import { useScreen } from "./screenContext";
import { currentRoundId, Elapsed, draftName, formatMs, isActive, leadIn, letter, Manifests, shortDraftName, Thinking } from "./util";

/**
 * One round, one design at a time: the round's designs as tabs, the chosen one large, and
 * beside it what it is, where it came from and what to do with it. Arrow keys move between them.
 */
export function RoundSheet({ round, focusDraftId, latestNumber, onBackToLatest }: {
  round: Round; focusDraftId: string | null; latestNumber: number; onBackToLatest: () => void;
  /** The thread these rounds are in, shown opposite the headline. */
}) {
  const { project, base, reload, detail, openContext } = useScreen();
  const action = useAction();
  // The agent's weaker candidates stay on record, folded away; the designer judges what survived.
  const [showDropped, setShowDropped] = useState(false);
  const dropped = round.drafts.filter((d) => d.dropped).length;
  const items = round.interpretations.flatMap((interpretation) => {
    const draft = round.drafts.find((d) => d.interpretationId === interpretation.id && (showDropped || !d.dropped));
    return draft ? [{ draft, interpretation }] : [];
  });
  const pick = round.reactions.find((r) => r.kind === "pick");
  const ownDraft = (id: string | null) => (id && round.drafts.some((d) => d.id === id) ? id : null);
  const [focusId, setFocusId] = useState<string | null>(() => ownDraft(focusDraftId) ?? pick?.draftId ?? null);
  useEffect(() => {
    if (ownDraft(focusDraftId)) setFocusId(focusDraftId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusDraftId]);
  const focusedIndex = Math.max(0, items.findIndex((x) => x.draft.id === focusId));
  const focused = items[focusedIndex];
  // Drafts drawn before partis existed can have theirs sketched afterwards.
  const unsketched = round.drafts.filter((d) => d.status === "ready" && !d.parti);
  const sketching = useAction();
  const tabs = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const section = useRef<HTMLElement>(null);

  // The frame sits over the selected parti's sketch, and slides there when another is chosen.
  const frame = useRef<HTMLSpanElement>(null);
  const placed = useRef(false);
  useLayoutEffect(() => {
    const row = tabs.current;
    const box = frame.current;
    if (!row || !box) return;
    const place = () => {
      const thumb = row.querySelector<HTMLElement>('[role="tab"][aria-selected="true"] .tab-thumb');
      if (!thumb) { box.style.opacity = "0"; return; }
      const r = row.getBoundingClientRect();
      const t = thumb.getBoundingClientRect();
      // The first placement doesn't slide in from nowhere.
      if (!placed.current) box.style.transition = "none";
      box.style.opacity = "1";
      box.style.width = `${t.width}px`;
      box.style.height = `${t.height}px`;
      box.style.transform = `translate(${t.left - r.left - row.clientLeft}px, ${t.top - r.top - row.clientTop}px)`;
      if (!placed.current) { void box.offsetWidth; box.style.transition = ""; placed.current = true; }
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(row);
    return () => observer.disconnect();
  }, [focusId, items.length]);

  const move = (by: number) => {
    const next = items[focusedIndex + by];
    if (!next) return;
    setFocusId(next.draft.id);
    tabs.current?.querySelectorAll<HTMLButtonElement>("[role=tab]")[focusedIndex + by]?.focus();
  };
  // Left and right move between the designs, unless something else has the keys.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      const target = event.target as HTMLElement;
      if (target.closest("input, textarea, select, [contenteditable], [role=menu], .sources-tabs") || document.querySelector("dialog[open]")) return;
      event.preventDefault();
      move(event.key === "ArrowRight" ? 1 : -1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <section ref={section} className={`round focus-round ${round.trigger === "tangent" ? "provocation" : ""} ${round.wentPastTo ? "went-past" : ""}`} aria-label={`Round ${round.number}`}>
      {/* The headline and the design cards. */}
      <div ref={top} className="round-top">
      <header ref={head} className="round-head">
        <h2 className="sr-only">Round {round.number}</h2>
        <div className="round-kicker">
          {/* What the model was sent and what it read from you, side by side, one look. */}
          <span className="round-tools">
            {/* With a headline, its "Round N explores" opens the context instead. */}
            {round.status !== "interpreting" && !(round.axis && round.trigger !== "tangent") && (
              <button className="round-pill" onClick={() => openContext(round.id)} title="Everything the model was sent for this round">Context</button>
            )}
            {round.runId && <span className="autopilot-chip">Autopilot</span>}
            {!(round.axis && round.trigger !== "tangent") && <span className="round-origin">{originText(round, detail)}</span>}
          </span>
          <span className="round-meta">
            {unsketched.length > 0 && (
              <button className="link" disabled={sketching.busy} onClick={() => void sketching.run(async () => {
                await Promise.allSettled(unsketched.map((d) => request(`${base}/drafts/${d.id}/parti`, "POST")));
                await reload();
              })}>
                {sketching.busy ? <Thinking>Sketching partis</Thinking> : "Sketch partis"}
              </button>
            )}
          </span>
        </div>
        {round.task && <p className="round-task">Task: <span className="designer">{round.task.text}</span></p>}
        {round.wentPastTo && <p className="went-past-note">You went back past this round, to {round.wentPastTo}. It’s kept here to look at.</p>}
      </header>
      {items.length > 0 && focused && (
      // The round's question and its answers, as one piece: what it explores, then the designs that answer it.
      <div className="round-question-set has-question">
      <p className={`round-question ${round.goalSource === "designer" ? "designer" : ""}`}
        title={round.axis && round.trigger !== "tangent" ? (round.goalSource === "designer" ? "Your goal for this round" : "The model’s goal for this round") : undefined}>
        {round.axis && round.trigger !== "tangent" ? <>
          <button type="button" className="round-goal-lead is-context" disabled={round.status === "interpreting"} onClick={() => openContext(round.id)} title="See everything the model was sent for this round">Round {round.number} explores</button>{" "}
          <span className="round-question-goal">{leadIn(round.axis)}</span>
        </> : (
          <button type="button" className="round-goal-lead is-context" disabled={round.status === "interpreting"} onClick={() => openContext(round.id)} title="See everything the model was sent for this round">Round {round.number}</button>
        )}
      </p>
      <div ref={tabs} className={`draft-tabs ${project.device} ${detail.screen.kind === "flow" ? "is-flow" : ""}`} role="tablist" aria-label={`Designs in round ${round.number}`} style={{ "--tabs": Math.min(items.length, 4) } as CSSProperties}>
        {items.map(({ draft, interpretation }) => (
          <DraftTab key={draft.id} round={round} draft={draft} interpretation={interpretation}
            selected={draft.id === focused.draft.id} onSelect={() => setFocusId(draft.id)} />
        ))}
        {/* One frame for the selected parti, sliding to whichever is chosen. */}
        <span ref={frame} className="tab-frame" aria-hidden="true" />
      </div>
      {/* None of these is close: a way forward that doesn't need a pick. Only on the round being worked. */}
      {round.id === currentRoundId(detail) && round.status === "done" && round.trigger !== "process" && !detail.autopilot?.status?.startsWith("running") && (
        <button type="button" className="none-close-tile" onClick={() => window.dispatchEvent(new Event(NONE_CLOSE))}
          aria-label="None close" title="None close: draw fresh designs, steered away from these">
          <Icon name="redo" />
        </button>
      )}
      </div>
      )}
      </div>

      {round.status === "interpreting" && (
        <p className="waiting">
          {round.trigger === "process"
            ? "The agent is writing this stage’s takes from your notes and reactions."
            : `Writing ${round.trigger === "first" ? "4 interpretations" : "3 variations"} from your notes and reactions.`}{" "}
          <Elapsed />
        </p>
      )}
      {round.status === "interpreting" && <RoundSkeleton count={round.trigger === "first" ? 4 : 3} device={project.device} />}

      {round.status === "failed" && (
        <div className="failure">
          <p className="error">{round.error}</p>
          <button className="button" disabled={action.busy} onClick={() => void action.run(async () => {
            await request(`${base}/rounds/${round.id}/retry`, "POST");
            await reload();
          })}>
            Try again
          </button>
        </div>
      )}

      {round.status === "review" && <ReviewCards round={round} />}

      {items.length > 0 && focused && (
        <>
          {dropped > 0 && round.status === "done" && (
            <p className="dropped-note">
              The agent also drew {dropped === 1 ? "1 design" : `${dropped} designs`} it judged weaker and dropped.{" "}
              <button className="link" aria-expanded={showDropped} onClick={() => setShowDropped(!showDropped)}>{showDropped ? "Hide them" : "Show them"}</button>
            </p>
          )}
          <div className={`focus ${project.device} ${detail.screen.kind === "flow" ? "is-flow" : ""}`} role="tabpanel"
            aria-label={focused.interpretation.answer ?? focused.interpretation.label}>
            <div className="focus-col">
              <DraftDetails key={`a-${focused.draft.id}`} round={round} draft={focused.draft} interpretation={focused.interpretation} part="actions" />
              <FocusDesign key={focused.draft.id} round={round} draft={focused.draft} interpretation={focused.interpretation} />
            </div>
            <DraftDetails key={`d-${focused.draft.id}`} round={round} draft={focused.draft} interpretation={focused.interpretation} part="info" />
          </div>
        </>
      )}

      <RoundAnswers round={round} />
    </section>
  );
}


/** While a round's interpretations are being written: placeholder cards, a placeholder screen and its details. */
function RoundSkeleton({ count, device }: { count: number; device: "mobile" | "desktop" }) {
  return (
    <div className="round-skeleton" aria-hidden="true">
      <div className="draft-tabs skel-tabs" style={{ "--tabs": count } as CSSProperties}>
        {Array.from({ length: count }, (_, i) => (
          <div key={i} className="draft-tab skel-tab">
            <span className="skel tab-skel" />
            <span className="skel-text"><span className="skel sk-name" /><span className="skel sk-idea" /></span>
          </div>
        ))}
      </div>
      <div className={`focus ${device}`}>
        <div className="focus-design"><div className="frame"><Frame device={device}><ScreenSkeleton device={device} /></Frame></div></div>
        <div className="draft-details skel-details">
          <span className="skel sk-card" />
          <span className="skel sk-card tall" />
        </div>
      </div>
    </div>
  );
}

/** A short name for where a round came from, for the rounds strip: "Variations of 17A". */
function shortOrigin(round: Round, detail: ScreenDetail): string {
  const parent = round.parentDraftId ? shortDraftName(detail, round.parentDraftId) : "";
  if (round.trigger === "tangent") return "A provocation";
  if (round.trigger === "process") return round.stage ?? "Agent";
  if (round.trigger === "first" && round.noneClose) return round.noneClose.round ? `None close in round ${round.noneClose.round}` : "None close";
  if (round.trigger === "first") return round.number === 1 ? "First drafts" : "Redrawn from notes";
  if (round.trigger === "pick" && parent) return `Variations of ${parent}`;
  if (round.trigger === "nudge" && parent) return `Nudged ${parent}`;
  if (round.trigger === "step" && parent) return `Built on ${parent}`;
  if (round.trigger === "mix") return "A mix";
  return "";
}

/**
 * Every round of this screen in this thread, newest first, in a rail on the left. Each is shown
 * by the design picked in it, where it came from and what it set out to settle. Choosing one
 * shows it beside the rail.
 */
export function RoundNav({ selected, onSelect }: { selected: string; onSelect: (roundId: string) => void }) {
  const { detail, project } = useScreen();
  const rounds = detail.rounds;
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    list.current?.querySelector<HTMLElement>("[aria-current=true]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selected]);
  // Collapsed, the rail is a slim column of thumbnails. Remembered between visits.
  const [collapsed, setCollapsedState] = useState(() => localStorage.getItem("fragment.roundsCollapsed") === "on");
  // Opening and closing slides; arriving with it already closed doesn't (the slide is only switched on for a toggle).
  const [toggling, setToggling] = useState(false);
  const toggleTimer = useRef(0);
  const setCollapsed = (on: boolean) => {
    localStorage.setItem("fragment.roundsCollapsed", on ? "on" : "off");
    setToggling(true);
    window.clearTimeout(toggleTimer.current);
    toggleTimer.current = window.setTimeout(() => setToggling(false), 320);
    setCollapsedState(on);
  };
  // Rounds that arrive while you're here grow into the list; the ones already there don't.
  const seen = useRef<Set<string> | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const ids = rounds.map((r) => r.id).join();
  useEffect(() => {
    const now = rounds.map((r) => r.id);
    const arrived = seen.current ? now.filter((id) => !seen.current!.has(id)) : [];
    seen.current = new Set(now);
    if (arrived.length === 0) return;
    setFresh((f) => new Set([...f, ...arrived]));
    const timer = setTimeout(() => setFresh((f) => new Set([...f].filter((id) => !arrived.includes(id)))), 1600);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids]);
  if (rounds.length === 0) return null;
  return (
    <nav className={`round-nav ${project.device} ${detail.screen.kind === "flow" ? "is-flow" : ""} ${collapsed ? "is-collapsed" : ""} ${toggling ? "is-toggling" : ""}`} aria-label="Rounds">
      <div className="round-nav-head">
        <h2 className="round-nav-heading">Rounds</h2>
        <button className="icon-button round-nav-toggle" aria-expanded={!collapsed} aria-label={collapsed ? "Expand rounds" : "Collapse rounds"}
          title={collapsed ? "Expand rounds" : "Collapse rounds"} onClick={() => setCollapsed(!collapsed)}>
          <Icon name="panel" />
        </button>
      </div>
      <ol ref={list}>
        {rounds.map((r) => {
          const pick = r.reactions.find((x) => x.kind === "pick");
          const shown = r.drafts.find((d) => d.id === pick?.draftId) ?? r.drafts.find((d) => d.status === "ready" && !d.dropped);
          const on = r.id === selected;
          return (
            <li key={r.id} className={fresh.has(r.id) ? "is-new" : ""}>
              <button aria-current={on ? "true" : undefined} onClick={() => onSelect(r.id)} aria-label={collapsed ? `Round ${r.number}` : undefined}
                className={`round-chip ${on ? "is-selected" : ""} ${r.wentPastTo ? "is-past" : ""} ${r.trigger === "tangent" ? "is-provocation" : ""}`}
                title={[originText(r, detail), r.axis ? `Round goal: ${r.axis}` : ""].filter(Boolean).join("\n")}>
                <span className="chip-thumb">
                  {shown?.screenshotUrl ? <img src={shown.screenshotUrl} alt="" /> : <span className="chip-status">{isActive(r) ? "Drawing" : r.status === "failed" ? "Failed" : ""}</span>}
                </span>
                <span className="chip-text">
                  <span className="chip-number">Round {r.number}</span>
                  <span className="chip-origin">{shortOrigin(r, detail)}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/** Drawing on from the pick in the round being worked, in reach wherever you're looking. */
export function NextRound({ viewing }: { viewing: string }) {
  const { detail } = useScreen();
  const round = detail.rounds.find((r) => r.id === currentRoundId(detail));
  if (!round || round.trigger === "process" || round.status !== "done" || detail.autopilot?.status?.startsWith("running")) return null;
  const pick = round.reactions.find((r) => r.kind === "pick");
  const draft = pick && round.drafts.find((d) => d.id === pick.draftId);
  const interpretation = draft && round.interpretations.find((i) => i.id === draft.interpretationId);
  // With nothing picked, the button draws again: none of these was close.
  if (!interpretation) return <DrawNext round={round} pickName={null} />;
  const name = `“${designTitle(interpretation.label, interpretation.answer, 28)}”`;
  return <DrawNext round={round} pickName={viewing === round.id ? name : `${name} (round ${round.number})`} />;
}

function originText(round: Round, detail: Parameters<typeof draftName>[0]): string {
  if (round.trigger === "step" && round.parentDraftId) return `Built on ${round.parentName ?? draftName(detail, round.parentDraftId)}, settled by the last task`;
  if (round.trigger === "process") {
    const from = round.parentDraftId ? `, from ${round.parentName ?? draftName(detail, round.parentDraftId)}` : "";
    return `Agent · ${round.stage ?? "a stage"}${from}`;
  }
  if (round.trigger === "tangent" && round.tangent) return `A provocation from a tangent: ${round.tangent.text}`;
  if (round.trigger === "first" && round.noneClose) return `Drawn again: none of round ${round.noneClose.round ?? "?"}'s designs were close${round.noneClose.missing ? `. Missing: ${round.noneClose.missing}` : ""}`;
  if (round.trigger === "first" && round.number > 1) return "Redrawn from your notes";
  const parent = round.parentName ?? (round.parentDraftId ? draftName(detail, round.parentDraftId) : "");
  if (round.trigger === "pick" && round.parentDraftId) return `Variations of ${parent}`;
  if (round.trigger === "nudge" && round.parentDraftId) {
    const said = (round.triggerReaction?.text ?? "").split("\n").map((t) => `“${t}”`).join(", ");
    return `Nudged ${parent}: ${said}`;
  }
  if (round.trigger === "mix") {
    const sources = [...new Set(round.triggerReaction?.mixSources?.map((p) => p.sourceName) ?? [])];
    return `Mix of ${sources.join(" and ")}`;
  }
  return "";
}

function ReviewCards({ round }: { round: Round }) {
  const { base, reload } = useScreen();
  const action = useAction();
  const kept = round.interpretations.filter((i) => i.status !== "dismissed").length;
  const patch = async (id: string, body: object) => {
    await request(`${base}/interpretations/${id}`, "PATCH", body);
    await reload();
  };
  return (
    <div className="review">
      <div className="review-cards">
        {round.interpretations.map((i) => (
          <ReviewCard key={i.id} interpretation={i} patch={patch} />
        ))}
      </div>
      <div className="actions">
        <button
          className="button primary"
          disabled={action.busy || kept === 0}
          onClick={() =>
            void action.run(async () => {
              await request(`${base}/rounds/${round.id}/draw`, "POST");
              await reload();
            })
          }
        >
          Draw {kept} {kept === 1 ? "draft" : "drafts"}
        </button>
        {action.error && <p className="error">{action.error}</p>}
      </div>
    </div>
  );
}

function ReviewCard({ interpretation: i, patch }: { interpretation: Interpretation; patch: (id: string, body: object) => Promise<void> }) {
  const { notes, onShowNote } = useScreen();
  const [label, setLabel] = useState(i.label);
  const [rationale, setRationale] = useState(i.rationale);
  const dropped = i.status === "dismissed";
  return (
    <article className={`review-card ${dropped ? "dropped" : ""}`}>
      <div className="review-card-head">
        {i.exaggerated && <span className="exaggerated">Exaggerated</span>}
        <button className="link" onClick={() => void patch(i.id, { status: dropped ? "suggested" : "dismissed" })}>
          {dropped ? "Keep" : "Drop"}
        </button>
      </div>
      <input
        className="review-label"
        aria-label={`Label for interpretation ${i.position + 1}`}
        value={label}
        disabled={dropped}
        onChange={(e) => setLabel(e.target.value)}
        onBlur={() => label !== i.label && label.trim() && void patch(i.id, { label })}
      />
      <textarea
        className="review-rationale"
        aria-label={`Rationale for interpretation ${i.position + 1}`}
        rows={3}
        value={rationale}
        disabled={dropped}
        onChange={(e) => setRationale(e.target.value)}
        onBlur={() => rationale !== i.rationale && rationale.trim() && void patch(i.id, { rationale })}
      />
      <Manifests items={i.manifestations} />
      <SourceNotes ids={i.noteIds} notes={notes} onShowNote={onShowNote} />
    </article>
  );
}

/**
 * Drawing on from a pick, floating in reach. It can take a round goal: what the next round
 * should settle. Left empty, the model proposes one.
 */
/** The None close tile opens the draw panel in its "draw again" form. */
const NONE_CLOSE = "fragment:none-close";

function DrawNext({ round, pickName }: { round: Round; pickName: string | null }) {
  const { project, base, reload, blocked, composingThread } = useScreen();
  const action = useAction();
  const [open, setOpen] = useState(false);
  // "next": variations of the pick. "again": none was close, so fresh designs steered away from these.
  const [mode, setMode] = useState<"next" | "again">(pickName ? "next" : "again");
  const [goal, setGoal] = useState("");
  const [missing, setMissing] = useState("");
  const [sameQuestion, setSameQuestion] = useState(true);
  useEffect(() => { if (!pickName) setMode("again"); }, [pickName]);
  // The None close tile opens this panel in its "again" form.
  useEffect(() => {
    const onNoneClose = () => { setMode("again"); setOpen(true); };
    window.addEventListener(NONE_CLOSE, onNoneClose);
    return () => window.removeEventListener(NONE_CLOSE, onNoneClose);
  }, []);
  // Clicking anywhere off the panel, or Escape, closes it. What's typed stays for next time.
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node) && !(e.target as HTMLElement).closest?.(".none-close-tile")) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  // Questions about the pick wait behind the button, counted on it, until the designer opens the panel.
  const waiting = pickName ? round.questions.filter((q) => q.status === "open").length : 0;
  const done = async () => {
    setGoal(""); setMissing(""); setOpen(false);
    await reload();
    document.querySelector(".stage")?.scrollTo({ top: 0, behavior: "smooth" });
  };
  const draw = () => action.run(async () => {
    await request(`${base}/rounds/${round.id}/next`, "POST", { roundGoal: goal.trim() || undefined });
    await done();
  });
  const again = () => action.run(async () => {
    const keep = sameQuestion && !!round.axis;
    await request(`${base}/rounds/${round.id}/again`, "POST", { missing: missing.trim() || undefined, sameQuestion: keep, roundGoal: keep ? undefined : goal.trim() || undefined });
    await done();
  });
  const verb = project.flow === "review" ? "Write" : "Draw";
  const label = mode === "again" ? `${verb} again` : `${verb} 3 variations of ${pickName}`;
  // A new thread being started holds this spot until it's started or cancelled.
  if (composingThread) return null;
  return (
    <div className="fab-wrap" ref={wrap} role="region" aria-label="Next round">
      {(blocked || action.error) && <p className="fab-note">{action.error ?? "Finish the round in progress first."}</p>}
      {open && mode === "next" && (
        <div className="fab-panel">
          <button type="button" className="icon-button fab-close" onClick={() => setOpen(false)} aria-label="Close" title="Close">
            <Icon name="close" />
          </button>
          <PanelQuestions round={round} pickName={pickName!} />
          <form className="fab-goal" onSubmit={(e) => { e.preventDefault(); void draw(); }}>
            <label className="field">
              <span><span className="input-label">Round goal</span> What should this round settle? Optional</span>
              <input className="input designer" autoFocus={waiting === 0} placeholder="e.g. how the tickers show change" value={goal}
                onChange={(e) => setGoal(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setOpen(false)} />
            </label>
            <p className="hint">Leave it empty and the model proposes one from your reactions{round.questions.some((q) => q.status === "answered") ? " and answers" : ""}.</p>
            <div className="margin-actions">
              <button className="button primary" disabled={action.busy || blocked}>{label}</button>
              <button type="button" className="button quiet" onClick={() => setOpen(false)}>Close</button>
            </div>
          </form>
        </div>
      )}
      {open && mode === "again" && (
        <div className="fab-panel">
          <button type="button" className="icon-button fab-close" onClick={() => setOpen(false)} aria-label="Close" title="Close">
            <Icon name="close" />
          </button>
          <form className="fab-goal none-close" onSubmit={(e) => { e.preventDefault(); void again(); }}>
            <h3 className="none-close-title">None close</h3>
            <p className="hint">Fresh designs from your notes, steered away from round {round.number}’s. Your rejections and dislikes carry over.</p>
            <label className="field">
              <span><span className="input-label">What’s missing?</span> Optional</span>
              <input className="input designer" autoFocus placeholder="e.g. none of them feels like handing over cash" value={missing}
                onChange={(e) => setMissing(e.target.value)} />
            </label>
            {round.axis && (
              <div className="none-close-choice" role="radiogroup" aria-label="Which question">
                <label className={`choice ${sameQuestion ? "is-on" : ""}`}>
                  <input type="radio" name="none-close-q" checked={sameQuestion} onChange={() => setSameQuestion(true)} />
                  <span><strong>Same question, new answers</strong><span className="choice-sub">{round.axis}</span></span>
                </label>
                <label className={`choice ${!sameQuestion ? "is-on" : ""}`}>
                  <input type="radio" name="none-close-q" checked={!sameQuestion} onChange={() => setSameQuestion(false)} />
                  <span><strong>Ask a different question</strong><span className="choice-sub">What should the round settle instead?</span></span>
                </label>
              </div>
            )}
            {(!round.axis || !sameQuestion) && (
              <label className="field">
                <span><span className="input-label">Round goal</span> {round.axis ? "" : "Optional"}</span>
                <input className="input designer" placeholder="e.g. whether the ask belongs on the canvas at all" value={goal} onChange={(e) => setGoal(e.target.value)} />
              </label>
            )}
            <div className="margin-actions">
              <button className="button primary" disabled={action.busy || blocked || (!!round.axis && !sameQuestion && !goal.trim())}>{label}</button>
              {pickName
                ? <button type="button" className="button quiet" onClick={() => setMode("next")}>Draw variations of {pickName} instead</button>
                : <button type="button" className="button quiet" onClick={() => setOpen(false)}>Close</button>}
            </div>
          </form>
        </div>
      )}
      {!open && (
        <button className="button primary fab" title={label} disabled={action.busy || blocked} onClick={() => { setMode(pickName ? "next" : "again"); setOpen(true); }}>
          <Icon name={pickName ? "plus" : "redo"} />
          {pickName ? verb : `${verb} again`}
          {(waiting > 0 || (pickName && round.asking === "asking")) && (
            <span className="fab-count">{round.asking === "asking" ? "…" : waiting === 1 ? "1 question" : `${waiting} questions`}</span>
          )}
        </button>
      )}
    </div>
  );
}
