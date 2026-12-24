import type { PixelRect } from "../rects";
import {
  HZ_DOWN,
  HZ_UP,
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

export const id = "seven-hook";
export const title = "7-Hook Letter Assembly";
export const frames = 108;
export const viewBox = INTRO_VIEW_BOX;

/** The pack's Standard variant of mountLogoAssemblePro, as pure rects. */
export function draw(frame: number): PixelRect[] {
  const f = clampFrame(frame, frames);
  const rects: PixelRect[] = [];
  const BASE_Y = INTRO_BASE_Y;
  const LOCK_START = 54;
  const startX = INTRO_START_X;
  const hookRestX = INTRO_HOOK_REST_X;
  const letters = buildWordmarkLetters(startX);
  for (let x = startX - 2; x < 118; x += 8) addRect(rects, x, BASE_Y + 15, 2, 1, "var(--px-line)");
  const lockF = f - LOCK_START;
  const wordJolt = lockF === 9 || lockF === 10 || lockF === 15 ? 1 : 0;
  for (const L of letters) {
    const t = f - L.start;
    if (t < 0) continue;
    const offY = L.fromTop ? -22 : 58;
    let ly = offY;
    let drawHook = false;
    let hookY = 0;
    let spark = 0;
    if (t <= 5) {
      const p = t / 5;
      drawHook = true;
      hookY = L.fromTop
        ? Math.round(58 + (offY + 12 - 58) * p)
        : Math.round(-16 + (offY - 12 + 16) * p);
    } else if (t <= 13) {
      const p = (t - 5) / 8;
      const ease = 1 - (1 - p) ** 2;
      ly = Math.round(offY + (BASE_Y - offY) * ease) + (t === 12 ? (L.fromTop ? 1 : -1) : 0);
      drawHook = true;
      hookY = L.fromTop ? ly + 10 : ly - 10;
      if (t === 13) spark = 1;
    } else if (t <= 22) {
      ly = BASE_Y;
      if (t === 14) spark = 2;
      const p = (t - 14) / 8;
      drawHook = true;
      hookY = Math.round(
        (L.fromTop ? BASE_Y + 10 : BASE_Y - 10) +
          ((L.fromTop ? 60 : -18) - (L.fromTop ? BASE_Y + 10 : BASE_Y - 10)) * p,
      );
    } else {
      ly = BASE_Y;
    }
    if (drawHook) {
      const rx = L.x + Math.floor(L.w / 2);
      if (L.fromTop) {
        for (let y = hookY + 14; y < 56; y += 4) addRect(rects, rx, y, 2, 2, L.color);
        addPts(rects, HZ_UP, rx - 7, hookY, L.color);
      } else {
        for (let y = 0; y < hookY + 2; y += 4) addRect(rects, rx, y, 2, 2, L.color);
        addPts(rects, HZ_DOWN, rx - 8, hookY, L.color);
      }
    }
    addPts(rects, L.pts, L.x + wordJolt, ly, "var(--px-fg)");
    if (spark === 1) {
      addRect(rects, L.x - 2, BASE_Y + 2, 1, 1, L.color);
      addRect(rects, L.x + L.w + 1, BASE_Y + 2, 1, 1, L.color);
    }
    if (spark === 2) {
      addRect(rects, L.x - 3, BASE_Y, 1, 1, L.color);
      addRect(rects, L.x + L.w + 2, BASE_Y, 1, 1, L.color);
    }
  }
  if (lockF >= 0) drawHookThrowLock(rects, lockF, startX, hookRestX, BASE_Y);
  return rects;
}
