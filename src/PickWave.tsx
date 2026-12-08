import { useEffect, useRef } from "react";
import { PICK_WAVE } from "./pickWaveEvent";

/** 4×4 ordered (Bayer) dither thresholds, 0–1. */
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);

const PIXEL = 2; // CSS pixels per dither cell: chunky enough to read as dither on any screen.

/*
 * Dials, in the visual dictionary's terms:
 *   dithering — the whole screen turns one-bit for the moment: graphite on white, the wave's front in the
 *               accent · ordered/Bayer 4×4 · chunky 2px cells · darkness boosted ×2.6 so light greys show
 *   liquid-ripple — a travelling front shaped as one arc, its middle leading upward, crests inside it ·
 *               the screen warps under the front (rows sideways, columns up and down, ~8% of the width) ·
 *               damping: the warp lags behind the front and dies away as the screen settles
 *   dissolve — in: the screen dithers over DITHER_IN · out: behind the wave, the dither dissolves back into
 *               the live design, nearest the bottom first
 *   motion-ceremony — ceremonial, ~1.8s in all, ease-in on the rise; fires only on a pick
 *   liquid-reveal — source & direction: from the bottom up · reduced motion: none
 *   a soft accent gradient travels behind the front (16% at its strongest)
 *   selected state — behind the front the screen is left in bluescale (.bluescale in styles.css), which stays while picked
 */
const DITHER_IN = 200;
const RISE = 1700;
const ACCENT: [number, number, number] = [0, 3, 255];
const GRAPHITE: [number, number, number] = [42, 45, 51];
const PAPER: [number, number, number] = [255, 255, 255];

/**
 * Picking a design as Closest runs a wave up it. The screen first turns to dither, so it becomes
 * part of the wave; an arc of accent rises from the bottom, warping the screen as it passes; behind
 * it the warp lags and dies away, and the dither dissolves back into the design. Drawn from the
 * design's screenshot on a canvas over the live design, which itself is never touched.
 */
