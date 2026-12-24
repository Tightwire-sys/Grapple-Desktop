import type { PixelRect } from "../rects";
import {
  INTRO_BASE_Y,
  INTRO_HOOK_REST_X,
  INTRO_START_X,
  INTRO_VIEW_BOX,
  addPts,
  addRect,
  buildWordmarkLetters,
  clampFrame,
  drawHookThrowLock,
} from "./shared";

export const id = "winch-hoist";
export const title = "Twin-Rope Winch Hoist";
export const frames = 98;
export const viewBox = INTRO_VIEW_BOX;

/** The pack's Standard variant of mountLogoWinchHoist, as pure rects. */
export function draw(frame: number): PixelRect[] {
  const f = clampFrame(frame, frames);
  const rects: PixelRect[] = [];
  const BASE_Y = INTRO_BASE_Y;
  const startX = INTRO_START_X;
  const hookRestX = INTRO_HOOK_REST_X;
  const letters = buildWordmarkLetters(startX);
  const leftRopeX = startX + 8;
  const last = letters[letters.length - 1];
  const rightRopeX = (last ? last.x : startX) + 3;
  for (let x = startX - 2; x < 118; x += 8) addRect(rects, x, BASE_Y + 15, 2, 1, "var(--px-line)");

  if (f < 42) {
    const p = Math.min(1, f / 32);
    const ratchet = Math.floor(p * 8) / 8 + ((p * 8 - Math.floor(p * 8)) * 0.65) / 8;
    const curY =
      f < 32
        ? Math.round(58 + (BASE_Y - 58) * Math.min(1, ratchet * 1.06))
        : BASE_Y + (f === 33 ? -1 : f === 35 ? 1 : 0);
    const detach = f >= 36;
    const pulleyY = detach ? Math.max(-10, 2 - (f - 36) * 3) : 2;
    if (pulleyY > -8) {
      for (const rx of [leftRopeX, rightRopeX]) {
        addRect(rects, rx - 3, pulleyY, 7, 5, "var(--px-fg)");
        addRect(rects, rx - 2, pulleyY + 1, 5, 3, "var(--px-accent)");
        addRect(rects, rx, pulleyY + 2, 1, 1, "var(--px-surface)");
        if (!detach) {
          for (let y = pulleyY + 6; y < curY + 2; y += 4) {
            addRect(rects, rx, y, 2, 2, "var(--px-accent)");
          }
        }
      }
    }
    const tilt = f < 32 && Math.floor(f / 4) % 2 === 1 ? 1 : 0;
    letters.forEach((L, index) =>
      addPts(rects, L.pts, L.x, curY + (index > 3 ? tilt : 0), "var(--px-fg)"),
    );
    if (f === 34 || f === 35) {
      addRect(rects, leftRopeX - 4, BASE_Y + 1, 2, 1, "var(--px-ok)");
      addRect(rects, rightRopeX + 4, BASE_Y + 1, 2, 1, "var(--px-ok)");
    }
  } else {
    const hf = f - 42;
    const jolt = hf === 7 || hf === 8 ? 1 : 0;
    letters.forEach((L) => addPts(rects, L.pts, L.x + jolt, BASE_Y, "var(--px-fg)"));
    drawHookThrowLock(rects, hf, startX, hookRestX, BASE_Y);
  }
  return rects;
}
