import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type FormEvent } from "react";
import { RELATION_NAMES, TANGENT_MOVES, type Canvas, type Concept, type Endpoint, type RelationKind, type Relationship, type TangentMove } from "../../shared/types";
import { useReactFlow } from "@xyflow/react";
import { useAction } from "../api";
import { Icon } from "../icons";
import { excerpt, Thinking } from "../util";
import { TangentCard, targetName, type TangentProps, type TangentTarget } from "./Tangents";

const KINDS: RelationKind[] = ["supports", "tension", "example", "refines", "opposite"];
const MOVES = Object.keys(TANGENT_MOVES) as TangentMove[];

/** Closes a popover on Escape or a click outside it. */
function useDismiss(open: boolean, close: () => void, box: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && close();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open, close, box]);
}

/** The kinds a connection can be, plus the designer's own words. */
export function KindChooser({ current, currentLabel, onChoose, describe }: {
  current?: RelationKind;
  currentLabel?: string;
  onChoose: (kind: RelationKind, label?: string) => void;
  describe?: string;
}) {
  const [label, setLabel] = useState(current === "custom" ? currentLabel ?? "" : "");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (label.trim()) onChoose("custom", label.trim());
  };
  return (
    <div className="kind-chooser">
      {describe && <p className="margin-line">{describe}</p>}
      <div className="kind-buttons">
        {KINDS.map((k) => (
          <button key={k} className={`button ${current === k ? "kind-on" : ""}`} aria-pressed={current === k} onClick={() => onChoose(k)}>
            {RELATION_NAMES[k]}
          </button>
        ))}
      </div>
      <form className="inline-form" onSubmit={submit}>
        <input className="input designer" aria-label="Your own label for this connection" placeholder="or your own words" value={label} onChange={(e) => setLabel(e.target.value)} />
        {label.trim() && <button className="button">Use</button>}
      </form>
    </div>
  );
}

/**
 * Shown on a connection the moment it's drawn. It isn't made until a kind is chosen, since
 * the model only reads meaning the designer made explicit.
 */
export function NewConnection({ onChoose, onCancel }: { onChoose: (kind: RelationKind, label?: string) => void; onCancel: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onCancel();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);
  return (
    <div className="canvas-popover nodrag nopan nowheel" role="dialog" aria-label="New connection">
      <p className="canvas-popover-title">How are these connected?</p>
      <KindChooser onChoose={onChoose} />
      <button className="link" onClick={onCancel}>Cancel</button>
    </div>
  );
}

/** A selected connection: change its kind, ask for tangents on it, or remove it. */
export function ConnectionMenu({ relationship, onChoose, onRemove, tangents }: {
  relationship: Relationship;
  onChoose: (kind: RelationKind, label?: string) => void;
  onRemove: () => void;
  tangents: Omit<TangentProps, "target">;
}) {
  const [editing, setEditing] = useState(false);
  return (
    <div className="canvas-menu nodrag nopan nowheel">
      <div className="canvas-menu-row">
        <button className={`menu-button ${editing ? "is-open" : ""}`} aria-expanded={editing} onClick={() => setEditing(!editing)}>
          {relationship.kind === "custom" ? relationship.label || "Related" : RELATION_NAMES[relationship.kind]}
          <Icon name="chevron" />
        </button>
        <TangentMenu target={{ kind: "relationship", id: relationship.id }} {...tangents} />
        <button className="menu-button" onClick={onRemove}>Remove</button>
      </div>
      {editing && (
        <div className="canvas-popover nowheel nodrag nopan">
          <KindChooser
            current={relationship.kind}
            currentLabel={relationship.label}
            onChoose={(kind, label) => {
              setEditing(false);
              onChoose(kind, label);
            }}
          />
        </div>
      )}
    </div>
  );
}

/** Tangents on one note, frame or connection: ask for all five moves or one, then keep or discard. */
export function TangentMenu(props: Omit<TangentProps, "target"> & { target: TangentTarget }) {
  const { canvas, target } = props;
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const asking = useAction();
  const close = useRef(() => setOpen(false)).current;
  useDismiss(open, close, box);
  const waiting = canvas.tangents.filter((t) => t.status === "suggested" && t.target.kind === target.kind && t.target.id === target.id);
  const kept = canvas.tangents.filter((t) => t.status === "kept" && t.target.id === target.id).length;
  const ask = (moves: TangentMove[]) => void asking.run(() => props.onAsk(target, moves));
  // The popover opens below the note. Without room above the canvas tools, the canvas
  // slides up to make some, rather than covering the note or running under the tools.
  const flow = useReactFlow();
  const [place, setPlace] = useState<CSSProperties>({});
  useLayoutEffect(() => {
    if (!open || !box.current) return;
    const r = box.current.getBoundingClientRect();
    const wanted = 420;
    const below = window.innerHeight - r.bottom - 96;
    const shift = Math.min(Math.max(0, wanted - below), Math.max(0, r.top - 120));
    if (shift > 0) {
      const v = flow.getViewport();
      void flow.setViewport({ ...v, y: v.y - shift }, { duration: 200 });
    }
    setPlace({ maxHeight: Math.max(200, below + shift) });
  }, [open, flow]);

  return (
    <div className="tangent-menu" ref={box}>
      <button className={`menu-button ${open ? "is-open" : ""}`} aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen(!open)}>
        Tangents
        {waiting.length > 0 && <span className="menu-count">{waiting.length}</span>}
        <Icon name="chevron" />
      </button>
      {open && (
        <div className="canvas-popover tangent-popover nowheel nodrag nopan" style={place} role="dialog" aria-label={`Tangents on ${targetName(canvas, target)}`}>
          <p className="hint">Provocations that push {targetName(canvas, target)} somewhere new. Keep the ones worth writing up.</p>
          {waiting.map((t) => <TangentCard key={t.id} tangent={t} {...props} />)}
          {waiting.length > 0 && <p className="canvas-popover-title">Ask for more</p>}
          <ul className="move-list">
            <li>
              <button className="menu-item" disabled={asking.busy} onClick={() => ask([])}>
                All five moves
                <span className="menu-hint">One of each</span>
              </button>
            </li>
            {MOVES.map((m) => (
              <li key={m}>
                <button className="menu-item" disabled={asking.busy} onClick={() => ask([m])}>
                  {TANGENT_MOVES[m].name}
                  <span className="menu-hint">{TANGENT_MOVES[m].does}</span>
                </button>
              </li>
            ))}
          </ul>
          {asking.busy && <p className="hint thinking">Thinking of tangents.</p>}
          {asking.error && <p className="error">{asking.error}</p>}
          {kept > 0 && <p className="hint">{kept === 1 ? "1 tangent" : `${kept} tangents`} kept as notes.</p>}
        </div>
      )}
    </div>
  );
}

