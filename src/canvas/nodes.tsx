import {
  BaseEdge, EdgeLabelRenderer, EdgeToolbar, Handle, NodeResizer, Position, useInternalNode,
  type Edge, type EdgeProps, type InternalNode, type Node, type NodeProps,
} from "@xyflow/react";
import { useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent, type ReactNode } from "react";
import { ASPECT_CATEGORIES, RELATION_NAMES, TANGENT_MOVES, type Concept, type Note, type RelationKind } from "../../shared/types";
import { request } from "../api";

export interface NoteData extends Record<string, unknown> {
  note: Note;
  base: string;
  editing: boolean;
  highlighted: boolean;
  onEditDone: (id: string, empty: boolean) => void;
  onSaved: () => void;
  onPasteImages: (id: string, files: File[]) => void;
  /** Tangents on this note waiting to be kept or discarded. */
  waiting?: number;
  /** For an inspiration: open its breakdown, and whether one is running. */
  onOpenInspiration?: (id: string) => void;
  breaking?: boolean;
}

export interface FrameData extends Record<string, unknown> {
  concept: Concept;
  base: string;
  onChanged: () => void;
  onResized: (id: string, box: { x: number; y: number; width: number; height: number }) => void;
  /** True right after the designer draws the frame, so they can name it straight away. */
  focusName: boolean;
  waiting?: number;
}

export type NoteNode = Node<NoteData, "note">;
export type FrameNode = Node<FrameData, "frame">;
export type CanvasNode = NoteNode | FrameNode;

export function imageFiles(data: DataTransfer | null): File[] {
  return Array.from(data?.files ?? []).filter((file) => file.type.startsWith("image/"));
}

/** Small connection points that appear on hover. Any point can start or end a connection. */
function Handles() {
  return (
    <>
      {([Position.Top, Position.Right, Position.Bottom, Position.Left] as const).map((p) => (
        <Handle key={p} id={p} type="source" position={p} className="canvas-handle" />
      ))}
    </>
  );
}

/** A note is the designer's words placed straight on the surface. No card around it. */
export function NoteView({ id, data, selected }: NodeProps<NoteNode>) {
  const { note, base, editing } = data;
  const [text, setText] = useState(note.text);
  const saved = useRef(note.text);
  const latest = useRef(text);
  latest.current = text;
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const area = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!editing && note.text !== saved.current) {
      saved.current = note.text;
      setText(note.text);
    }
  }, [note.text, editing]);

  const save = () => {
    clearTimeout(timer.current);
    if (latest.current === saved.current) return;
    saved.current = latest.current;
    void request(`${base}/notes/${id}`, "PATCH", { text: latest.current }).then(data.onSaved);
  };

  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [text, editing]);

  // A new node stays hidden until React Flow has measured it, and hidden things can't take
  // focus. Keep trying for a few frames so the cursor lands as soon as the note appears.
  useEffect(() => {
    if (!editing) return;
    let frames = 0;
    let handle = 0;
    const tryFocus = () => {
      const el = area.current;
      if (!el) return;
      el.focus();
      if (document.activeElement === el) {
        el.setSelectionRange(el.value.length, el.value.length);
      } else if (frames++ < 30) {
        handle = requestAnimationFrame(tryFocus);
      }
    };
    tryFocus();
    return () => cancelAnimationFrame(handle);
  }, [editing]);

  const onPaste = (event: ClipboardEvent) => {
    const files = imageFiles(event.clipboardData);
    if (files.length) {
      event.preventDefault();
      data.onPasteImages(id, files);
    }
  };

  if (note.kind === "inspiration") return <InspirationCard id={id} data={data} selected={!!selected} />;
  const isSummary = note.kind === "summary";
  const inspired = note.fromInspiration;
  // A kept aspect reads as the model's until the designer puts it in their own words.
  const textClass = inspired?.modelWords ? "canvas-text model-words" : "canvas-text designer";
  return (
    <div className={`canvas-note ${isSummary ? "summary" : ""} ${selected ? "selected" : ""} ${data.highlighted ? "highlighted" : ""}`} data-note={id}>
      <Handles />
      {!!data.waiting && !selected && <Waiting count={data.waiting} />}
      {isSummary && <span className="canvas-kind">Summary</span>}
      {note.fromTangent && (
        <span className="canvas-from-tangent">
          <span className="canvas-kind">Kept from a tangent: {TANGENT_MOVES[note.fromTangent.move].name}</span>
          <span className="canvas-tangent-text">{note.fromTangent.text}</span>
        </span>
      )}
      {inspired && (
        <span className="canvas-kind">
          From inspiration: {ASPECT_CATEGORIES[inspired.category]}
          {inspired.modelWords && <span className="canvas-kind-note"> · the model’s words</span>}
        </span>
      )}
      {editing ? (
        <textarea
          ref={area}
          className={`${textClass} nodrag nowheel`}
          aria-label={isSummary ? "Summary" : "Note"}
          rows={1}
          value={text}
          placeholder={isSummary ? "What this area means" : note.fromTangent ? "Write this in your own words" : "Write a fragment"}
          onChange={(e) => {
            setText(e.target.value);
            clearTimeout(timer.current);
            timer.current = setTimeout(save, 400);
          }}
          onBlur={() => {
            save();
            data.onEditDone(id, !latest.current.trim() && note.attachments.length === 0);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") area.current?.blur();
          }}
          onPaste={onPaste}
        />
      ) : (
        <p className={textClass}>
          {text || <span className="canvas-placeholder">{isSummary ? "Empty summary" : note.fromTangent ? "Write this in your own words" : "Empty note"}</span>}
        </p>
      )}
      {note.attachments.map((a) => (
        <img key={a.id} src={a.url} alt="Attached to this note" className="canvas-image" draggable={false} />
      ))}
    </div>
  );
}

