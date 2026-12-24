import type { PixelRect } from "../rects";

/** The startup lab's 160×56 pixel canvas and its own hook/wordmark lockup. */
export const LAB_W = 160;
export const LAB_H = 56;

export const LAB_FILL = {
  fg: "var(--px-fg)",
  mute: "var(--px-mute)",
  line2: "var(--px-line2)",
  panel: "var(--px-panel)",
  sunk: "var(--px-sunk)",
  accent: "var(--px-accent)",
  ok: "var(--px-ok)",
  ember: "var(--px-hook-3)",
  violet: "var(--px-hook-4)",
  amber: "var(--px-hook-5)",
  cyan: "var(--px-hook-6)",
  white: "var(--px-paper)",
} as const;

export type LabPoint = readonly [number, number];

const HZ_ROWS = [
  "................",
  "................",
  "................",
  "................",
  ".###............",
  "##.##########...",
  "##.###########..",
  ".###.........##.",
  "..............##",
  "........##....##",
  "........####..##",
  ".........##...##",
  "..........##.##.",
  "...........###..",
  "................",
  "................",
] as const;

const GLYPH_DEFS = [
  {
    ch: "G",
    x: 44,
    y: 22,
    rows: [
      "..#######..",
      ".#########.",
      "##.......##",
      "##.........",
      "##.........",
      "##....#####",
      "##....#####",
      "##.......##",
      "##.......##",
      "##.......##",
      ".#########.",
      "..#######..",
    ],
  },
  {
    ch: "r",
    x: 58,
    y: 25,
    rows: [
      "##.#####.",
      "########.",
      "###....##",
      "##.......",
      "##.......",
      "##.......",
      "##.......",
      "##.......",
      "##.......",
    ],
  },
  {
    ch: "a",
    x: 70,
    y: 25,
    rows: [
      ".#######..",
      "#########.",
      ".......##.",
      ".########.",
      "#########.",
      "##.....##.",
      "##.....##.",
      "#########.",
      ".######.##",
    ],
  },
  {
    ch: "p",
    x: 83,
    y: 25,
    rows: [
      "########..",
      "#########.",
      "##.....##.",
      "##.....##.",
      "##.....##.",
      "##.....##.",
      "##.....##.",
      "#########.",
      "########..",
      "##........",
      "##........",
      "##........",
    ],
  },
  {
    ch: "p",
    x: 96,
    y: 25,
    rows: [
      "########..",
      "#########.",
      "##.....##.",
      "##.....##.",
      "##.....##.",
      "##.....##.",
      "##.....##.",
      "#########.",
      "########..",
      "##........",
      "##........",
      "##........",
    ],
  },
  {
    ch: "l",
    x: 109,
    y: 22,
    rows: [
      "###...",
      "###...",
      ".##...",
      ".##...",
      ".##...",
      ".##...",
      ".##...",
      ".##...",
      ".##...",
      ".##...",
      ".#####",
      "..####",
    ],
  },
  {
    ch: "e",
    x: 118,
    y: 25,
    rows: [
      "..######..",
      ".########.",
      "##......##",
      "##......##",
      "##########",
      "##########",
      "##........",
      ".########.",
      "..######..",
    ],
  },
] as const;

interface LabParsedRows {
  w: number;
  h: number;
  pts: LabPoint[];
}

export function labParseRows(rows: readonly string[]): LabParsedRows {
  const pts: LabPoint[] = [];
  const h = rows.length;
  const w = h > 0 ? (rows[0]?.length ?? 0) : 0;
  for (let y = 0; y < h; y += 1) {
    const row = rows[y] ?? "";
    for (let x = 0; x < w; x += 1) {
      if (row.charAt(x) === "#") pts.push([x, y]);
    }
  }
  return { w, h, pts };
}

interface LabLetter {
  ch: string;
  x: number;
  y: number;
  w: number;
  h: number;
  pts: LabPoint[];
}

const HOOK_PARSED = labParseRows(HZ_ROWS);
export const LAB_HOOK = {
  x: 22,
  y: 20,
  ...HOOK_PARSED,
};

export const LAB_LETTERS: LabLetter[] = GLYPH_DEFS.map((glyph) => {
  const parsed = labParseRows(glyph.rows);
  return {
    ch: glyph.ch,
    x: glyph.x,
    y: glyph.y,
    w: parsed.w,
    h: parsed.h,
    pts: parsed.pts,
  };
});

interface LabTargetPixel {
  x: number;
  y: number;
  isHook: boolean;
  letterIdx: number;
}

export const LAB_ALL_TARGET_PIXELS: LabTargetPixel[] = (() => {
  const list: LabTargetPixel[] = [];
  for (const [px, py] of LAB_HOOK.pts) {
    list.push({ x: LAB_HOOK.x + px, y: LAB_HOOK.y + py, isHook: true, letterIdx: -1 });
  }
  LAB_LETTERS.forEach((letter, idx) => {
    for (const [px, py] of letter.pts) {
      list.push({
        x: letter.x + px,
        y: letter.y + py,
        isHook: false,
        letterIdx: idx,
      });
    }
  });
  return list;
})();

