import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { PICK_CHANGED } from "./Bookmarks";
import { designTitle, FRAMES, type Draft, type TradeoffVerdict, type DraftSources, type Interpretation, type Note, type ProcessPart, type Reaction, type Round, type SourceKind } from "../shared/types";
import { request, useAction } from "./api";
import { DraftIframe, Frame, LiveDesign } from "./Frame";
import { Icon } from "./icons";
import { DesignTangents, DesignTangentsPopover } from "./BetweenRounds";
import { useScreen } from "./screenContext";
import { nudgeRequest, usePendingNudges } from "./pendingNudges";
import { Promote } from "./Promote";
import { VERDICTS } from "./verdicts";
import { AnswerChip, ContextCall, Said, type Tone } from "./ContextCall";
import { PickWave } from "./PickWave";
import { markHoverHandlers, useHoveredMark } from "./markHover";
import { ThumbIcon } from "./ThumbIcon";
import { readReactionSoon } from "./readReaction";
import { DitherShadow } from "./DitherShadow";
import { playPickWave } from "./pickWaveEvent";
import { currentRoundId, Elapsed as ElapsedInline, excerpt, letter, Manifests, shortDraftName, shortPath, Thinking } from "./util";

export function SourceNotes({ ids, notes, onShowNote }: { ids: string[]; notes: Note[]; onShowNote: (id: string) => void }) {
  const found = ids.flatMap((id) => {
    const note = notes.find((n) => n.id === id);
    return note ? [note] : [];
  });
  if (found.length === 0) return null;
  return (
    <ul className="sources" aria-label="Source notes">
      {found.map((note) => (
        <li key={note.id}>
          <button className="source designer" onClick={() => onShowNote(note.id)}>
            {excerpt(note, 60)}
          </button>
        </li>
      ))}
    </ul>
  );
}

const KIND_LABEL: Record<SourceKind, string> = {
  thread: "Your thread",
  note: "Note",
  summary: "Summary",
  concept: "Concept",
  connection: "Connection",
  reaction: "Your reaction",
  tangent: "Kept tangent, in the model's words",
  reference: "Reference",
  start_draft: "The draft you started from",
  set_aside: "A direction you set aside",
  recipe: "Your rules and style defaults",
  inspiration: "From an inspiration you kept, in the model's words",
  interpretation: "Your interpretation",
};

type SourcesTab = "notes" | "you" | "model";
const SOURCES_TAB_KEY = "fragment.sourcesTab";

/**
 * Where a design came from, always in view, one side at a time: the notes it was given, what in
 * it traces to the designer, and what the model decided on its own. The tab chosen stays chosen
 * from design to design, so the same side can be compared across them.
 */