export function PickWave({ draftId, screenshotUrl, onStart, onCovered, onEnd }: {
  draftId: string; screenshotUrl: string | null; onStart?: () => void;
  /** The dither now covers the whole screen: what's under it can change unseen (to bluescale). */
  onCovered?: () => void;
  onEnd?: () => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const callbacks = useRef({ onStart, onCovered, onEnd });
  callbacks.current = { onStart, onCovered, onEnd };
  const image = useRef<HTMLImageElement | null>(null);

  // Load the screenshot ahead, so the wave starts the moment the pick is made.
  useEffect(() => {
    if (!screenshotUrl) return;
    const img = new Image();
    img.src = screenshotUrl;
    image.current = img;
  }, [screenshotUrl]);

  useEffect(() => {
    let frame = 0;
    const play = (event: Event) => {
      if ((event as CustomEvent<string>).detail !== draftId) return;
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      const el = canvas.current;
      const img = image.current;
      const box = el?.parentElement;
      if (!el || !box || !img?.complete || !img.naturalWidth) return;
      cancelAnimationFrame(frame);

      const w = Math.max(1, Math.round(box.clientWidth / PIXEL));
      const h = Math.max(1, Math.round(box.clientHeight / PIXEL));
      el.width = w;
      el.height = h;
      const source = document.createElement("canvas");
      source.width = w;
      source.height = h;
      const sctx = source.getContext("2d", { willReadFrequently: true })!;
      sctx.fillStyle = "#fff";
      sctx.fillRect(0, 0, w, h);
      sctx.drawImage(img, 0, 0, w, (img.naturalHeight / img.naturalWidth) * w);
      const src = sctx.getImageData(0, 0, w, h).data;
      // Each cell's darkness, boosted so light greys still dither.
      const dark = new Float32Array(w * h);
      for (let i = 0; i < w * h; i++) {
        const lum = (0.299 * src[i * 4]! + 0.587 * src[i * 4 + 1]! + 0.114 * src[i * 4 + 2]!) / 255;
        dark[i] = Math.min(1, (1 - lum) * 2.6);
      }
      const ctx = el.getContext("2d")!;
      const out = ctx.createImageData(w, h);
      const px = out.data;

      // Sizes follow what's on screen, not the whole (possibly very long) design.
      const view = Math.min(h, Math.round(window.innerHeight / PIXEL));
      const half = Math.max(20, view * 0.1); // the front's half-height
      const swell = half * 1.1; // how far the arc's middle leads
      const amp = Math.max(6, w * 0.08); // the warp at the front
      const lag = view * 0.22; // how far behind the front the warp lingers
      const restoreAt = half * 1.4; // behind the front, where the dither starts dissolving back
      const restoreLen = view * 0.38;
      const trailAt = half * 1.3;
      const trailSpread = half * 2.4;
      const tail = restoreAt + restoreLen + swell; // everything behind the front that has to clear the top
      const crest = (Math.PI * 2) / (half * 0.62);
      const kx = (Math.PI * 2) / w;
      const off = new Float32Array(w);
      // Only the rows on screen are drawn each frame; the rest stay clear.
      const rect = box.getBoundingClientRect();
      const yFrom = Math.max(0, Math.floor(-rect.top / PIXEL) - 8);
      const yTo = Math.min(h, Math.ceil((window.innerHeight - rect.top) / PIXEL) + 8);
      const start = performance.now();
      let covered = false;
      callbacks.current.onStart?.();

      const draw = (now: number) => {
        const elapsed = now - start;
        const time = elapsed / 1000;
        const ditherIn = Math.min(1, elapsed / DITHER_IN);
        const t = Math.min(1, Math.max(0, (elapsed - DITHER_IN * 0.6) / RISE));
        const eased = t ** 1.7; // ease-in: starts slow and gathers speed up the screen
        // Rises from just below the visible part of the design until its tail has cleared the top of the view.
        const centre = yTo + half * 2 + swell - eased * (yTo - yFrom + half * 2 + swell * 2 + tail);
        const glowIn = Math.min(1, t * 5);
        for (let x = 0; x < w; x++) {
          const u = (x / (w - 1)) * 2 - 1;
          off[x] = -swell * (1 - u * u) + swell * 0.5 + swell * 0.08 * Math.sin(x * kx * 1.5 + time * 5);
        }
        for (let y = yFrom; y < yTo; y++) {
          for (let x = 0; x < w; x++) {
            const o = (y * w + x) * 4;
            const b = BAYER[(y & 3) * 4 + (x & 3)]!;
            const local = y - centre - off[x]!; // < 0: the wave hasn't reached it; > 0: it has passed
            const behind = Math.max(0, local);
            // Behind the wave, the dither dissolves back into the live design.
            const restored = Math.min(1, Math.max(0, (behind - restoreAt) / restoreLen));
            const tg = (local - trailAt) / trailSpread;
            const glow = Math.exp(-tg * tg) * glowIn;
            if (ditherIn <= b || restored > b) {
              // The live design shows here, under the travelling gradient's faint wash.
              px[o] = ACCENT[0]; px[o + 1] = ACCENT[1]; px[o + 2] = ACCENT[2]; px[o + 3] = Math.round(255 * 0.16 * glow);
              continue;
            }
            const d = local / half;
            const env = Math.exp(-d * d * 1.4); // the front
            // The warp: strongest at the front, lagging and dying away behind it.
            const linger = local < 0 ? env : Math.max(env, Math.exp(-behind / lag));
            const wave = 0.5 + 0.5 * Math.cos(local * crest - time * 9);
            let sx = x;
            let sy = y;
            if (linger > 0.02) {
              const phase = time * 11 - behind * 0.035; // the wobble trails the front, out of step
              sx = Math.min(w - 1, Math.max(0, x + Math.round(amp * linger * (Math.sin(y * 0.3 - phase) + 0.4 * Math.sin(y * 0.08 + time * 5)))));
              sy = Math.min(h - 1, Math.max(0, y + Math.round(amp * 0.45 * linger * Math.sin(x * 0.2 + phase) * (0.4 + 0.6 * wave))));
            }
            const ink = dark[sy * w + sx]! > b;
            // The front is the coloured part: accent crests, and the screen in accent within it.
            const crestDot = env * (0.05 + 0.85 * wave * wave) > b;
            const front = env > b;
            // Behind the front the screen has turned to bluescale, so its ink is blue there too.
            const [r, g, bl] = crestDot || (front && ink) || (ink && local > 0) ? ACCENT : ink ? GRAPHITE : PAPER;
            // Paper behind the front takes the gradient's tint.
            const tint = !ink && !crestDot ? glow * 0.14 : 0;
            px[o] = r + (ACCENT[0] - r) * tint; px[o + 1] = g + (ACCENT[1] - g) * tint; px[o + 2] = bl + (ACCENT[2] - bl) * tint;
            px[o + 3] = 255;
          }
        }
        ctx.putImageData(out, 0, 0);
        if (!covered && ditherIn >= 1) { covered = true; callbacks.current.onCovered?.(); }
        if (t < 1) frame = requestAnimationFrame(draw);
        else {
          // Hand over to the lasting tint, then clear once it's drawn, so there's no gap between them.
          callbacks.current.onEnd?.();
          frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => ctx.clearRect(0, 0, w, h)); });
        }
      };
      frame = requestAnimationFrame(draw);
    };
    window.addEventListener(PICK_WAVE, play);
    return () => { window.removeEventListener(PICK_WAVE, play); cancelAnimationFrame(frame); };
  }, [draftId]);

  return <canvas ref={canvas} className="pick-wave" aria-hidden="true" />;
}
