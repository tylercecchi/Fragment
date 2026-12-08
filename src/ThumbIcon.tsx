/**
 * A thumb drawn as pixels: a solid outline with its body in ordered dither, like the rest of
 * Fragment's dither work. Chosen, the body fills solid. Down is the same thumb turned over.
 */

// "#" outline, "+" body, "." empty. 12 × 12.
const THUMB = [
  "......##....",
  ".....#++#...",
  ".....#++#...",
  "....#+++#...",
  "###.#+++####",
  "#+#.#++++++#",
  "#+#.#+++++##",
  "#+#.#++++++#",
  "#+#.#+++++##",
  "#+#.#++++++#",
  "#+#.#+++++#.",
  "###.######..",
];

/** 4×4 ordered (Bayer) thresholds, 0–1. */
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);

/** Cells to draw for a given body density (0 empty, 1 solid). */
function cells(density: number): { x: number; y: number; body: boolean }[] {
  const out: { x: number; y: number; body: boolean }[] = [];
  THUMB.forEach((row, y) => [...row].forEach((c, x) => {
    if (c === "#") out.push({ x, y, body: false });
    else if (c === "+" && density > BAYER[(y & 3) * 4 + (x & 3)]!) out.push({ x, y, body: true });
  }));
  return out;
}
const DITHERED = cells(0.5);
const SOLID = cells(1);

export function ThumbIcon({ down = false, filled = false }: { down?: boolean; filled?: boolean }) {
  const list = filled ? SOLID : DITHERED;
  return (
    <svg className="thumb-icon" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" shapeRendering="crispEdges"
      style={down ? { transform: "scaleY(-1)" } : undefined}>
      {list.map((c) => <rect key={`${c.x}.${c.y}`} x={c.x} y={c.y} width="1" height="1" fill="currentColor" />)}
    </svg>
  );
}
