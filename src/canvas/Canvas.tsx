import {
  Background, BackgroundVariant, ConnectionMode, NodeToolbar, Panel, Position, ReactFlow, ReactFlowProvider, SelectionMode,
  useEdgesState, useNodesState, useReactFlow, type Connection, type FinalConnectionState, type OnSelectionChangeParams,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import type { Aspect, Canvas, Concept, Endpoint, Note, RelationKind, ScreenSummary, Tangent, TangentMove, Thread } from "../../shared/types";
import { prepareImage, request, useResource } from "../api";
import { arrange, freeSpot, gather, membership, tidy, type Box } from "./layout";
import { Icon } from "../icons";
import { Margin } from "./Margin";
import { ConnectionMenu, NewConnection, QuestionsFlyout, TangentMenu } from "./Menus";
import { cropRegion, InspirationView } from "./Inspiration";
import { excerpt } from "../util";
import {
  edgeTypes, imageFiles, nodeTypes, type CanvasNode, type FrameNode, type NoteNode, type RelationEdgeType,
} from "./nodes";

const FRAME = "concept:";
const toNodeId = (e: Endpoint) => (e.kind === "concept" ? `${FRAME}${e.id}` : e.id);
const toEndpoint = (nodeId: string): Endpoint =>
  nodeId.startsWith(FRAME) ? { kind: "concept", id: nodeId.slice(FRAME.length) } : { kind: "note", id: nodeId };

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));

interface Snapshot {
  nodes: Map<string, { x: number; y: number; width?: number; height?: number }>;
}

interface CanvasViewProps {
  projectId: string;
  focusNoteId: string | null;
  /** Every screen's threads, for tying notes and frames to some of them. */
  threads: Thread[];
  screens: ScreenSummary[];
  onThreadsChanged: () => Promise<void>;
}

export function CanvasView(props: CanvasViewProps) {
  return (
    <ReactFlowProvider>
      <CanvasInner {...props} />
    </ReactFlowProvider>
  );
}

