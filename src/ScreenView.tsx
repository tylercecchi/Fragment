import { PROJECT_RENAMED } from "./newProjectEvent";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useThreadSlot } from "./headerSlot";
import type { Bookmark, Note, Project, RecipeItem, SavedPart, ScreenDetail, Thread, ThreadComparison } from "../shared/types";
import { request, useAction, useResource } from "./api";
import { REFERENCES_CHANGED } from "./Bookmarks";
import { BookmarkPicker, FidelitySetting, FlowSetting, NotePicker } from "./CallForm";
import { ContextInspector } from "./ContextInspector";
import { FullSize } from "./FullSize";
import { NextRound, RoundNav, RoundSheet } from "./Round";
import { ThreadComposer, ThreadSwitcher, type ThreadStart } from "./Threads";
import { Approach } from "./canvas/RecipePane";
import { ScreenContext, useScreen, type ScreenCtx } from "./screenContext";
import { findDraft, isActive } from "./util";
import { Icon } from "./icons";
import { YourDirection } from "./YourDirection";

interface ScreenViewProps {
  project: Project;
  /** The thread this screen is being drawn in. */
  thread: Thread;
  threads: Thread[];
  onChooseThread: (id: string) => void;
  onThreadsChanged: () => Promise<void>;
  screenId: string;
  notes: Note[];
  onProjectChange: () => void;
  onShowNote: (id: string) => void;
  onNotesChanged: () => Promise<void>;
  /** Opens this draft full size on arrival, as when coming from the bookmarks shelf. */
  initialDraftId: string | null;
}

