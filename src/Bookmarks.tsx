import { useEffect, useRef, useState } from "react";
import type { Bookmark, Device, SavedPart, ScreenDetail, ScreenSummary, Thread } from "../shared/types";
import { request, useAction, useResource } from "./api";
import { Icon } from "./icons";
import { letter, Manifests, shortPath, Thinking } from "./util";

interface Props {
  projectId: string;
  device: Device;
  /** The thread of the screen in view, if any. Mixes into its Closest are drawn there. */
  thread: Thread | null;
  /** Opening something drawn in another thread switches to it. */
  onChooseThread: (id: string) => void;
  navigate: (path: string) => void;
  onClose: () => void;
  /** The screen being viewed, if any. Its Closest design is what bookmarks mix into. */
  screenId: string | null;
}

/** Sent when a design is picked as Closest, so the panel can follow. */
export const PICK_CHANGED = "fragment:pick-changed";

/** The design picked as Closest on a screen, which bookmarks ticked in the panel mix into. */
interface MixStart {
  draftId: string;
  screenId: string;
  screenName: string;
  letter: string;
  roundNumber: number;
  screenshotUrl: string | null;
}

/** The newest round's Closest design on the screen being viewed, in the current thread. */
function useClosest(base: string, screenId: string | null, thread: Thread | null) {
  const detail = useResource<ScreenDetail>(screenId && thread ? `${base}/screens/${screenId}?thread=${thread.id}` : null);
  const reload = detail.reload;
  useEffect(() => {
    const onChange = () => void reload();
    window.addEventListener(PICK_CHANGED, onChange);
    return () => window.removeEventListener(PICK_CHANGED, onChange);
  }, [reload]);
  if (!screenId || !detail.data || detail.data.screen.id !== screenId) return { loaded: false, closest: null, screenName: "" };
  const d = detail.data;
  for (const round of d.rounds) {
    const pick = round.reactions.find((r) => r.kind === "pick");
    const draft = pick && round.drafts.find((x) => x.id === pick.draftId && x.status === "ready");
    if (!draft) continue;
    const interpretation = round.interpretations.find((i) => i.id === draft.interpretationId);
    const closest: MixStart = {
      draftId: draft.id, screenId, screenName: d.screen.name,
      letter: letter(interpretation?.position ?? 0), roundNumber: round.number, screenshotUrl: draft.screenshotUrl,
    };
    return { loaded: true, closest, screenName: d.screen.name };
  }
  return { loaded: true, closest: null, screenName: d.screen.name };
}

/**
 * Everything kept, by screen: bookmarked drafts and saved parts. Tick any of them to mix
 * them into a screen. Opening a draft goes back to it, ready to build on.
 */