function CanvasInner({ projectId, focusNoteId, threads, screens: screenList, onThreadsChanged }: CanvasViewProps) {
  const base = `/api/projects/${projectId}`;
  const { data, error, reload } = useResource<Canvas>(`${base}/canvas`);
  const screens = useResource<ScreenSummary[]>(`${base}/screens`);
  const flow = useReactFlow<CanvasNode, RelationEdgeType>();
  const wrapper = useRef<HTMLDivElement>(null);
  const [nodes, setNodes, onNodesChange] = useNodesState<CanvasNode>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<RelationEdgeType>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [newFrameId, setNewFrameId] = useState<string | null>(null);
  const [highlight, setHighlight] = useState<string[]>([]);
  const [selection, setSelection] = useState<{ notes: string[]; frames: string[]; edge: string | null }>({ notes: [], frames: [], edge: null });
  const [pending, setPending] = useState<{ from: Endpoint; to: Endpoint } | null>(null);
  const [preview, setPreview] = useState<{ message: string; snapshot: Snapshot } | null>(null);
  const [deleted, setDeleted] = useState<{ notes: string[]; concepts: string[] } | null>(null);
  // The "Deleted. Undo" toast goes after a few seconds (each new delete restarts the count); hovering it holds it.
  const [holdToast, setHoldToast] = useState(false);
  // Restarts the ring's countdown with the timer (a new delete, or the pointer leaving the toast).
  const [toastRun, setToastRun] = useState(0);
  useEffect(() => { if (deleted && !holdToast) setToastRun((n) => n + 1); }, [deleted, holdToast]);
  useEffect(() => {
    if (!deleted || holdToast) return;
    const t = window.setTimeout(() => setDeleted(null), 6000);
    return () => window.clearTimeout(t);
  }, [deleted, holdToast]);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // The inspiration whose breakdown is open, and those being broken down right now.
  const [openInspiration, setOpenInspiration] = useState<string | null>(null);
  const [breaking, setBreaking] = useState<string[]>([]);
  const inspirationInput = useRef<HTMLInputElement>(null);
  // Whether the Settings rail is showing. Remembered between visits.
  const [railOpen, setRailOpen] = useState(() => localStorage.getItem("fragment.threadsRail") !== "hidden");
  const setRail = (open: boolean) => {
    localStorage.setItem("fragment.threadsRail", open ? "shown" : "hidden");
    setRailOpen(open);
  };

  const refresh = useCallback(async () => {
    await reload();
  }, [reload]);

  // Measured boxes, read from the flow so they match what's on screen.
  const boxes = useCallback(() => {
    const all = flow.getNodes();
    const notes: Box[] = all.filter((n) => n.type === "note").map((n) => ({
      id: n.id, x: n.position.x, y: n.position.y, width: n.measured?.width ?? 260, height: n.measured?.height ?? 60,
    }));
    const frames: Box[] = all.filter((n) => n.type === "frame").map((n) => ({
      id: n.id.slice(FRAME.length), x: n.position.x, y: n.position.y,
      width: n.measured?.width ?? (n.width as number) ?? 320, height: n.measured?.height ?? (n.height as number) ?? 240,
    }));
    return { notes, frames };
  }, [flow]);

  /** Saves where things are, and which notes now sit inside which frames. */
  const persistLayout = useCallback(
    async (noteIds?: Set<string>, frameIds?: Set<string>) => {
      const { notes, frames } = boxes();
      const members = membership(notes, frames);
      await request(`${base}/canvas/positions`, "PATCH", {
        notes: notes.filter((n) => !noteIds || noteIds.has(n.id)).map(({ id, x, y }) => ({ id, x, y })),
        concepts: frames.map((f) => ({
          id: f.id,
          ...(!frameIds || frameIds.has(f.id) ? { x: f.x, y: f.y, width: f.width, height: f.height } : {}),
          noteIds: members.get(f.id) ?? [],
        })),
      });
      await refresh();
    },
    [base, boxes, refresh],
  );

  const handlers = useRef({
    onEditDone: (_id: string, _empty: boolean) => {},
    onSaved: () => {},
    onPasteImages: (_id: string, _files: File[]) => {},
    onChanged: () => {},
    onResized: (_id: string, _box: Box | Omit<Box, "id">) => {},
    onSelectEdge: (_id: string) => {},
    onOpenInspiration: (_id: string) => {},
  });
  handlers.current.onEditDone = (id, empty) => {
    setEditingId((current) => (current === id ? null : current));
    // A note kept from a tangent stays even while empty: writing it up can wait.
    const fromTangent = data?.notes.find((n) => n.id === id)?.fromTangent;
    if (empty && !fromTangent) void request(`${base}/notes/${id}`, "DELETE").then(refresh);
  };
  handlers.current.onSaved = () => void refresh();
  handlers.current.onChanged = () => void refresh();
  handlers.current.onPasteImages = (id, files) => void attach(id, files);
  handlers.current.onResized = (id) => void persistLayout(new Set(), new Set([id]));
  handlers.current.onSelectEdge = (id) => setEdges((es) => es.map((e) => ({ ...e, selected: e.id === id })));
  handlers.current.onOpenInspiration = (id) => setOpenInspiration(id);

  // Build the flow from the server's canvas, keeping what's selected.
  const selectAfterLoad = useRef<string | null>(null);
  useEffect(() => {
    if (!data) return;
    const only = selectAfterLoad.current;
    selectAfterLoad.current = null;
    setNodes((prev) => {
      const selected = only ? new Set([only]) : new Set(prev.filter((n) => n.selected).map((n) => n.id));
      const frames: FrameNode[] = data.concepts.filter((c) => c.status === "confirmed").map((c) => ({
        id: `${FRAME}${c.id}`,
        type: "frame",
        position: { x: c.x, y: c.y },
        width: c.width,
        height: c.height,
        style: { width: c.width, height: c.height },
        zIndex: -1,
        selected: selected.has(`${FRAME}${c.id}`),
        data: {
          concept: c, base,
          onChanged: () => handlers.current.onChanged(),
          onResized: (id, box) => handlers.current.onResized(id.slice(FRAME.length), box),
          focusName: false,
        },
      }));
      const notes: NoteNode[] = data.notes.map((n) => ({
        id: n.id,
        type: "note",
        position: { x: n.x, y: n.y },
        selected: selected.has(n.id),
        data: {
          note: n, base, editing: false, highlighted: false,
          onEditDone: (id, empty) => handlers.current.onEditDone(id, empty),
          onSaved: () => handlers.current.onSaved(),
          onPasteImages: (id, files) => handlers.current.onPasteImages(id, files),
          onOpenInspiration: (id) => handlers.current.onOpenInspiration(id),
        },
      }));
      return [...frames, ...notes];
    });
    setEdges((prev) => {
      const selected = new Set(prev.filter((e) => e.selected).map((e) => e.id));
      const live = new Set(data.notes.map((n) => n.id));
      // Notes kept from an inspiration trail a faint line back to it.
      const links: RelationEdgeType[] = data.notes.flatMap((n) =>
        n.fromInspiration && live.has(n.fromInspiration.inspirationId)
          ? [{
              id: `link:${n.id}`, type: "relation" as const, source: n.fromInspiration.inspirationId, target: n.id,
              selectable: false, deletable: false, focusable: false, zIndex: -1,
              data: { kind: "supports" as const, label: "", link: true },
            }]
          : [],
      );
      return [...links, ...data.relationships.filter((r) => r.status === "confirmed").map((r) => ({
        id: r.id,
        type: "relation" as const,
        source: toNodeId(r.from),
        target: toNodeId(r.to),
        selected: selected.has(r.id),
        data: { kind: r.kind, label: r.label, onSelect: (id: string) => handlers.current.onSelectEdge(id) },
      }))];
    });
  }, [data, base, setNodes, setEdges]);



  // Editing, highlighting and new-frame focus are view state, layered onto the nodes.
  useEffect(() => {
    const waiting = new Map<string, number>();
    for (const t of data?.tangents ?? []) if (t.status === "suggested") waiting.set(t.target.id, (waiting.get(t.target.id) ?? 0) + 1);
    setNodes((ns) =>
      ns.map((n) =>
        n.type === "note"
          ? { ...n, data: { ...n.data, editing: n.id === editingId, highlighted: highlight.includes(n.id), waiting: waiting.get(n.id) ?? 0, breaking: breaking.includes(n.id) } }
          : { ...n, data: { ...n.data, focusName: n.id === `${FRAME}${newFrameId}`, waiting: waiting.get(n.id.slice(FRAME.length)) ?? 0 } },
      ),
    );
  }, [editingId, highlight, newFrameId, data, breaking, setNodes]);

  // Arriving from a draft's source note: bring that note into view and mark it.
  const focused = useRef<string | null>(null);
  useEffect(() => {
    if (!data || !focusNoteId || focused.current === focusNoteId) return;
    const note = data.notes.find((n) => n.id === focusNoteId);
    if (!note) return;
    focused.current = focusNoteId;
    requestAnimationFrame(() => {
      void flow.setCenter(note.x + 130, note.y + 40, { zoom: 1, duration: 400 });
      setHighlight([focusNoteId]);
      setTimeout(() => setHighlight((h) => (h.length === 1 && h[0] === focusNoteId ? [] : h)), 2200);
    });
  }, [data, focusNoteId, flow]);

  const viewCenter = useCallback(() => {
    const rect = wrapper.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return flow.screenToFlowPosition({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
  }, [flow]);

  /** New notes appear next to the selected one, or in the middle of the view. Nothing to place. */
  const createNote = useCallback(
    async (kind: Note["kind"] = "note", at?: { x: number; y: number }) => {
      const selected = flow.getNodes().filter((n) => n.selected && n.type === "note");
      const anchor = selected.length === 1 ? selected[0]! : null;
      const wanted = at ?? (anchor
        ? { x: anchor.position.x, y: anchor.position.y + (anchor.measured?.height ?? 60) + 24 }
        : (() => { const c = viewCenter(); return { x: c.x - 130, y: c.y - 30 }; })());
      // Dropped images go exactly where they were dropped. Otherwise find a clear spot.
      const p = at ? wanted : freeSpot(wanted, { width: 276, height: 56 }, boxes().notes);
      const note = await request<Note>(`${base}/notes`, "POST", { kind, x: Math.round(p.x), y: Math.round(p.y) });
      selectAfterLoad.current = note.id;
      setEditingId(note.id);
      await refresh();
      return note;
    },
    [base, flow, refresh, viewCenter, boxes],
  );

  const attach = useCallback(
    async (noteId: string, files: File[]) => {
      setProblem(null);
      try {
        for (const file of files) {
          const blob = await prepareImage(file);
          const response = await fetch(`${base}/notes/${noteId}/attachments`, {
            method: "POST", headers: { "content-type": blob.type }, body: blob,
          });
          if (!response.ok) throw new Error((await response.json()).error);
        }
      } catch (e) {
        setProblem((e as Error).message);
      }
      await refresh();
    },
    [base, refresh],
  );

  /** Breaks an inspiration down. The card says so while it runs; the breakdown opens on its own. */
  const breakDown = useCallback(async (id: string) => {
    setBreaking((b) => [...b, id]);
    try {
      await request(`${base}/notes/${id}/breakdown`, "POST");
    } finally {
      setBreaking((b) => b.filter((x) => x !== id));
      await refresh();
    }
  }, [base, refresh]);

  /** Adds each image as an inspiration and starts breaking it down straight away. */
  const addInspirations = useCallback(async (files: File[], at?: { x: number; y: number }) => {
    setProblem(null);
    let place = at ?? (() => { const c = viewCenter(); return { x: c.x - 140, y: c.y - 120 }; })();
    for (const file of files) {
      try {
        const p = at ? place : freeSpot(place, { width: 276, height: 260 }, boxes().notes);
        const note = await request<Note>(`${base}/notes`, "POST", { kind: "inspiration", x: Math.round(p.x), y: Math.round(p.y) });
        const blob = await prepareImage(file);
        const response = await fetch(`${base}/notes/${note.id}/attachments`, { method: "POST", headers: { "content-type": blob.type }, body: blob });
        if (!response.ok) throw new Error((await response.json()).error);
        await refresh();
        void breakDown(note.id).catch((e) => setProblem((e as Error).message));
        place = { x: p.x + 300, y: p.y };
      } catch (e) {
        setProblem((e as Error).message);
      }
    }
  }, [base, boxes, breakDown, refresh, viewCenter]);

  /** Keeps an aspect: a note beside the inspiration, holding the area of the image it's about. */
  const keepAspect = useCallback(async (inspiration: Note, aspect: Aspect) => {
    const card = boxes().notes.find((n) => n.id === inspiration.id);
    const wanted = card ? { x: card.x + card.width + 60, y: card.y } : viewCenter();
    const p = freeSpot(wanted, { width: 276, height: 160 }, boxes().notes);
    const note = await request<Note>(`${base}/aspects/${aspect.id}/keep`, "POST", { x: Math.round(p.x), y: Math.round(p.y) });
    const image = inspiration.attachments[0];
    if (image && note.attachments.length === 0) {
      const crop = await cropRegion(image.url, aspect.region);
      await fetch(`${base}/notes/${note.id}/attachments`, { method: "POST", headers: { "content-type": "image/png" }, body: crop });
    }
    await refresh();
  }, [base, boxes, refresh, viewCenter]);

  const showNote = useCallback((id: string) => {
    setOpenInspiration(null);
    const node = flow.getNode(id);
    setNodes((ns) => ns.map((n) => ({ ...n, selected: n.id === id })));
    if (node) void flow.setCenter(node.position.x + 130, node.position.y + 60, { duration: 300, zoom: flow.getZoom() });
    setHighlight([id]);
    setTimeout(() => setHighlight((h) => (h.length === 1 && h[0] === id ? [] : h)), 1800);
  }, [flow, setNodes]);

  // One keystroke for a new note; paste an image anywhere for a new note holding it.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (isTyping(event.target) || event.metaKey || event.ctrlKey || event.altKey || document.querySelector("dialog[open]")) return;
      if (event.key === "n") {
        event.preventDefault();
        void createNote();
      }
      if (event.key === "Enter") {
        const selected = flow.getNodes().filter((n) => n.selected && n.type === "note") as NoteNode[];
        if (selected.length === 1) {
          event.preventDefault();
          if (selected[0]!.data.note.kind === "inspiration") setOpenInspiration(selected[0]!.id);
          else setEditingId(selected[0]!.id);
        }
      }
    };
    const onPaste = (event: ClipboardEvent) => {
      if (isTyping(event.target) || document.querySelector("dialog[open]")) return;
      const files = imageFiles(event.clipboardData);
      if (files.length) void createNote().then((note) => attach(note.id, files));
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("paste", onPaste);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("paste", onPaste);
    };
  }, [createNote, attach, flow]);

  // A frame carries its notes with it.
  const dragStart = useRef(new Map<string, { x: number; y: number }>());
  const onNodeDragStart = useCallback((_: unknown, _node: CanvasNode, dragged: CanvasNode[]) => {
    const all = flow.getNodes();
    const start = new Map<string, { x: number; y: number }>();
    const draggedIds = new Set(dragged.map((n) => n.id));
    for (const f of dragged.filter((n) => n.type === "frame") as FrameNode[]) {
      start.set(f.id, { ...f.position });
      for (const id of f.data.concept.noteIds) {
        const member = all.find((n) => n.id === id);
        if (member && !draggedIds.has(id)) start.set(id, { ...member.position });
      }
    }
    dragStart.current = start;
  }, [flow]);

  const onNodeDrag = useCallback((_: unknown, _node: CanvasNode, dragged: CanvasNode[]) => {
    const moves = new Map<string, { x: number; y: number }>();
    for (const f of dragged.filter((n) => n.type === "frame") as FrameNode[]) {
      const from = dragStart.current.get(f.id);
      if (!from) continue;
      const dx = f.position.x - from.x;
      const dy = f.position.y - from.y;
      for (const id of f.data.concept.noteIds) {
        const s = dragStart.current.get(id);
        if (s) moves.set(id, { x: s.x + dx, y: s.y + dy });
      }
    }
    if (moves.size) setNodes((ns) => ns.map((n) => (moves.has(n.id) ? { ...n, position: moves.get(n.id)! } : n)));
  }, [setNodes]);

  const onNodeDragStop = useCallback((_: unknown, _node: CanvasNode, dragged: CanvasNode[]) => {
    const notes = new Set(dragged.filter((n) => n.type === "note").map((n) => n.id));
    const frames = new Set<string>();
    for (const n of dragged.filter((n) => n.type === "frame") as FrameNode[]) {
      frames.add(n.data.concept.id);
      n.data.concept.noteIds.forEach((id) => notes.add(id));
    }
    void persistLayout(notes, frames);
  }, [persistLayout]);

  const onConnect = useCallback((c: Connection) => {
    if (!c.source || !c.target || c.source === c.target) return;
    setPending({ from: toEndpoint(c.source), to: toEndpoint(c.target) });
  }, []);

  /**
   * While a connection is being dragged, the note or frame under the pointer lights up, so it's clear
   * what it will join; releasing anywhere over it connects to it, not only over its small dots.
   */
  const connectFrom = useRef<string | null>(null);
  const onConnectStart = useCallback((_: unknown, params: { nodeId: string | null }) => {
    connectFrom.current = params.nodeId;
    const mark = (event: PointerEvent) => {
      const over = document.elementsFromPoint(event.clientX, event.clientY)
        .map((el) => el.closest<HTMLElement>(".react-flow__node"))
        .find((el) => el && el.dataset.id && el.dataset.id !== connectFrom.current) ?? null;
      document.querySelectorAll(".react-flow__node.is-connect-target").forEach((el) => { if (el !== over) el.classList.remove("is-connect-target"); });
      over?.classList.add("is-connect-target");
    };
    const stop = () => {
      document.querySelectorAll(".react-flow__node.is-connect-target").forEach((el) => el.classList.remove("is-connect-target"));
      window.removeEventListener("pointermove", mark);
      window.removeEventListener("pointerup", stop);
    };
    window.addEventListener("pointermove", mark);
    window.addEventListener("pointerup", stop);
  }, []);

  const onConnectEnd = useCallback((event: MouseEvent | TouchEvent, state: FinalConnectionState) => {
    document.querySelectorAll(".react-flow__node.is-connect-target").forEach((el) => el.classList.remove("is-connect-target"));
    if (state.isValid || !state.fromNode) return;
    const point = "changedTouches" in event ? event.changedTouches[0]! : event;
    const target = document
      .elementsFromPoint(point.clientX, point.clientY)
      .map((el) => el.closest<HTMLElement>(".react-flow__node"))
      .find((el) => el && el.dataset.id && el.dataset.id !== state.fromNode!.id);
    if (target?.dataset.id) setPending({ from: toEndpoint(state.fromNode.id), to: toEndpoint(target.dataset.id) });
  }, []);

  const cancelConnect = useCallback(() => setPending(null), []);
  const finishConnect = async (kind: RelationKind, label?: string) => {
    if (!pending) return;
    try {
      await request(`${base}/relationships`, "POST", { ...pending, kind, label });
      setPending(null);
      await refresh();
    } catch (e) {
      setProblem((e as Error).message);
    }
  };

  const onDelete = useCallback(async ({ nodes: gone, edges: goneEdges }: { nodes: CanvasNode[]; edges: RelationEdgeType[] }) => {
    const goneIds = new Set(gone.map((n) => n.id));
    const notes = gone.filter((n) => n.type === "note").map((n) => n.id);
    const concepts = gone.filter((n) => n.type === "frame").map((n) => n.id.slice(FRAME.length));
    await Promise.all([
      ...notes.map((id) => request(`${base}/notes/${id}`, "DELETE")),
      ...concepts.map((id) => request(`${base}/concepts/${id}`, "DELETE")),
      // Lines into a deleted note go with it but stay on record, so an undo brings them back.
      ...goneEdges.filter((e) => !goneIds.has(e.source) && !goneIds.has(e.target)).map((e) => request(`${base}/relationships/${e.id}`, "DELETE")),
    ]);
    if (notes.length || concepts.length) setDeleted({ notes, concepts });
    await refresh();
  }, [base, refresh]);

  const undoDelete = async () => {
    if (!deleted) return;
    await Promise.all([
      ...deleted.notes.map((id) => request(`${base}/notes/${id}/restore`, "POST")),
      ...deleted.concepts.map((id) => request(`${base}/concepts/${id}`, "PATCH", { status: "confirmed" })),
    ]);
    setDeleted(null);
    await refresh();
  };

  const onSelectionChange = useCallback(({ nodes: ns, edges: es }: OnSelectionChangeParams) => {
    setSelection({
      notes: ns.filter((n) => n.type === "note").map((n) => n.id),
      frames: ns.filter((n) => n.type === "frame").map((n) => n.id.slice(FRAME.length)),
      edge: es.length === 1 ? es[0]!.id : null,
    });
  }, []);

  /** Snapshot first, so any arrangement can be put back exactly. */
  const snapshot = (): Snapshot => ({
    nodes: new Map(flow.getNodes().map((n) => [n.id, {
      x: n.position.x, y: n.position.y,
      ...(n.type === "frame" ? { width: n.measured?.width ?? (n.width as number), height: n.measured?.height ?? (n.height as number) } : {}),
    }])),
  });

  const applyLayout = (notes: Map<string, { x: number; y: number }>, frames = new Map<string, Box>()) => {
    setNodes((ns) => ns.map((n) => {
      if (n.type === "note" && notes.has(n.id)) return { ...n, position: notes.get(n.id)! };
      const f = n.type === "frame" ? frames.get(n.id.slice(FRAME.length)) : undefined;
      return f ? { ...n, position: { x: f.x, y: f.y }, width: f.width, height: f.height, style: { width: f.width, height: f.height } } : n;
    }));
  };

  const startPreview = (message: string, change: () => void) => {
    const before = snapshot();
    change();
    setPreview({ message, snapshot: before });
  };

  const keepPreview = async () => {
    setPreview(null);
    await persistLayout();
  };

  const putBack = () => {
    if (!preview) return;
    const snap = preview.snapshot.nodes;
    setNodes((ns) => ns.map((n) => {
      const s = snap.get(n.id);
      if (!s) return n;
      return s.width ? { ...n, position: { x: s.x, y: s.y }, width: s.width, height: s.height, style: { width: s.width, height: s.height } } : { ...n, position: { x: s.x, y: s.y } };
    }));
    setPreview(null);
  };

  const onTidy = () => {
    const { notes } = boxes();
    const chosen = notes.filter((n) => selection.notes.includes(n.id));
    startPreview(`Tidied ${chosen.length} notes.`, () => applyLayout(tidy(chosen)));
  };

  const onArrange = () => {
    if (!data) return;
    const { notes, frames } = boxes();
    const members = membership(notes, frames);
    const links = data.relationships.filter((r) => r.status === "confirmed").map((r) => ({ a: r.from.id, b: r.to.id }));
    const result = arrange(notes, frames.map((f) => ({ ...f, noteIds: members.get(f.id) ?? [] })), links);
    startPreview("Arranged by connections.", () => applyLayout(result.notes, result.frames));
    requestAnimationFrame(() => void flow.fitView({ duration: 400, padding: 0.15 }));
  };

  /** Draws a frame around notes, gathering them into it, and returns its id. */
  const frameAround = async (noteIds: string[], body: object, existingId?: string) => {
    const { notes } = boxes();
    const chosen = notes.filter((n) => noteIds.includes(n.id));
    const fitted = chosen.length ? gather(chosen) : { positions: new Map(), frame: { ...viewCenter(), width: 400, height: 260 } };
    await request(`${base}/canvas/positions`, "PATCH", {
      notes: [...fitted.positions].map(([id, p]) => ({ id, x: Math.round(p.x), y: Math.round(p.y) })),
    });
    const frame = { x: Math.round(fitted.frame.x), y: Math.round(fitted.frame.y), width: Math.round(fitted.frame.width), height: Math.round(fitted.frame.height) };
    if (existingId) {
      await request(`${base}/concepts/${existingId}`, "PATCH", { ...body, ...frame, noteIds });
      return existingId;
    }
    const { id } = await request<{ id: string }>(`${base}/concepts`, "POST", { name: "", noteIds, ...frame, ...body });
    return id;
  };

  const onGroup = async () => {
    const id = await frameAround(selection.notes, {});
    setNewFrameId(id);
    await refresh();
  };

  const onNewFrame = () => (selection.notes.length ? void onGroup() : void (async () => {
    const c = viewCenter();
    const { id } = await request<{ id: string }>(`${base}/concepts`, "POST", {
      name: "", noteIds: [], x: Math.round(c.x - 200), y: Math.round(c.y - 130), width: 400, height: 260,
    });
    setNewFrameId(id);
    await refresh();
  })());

  const onAcceptConcept = async (concept: Concept) => {
    await frameAround(concept.noteIds, { status: "confirmed" }, concept.id);
    await refresh();
  };

  // The tool looks for connections on its own once the notes have settled for a while,
  // never with more than three questions waiting, and never again for an unchanged canvas.
  const signature = useMemo(() => (data ? data.notes.map((n) => `${n.id}:${n.updatedAt}`).join("|") : ""), [data]);
  const openCount = data ? data.concepts.filter((c) => c.status === "suggested").length + data.relationships.filter((r) => r.status === "suggested").length : 0;
  const runRefresh = useCallback(async () => {
    setRefreshing(true);
    setRefreshError(null);
    try {
      await request(`${base}/suggestions/refresh`, "POST");
      localStorage.setItem(`fragment.suggested.${projectId}`, signature);
      await refresh();
    } catch (e) {
      setRefreshError((e as Error).message);
    } finally {
      setRefreshing(false);
    }
  }, [base, projectId, signature, refresh]);
  useEffect(() => {
    if (!data || data.notes.length < 3 || openCount >= 3 || editingId) return;
    if (localStorage.getItem(`fragment.suggested.${projectId}`) === signature) return;
    const timer = setTimeout(() => void runRefresh(), 20000);
    return () => clearTimeout(timer);
  }, [data, signature, openCount, editingId, projectId, runRefresh]);

  /** Where a tangent's target sits, so a kept tangent's note can start beside it. */
  const besideTarget = (t: Tangent) => {
    const { notes, frames } = boxes();
    let anchor: Box | undefined;
    if (t.target.kind === "note") anchor = notes.find((n) => n.id === t.target.id);
    if (t.target.kind === "concept") anchor = frames.find((f) => f.id === t.target.id);
    if (t.target.kind === "relationship") {
      const r = data?.relationships.find((x) => x.id === t.target.id);
      const end = r && (r.to.kind === "note" ? notes.find((n) => n.id === r.to.id) : frames.find((f) => f.id === r.to.id));
      anchor = end ?? undefined;
    }
    const wanted = anchor ? { x: anchor.x + anchor.width + 40, y: anchor.y } : (() => { const c = viewCenter(); return { x: c.x, y: c.y }; })();
    return freeSpot(wanted, { width: 276, height: 90 }, notes);
  };

  const tangentHandlers = {
    projectId,
    screens: screens.data ?? [],
    onAsk: async (target: { kind: "note" | "concept" | "relationship"; id: string }, moves: TangentMove[]) => {
      await request(`${base}/tangents`, "POST", { target, moves });
      await refresh();
    },
    onKeep: async (t: Tangent) => {
      const p = besideTarget(t);
      const note = await request<Note>(`${base}/tangents/${t.id}/keep`, "POST", { x: Math.round(p.x), y: Math.round(p.y) });
      selectAfterLoad.current = note.id;
      setEditingId(note.id);
      await refresh();
      void flow.setCenter(p.x + 130, p.y + 40, { duration: 300, zoom: flow.getZoom() });
    },
    onDiscard: async (t: Tangent) => {
      await request(`${base}/tangents/${t.id}/discard`, "POST");
      await refresh();
    },
    onDraw: async (t: Tangent, screenId: string) => {
      await request(`${base}/tangents/${t.id}/draw`, "POST", { screenId });
    },
    onFocus: (target: { kind: string; id: string }) => {
      const nodeId = target.kind === "concept" ? `${FRAME}${target.id}` : target.kind === "note" ? target.id : null;
      if (nodeId) {
        setNodes((ns) => ns.map((n) => ({ ...n, selected: n.id === nodeId })));
        const n = flow.getNode(nodeId);
        if (n) void flow.setCenter(n.position.x + 130, n.position.y + 40, { duration: 300, zoom: flow.getZoom() });
      } else {
        setEdges((es) => es.map((e) => ({ ...e, selected: e.id === target.id })));
      }
    },
  };

  const onDrop = (event: DragEvent) => {
    const files = imageFiles(event.dataTransfer);
    if (!files.length) return;
    event.preventDefault();
    const p = flow.screenToFlowPosition({ x: event.clientX, y: event.clientY });
    void createNote("note", p).then((note) => attach(note.id, files));
  };

  const relationById = (id: string) => data?.relationships.find((r) => r.id === id);
  const patchRelation = async (id: string, body: object) => {
    try {
      await request(`${base}/relationships/${id}`, "PATCH", body);
      await refresh();
    } catch (e) {
      setProblem((e as Error).message);
    }
  };
  const removeRelation = async (id: string) => {
    try {
      await request(`${base}/relationships/${id}`, "DELETE");
      await refresh();
    } catch (e) {
      setProblem((e as Error).message);
    }
  };

  // A new connection asks for its kind right where it was drawn. A selected one offers its menu there too.
  const shownEdges: RelationEdgeType[] = [
    ...edges.map((e) => {
      const r = e.selected && selection.edge === e.id && selection.notes.length === 0 && selection.frames.length === 0 ? relationById(e.id) : undefined;
      if (!r) return e;
      return {
        ...e,
        data: {
          ...e.data!,
          toolbar: (
            <ConnectionMenu
              relationship={r}
              onChoose={(kind, label) => void patchRelation(r.id, { kind, label })}
              onRemove={() => void removeRelation(r.id)}
              tangents={{ canvas: data!, ...tangentHandlers }}
            />
          ),
        },
      };
    }),
    ...(pending
      ? [{
          id: "pending", type: "relation" as const, source: toNodeId(pending.from), target: toNodeId(pending.to),
          data: {
            kind: "supports" as const, label: "", pending: true,
            toolbar: <NewConnection onChoose={(kind, label) => void finishConnect(kind, label)} onCancel={cancelConnect} />,
          },
        }]
      : []),
  ];

  // One note or frame selected: its tangents menu sits above it.
  const soloNode =
    selection.edge === null && selection.notes.length + selection.frames.length === 1
      ? selection.notes[0] ?? `${FRAME}${selection.frames[0]}`
      : null;
  const soloIsInspiration = !!soloNode && data?.notes.find((n) => n.id === soloNode)?.kind === "inspiration";
  const soloTarget = soloNode
    ? soloNode.startsWith(FRAME)
      ? { kind: "concept" as const, id: soloNode.slice(FRAME.length) }
      : { kind: "note" as const, id: soloNode }
    : null;
  const endpointName = (e: Endpoint) => {
    if (e.kind === "concept") return data?.concepts.find((c) => c.id === e.id)?.name || "a concept";
    const note = data?.notes.find((n) => n.id === e.id);
    return note ? excerpt(note, 50) : "a note";
  };

  if (error) return <p className="error stage-message">{error}</p>;

  return (
    <div className={`canvas-view has-toolrail ${railOpen ? "rail-open" : ""}`}>
      <div className="canvas-surface" ref={wrapper} onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
        <svg width="0" height="0" style={{ position: "absolute" }} aria-hidden="true">
          <defs>
            <marker id="relation-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M 0 1 L 9 5 L 0 9" fill="none" stroke="var(--graphite)" strokeWidth="1.4" />
            </marker>
          </defs>
        </svg>
        <ReactFlow<CanvasNode, RelationEdgeType>
          nodes={nodes}
          edges={shownEdges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          onConnectStart={onConnectStart}
          onConnectEnd={onConnectEnd}
          // The line snaps to the nearest dot of a note from well away, not only when right on it.
          connectionRadius={64}
          connectionLineStyle={{ stroke: "var(--accent)", strokeWidth: 1.75 }}
          onNodeDragStart={onNodeDragStart}
          onNodeDrag={onNodeDrag}
          onNodeDragStop={onNodeDragStop}
          onNodeDoubleClick={(_, n) => {
            if (n.type !== "note") return;
            if ((n as NoteNode).data.note.kind === "inspiration") setOpenInspiration(n.id);
            else setEditingId(n.id);
          }}
          onPaneClick={() => setEditingId(null)}
          onDelete={(params) => void onDelete(params)}
          onSelectionChange={onSelectionChange}
          connectionMode={ConnectionMode.Loose}
          selectionOnDrag
          selectionMode={SelectionMode.Partial}
          panOnDrag={[1, 2]}
          panOnScroll
          zoomOnPinch
          zoomOnDoubleClick={false}
          deleteKeyCode={["Backspace", "Delete"]}
          multiSelectionKeyCode={["Shift", "Meta", "Control"]}
          minZoom={0.15}
          maxZoom={2}
          fitView={!focusNoteId}
          fitViewOptions={{ padding: 0.2, maxZoom: 1 }}
          attributionPosition="bottom-right"
        >
          <Background variant={BackgroundVariant.Dots} gap={22} size={1.6} color="#c9cdd4" />
          {data && soloNode && soloTarget && soloNode !== editingId && !soloIsInspiration && (
            <NodeToolbar nodeId={soloNode} isVisible position={Position.Bottom} offset={8} className="nodrag nopan nowheel">
              <div className="canvas-menu">
                <TangentMenu key={soloNode} target={soloTarget} canvas={data} {...tangentHandlers} />
              </div>
            </NodeToolbar>
          )}
          {preview && (
            <Panel position="top-center" className="canvas-bar floating">
              <span>{preview.message}</span>
              <button className="button primary" onClick={() => void keepPreview()}>Keep</button>
              <button className="button quiet" onClick={putBack}>Put everything back</button>
            </Panel>
          )}
          {(deleted || problem) && (
            <Panel position="bottom-right" className="canvas-bar floating undo-bar"
              onMouseEnter={() => setHoldToast(true)} onMouseLeave={() => setHoldToast(false)}>
              {problem && <span className="error">{problem}</span>}
              {deleted && (
                <>
                  <svg key={toastRun} className={`toast-timer ${holdToast ? "is-held" : ""}`} viewBox="0 0 16 16" aria-hidden="true">
                    <circle cx="8" cy="8" r="6" className="toast-timer-track" />
                    <circle cx="8" cy="8" r="6" className="toast-timer-ring" />
                  </svg>
                  <span>Deleted.</span>
                  <button className="link" onClick={() => void undoDelete()}>Undo</button>
                </>
              )}
            </Panel>
          )}
        </ReactFlow>
        {data && data.notes.length === 0 && (
          <div className="canvas-empty">
            <p className="designer">
              Press N and start writing. What is this product for? How should it feel? Paste or drop a screenshot of something you admire.
            </p>
          </div>
        )}
      </div>
      {/* The tools, a bar fixed down the right edge: what to add, then the questions about your notes. */}
      <nav className="canvas-tools is-vertical canvas-toolrail" aria-label="Canvas tools">
        <button className="tool" onClick={() => void createNote()} title="Add a note (N)">
          <span className="tool-icon"><Icon name="note" /></span> Note
        </button>
        <button className="tool" onClick={() => void createNote("summary")}>
          <span className="tool-icon"><Icon name="summary" /></span> Summary
        </button>
        <button className="tool" onClick={onNewFrame} title={selection.notes.length ? "Frame the selected notes" : "Add a frame"}>
          <span className="tool-icon"><Icon name="frame" /></span> {selection.notes.length ? "Frame it" : "Frame"}
        </button>
        <button className="tool" onClick={() => inspirationInput.current?.click()}>
          <span className="tool-icon"><Icon name="image" /></span> Inspiration
        </button>
        <input ref={inspirationInput} type="file" accept="image/*" multiple hidden aria-label="Add inspiration images"
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = "";
            if (files.length) void addInspirations(files);
          }} />
        {data && (
          <>
            <span className="tool-divider" aria-hidden="true" />
            <QuestionsFlyout
            canvas={data}
            name={endpointName}
            refreshing={refreshing}
            refreshError={refreshError}
            onRefresh={() => void runRefresh()}
            onHover={setHighlight}
            onAcceptConcept={(c) => void onAcceptConcept(c)}
            onDismissConcept={(c) => void request(`${base}/concepts/${c.id}`, "PATCH", { status: "dismissed" }).then(refresh)}
            onAnswerRelation={(r, body) => void patchRelation(r.id, body)}
          />
          </>
        )}
      </nav>
      {data && openInspiration && (() => {
        const note = data.notes.find((n) => n.id === openInspiration);
        return note ? (
          <InspirationView
            key={note.id}
            base={base}
            note={note}
            breaking={breaking.includes(note.id)}
            onBreakDown={() => breakDown(note.id)}
            onKeep={(aspect) => keepAspect(note, aspect)}
            onShowNote={showNote}
            onChanged={refresh}
            onClose={() => setOpenInspiration(null)}
          />
        ) : null;
      })()}
      {/* Folded, Settings is a slim strip like the screen's Direction and Harness columns. */}
      {data && !railOpen && (
        <div className="margin-strip">
          <button className="rail-strip" onClick={() => setRail(true)} aria-expanded={false} title="Open Settings: the project goal and how notes are organized">
            <Icon name="panel" />
            <span className="rail-strip-label">Settings</span>
          </button>
        </div>
      )}
      {data && railOpen && (
        <Margin
          threads={threads}
          screens={screenList}
          onThreadsChanged={onThreadsChanged}
          onHide={() => setRail(false)}
          base={base}
          canvas={data}
          selectedNoteIds={selection.notes}
          selectedFrameIds={selection.frames}
          onGroup={() => void onGroup()}
          onTidy={onTidy}
          onArrange={onArrange}
          onChanged={refresh}
        />
      )}
    </div>
  );
}
