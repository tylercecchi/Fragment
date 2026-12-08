import { useLayoutEffect, useRef, type RefObject } from "react";

/** 4×4 ordered (Bayer) dither thresholds, 0–1, as in the pick's wave. */
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);
const CELL = 3; // CSS pixels per dither cell
const OUT = 320; // ms for the old toolbar to disintegrate
const IN = 380; // ms for the new one to come together
const OVERLAP = 120; // ms the two run together

/**
 * A mask that shows the toolbar's cells still standing at `progress` (0 = whole, 1 = gone). Each cell's
 * turn comes from the dither pattern, a little noise, and its place along the bar, so it breaks up in
 * a sweep from `from` ("left" or "right") rather than all at once.
 */
type From = "left" | "right" | "ends" | "middle";
/**
 * The dissolve is drawn ahead as a short run of frames, one per step, and reused: building and
 * encoding an image every frame was what made it stutter.
 */
const STEPS = 28;
const frames = new Map<string, string[]>();
function framesFor(w: number, h: number, from: From): string[] {
  const key = `${Math.ceil(w)}x${Math.ceil(h)}:${from}`;
  let list = frames.get(key);
  if (!list) {
    list = Array.from({ length: STEPS + 1 }, (_, i) => draw(w, h, i / STEPS, from));
    // Decode each once now, so swapping between them later is instant.
    for (const url of list) { const img = new Image(); img.src = url.slice(4, -1); }
    frames.set(key, list);
    if (frames.size > 12) frames.delete(frames.keys().next().value!);
  }
  return list;
}
function mask(w: number, h: number, progress: number, from: From): string {
  const list = framesFor(w, h, from);
  return list[Math.max(0, Math.min(STEPS, Math.round(progress * STEPS)))]!;
}
function draw(w: number, h: number, progress: number, from: From): string {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.ceil(w));
  canvas.height = Math.max(1, Math.ceil(h));
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#000";
  const cols = Math.ceil(w / CELL);
  const rows = Math.ceil(h / CELL);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const centred = Math.abs(x / cols - 0.5) * 2; // 0 at the middle, 1 at the ends
      const along = from === "left" ? x / cols : from === "right" ? 1 - x / cols : from === "ends" ? 1 - centred : centred;
      const noise = ((Math.sin(x * 12.9898 + y * 78.233) * 43758.5453) % 1 + 1) % 1;
      const turn = along * 0.55 + BAYER[(y & 3) * 4 + (x & 3)]! * 0.3 + noise * 0.15;
      if (turn >= progress) ctx.fillRect(x * CELL, y * CELL, CELL, CELL);
    }
  }
  return `url(${canvas.toDataURL()})`;
}

/**
 * Runs an animation in steps of about 20 a second, not every display frame: a pixel dissolve reads
 * well stepped, and each new mask makes the browser redraw the toolbar's glass, so fewer is smoother.
 */
const STEP_MS = 48;
function run(duration: number, frame: (t: number) => void, done?: () => void) {
  const start = performance.now();
  let shown = -Infinity;
  const step = (now: number) => {
    const t = Math.min(1, (now - start) / duration);
    if (now - shown >= STEP_MS || t === 1) { shown = now; frame(t); }
    if (t < 1) requestAnimationFrame(step);
    else done?.();
  };
  requestAnimationFrame(step);
}

/** The frame each element is showing, so the same one isn't set twice. */
const showing = new WeakMap<HTMLElement, string>();
const setMask = (el: HTMLElement, value: string) => {
  if (showing.get(el) === value) return;
  showing.set(el, value);
  el.style.setProperty("mask-image", value);
  el.style.setProperty("-webkit-mask-image", value);
  el.style.setProperty("mask-size", "100% 100%");
  el.style.setProperty("-webkit-mask-size", "100% 100%");
};
const clearMask = (el: HTMLElement) => {
  showing.delete(el);
  for (const p of ["mask-image", "-webkit-mask-image", "mask-size", "-webkit-mask-size"]) el.style.removeProperty(p);
};

