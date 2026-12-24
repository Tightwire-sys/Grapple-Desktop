import { describe, expect, it } from "vitest";
import { STARTUP_FRAMES, logoAssembleFrame, wordmarkRects } from "./logo-assemble";

function key(rect: { x: number; y: number; w: number; h: number; fill: string }): string {
  return `${rect.x},${rect.y},${rect.w},${rect.h},${rect.fill}`;
}

describe("the startup logo assembly", () => {
  it("has 92 frames, numbered from 0", () => {
    expect(STARTUP_FRAMES).toBe(92);
    expect(logoAssembleFrame(0).length).toBeGreaterThan(0);
    expect(logoAssembleFrame(91).length).toBeGreaterThan(0);
  });

  it("frame 91 ends with the assembled wordmark", () => {
    const letters = logoAssembleFrame(91)
      .filter((rect) => rect.fill === "var(--px-fg)")
      .map(key)
      .sort();
    expect(letters).toEqual(wordmarkRects().map(key).sort());
  });

  it("draws only whole pixels", () => {
    for (let frame = 0; frame < STARTUP_FRAMES; frame += 1) {
      for (const rect of logoAssembleFrame(frame)) {
        for (const value of [rect.x, rect.y, rect.w, rect.h]) {
          expect(Number.isInteger(value), `frame ${frame}`).toBe(true);
        }
      }
    }
  });

  it("reads a frame as text without throwing", () => {
    expect(logoAssembleFrame(-4)).toEqual(logoAssembleFrame(0));
    expect(logoAssembleFrame(1000)).toEqual(logoAssembleFrame(91));
  });
});
