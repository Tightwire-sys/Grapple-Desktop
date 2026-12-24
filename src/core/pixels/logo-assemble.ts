/**
 * The startup logo assembly, ported from `drawFrame` in the pack's
 * `mountLogoAssemble` as a pure function: frame -> rects. 92 frames.
 */

import { bitmapToRects } from "./rects";
import type { PixelRect } from "./rects";
import { SPRITES, WORDMARK_GLYPHS } from "./sprites";

export const STARTUP_FRAMES = 92;
export const STARTUP_VIEW_BOX = { width: 136, height: 56 } as const;

const BASE_Y = 20;
const LOCK_START = 54;
const CHARS = ["G", "r", "a", "p", "p", "l", "e"] as const;
const HOOK_COLORS = [
  "var(--px-hook-1)",
  "var(--px-hook-2)",
  "var(--px-hook-3)",
  "var(--px-hook-4)",
  "var(--px-hook-5)",
  "var(--px-hook-6)",
  "var(--px-hook-7)",
] as const;

interface Point {
  x: number;
  y: number;
}

/** The main hook's point cloud, from the throw icon. */
const HZ_POINTS: Point[] = [];
SPRITES.iconThrow.forEach((row, y) => {
  for (let x = 0; x < row.length; x += 1) {
    if (row.charAt(x) === "#") HZ_POINTS.push({ x, y });
  }
});

const HZ_DOWN: Point[] = HZ_POINTS.map(({ x, y }) => ({ x: 15 - y, y: x }));
const HZ_UP: Point[] = HZ_POINTS.map(({ x, y }) => ({ x: y, y: 15 - x }));

interface Letter {
  ch: string;
  x: number;
  w: number;
  rows: readonly string[];
  color: string;
  fromTop: boolean;
  start: number;
}

const LETTERS: Letter[] = (() => {
  let cursorX = 36;
  return CHARS.map((ch, index) => {
    const rows = WORDMARK_GLYPHS[ch] ?? [];
    const w = rows[0]?.length ?? 0;
    const letter: Letter = {
      ch,
      x: cursorX,
      w,
      rows,
      color: HOOK_COLORS[index] ?? HOOK_COLORS[0],
      fromTop: index % 2 === 1,
      start: index * 5,
    };
    cursorX += w + (ch === "l" ? 2 : 3);
    return letter;
  });
})();

function rect(x: number, y: number, w: number, h: number, fill: string): PixelRect {
  return { x, y, w, h, fill };
}

function points(list: readonly Point[], dx: number, dy: number, fill: string): PixelRect[] {
  return list.map((point) => rect(point.x + dx, point.y + dy, 1, 1, fill));
}

function sagRope(
  x0: number,
  x1: number,
  y0: number,
  dy: number,
  sag: number,
  fill: string,
): PixelRect[] {
  const rects: PixelRect[] = [];
  const span = x1 - x0;
  for (let x = x0; x < x1; x += 1) {
    if ((x - x0) % 4 >= 2) continue;
    const t = span ? (x - x0) / span : 0;
    const y = Math.round(y0 + dy * t + sag * 4 * t * (1 - t));
    rects.push(rect(x, y, 1, 2, fill));
  }
  return rects;
}

function frameIndex(frame: number): number {
  return Math.min(Math.max(Math.trunc(Number.isFinite(frame) ? frame : 0), 0), STARTUP_FRAMES - 1);
}

/** The wordmark's letters at their final positions, used by frame 91 and the top bar. */
export function wordmarkRects(): PixelRect[] {
  return LETTERS.flatMap((letter) =>
    bitmapToRects(letter.rows, { "#": "var(--px-fg)" }).map((r) => ({ ...r, x: r.x + letter.x, y: r.y + BASE_Y })),
  );
}