/**
 * An inspiration image. It never reaches drafts itself: the model breaks it down, and the
 * aspects the designer keeps become notes, linked back to it.
 */
function InspirationCard({ id, data, selected }: { id: string; data: NoteData; selected: boolean }) {
  const { note } = data;
  const b = note.breakdown;
  const kept = b?.aspects.filter((a) => a.status === "kept").length ?? 0;
  const waiting = b?.aspects.filter((a) => a.status === "suggested").length ?? 0;
  return (
    <div className={`canvas-note canvas-inspiration ${selected ? "selected" : ""} ${data.highlighted ? "highlighted" : ""}`} data-note={id}>
      <Handles />
      <span className="canvas-kind">Inspiration</span>
      {note.attachments[0] && <img src={note.attachments[0].url} alt="Inspiration" className="canvas-image" draggable={false} />}
      {b && <p className={`inspiration-of ${b.edited ? "designer" : ""}`}>{b.of}</p>}
      {note.text.trim() && <p className="canvas-text designer inspiration-drawn">{note.text}</p>}
      <button className="link inspiration-open nodrag" onClick={() => data.onOpenInspiration?.(id)}>
        {data.breaking
          ? <span className="thinking">Breaking it down…</span>
          : !b
            ? "Break it down"
            : `${kept ? `${kept} kept` : ""}${kept && waiting ? ", " : ""}${waiting ? `${waiting} to look at` : ""}${!kept && !waiting ? "Open the breakdown" : ""}`}
      </button>
    </div>
  );
}

