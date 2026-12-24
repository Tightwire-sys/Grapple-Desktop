import type { PixelRect } from "../rects";
import {
  LAB_FILL,
  LAB_H,
  LAB_HOOK,
  LAB_LETTERS,
  LAB_W,
  labDrawFinalLockup,
  labPts,
  labRect,
  labRotatePts,
  labSpark,
} from "./lab-shared";
import { clampFrame } from "./shared";

export const id = "tumble-slam";
export const title = "Tumble and hook slam";
export const durationMs = 2200;
export const frames = Math.round((durationMs / 1000) * 16);
export const viewBox = { width: LAB_W, height: LAB_H };

const SCRAMBLE = [
  { sx: 88, rot: 90, delay: 0 },
  { sx: 52, rot: 180, delay: 0.04 },
  { sx: 112, rot: 270, delay: 0.08 },
  { sx: 40, rot: 90, delay: 0.02 },
  { sx: 100, rot: 180, delay: 0.1 },
  { sx: 68, rot: 270, delay: 0.06 },
  { sx: 76, rot: 90, delay: 0.12 },
] as const;

/** Lab intro 2: scrambled letters drop, the hook slams down, and the letters snap upright. */
export function draw(frame: number): PixelRect[] {
  const f = clampFrame(frame, frames);
  const p = f / (frames - 1);
  const rects: PixelRect[] = [];

  if (p < 0.42) {
    LAB_LETTERS.forEach((letter, index) => {
      const s = SCRAMBLE[index];
      if (!s) return;
      const t = Math.max(0, Math.min(1, (p - s.delay) / 0.26));
      if (t <= 0) return;
      let yOff = 0;
      if (t < 0.72) {
        const ff = t / 0.72;
        yOff = Math.round(-36 * (1 - ff * ff));
      } else {
        const b = (t - 0.72) / 0.28;
        yOff = Math.round(-7 * Math.sin(b * Math.PI));
      }
      const pts = labRotatePts(letter.pts, letter.w, letter.h, s.rot);
      labPts(rects, pts, s.sx, 25 + yOff, LAB_FILL.fg);
    });
  } else if (p < 0.52) {
    LAB_LETTERS.forEach((letter, index) => {
      const s = SCRAMBLE[index];
      if (!s) return;
      const pts = labRotatePts(letter.pts, letter.w, letter.h, s.rot);
      labPts(rects, pts, s.sx, 25, LAB_FILL.fg);
    });
  } else if (p < 0.6) {
    const ht = (p - 0.52) / 0.08;
    const hy = Math.round(-22 + (LAB_HOOK.y + 22) * ht * ht);
    labPts(rects, LAB_HOOK.pts, LAB_HOOK.x, hy, LAB_FILL.accent);
    LAB_LETTERS.forEach((letter, index) => {
      const s = SCRAMBLE[index];
      if (!s) return;
      const pts = labRotatePts(letter.pts, letter.w, letter.h, s.rot);
      labPts(rects, pts, s.sx, 25, LAB_FILL.fg);
    });
  } else if (p < 0.94) {
    const t = (p - 0.6) / 0.34;
    const groundJolt = t < 0.14 ? 1 : 0;
    labPts(rects, LAB_HOOK.pts, LAB_HOOK.x, LAB_HOOK.y + groundJolt, LAB_FILL.accent);

    if (t < 0.35) {
      const r = Math.round((t / 0.35) * 16) + 2;
      labRect(rects, LAB_HOOK.x + 8 - r, 34, 2, 1, LAB_FILL.accent);
      labRect(rects, LAB_HOOK.x + 8 + r, 34, 2, 1, LAB_FILL.accent);
      labSpark(rects, LAB_HOOK.x + 8, 33, r * 0.6, LAB_FILL.amber);
    }

    LAB_LETTERS.forEach((letter, index) => {
      const s = SCRAMBLE[index];
      if (!s) return;
      const lt = Math.max(0, Math.min(1, (t - index * 0.03) / 0.72));
      const ease = 1 - Math.pow(1 - lt, 3);
      const x = Math.round(s.sx + (letter.x - s.sx) * ease);
      const arcY = Math.round(-16 * Math.sin(lt * Math.PI));
      const y = Math.round(25 + (letter.y - 25) * ease + arcY);
      const pts =
        lt < 0.45 ? labRotatePts(letter.pts, letter.w, letter.h, s.rot) : letter.pts;
      labPts(rects, pts, x, y, LAB_FILL.fg);
    });
  } else {
    labDrawFinalLockup(rects);
    if (p < 0.98) {
      labSpark(rects, LAB_HOOK.x + 15, LAB_HOOK.y + 6, 3, LAB_FILL.accent);
    }
  }
  return rects;
}
