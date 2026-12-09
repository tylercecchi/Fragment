import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type PointerEvent as ReactPointerEvent } from "react";
import { FRAMES, type Located, type Region } from "../shared/types";
import { request, useAction } from "./api";
import { DraftBadges, draftMarks, markClasses } from "./Draft";
import { Icon } from "./icons";
import { DraftIframe } from "./Frame";
import { readReactionSoon } from "./readReaction";
import { addPendingNudge } from "./pendingNudges";
import { useScreen } from "./screenContext";
import { findDraft, letter, partName, shortPath, Thinking } from "./util";

interface Selection {
  region: Region;
  located: Located | null;
  error: string | null;
}

/**
 * One draft at true size. The draft renders at its full document height and the page scrolls
 * around it, so a click or drag maps straight to document coordinates without reaching into
 * the sandboxed frame.
 */
export function FullSize({ draftId, onMove, onClose }: { draftId: string; onMove: (id: string) => void; onClose: () => void }) {
  const ctx = useScreen();
  const { project, detail, base, reload, openContext } = ctx;
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const found = findDraft(detail, draftId);
  const round = found?.round;
  const ready = (round?.interpretations ?? []).flatMap((i) => {
    const d = round!.drafts.find((x) => x.interpretationId === i.id && x.status === "ready");
    return d ? [{ draft: d, interpretation: i }] : [];
  });
  const index = ready.findIndex((r) => r.draft.id === draftId);
  const current = ready[index];

  const [selection, setSelection] = useState<Selection | null>(null);
  const [drag, setDrag] = useState<{ x: number; y: number; region: Region } | null>(null);
  const [text, setText] = useState("");
  // What to do with the selected part: a reaction to it, or a nudge that draws variations changing it.
  const [mode, setMode] = useState<"react" | "nudge">("react");
  const [saved, setSaved] = useState<string | null>(null);
  const [queued, setQueued] = useState<string | null>(null);
  const action = useAction();
  const measuring = useAction();

  // The design is scaled down to fit beside the rail. Pointing maps back to its true size.
  const [stage, setStage] = useState<HTMLDivElement | null>(null);
  const [stageWidth, setStageWidth] = useState(0);
  useEffect(() => {
    if (!stage) return;
    const observer = new ResizeObserver(([entry]) => setStageWidth(entry!.contentRect.width));
    observer.observe(stage);
    return () => observer.disconnect();
  }, [stage]);
  // The card beside the selection, placed in the window (not the design) so it never falls off the view:
  // right of the selection if there's room, else left, else over it; kept within the window's edges.
  const selBox = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const [cardAt, setCardAt] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    if (!selection) { setCardAt(null); return; }
    const place = () => {
      const box = selBox.current?.getBoundingClientRect();
      if (!box) return;
      const w = 320, gap = 14, edge = 16, top0 = 64;
      const h = cardRef.current?.offsetHeight ?? 260;
      const vw = window.innerWidth, vh = window.innerHeight;
      let left = box.right + gap;
      if (left + w > vw - edge) left = box.left - gap - w;
      if (left < edge) left = Math.min(Math.max(edge, box.left), vw - edge - w);
      const top = Math.min(Math.max(top0, box.top), vh - edge - h);
      setCardAt((at) => (at && at.left === left && at.top === top ? at : { left, top }));
    };
    place();
    const scroller = stage;
    scroller?.addEventListener("scroll", place, { passive: true });
    window.addEventListener("resize", place);
    const raf = requestAnimationFrame(place); // again once the card has its height
    return () => { scroller?.removeEventListener("scroll", place); window.removeEventListener("resize", place); cancelAnimationFrame(raf); };
  }, [selection, stage, stageWidth]);

  useEffect(() => {
    dialog.current?.showModal();
    closeButton.current?.focus();
    // A focused iframe swallows every key, so Escape and the arrows would stop working.
    const onBlur = () =>
      setTimeout(() => {
        if (document.activeElement instanceof HTMLIFrameElement) closeButton.current?.focus();
      });
    window.addEventListener("blur", onBlur);
    return () => window.removeEventListener("blur", onBlur);
  }, []);

  useEffect(() => {
    setSelection(null);
    setText("");
    setSaved(null);
    setQueued(null);
  }, [draftId]);

  // Drafts from before pointing existed have no measured height yet.
  useEffect(() => {
    if (current && current.draft.docHeight === null && !measuring.busy && !measuring.error) {
      void measuring.run(async () => {
        await request(`${base}/drafts/${current.draft.id}/measure`, "POST");
        await reload();
      });
    }
  }, [current, base, reload, measuring]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement) return;
      if (event.key === "ArrowRight" && ready[index + 1]) onMove(ready[index + 1]!.draft.id);
      if (event.key === "ArrowLeft" && ready[index - 1]) onMove(ready[index - 1]!.draft.id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ready, index, onMove]);

  if (!current || !round) return null;
  // A flow's strip is as wide as it was measured; a screen is the device's width.
  const strip = current.draft.docWidth !== null;
  const frame = { ...FRAMES[project.device], width: current.draft.docWidth ?? FRAMES[project.device].width };
  const height = current.draft.docHeight ?? frame.height;
  const marks = draftMarks(round, current.draft.id);
  const points = round.reactions.filter((r) => r.kind === "point" && r.draftId === current.draft.id);
  const canPoint = current.draft.docHeight !== null;
  const scale = stageWidth > 0 ? Math.min(1, stageWidth / frame.width) : 1;

  const toDoc = (event: ReactPointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(frame.width, (event.clientX - box.left) / scale)),
      y: Math.max(0, Math.min(height, (event.clientY - box.top) / scale)),
    };
  };

  const finish = async (region: Region) => {
    setSelection({ region, located: null, error: null });
    setSaved(null);
    setQueued(null);
    try {
      const located = await request<Located>(`${base}/drafts/${current.draft.id}/locate`, "POST", { region });
      const isClick = region.width < 6 && region.height < 6;
      setSelection({ region: isClick ? located.box : region, located, error: null });
    } catch (e) {
      setSelection({ region, located: null, error: (e as Error).message });
    }
  };

  const savePoint = (event: FormEvent) => {
    event.preventDefault();
    if (!selection || !text.trim()) return;
    void action.run(async () => {
      const posted = await request(`${base}/drafts/${current.draft.id}/points`, "POST", { region: selection.region, text });
      setSelection(null);
      setText("");
      await reload();
      readReactionSoon(base, posted, reload);
    });
  };

  // A nudge on a part joins the design's waiting nudges, to be drawn with the rest from its reactions.
  const sendNudge = () => {
    if (!selection || !text.trim()) return;
    const part = selection.located ? partName(selection.located) : undefined;
    addPendingNudge(current.draft.id, { text: text.trim(), part, region: selection.region });
    setQueued(part ?? "that part");
    setSaved(null);
    setSelection(null);
    setText("");
  };

  const savePart = () => {
    if (!selection) return;
    void action.run(async () => {
      await request(`${base}/drafts/${current.draft.id}/parts`, "POST", { region: selection.region });
      setSaved(selection.located ? partName(selection.located) : "That part");
      setQueued(null);
      setSelection(null);
      setText("");
    });
  };

  const shown = drag?.region ?? selection?.region ?? null;

  return (
    <dialog ref={dialog} className="fullsize is-pointing" onClose={onClose} aria-label={current.interpretation.answer ?? current.interpretation.label}
      onCancel={(e) => { if (selection) { e.preventDefault(); setSelection(null); setText(""); } }}>
      {/* A slim bar over the stage: which of the round's designs this is, moving between them, closing. */}
      <header className="fullsize-bar">
        <span className="fullsize-count">{index + 1} of {ready.length}</span>
        <span className="fullsize-bar-actions">
          <button className="icon-button" disabled={!ready[index - 1]} onClick={() => onMove(ready[index - 1]!.draft.id)} aria-label="Previous design" title="Previous (←)"><Icon name="back" /></button>
          <button className="icon-button fullsize-next" disabled={!ready[index + 1]} onClick={() => onMove(ready[index + 1]!.draft.id)} aria-label="Next design" title="Next (→)"><Icon name="back" /></button>
          <button ref={closeButton} className="icon-button" onClick={() => dialog.current?.close()} aria-label="Close" title="Close (Esc)"><Icon name="close" /></button>
        </span>
      </header>
      <div
        ref={setStage}
        className="fullsize-scroll"
        onClick={(e) => {
          // Clicking the dimmed stage around the design closes the lightbox.
          if (e.target === e.currentTarget) dialog.current?.close();
        }}
      >
        <div className="fullsize-fit" style={{ width: frame.width * scale, height: height * scale }}>
        <div className={`frame-wrap ${markClasses(marks)}`} style={{ width: frame.width, transform: `scale(${scale})`, transformOrigin: "top left" }}>
          <DraftBadges marks={marks} bookmarked={current.draft.bookmarked} provocation={round.trigger === "tangent"} />
          <div className="frame point-frame" style={{ width: frame.width, height }}>
            <DraftIframe
              key={current.draft.id}
              url={current.draft.htmlUrl!}
              title={current.interpretation.answer ?? current.interpretation.label}
              style={{ height }}
            />
            {!strip && height > frame.height && (
              <div className="fold" style={{ top: frame.height }}>
                <span>Bottom of the screen</span>
              </div>
            )}
            {points.map((p, n) =>
              p.region ? (
                <div
                  key={p.id}
                  className="point-box saved"
                  style={{ left: p.region.x, top: p.region.y, width: p.region.width, height: p.region.height }}
                  title={p.text}
                >
                  <span>{n + 1}</span>
                </div>
              ) : null,
            )}
            {shown && (
              <div ref={selBox} className="point-box current" style={{ left: shown.x, top: shown.y, width: shown.width, height: shown.height }} />
            )}
            {canPoint && (
              <div
                className="point-layer"
                aria-label="Click or drag on the draft to point at part of it"
                onPointerDown={(e) => {
                  if (e.button !== 0) return;
                  e.currentTarget.setPointerCapture(e.pointerId);
                  const at = toDoc(e);
                  setDrag({ ...at, region: { ...at, width: 0, height: 0 } });
                }}
                onPointerMove={(e) => {
                  if (!drag) return;
                  const at = toDoc(e);
                  setDrag({
                    ...drag,
                    region: {
                      x: Math.min(drag.x, at.x),
                      y: Math.min(drag.y, at.y),
                      width: Math.abs(at.x - drag.x),
                      height: Math.abs(at.y - drag.y),
                    },
                  });
                }}
                onPointerUp={() => {
                  if (!drag) return;
                  const region = drag.region;
                  setDrag(null);
                  void finish({
                    x: Math.round(region.x), y: Math.round(region.y), width: Math.round(region.width), height: Math.round(region.height),
                  });
                }}
              />
            )}
          </div>
        </div>
        {/* Beside the selection: what's selected, and what to do with it. */}
        {selection && (() => {
          return (
            <div ref={cardRef} className="point-card" style={{ left: cardAt?.left ?? -9999, top: cardAt?.top ?? 0 }} role="dialog" aria-label="The selected part">
              <p className="point-card-at">
                {selection.located ? partName(selection.located) : selection.error ? selection.error : <Thinking>Finding what’s there</Thinking>}
              </p>
              <div className="segmented point-card-mode-wrap">
                <div className="segmented-track point-card-mode" role="radiogroup" aria-label="What to do with it">
                  <label><input type="radio" name="point-mode" checked={mode === "react"} onChange={() => setMode("react")} /><span>React</span></label>
                  <label><input type="radio" name="point-mode" checked={mode === "nudge"} onChange={() => setMode("nudge")} /><span>Nudge</span></label>
                </div>
              </div>
              <form onSubmit={(e) => { e.preventDefault(); mode === "react" ? savePoint(e) : sendNudge(); }}>
                <textarea className="input designer" autoFocus rows={3} value={text} onChange={(e) => setText(e.target.value)}
                  aria-label={mode === "react" ? "Your reaction to this part" : "How to change this part"}
                  placeholder={mode === "react" ? "What you see here, e.g. this brings the anxiety back" : "How it should change, e.g. make this the first thing you see"}
                  onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); mode === "react" ? savePoint(e) : sendNudge(); } }} />
                <p className="hint point-card-hint">{mode === "react" ? "Kept as direction for the next rounds." : "Draws 3 variations of this design that change this part."}</p>
                <div className="point-card-actions">
                  <button className="button primary small" disabled={action.busy || !text.trim()}>{mode === "react" ? "Add reaction" : "Add nudge"}</button>
                  <button type="button" className="button small point-card-save" disabled={action.busy} onClick={savePart} title="Keep this part in Bookmarks, to mix or use on another screen">
                    <Icon name="bookmark" /> Save to Bookmarks
                  </button>
                </div>
              </form>
              <button type="button" className="icon-button point-card-close" onClick={() => { setSelection(null); setText(""); }} aria-label="Clear the selection" title="Clear (Esc)"><Icon name="close" /></button>
              {action.error && <p className="error">{action.error}</p>}
            </div>
          );
        })()}
        </div>
      </div>
      {/* Nothing selected: how to start. After saving: where it went. */}
      {!selection && (
        <p className="fullsize-hint" role="status">
          {!canPoint
            ? (measuring.error ? `Can't select on this design: ${measuring.error}` : <Thinking>Getting the design ready to select on</Thinking>)
            : queued ? `Nudge on ${queued} added. Draw it with your other nudges from the design’s reactions.` : saved ? `Saved ${saved} to Bookmarks.` : "Click or drag on the design to select part of it, then react, nudge, or save it."}
        </p>
      )}
    </dialog>
  );
}