export function ScreenView({ project, thread, threads, onChooseThread, onThreadsChanged, screenId, notes, onProjectChange, onShowNote, onNotesChanged, initialDraftId }: ScreenViewProps) {
  const base = `/api/projects/${project.id}`;
  const { data, error, reload } = useResource<ScreenDetail>(
    `${base}/screens/${screenId}?thread=${thread.id}`,
    (detail) => detail.rounds.some((r) => isActive(r) || r.asking === "asking") || detail.autopilot?.status === "running" || ["designing", "running", "finishing"].includes(detail.process?.status ?? ""),
  );
  // References can change from the bookmarks panel while this screen is open.
  useEffect(() => {
    const onChange = () => void reload();
    window.addEventListener(REFERENCES_CHANGED, onChange);
    return () => window.removeEventListener(REFERENCES_CHANGED, onChange);
  }, [reload]);
  // The thread's recipe, so what's already been promoted from these rounds shows as such.
  const recipe = useResource<RecipeItem[]>(`${base}/threads/${thread.id}/recipe`);
  // What's been added to the thread goal from reactions here, so it shows as done.
  const [addedToGoal, setAddedToGoal] = useState<Set<string>>(new Set());
  // Autopilot is a control for this screen: on, it shows the queue of round goals to run.
  const autoKey = `fragment.autopilot.${screenId}`;
  const [autopilot, setAutopilotState] = useState(() => localStorage.getItem(autoKey) === "on");
  const setAutopilot = (on: boolean) => {
    localStorage.setItem(autoKey, on ? "on" : "off");
    setAutopilotState(on);
  };
  const [comparing, setComparing] = useState(false);
  const [composer, setComposer] = useState<ThreadStart | null>(null);
  const savingFidelity = useAction();
  const starting = useAction();
  const startHere = () =>
    starting.run(async () => {
      await request(`${base}/screens/${screenId}/start`, "POST", { threadId: thread.id });
      await reload();
    });
  const [openDraft, setOpenDraft] = useState<string | null>(initialDraftId);
  const [contextRound, setContextRound] = useState<string | null>(null);
  // The round being looked at. A new round comes into view as it starts; a draft opened from
  // elsewhere brings its round with it.
  const [viewing, setViewing] = useState<string | null>(null);
  // The design last looked at full size, so closing it leaves you on that design.
  const [lastOpened, setLastOpened] = useState<string | null>(initialDraftId);
  const latestId = data?.rounds[0]?.id ?? null;
  const seenLatest = useRef<string | null>(null);
  useEffect(() => {
    if (!latestId || seenLatest.current === latestId) return;
    const first = seenLatest.current === null;
    seenLatest.current = latestId;
    const arrivedAt = first && initialDraftId && data ? findDraft(data, initialDraftId)?.round.id : undefined;
    setViewing(arrivedAt ?? latestId);
  }, [latestId, data, initialDraftId]);

  const ctx = useMemo<ScreenCtx | null>(
    () =>
      data && {
        project, detail: data, notes, base, reload, onShowNote, thread, reloadNotes: onNotesChanged,
        startThreadFrom: (draft) => setComposer({ fromDraft: draft }),
        composingThread: composer !== null,
        blocked: data.rounds.some((r) => isActive(r) || r.status === "review"),
        openDraft: setOpenDraft,
        openContext: setContextRound,
        recipe: recipe.data ?? [],
        promoted: new Set([...(recipe.data ?? []).flatMap((x) => (x.ref ? [x.ref] : [])), ...addedToGoal]),
        promote: async (item) => {
          const origin = `${item.origin} on ${data.screen.name}`;
          if (item.kind === "goal") {
            // A reaction added to the thread goal becomes one of its lines, in the designer's words.
            const statement = [thread.statement.trim(), `- ${item.text.trim()}`].filter(Boolean).join("\n");
            await request(`${base}/threads/${thread.id}`, "PATCH", { statement });
            setAddedToGoal((s) => new Set([...s, item.ref]));
            await onThreadsChanged();
            return;
          }
          await request(`${base}/threads/${thread.id}/recipe`, "POST", { ...item, origin, screenId: item.screenOnly ? screenId : null });
          await recipe.reload();
        },
      },
    [data, project, notes, base, reload, onShowNote, onNotesChanged, thread, composer, recipe.data, recipe.reload, screenId, addedToGoal],
  );

  // The thread switcher lives in the app header, between the project and the round (Design Tool / Main / Round 4).
  const headerSlot = useThreadSlot();
  if (error) return <p className="error">{error}</p>;
  if (!data || !ctx) return null;
  const shownRound = data.rounds.find((r) => r.id === viewing) ?? data.rounds[0];

  // The thread sits opposite the round's headline: which direction these rounds are in.
  const threadControl = headerSlot && createPortal(
    <>
      <span className="header-crumb-sep" aria-hidden="true">/</span>
      <div className="round-thread header-thread" title="This screen's threads: directions for it, each with its own goal and approach">
        <ThreadSwitcher base={`/api/projects/${project.id}`} threads={threads} current={thread} onChoose={onChooseThread} onChanged={onThreadsChanged}
          onNewThread={() => setComposer({})} onCompare={threads.length > 1 ? () => setComparing(true) : undefined} />
      </div>
    </>,
    headerSlot,
  );

  return (
    <ScreenContext.Provider value={ctx}>
      <div className="screen with-rail">
        <div className="screen-main">
        <header className="screen-head">
          <h1 className="sr-only">{data.screen.name}</h1>
          {threadControl}
          <Redraw detail={data} starting={starting} onStart={() => void startHere()} />
          {(autopilot || data.autopilot?.status === "running") && (
            <AutopilotPanel detail={data} base={base} thread={thread} reload={reload} onClose={() => setAutopilot(false)} />
          )}
        </header>


        {comparing && threads.length > 1 && (
          <CompareModal onClose={() => setComparing(false)}>
            <Compare base={base} projectId={project.id} screenId={screenId} current={thread} device={project.device}
              onChooseThread={(id) => { setComparing(false); onChooseThread(id); }} />
          </CompareModal>
        )}

        {data.rounds.length === 0 && (
          <div className="thread-empty">
            <p className="designer">
              {data.screen.name} hasn’t been drawn in {thread.name} yet.
            </p>
            <button className="button primary" disabled={starting.busy} onClick={() => void startHere()}>
              {project.flow === "review" ? "Write interpretations" : "Draw 4 drafts"} in {thread.name}
            </button>
            {starting.error && <p className="error">{starting.error}</p>}
          </div>
        )}

        <RoundNav selected={shownRound?.id ?? ""} onSelect={setViewing} />
        {shownRound && (
          <RoundSheet key={shownRound.id} round={shownRound} focusDraftId={lastOpened} latestNumber={data.rounds[0]!.number} onBackToLatest={() => setViewing(data.rounds[0]!.id)} />
        )}
        {shownRound && <NextRound viewing={shownRound.id} />}


        {openDraft && findDraft(data, openDraft) && (
          <FullSize draftId={openDraft} onMove={setOpenDraft} onClose={() => { setLastOpened(openDraft); setOpenDraft(null); }} />
        )}
        {contextRound && <ContextInspector roundId={contextRound} onClose={() => setContextRound(null)} />}
        </div>
        <ThreadRail project={project} detail={data} notes={notes} reload={reload} thread={thread} onThreadsChanged={onThreadsChanged}
          onOpenCall={(roundId, draftId) => { setViewing(roundId); if (draftId) setLastOpened(draftId); }}
          recipe={{ data: recipe.data, reload: recipe.reload, error: recipe.error }}
          drawing={
            <section className="rail-section rail-drawing" aria-label="How rounds are drawn">
              <FlowSetting project={project} onChange={onProjectChange} autopilot={autopilot} onAutopilot={setAutopilot} />
              <FidelitySetting value={thread.fidelity} onChange={async (next) => (await savingFidelity.run(async () => {
                await request(`${base}/threads/${thread.id}`, "PATCH", { fidelity: next });
                await onThreadsChanged();
                return true;
              })) ?? false} />
              {savingFidelity.error && <p className="error">Fidelity wasn’t saved: {savingFidelity.error}</p>}
            </section>
          } />
        {composer && (
          <ThreadComposer key={composer.fromDraft?.id ?? "new"} base={base} screenId={screenId} thread={thread} start={composer}
            onCancel={() => setComposer(null)}
            onCreated={async (id) => {
              await onThreadsChanged();
              setComposer(null);
              onChooseThread(id);
            }} />
        )}
      </div>
    </ScreenContext.Provider>
  );
}

