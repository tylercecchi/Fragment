import { useEffect, useRef, useState } from "react";
import { ASPECT_CATEGORIES, type Aspect, type AspectCategory, type Note, type Region } from "../../shared/types";
import { request, useAction } from "../api";
import { Icon } from "../icons";
import { Thinking } from "../util";

const CATEGORIES = Object.keys(ASPECT_CATEGORIES) as AspectCategory[];

/** Cuts the area an aspect is about out of the image, with a little room around it. */
export async function cropRegion(url: string, region: Region | null): Promise<Blob> {
  const image = new Image();
  image.src = url;
  await image.decode();
  const pad = 0.03;
  const r = region ?? { x: 0, y: 0, width: 1, height: 1 };
  const x = Math.max(0, r.x - pad);
  const y = Math.max(0, r.y - pad);
  const w = Math.min(1 - x, r.width + pad * 2);
  const h = Math.min(1 - y, r.height + pad * 2);
  const sx = Math.round(x * image.naturalWidth);
  const sy = Math.round(y * image.naturalHeight);
  const sw = Math.max(1, Math.round(w * image.naturalWidth));
  const sh = Math.max(1, Math.round(h * image.naturalHeight));
  const scale = Math.min(1, 1200 / Math.max(sw, sh));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(sw * scale));
  canvas.height = Math.max(1, Math.round(sh * scale));
  canvas.getContext("2d")!.drawImage(image, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("Couldn't cut that area out of the image.");
  return blob;
}

interface Props {
  base: string;
  note: Note;
  /** True while the first breakdown is running, started when the image was added. */
  breaking: boolean;
  onBreakDown: () => Promise<void>;
  onKeep: (aspect: Aspect) => Promise<void>;
  onShowNote: (noteId: string) => void;
  onChanged: () => Promise<void>;
  onClose: () => void;
}

/**
 * An inspiration image beside the model's breakdown of it: what it is, what it's for, and
 * what it's doing. Hovering an aspect marks the area it's about. Kept aspects become notes.
 */
