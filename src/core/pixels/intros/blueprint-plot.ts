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

export const id = "blueprint-plot";
export const title = "Blueprint Plotter & Hook Launch";
export const frames = 96;
export const viewBox = INTRO_VIEW_BOX;

/** The pack's Standard variant of mountLogoBlueprintPlot, as pure rects. */
export function draw(frame: number): PixelRect[] {
  const f = clampFrame(frame, frames);
  const rects: PixelRect[] = [];
  const BASE_Y = INTRO_BASE_Y;
  const startX = INTRO_START_X;
  const hookRestX = INTRO_HOOK_REST_X;
  const letters = buildWordmarkLetters(startX);
  const last = letters[letters.length - 1];
  const wordEnd = last ? last.x + last.w : startX;

  for (let x = startX - 2; x < 118; x += 8) addRect(rects, x, BASE_Y + 15, 2, 1, "var(--px-line)");
  if (f < 40) {
    const p = Math.min(1, f / 34);
    const scanX = Math.round(startX - 4 + p * (wordEnd - startX + 10));
    addRect(rects, scanX, 8, 1, 40, "var(--px-accent-soft)");
    addRect(rects, 12, BASE_Y + 6 + (f % 4) * 2, 112, 1, "var(--px-line)");
    addRect(rects, scanX - 2, BASE_Y + 5, 5, 5, "var(--px-accent)");
    addRect(rects, scanX - 1, BASE_Y + 6, 3, 3, "var(--px-surface)");
    addRect(rects, scanX, BASE_Y + 7, 1, 1, "var(--px-ok)");
    for (const L of letters) {
      for (const [px, py] of L.pts) {
        const gx = L.x + px;
        if (gx <= scanX) {
          const age = scanX - gx;
          addRect(
            rects,
            gx,
            BASE_Y + py,
            1,
            1,
            age < 6
              ? "var(--px-accent-hi)"
              : age < 14
                ? "var(--px-accent)"
                : "var(--px-fg)",
          );
        }
      }
    }
  } else {
    const hf = f - 40;
    const jolt = hf === 7 || hf === 8 ? 1 : 0;
    letters.forEach((L) => addPts(rects, L.pts, L.x + jolt, BASE_Y, "var(--px-fg)"));
    drawHookThrowLock(rects, hf, startX, hookRestX, BASE_Y);
  }
  return rects;
}