export function logoAssembleFrame(frame: number): PixelRect[] {
  const f = frameIndex(frame);
  const rects: PixelRect[] = [];

  // Blueprint baseline ticks.
  for (let x = 34; x < 118; x += 8) rects.push(rect(x, BASE_Y + 15, 2, 1, "var(--px-line)"));

  // The whole wordmark jolts when the main hook catches the G.
  const lockF = f - LOCK_START;
  const wordJolt = lockF === 9 || lockF === 10 || lockF === 15 ? 1 : 0;

  for (const letter of LETTERS) {
    const t = f - letter.start;
    const offY = letter.fromTop ? -22 : 58;
    let ly = offY;
    let drawHook = false;
    let hookY = 0;
    let spark = 0;

    if (t < 0) continue;
    if (t <= 5) {
      const p = t / 5;
      drawHook = true;
      hookY = letter.fromTop
        ? Math.round(58 + (offY + 12 - 58) * p)
        : Math.round(-16 + (offY - 12 - -16) * p);
    } else if (t <= 13) {
      const p = (t - 5) / 8;
      const ease = 1 - (1 - p) ** 2;
      const overshoot = t === 12 ? (letter.fromTop ? 1 : -1) : 0;
      ly = Math.round(offY + (BASE_Y - offY) * ease) + overshoot;
      drawHook = true;
      hookY = letter.fromTop ? ly + 10 : ly - 10;
      if (t === 13) spark = 1;
    } else if (t <= 22) {
      ly = BASE_Y;
      if (t === 14) spark = 2;
      const p = (t - 14) / 8;
      drawHook = true;
      const startH = letter.fromTop ? BASE_Y + 10 : BASE_Y - 10;
      const endH = letter.fromTop ? 60 : -18;
      hookY = Math.round(startH + (endH - startH) * p);
    } else {
      ly = BASE_Y;
    }

    if (drawHook) {
      const ropeX = letter.x + Math.floor(letter.w / 2);
      if (letter.fromTop) {
        for (let y = hookY + 14; y < STARTUP_VIEW_BOX.height; y += 4) {
          rects.push(rect(ropeX, y, 2, 2, letter.color));
        }
        rects.push(...points(HZ_UP, ropeX - 7, hookY, letter.color));
      } else {
        for (let y = 0; y < hookY + 2; y += 4) rects.push(rect(ropeX, y, 2, 2, letter.color));
        rects.push(...points(HZ_DOWN, ropeX - 8, hookY, letter.color));
      }
    }

    rects.push(
      ...bitmapToRects(letter.rows, { "#": "var(--px-fg)" }).map((r) => ({
        ...r,
        x: r.x + letter.x + wordJolt,
        y: r.y + ly,
      })),
    );

    if (spark === 1) {
      rects.push(rect(letter.x - 2, BASE_Y + 2, 1, 1, letter.color));
      rects.push(rect(letter.x + letter.w + 1, BASE_Y + 2, 1, 1, letter.color));
    } else if (spark === 2) {
      rects.push(rect(letter.x - 3, BASE_Y, 1, 1, letter.color));
      rects.push(rect(letter.x + letter.w + 2, BASE_Y, 1, 1, letter.color));
      rects.push(rect(letter.x + Math.floor(letter.w / 2), BASE_Y - 3, 1, 1, letter.color));
    }
  }

  // The main brand hook locks onto the wordmark.
  const hookBaseY = BASE_Y;
  if (lockF >= 0) {
    const throwSeq: Array<[number, number, number, number]> = [
      [4, 0, 1, 0], [3, 0, 1, 0], [2, 0, 1, 0],
      [7, -2, 3, 0], [12, -3, 3, 0], [16, -2, 2, 0], [19, -1, 1, 0], [20, 0, 0, 0],
      [20, 0, 0, 1], [20, 0, 0, 2], [20, 0, 0, 0], [20, 0, 0, 0],
      [19, 0, 0, 0], [20, 0, 0, 0], [19, 0, 0, 0], [20, 0, 0, 0],
      [16, 0, 1, 0], [13, 0, 1, 0], [12, 0, 0, 0],
    ];
    const index = Math.min(lockF, throwSeq.length - 1);
    const step = throwSeq[index] ?? throwSeq[0];
    if (step) {
      const [hx, hy, sag, sp] = step;
      if (lockF < throwSeq.length - 1) {
        rects.push(...sagRope(0, hx, hookBaseY + 5, hy, sag, "var(--px-accent)"));
      }
      rects.push(...points(HZ_POINTS, hx, hookBaseY + hy, "var(--px-accent)"));
      if (sp === 1) {
        rects.push(rect(35, hookBaseY + 2, 1, 1, "var(--px-accent)"));
        rects.push(rect(35, hookBaseY + 11, 1, 1, "var(--px-accent)"));
      } else if (sp === 2) {
        rects.push(rect(34, hookBaseY, 1, 1, "var(--px-accent)"));
        rects.push(rect(34, hookBaseY + 13, 1, 1, "var(--px-accent)"));
      }
    }
  }

  return rects;
}
