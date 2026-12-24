import { describe, expect, it } from "vitest";
import {
  CAST_APPROACH_FRAMES,
  CAST_CATCH_X,
  CAST_FRAME_MS,
  CAST_MAX_MS,
  CAST_SNARE_FRAME,
  CAST_TRAVEL,
  castDurationMs,
  castFrame,
  castFrameCount,
} from "./cast";
import { GREETINGS } from "./words";

describe("the New tab greeting's Cast and reel", () => {
  const greeting = "What to grapple?";

  it("flies in from the left with the rope trailing behind the hook", () => {
    const start = castFrame(greeting, 0);
    expect(start.hookX).toBe(-CAST_TRAVEL);
    expect(start.ropeStart).toBe(-CAST_TRAVEL);
    expect(start.shown).toBe("");

    const flying = castFrame(greeting, 3);
    expect(flying.hookX).toBeGreaterThan(-CAST_TRAVEL);
    expect(flying.hookX).toBeLessThan(0);
    expect(flying.ropeDots).toBeGreaterThan(0);
    expect(flying.ropeStart).toBe(-CAST_TRAVEL);
    expect(flying.shown).toBe("");
  });

  it("catches at frame 6 with a 2px overshoot and no rope", () => {
    const catchFrame = castFrame(greeting, CAST_SNARE_FRAME);
    expect(catchFrame).toEqual({ hookX: CAST_CATCH_X, ropeDots: 0, ropeStart: 0, shown: "" });
  });

  it("sits in its slot from frame 7 and reels the whole greeting out", () => {
    const last = castFrameCount(greeting) - 1;
    let previous = "";
    for (let frame = CAST_APPROACH_FRAMES; frame <= last; frame += 1) {
      const current = castFrame(greeting, frame);
      expect(current.hookX).toBe(0);
      expect(current.ropeDots).toBe(0);
      expect(current.shown.startsWith(previous)).toBe(true);
      expect(current.shown.length).toBeGreaterThan(previous.length);
      previous = current.shown;
    }
    expect(castFrame(greeting, last).shown).toBe(greeting);
  });

  it("clamps past the last frame and below zero", () => {
    const last = castFrameCount(greeting) - 1;
    expect(castFrame(greeting, last + 200)).toEqual(castFrame(greeting, last));
    expect(castFrame(greeting, -5)).toEqual(castFrame(greeting, 0));
  });

  it("stays at or under 900ms for every greeting, including the longest", () => {
    const longest = [...GREETINGS].sort((a, b) => b.length - a.length)[0] ?? "";
    expect(CAST_MAX_MS).toBe(900);
    expect(CAST_FRAME_MS).toBeLessThanOrEqual(1000 / 12);
    const maxFrames = Math.floor(CAST_MAX_MS / CAST_FRAME_MS);
    expect(castFrameCount(longest)).toBeLessThanOrEqual(maxFrames);
    for (const line of GREETINGS) {
      expect(castDurationMs(line)).toBeGreaterThan(0);
      expect(castDurationMs(line)).toBeLessThanOrEqual(900);
    }
    expect(castDurationMs(longest)).toBeLessThanOrEqual(900);
    // A long greeting still finishes quickly by showing more than one letter per frame.
    const reelFrames = castFrameCount(longest) - CAST_APPROACH_FRAMES;
    expect(Math.ceil(longest.length / reelFrames)).toBeGreaterThan(1);
  });
});
