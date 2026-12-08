import { useEffect, useRef, useState } from "react";
import { FidelitySetting } from "./CallForm";
import type { Fidelity, Thread } from "../shared/types";
import { request, useAction, useResource } from "./api";
import { Icon } from "./icons";

/**
 * Threads are directions drawn across every screen. The designer works in one at a time;
 * the choice is remembered per project.
 */
export function useCurrentThread(projectId: string, all: Thread[] | null, screenId: string | null): [Thread | null, (id: string) => void, Thread[]] {
  // Each screen has its own threads, and remembers which one you were in.
  const [version, setVersion] = useState(0);
  const threads = (all ?? []).filter((t) => t.screenId === screenId && !t.archived);
  const stored = screenId ? localStorage.getItem(`fragment.thread.${projectId}.${screenId}`) : null;
  const current = screenId ? (threads.find((t) => t.id === stored) ?? threads[0] ?? null) : null;
  void version;
  const choose = (id: string) => {
    // A thread made a moment ago isn't in this copy of the list yet: it's on the screen in view.
    const owner = (all ?? []).find((x) => x.id === id)?.screenId ?? screenId;
    if (!owner) return;
    localStorage.setItem(`fragment.thread.${projectId}.${owner}`, id);
    setVersion((v) => v + 1);
  };
  return [current, choose, threads];
}

/** Whether a note or frame is in a thread. Tied to no thread, it's shared by all. */
export function inThread(threads: Thread[], thread: Thread | null, kind: "note" | "concept", id: string): boolean {
  if (!thread) return true;
  const tiedTo = threads.filter((t) => (kind === "note" ? t.noteIds : t.conceptIds).includes(id));
  return tiedTo.length === 0 || tiedTo.some((t) => t.id === thread.id);
}

interface SwitcherProps {
  /** Opens the composer for a new thread on this screen. */
  onNewThread: () => void;
  base: string;
  threads: Thread[];
  current: Thread;
  onChoose: (id: string) => void;
  onChanged: () => Promise<void>;
  /** Opens threads side by side; offered when there's more than one. */
  onCompare?: () => void;
}

/** The thread menu in the toolbar: switch, start a new one, or edit the current one. */
export function ThreadSwitcher({ base, threads, current, onChoose, onChanged, onNewThread, onCompare }: SwitcherProps) {
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const action = useAction();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (menu.current && !menu.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="thread-switcher" ref={menu}>
      <button className={`tab thread-tab ${open ? "is-open" : ""}`} aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen(!open)}>
        <Icon name="thread" />
        <span className="thread-tab-name">{current.name}</span>
        <Icon name="chevron" />
      </button>
      {open && (
        <div className="thread-menu" role="dialog" aria-label="Threads">
          <ul className="thread-options">
            {threads.map((t) => (
              <li key={t.id} className="thread-row">
                <button className="thread-option" aria-current={t.id === current.id} onClick={() => onChoose(t.id)}>
                  <span className="thread-option-name">{t.name}</span>
                  {t.statement.trim() && <span className="thread-option-statement designer">{t.statement}</span>}
                </button>
                {threads.length > 1 && <DeleteThread base={base} thread={t} compact onDeleted={onChanged} />}
              </li>
            ))}
          </ul>
          <button className="link thread-new" onClick={() => { setOpen(false); onNewThread(); }}>
            <Icon name="plus" /> New thread
          </button>
          {onCompare && (
            <button className="link thread-new" onClick={() => { setOpen(false); onCompare(); }}>
              <Icon name="compare" /> Compare threads
            </button>
          )}
          <SetAside key={threads.map((t) => t.id).join()} base={base} screenId={current.screenId} onDeleted={onChanged} onPickUp={async (id) => {
            await onChanged();
            onChoose(id);
          }} />
          <div className="thread-menu-edit">
            <ThreadEditor key={current.id} base={base} thread={current} canArchive={threads.length > 1} onChanged={onChanged} showGoal={false} />
          </div>
          {action.error && <p className="error">{action.error}</p>}
        </div>
      )}
    </div>
  );
}

/** Where a new thread starts from: nothing, or a design it builds on. */
export interface ThreadStart {
  fromDraft?: { id: string; name: string };
}

/**
 * The floating composer for a new thread, in the same spot and form as a round's goal.
 * A thread starts with its goal, so its first round is drawn toward it, and starting it draws that round.
 * From a design, the goal starts as the current thread's, to edit into where the branch goes.
 */
