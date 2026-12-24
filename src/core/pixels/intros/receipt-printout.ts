import type { PixelRect } from "../rects";
import {
  LAB_FILL,
  LAB_H,
  LAB_HOOK,
  LAB_LETTERS,
  LAB_W,
  ditherKeep,
  labDrawMiniText,
  labPx,
  labRect,
} from "./lab-shared";
import { clampFrame } from "./shared";

export const id = "receipt-printout";
export const title = "Receipt printout";
export const durationMs = 2100;
export const frames = Math.round((durationMs / 1000) * 16);
export const viewBox = { width: LAB_W, height: LAB_H };

/** Lab intro 1: a thermal receipt feeds out of the slot, then dithers into the lockup. */
export function draw(frame: number): PixelRect[] {
  const f = clampFrame(frame, frames);
  const p = f / (frames - 1);
  const rects: PixelRect[] = [];
  const slotY = 51;
  const paperX = 14;
  const paperW = 132;
  const paperH = 39;
  const targetPaperY = 12;

  let paperY = targetPaperY;
  let ditherAmt = 1;

  if (p < 0.52) {
    const steps = 10;
    const st = Math.floor((p / 0.52) * steps) / steps;
    paperY = Math.round(slotY - st * (slotY - targetPaperY));
  } else if (p < 0.68) {
    paperY = targetPaperY;
  } else if (p < 0.96) {
    paperY = targetPaperY;
    ditherAmt = Math.max(0, 1 - (p - 0.68) / 0.28);
  } else {
    ditherAmt = 0;
  }

  const dy = paperY - targetPaperY;

  if (ditherAmt > 0) {
    const keep = (x: number, y: number): boolean =>
      y < slotY && (ditherAmt >= 0.99 || ditherKeep(x, y, ditherAmt));

    for (let y = paperY; y < paperY + paperH; y += 1) {
      if (y >= slotY) break;
      for (let x = paperX; x < paperX + paperW; x += 1) {
        if (keep(x, y)) {
          const isBorder = x === paperX || x === paperX + paperW - 1;
          labPx(rects, x, y, isBorder ? LAB_FILL.line2 : LAB_FILL.panel);
        }
      }
    }
    for (let x = paperX; x < paperX + paperW; x += 1) {
      const tooth = x % 4 < 2 ? 0 : 1;
      if (keep(x, paperY - 1 - tooth)) labPx(rects, x, paperY - 1 - tooth, LAB_FILL.panel);
      if (keep(x, paperY + paperH + tooth)) labPx(rects, x, paperY + paperH + tooth, LAB_FILL.panel);
    }
    for (let x = paperX + 6; x < paperX + paperW - 6; x += 3) {
      if (keep(x, paperY + 27)) labPx(rects, x, paperY + 27, LAB_FILL.line2);
    }
    labDrawMiniText(rects, "0.000c", paperX + 8, paperY + 31, LAB_FILL.mute, keep);
    labDrawMiniText(rects, "KEY OK", paperX + 94, paperY + 31, LAB_FILL.ok, keep);

    const chk = [
      [0, 2],
      [1, 3],
      [2, 4],
      [3, 3],
      [4, 2],
      [5, 1],
      [6, 0],
    ] as const;
    if (p >= 0.5) {
      for (const [cx, cy] of chk) {
        const px = paperX + 84 + cx;
        const py = paperY + 31 + cy;
        if (keep(px, py)) labPx(rects, px, py, LAB_FILL.ok);
      }
    }

    const slotKeep = ditherAmt >= 0.99 ? 1 : ditherAmt;
    if (slotKeep > 0.2) {
      labRect(rects, paperX - 4, slotY, paperW + 8, 3, LAB_FILL.line2);
      labRect(rects, paperX - 2, slotY + 1, paperW + 4, 1, LAB_FILL.fg);
    }
  }

  const hookFill = p < 0.68 ? LAB_FILL.fg : LAB_FILL.accent;
  for (const [px, py] of LAB_HOOK.pts) {
    const x = LAB_HOOK.x + px;
    const y = LAB_HOOK.y + py + dy;
    if (y < slotY) labPx(rects, x, y, hookFill);
  }
  for (const letter of LAB_LETTERS) {
    for (const [px, py] of letter.pts) {
      const x = letter.x + px;
      const y = letter.y + py + dy;
      if (y < slotY) labPx(rects, x, y, LAB_FILL.fg);
    }
  }
  return rects;
}