/**
 * When the notes chosen for this screen differ from what the latest round was sent, offers a
 * fresh round from them. It still sees earlier reactions, so rejected ideas aren't repeated.
 */
function Redraw({ detail, starting, onStart }: { detail: ScreenDetail; starting: ReturnType<typeof useAction>; onStart: () => void }) {
  const { project, blocked } = useScreen();
  const latest = detail.rounds[0];
  if (!latest) return null;
  const sent = new Set(latest.noteIds);
  const next = new Set(detail.nextNoteIds);
  const added = detail.nextNoteIds.filter((id) => !sent.has(id)).length;
  const removed = latest.noteIds.filter((id) => !next.has(id)).length;
  if (added === 0 && removed === 0) return null;
  const changes = [added && `${added} added`, removed && `${removed} removed`].filter(Boolean).join(", ");
  const empty = detail.nextNoteIds.length === 0 && detail.screen.referenceDraftIds.length === 0 && detail.screen.referencePartIds.length === 0;
  return (
    <div className="redraw" role="status">
      <span>
        Notes changed since round {latest.number}: {changes}.
      </span>
      <button className="button small" disabled={starting.busy || blocked || empty} onClick={onStart}>
        {project.flow === "review" ? "Write 4 interpretations with these notes" : "Redraw with these notes"}
      </button>
      {blocked && <span className="hint">Finish the round in progress first.</span>}
      {empty && <span className="hint">Include at least one note or bookmark.</span>}
      {starting.error && <span className="error">{starting.error}</span>}
    </div>
  );
}