export function ThreadComposer({ base, screenId, thread, start, onCreated, onCancel }: {
  base: string; screenId: string; thread: Thread; start: ThreadStart;
  onCreated: (id: string) => Promise<void>; onCancel: () => void;
}) {
  const from = start.fromDraft;
  const [goal, setGoal] = useState(from ? thread.statement : "");
  // Starts at the current thread's fidelity: a branch usually keeps it, a new direction may not.
  const [fidelity, setFidelity] = useState<Fidelity>(thread.fidelity);
  const [name, setName] = useState("");
  const action = useAction();
  const create = () =>
    action.run(async () => {
      const made = await request<Thread>(`${base}/threads`, "POST", from
        ? { fromDraftId: from.id, name, statement: goal, fidelity }
        : { screenId, name, statement: goal, fidelity });
      // A branch draws its first round as it's made; a fresh thread is asked to.
      if (!from) await request(`${base}/screens/${screenId}/start`, "POST", { threadId: made.id });
      await onCreated(made.id);
    });
  const inherited = from && thread.statement.trim();
  return (
    <div className="fab-wrap" role="region" aria-label="New thread">
      <form className="fab-panel" onSubmit={(e) => { e.preventDefault(); if (goal.trim()) void create(); }}>
        <label className="field">
          <span><span className="input-label">Thread goal</span> {from ? `Where the branch from ${from.name} goes` : "What this thread is shooting for"}</span>
          <textarea className="input designer" autoFocus rows={3} value={goal}
            placeholder={from ? "e.g. same calm, but lead with the week ahead" : "e.g. calm money: nothing is urgent"}
            onChange={(e) => setGoal(e.target.value)} onKeyDown={(e) => e.key === "Escape" && onCancel()} />
        </label>
        <label className="field">
          <span>Name <span className="hint">optional</span></span>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)}
            placeholder={from ? `${thread.name}, from ${from.name}` : "Thread name"} />
        </label>
        <FidelitySetting value={fidelity} onChange={setFidelity} name="thread-fidelity" />
        <p className="hint">
          {inherited ? "Starts with this thread’s goal: change it to say where the branch goes. " : "One line per goal works too. "}
          {from ? `Its first round is 3 variations of ${from.name}, toward this goal.` : "Its first round starts toward this goal."}
        </p>
        <div className="margin-actions">
          <button className="button primary" disabled={action.busy || !goal.trim()}>Start the thread</button>
          <button type="button" className="button quiet" onClick={onCancel}>Cancel</button>
        </div>
        {action.error && <p className="error">{action.error}</p>}
      </form>
    </div>
  );
}

/** Name and statement of a thread, in the designer's words. Saves when the field is left. */
export function ThreadEditor({ base, thread, canArchive, onChanged, showGoal = true }: { base: string; thread: Thread; canArchive: boolean; onChanged: () => Promise<void>; showGoal?: boolean }) {
  const [name, setName] = useState(thread.name);
  const [statement, setStatement] = useState(thread.statement);
  const [settingAside, setSettingAside] = useState(false);
  const [reason, setReason] = useState(thread.setAsideReason);
  const action = useAction();

  const save = (patch: { name?: string; statement?: string; archived?: boolean; reason?: string }) =>
    action.run(async () => {
      await request(`${base}/threads/${thread.id}`, "PATCH", patch);
      await onChanged();
    });

  return (
    <div className="thread-editor">
      <label className="field">
        <span>Thread name</span>
        <input
          className="input"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => name.trim() && name !== thread.name && void save({ name })}
          onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
        />
      </label>
      {showGoal && <>
      <label className="field">
        <span>Thread goal</span>
        <textarea
          className="input designer"
          rows={3}
          placeholder="Calm money: nothing is urgent, the app speaks once a week."
          value={statement}
          onChange={(e) => setStatement(e.target.value)}
          onBlur={() => statement !== thread.statement && void save({ statement })}
        />
      </label>
      <p className="hint">The direction this thread works toward. Every design in it aims at this and the project goal. A list works too, one goal per line.</p>
      </>}
      {canArchive && !settingAside && (
        <div className="thread-editor-actions">
          <button className="link quiet-link" onClick={() => setSettingAside(true)}>
            Set this direction aside
          </button>
          <DeleteThread base={base} thread={thread} onDeleted={onChanged} />
        </div>
      )}
      {settingAside && (
        <form
          className="set-aside-form"
          onSubmit={(e) => {
            e.preventDefault();
            void save({ archived: true, reason });
          }}
        >
          <label className="field">
            <span>What didn’t work? Optional</span>
            <textarea
              className="input designer"
              rows={3}
              autoFocus
              placeholder="Too playful: the streaks made saving feel like a game."
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          <p className="hint">
            {reason.trim()
              ? "Every other thread is told this, in your words, so it doesn’t drift back there."
              : "It stays in the thread menu, and you can pick it back up. If you say why, other threads are told."}
          </p>
          <div className="margin-actions">
            <button className="button" disabled={action.busy}>Set aside</button>
            <button type="button" className="button quiet" onClick={() => setSettingAside(false)}>Cancel</button>
          </div>
        </form>
      )}
      {action.error && <p className="error">{action.error}</p>}
    </div>
  );
}

