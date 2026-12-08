// Pure layout helpers. The canvas calls these only when the designer asks, and every
// result can be undone. None of this reaches the model: position is the designer's alone.

export interface Box {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FrameBox extends Box {
  noteIds: string[];
}

const GAP = 36;
export const FRAME_PAD = 28;
/** Room at the top of a frame for its name and summary. */
export const FRAME_HEADER = 96;

const overlaps = (a: Box, b: Box) =>
  a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;

/** The nearest spot at or below a point where a new note won't sit on top of another. */
export function freeSpot(at: { x: number; y: number }, size: { width: number; height: number }, taken: Box[]) {
  const spot = { id: "", ...at, ...size };
  for (let i = 0; i < 200 && taken.some((t) => overlaps(spot, t)); i++) {
    const hit = taken.find((t) => overlaps(spot, t))!;
    spot.y = hit.y + hit.height + 20;
  }
  return { x: spot.x, y: spot.y };
}

export const center = (b: Box) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });

const contains = (f: Box, p: { x: number; y: number }) =>
  p.x >= f.x && p.x <= f.x + f.width && p.y >= f.y && p.y <= f.y + f.height;

/** A note belongs to the smallest frame its center sits in. */
export function membership(notes: Box[], frames: Box[]): Map<string, string[]> {
  const result = new Map(frames.map((f) => [f.id, [] as string[]]));
  for (const note of notes) {
    const inside = frames.filter((f) => contains(f, center(note))).sort((a, b) => a.width * a.height - b.width * b.height);
    if (inside[0]) result.get(inside[0].id)!.push(note.id);
  }
  return result;
}

/** Packs boxes into rows in reading order, starting at a point. Returns new top-left corners. */
export function pack(boxes: Box[], origin: { x: number; y: number }, columns?: number): Map<string, { x: number; y: number }> {
  const ordered = [...boxes].sort((a, b) => (Math.abs(a.y - b.y) < 40 ? a.x - b.x : a.y - b.y));
  const cols = columns ?? Math.max(1, Math.ceil(Math.sqrt(ordered.length)));
  const colWidth = Math.max(...ordered.map((b) => b.width), 0) + GAP;
  const out = new Map<string, { x: number; y: number }>();
  let y = origin.y;
  for (let i = 0; i < ordered.length; i += cols) {
    const row = ordered.slice(i, i + cols);
    row.forEach((b, j) => out.set(b.id, { x: origin.x + j * colWidth, y }));
    y += Math.max(...row.map((b) => b.height)) + GAP;
  }
  return out;
}

export function bounds(boxes: Box[]) {
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  return {
    x,
    y,
    width: Math.max(...boxes.map((b) => b.x + b.width)) - x,
    height: Math.max(...boxes.map((b) => b.y + b.height)) - y,
  };
}

/** Straightens and spaces a selection in place. Connections are untouched. */
export function tidy(boxes: Box[]) {
  if (boxes.length === 0) return new Map<string, { x: number; y: number }>();
  const b = bounds(boxes);
  return pack(boxes, { x: b.x, y: b.y });
}

/** Lays notes inside a frame and sizes the frame to fit them. */
export function fitFrame(frame: { x: number; y: number; width: number }, notes: Box[]) {
  const cols = Math.max(1, Math.min(3, Math.ceil(Math.sqrt(notes.length))));
  const positions = pack(notes, { x: frame.x + FRAME_PAD, y: frame.y + FRAME_HEADER }, cols);
  const placed = notes.map((n) => ({ ...n, ...positions.get(n.id)! }));
  const inner = placed.length ? bounds(placed) : { x: frame.x, y: frame.y + FRAME_HEADER, width: 260, height: 80 };
  return {
    positions,
    frame: {
      x: frame.x,
      y: frame.y,
      width: Math.max(frame.width, inner.x + inner.width - frame.x + FRAME_PAD),
      height: inner.y + inner.height - frame.y + FRAME_PAD,
    },
  };
}

/** Where to draw a frame so it gathers these notes, near where most of them already are. */
export function gather(notes: Box[]) {
  const b = bounds(notes);
  const c = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  const width = Math.min(3, Math.ceil(Math.sqrt(notes.length))) * (Math.max(...notes.map((n) => n.width)) + GAP) + FRAME_PAD * 2 - GAP;
  return fitFrame({ x: Math.round(c.x - width / 2), y: Math.round(b.y - FRAME_HEADER), width }, notes);
}

interface Link {
  a: string;
  b: string;
}

/**
 * Arranges by structure: each frame's notes are packed inside it; notes linked to each other
 * (or to a frame) sit together in groups below the frames; notes with no connections go to a
 * column at the left edge, where it's easy to see what's still loose.
 */
export function arrange(notes: Box[], frames: FrameBox[], links: Link[]) {
  const notePositions = new Map<string, { x: number; y: number }>();
  const frameBoxes = new Map<string, Box>();
  const inFrame = new Set(frames.flatMap((f) => f.noteIds));
  const byId = new Map(notes.map((n) => [n.id, n]));

  // Frames keep their place; their contents are packed.
  for (const f of frames) {
    const members = f.noteIds.flatMap((id) => (byId.get(id) ? [byId.get(id)!] : []));
    const fitted = fitFrame(f, members);
    fitted.positions.forEach((p, id) => notePositions.set(id, p));
    frameBoxes.set(f.id, { id: f.id, ...fitted.frame });
  }

  // Group loose notes by what they connect to.
  const loose = notes.filter((n) => !inFrame.has(n.id));
  const parent = new Map<string, string>();
  const find = (x: string): string => (parent.get(x) === x || !parent.has(x) ? x : find(parent.get(x)!));
  const union = (a: string, b: string) => parent.set(find(a), find(b));
  for (const n of loose) parent.set(n.id, n.id);
  const looseIds = new Set(loose.map((n) => n.id));
  const linked = new Set<string>();
  for (const l of links) {
    if (looseIds.has(l.a)) linked.add(l.a);
    if (looseIds.has(l.b)) linked.add(l.b);
    if (looseIds.has(l.a) && looseIds.has(l.b)) union(l.a, l.b);
  }

  const all = [...frameBoxes.values(), ...notes.filter((n) => inFrame.has(n.id))];
  const top = all.length ? bounds(all) : bounds(notes);
  let x = top.x;
  const below = all.length ? top.y + top.height + GAP * 3 : top.y;
  const groups = new Map<string, Box[]>();
  for (const n of loose.filter((n) => linked.has(n.id))) {
    const root = find(n.id);
    groups.set(root, [...(groups.get(root) ?? []), n]);
  }
  for (const group of groups.values()) {
    const placed = pack(group, { x, y: below }, Math.min(3, group.length));
    placed.forEach((p, id) => notePositions.set(id, p));
    const moved = group.map((n) => ({ ...n, ...placed.get(n.id)! }));
    x = bounds(moved).x + bounds(moved).width + GAP * 3;
  }

  const unlinked = loose.filter((n) => !linked.has(n.id));
  const width = Math.max(0, ...unlinked.map((n) => n.width));
  let y = top.y;
  for (const n of unlinked) {
    notePositions.set(n.id, { x: top.x - width - GAP * 4, y });
    y += n.height + GAP / 2;
  }
  return { notes: notePositions, frames: frameBoxes };
}
