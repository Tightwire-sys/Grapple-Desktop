import type { PixelRect } from "../rects";
import { SPRITES, WORDMARK_GLYPHS } from "../sprites";

export const INTRO_VIEW_BOX = { width: 136, height: 56 } as const;
export const INTRO_BASE_Y = 20;
export const INTRO_START_X = 36;
export const INTRO_HOOK_REST_X = 12;

export type Point = readonly [number, number];

const HOOK_POINTS: Point[] = [];
SPRITES.iconThrow.forEach((row, y) => {
  for (let x = 0; x < row.length; x += 1) {
    if (row.charAt(x) === "#") HOOK_POINTS.push([x, y]);
  }
});

export const HZ_POINTS: readonly Point[] = HOOK_POINTS;
export const HZ_DOWN: readonly Point[] = HOOK_POINTS.map(([x, y]) => [15 - y, x] as const);
export const HZ_UP: readonly Point[] = HOOK_POINTS.map(([x, y]) => [y, 15 - x] as const);

const HOOK_COLORS = [
  "var(--px-hook-1)",
  "var(--px-hook-2)",
  "var(--px-hook-3)",
  "var(--px-hook-4)",
  "var(--px-hook-5)",
  "var(--px-hook-6)",
  "var(--px-hook-7)",
] as const;

interface WordmarkLetter {
  ch: string;
  x: number;
  w: number;
  pts: Point[];
  color: string;
  fromTop: boolean;
  start: number;
}

export function buildWordmarkLetters(startX: number): WordmarkLetter[] {
  const chars = ["G", "r", "a", "p", "p", "l", "e"] as const;
  let cursorX = startX;
  return chars.map((ch, index) => {
    const rows = WORDMARK_GLYPHS[ch] ?? [];
    const w = rows[0]?.length ?? 0;
    const pts: Point[] = [];
    rows.forEach((row, y) => {
      for (let x = 0; x < row.length; x += 1) {
        if (row.charAt(x) === "#") pts.push([x, y]);
      }
    });
    const letter: WordmarkLetter = {
      ch,
      x: cursorX,
      w,
      pts,
      color: HOOK_COLORS[index] ?? HOOK_COLORS[0],
      fromTop: index % 2 === 1,
      start: index * 5,
    };
    cursorX += w + (ch === "l" ? 2 : 3);
    return letter;
  });
}

export function addRect(
  rects: PixelRect[],
  x: number,
  y: number,
  w: number,
  h: number,
  fill = "var(--px-accent)",
): void {
  rects.push({ x, y, w, h, fill });
}

export function addPts(
  rects: PixelRect[],
  pts: readonly Point[],
  dx: number,
  dy: number,
  fill = "var(--px-accent)",
): void {
  for (const [x, y] of pts) addRect(rects, x + dx, y + dy, 1, 1, fill);
}

export function addSagRope(
  rects: PixelRect[],
  x0: number,
  x1: number,
  y0: number,
  dy: number,
  sag: number,
  fill = "var(--px-accent)",
): void {
  const span = x1 - x0;
  for (let x = x0; x < x1; x += 1) {
    if ((x - x0) % 4 >= 2) continue;
    const t = span ? (x - x0) / span : 0;
    addRect(rects, x, Math.round(y0 + dy * t + sag * 4 * t * (1 - t)), 1, 2, fill);
  }
}

export function drawHookThrowLock(
  rects: PixelRect[],
  hf: number,
  startX: number,
  hookRestX: number,
  baseY: number,
  sparkAlt = "var(--px-accent)",
): void {
  const dx = hookRestX - 12;
  const seq: Array<readonly [number, number, number, number]> = [
    [2, 0, 2, 0],
    [8, -2, 3, 0],
    [14, -2, 2, 0],
    [18, -1, 1, 0],
    [20, 0, 0, 0],
    [20, 0, 0, 1],
    [20, 0, 0, 2],
    [19, 0, 0, 0],
    [20, 0, 0, 0],
    [16, 0, 1, 0],
    [13, 0, 1, 0],
    [12, 0, 0, 0],
  ];
  const step = seq[Math.min(hf, seq.length - 1)] ?? seq[0];
  if (!step) return;
  const [hx0, hy, sag, sp] = step;
  const hx = Math.max(0, hx0 + dx);
  if (hf < seq.length - 1 && hx > 0) {
    addSagRope(rects, 0, hx, baseY + 5, hy, sag, "var(--px-accent)");
  }
  addPts(rects, HZ_POINTS, hx, baseY + hy, "var(--px-accent)");
  if (sp === 1) {
    addRect(rects, startX - 1, baseY + 2, 1, 1, sparkAlt);
    addRect(rects, startX - 1, baseY + 11, 1, 1, "var(--px-accent)");
  } else if (sp === 2) {
    addRect(rects, startX - 2, baseY, 1, 1, sparkAlt);
    addRect(rects, startX - 2, baseY + 13, 1, 1, "var(--px-accent)");
  }
}

export function clampFrame(frame: number, frames: number): number {
  const raw = Number.isFinite(frame) ? Math.trunc(frame) : 0;
  return Math.min(Math.max(raw, 0), frames - 1);
}