function NotesUsed({ project, detail, notes, reload }: { project: Project; detail: ScreenDetail; notes: Note[]; reload: () => Promise<void> }) {
  const { onShowNote } = useScreen();
  const { screen } = detail;
  const base = `/api/projects/${project.id}`;
  const usable = notes.filter((n) => n.kind !== "inspiration" && (n.text.trim() || n.attachments.length || n.fromTangent));
  const known = new Set([...screen.includedNoteIds, ...screen.excludedNoteIds]);
  const fresh = usable.filter((n) => !known.has(n.id)).length;
  const bookmarks = useResource<Bookmark[]>(`${base}/bookmarks`);
  const parts = useResource<SavedPart[]>(`${base}/parts`);

  // Checkboxes answer at once. Waiting for the server would make them snap back first.
  const [included, setIncluded] = useState(() => new Set(screen.includedNoteIds));
  const [referenced, setReferenced] = useState(screen.referenceDraftIds);
  const [referencedParts, setReferencedParts] = useState(screen.referencePartIds);
  useEffect(() => setReferencedParts(screen.referencePartIds), [screen.referencePartIds]);
  useEffect(() => setIncluded(new Set(screen.includedNoteIds)), [screen.includedNoteIds]);
  useEffect(() => setReferenced(screen.referenceDraftIds), [screen.referenceDraftIds]);

  const saveNotes = async (next: Set<string>) => {
    setIncluded(next);
    await request(`${base}/screens/${screen.id}`, "PATCH", {
      includedNoteIds: usable.filter((n) => next.has(n.id)).map((n) => n.id),
      excludedNoteIds: usable.filter((n) => !next.has(n.id) && known.has(n.id)).map((n) => n.id),
    });
    await reload();
  };
  const saveReferences = async (drafts: string[], partIds: string[]) => {
    setReferenced(drafts);
    setReferencedParts(partIds);
    await request(`${base}/screens/${screen.id}`, "PATCH", { referenceDraftIds: drafts, referencePartIds: partIds });
    await reload();
  };

  const includedCount = usable.filter((n) => included.has(n.id)).length;
  const references = referenced.length + referencedParts.length;
  const elsewhere = (bookmarks.data ?? []).filter((b) => b.screenId !== screen.id || referenced.includes(b.draftId));
  return (
    <RailDisclosure
      label={
        <>
          Using {includedCount} {includedCount === 1 ? "note" : "notes"}
          {references > 0 && ` and ${references} ${references === 1 ? "bookmark" : "bookmarks"}`}
          {fresh > 0 && <span className="tool-count">{fresh} new</span>}
        </>
      }
      onOpen={() => {
        void bookmarks.reload();
        void parts.reload();
      }}
    >
      <p className="hint">Changes apply to the next round.{fresh > 0 && ` ${fresh} written since this screen was called.`}</p>
      <NotePicker
        notes={usable}
        allNotes={notes}
        onShowNote={onShowNote}
        included={included}
        planned={usable.filter((n) => known.has(n.id)).map((n) => n.id)}
        onChange={(next) => void saveNotes(next)}
        otherHeading="Written since this screen was called"
      />
      <BookmarkPicker
        bookmarks={elsewhere}
        parts={parts.data ?? []}
        selected={referenced}
        selectedParts={referencedParts}
        onChange={(drafts, partIds) => void saveReferences(drafts, partIds)}
      />
    </RailDisclosure>
  );
}

/** In the rail: a summary line that opens to what it summarises, in place. */
function RailDisclosure({ label, onOpen, children }: { label: ReactNode; onOpen: () => void; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="rail-disclosure">
      <button className="rail-disclosure-button" aria-expanded={open} onClick={() => { if (!open) onOpen(); setOpen(!open); }}>
        <Icon name="note" />
        <span>{label}</span>
        <Icon name="chevron" />
      </button>
      {open && <div className="rail-disclosure-body">{children}</div>}
    </div>
  );
}