function SourcesPanel({ sources, noteIds, sentCount, onShowNote, draft, origin }: {
  sources: DraftSources | null; noteIds: string[]; onShowNote: (id: string) => void; draft: Draft; origin: string;
  /** How many notes the round was sent, all of which every design sees. */
  sentCount: number;
}) {
  const { notes } = useScreen();
  const given = noteIds.flatMap((id) => notes.filter((n) => n.id === id));
  const [tab, setTabState] = useState<SourcesTab>(() => (localStorage.getItem(SOURCES_TAB_KEY) as SourcesTab | null) ?? "you");
  const setTab = (next: SourcesTab) => {
    localStorage.setItem(SOURCES_TAB_KEY, next);
    setTabState(next);
  };
  const tabs: { id: SourcesTab; label: string; count: number | null }[] = [
    { id: "notes", label: "Notes", count: given.length },
    { id: "you", label: "From you", count: sources ? sources.fromYou.length : null },
    { id: "model", label: "From the model", count: sources ? sources.fromModel.length : null },
  ];
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const onKey = (event: ReactKeyboardEvent, index: number) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const next = (index + (event.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length;
    setTab(tabs[next]!.id);
    buttons.current[next]?.focus();
  };
  const unrecorded = <p className="hint">This draft doesn’t say which parts came from you and which from the model. Drafts drawn since Sources was added do.</p>;
  return (
    <section className="details-section sources-panel" aria-label="Sources">
      <h4 className="details-heading">Sources</h4>
      <div className="sources-tabs" role="tablist" aria-label="Sources">
        {tabs.map((t, i) => (
          <button key={t.id} ref={(el) => { buttons.current[i] = el; }} role="tab" id={`sources-tab-${t.id}`}
            aria-selected={tab === t.id} tabIndex={tab === t.id ? 0 : -1}
            className={`sources-tab is-${t.id} ${tab === t.id ? "is-selected" : ""}`}
            onClick={() => setTab(t.id)} onKeyDown={(e) => onKey(e, i)}>
            {t.label}
            {t.count !== null && <span className="sources-count">{t.count}</span>}
          </button>
        ))}
      </div>
      <div role="tabpanel" aria-labelledby={`sources-tab-${tab}`} className={`sources-body is-${tab}`}>
        {tab === "notes" && (
          <p className="hint sources-note-hint">
            {sentCount > 0 && `Every design got all ${sentCount} notes. `}
            {given.length > 0 ? `This one leans most on these ${given.length}.` : "This one doesn’t say which it leans on most."}
          </p>
        )}
        {tab === "notes" && given.length > 0 && (
          <ul className="note-chips">
            {given.map((note) => (
              <li key={note.id}>
                <button className={`note-chip ${note.text.trim() ? "designer" : ""}`} title={note.text || undefined} onClick={() => onShowNote(note.id)}>{excerpt(note, 90)}</button>
              </li>
            ))}
          </ul>
        )}
        {tab === "you" && (!sources ? unrecorded : sources.fromYou.length === 0 ? (
          <p className="hint">Nothing here comes from something you wrote.</p>
        ) : (
          <ul className="sources-list">
            {sources.fromYou.map((item, i) => (
              <li key={i} data-ref={`from-you:${i}`}>
                <span>{item.what}</span>
                <span className="cites">
                  {item.because.map((c, j) => (
                    <span key={j} className="cite">
                      <span className="cite-kind">{KIND_LABEL[c.kind]}</span>
                      {c.text && (c.noteId ? (
                        <button className={`source ${c.kind === "inspiration" || c.kind === "tangent" ? "" : "designer"}`} onClick={() => onShowNote(c.noteId!)}>{c.text}</button>
                      ) : (
                        <span className="designer">{c.text}</span>
                      ))}
                    </span>
                  ))}
                </span>
                <ContextCall draft={draft} at={`from-you:${i}`} about="what it took from you" claim={item.what}
                  ask="What did you mean? (optional)" origin={`what ${origin} took from you`} />
              </li>
            ))}
          </ul>
        ))}
        {tab === "model" && (!sources ? unrecorded : sources.fromModel.length === 0 ? (
          <p className="hint">The model made no choices of its own.</p>
        ) : (
          <ul className="sources-list">
            {sources.fromModel.map((item, i) => (
              <li key={i} data-ref={`from-model:${i}`}>
                <span>{item.what}</span>
                {item.why && <span className="why">{item.why}</span>}
                <ContextCall draft={draft} at={`from-model:${i}`} about="a choice the model made on its own" claim={item.what} ask="What instead? (optional)" origin={`the model's choice in ${origin}`} />
              </li>
            ))}
          </ul>
        ))}
      </div>
    </section>
  );
}

export function draftMarks(round: Round, draftId: string) {
  const of = (kind: string) => round.reactions.find((r) => r.kind === kind && r.draftId === draftId);
  const pick = of("pick");
  return { picked: !!pick, agentPick: pick?.by === "agent" ? pick : null, rejection: of("reject") ?? null };
}

/** Class names for a draft's frame: closest gets an outline, rejected is dimmed. */
export function markClasses(marks: ReturnType<typeof draftMarks>) {
  return [marks.picked ? "is-picked" : "", marks.rejection ? "is-rejected" : ""].join(" ");
}

/** Small labels on a draft's corner, so its state reads at a glance. */
export function DraftBadges({ marks, bookmarked, provocation }: { marks: ReturnType<typeof draftMarks>; bookmarked: boolean; provocation?: boolean }) {
  if (!marks.picked && !marks.rejection && !bookmarked && !provocation) return null;
  return (
    <span className="draft-badges">
      {provocation && <span className="badge badge-provocation">Provocation</span>}
      {marks.picked && <span className={`badge badge-picked ${marks.agentPick ? "is-agent" : ""}`}>{marks.agentPick ? "Agent’s pick" : "Closest"}</span>}
      {marks.rejection && <span className="badge">Rejected</span>}
      {bookmarked && (
        <span className="badge badge-icon" title="Bookmarked">
          <Icon name="bookmark" filled />
        </span>
      )}
    </span>
  );
}

/**
 * The design being looked at, large. A screen shows at its true width and full length, with a
 * line where the device's screen ends; a flow's strip scrolls sideways. Clicking opens it full
 * size, to point at part of it.
 */
export function FocusDesign({ round, draft, interpretation }: { round: Round; draft: Draft; interpretation: Interpretation }) {
  const { project, base, reload, openDraft, detail } = useScreen();
  const isFlow = detail.screen.kind === "flow";
  const retry = useAction();
  const name = `“${designTitle(interpretation.label, interpretation.answer, 28)}”`;
  const marks = draftMarks(round, draft.id);
  const frame = FRAMES[project.device];
  const title = `Draft ${name}: ${interpretation.label}`;
  const fold = !isFlow && draft.docHeight && draft.docHeight > frame.height ? (frame.height / draft.docHeight) * 100 : null;
  // While the pick's wave runs, the picked look holds back; it settles in once the wave has passed.
  const [waving, setWaving] = useState(false);
  // From the pick until the wave's dither covers the screen, the design stays as it was (no bluescale yet).
  const [covering, setCovering] = useState(false);
  return (
    <div className={`focus-design frame-wrap ${markClasses(marks)} ${waving ? "is-waving" : ""} ${covering ? "is-wave-covering" : ""} ${fold !== null && draft.docHeight! > frame.height + 8 ? "scrolls" : ""}`} style={isFlow ? undefined : { maxWidth: frame.width + 2 }}>
      <DraftBadges marks={marks} bookmarked={draft.bookmarked} provocation={round.trigger === "tangent"} />
      {/* Picked: a drop shadow of dither dots, arriving dot by dot once the pick's wave has passed. */}
      {!isFlow && <DitherShadow shown={marks.picked} waving={waving} />}
      <div className={`frame ${isFlow ? "strip" : ""}`}>
        {draft.status === "ready" && (isFlow ? (
          <LiveDesign url={draft.htmlUrl!} title={title} width={draft.docWidth ?? 2400} height={draft.docHeight ?? frame.height} fit="height" />
        ) : draft.htmlUrl ? (
          // The whole design at its length; on mobile the frame shows one device screen of it and scrolls.
          <div className="frame-doc">
            {/* Live, not its screenshot, so it's sharp on high-resolution screens. */}
            <LiveDesign url={draft.htmlUrl} title={title} width={frame.width} height={draft.docHeight ?? frame.height} />
            {/* Picked: the design in bluescale (see .bluescale). */}
            <span className="bluescale" aria-hidden="true" />
            <ContextMarks draft={draft} width={frame.width} />
            <PickWave draftId={draft.id} screenshotUrl={draft.screenshotUrl} onStart={() => { setWaving(true); setCovering(true); }}
              onCovered={() => setCovering(false)} onEnd={() => { setWaving(false); setCovering(false); }} />
            {fold !== null && <div className="focus-fold" style={{ top: `${fold}%` }}><span>Bottom of the screen</span></div>}
            <button className="frame-open" onClick={() => openDraft(draft.id)} aria-label={`View draft ${name} full size and point at it`} />
          </div>
        ) : (
          <Frame device={project.device}><DraftIframe url={draft.htmlUrl!} title={title} /></Frame>
        ))}
        {draft.status === "drawing" && !isFlow && <Frame device={project.device}><ScreenSkeleton device={project.device} /></Frame>}
        {draft.status === "drawing" && isFlow && <div className="skel-strip">{[0, 1, 2, 3].map((i) => <span key={i} className="skel" />)}</div>}
        {draft.status === "failed" && !isFlow && <Frame device={project.device}><div /></Frame>}
        {draft.status === "ready" && (isFlow || !draft.htmlUrl) && (
          <button className="frame-open" onClick={() => openDraft(draft.id)} aria-label={`View draft ${name} full size and point at it`} />
        )}
        {draft.status === "drawing" && (
          <p className="frame-status">
            <Thinking>Drawing</Thinking> <ElapsedInline />
          </p>
        )}
        {draft.status === "failed" && (
          <div className="frame-status failed">
            <p className="error">{draft.error}</p>
            <button className="button" disabled={retry.busy} onClick={() => void retry.run(async () => {
              await request(`${base}/drafts/${draft.id}/retry`, "POST");
              await reload();
            })}>
              Draw again
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * A screen-shaped placeholder while a design draws: a header, a title, the main object, a few
 * rows and an action, laid out at the device's size, with a light sweep moving through it.
 */
export function ScreenSkeleton({ device }: { device: "mobile" | "desktop" }) {
  return (
    <div className={`screen-skeleton ${device}`} aria-hidden="true">
      <span className="skel sk-bar" />
      <span className="skel sk-title" />
      <span className="skel sk-line" />
      <span className="skel sk-hero" />
      <span className="skel sk-row" />
      <span className="skel sk-row" />
      <span className="skel sk-row short" />
      <span className="skel sk-action" />
    </div>
  );
}

/** One of a round's designs, as a tab: a small picture of it, its letter and name, and how it was judged. */
export function DraftTab({ round, draft, interpretation, selected, onSelect }: {
  round: Round; draft: Draft; interpretation: Interpretation; selected: boolean; onSelect: () => void;
}) {
  const { detail } = useScreen();
  const marks = draftMarks(round, draft.id);
  const isFlow = detail.screen.kind === "flow";
  const status = draft.status === "drawing" ? "Drawing" : draft.status === "failed" ? "Couldn’t draw it" : null;
  return (
    <button role="tab" aria-selected={selected} tabIndex={selected ? 0 : -1} onClick={onSelect}
      aria-label={[interpretation.answer ?? interpretation.label,
        marks.picked ? (marks.agentPick ? "the agent's pick" : "Closest") : "", marks.rejection ? "rejected" : "", draft.bookmarked ? "bookmarked" : "", status ?? ""].filter(Boolean).join(", ")}
      title={[interpretation.answer ?? interpretation.label, draft.parti?.idea, interpretation.exaggerated ? "Exaggerated on purpose" : ""].filter(Boolean).join("\n")}
      className={`draft-tab is-parti-tab ${selected ? "is-selected" : ""} ${marks.picked ? "is-picked" : ""} ${marks.rejection ? "is-rejected" : ""} ${isFlow ? "is-flow" : ""}`}>
      {/* The tab is the design's parti: its organizing idea as a sketch. Its name and answer are beside the design. */}
      {/* Closest: the parti turns to bluescale, as the design does. */}
      <span className={`tab-thumb ${draft.parti ? "is-parti" : ""} ${marks.picked ? "is-bluescale" : ""}`}>
        {draft.parti ? <img src={partiSrc(draft.parti.svg)} alt="" />
          : draft.screenshotUrl ? <img src={draft.screenshotUrl} alt="" /> : draft.status === "drawing" ? <span className="skel tab-skel" aria-hidden="true" /> : <span className="tab-thumb-status">{status ?? ""}</span>}
      </span>
      {draft.bookmarked && <span className="tab-bookmark" aria-hidden="true"><Icon name="bookmark" filled /></span>}
    </button>
  );
}

type Panel = null | "react" | "reject" | "nudge" | "tangents";

/**
 * What a design is and what to do with it, beside it: its name and the actions on it first,
 * then why it is the way it is, where it came from, and your reactions.
 */
export function DraftDetails({ round, draft, interpretation, compact, part = "all" }: {
  round: Round; draft: Draft; interpretation: Interpretation; compact?: boolean;
  /** In a round, the actions sit on the design as its toolbar and the rest beside it. */
  part?: "all" | "actions" | "info";
}) {
  const { base, reload, onShowNote, blocked, startThreadFrom, detail, project } = useScreen();
  // On an earlier round, building on a draft means going back to it.
  const earlier = round.trigger !== "tangent" && round.trigger !== "process" && currentRoundId(detail) !== round.id;
  const [comment, setComment] = useState("");
  const [panel, setPanel] = useState<Panel>(null);
  const [panelText, setPanelText] = useState("");
  const action = useAction();
  const name = `“${designTitle(interpretation.label, interpretation.answer, 28)}”`;
  const marks = draftMarks(round, draft.id);
  const reactions = round.reactions.filter((r) => r.draftId === draft.id && r.kind !== "pick");
  const [nudges, setNudges] = usePendingNudges(draft.id);

  // Reactions are then read as calls on the design's context, in the background.
  const post = (url: string, body?: object) =>
    action.run(async () => {
      const posted = await request(url, "POST", body);
      await reload();
      if (/\/(comments|reject|nudge)$/.test(url)) readReactionSoon(base, posted, reload);
    });

  const submitComment = (event: FormEvent) => {
    event.preventDefault();
    if (!comment.trim()) return;
    void post(`${base}/drafts/${draft.id}/comments`, { text: comment }).then(() => {
      setComment("");
      setPanel(null);
    });
  };

  const submitPanel = (event: FormEvent) => {
    event.preventDefault();
    if (!panelText.trim()) return;
    void post(`${base}/drafts/${draft.id}/reject`, { text: panelText }).then(() => {
      setPanel(null);
      setPanelText("");
    });
  };

  // Nudges collect on the draft until the designer draws them together.
  const drawNudges = () => {
    if (nudges.length === 0) return;
    void post(`${base}/drafts/${draft.id}/nudge`, nudgeRequest(nudges)).then(() => {
      setNudges([]);
      setPanel(null);
      setPanelText("");
      document.querySelector<HTMLDialogElement>("dialog[open]")?.close();
      document.querySelector(".stage")?.scrollTo({ top: 0, behavior: "smooth" });
    });
  };

  const togglePanel = (next: Panel) => {
    setPanel(panel === next ? null : next);
    setPanelText("");
  };

  const ready = draft.status === "ready";
  const actionsBlock = ready && (
    <>
          <div className="draft-actions">
            {round.trigger !== "tangent" && (round.trigger !== "process" || pickable(round)) && <button
              className={`button ${marks.picked && !marks.agentPick ? "pick-on" : ""}`}
              aria-pressed={marks.picked && !marks.agentPick}
              disabled={action.busy}
              onClick={() => {
                // Picking (not taking a pick back) sends the wave down the design.
                if (!marks.picked || marks.agentPick) playPickWave(draft.id);
                void post(`${base}/drafts/${draft.id}/pick`).then(() => window.dispatchEvent(new Event(PICK_CHANGED)));
              }}
            >
              {/* Both labels share one cell, so the button keeps its width when it toggles. */}
              <span className="swap-label">
                <span aria-hidden={!(marks.picked && !marks.agentPick)} className={marks.picked && !marks.agentPick ? "" : "is-hidden"}>Closest</span>
                <span aria-hidden={marks.picked && !marks.agentPick} className={marks.picked && !marks.agentPick ? "is-hidden" : ""}>Pick as closest</span>
              </span>
            </button>}
            <button
              className={`button ${draft.bookmarked ? "bookmark-on" : ""}`}
              aria-pressed={draft.bookmarked}
              disabled={action.busy}
              onClick={() => void post(`${base}/drafts/${draft.id}/bookmark`)}
            >
              <Icon name="bookmark" filled={draft.bookmarked} />
              {draft.bookmarked ? "Bookmarked" : "Bookmark"}
            </button>
            <button className={`button ${panel === "react" ? "is-open" : ""}`} aria-expanded={panel === "react"} onClick={() => setPanel(panel === "react" ? null : "react")}>
              Add reaction
            </button>
            <DraftMenu
              label={`More for draft ${name}`}
              items={[
                { label: nudges.length ? `Nudge (${nudges.length} waiting)` : "Nudge", hint: "Say what needs to change. It waits with your other nudges until you draw them", onSelect: () => togglePanel("nudge") },
                ...(!marks.rejection ? [{ label: "Reject", onSelect: () => togglePanel("reject") }] : []),
                ...(earlier
                  ? [{
                      label: "Continue from here",
                      hint: blocked ? "Once the round in progress finishes" : "3 variations of it. Later rounds fold away, kept.",
                      onSelect: () =>
                        void action.run(async () => {
                          await request(`${base}/drafts/${draft.id}/variations`, "POST");
                          document.querySelector<HTMLDialogElement>("dialog[open]")?.close();
                          await reload();
                          document.querySelector(".stage")?.scrollTo({ top: 0, behavior: "smooth" });
                        }),
                    }]
                  : []),
                ...(round.trigger !== "tangent" ? [{
                  label: "Tangents",
                  hint: "Provocations that push this design somewhere new, as on the canvas",
                  onSelect: () => togglePanel("tangents"),
                }] : []),
                ...(detail.screen.kind === "screen" ? [{
                  label: "Start a flow from this",
                  hint: "A new flow whose first step is this design",
                  onSelect: () => {
                    document.querySelector<HTMLDialogElement>("dialog[open]")?.close();
                    window.location.hash = `#/p/${project.id}/call/flow/${draft.id}`;
                  },
                }] : []),
                {
                  label: "Start a thread from this",
                  hint: "Branch: 3 variations of it in a new thread, toward the goal you give it",
                  onSelect: () => {
                    document.querySelector<HTMLDialogElement>("dialog[open]")?.close();
                    startThreadFrom({ id: draft.id, name: `${round.number}${name}` });
                  },
                },
              ]}
            />
            {panel === "tangents" && <DesignTangentsPopover draft={draft} name={name} onClose={() => setPanel(null)} />}
            {panel === "nudge" && (
              <NudgePopover name={name} onAdd={(text) => { setNudges([...nudges, { text }]); setPanel(null); }} onClose={() => setPanel(null)} />
            )}
          </div>
          <div className="design-bar-panels">
          {panel === "react" && (
            <form className="comment-form react-form" onSubmit={submitComment}>
              <textarea
                className="input designer"
                autoFocus
                aria-label={`Your reaction to draft ${name}`}
                rows={3}
                placeholder="What do you see? How close is it to the goal?"
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) submitComment(e);
                  if (e.key === "Escape") setPanel(null);
                }}
              />
              <div className="margin-actions">
                <button className="button primary" disabled={action.busy || !comment.trim()}>Add reaction</button>
                <button type="button" className="button quiet" onClick={() => setPanel(null)}>Cancel</button>
                <span className="hint">To react to one part, click the design and point at it.</span>
              </div>
            </form>
          )}

          {panel === "reject" && (
            <form className="inline-form" onSubmit={submitPanel}>
              <input
                className="input designer"
                autoFocus
                aria-label={`Why draft ${name} is wrong`}
                placeholder="Why is it wrong?"
                value={panelText}
                onChange={(e) => setPanelText(e.target.value)}
                onKeyDown={(e) => e.key === "Escape" && setPanel(null)}
              />
              <button className="button" disabled={action.busy || !panelText.trim()}>
                Reject
              </button>
            </form>
          )}

          </div>
    </>
  );
  if (part === "actions") {
    return ready ? (
      <div className="design-bar-wrap">
        {actionsBlock}
        {action.error && <p className="error">{action.error}</p>}
      </div>
    ) : null;
  }
  return (
    <div className={`draft-details ${compact ? "is-compact" : ""}`} {...markHoverHandlers(draft.id)}>
      {/* Beside its tab, the design's name is already in view; the full-size view shows it. */}
      <header className={`details-head ${compact ? "" : "sr-only"}`}>
        <h3>
          {interpretation.label}
        </h3>
        {interpretation.exaggerated && <p className="exaggerated">{round.trigger === "process" ? "The agent’s wildcard" : "Exaggerated on purpose"}</p>}
      </header>
      {part === "all" && actionsBlock}
      {/* The option's answer to the round's question, as on its tab: the first thing to read about it. */}
      {(interpretation.answer || draft.parti) && <p className="design-answer">{interpretation.answer ?? draft.parti!.idea}</p>}
      {(() => {
        const apart = apartLine(draft, interpretation.answer ?? draft.parti?.idea ?? null);
        return apart ? <p className="design-apart">{apart}</p> : null;
      })()}
      {/* The option that fills the thread's slot says so, in the slot's words. */}
      {interpretation.slot && (
        <p className="design-slot" title="The kind of option every fresh round includes, set in the Harness">
          <span className="ctx-label">Fills your slot</span> <span className="designer">{interpretation.slot}</span>
        </p>
      )}
      {/* What you said about it, first: your own words lead, before anything the model says. */}
      {ready && (nudges.length > 0 || reactions.some((r) => ["comment", "point", "nudge"].includes(r.kind))) && (
        <section className="details-section" aria-label="Your reactions">
          <h4 className="details-heading">Your reactions</h4>
          {nudges.length > 0 && (
            <div className="reaction-box waiting-box">
              <span className="reaction-kind">{nudges.length === 1 ? "Nudge waiting to be drawn" : `${nudges.length} nudges waiting to be drawn`}</span>
              <ul className="waiting-lines">
                {nudges.map((n, i) => (
                  <li key={i}>
                    <span>
                      {n.part && <span className="element-path">On {n.part}: </span>}
                      <span className="designer">{n.text}</span>
                    </span>
                    <button className="icon-button reaction-remove" aria-label={`Remove nudge: ${n.text}`} title="Remove" onClick={() => setNudges(nudges.filter((_, j) => j !== i))}>
                      <Icon name="close" />
                    </button>
                  </li>
                ))}
              </ul>
              <button className="button primary small" disabled={action.busy || blocked} onClick={drawNudges}>
                {nudges.length > 1 ? "Draw 3 with these nudges" : "Draw 3 like this"}
              </button>
            </div>
          )}
          <ReactionList reactions={reactions} readings={draft.readings} />
        </section>
      )}
      {ready && <>
          {marks.rejection && (
            <p className="rejection">
              Rejected: <span className="designer">{marks.rejection.text}</span>{" "}
              <button className="link" onClick={() => void action.run(async () => {
                await request(`${base}/reactions/${marks.rejection!.id}`, "DELETE");
                await reload();
              })}>
                Undo
              </button>{" "}
              <PromoteMenu text={marks.rejection.text} id={marks.rejection.id} polarity="dont" origin={`your rejection of ${name}, round ${round.number}`} />
              <ReadAs readings={draft.readings.filter((x) => x.reactionId === marks.rejection!.id)} />
            </p>
          )}
      </>}
      {/* The few things that want your call, then. Everything below is reading, with thumbs. */}
      {ready && <NeedsYou draft={draft} origin={`your call on ${name}, round ${round.number}`} />}
      {part === "info" && <DesignTangents draft={draft} name={name} open={false} />}
      {marks.agentPick && (
        <p className="agent-pick" title="Picked by the agent on Autopilot. Pick another to overrule it.">
          <span className="agent-pick-label">The agent’s pick</span> {marks.agentPick.text}
        </p>
      )}
      {/* Why it's this way, in the model's words (or the designer's, when they wrote the direction). */}
      <section className="ctx-card ctx-rationale" aria-label="Rationale">
        <h4 className="details-heading">Rationale</h4>
        <div className="design-why">
          <p className={interpretation.source === "designer" ? "rationale designer" : "rationale"}>{interpretation.rationale}</p>
          {ready && interpretation.source !== "designer" && interpretation.rationale && (
            <ContextCall draft={draft} at="why" about="why this design is the way it is" claim={interpretation.rationale}
              ask="What’s the idea, then? (optional)" origin={`why ${name} of round ${round.number} is this way`} />
          )}
          <Manifests items={interpretation.manifestations} after={ready ? (m) => (
            <ContextCall draft={draft} at={`concept:${m.id}`} about={`how it shows your concept “${m.conceptName}”`} claim={m.description}
              ask="How should it show it? (optional)" origin={`how ${name} of round ${round.number} shows ${m.conceptName}`} />
          ) : undefined} />
        </div>
      </section>
      {/* How it's used: after why it's this way, since a still can't show it. */}
      {ready && <InteractionFlow draft={draft} origin={`${name} of round ${round.number}`} />}
      {draft.tradeoffs.length > 0 && (
      <section className="ctx-card ctx-design" aria-label="Trade-offs">
        {(
          <div className="ctx-tradeoff">
            <h4 className="details-heading">{"Trade-offs"}</h4>
            <ol className="tradeoff-list">
              {draft.tradeoffs.map((_, i) => <TradeoffItem key={i} draft={draft} index={i} origin={`your call on ${name}, round ${round.number}`} />)}
            </ol>

          </div>
        )}
      </section>
      )}
      {draft.changes.length > 0 && (
        <section className="ctx-card" aria-label="What changed">
          <h4 className="details-heading">Changed from {round.parentDraftId ? shortDraftName(detail, round.parentDraftId) : "the design it builds on"}</h4>
          <ul className="ctx-changes">
            {draft.changes.map((c, i) => (
              <li key={i} data-ref={`change:${i}`}>
                <span>{c}</span>
                {ready && <ContextCall draft={draft} at={`change:${i}`} about={`a change from ${round.parentDraftId ? shortDraftName(detail, round.parentDraftId) : "the design it builds on"}`} claim={c} ask="What instead? (optional)" origin={`a change in ${name} of round ${round.number}`} />}
              </li>
            ))}
          </ul>
        </section>
      )}
      {ready && draft.assumptions.length > 0 && <Assumptions draft={draft} />}
      {compact && <Parti draft={draft} />}
      {ready && <SourcesPanel sources={draft.sources} noteIds={interpretation.noteIds} sentCount={round.noteIds.length} onShowNote={onShowNote} draft={draft} origin={`${name} of round ${round.number}`} />}
      {round.trigger === "process" && <Checks round={round} draft={draft} />}
      {action.error && <p className="error">{action.error}</p>}
    </div>
  );
}

/** What a reaction was read as: each call it settled, quietly, with an undo. */
function ReadAs({ readings }: { readings: Draft["readings"] }) {
  const { base, reload } = useScreen();
  const action = useAction();
  if (readings.length === 0) return null;
  return (
    <span className="read-as">
      {readings.map((x) => (
        <span key={x.questionId} className="read-as-item">
          <span className="ctx-label">Read as</span> {x.label}
          <button className="icon-button read-as-undo" aria-label={`Undo: ${x.label}`} title="Not what I meant: undo this" disabled={action.busy}
            onClick={() => void action.run(async () => {
              await request(`${base}/direction/question/${x.questionId}`, "DELETE");
              await reload();
            })}>
            <Icon name="close" />
          </button>
        </span>
      ))}
    </span>
  );
}

function ReactionList({ reactions, readings = [] }: { reactions: Reaction[]; readings?: Draft["readings"] }) {
  const { base, reload, detail, openDraft } = useScreen();
  const visible = reactions.filter((r) => r.kind === "comment" || r.kind === "point" || r.kind === "nudge");
  if (visible.length === 0) return null;
  const remove = async (id: string) => {
    await request(`${base}/reactions/${id}`, "DELETE");
    await reload();
  };
  const nudgeRound = (id: string) => detail.rounds.find((r) => r.triggerReaction?.id === id);
  const roundOf = (draftId: string) => detail.rounds.find((r) => r.drafts.some((d) => d.id === draftId))?.number;
  return (
    <ul className="comments">
      {visible.map((r) => (
        <li key={r.id} className={`reaction reaction-${r.kind}`}>
          {r.kind === "point" && r.cropUrl && (
            <button className="point-thumb" onClick={() => openDraft(r.draftId)} aria-label="Open the draft at this point">
              <img src={r.cropUrl} alt="" />
            </button>
          )}
          {r.kind !== "nudge" && (
            <button className="icon-button reaction-remove" aria-label="Delete reaction" title="Delete" onClick={() => void remove(r.id)}>
              <Icon name="close" />
            </button>
          )}
          <span>
            {r.kind === "nudge" && <span className="reaction-kind">Nudged: </span>}
            {r.kind === "nudge" && r.text.includes("\n") ? (
              <ul className="nudge-lines">
                {r.text.split("\n").map((line, i) => <li key={i} className="designer">{line}</li>)}
              </ul>
            ) : (
              <span className="designer">{r.text}</span>
            )}
            {r.kind === "point" && r.elementPath && <span className="element-path"> on {shortPath(r.elementPath)}</span>}
            {r.kind === "nudge" && nudgeRound(r.id) && <span className="element-path"> (round {nudgeRound(r.id)!.number})</span>}
            <ReadAs readings={readings.filter((x) => x.reactionId === r.id)} />
            {r.kind !== "nudge" && (
              <span className="reaction-actions">
                <PromoteMenu text={r.text} id={r.id} origin={`your ${r.kind === "point" ? "point" : "comment"}, round ${roundOf(r.draftId) ?? "?"}`} />
              </span>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}

interface MenuItem {
  label: string;
  hint?: string;
  onSelect: () => void;
}

/** The "⋯" menu for a draft's less frequent actions. */
/**
 * A nudge for the whole design, from its ⋯ menu: the same card as a nudge on a part in the full-size
 * view, without the React/Nudge switch. It joins the waiting nudges in Your reactions.
 */
function NudgePopover({ name, onAdd, onClose }: { name: string; onAdd: (text: string) => void; onClose: () => void }) {
  const [text, setText] = useState("");
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDown = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && onClose();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [onClose]);
  const add = () => text.trim() && onAdd(text.trim());
  return (
    <div ref={box} className="point-card nudge-popover" role="dialog" aria-label={`Nudge ${name}`}>
      <p className="point-card-at">Nudge this design</p>
      <form onSubmit={(e) => { e.preventDefault(); add(); }}>
        <textarea className="input designer" autoFocus rows={3} value={text} onChange={(e) => setText(e.target.value)}
          aria-label={`How ${name} should change`} placeholder="How it should change, e.g. same, but airier"
          onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); add(); } }} />
        <p className="hint point-card-hint">Joins your waiting nudges. Draw them together from Your reactions.</p>
        <div className="point-card-actions">
          <button className="button primary small" disabled={!text.trim()}>Add nudge</button>
        </div>
      </form>
      <button type="button" className="icon-button point-card-close" onClick={onClose} aria-label="Close" title="Close (Esc)"><Icon name="close" /></button>
    </div>
  );
}

function DraftMenu({ label, items }: { label: string; items: MenuItem[] }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // Inside the lightbox, Escape should close the menu, not the lightbox.
      e.preventDefault();
      setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open]);
  return (
    <div className="draft-menu" ref={box}>
      <button className="button icon-only" aria-label={label} title="More" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="more" filled />
      </button>
      {open && (
        <ul className="menu" role="menu">
          {items.map((item) => (
            <li key={item.label} role="none">
              <button
                role="menuitem"
                className="menu-item"
                onClick={() => {
                  setOpen(false);
                  item.onSelect();
                }}
              >
                {item.label}
                {item.hint && <span className="menu-hint">{item.hint}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * How the design is used, which a still can't show: its interactions as a flow, in the order
 * someone meets them. One step at a time, so it stays compact; each can be answered.
 */
function InteractionFlow({ draft, origin }: { draft: Draft; origin: string }) {
  const steps = draft.interactions ?? [];
  const [at, setAt] = useState(0);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  if (steps.length === 0) return null;
  const i = Math.min(at, steps.length - 1);
  const step = steps[i]!;
  const go = (n: number) => {
    const next = (n + steps.length) % steps.length;
    setAt(next);
    tabs.current[next]?.focus();
  };
  const onKey = (e: ReactKeyboardEvent, n: number) => {
    if (e.key === "ArrowRight" || e.key === "ArrowDown") { e.preventDefault(); go(n + 1); }
    if (e.key === "ArrowLeft" || e.key === "ArrowUp") { e.preventDefault(); go(n - 1); }
  };
  const said = (n: number) => draft.calls.find((c) => c.ref === `interaction:${n}`)?.verdict;
  return (
    <section className="ctx-card interaction-flow" aria-label="Interactions">
      <div className="flow-head">
        <h4 className="details-heading">Interactions</h4>
        <span className="flow-count">{steps.length === 1 ? "1 interaction" : `Step ${i + 1} of ${steps.length}`}</span>
      </div>
      <ol className="flow-track" role="tablist" aria-label="Interactions, in order">
        {steps.map((s, n) => (
          <li key={n} data-ref={`interaction:${n}`} className={`flow-step ${n === i ? "is-current" : ""} ${n < i ? "is-past" : ""}`}>
            <button ref={(el) => { tabs.current[n] = el; }} role="tab" id={`flow-${draft.id}-${n}`} aria-selected={n === i} tabIndex={n === i ? 0 : -1}
              onClick={() => setAt(n)} onKeyDown={(e) => onKey(e, n)} title={s.does}>
              <span className={`flow-dot ${said(n) ? `is-said is-${said(n)}` : ""}`} aria-hidden="true">
                {said(n) ? <Icon name={said(n) === "yes" ? "check" : "close"} /> : n + 1}
              </span>
              <span className="flow-what">{s.what}</span>
            </button>
          </li>
        ))}
      </ol>
      <div className="flow-detail" data-ref={`interaction:${i}`} role="tabpanel" aria-labelledby={`flow-${draft.id}-${i}`} key={i}>
        <p className="flow-does">{step.does}</p>
        <ContextCall draft={draft} at={`interaction:${i}`} about={`what using “${step.what}” does`} claim={step.does}
          ask="What should it do? (optional)" origin={`an interaction in ${origin}`} />
      </div>
    </section>
  );
}

/**
 * The design's organizing idea, as the model reads it: a small diagram and a line. Shown as
 * an image, so the model-written SVG can't run anything.
 */
function Parti({ draft }: { draft: Draft }) {
  const { base, reload } = useScreen();
  const sketch = useAction();
  if (draft.status !== "ready") return null;
  if (!draft.parti) {
    return (
      <div className="parti parti-missing">
        <button
          className="link"
          disabled={sketch.busy}
          onClick={() =>
            void sketch.run(async () => {
              await request(`${base}/drafts/${draft.id}/parti`, "POST");
              await reload();
            })
          }
        >
          {sketch.busy ? <Thinking>Sketching its parti</Thinking> : "Sketch its parti"}
        </button>
        {sketch.busy && <ElapsedInline />}
        {sketch.error && <p className="error">{sketch.error}</p>}
      </div>
    );
  }
  return <PartiFigure parti={draft.parti} />;
}

export function partiSrc(svg: string) {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg.replaceAll("currentColor", "#374151"))}`;
}

export function PartiFigure({ parti }: { parti: { idea: string; svg: string } }) {
  return (
    <figure className="parti" title="Parti: the model's reading of this design's organizing idea">
      <img className="parti-sketch" src={partiSrc(parti.svg)} alt="" />
      <figcaption>
        <span className="parti-idea">{parti.idea}</span>
        <span className="parti-by">Parti, from the model</span>
      </figcaption>
    </figure>
  );
}

/** How an agent's design held up: the agent's checks of its own gates, and the designer's judgments of theirs. */
function Checks({ round, draft }: { round: Round; draft: Draft }) {
  const { detail, base, reload } = useScreen();
  const process = detail.process?.id === round.processId ? detail.process : null;
  const parts = process?.parts ?? [];
  const results = draft.checks?.results ?? [];
  const agent = results.filter((r) => r.by !== "designer");
  const yours = yoursAt(parts, round);
  const action = useAction();
  const [failing, setFailing] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const judge = (partId: string, pass: boolean | null, why = "") =>
    action.run(async () => {
      await request(`${base}/drafts/${draft.id}/judgements`, "PUT", { partId, pass, note: why });
      setFailing(null);
      setNote("");
      await reload();
    });
  const coverage = draft.checks?.coverage ?? [];
  const unresolved = draft.checks?.unresolved ?? [];
  if (draft.status !== "ready" || (agent.length === 0 && yours.length === 0 && coverage.length === 0)) return null;
  return (
    <section className="draft-checks" aria-label="How it held up">
      {draft.dropped && <p className="dropped-tag">The agent dropped this one as weaker. You’re seeing it because you asked.</p>}
      {round.stageKind === "interaction" && <p className="hint">A storyboard: open it full size to step through every frame.</p>}
      {coverage.length > 0 && (
        <>
          <h4>How it carries your concepts</h4>
          <ul className="coverage">
            {coverage.map((c) => (
              <li key={c.concept} className={`is-${c.status}`}>
                <span className="coverage-status">{c.status === "expressed" ? "Carried" : c.status === "partial" ? "Partly" : "Missing"}</span>
                <span><strong className="designer">{c.concept}</strong> {c.how}</span>
              </li>
            ))}
          </ul>
          <p className="hint">The agent’s reading.</p>
        </>
      )}
      {unresolved.length > 0 && (
        <>
          <h4>What it couldn’t fix</h4>
          <ul className="unresolved">{unresolved.map((u) => <li key={u}>{u}</li>)}</ul>
        </>
      )}
      {yours.length > 0 && (
        <>
          <h4>Your judgment</h4>
          <ul>
            {yours.map((p) => {
              const mine = results.find((r) => r.partId === p.id && r.by === "designer");
              return (
                <li key={p.id} className="judge-row">
                  <span className="judge-title">{p.title}</span>
                  <span className="judge-buttons" role="radiogroup" aria-label={p.title}>
                    <button role="radio" aria-checked={mine?.pass === true} className={`chip ${mine?.pass === true ? "is-on" : ""}`} disabled={action.busy}
                      onClick={() => void judge(p.id, mine?.pass === true ? null : true)}>Passes</button>
                    <button role="radio" aria-checked={mine?.pass === false} className={`chip ${mine?.pass === false ? "is-on is-fail" : ""}`} disabled={action.busy}
                      onClick={() => (mine?.pass === false ? void judge(p.id, null) : setFailing(p.id))}>Fails</button>
                  </span>
                  {mine?.pass === false && mine.note && <span className="judge-note designer">{mine.note}</span>}
                  {failing === p.id && (
                    <form className="inline-form judge-why" onSubmit={(e) => { e.preventDefault(); void judge(p.id, false, note); }}>
                      <input className="input designer" autoFocus placeholder="Why, in a line (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
                      <button className="button">Fails</button>
                    </form>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
      {agent.length > 0 && (
        <>
          <h4>The agent checked</h4>
          <ul>
            {agent.map((r) => (
              <li key={r.partId} className={r.pass ? "is-passed" : "is-failing"}>
                <span className="check-mark">{r.pass ? <Icon name="check" /> : <Icon name="close" />}</span>
                <span>
                  <strong>{parts.find((p) => p.id === r.partId)?.title ?? "A part since removed"}</strong> {r.note}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      {(draft.checks?.log.length ?? 0) > 1 && (
        <details>
          <summary>{draft.checks!.passes === 1 ? "1 pass" : `${draft.checks!.passes} passes`}</summary>
          <ol>{draft.checks!.log.map((line, i) => <li key={i}>{line}</li>)}</ol>
        </details>
      )}
      {action.error && <p className="error">{action.error}</p>}
    </section>
  );
}

/** In agent work, designs are picked to build on in the layers that draw candidates. States sets its standard from the turn. */
function pickable(round: Round): boolean {
  return ["direction", "interaction", "structure", "ui", "explore-first", "explore-push"].includes(round.stageKind ?? "");
}

/** The gates and checks the designer judges at this round's layer: those for every layer, and those for it. */
function yoursAt(parts: ProcessPart[], round: Round): ProcessPart[] {
  const k = round.stageKind;
  const layer = k === "key-frame" || k === "rest" || k === "rework" ? "states" : k === "explore-first" || k === "explore-push" ? "direction" : k;
  return parts.filter((p) => p.included && (p.kind === "gate" || p.kind === "loop" || p.kind === "check") && p.owner === "designer" && (p.layer === null || p.layer === layer));
}

/** What a design decided without the designer, asked back. "Keep it" or an answer goes into the next round. */
const askedAlternatives = new Set<string>();
function Assumptions({ draft }: { draft: Draft }) {
  const { base, reload } = useScreen();
  // Assumptions from before each came with a second choice get one, asked for once.
  useEffect(() => {
    if (askedAlternatives.has(draft.id) || !draft.assumptions.some((a) => !a.alternative && !a.answer)) return;
    askedAlternatives.add(draft.id);
    void request(`${base}/drafts/${draft.id}/assumptions/alternatives`, "POST").then(() => reload(), () => undefined);
  }, [draft.id, draft.assumptions, base, reload]);
  return (
    <section className="ctx-card ctx-assumptions" aria-label="Assumptions">
      <h4 className="details-heading">Assumptions</h4>
      <ul>{draft.assumptions.map((a, i) => <AssumptionItem key={i} draft={draft} index={i} />)}</ul>
      <p className="hint">The model decided these without you.</p>
    </section>
  );
}

function AssumptionItem({ draft, index, full = false }: { draft: Draft; index: number; full?: boolean }) {
  const { base, reload } = useScreen();
  const a = draft.assumptions[index]!;
  const [writing, setWriting] = useState(false);
  const [text, setText] = useState("");
  const action = useAction();
  // thumb: a quick like or dislike, which the rounds after weigh rather than follow.
  const answer = (value: string | null, thumb = false) => action.run(async () => {
    await request(`${base}/drafts/${draft.id}/assumptions/${index}`, "POST", { answer: value, thumb });
    setWriting(false);
    setText("");
    await reload();
  });
  const close = () => { setWriting(false); setText(""); };
  // What the designer settled on: the model's choice ("yes"), the alternative, or their own words.
  const chose = a.answer === "yes" ? a.assumed : a.answer;
  // In its section: what it assumed, and a thumb. Up keeps it; down says not this.
  if (!full) {
    const notThis = `I don't like this: ${a.assumed}`;
    const up = a.answer === "yes";
    const down = !!a.answer && a.answer !== "yes";
    return (
      <li data-ref={`assumption:${index}`} className={`assumption ${a.answer ? "is-settled" : ""}`}>
        <p className="assumption-q">{a.question}</p>
        <p className="assumption-chose">
          <span className="ctx-label">It chose</span> {a.assumed}
          {down && a.answer !== notThis && <> <span className="ctx-label">· You said</span> <span className="designer">{a.answer}</span></>}
        </p>
        <span className={`thumbs ${a.answer ? `is-set is-${up ? "yes" : "no"}` : ""}`} role="group" aria-label={`React to: ${a.assumed}`}>
          <button type="button" className={`thumb ${up ? "is-on" : ""}`} aria-pressed={up} disabled={action.busy}
            title={up ? "You like this. Click to take it back." : "I like this"} onClick={() => void answer(up ? null : "yes", true)}>
            <ThumbIcon filled={up} />
          </button>
          <button type="button" className={`thumb ${down ? "is-on" : ""}`} aria-pressed={down} disabled={action.busy}
            title={down ? "You don’t like this. Click to take it back." : "I don’t like this"} onClick={() => void answer(down ? null : notThis, true)}>
            <ThumbIcon down filled={down} />
          </button>
        </span>
        {action.error && <p className="error">{action.error}</p>}
      </li>
    );
  }
  return (
    <li data-ref={`assumption:${index}`} className={`assumption ${a.answer ? "is-settled" : ""}`}>
      <span className="needs-kind">Assumption</span>
      <p className="assumption-q">{a.question}</p>
      {a.answer ? (
        <Said tone={a.answer === "yes" ? "yes" : "other"} label={chose!} note={a.answer === "yes" ? " (what it chose)" : undefined}
          busy={action.busy} onChange={() => void answer(null)}
          rule={{ kind: "rule", polarity: null, text: `${a.question} ${chose}`, ref: `assumption:${draft.id}:${index}:${a.answer}`, origin: "your answer to what a design assumed" }} />
      ) : (
        <>
          {!writing && (
            <div className="context-call assumption-options" role="group" aria-label={a.question}>
              <AnswerChip tone="yes" tag="It chose" label={a.assumed} disabled={action.busy} onClick={() => void answer("yes")} title="Keep what it chose" />
              {a.alternative && <AnswerChip tone="other" tag="Or" label={a.alternative} disabled={action.busy} onClick={() => void answer(a.alternative!)} title="Go the other way" />}
              <AnswerChip tone="no" label="Something else" disabled={action.busy} onClick={() => setWriting(true)} title="Say it in your words" />
            </div>
          )}
          {writing && (
            <form className="inline-form assumption-write" onSubmit={(e) => { e.preventDefault(); if (text.trim()) void answer(text); }}>
              <input className="input designer" autoFocus placeholder="In your words" value={text} onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => e.key === "Escape" && close()} aria-label={`Your answer to: ${a.question}`} />
              <button className="button" disabled={action.busy || !text.trim()}>Answer</button>
              <button type="button" className="button quiet" onClick={close}>Cancel</button>
            </form>
          )}
        </>
      )}
      {action.error && <p className="error">{action.error}</p>}
    </li>
  );
}

/**
 * Needs you: at most three things that genuinely want the designer's call, at the top of the
 * design's details, with full answers. First a trade-off that goes against something they said;
 * then an assumption with a real alternative; then a trade-off not yet weighed. Answered, an item
 * leaves; everything else stays below as reading, with thumbs.
 */
function NeedsYou({ draft, origin }: { draft: Draft; origin: string }) {
  const trades = draft.tradeoffs.map((t, i) => ({ t, i })).filter(({ t }) => t.cost && !t.verdict);
  const items: ({ kind: "trade"; i: number } | { kind: "assume"; i: number })[] = [
    ...trades.filter(({ t }) => t.against).map(({ i }) => ({ kind: "trade" as const, i })),
    ...draft.assumptions.map((a, i) => ({ a, i })).filter(({ a }) => !a.answer && a.alternative).map(({ i }) => ({ kind: "assume" as const, i })),
    ...trades.filter(({ t }) => !t.against).map(({ i }) => ({ kind: "trade" as const, i })),
  ];
  // Three at a time; the rest wait behind a count, so it's clear there's more.
  const [all, setAll] = useState(false);
  if (items.length === 0) return null;
  const shown = all ? items : items.slice(0, 3);
  const more = items.length - shown.length;
  return (
    <section className="ctx-card needs-you" aria-label="Needs you">
      <ul className="needs-you-list">
        {shown.map((it) => it.kind === "trade"
          ? <TradeoffItem key={`t${it.i}`} draft={draft} index={it.i} origin={origin} full />
          : <AssumptionItem key={`a${it.i}`} draft={draft} index={it.i} full />)}
      </ul>
      {more > 0 && (
        <button className="link needs-more" onClick={() => setAll(true)}>{countWord(more, true)} more</button>
      )}
      {all && items.length > 3 && <button className="link needs-more" onClick={() => setAll(false)}>Show fewer</button>}
    </section>
  );
}

/** A count in words under ten (one, two… nine), in numerals from ten. */
const NUMBER_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
function countWord(n: number, capital = false): string {
  const word = n < 10 ? NUMBER_WORDS[n]! : String(n);
  return capital ? word.charAt(0).toUpperCase() + word.slice(1) : word;
}

/** Worth it keeps the trade, not worth it turns it down, have both goes another way. */
const TONE: Record<TradeoffVerdict, Tone> = { worth: "yes", not: "no", both: "other" };

/** The nudge "Have both" waits with, to draw designs that don't make the trade. */
const bothNudge = (favours: string, cost: string) => `Keep ${favours}, without giving up ${cost}`;

/** One trade-off, which the designer weighs: worth it, not worth it, or have both. */
function TradeoffItem({ draft, index, origin, full = false }: { draft: Draft; index: number; origin: string; full?: boolean }) {
  const { base, reload } = useScreen();
  const t = draft.tradeoffs[index]!;
  const action = useAction();
  const [nudges, setNudges] = usePendingNudges(draft.id);
  // thumb: a quick like or dislike, which the rounds after weigh rather than follow.
  const weigh = (verdict: TradeoffVerdict | null, thumb = false) => action.run(async () => {
    await request(`${base}/drafts/${draft.id}/tradeoffs/${index}`, "POST", { verdict, thumb });
    if (t.cost) {
      const nudge = bothNudge(t.favours, t.cost);
      const rest = nudges.filter((n) => n.text !== nudge);
      setNudges(verdict === "both" ? [...rest, { text: nudge }] : rest);
    }
    await reload();
  });
  const said = VERDICTS.find((v) => v.value === t.verdict);
  const rule = t.verdict === "worth" ? `Favour ${t.favours} over ${t.cost}`
    : t.verdict === "not" ? `Don't give up ${t.cost} for ${t.favours}`
    : `Keep ${t.favours} without giving up ${t.cost}`;
  // In its section: the trade, and a thumb. Up is "worth it", down "not worth it"; "have both" lives in Needs you.
  if (!full) {
    const up = t.verdict === "worth";
    const down = t.verdict === "not";
    return (
      <li data-ref={`tradeoff:${index}`} className={`tradeoff ${said ? `is-weighed is-${said.value}` : ""}`}>
        {t.against && (
          <p className="tradeoff-against">
            <span>Goes against what you said{t.against.round ? ` after round ${t.against.round}` : ""}: <span className="designer">{t.against.said}</span></span>
          </p>
        )}
        <dl className="ctx-bet">
          <div className="is-gain"><dt>Gets</dt><dd>{t.favours}</dd></div>
          {t.cost && <div className="is-cost"><dt>Gives up</dt><dd>{t.cost}</dd></div>}
        </dl>
        {t.verdict === "both" && <p className="tradeoff-both"><span className="ctx-label">You said</span> Have both <button className="link ctx-change" disabled={action.busy} onClick={() => void weigh(null)}>Change</button></p>}
        {t.cost && t.verdict !== "both" && (
          <span className={`thumbs ${t.verdict ? `is-set is-${up ? "yes" : "no"}` : ""}`} role="group" aria-label="Is this trade worth it?">
            <button type="button" className={`thumb ${up ? "is-on" : ""}`} aria-pressed={up} disabled={action.busy}
              title={up ? "You like this trade. Click to take it back." : "I like this trade (worth it)"} onClick={() => void weigh(up ? null : "worth", true)}>
              <ThumbIcon filled={up} />
            </button>
            <button type="button" className={`thumb ${down ? "is-on" : ""}`} aria-pressed={down} disabled={action.busy}
              title={down ? "You don’t like this trade. Click to take it back." : "I don’t like this trade (not worth it)"} onClick={() => void weigh(down ? null : "not", true)}>
              <ThumbIcon down filled={down} />
            </button>
          </span>
        )}
        {action.error && <p className="error">{action.error}</p>}
      </li>
    );
  }
  return (
    <li data-ref={`tradeoff:${index}`} className={`tradeoff ${said ? `is-weighed is-${said.value}` : ""}`}>
      <span className="needs-kind">{t.against ? "Trade-off, against what you said" : "Trade-off"}</span>
      {t.against && (
        <p className="tradeoff-against">
          <span>Goes against what you said{t.against.round ? ` after round ${t.against.round}` : ""}: <span className="designer">{t.against.said}</span></span>
        </p>
      )}
      <dl className="ctx-bet">
        <div className="is-gain"><dt>Gets</dt><dd>{t.favours}</dd></div>
        {t.cost && <div className="is-cost"><dt>Gives up</dt><dd>{t.cost}</dd></div>}
      </dl>
      {t.cost && (said ? (
        <Said className="tradeoff-yours" tone={TONE[said.value]} label={said.said} note={said.value === "both" ? ", with a nudge waiting below" : undefined}
          busy={action.busy} onChange={() => void weigh(null)}
          rule={{ kind: "rule", polarity: null, text: rule, ref: `tradeoff:${draft.id}:${index}:${said.value}`, origin }} />
      ) : (
        <div className="context-call tradeoff-verdicts" role="group" aria-label="Is this trade worth it?">
          {VERDICTS.map((v) => (
            <AnswerChip key={v.value} tone={TONE[v.value]} label={v.label} title={v.title} disabled={action.busy} onClick={() => void weigh(v.value)} />
          ))}
        </div>
      ))}
      {action.error && <p className="error">{action.error}</p>}
    </li>
  );
}

/** What a reason the designer gave can become: a rule for every round, a goal, or a task to do. */
function PromoteMenu({ text, id, origin, polarity }: { text: string; id: string; origin: string; polarity?: "dont" }) {
  const { promoted, thread } = useScreen();
  // Once it's in the rules or the goal, the way to put it there goes.
  const isRule = promoted.has(`rule:${id}`);
  const inGoal = promoted.has(`goal:${id}`) || thread.statement.split("\n").some((l) => l.replace(/^\s*[-•]\s*/, "").trim() === text.trim());
  if (isRule && inGoal) return null;
  return (
    <span className="promote-row">
      {!isRule && <Promote label="Make it a rule" title="Every round in this thread follows this" item={{ kind: "rule", polarity: polarity ?? null, text, ref: `rule:${id}`, origin }} />}
      {!inGoal && <Promote label="Add to the thread goal" title="Something every design in this thread works toward" item={{ kind: "goal", text, ref: `goal:${id}`, origin }} />}
    </span>
  );
}

/**
 * Where the line being pointed at in the design's context shows on the design: an outline on each
 * part it's about. If the part is out of view in a frame that scrolls, the frame brings it in.
 */
function ContextMarks({ draft, width }: { draft: Draft; width: number }) {
  const ref = useHoveredMark(draft.id);
  const first = useRef<HTMLSpanElement>(null);
  const boxes = ref ? draft.marks?.[ref] ?? [] : [];
  const height = draft.docHeight;
  useEffect(() => {
    const mark = first.current;
    const frame = mark?.closest<HTMLElement>(".frame");
    if (!mark || !frame || frame.scrollHeight <= frame.clientHeight + 2) return;
    const m = mark.getBoundingClientRect();
    const f = frame.getBoundingClientRect();
    if (m.top >= f.top + 8 && m.bottom <= f.bottom - 8) return;
    frame.scrollTo({ top: frame.scrollTop + (m.top - f.top) - (f.height - Math.min(m.height, f.height * 0.6)) / 2, behavior: "smooth" });
  }, [ref]);
  if (!height || boxes.length === 0) return null;
  return (
    <div className="context-marks" aria-hidden="true" key={ref}>
      {boxes.map((b, i) => (
        <span key={i} ref={i === 0 ? first : undefined} className="context-mark"
          style={{ left: `${(b.x / width) * 100}%`, top: `${(b.y / height) * 100}%`, width: `${(b.width / width) * 100}%`, height: `${(b.height / height) * 100}%` }} />
      ))}
    </div>
  );
}

/** What sets a design apart from the others in its round: its organizing idea, or what it favours when the idea is already shown (`shown`). */
function apartLine(draft: Draft, shown: string | null): string | null {
  const favours = draft.tradeoffs[0] ? `Favours ${draft.tradeoffs[0].favours}${draft.tradeoffs[0].cost ? `, over ${draft.tradeoffs[0].cost}` : ""}` : null;
  return [draft.parti?.idea, favours].find((line) => line && line !== shown) ?? null;
}
