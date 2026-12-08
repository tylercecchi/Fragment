import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import type { Note, Project, ScreenKind, ScreenSummary, Thread } from "../shared/types";
import { useResource } from "./api";
import { BookmarksShelf } from "./Bookmarks";
import { CallForm } from "./CallForm";
import { CanvasView } from "./canvas/Canvas";
import { ExportView } from "./Export";
import { Icon } from "./icons";
import { ScreenView } from "./ScreenView";
import { useCurrentThread } from "./Threads";
import { ScreensMenu } from "./ScreensMenu";
import { dissolveToolbar, useToolbarSwap } from "./toolbarSwap";
import { PROJECT_RENAMED } from "./newProjectEvent";

export type ProjectRoute = "canvas" | "call" | "screen" | "export";

interface Props {
  projectId: string;
  view: ProjectRoute;
  screenId: string | null;
  /** A draft to open full size when the screen loads. */
  draftId: string | null;
  /** A note to bring into view on the canvas. */
  noteId: string | null;
  /** On the new-screen form: a screen or a flow, and the design a flow starts from. */
  callKind: ScreenKind;
  callFrom: string | null;
  navigate: (path: string) => void;
}

export function ProjectView({ projectId, view: route, screenId: routeScreen, draftId: routeDraft, noteId, callKind, callFrom, navigate }: Props) {
  const base = `/api/projects/${projectId}`;
  // "New screen" and "New flow" open as a modal over the view you were in, which stays behind it.
  const calling = route === "call";
  const behind = useRef<{ view: Exclude<ProjectRoute, "call">; screenId: string | null; draftId: string | null }>({ view: "canvas", screenId: null, draftId: null });
  if (!calling) behind.current = { view: route as Exclude<ProjectRoute, "call">, screenId: routeScreen, draftId: routeDraft };
  const { view, screenId, draftId } = behind.current;
  const project = useResource<Project>(base);
  // A rename in the header shows everywhere the project's name appears.
  const reloadProject = project.reload;
  useEffect(() => {
    window.addEventListener(PROJECT_RENAMED, reloadProject);
    return () => window.removeEventListener(PROJECT_RENAMED, reloadProject);
  }, [reloadProject]);
  const notes = useResource<Note[]>(`${base}/notes`);
  const screens = useResource<ScreenSummary[]>(`${base}/screens`);
  const status = useResource<{ hasCredentials: boolean; provider: "plan" | "api"; plan: { problem: string | null } | null }>("/api/status");
  const threads = useResource<Thread[]>(`${base}/threads`);
  // Threads belong to screens: the one in view decides which thread is current.
  const [thread, chooseThread, screenThreads] = useCurrentThread(projectId, threads.data, view === "screen" ? screenId : null);
  const [shelfOpen, setShelfOpen] = useState(false);
  const toolbar = useRef<HTMLElement>(null);
  const tucked = useTuckOnScroll(toolbar, view);
  // Moving between views, the toolbar disintegrates where it was and comes together where it lands.
  useToolbarSwap(toolbar, view);
  // Tucking away on scroll and coming back: a slide and fade (see dissolveToolbar).
  const wasTucked = useRef(false);
  useEffect(() => {
    if (!toolbar.current || wasTucked.current === tucked) return;
    wasTucked.current = tucked;
    dissolveToolbar(toolbar.current, !tucked);
  }, [tucked]);

  // The canvas is where notes change, so every other view starts from a fresh copy.
  const reloadNotes = notes.reload;
  useEffect(() => {
    if (view !== "canvas") void reloadNotes();
  }, [view, reloadNotes]);

  useEffect(() => {
    if (!shelfOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector("dialog[open]")) setShelfOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [shelfOpen]);

  // Where "New screen" was opened from, so cancelling it goes back there.
  const cameFrom = useRef(`/p/${projectId}`);
  useEffect(() => {
    if (view === "screen" && screenId) cameFrom.current = `/p/${projectId}/s/${screenId}`;
    else if (view === "canvas") cameFrom.current = `/p/${projectId}`;
  }, [view, screenId, projectId]);
  const cancelCall = useCallback(() => navigate(cameFrom.current), [navigate]);

  const showNote = useCallback((id: string) => navigate(`/p/${projectId}/n/${id}`), [navigate, projectId]);

  if (project.error) {
    return (
      <main className="stage-message">
        <p className="error">{project.error}</p>
        <a href="#/">Back to projects</a>
      </main>
    );
  }
  if (!project.data || !threads.data) return null;

  return (
    <div className={`workspace view-${view}`}>
      <nav className={`toolbar ${tucked ? "is-tucked" : ""}`} aria-label="Project" ref={toolbar}>
        <div className="toolbar-tabs">
          <a href={`#/p/${projectId}`} className="tab" aria-current={view === "canvas" ? "page" : undefined}>
            <Icon name="canvas" />
            <span className="tab-label">Canvas</span>
          </a>
          <ScreensMenu projectId={projectId} screens={screens.data ?? []} currentId={view === "screen" ? screenId : null} device={project.data.device} />
        </div>
        <span className="toolbar-divider" aria-hidden="true" />
        <button className={`tab ${shelfOpen ? "is-open" : ""}`} aria-expanded={shelfOpen} onClick={() => setShelfOpen(!shelfOpen)}>
          <Icon name="bookmark" filled={shelfOpen} />
          Bookmarks
        </button>
        <a href={`#/p/${projectId}/export`} className="tab" aria-current={view === "export" ? "page" : undefined} title="A folder a coding agent can build a working prototype from">
          <Icon name="handoff" />
          <span className="tab-label">Hand off</span>
        </a>
        <NewMenu projectId={projectId} current={calling} />
      </nav>

      {status.data && !status.data.hasCredentials && (
        <p className="error setup-note">
          {status.data.provider === "plan"
            ? <>{status.data.plan?.problem} You can still write notes. <a href="#/">Change what Fragment runs on</a>.</>
            : <>No API key found. Add ANTHROPIC_API_KEY to .env and restart, or <a href="#/">run on your Claude plan</a>. You can still write notes.</>}
        </p>
      )}

      {calling && project.data && (
        <CallModal onCancel={cancelCall} label={callKind === "flow" ? "New flow" : "New screen"}>
          <CallForm
            key={`call/${callKind}/${callFrom ?? ""}`}
            kind={callKind}
            fromDraftId={callFrom}
            project={project.data}
            notes={notes.data ?? []}
            onProjectChange={() => void project.reload()}
            onCancel={cancelCall}
            onShowNote={showNote}
            onCalled={(id) => {
              void screens.reload();
              navigate(`/p/${projectId}/s/${id}`);
            }}
          />
        </CallModal>
      )}

      {view === "canvas" ? (
        <CanvasView
          key={noteId ?? "canvas"}
          projectId={projectId}
          focusNoteId={noteId}
          threads={threads.data}
          onThreadsChanged={threads.reload}
          screens={screens.data ?? []}
        />
      ) : (
        <main className="stage">
          {view === "export" ? (
            <ExportView projectId={projectId} projectName={project.data.name} />
          ) : thread ? (
            <ScreenView
              key={`${screenId}/${thread.id}/${draftId ?? ""}`}
              project={project.data}
              thread={thread}
              threads={screenThreads}
              onChooseThread={chooseThread}
              onThreadsChanged={threads.reload}
              screenId={screenId!}
              notes={notes.data ?? []}
              onProjectChange={() => void project.reload()}
              onShowNote={showNote}
              onNotesChanged={notes.reload}
              initialDraftId={draftId}
            />
          ) : (
            <ThreadLoader base={base} screenId={screenId} onReady={() => void threads.reload()} />
          )}
        </main>
      )}

      {shelfOpen && (
        <BookmarksShelf
          projectId={projectId}
          device={project.data.device}
          thread={thread}
          onChooseThread={chooseThread}
          navigate={navigate}
          onClose={() => setShelfOpen(false)}
          screenId={view === "screen" ? screenId : null}
        />
      )}
    </div>
  );
}


/** Makes a screen or a flow. */
function NewMenu({ projectId, current }: { projectId: string; current: boolean }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return (
    <div className="new-menu" ref={box}>
      <button className="button primary small" aria-expanded={open} aria-haspopup="menu" aria-current={current ? "page" : undefined} onClick={() => setOpen(!open)}>
        <Icon name="plus" />
        New
        <Icon name="chevron" />
      </button>
      {open && (
        <div className="new-menu-list" role="menu">
          <a role="menuitem" href={`#/p/${projectId}/call`} onClick={() => setOpen(false)}>
            <strong>Screen</strong>
            <span>One view of the product</span>
          </a>
          <a role="menuitem" href={`#/p/${projectId}/call/flow`} onClick={() => setOpen(false)}>
            <strong>Flow</strong>
            <span>A task, drawn as a strip of steps</span>
          </a>
        </div>
      )}
    </div>
  );
}

/** A screen whose threads haven't loaded, or that has none yet: asking for it makes its first. */
function ThreadLoader({ base, screenId, onReady }: { base: string; screenId: string | null; onReady: () => void }) {
  const detail = useResource<{ screen: { id: string } }>(screenId ? `${base}/screens/${screenId}` : null);
  const asked = useRef(false);
  useEffect(() => {
    if (detail.data && !asked.current) {
      asked.current = true;
      onReady();
    }
  }, [detail.data, onReady]);
  return detail.error ? <p className="error">{detail.error}</p> : null;
}

/**
 * The toolbar sits at the bottom and gets out of the way while reading: scrolling down shrinks it
 * away, scrolling up brings it back. It stays while one of its menus is open, near the top of the
 * page, and when the pointer goes to the bottom edge, where it lives.
 */
function useTuckOnScroll(toolbar: RefObject<HTMLElement | null>, view: string): boolean {
  const [tucked, setTucked] = useState(false);
  useEffect(() => {
    setTucked(false);
    const last = new WeakMap<Element, number>();
    const busy = () => !!toolbar.current?.querySelector('[aria-expanded="true"]') || !!toolbar.current?.contains(document.activeElement);
    const onScroll = (e: Event) => {
      const el = e.target instanceof Element ? e.target : document.scrollingElement;
      // Only the page itself, not a list scrolling inside a panel or menu.
      if (!el || !(el === document.scrollingElement || el.classList.contains("stage"))) return;
      const y = el.scrollTop;
      const before = last.get(el) ?? 0;
      last.set(el, y);
      if (y < 48) return setTucked(false);
      if (y - before > 4 && !busy()) setTucked(true);
      else if (before - y > 4) setTucked(false);
    };
    const onMove = (e: PointerEvent) => {
      if (e.clientY > window.innerHeight - 72) setTucked(false);
    };
    // Tabbing into it brings it back too.
    const onFocus = () => setTucked(false);
    toolbar.current?.addEventListener("focusin", onFocus);
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    window.addEventListener("pointermove", onMove, { passive: true });
    return () => {
      document.removeEventListener("scroll", onScroll, { capture: true });
      window.removeEventListener("pointermove", onMove);
      toolbar.current?.removeEventListener("focusin", onFocus);
    };
  }, [toolbar, view]);
  return tucked;
}

/** The new-screen form as a modal over the current view: Escape, the ×, or a click outside closes it. */
function CallModal({ onCancel, label, children }: { onCancel: () => void; label: string; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = dialog.current;
    if (d && !d.open) d.showModal();
    // Start in the first field to type in, not on the close button.
    d?.querySelector<HTMLElement>(".call-modal-body input:not([type=radio]):not([type=checkbox]), .call-modal-body textarea")?.focus();
  }, []);
  return (
    <dialog ref={dialog} className="call-modal" aria-label={label}
      onCancel={(e) => { e.preventDefault(); onCancel(); }}
      onClick={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <button className="icon-button call-modal-close" onClick={onCancel} aria-label="Close" title="Close"><Icon name="close" /></button>
      <div className="call-modal-body">{children}</div>
    </dialog>
  );
}
