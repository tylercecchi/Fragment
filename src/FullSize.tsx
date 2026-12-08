import { useEffect, useRef, useState, type FormEvent, type PointerEvent as ReactPointerEvent } from "react";
import { FRAMES, type Located, type Region } from "../shared/types";
import { request, useAction } from "./api";
import { DraftBadges, draftMarks, DraftDetails, markClasses } from "./Draft";
import { DraftIframe } from "./Frame";
import { readReactionSoon } from "./readReaction";
import { useScreen } from "./screenContext";
import { findDraft, letter, shortPath, Thinking } from "./util";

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
  const [saved, setSaved] = useState<string | null>(null);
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

  const savePart = () => {
    if (!selection) return;
    void action.run(async () => {
      await request(`${base}/drafts/${current.draft.id}/parts`, "POST", { region: selection.region });
      setSaved(selection.located ? shortPath(selection.located.elementPath) : "That part");
      setSelection(null);
    });
  };

  const shown = drag?.region ?? selection?.region ?? null;

  return (
    <dialog ref={dialog} className="fullsize" onClose={onClose} aria-label={`Draft ${letter(current.interpretation.position)}`}>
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
              title={`Draft ${letter(current.interpretation.position)}: ${current.interpretation.label}`}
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
              <div className="point-box current" style={{ left: shown.x, top: shown.y, width: shown.width, height: shown.height }} />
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
        </div>
      </div>
      <aside className="fullsize-side">
        <div className="fullsize-nav">
          <button className="button quiet" disabled={!ready[index - 1]} onClick={() => onMove(ready[index - 1]!.draft.id)}>
            Previous
          </button>
          <button className="button quiet" disabled={!ready[index + 1]} onClick={() => onMove(ready[index + 1]!.draft.id)}>
            Next
          </button>
          <button className="button quiet" onClick={() => openContext(round.id)} title="Everything the model was sent for this round">
            Context
          </button>
          <button ref={closeButton} className="button quiet" onClick={() => dialog.current?.close()}>
            Close
          </button>
        </div>

        <section className="pointing" aria-label="Point at the draft">
          {!canPoint && (
            <p className="hint">{measuring.error ? `Can't point at this draft: ${measuring.error}` : <Thinking>Getting the draft ready to point at.</Thinking>}</p>
          )}
          {canPoint && !selection && !saved && <p className="hint">Click or drag on the draft to react to one part of it or save it.</p>}
          {saved && !selection && (
            <p className="hint">
              Saved {saved} to Bookmarks.
            </p>
          )}
          {selection && (
            <>
              <p className="pointing-at">
                {selection.located
                  ? `Pointing at ${shortPath(selection.located.elementPath)}`
                  : selection.error
                    ? selection.error
                    : <Thinking>Finding what’s there</Thinking>}
              </p>
              <form className="inline-form stacked" onSubmit={savePoint}>
                <textarea
                  className="input designer"
                  autoFocus
                  rows={2}
                  aria-label="Your reaction to this part"
                  placeholder="this brings the anxiety back"
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) savePoint(e);
                  }}
                />
                <div className="actions">
                  <button className="button primary" disabled={action.busy || !text.trim()}>
                    Add reaction
                  </button>
                  <button type="button" className="button quiet" onClick={() => setSelection(null)}>
                    Cancel
                  </button>
                </div>
              </form>
              <div className="save-part">
                <button type="button" className="button" disabled={action.busy} onClick={savePart}>
                  Save this part
                </button>
                <span className="hint">Keeps it on the Bookmarks shelf, to mix or use on another screen.</span>
              </div>
              {action.error && <p className="error">{action.error}</p>}
            </>
          )}
        </section>

        <DraftDetails key={current.draft.id} round={round} draft={current.draft} interpretation={current.interpretation} compact />
      </aside>
    </dialog>
  );
}