export function BookmarksShelf({ projectId, device, thread, onChooseThread, navigate, onClose, screenId }: Props) {
  const base = `/api/projects/${projectId}`;
  const bookmarks = useResource<Bookmark[]>(`${base}/bookmarks`);
  const parts = useResource<SavedPart[]>(`${base}/parts`);
  const screensList = useResource<ScreenSummary[]>(`${base}/screens`);
  const [picked, setPicked] = useState<{ drafts: string[]; parts: string[] }>({ drafts: [], parts: [] });
  const closest = useClosest(base, screenId, thread);
  // The designer can set Closest aside for one mix, without unpicking it on the screen.
  const [setAside, setSetAside] = useState<string | null>(null);
  const mixStart = closest.closest && closest.closest.draftId !== setAside ? closest.closest : null;
  const onClearMixStart = () => closest.closest && setSetAside(closest.closest.draftId);

  if (bookmarks.error || parts.error) return <p className="error">{bookmarks.error ?? parts.error}</p>;
  if (!bookmarks.data || !parts.data) return null;

  const screens = [
    ...new Map([...bookmarks.data, ...parts.data].map((x) => [x.screenId, x.screenName])).entries(),
  ];
  const manyThreads = new Set([...bookmarks.data, ...parts.data].map((x) => x.threadId)).size > 1 || [...bookmarks.data, ...parts.data].some((x) => x.threadId !== thread?.id);
  const open = (threadId: string) => {
    if (threadId) onChooseThread(threadId);
    onClose();
  };
  const toggle = (kind: "drafts" | "parts", id: string) =>
    setPicked((p) => ({ ...p, [kind]: p[kind].includes(id) ? p[kind].filter((x) => x !== id) : [...p[kind], id] }));

  return (
    <aside className="flyout shelf" aria-label="Bookmarks">
      <header className="flyout-head">
        <h1>Bookmarks</h1>
        <button className="icon-button" onClick={onClose} aria-label="Hide bookmarks" title="Hide bookmarks">
          <Icon name="panel" />
        </button>
      </header>
      <div className="flyout-body">
      {mixStart && (
        <section className="mix-start" aria-label="Mixing with Closest">
          <h2>Mix into Closest on <span className="designer">{mixStart.screenName}</span></h2>
          <div className="mix-start-row">
            {mixStart.screenshotUrl && <img className={`mix-start-thumb ${device}`} src={mixStart.screenshotUrl} alt="" />}
            <div className="mix-start-text">
              <p><span className="frame-letter">{mixStart.letter}</span> of round {mixStart.roundNumber}</p>
              <p className="hint">Tick bookmarks or saved parts below, from any screen, to mix them into it.</p>
              <button className="link quiet-link" onClick={onClearMixStart}>Mix without it</button>
            </div>
          </div>
        </section>
      )}
      {closest.loaded && !mixStart && (
        <p className="hint mix-start-none">
          {closest.closest
            ? <>Mixing without Closest. <button className="link" onClick={() => setSetAside(null)}>Mix into it again</button></>
            : <>Pick a design as Closest on <span className="designer">{closest.screenName}</span> to mix bookmarks into it.</>}
        </p>
      )}
      {screens.length === 0 && (
        <p className="hint shelf-empty">
          Bookmark a draft, or open one full size and save part of it. Everything you keep collects here, to mix, to build on, or to give
          another screen as reference.
        </p>
      )}
      {screens.map(([screenId, screenName]) => {
        const drafts = bookmarks.data!.filter((b) => b.screenId === screenId);
        const saved = parts.data!.filter((p) => p.screenId === screenId);
        return (
          <section key={screenId} className="shelf-screen" aria-label={screenName}>
            <h2>
              <a className="designer" onClick={onClose} href={`#/p/${projectId}/s/${screenId}`}>{screenName}</a>
            </h2>
            {drafts.length > 0 && (
              <div className={`shelf-grid ${device}`}>
                {drafts.map((b) => (
                  <article key={b.id} className={`shelf-item ${picked.drafts.includes(b.draftId) ? "picked" : ""}`}>
                    <a className="shelf-thumb" onClick={() => open(b.threadId)} href={`#/p/${projectId}/s/${b.screenId}/d/${b.draftId}`} aria-label={`Open ${b.letter} of round ${b.roundNumber}`}>
                      {b.screenshotUrl ? <img src={b.screenshotUrl} alt="" /> : <span className="hint">No screenshot</span>}
                    </a>
                    <label className="shelf-pick">
                      <input
                        type="checkbox"
                        checked={picked.drafts.includes(b.draftId) || b.draftId === mixStart?.draftId}
                        disabled={b.draftId === mixStart?.draftId}
                        title={b.draftId === mixStart?.draftId ? "The mix starts from this draft." : undefined}
                        onChange={() => toggle("drafts", b.draftId)}
                      />
                      <span><span className="frame-letter">{b.letter}</span> of round {b.roundNumber}</span>
                    </label>
                    <p className="shelf-label">{b.label}</p>
                    {manyThreads && <p className="shelf-thread">In {b.threadName}</p>}
                    <Manifests items={b.manifestations} />
                    <UseOnScreens
                      base={base}
                      kind="draft"
                      id={b.draftId}
                      ownScreenId={b.screenId}
                      screens={screensList.data ?? []}
                      onChanged={screensList.reload}
                    />
                    <button
                      className="link"
                      onClick={async () => {
                        await request(`${base}/drafts/${b.draftId}/bookmark`, "POST");
                        setPicked((p) => ({ ...p, drafts: p.drafts.filter((x) => x !== b.draftId) }));
                        await bookmarks.reload();
                      }}
                    >
                      Remove bookmark
                    </button>
                  </article>
                ))}
              </div>
            )}
            {saved.length > 0 && (
              <>
                <h3 className="shelf-subhead">Saved parts</h3>
                <div className="parts-grid">
                  {saved.map((p) => (
                    <PartItem
                      key={p.id}
                      part={p}
                      base={base}
                      picked={picked.parts.includes(p.id)}
                      onPick={() => toggle("parts", p.id)}
                      onRemoved={async () => {
                        setPicked((x) => ({ ...x, parts: x.parts.filter((id) => id !== p.id) }));
                        await parts.reload();
                      }}
                      projectId={projectId}
                      onOpen={() => open(p.threadId)}
                      screens={screensList.data ?? []}
                      onScreensChanged={screensList.reload}
                    />
                  ))}
                </div>
              </>
            )}
          </section>
        );
      })}
      </div>
      {picked.drafts.length + picked.parts.length > 0 && (
        <MixBar
          key={mixStart?.draftId ?? "none"}
          base={base}
          picked={picked}
          start={mixStart}
          bookmarks={bookmarks.data}
          parts={parts.data}
          screens={screensList.data ?? []}
          thread={thread}
          onClear={() => setPicked({ drafts: [], parts: [] })}
          onDrawn={(screenId) => {
            setPicked({ drafts: [], parts: [] });
            onClose();
            navigate(`/p/${projectId}/s/${screenId}`);
          }}
        />
      )}
    </aside>
  );
}

