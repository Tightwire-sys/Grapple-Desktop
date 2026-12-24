import type { PixelRect } from "../rects";
import {
  LAB_FILL,
  LAB_H,
  LAB_HOOK,
  LAB_LETTERS,
  LAB_W,
  type LabPoint,
  ditherKeep,
  labDrawFinalLockup,
  labPts,
  labPx,
  labRect,
  labRope,
  labSpark,
} from "./lab-shared";
import { clampFrame } from "./shared";

export const id = "model-relay";
export const title = "Model relay";
export const durationMs = 2700;
export const frames = Math.round((durationMs / 1000) * 16);
export const viewBox = { width: LAB_W, height: LAB_H };

interface Chip {
  name: string;
  x: number;
  y: number;
  color: string;
  glyph: readonly LabPoint[];
}

const CHIPS: readonly Chip[] = [
  {
    name: "Claude",
    x: 5,
    y: 4,
    color: LAB_FILL.accent,
    glyph: [
      [2, 1],
      [1, 2],
      [3, 2],
      [1, 3],
      [2, 3],
      [3, 3],
      [1, 4],
      [3, 4],
    ],
  },
  {
    name: "OpenRouter",
    x: 141,
    y: 4,
    color: LAB_FILL.accent,
    glyph: [
      [3, 0],
      [0, 1],
      [1, 1],
      [2, 1],
      [3, 1],
      [4, 1],
      [1, 2],
      [3, 2],
      [0, 3],
      [1, 3],
      [2, 3],
      [3, 3],
      [4, 3],
      [1, 4],
    ],
  },
  {
    name: "DeepSeek",
    x: 5,
    y: 42,
    color: LAB_FILL.accent,
    glyph: [
      [1, 1],
      [2, 1],
      [3, 1],
      [0, 2],
      [1, 2],
      [2, 2],
      [3, 2],
      [4, 2],
      [1, 3],
      [2, 3],
      [4, 3],
    ],
  },
  {
    name: "Ollama",
    x: 141,
    y: 42,
    color: LAB_FILL.accent,
    glyph: [
      [1, 1],
      [2, 1],
      [3, 1],
      [1, 2],
      [3, 2],
      [1, 3],
      [2, 3],
      [3, 3],
    ],
  },
];

const CENTER_X = 80;
const CENTER_Y = 28;
const GROUP_COUNTS = [2, 4, 6, 7] as const;

function chipCenter(chip: Chip): readonly [number, number] {
  return [chip.x + 7, chip.y + 4];
}

function drawChip(
  rects: PixelRect[],
  chip: Chip,
  lit: boolean,
  jolt: boolean,
  alpha: number,
): void {
  if (alpha <= 0) return;
  const jx = jolt ? (chip.x < 80 ? -1 : 1) : 0;
  const x = chip.x + jx;
  const y = chip.y;
  const border = lit ? chip.color : LAB_FILL.line2;
  const bg = lit ? LAB_FILL.panel : LAB_FILL.sunk;
  if (alpha < 1) {
    for (let yy = 0; yy < 9; yy += 1) {
      for (let xx = 0; xx < 14; xx += 1) {
        if (ditherKeep(x + xx, y + yy, alpha)) {
          const isEdge = xx === 0 || xx === 13 || yy === 0 || yy === 8;
          labPx(rects, x + xx, y + yy, isEdge ? border : bg);
        }
      }
    }
    return;
  }
  labRect(rects, x, y, 14, 9, border);
  labRect(rects, x + 1, y + 1, 12, 7, bg);
  labPts(rects, chip.glyph, x + 4, y + 2, chip.color);
}

