/**
 * The New tab greeting's "Cast and reel" frame logic, pure and testable.
 * Frames 0-5 fly the hook in from 96px left of its slot, easing out on a dotted rope.
 * Frame 6 is the catch: the hook overshoots by 2px.
 * From frame 7 the hook sits in its slot and reveals the greeting to its right.
 */

const CAST_FPS = 12;
export const CAST_FRAME_MS = 1000 / CAST_FPS;
export const CAST_MAX_MS = 900;
export const CAST_APPROACH_FRAMES = 7;
export const CAST_SNARE_FRAME = 6;
export const CAST_TRAVEL = 96;
export const CAST_CATCH_X = 2;
export const CAST_ROPE_DOT_STEP = 6;

interface CastFrame {
  /** The hook's left edge in px from its slot. */
  hookX: number;
  /** How many 2px rope dots trail behind the hook. */
  ropeDots: number;
  /** Where the rope starts, in px from the greeting line's left edge. */
  ropeStart: number;
  /** The part of the greeting revealed on this frame. */
  shown: string;
}

const MAX_FRAMES = Math.floor(CAST_MAX_MS / CAST_FRAME_MS);

export function castFrameCount(greeting: string): number {
  return Math.min(CAST_APPROACH_FRAMES + greeting.length, MAX_FRAMES);
}

export function castDurationMs(greeting: string): number {
  return castFrameCount(greeting) * CAST_FRAME_MS;
}

export function castFrame(greeting: string, frame: number): CastFrame {
  const total = castFrameCount(greeting);
  const raw = Number.isFinite(frame) ? Math.trunc(frame) : 0;
  const f = Math.min(Math.max(raw, 0), total - 1);

  if (f < CAST_SNARE_FRAME) {
    const t = f / CAST_SNARE_FRAME;
    const hookX = Math.round(-CAST_TRAVEL * (1 - t) * (1 - t));
    const ropeDots = Math.floor((hookX + CAST_TRAVEL) / CAST_ROPE_DOT_STEP);
    return { hookX, ropeDots, ropeStart: -CAST_TRAVEL, shown: "" };
  }
  if (f === CAST_SNARE_FRAME) {
    return { hookX: CAST_CATCH_X, ropeDots: 0, ropeStart: 0, shown: "" };
  }

  const reelFrames = total - CAST_APPROACH_FRAMES;
  const step = f - CAST_SNARE_FRAME;
  const perFrame = Math.max(1, Math.ceil(greeting.length / Math.max(1, reelFrames)));
  const shown = greeting.slice(0, Math.min(greeting.length, step * perFrame));
  return { hookX: 0, ropeDots: 0, ropeStart: 0, shown };
}
