import type { PixelRect } from "../rects";
import {
  LAB_ALL_TARGET_PIXELS,
  LAB_FILL,
  LAB_H,
  LAB_W,
  ditherKeep,
  labDrawFinalLockup,
  labPx,
  labRect,
} from "./lab-shared";
import { clampFrame } from "./shared";

export const id = "pixel-swarm";
export const title = "Pixel swarm snap";
export const durationMs = 2200;
export const frames = Math.round((durationMs / 1000) * 16);
export const viewBox = { width: LAB_W, height: LAB_H };

const PALETTE = [
  LAB_FILL.accent,
  LAB_FILL.ok,
  LAB_FILL.ember,
  LAB_FILL.amber,
  LAB_FILL.violet,
  LAB_FILL.cyan,
] as const;

interface SwarmPoint {
  tx: number;
  ty: number;
  isHook: boolean;
  color: string;
  angle: number;
  radiusX: number;
  radiusY: number;
  speed: number;
  big: boolean;
}

const SWARM: SwarmPoint[] = (() => {
  let seed = 4219;
  const rand = (): number => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  return LAB_ALL_TARGET_PIXELS.map((tp, idx) => ({
    tx: tp.x,
    ty: tp.y,
    isHook: tp.isHook,
    color: PALETTE[idx % PALETTE.length] ?? LAB_FILL.accent,
    angle: rand() * Math.PI * 2,
    radiusX: 28 + rand() * 48,
    radiusY: 10 + rand() * 17,
    speed: (rand() > 0.5 ? 1 : -1) * (1.8 + rand() * 2.2),
    big: idx % 7 === 0,
  }));
})();

/** Lab intro 3: coloured swarm dots orbit, snap onto the lockup, then settle to tokens. */
export function draw(frame: number): PixelRect[] {
  const f = clampFrame(frame, frames);
  const p = f / (frames - 1);
  const rects: PixelRect[] = [];

  if (p < 0.42) {
    const t = p / 0.42;
    for (const d of SWARM) {
      const a = d.angle + t * d.speed;
      const x = Math.round(80 + Math.cos(a) * d.radiusX);
      const y = Math.round(28 + Math.sin(a) * d.radiusY);
      const pa = a - 0.14 * Math.sign(d.speed);
      const px = Math.round(80 + Math.cos(pa) * d.radiusX);
      const py = Math.round(28 + Math.sin(pa) * d.radiusY);
      labPx(rects, px, py, LAB_FILL.line2);
      if (d.big) labRect(rects, x, y, 2, 2, d.color);
      else labPx(rects, x, y, d.color);
    }
  } else if (p < 0.66) {
    const t = (p - 0.42) / 0.24;
    const ease = t * t * (3 - 2 * t);
    if (t < 0.45) {
      const pr = Math.round((1 - t / 0.45) * 18) + 2;
      labRect(rects, 80 - pr, 28, 2, 1, LAB_FILL.accent);
      labRect(rects, 80 + pr, 28, 2, 1, LAB_FILL.accent);
      labRect(rects, 80, 28 - Math.round(pr * 0.5), 1, 2, LAB_FILL.accent);
      labRect(rects, 80, 28 + Math.round(pr * 0.5), 1, 2, LAB_FILL.accent);
    }
    for (const d of SWARM) {
      const a = d.angle + 1.0 * d.speed;
      const sx = 80 + Math.cos(a) * d.radiusX;
      const sy = 28 + Math.sin(a) * d.radiusY;
      const x = Math.round(sx + (d.tx - sx) * ease);
      const y = Math.round(sy + (d.ty - sy) * ease);
      labPx(rects, x, y, d.color);
    }
  } else if (p < 0.96) {
    const sweepX = 16 + ((p - 0.66) / 0.3) * 124;
    for (const d of SWARM) {
      const dist = sweepX - d.tx;
      let fill: string = d.color;
      if (dist > 14) {
        fill = d.isHook ? LAB_FILL.accent : LAB_FILL.fg;
      } else if (dist > 6) {
        fill = ditherKeep(d.tx, d.ty, (dist - 6) / 8)
          ? d.isHook
            ? LAB_FILL.accent
            : LAB_FILL.fg
          : d.color;
      } else if (dist > 0) {
        fill = LAB_FILL.white;
      }
      labPx(rects, d.tx, d.ty, fill);
    }
  } else {
    labDrawFinalLockup(rects);
  }
  return rects;
}
