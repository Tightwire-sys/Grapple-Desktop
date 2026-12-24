import type { PixelRect } from "../rects";
import {
  LAB_FILL,
  LAB_H,
  LAB_HOOK,
  LAB_LETTERS,
  LAB_W,
  labParseRows,
  labPts,
  labPx,
  labRect,
  labRope,
  labSpark,
} from "./lab-shared";
import { clampFrame } from "./shared";

export const id = "key-guard";
export const title = "Key guard unmask";
export const durationMs = 2000;
export const frames = Math.round((durationMs / 1000) * 16);
export const viewBox = { width: LAB_W, height: LAB_H };

const SHIELD_ROWS = [
  "..#####..",
  ".#######.",
  "#########",
  "###...###",
  "###.#.###",
  "###...###",
  "#########",
  ".#######.",
  "..#####..",
  "...###...",
  "....#....",
] as const;

const SHIELD_PTS = labParseRows(SHIELD_ROWS).pts;

/** Lab intro 5: the hook tugs a shield across, unmasking the redacted letters. */
export function draw(frame: number): PixelRect[] {
  const f = clampFrame(frame, frames);
  const p = f / (frames - 1);
  const rects: PixelRect[] = [];

  let hookX = LAB_HOOK.x;
  let shieldX = 40;
  let showShield = true;
  let revealX = 40;

  if (p < 0.22) {
    const t = p / 0.22;
    hookX = Math.round(-16 + (26 + 16) * t);
    labRope(rects, 0, LAB_HOOK.y + 5, hookX, LAB_HOOK.y + 5, LAB_FILL.accent, 1, Math.floor(p * 30));
  } else if (p < 0.72) {
    const t = (p - 0.22) / 0.5;
    shieldX = Math.round(40 + t * 92);
    revealX = shieldX + 4;
    hookX = shieldX - 15;
    labRope(rects, 0, LAB_HOOK.y + 5, hookX, LAB_HOOK.y + 5, LAB_FILL.accent, 0, Math.floor(p * 40));
    labRect(rects, revealX, 20, 1, 18, LAB_FILL.ok);
    if (Math.floor(p * 24) % 2 === 0) {
      labPx(rects, revealX + 2, 23 + (Math.floor(p * 37) % 10), LAB_FILL.ok);
      labPx(rects, revealX - 2, 24 + (Math.floor(p * 29) % 10), LAB_FILL.ok);
    }
  } else if (p < 0.94) {
    revealX = 140;
    showShield = false;
    const t = (p - 0.72) / 0.22;
    const ease = 1 - Math.pow(1 - t, 3);
    hookX = Math.round(117 + (LAB_HOOK.x - 117) * ease);
    if (t < 0.85) {
      labRope(rects, 0, LAB_HOOK.y + 5, hookX, LAB_HOOK.y + 5, LAB_FILL.accent, 1, Math.floor(p * 30));
    }
    if (t < 0.45) {
      labSpark(rects, 134, 28, (t / 0.45) * 5 + 1, LAB_FILL.ok);
    }
  } else {
    revealX = 140;
    showShield = false;
    hookX = LAB_HOOK.x;
  }

  for (const letter of LAB_LETTERS) {
    for (const [px, py] of letter.pts) {
      const x = letter.x + px;
      const y = letter.y + py;
      if (x < revealX) labPx(rects, x, y, LAB_FILL.fg);
    }
    const rxStart = Math.max(letter.x, revealX);
    const rxEnd = letter.x + letter.w;
    if (rxStart < rxEnd) {
      for (let y = letter.y; y < letter.y + 9; y += 1) {
        for (let x = rxStart; x < rxEnd; x += 1) {
          const noise = (x * 7 + y * 13) % 5 === 0;
          labPx(rects, x, y, noise ? LAB_FILL.ok : LAB_FILL.line2);
        }
      }
    }
  }

  if (showShield) labPts(rects, SHIELD_PTS, shieldX, 23, LAB_FILL.ok);
  labPts(rects, LAB_HOOK.pts, hookX, LAB_HOOK.y, LAB_FILL.accent);
  return rects;
}