/** A toolbar button that opens a panel below it. Closes on Escape or a click outside. */
function NotesFlyout({ label, onOpen, children }: { label: ReactNode; onOpen: () => void; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !document.querySelector("dialog[open]") && setOpen(false);
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return (
    <div className="tool-flyout" ref={box}>
      <button
        className={`tool-button ${open ? "is-open" : ""}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => {
          if (!open) onOpen();
          setOpen(!open);
        }}
      >
        <Icon name="note" />
        {label}
      </button>
      {open && (
        <div className="notes-flyout" role="dialog" aria-label="Notes and bookmarks for this screen">
          <header className="notes-flyout-head">
            <h2>Notes and bookmarks for this screen</h2>
            <button className="icon-button" onClick={() => setOpen(false)} aria-label="Close" title="Close">
              <Icon name="close" />
            </button>
          </header>
          <div className="notes-flyout-body">{children}</div>
        </div>
      )}
    </div>
  );
}

/** Each thread's latest round of this screen, side by side. */
function Compare({ base, projectId, screenId, current, device, onChooseThread }: {
  base: string; projectId: string; screenId: string; current: Thread; device: Project["device"]; onChooseThread: (id: string) => void;
}) {
  const { data, error } = useResource<ThreadComparison[]>(`${base}/screens/${screenId}/compare`, (rows) => rows.some((r) => r.round && isActive(r.round)));
  if (error) return <p className="error">{error}</p>;
  if (!data) return null;
  const open = (threadId: string, draftId?: string) => {
    onChooseThread(threadId);
    if (draftId) window.location.hash = `#/p/${projectId}/s/${screenId}/d/${draftId}`;
  };
  return (
    <section className={`compare ${device}`} aria-label="Threads compared">
      {data.map(({ thread, round }) => (
        <div key={thread.id} className={`compare-row ${thread.id === current.id ? "is-current" : ""}`}>
          <div className="compare-thread">
            <h3>{thread.name}</h3>
            {thread.statement.trim() && <p className="designer">{thread.statement}</p>}
            {round && <p className="hint">Round {round.number}{isActive(round) ? ", drawing" : ""}</p>}
            {thread.id !== current.id && (
              <button className="link" onClick={() => open(thread.id)}>Work in this thread</button>
            )}
          </div>
          <div className="compare-drafts">
            {!round && <p className="hint">Not drawn in this thread yet.</p>}
            {round?.drafts.map((d) => {
              const i = round.interpretations.find((x) => x.id === d.interpretationId);
              return (
                <button key={d.id} className="compare-draft" onClick={() => open(thread.id, d.id)} disabled={!d.screenshotUrl}>
                  {d.screenshotUrl ? <img src={d.screenshotUrl} alt="" /> : <span className="hint">{d.status === "failed" ? "Failed" : "Drawing"}</span>}
                  {i && <span><strong>{String.fromCharCode(65 + i.position)}</strong> {i.label}</span>}
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </section>
  );
}


/**
 * Autopilot: a queue of round goals the agent works through, one round each, building on
 * the round before. It picks between rounds itself, against the goals and notes, and says
 * why; its reasons carry forward. Then it hands back for the designer to review.
 */
function AutopilotPanel({ detail, base, thread, reload, onClose }: { detail: ScreenDetail; base: string; thread: Thread; reload: () => Promise<void>; onClose: () => void }) {
  const run = detail.autopilot;
  const running = run?.status === "running";
  const [goals, setGoals] = useState<string[]>([""]);
  const action = useAction();
  const set = (i: number, value: string) => setGoals((g) => g.map((x, j) => (j === i ? value : x)));
  const queued = goals.map((g) => g.trim()).filter(Boolean);
  const start = () =>
    action.run(async () => {
      await request(`${base}/screens/${detail.screen.id}/autopilot`, "POST", { threadId: thread.id, goals: queued });
      setGoals([""]);
      await reload();
    });
  return (
    <section className="autopilot" aria-label="Autopilot">
      <header className="autopilot-head">
        <h2>Autopilot</h2>
        {!running && <button className="icon-button" onClick={onClose} aria-label="Close autopilot" title="Back to Draw"><Icon name="close" /></button>}
        <p className="autopilot-what">Queue round goals. The agent draws a round for each, picks the closest against your goals and notes, says why, and builds on its pick.</p>
      </header>
      {running && run && (
        <div className="autopilot-now">
          <p className="autopilot-status"><span className="autopilot-dot" aria-hidden="true" />Drawing round goal {Math.min(run.step + 1, run.goals.length)} of {run.goals.length}</p>
          <ol className="autopilot-queue is-running">
            {run.goals.map((g, i) => (
              <li key={i} className={i < run.step ? "is-done" : i === run.step ? "is-now" : ""}>
                <span className="autopilot-num" aria-hidden="true">{i < run.step ? <Icon name="check" /> : i + 1}</span>
                <span className="designer">{g}</span>
              </li>
            ))}
          </ol>
          <div className="autopilot-actions">
            <span />
            <button className="button" disabled={action.busy} onClick={() => void action.run(async () => { await request(`${base}/autopilot/${run.id}/stop`, "POST"); await reload(); })}>
              Stop after this round
            </button>
          </div>
        </div>
      )}
      {!running && run && (
        <p className="autopilot-status is-last">
          {run.status === "done" ? `Last run drew ${run.step} ${run.step === 1 ? "round" : "rounds"}` : run.status === "stopped" ? `Last run stopped after ${run.step} of ${run.goals.length}` : `Last run failed: ${run.error}`}
          <span className="autopilot-status-sub">Each round below shows the agent’s pick and why. Pick another to overrule it.</span>
        </p>
      )}
      {!running && (
        <form className="autopilot-form" onSubmit={(e) => { e.preventDefault(); if (queued.length) void start(); }}>
          <ol className="autopilot-queue">
            {goals.map((g, i) => (
              <li key={i}>
                <span className="autopilot-num" aria-hidden="true">{i + 1}</span>
                <input className="input designer" placeholder={i === 0 ? "First round goal, e.g. what leads the screen" : "Then…"} value={g}
                  onChange={(e) => set(i, e.target.value)} aria-label={`Round goal ${i + 1}`} />
                {goals.length > 1 && (
                  <button type="button" className="icon-button" aria-label={`Remove round goal ${i + 1}`} title="Remove" onClick={() => setGoals((x) => x.filter((_, j) => j !== i))}><Icon name="close" /></button>
                )}
              </li>
            ))}
          </ol>
          <div className="autopilot-actions">
            <button type="button" className="link" onClick={() => setGoals((x) => [...x, ""])}><Icon name="plus" /> Another round goal</button>
            <button className="button primary" disabled={action.busy || queued.length === 0 || detail.rounds.some(isActive)}>
              {queued.length > 1 ? `Run ${queued.length} rounds` : "Run on Autopilot"}
            </button>
          </div>
        </form>
      )}
      {action.error && <p className="error">{action.error}</p>}
    </section>
  );
}


/**
 * The screen's thread, always beside its rounds: which thread, what it's working toward, the
 * notes its rounds use, and its approach. Everything that directs this thread's rounds.
 */
function ThreadRail({ project, detail, notes, reload, thread, onThreadsChanged, onOpenCall, drawing, recipe }: {
  project: Project; detail: ScreenDetail; notes: Note[]; reload: () => Promise<void>;
  thread: Thread; onThreadsChanged: () => Promise<void>;
  /** Brings a call into view: its round, and the design it was made on. */
  onOpenCall: (roundId: string, draftId: string | null) => void;
  /** Control and Fidelity: how this thread's rounds are drawn. */
  drawing: ReactNode;
  recipe: { data: RecipeItem[] | null; reload: () => Promise<void>; error: string | null };
}) {
  const base = `/api/projects/${project.id}`;
  const [open, toggle] = useRailColumns();
  return (
    <aside className={`thread-rail has-columns ${open.direction ? "direction-open" : "direction-closed"} ${open.harness ? "harness-open" : "harness-closed"}`} aria-label="Direction and harness">
      {/* Direction: what steers this thread. Its thread, goal and notes, and what you've said, which expires. */}
      <RailColumn id="direction" title="Direction" hint="Steers the rounds. What you say expires." open={open.direction} onToggle={() => toggle("direction")}
        badge={detail.direction.filter((d) => !d.expired).length || null}>
        <section className="rail-section">
          <ProjectGoal key={project.id} base={base} goal={project.goal} />
        </section>
        <section className="rail-section">
          <ThreadGoal key={thread.id} base={base} thread={thread} onChanged={onThreadsChanged} />
        </section>
        <section className="rail-section" title="The notes and bookmarks this screen's rounds draw on">
          <h3>Notes</h3>
          <NotesUsed project={project} detail={detail} notes={notes} reload={reload} />
        </section>
        <YourDirection detail={detail} onOpen={onOpenCall} />
      </RailColumn>
      {/* The harness: how every round is made, whatever the direction. It holds until changed. */}
      <RailColumn id="harness" title="Harness" hint="How every round is made. Holds until you change it." open={open.harness} onToggle={() => toggle("harness")}>
        {drawing}
        <Approach projectId={project.id} thread={thread} fidelity={thread.fidelity} items={recipe.data} reload={recipe.reload} error={recipe.error} />
      </RailColumn>
    </aside>
  );
}

type RailColumnId = "direction" | "harness";

/** Which of the rail's two columns are open. Direction starts open; the harness, which changes less, folded. */
function useRailColumns(): [Record<RailColumnId, boolean>, (id: RailColumnId) => void] {
  const read = (id: RailColumnId, fallback: boolean) => {
    const v = localStorage.getItem(`fragment.rail.${id}`);
    return v === null ? fallback : v === "open";
  };
  const [open, setOpen] = useState(() => ({ direction: read("direction", true), harness: read("harness", false) }));
  const toggle = (id: RailColumnId) => setOpen((now) => {
    const next = { ...now, [id]: !now[id] };
    localStorage.setItem(`fragment.rail.${id}`, next[id] ? "open" : "closed");
    return next;
  });
  return [open, toggle];
}

/** One column of the rail. Folded, it's a slim strip with its name, which opens it. */
function RailColumn({ id, title, hint, open, onToggle, badge, children }: {
  id: RailColumnId; title: string; hint: string; open: boolean; onToggle: () => void; badge?: number | null; children: ReactNode;
}) {
  if (!open) {
    return (
      <div className={`rail-column is-${id} is-folded`}>
        <button className="rail-strip" onClick={onToggle} aria-expanded={false} aria-controls={`rail-${id}`} title={`Open ${title}: ${hint}`}>
          <Icon name="panel" />
          <span className="rail-strip-label">{title}</span>
          {badge ? <span className="count">{badge}</span> : null}
        </button>
      </div>
    );
  }
  return (
    <div className={`rail-column is-${id}`} id={`rail-${id}`} role="group" aria-labelledby={`rail-${id}-title`}>
      <header className="rail-column-head">
        <div>
          <h2 id={`rail-${id}-title`} className="rail-group-title">{title}</h2>
          <p className="rail-column-hint">{hint}</p>
        </div>
        <button className="icon-button" onClick={onToggle} aria-expanded aria-controls={`rail-${id}`} aria-label={`Fold ${title}`} title={`Fold ${title}`}>
          <Icon name="panel" />
        </button>
      </header>
      <div className="rail-column-body">{children}</div>
    </div>
  );
}

/** What the whole product works toward, in the designer's words. Saves when the field is left. */
function ProjectGoal({ base, goal: saved }: { base: string; goal: string }) {
  const [goal, setGoal] = useState(saved);
  const action = useAction();
  const tip = "What the whole product is working toward. Every design, in every thread and screen, aims at it.";
  return (
    <label className="field rail-goal">
      <span className="rail-heading" title={tip}>Project goal <span className="tip" title={tip}>?</span></span>
      <textarea className="input designer" rows={2} placeholder="Help people feel calm about money."
        value={goal} onChange={(e) => setGoal(e.target.value)}
        onBlur={() => goal.trim() !== saved.trim() && void action.run(async () => {
          await request(base, "PATCH", { goal });
          window.dispatchEvent(new Event(PROJECT_RENAMED));
        })} />
      {action.error && <p className="error">{action.error}</p>}
    </label>
  );
}

/** What the thread works toward, in the designer's words. Saves when the field is left. */
function ThreadGoal({ base, thread, onChanged }: { base: string; thread: Thread; onChanged: () => Promise<void> }) {
  const [goal, setGoal] = useState(thread.statement);
  // When the goal changes from elsewhere (a reaction added to it), show it, unless you're typing here.
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (document.activeElement !== field.current) setGoal(thread.statement);
  }, [thread.statement]);
  const action = useAction();
  const tip = "The direction this thread works toward. Every design in it aims at this and the project goal. A list works too, one goal per line.";
  return (
    <label className="field rail-goal">
      <span className="rail-heading" title={tip}>Thread goal <span className="tip" title={tip}>?</span></span>
      <textarea ref={field} className="input designer" rows={3} placeholder="Calm money: nothing is urgent, the app speaks once a week."
        value={goal} onChange={(e) => setGoal(e.target.value)}
        onBlur={() => goal !== thread.statement && void action.run(async () => {
          await request(`${base}/threads/${thread.id}`, "PATCH", { statement: goal });
          await onChanged();
        })} />
      {action.error && <p className="error">{action.error}</p>}
    </label>
  );
}

/** Threads side by side, in a modal of their own that scrolls. */
function CompareModal({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog ref={dialog} className="compare-modal" aria-label="Compare threads" onClose={onClose}
      onClick={(e) => e.target === e.currentTarget && dialog.current?.close()}>
      <header className="compare-modal-head">
        <h2>Compare threads</h2>
        <button className="icon-button" onClick={() => dialog.current?.close()} aria-label="Close" title="Close"><Icon name="close" /></button>
      </header>
      <div className="compare-modal-body">{children}</div>
    </dialog>
  );
}