function PartItem({ part, base, picked, onPick, onRemoved, projectId, onOpen, screens, onScreensChanged }: {
  part: SavedPart; base: string; picked: boolean; onPick: () => void; onRemoved: () => Promise<void>; projectId: string; onOpen: () => void;
  screens: ScreenSummary[]; onScreensChanged: () => Promise<void>;
}) {
  const [note, setNote] = useState(part.note);
  useEffect(() => setNote(part.note), [part.note]);
  return (
    <article className={`part-item ${picked ? "picked" : ""}`}>
      <a onClick={onOpen} href={`#/p/${projectId}/s/${part.screenId}/d/${part.draftId}`} aria-label={`Open ${part.letter} of round ${part.roundNumber}`}>
        <img src={part.cropUrl} alt={`Part of ${part.letter} of round ${part.roundNumber}`} className="part-crop" />
      </a>
      <label className="shelf-pick">
        <input type="checkbox" checked={picked} onChange={onPick} />
        <span>
          {shortPath(part.elementPath) || "Part"} from <span className="frame-letter">{part.letter}</span> of round {part.roundNumber}
        </span>
      </label>
      <input
        className="input designer part-note"
        aria-label="Note about this part"
        placeholder="add a note"
        value={note}
        onChange={(e) => setNote(e.target.value)}
        onBlur={() => note !== part.note && void request(`${base}/parts/${part.id}`, "PATCH", { note })}
      />
      <UseOnScreens base={base} kind="part" id={part.id} ownScreenId={part.screenId} screens={screens} onChanged={onScreensChanged} />
      <button
        className="link"
        onClick={async () => {
          await request(`${base}/parts/${part.id}`, "DELETE");
          await onRemoved();
        }}
      >
        Remove
      </button>
    </article>
  );
}

/** Sent when a screen's references change, so an open screen can catch up. */
export const REFERENCES_CHANGED = "fragment:references-changed";

/**
 * Gives a bookmark or saved part to other screens as reference: their next rounds are sent
 * its HTML and screenshot, so they can match it.
 */