/** The tool's questions about the notes: concepts and connections it noticed, for the designer to answer. */
export function QuestionsFlyout({ canvas, name, refreshing, refreshError, onRefresh, onHover, onAcceptConcept, onDismissConcept, onAnswerRelation }: {
  canvas: Canvas;
  name: (e: Endpoint) => string;
  refreshing: boolean;
  refreshError: string | null;
  onRefresh: () => void;
  onHover: (ids: string[]) => void;
  onAcceptConcept: (c: Concept) => void;
  onDismissConcept: (c: Concept) => void;
  onAnswerRelation: (r: Relationship, body: object) => void;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(() => setOpen(false)).current;
  useDismiss(open, close, box);
  const concepts = canvas.concepts.filter((c) => c.status === "suggested");
  const relations = canvas.relationships.filter((r) => r.status === "suggested");
  const count = concepts.length + relations.length;
  return (
    <div className="questions-flyout" ref={box}>
      <button className={`tool questions-button ${open ? "is-open" : ""}`} aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen(!open)}
        title={refreshing && count === 0 ? "Questions about your notes (reading them now)" : "Questions about your notes"}>
        <span className="tool-icon"><Icon name="ask" />{count > 0 && <span className="tool-badge">{count}</span>}</span>
        Questions
      </button>
      {open && (
        <div className="questions-panel" role="dialog" aria-label="Questions">
          <header className="notes-flyout-head">
            <h2>Questions</h2>
            <button className="icon-button" onClick={() => setOpen(false)} aria-label="Close" title="Close">
              <Icon name="close" />
            </button>
          </header>
          <div className="questions-body">
            {count === 0 && !refreshing && <p className="hint">Nothing to follow up on right now.</p>}
            {concepts.map((c) => (
              <ConceptQuestion key={c.id} concept={c} canvas={canvas} onHover={onHover} onYes={() => onAcceptConcept(c)} onNo={() => onDismissConcept(c)} />
            ))}
            {relations.map((r) => (
              <RelationQuestion key={r.id} relationship={r} name={name} onHover={onHover} onAnswer={(body) => onAnswerRelation(r, body)} />
            ))}
            {refreshing && <p className="hint thinking">Reading your notes for connections.</p>}
            {refreshError && <p className="error">{refreshError}</p>}
            {count < 3 && (
              <button className="link" disabled={refreshing} onClick={onRefresh}>
                Look for connections
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function ConceptQuestion({ concept, canvas, onYes, onNo, onHover }: {
  concept: Concept; canvas: Canvas; onYes: () => void; onNo: () => void; onHover: (ids: string[]) => void;
}) {
  const notes = concept.noteIds.flatMap((id) => canvas.notes.find((n) => n.id === id) ?? []);
  return (
    <article className="question" onMouseEnter={() => onHover(concept.noteIds)} onMouseLeave={() => onHover([])}>
      <p className="question-text">{concept.question}</p>
      <ul className="question-notes">
        {notes.map((n) => <li key={n.id} className="designer">{excerpt(n, 60)}</li>)}
      </ul>
      <div className="margin-actions">
        <button className="button" onClick={onYes}>Group as {concept.name}</button>
        <button className="button quiet" onClick={onNo}>No</button>
      </div>
    </article>
  );
}

function RelationQuestion({ relationship: r, name, onAnswer, onHover }: {
  relationship: Relationship; name: (e: Endpoint) => string; onAnswer: (body: object) => void; onHover: (ids: string[]) => void;
}) {
  const [relabel, setRelabel] = useState(false);
  return (
    <article className="question" onMouseEnter={() => onHover([r.from.id, r.to.id])} onMouseLeave={() => onHover([])}>
      <p className="question-text">{r.question}</p>
      <ul className="question-notes">
        <li className="designer">{name(r.from)}</li>
        <li className="question-kind">{RELATION_NAMES[r.kind].toLowerCase()}</li>
        <li className="designer">{name(r.to)}</li>
      </ul>
      {relabel ? (
        <KindChooser describe="What is the connection, then?" onChoose={(kind, label) => onAnswer({ kind, label, status: "confirmed" })} />
      ) : (
        <div className="margin-actions">
          <button className="button" onClick={() => onAnswer({ status: "confirmed" })}>Yes</button>
          <button className="button quiet" onClick={() => setRelabel(true)}>Different connection</button>
          <button className="button quiet" onClick={() => onAnswer({ status: "dismissed" })}>No</button>
        </div>
      )}
    </article>
  );
}