/**
 * When the view changes and the toolbar would jump to a new place, it disintegrates where it was and
 * comes back together where it now sits: a copy left behind dissolves dot by dot, sweeping away from
 * the new spot, while the real toolbar assembles the same way in reverse. Nothing plays if it doesn't
 * move, or with reduced motion.
 */
export function useToolbarSwap(toolbar: RefObject<HTMLElement | null>, view: string) {
  const last = useRef<DOMRect | null>(null);
  const lastView = useRef(view);
  const busy = useRef(false);

  // Where the toolbar last rested, kept fresh cheaply.
  useLayoutEffect(() => {
    const read = () => { if (!busy.current && toolbar.current) last.current = toolbar.current.getBoundingClientRect(); };
    read();
    const timer = window.setInterval(read, 250);
    window.addEventListener("resize", read);
    return () => { window.clearInterval(timer); window.removeEventListener("resize", read); };
  }, [toolbar]);

  useLayoutEffect(() => {
    const el = toolbar.current;
    const changed = lastView.current !== view;
    lastView.current = view;
    const before = last.current;
    if (!el || !changed || !before || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    // The new view may lay out its side panels a moment later, so watch briefly for the move.
    busy.current = true;
    const centre = (r: DOMRect) => r.left + r.width / 2;
    const started = performance.now();
    let frame = 0;
    const watch = () => {
      const now = el.getBoundingClientRect();
      if (Math.abs(centre(now) - centre(before)) > 4) { swap(el, before, now, () => { busy.current = false; last.current = el.getBoundingClientRect(); }); return; }
      if (performance.now() - started > 1200) { busy.current = false; return; }
      frame = requestAnimationFrame(watch);
    };
    watch();
    return () => cancelAnimationFrame(frame);
  }, [toolbar, view]);
}

/** Plays the swap: a copy at `before` disintegrates while the real toolbar, at `now`, comes together. */
function swap(el: HTMLElement, before: DOMRect, now: DOMRect, done: () => void) {
  const away: "left" | "right" = now.left > before.left ? "left" : "right";
  const ghost = el.cloneNode(true) as HTMLElement;
  ghost.removeAttribute("id");
  ghost.setAttribute("aria-hidden", "true");
  ghost.inert = true;
  ghost.classList.remove("is-tucked");
  Object.assign(ghost.style, {
    position: "fixed", left: `${before.left}px`, top: `${before.top}px`, width: `${before.width}px`, height: `${before.height}px`,
    bottom: "auto", transform: "none", maxWidth: "none", margin: "0", pointerEvents: "none", zIndex: "41", transition: "none",
  });
  document.body.appendChild(ghost);
  setMask(ghost, mask(before.width, before.height, 0, away));
  run(OUT, (t) => {
    setMask(ghost, mask(before.width, before.height, t * t, away));
    ghost.style.opacity = String(1 - t * 0.3);
  }, () => ghost.remove());

  // The real one comes together where it now sits: the same dissolve, reversed.
  const toward: "left" | "right" = away === "left" ? "right" : "left";
  setMask(el, mask(now.width, now.height, 1, toward));
  el.classList.add("is-dissolving");
  ghost.classList.add("is-dissolving");
  window.setTimeout(() => {
    run(IN, (t) => setMask(el, mask(now.width, now.height, (1 - t) ** 2, toward)), () => {
      el.classList.remove("is-dissolving");
      if (el.classList.contains("is-tucked")) setMask(el, mask(now.width, now.height, 1, "ends"));
      else clearMask(el);
      done();
    });
  }, OUT - OVERLAP);
}

/**
 * Tucking the toolbar away on scroll, and bringing it back: a slide down off the edge with a fade, in
 * CSS (.toolbar.is-tucked), which the browser runs without redrawing the bar. While it moves, plain
 * frosted glass stands in for the liquid glass, which is too costly to redraw as it travels.
 */
const settle = new WeakMap<HTMLElement, number>();
export function dissolveToolbar(el: HTMLElement, show: boolean) {
  clearMask(el);
  el.classList.add("is-dissolving");
  window.clearTimeout(settle.get(el));
  if (show) settle.set(el, window.setTimeout(() => el.classList.remove("is-dissolving"), 360));
}