export function InspirationView({ base, note, breaking, onBreakDown, onKeep, onShowNote, onChanged, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [hover, setHover] = useState<string | null>(null);
  const more = useAction();
  const action = useAction();
  const b = note.breakdown;
  const image = note.attachments[0];
  const [of, setOf] = useState(b?.of ?? "");
  const [forWhat, setFor] = useState(b?.for ?? "");
  const [drawn, setDrawn] = useState(note.text);
  useEffect(() => {
    setOf(b?.of ?? "");
    setFor(b?.for ?? "");
  }, [b?.of, b?.for]);

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  const saveReading = () => {
    if (!b || (of === b.of && forWhat === b.for)) return;
    void action.run(async () => {
      await request(`${base}/breakdowns/${note.id}`, "PATCH", { of, for: forWhat });
      await onChanged();
    });
  };
  const saveDrawn = () => {
    if (drawn === note.text) return;
    void action.run(async () => {
      await request(`${base}/notes/${note.id}`, "PATCH", { text: drawn });
      await onChanged();
    });
  };

  const aspects = b?.aspects ?? [];
  const busy = breaking || more.busy;

  return (
    <dialog ref={dialog} className="fullsize inspiration-view" aria-label="Inspiration" onClose={onClose}
      onClick={(e) => e.target === e.currentTarget && dialog.current?.close()}>
      <div className="inspiration-stage" onClick={(e) => e.target === e.currentTarget && dialog.current?.close()}>
        {image && (
          <div className={`inspiration-image ${hover ? "is-pointing" : ""}`}>
            <img src={image.url} alt="Inspiration" draggable={false} />
            {aspects.map((a) => a.region && (
              <span key={a.id} className={`inspiration-region ${a.id === hover ? "is-on" : ""}`} aria-hidden="true"
                style={{ left: `${a.region.x * 100}%`, top: `${a.region.y * 100}%`, width: `${a.region.width * 100}%`, height: `${a.region.height * 100}%` }} />
            ))}
          </div>
        )}
      </div>
      <aside className="fullsize-side inspiration-side">
        <header className="inspiration-head">
          <h2>Inspiration</h2>
          <button className="icon-button" onClick={() => dialog.current?.close()} aria-label="Close" title="Close">
            <Icon name="close" />
          </button>
        </header>

        {!b && breaking && <p className="waiting">Breaking it down: what it is, what it’s for, and what it’s doing.</p>}
        {!b && !breaking && (
          <div className="margin-actions">
            <button className="button primary" disabled={busy} onClick={() => void more.run(onBreakDown)}>Break it down</button>
          </div>
        )}

        {b && (
          <section className="inspiration-reading" aria-label="What it is">
            <label className="field">
              <span>It’s</span>
              <input className={`input ${b.edited ? "designer" : ""}`} value={of} onChange={(e) => setOf(e.target.value)} onBlur={saveReading}
                onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />
            </label>
            <label className="field">
              <span>It’s for</span>
              <textarea className={`input ${b.edited ? "designer" : ""}`} rows={2} value={forWhat} onChange={(e) => setFor(e.target.value)} onBlur={saveReading} />
            </label>
            <p className="hint">{b.edited ? "In your words." : "The model’s reading. Change it if it’s wrong; it’ll read the image your way."}</p>
          </section>
        )}

        <label className="field">
          <span>What drew you to it? Optional</span>
          <textarea className="input designer" rows={2} placeholder="The calm: one thing at a time." value={drawn}
            onChange={(e) => setDrawn(e.target.value)} onBlur={saveDrawn} />
        </label>

        {b && (
          <section className="aspects" aria-label="What it's doing">
            <h3>What it’s doing</h3>
            <p className="hint">The model’s observations. Keep the ones you want to work with; each becomes a note on the canvas, with the area it’s about.</p>
            {CATEGORIES.filter((c) => aspects.some((a) => a.category === c)).map((c) => (
              <div key={c} className="aspect-group">
                <h4>{ASPECT_CATEGORIES[c]}</h4>
                <ul>
                  {aspects.filter((a) => a.category === c).map((a) => (
                    <AspectRow key={a.id} base={base} aspect={a} onHover={setHover} onKeep={onKeep} onShowNote={onShowNote} onChanged={onChanged} />
                  ))}
                </ul>
              </div>
            ))}
            <button className="link" disabled={busy} onClick={() => void more.run(onBreakDown)}>
              {busy ? <Thinking>Looking again</Thinking> : "Find more"}
            </button>
          </section>
        )}
        {(more.error || action.error) && <p className="error">{more.error ?? action.error}</p>}
      </aside>
    </dialog>
  );
}

function AspectRow({ base, aspect, onHover, onKeep, onShowNote, onChanged }: {
  base: string; aspect: Aspect; onHover: (id: string | null) => void;
  onKeep: (a: Aspect) => Promise<void>; onShowNote: (id: string) => void; onChanged: () => Promise<void>;
}) {
  const action = useAction();
  const kept = aspect.status === "kept";
  return (
    <li className={`aspect ${kept ? "is-kept" : ""}`} onMouseEnter={() => onHover(aspect.id)} onMouseLeave={() => onHover(null)}
      onFocus={() => onHover(aspect.id)} onBlur={() => onHover(null)}>
      <p>{aspect.text}</p>
      <div className="aspect-actions">
        {kept ? (
          <>
            <span className="aspect-kept"><Icon name="check" /> Kept as a note</span>
            {aspect.noteId && <button className="link" onClick={() => onShowNote(aspect.noteId!)}>Show it</button>}
          </>
        ) : (
          <>
            <button className="button" disabled={action.busy} onClick={() => void action.run(() => onKeep(aspect))}>Keep</button>
            <button className="button quiet" disabled={action.busy} onClick={() => void action.run(async () => {
              await request(`${base}/aspects/${aspect.id}/dismiss`, "POST");
              await onChanged();
            })}>Leave it</button>
          </>
        )}
      </div>
      {action.error && <p className="error">{action.error}</p>}
    </li>
  );
}
