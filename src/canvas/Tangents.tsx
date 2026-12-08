import { useState } from "react";
import { TANGENT_MOVES, type Canvas, type ScreenSummary, type Tangent, type TangentMove } from "../../shared/types";
import { useAction } from "../api";
import { excerpt, Thinking } from "../util";

export type TangentTarget = { kind: "note" | "concept" | "relationship"; id: string };

export interface TangentProps {
  canvas: Canvas;
  /** What's selected, if it's one thing tangents can be about. */
  target: TangentTarget | null;
  screens: ScreenSummary[];
  projectId: string;
  onAsk: (target: TangentTarget, moves: TangentMove[]) => Promise<void>;
  onKeep: (tangent: Tangent) => Promise<void>;
  onDiscard: (tangent: Tangent) => Promise<void>;
  onDraw: (tangent: Tangent, screenId: string) => Promise<void>;
  onFocus: (target: TangentTarget) => void;
}

const MOVES = Object.keys(TANGENT_MOVES) as TangentMove[];

/** Names what a tangent is about, in the designer's words where possible. */
export function targetName(canvas: Canvas, target: TangentTarget): string {
  if (target.kind === "note") {
    const note = canvas.notes.find((n) => n.id === target.id);
    return note ? `“${excerpt(note, 48)}”` : "a note";
  }
  if (target.kind === "concept") return canvas.concepts.find((c) => c.id === target.id)?.name || "a concept";
  return "a connection";
}

/** Creative provocations, asked for on one thing at a time, kept or discarded by the designer. */
export function TangentsPanel(props: TangentProps) {
  const { canvas, target } = props;
  const asking = useAction();
  const open = canvas.tangents.filter((t) => t.status === "suggested");
  const here = target ? open.filter((t) => t.target.kind === target.kind && t.target.id === target.id) : [];
  const kept = target ? canvas.tangents.filter((t) => t.status === "kept" && t.target.id === target.id) : [];
  const elsewhere = target ? [] : open;

  return (
    <section className="margin-section tangents">
      <h2>Tangents</h2>
      {target ? (
        <>
          <p className="hint">Provocations that push {targetName(canvas, target)} somewhere new. Keep the ones worth writing up.</p>
          <div className="margin-actions">
            <button className="button" disabled={asking.busy} onClick={() => void asking.run(() => props.onAsk(target, []))}>
              {asking.busy ? <Thinking>Thinking</Thinking> : "Ask for tangents"}
            </button>
          </div>
          <div className="move-chips" aria-label="Ask for one move">
            {MOVES.map((m) => (
              <button key={m} className="chip" title={TANGENT_MOVES[m].does} disabled={asking.busy}
                onClick={() => void asking.run(() => props.onAsk(target, [m]))}>
                {TANGENT_MOVES[m].name}
              </button>
            ))}
          </div>
          {asking.error && <p className="error">{asking.error}</p>}
          {here.map((t) => <TangentCard key={t.id} tangent={t} {...props} />)}
          {kept.length > 0 && (
            <ul className="kept-tangents">
              {kept.map((t) => (
                <li key={t.id}>
                  <span className="tangent-move">{TANGENT_MOVES[t.move].name}</span> kept as a note
                </li>
              ))}
            </ul>
          )}
        </>
      ) : elsewhere.length > 0 ? (
        <>
          <p className="hint">Waiting for you to keep or discard.</p>
          {elsewhere.map((t) => <TangentCard key={t.id} tangent={t} showTarget {...props} />)}
        </>
      ) : (
        <p className="hint">Select a note, a frame or a connection to ask for tangents on it.</p>
      )}
    </section>
  );
}

export function TangentCard({ tangent, showTarget, canvas, screens, projectId, onKeep, onDiscard, onDraw, onFocus }: Omit<TangentProps, "target" | "onAsk"> & { tangent: Tangent; showTarget?: boolean }) {
  const action = useAction();
  const [drawing, setDrawing] = useState(false);
  const [screenId, setScreenId] = useState(screens[0]?.id ?? "");
  const [drawnOn, setDrawnOn] = useState<string | null>(null);
  return (
    <article className="tangent">
      <div className="tangent-head">
        <span className="tangent-move">{TANGENT_MOVES[tangent.move].name}</span>
        {showTarget && (
          <button className="link" onClick={() => onFocus(tangent.target as TangentTarget)}>
            on {targetName(canvas, tangent.target as TangentTarget)}
          </button>
        )}
      </div>
      <p className="tangent-text">{tangent.text}</p>
      <div className="margin-actions">
        <button className="button" disabled={action.busy} onClick={() => void action.run(() => onKeep(tangent))}>Keep</button>
        <button className="button quiet" disabled={action.busy} onClick={() => void action.run(() => onDiscard(tangent))}>Discard</button>
        {screens.length > 0 && (
          <button className="button quiet" aria-expanded={drawing} onClick={() => setDrawing(!drawing)}>See it drawn</button>
        )}
      </div>
      {drawing && (
        <div className="tangent-draw">
          <select aria-label="Screen to draw it on" value={screenId} onChange={(e) => setScreenId(e.target.value)}>
            {screens.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <button
            className="button"
            disabled={action.busy || !screenId}
            onClick={() => void action.run(async () => {
              await onDraw(tangent, screenId);
              setDrawnOn(screenId);
              setDrawing(false);
            })}
          >
            Draw as a provocation
          </button>
        </div>
      )}
      {drawnOn && (
        <p className="hint">
          Drawing on <a href={`#/p/${projectId}/s/${drawnOn}`}>{screens.find((s) => s.id === drawnOn)?.name}</a>.
        </p>
      )}
      {action.error && <p className="error">{action.error}</p>}
    </article>
  );
}