function UseOnScreens({ base, kind, id, ownScreenId, screens, onChanged }: {
  base: string; kind: "draft" | "part"; id: string; ownScreenId: string; screens: ScreenSummary[]; onChanged: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const action = useAction();
  const others = screens.filter((s) => s.id !== ownScreenId);
  const has = (s: ScreenSummary) => (kind === "draft" ? s.referenceDraftIds : s.referencePartIds).includes(id);
  const fromServer = others.filter(has).map((s) => s.id);
  // Ticks answer at once. Waiting for the server would make them snap back first.
  const [usedOn, setUsedOn] = useState(fromServer);
  const serverKey = fromServer.join(",");
  useEffect(() => setUsedOn(serverKey ? serverKey.split(",") : []), [serverKey]);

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

  const toggle = (screenId: string, member: boolean) => {
    setUsedOn((ids) => (member ? [...ids, screenId] : ids.filter((x) => x !== screenId)));
    return action.run(async () => {
      await request(`${base}/screens/${screenId}/references`, "PUT", { kind, id, member });
      window.dispatchEvent(new Event(REFERENCES_CHANGED));
      await onChanged();
    });
  };

  const names = others.filter((s) => usedOn.includes(s.id)).map((s) => s.name);
  return (
    <div className="use-on" ref={box}>
      {names.length > 0 && <p className="use-on-summary">Reference on <span className="designer">{names.join(", ")}</span></p>}
      <button className="link" aria-expanded={open} onClick={() => setOpen(!open)}>
        Use on another screen…
      </button>
      {open && (
        <div className="use-on-menu" role="dialog" aria-label="Use on another screen">
          {others.length === 0 ? (
            <p className="hint">There's no other screen yet. Make one with New screen, then come back.</p>
          ) : (
            <>
              <p className="hint">Ticked screens get this as reference in their next round, so they can match it.</p>
              <div className="thread-checks">
                {others.map((s) => (
                  <label key={s.id} className="check">
                    <input type="checkbox" checked={usedOn.includes(s.id)} onChange={(e) => void toggle(s.id, e.target.checked)} />
                    <span className="designer">{s.name}</span>
                  </label>
                ))}
              </div>
            </>
          )}
          {action.error && <p className="error">{action.error}</p>}
        </div>
      )}
    </div>
  );
}

function MixBar({ base, picked, start, bookmarks, parts, screens, thread, onClear, onDrawn }: {
  thread: Thread | null;
  start: MixStart | null;
  base: string;
  picked: { drafts: string[]; parts: string[] };
  bookmarks: Bookmark[];
  parts: SavedPart[];
  screens: ScreenSummary[];
  onClear: () => void;
  onDrawn: (screenId: string) => void;
}) {
  const draftIds = [...new Set([...(start ? [start.draftId] : []), ...picked.drafts])];
  const sources = [
    ...(start ? [{ draftId: start.draftId, screenId: start.screenId }] : []),
    ...picked.drafts.map((id) => ({ draftId: id, screenId: bookmarks.find((b) => b.draftId === id)?.screenId })),
    ...picked.parts.map((id) => { const p = parts.find((x) => x.id === id); return { draftId: p?.draftId, screenId: p?.screenId }; }),
  ];
  const fromDrafts = new Set(sources.map((s) => s.draftId)).size;
  const [target, setTarget] = useState(sources[0]?.screenId ?? screens[0]?.id ?? "");
  const [text, setText] = useState("");
  const action = useAction();
  const count = draftIds.length + picked.parts.length;

  return (
    <aside className="mix-bar" aria-label="Mix">
      <span className="mix-count">{count} selected</span>
      <label className="mix-target">
        <span>Mix into</span>
        <select value={target} onChange={(e) => setTarget(e.target.value)}>
          {screens.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        {thread && <span className="hint">in {thread.name}</span>}
      </label>
      <input
        className="input designer"
        aria-label="How these should combine"
        placeholder="How should these combine? (optional)"
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <button
        className="button primary"
        disabled={action.busy || fromDrafts < 2 || !target}
        onClick={() =>
          void action.run(async () => {
            await request(`${base}/screens/${target}/mix`, "POST", { draftIds, partIds: picked.parts, text, threadId: thread?.id });
            onDrawn(target);
          })
        }
      >
        {action.busy ? <Thinking>Starting the mix</Thinking> : "Draw 3 mixes"}
      </button>
      <button className="button quiet" onClick={onClear}>Clear</button>
      {fromDrafts < 2 && (
        <span className="hint">{start ? `Tick at least one bookmark or saved part to mix into Closest (${start.letter} of round ${start.roundNumber}).` : "Choose things from at least two drafts."}</span>
      )}
      {action.error && <span className="error">{action.error}</span>}
    </aside>
  );
}