export function labRotatePts(
  pts: readonly LabPoint[],
  w: number,
  h: number,
  rotDeg: number,
): LabPoint[] {
  if (rotDeg === 90) return pts.map(([x, y]) => [h - 1 - y, x] as const);
  if (rotDeg === 180) return pts.map(([x, y]) => [w - 1 - x, h - 1 - y] as const);
  if (rotDeg === 270) return pts.map(([x, y]) => [y, w - 1 - x] as const);
  return [...pts];
}

const BAYER4 = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
] as const;

export function ditherKeep(x: number, y: number, amount: number): boolean {
  const row = BAYER4[y & 3];
  const value = row?.[x & 3] ?? 0;
  return value / 16 < amount;
}

const MINI_FONT: Record<string, readonly string[]> = {
  "0": ["###", "#.#", "#.#", "#.#", "###"],
  ".": ["...", "...", "...", "...", ".#."],
  c: ["...", "###", "#..", "#..", "###"],
  K: ["#.#", "#.#", "##.", "#.#", "#.#"],
  E: ["###", "#..", "##.", "#..", "###"],
  Y: ["#.#", "#.#", ".#.", ".#.", ".#."],
  O: ["###", "#.#", "#.#", "#.#", "###"],
  " ": ["...", "...", "...", "...", "..."],
};

export function labRect(
  rects: PixelRect[],
  x: number,
  y: number,
  w: number,
  h: number,
  fill: string,
): void {
  const ix = Math.round(x);
  const iy = Math.round(y);
  const iw = Math.round(w);
  const ih = Math.round(h);
  if (iw <= 0 || ih <= 0) return;
  if (ix + iw <= 0 || ix >= LAB_W || iy + ih <= 0 || iy >= LAB_H) return;
  rects.push({ x: ix, y: iy, w: iw, h: ih, fill });
}

export function labPx(rects: PixelRect[], x: number, y: number, fill: string): void {
  const ix = Math.round(x);
  const iy = Math.round(y);
  if (ix < 0 || ix >= LAB_W || iy < 0 || iy >= LAB_H) return;
  rects.push({ x: ix, y: iy, w: 1, h: 1, fill });
}

export function labPts(
  rects: PixelRect[],
  pts: readonly LabPoint[],
  dx: number,
  dy: number,
  fill: string,
): void {
  const idx = Math.round(dx);
  const idy = Math.round(dy);
  for (const [px, py] of pts) {
    const x = px + idx;
    const y = py + idy;
    if (x >= 0 && x < LAB_W && y >= 0 && y < LAB_H) {
      rects.push({ x, y, w: 1, h: 1, fill });
    }
  }
}

export function labRope(
  rects: PixelRect[],
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  fill: string,
  sag = 0,
  phase = 0,
): void {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const steps = Math.max(Math.abs(dx), Math.abs(dy));
  if (steps < 1) return;
  for (let i = 0; i <= steps; i += 1) {
    if ((((i + phase) % 4) + 4) % 4 >= 2) continue;
    const t = i / steps;
    const x = Math.round(x1 + dx * t);
    const y = Math.round(y1 + dy * t + sag * 4 * t * (1 - t));
    labPx(rects, x, y, fill);
  }
}

export function labSpark(
  rects: PixelRect[],
  cx: number,
  cy: number,
  radius: number,
  fill: string,
): void {
  const r = Math.round(radius);
  if (r <= 0) return;
  labPx(rects, cx - r, cy - r, fill);
  labPx(rects, cx + r, cy - r, fill);
  labPx(rects, cx - r, cy + r, fill);
  labPx(rects, cx + r, cy + r, fill);
  labPx(rects, cx, cy - r - 1, fill);
  labPx(rects, cx, cy + r + 1, fill);
}

export function labDrawFinalLockup(rects: PixelRect[], dx = 0, dy = 0): void {
  labPts(rects, LAB_HOOK.pts, LAB_HOOK.x + dx, LAB_HOOK.y + dy, LAB_FILL.accent);
  for (const letter of LAB_LETTERS) {
    labPts(rects, letter.pts, letter.x + dx, letter.y + dy, LAB_FILL.fg);
  }
}

export function labDrawMiniText(
  rects: PixelRect[],
  text: string,
  sx: number,
  sy: number,
  fill: string,
  keepFn: ((x: number, y: number) => boolean) | null = null,
): void {
  let cx = sx;
  for (const ch of text) {
    const glyph = MINI_FONT[ch] ?? MINI_FONT[" "] ?? [];
    for (let y = 0; y < 5; y += 1) {
      const row = glyph[y] ?? "";
      for (let x = 0; x < 3; x += 1) {
        if (row.charAt(x) === "#") {
          const px = cx + x;
          const py = sy + y;
          if (!keepFn || keepFn(px, py)) labPx(rects, px, py, fill);
        }
      }
    }
    cx += 4;
  }
}