/** Lab intro 4: Claude, OpenRouter, DeepSeek and Ollama relay packets into the lockup. */
export function draw(frame: number): PixelRect[] {
  const f = clampFrame(frame, frames);
  const p = f / (frames - 1);
  const rects: PixelRect[] = [];

  const litChips = [false, false, false, false];
  const joltChips = [false, false, false, false];
  let unlockedLetters = 0;
  let chipAlpha = 1;

  if (p < 0.64) {
    const leg = Math.min(3, Math.floor(p / 0.16));
    const lt = (p - leg * 0.16) / 0.16;
    const chip = CHIPS[leg];
    const previous = CHIPS[leg - 1];
    if (!chip) return rects;
    const [tx, ty] = chipCenter(chip);
    const prev: readonly [number, number] =
      leg === 0 ? [CENTER_X, CENTER_Y] : chipCenter(previous ?? chip);

    for (let i = 0; i < leg; i += 1) litChips[i] = true;
    unlockedLetters = leg === 0 ? 0 : (GROUP_COUNTS[leg - 1] ?? 0);

    let hx: number;
    let hy: number;
    if (lt < 0.5) {
      const ft = lt / 0.5;
      hx = Math.round(prev[0] + (tx - prev[0]) * ft) - 8;
      hy = Math.round(prev[1] + (ty - prev[1]) * ft - Math.sin(ft * Math.PI) * 6) - 8;
      labRope(rects, CENTER_X, CENTER_Y, hx + 8, hy + 8, chip.color, 4, Math.floor(p * 40));
    } else {
      hx = tx - 8;
      hy = ty - 8;
      litChips[leg] = true;
      joltChips[leg] = lt < 0.68;
      labRope(rects, CENTER_X, CENTER_Y, tx, ty, chip.color, 0, Math.floor(p * 50));
      if (lt < 0.72) {
        labSpark(rects, tx, ty, ((lt - 0.5) / 0.22) * 4, chip.color);
      }
      const pt = (lt - 0.5) / 0.5;
      const px = Math.round(tx + (CENTER_X - tx) * pt);
      const py = Math.round(ty + (CENTER_Y - ty) * pt);
      labRect(rects, px - 1, py - 1, 3, 3, chip.color);
      labPx(rects, px, py, LAB_FILL.white);
      if (pt > 0.72) unlockedLetters = GROUP_COUNTS[leg] ?? 0;
    }

    for (let i = 0; i < leg; i += 1) {
      const caught = CHIPS[i];
      if (!caught) continue;
      const [cx, cy] = chipCenter(caught);
      labRope(rects, CENTER_X, CENTER_Y, cx, cy, caught.color, 0, Math.floor(p * 30));
    }
    for (let i = 0; i < unlockedLetters; i += 1) {
      const letter = LAB_LETTERS[i];
      if (letter) labPts(rects, letter.pts, letter.x, letter.y, LAB_FILL.fg);
    }
    labPts(rects, LAB_HOOK.pts, hx, hy, LAB_FILL.accent);
  } else if (p < 0.8) {
    litChips[0] = true;
    litChips[1] = true;
    litChips[2] = true;
    litChips[3] = true;
    unlockedLetters = 7;
    const ct = (p - 0.64) / 0.16;

    CHIPS.forEach((chip, idx) => {
      const [cx, cy] = chipCenter(chip);
      labRope(rects, CENTER_X, CENTER_Y, cx, cy, chip.color, 0, Math.floor(p * 60));
      const pt = (ct * 1.6 + idx * 0.2) % 1;
      const px = Math.round(cx + (CENTER_X - cx) * pt);
      const py = Math.round(cy + (CENTER_Y - cy) * pt);
      labRect(rects, px - 1, py - 1, 2, 2, LAB_FILL.white);
    });

    const ollama = CHIPS[3];
    if (!ollama) return rects;
    const [ox, oy] = chipCenter(ollama);
    const ease = 1 - Math.pow(1 - ct, 3);
    const hx = Math.round(ox - 8 + (LAB_HOOK.x - (ox - 8)) * ease);
    const hy = Math.round(oy - 8 + (LAB_HOOK.y - (oy - 8)) * ease);
    for (const letter of LAB_LETTERS) {
      labPts(rects, letter.pts, letter.x, letter.y, LAB_FILL.fg);
    }
    labPts(rects, LAB_HOOK.pts, hx, hy, LAB_FILL.accent);
  } else {
    litChips[0] = true;
    litChips[1] = true;
    litChips[2] = true;
    litChips[3] = true;
    const et = Math.min(1, (p - 0.8) / 0.16);
    chipAlpha = Math.max(0, 1 - et);

    if (et < 0.45) {
      const rt = 1 - et / 0.45;
      for (const chip of CHIPS) {
        const [cx, cy] = chipCenter(chip);
        const ex = Math.round(CENTER_X + (cx - CENTER_X) * rt);
        const ey = Math.round(CENTER_Y + (cy - CENTER_Y) * rt);
        labRope(rects, CENTER_X, CENTER_Y, ex, ey, chip.color, 0, 0);
      }
    }

    labDrawFinalLockup(rects);

    if (et < 0.55) {
      const sr = (et / 0.55) * 7 + 1;
      labSpark(rects, LAB_HOOK.x + 8, LAB_HOOK.y + 8, sr, LAB_FILL.ember);
      labSpark(rects, LAB_HOOK.x + 14, LAB_HOOK.y + 5, sr * 0.8, LAB_FILL.ok);
      labSpark(rects, LAB_HOOK.x + 5, LAB_HOOK.y + 12, sr * 0.7, LAB_FILL.cyan);
    }
  }

  CHIPS.forEach((chip, index) => {
    drawChip(rects, chip, litChips[index] ?? false, joltChips[index] ?? false, chipAlpha);
  });
  return rects;
}