/** Directions the designer set aside, with why, each one a click from being picked back up. */
function SetAside({ base, screenId, onPickUp, onDeleted }: { base: string; screenId: string; onPickUp: (id: string) => Promise<void>; onDeleted: () => Promise<void> }) {
  const all = useResource<Thread[]>(`${base}/threads?all=1&screen=${screenId}`);
  const action = useAction();
  const aside = (all.data ?? []).filter((t) => t.archived);
  if (aside.length === 0) return null;
  return (
    <section className="set-aside" aria-label="Set aside">
      <h3>Set aside</h3>
      <ul className="set-aside-list">
        {aside.map((t) => (
          <li key={t.id}>
            <div className="set-aside-text">
              <span className="thread-option-name">{t.name}</span>
              {t.setAsideReason.trim() ? (
                <span className="designer">{t.setAsideReason}</span>
              ) : (
                t.statement.trim() && <span className="designer">{t.statement}</span>
              )}
            </div>
            <span className="set-aside-actions">
              <button
                className="link"
                disabled={action.busy}
                onClick={() =>
                  void action.run(async () => {
                    await request(`${base}/threads/${t.id}`, "PATCH", { archived: false });
                    await onPickUp(t.id);
                  })
                }
              >
                Pick it back up
              </button>
              <DeleteThread base={base} thread={t} label="Delete" onDeleted={onDeleted} />
            </span>
          </li>
        ))}
      </ul>
      {action.error && <p className="error">{action.error}</p>}
    </section>
  );
}

/** Which threads a note or frame belongs to. None ticked means shared by every thread. */
export function ThreadMembership({ base, threads, screens, kind, id, onChanged }: {
  base: string; threads: Thread[]; screens?: { id: string; name: string }[]; kind: "note" | "concept"; id: string; onChanged: () => Promise<void>;
}) {
  // Threads belong to screens, so each is named with its screen.
  const label = (t: Thread) => `${screens?.find((s) => s.id === t.screenId)?.name ?? "A screen"} · ${t.name}`;
  const action = useAction();
  const fromServer = threads.filter((t) => (kind === "note" ? t.noteIds : t.conceptIds).includes(id)).map((t) => t.id);
  // Ticks answer at once. Waiting for the server would make them snap back first.
  const [tiedIds, setTiedIds] = useState(fromServer);
  const serverKey = fromServer.join(",");
  useEffect(() => setTiedIds(serverKey ? serverKey.split(",") : []), [serverKey, id]);
  if (threads.length < 2) return null;
  const tied = threads.filter((t) => tiedIds.includes(t.id));
  const toggle = (thread: Thread, member: boolean) => {
    setTiedIds((ids) => (member ? [...ids, thread.id] : ids.filter((x) => x !== thread.id)));
    return action.run(async () => {
      await request(`${base}/threads/${thread.id}/items`, "PUT", { kind, id, member });
      await onChanged();
    });
  };
  return (
    <section className="margin-section thread-membership" aria-label="Threads it belongs to">
      <h2>{kind === "note" ? "This note is in" : "This frame is in"}</h2>
      <p className="hint">{tied.length === 0 ? "Every thread on every screen. Tick threads to keep it to those." : `Only ${tied.map(label).join(", ")}.`}</p>
      <div className="thread-checks">
        {threads.map((t) => (
          <label key={t.id} className="check">
            <input type="checkbox" checked={tiedIds.includes(t.id)} onChange={(e) => void toggle(t, e.target.checked)} />
            {label(t)}
          </label>
        ))}
      </div>
      {action.error && <p className="error">{action.error}</p>}
    </section>
  );
}

/**
 * Deletes a thread for good, after saying what goes with it. Setting it aside is the way to
 * keep it; this is for directions the designer wants gone.
 */
function DeleteThread({ base, thread, label = "Delete this thread", compact, onDeleted }: {
  base: string; thread: Thread; label?: string; compact?: boolean; onDeleted: () => Promise<void>;
}) {
  const [confirming, setConfirming] = useState(false);
  const action = useAction();
  if (!confirming) {
    return compact ? (
      <button className="icon-button thread-delete" aria-label={`Delete ${thread.name}`} title={`Delete ${thread.name}`} onClick={() => setConfirming(true)}>
        <Icon name="trash" />
      </button>
    ) : (
      <button className="link quiet-link danger-link" onClick={() => setConfirming(true)}>{label}</button>
    );
  }
  return (
    <div className="delete-thread" role="alertdialog" aria-label={`Delete ${thread.name}`}>
      <p>
        Delete <strong>{thread.name}</strong>? Its rounds, and every design, reaction and bookmark in them, go too. Your notes stay on the canvas.
        This can’t be undone. Setting it aside keeps it.
      </p>
      <div className="margin-actions">
        <button className="button danger" disabled={action.busy} onClick={() => void action.run(async () => {
          await request(`${base}/threads/${thread.id}`, "DELETE");
          await onDeleted();
        })}>
          Delete {thread.name}
        </button>
        <button className="button quiet" onClick={() => setConfirming(false)}>Cancel</button>
      </div>
      {action.error && <p className="error">{action.error}</p>}
    </div>
  );
}
