import { useEffect, useRef } from "react";

/** 4×4 ordered (Bayer) dither thresholds, 0–1, as in the pick's wave. */
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);
const PIXEL = 2; // CSS pixels per dither cell
const DX = 5; // the shadow falls this far right…
const DY = 9; // …and this far down, lit from above like the rest of the app
const SPREAD = 26; // how far past the offset edge it reaches
const REACH = 5.6; // cells over which it thins out
const DENSITY = 0.7; // at its densest, under the screen
const NEAR: [number, number, number] = [72, 78, 90]; // a neutral graphite near the screen…
const FAR: [number, number, number] = [110, 116, 128]; // …a touch lighter as it spreads
const STRENGTH = 0.6; // the darkest a dot gets, at the edge; each fades with distance (a gradient through the dither)
const FADE = 4.6; // cells over which the dots fade (shorter than REACH: a steeper, more dramatic gradient)
const CORNER = 16; // CSS px: how round the shadow's corners are (the screen's own radius)
const UNDER = 8; // CSS px: the shadow starts this far in, under the screen, so what shows is already fading
const APPEAR = 650; // ms for the dots to arrive or leave


/**
 * The picked screen's mark: a tight, soft drop shadow made of graphite dither dots that also fade with distance, falling below and to the right of the
 * screen and its toolbar. After a pick it arrives dot by dot, nearest the edge first; taking the pick
 * back sends the dots away the same way. During the pick's wave there is none.
 */
export function DitherShadow({ shown, waving = false }: { shown: boolean; waving?: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const paint = useRef<(progress: number) => void>(() => {});
  const wasVisible = useRef(shown && !waving);

  useEffect(() => {
    const el = canvas.current!;
    const host = el.parentElement!; // the design, positioned
    const col = host.closest<HTMLElement>(".focus-col") ?? host;
    const frame = host.querySelector<HTMLElement>(":scope > .frame");
    const bar = col.querySelector<HTMLElement>(".design-bar-wrap > .draft-actions");
    if (!frame) return;
    let size = "";
    const draw = () => {
      // The unit the shadow falls from: the toolbar's top to the screen's bottom.
      const h = host.getBoundingClientRect();
      const f = frame.getBoundingClientRect();
      const top = bar ? Math.min(bar.getBoundingClientRect().top, f.top) : f.top;
      const unit = { left: f.left - h.left, top: top - h.top, width: f.width, height: f.bottom - top };
      const pad = SPREAD + Math.max(DX, DY);
      Object.assign(el.style, {
        left: `${unit.left - pad}px`, top: `${unit.top - pad}px`, width: `${unit.width + pad * 2}px`, height: `${unit.height + pad * 2}px`,
      });
      const w = Math.round((unit.width + pad * 2) / PIXEL);
      const hh = Math.round((unit.height + pad * 2) / PIXEL);
      if (`${w}x${hh}` === size) return;
      size = `${w}x${hh}`;
      el.width = w;
      el.height = hh;
      const ctx = el.getContext("2d")!;
      const img = ctx.createImageData(w, hh);
      const px = img.data;
      const radius = CORNER / PIXEL;
      /** Distance outside a rounded rectangle (0 inside); `wl`/`wt` weight the left and top sides. */
      const outside = (x: number, y: number, rc: { l: number; t: number; r: number; b: number }, wl = 1, wt = 1) => {
        const il = rc.l + radius, ir = rc.r - radius, it = rc.t + radius, ib = rc.b - radius;
        const dx = x < il ? (il - x) * (x < rc.l ? wl : 1) : x >= ir ? x - ir + 1 : 0;
        const dy = y < it ? (it - y) * (y < rc.t ? wt : 1) : y >= ib ? y - ib + 1 : 0;
        return Math.max(0, Math.hypot(dx, dy) - radius);
      };
      const p = pad / PIXEL;
      // The unit itself, and the shadow's rectangle (the unit moved down and right).
      const u = { l: p, t: p, r: w - p, b: hh - p };
      // The shadow's rectangle: the unit moved down and right, and drawn in under it, so its densest part is hidden.
      const under = UNDER / PIXEL;
      const s = { l: u.l + DX / PIXEL + under, t: u.t + DY / PIXEL + under, r: u.r + DX / PIXEL - under, b: u.b + DY / PIXEL - under };
      const list: { o: number; at: number; alpha: number }[] = [];
      for (let y = 0; y < hh; y++) {
        for (let x = 0; x < w; x++) {
          if (outside(x, y, u) === 0) continue; // under the screen itself (its corners are round too)
          // Lit from above and the left: on those sides it fades three times as fast.
          const d = outside(x, y, s, 3, 3);
          const v = Math.exp(-d / REACH) * DENSITY;
          if (v <= BAYER[(y & 3) * 4 + (x & 3)]!) continue;
          const o = (y * w + x) * 4;
          // Blue at the edge, turning neutral as it spreads.
          const t = Math.min(1, Math.max(0, (d - under) / (SPREAD / PIXEL / 2)));
          px[o] = NEAR[0] + (FAR[0] - NEAR[0]) * t; px[o + 1] = NEAR[1] + (FAR[1] - NEAR[1]) * t; px[o + 2] = NEAR[2] + (FAR[2] - NEAR[2]) * t;
          const alpha = Math.round(255 * STRENGTH * Math.exp(-d / FADE));
          list.push({ alpha, o, at: Math.min(1, (d / (SPREAD / PIXEL)) * 0.6 + Math.random() * 0.4) });
        }
      }
      paint.current = (progress: number) => {
        for (const dot of list) px[dot.o + 3] = dot.at <= progress ? dot.alpha : 0;
        ctx.putImageData(img, 0, 0);
      };
      paint.current(wasVisible.current ? 1 : 0);
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(frame);
    if (bar) observer.observe(bar);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const visible = shown && !waving;
    const was = wasVisible.current;
    wasVisible.current = visible;
    if (waving || visible === was || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      paint.current(visible ? 1 : 0);
      return;
    }
    let frame = 0;
    const start = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / APPEAR);
      const eased = 1 - (1 - t) ** 2;
      paint.current(visible ? eased : 1 - eased);
      if (t < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [shown, waving]);

  return <canvas ref={canvas} className="dither-shadow" aria-hidden="true" />;
}