/** A concept is a frame drawn around notes, named and summarized by the designer. */
export function FrameView({ id, data, selected }: NodeProps<FrameNode>) {
  const { concept, base } = data;
  const [name, setName] = useState(concept.name);
  const [summary, setSummary] = useState(concept.summary);
  useEffect(() => setName(concept.name), [concept.name]);
  useEffect(() => setSummary(concept.summary), [concept.summary]);
  const confirmed = concept.manifestations.filter((m) => m.status === "confirmed");

  const patch = async (body: object) => {
    await request(`${base}/concepts/${concept.id}`, "PATCH", body);
    data.onChanged();
  };

  return (
    <div className={`canvas-frame ${selected ? "selected" : ""}`}>
      <NodeResizer
        isVisible={selected}
        minWidth={220}
        minHeight={140}
        lineClassName="frame-resize-line"
        handleClassName="frame-resize-handle"
        onResizeEnd={(_, p) => data.onResized(id, { x: p.x, y: p.y, width: p.width, height: p.height })}
      />
      <Handles />
      {!!data.waiting && !selected && <Waiting count={data.waiting} />}
      <div className="frame-head">
        <input
          className="frame-name designer nodrag"
          aria-label="Concept name"
          placeholder="Name this concept"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => name !== concept.name && void patch({ name })}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          autoFocus={data.focusName}
        />
        <textarea
          className="frame-summary designer nodrag nowheel"
          aria-label={`Summary of ${concept.name || "this concept"}`}
          placeholder="What this concept means, in your words"
          rows={2}
          value={summary}
          onChange={(e) => setSummary(e.target.value)}
          onBlur={() => summary !== concept.summary && void patch({ summary })}
        />
      </div>
      {confirmed.length > 0 && (
        <ul className="frame-manifestations" aria-label="How it shows up">
          {confirmed.map((m) => (
            <li key={m.id} className={m.source === "designer" ? "designer" : ""}>{m.description}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Marks something with tangents waiting. Selecting it opens them. */
function Waiting({ count }: { count: number }) {
  return <span className="canvas-waiting" title="Select it to see them">{count === 1 ? "1 tangent waiting" : `${count} tangents waiting`}</span>;
}

export interface RelationData extends Record<string, unknown> {
  kind: RelationKind;
  label: string;
  pending?: boolean;
  onSelect?: (id: string) => void;
  /** A menu shown at the connection's middle: the kind chooser for a new one, or a selected one's menu. */
  toolbar?: ReactNode;
  /** A plain line from an inspiration to a note kept from it. Not a connection: it means nothing to the model. */
  link?: boolean;
}

export type RelationEdgeType = Edge<RelationData, "relation">;

const DIRECTED: RelationKind[] = ["supports", "example", "refines"];

/** Where the line from a node's center towards a point leaves the node's box. */
function exitPoint(node: InternalNode, toward: { x: number; y: number }) {
  const w = node.measured.width ?? 0;
  const h = node.measured.height ?? 0;
  const cx = node.internals.positionAbsolute.x + w / 2;
  const cy = node.internals.positionAbsolute.y + h / 2;
  const dx = toward.x - cx;
  const dy = toward.y - cy;
  if (dx === 0 && dy === 0) return { x: cx, y: cy };
  const scale = 1 / Math.max(Math.abs(dx) / (w / 2 + 6), Math.abs(dy) / (h / 2 + 6));
  return { x: cx + dx * scale, y: cy + dy * scale };
}

const centerOf = (node: InternalNode) => ({
  x: node.internals.positionAbsolute.x + (node.measured.width ?? 0) / 2,
  y: node.internals.positionAbsolute.y + (node.measured.height ?? 0) / 2,
});

/** A connection runs between the edges of two things, wherever they are, labelled with its kind. */
export function RelationEdge({ id, source, target, data, selected }: EdgeProps<RelationEdgeType>) {
  const from = useInternalNode(source);
  const to = useInternalNode(target);
  if (!from || !to || !data) return null;
  const a = exitPoint(from, centerOf(to));
  const b = exitPoint(to, centerOf(from));
  const path = `M ${a.x},${a.y} L ${b.x},${b.y}`;
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  if (data.link) return <BaseEdge id={id} path={path} className="inspiration-link" />;
  const text = data.pending ? "…" : data.kind === "custom" ? data.label || "related" : RELATION_NAMES[data.kind].toLowerCase();
  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        className={`relation relation-${data.kind} ${selected ? "selected" : ""} ${data.pending ? "pending" : ""}`}
        markerEnd={DIRECTED.includes(data.kind) && !data.pending ? "url(#relation-arrow)" : undefined}
        interactionWidth={18}
      />
      <EdgeLabelRenderer>
        <div
          className={`relation-label nodrag nopan ${selected ? "selected" : ""}`}
          style={{ transform: `translate(-50%, -50%) translate(${mid.x}px, ${mid.y}px)` }}
          data-edge={id}
          onClick={() => data.onSelect?.(id)}
        >
          {text}
        </div>
      </EdgeLabelRenderer>
      {data.toolbar && (
        <EdgeToolbar edgeId={id} x={mid.x} y={mid.y + 18} isVisible alignY="top">
          {data.toolbar}
        </EdgeToolbar>
      )}
    </>
  );
}

export const nodeTypes = { note: NoteView, frame: FrameView };
export const edgeTypes = { relation: RelationEdge };
