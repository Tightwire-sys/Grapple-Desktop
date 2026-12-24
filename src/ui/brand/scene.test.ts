import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import motion from "../../../assets/brand-hook-g/motion.json";
import {
  FRAME_MS,
  SCENE_SCALE,
  sceneFrame,
  sceneFrameCount,
  sceneLoops,
  sceneViewBox,
} from "./scene";
import type { Rect, SceneName } from "./scene";

function key(rect: Rect): string {
  return `${rect.x},${rect.y},${rect.w},${rect.h},${rect.tone}`;
}

function keys(rects: readonly Rect[]): string[] {
  return rects.map(key);
}

function hookShape(rect: Rect): string {
  return `${rect.x},${rect.y},${rect.w},${rect.h}`;
}

function hookSvgShapes(): string[] {
  const text = readFileSync(
    `${process.cwd()}/assets/brand-hook-g/grapple-hook-16.svg`,
    "utf8",
  );
  // The <metadata> block is C2PA manifest bytes, not art.
  const body = text.split("<metadata>")[0] ?? "";
  return [...body.matchAll(/<rect\s+x="(\d+)"\s+y="(\d+)"\s+width="(\d+)"\s+height="(\d+)"/g)]
    .map((match) => `${match[1]},${match[2]},${match[3]},${match[4]}`)
    .sort();
}

/** motion.json is the only source of scenes, timing and scales. */
describe("the motion data", () => {
  it("plays at the scene's own fps", () => {
    expect(FRAME_MS).toBe(1000 / 12);
  });

  it("knows which scenes loop", () => {
    expect(motion.scenes.status.loop).toBe(true);
    expect(motion.scenes.streaming.loop).toBe(true);
    expect(sceneLoops("status")).toBe(true);
    expect(sceneLoops("streaming")).toBe(true);
    expect(sceneLoops("done")).toBe(false);
    expect(sceneLoops("snag")).toBe(false);
    expect(sceneLoops("logoHover")).toBe(false);
    expect(sceneLoops("statusCatch")).toBe(true);
    expect(sceneLoops("statusRetry")).toBe(true);
  });

  it("takes every frame count from the frames timeline", () => {
    expect(sceneFrameCount("status")).toBe(motion.scenes.status.frames.length);
    expect(sceneFrameCount("snag")).toBe(motion.scenes.snag.frames.length);
    expect(sceneFrameCount("logoHover")).toBe(motion.scenes.logoHover.frames.length);
    expect(sceneFrameCount("statusCatch")).toBe(
      motion.scenesRound4.statusCatch.frames.length,
    );
    expect(sceneFrameCount("statusRetry")).toBe(
      motion.scenesRound4.statusRetry.frames.length,
    );
    // streaming advances its dash phase every second frame, at 6 fps.
    expect(sceneFrameCount("streaming")).toBe(8);
    expect(sceneFrameCount("done")).toBe(1);
  });

  it("uses the viewBox from motion.json", () => {
    expect(sceneViewBox("status")).toEqual([80, 16]);
    expect(sceneViewBox("statusCatch")).toEqual([56, 16]);
    expect(sceneViewBox("snag")).toEqual([40, 20]);
  });

  it("draws every scene at a whole-pixel scale", () => {
    expect(SCENE_SCALE).toEqual({
      status: 2,
      streaming: 1,
      done: 1,
      snag: 1,
      logoHover: 2,
      statusCatch: 2,
      statusRetry: 2,
    });
  });
});

describe("one hook, one source (stage 7 rule 29)", () => {
  it("parses hook.rows into exactly the SVG's rects", () => {
    const fromRows = sceneFrame("done", 0).map(hookShape).sort();
    expect(fromRows).toEqual(hookSvgShapes());
  });

  it("draws the same hook in the done scene as the SVG", () => {
    expect(sceneFrame("done", 0).map(hookShape).sort()).toEqual(hookSvgShapes());
  });
});

/**
 * Every expected rect is written out from its scene's `draw` rule in
 * motion.json, not copied from the implementation.
 *
 * Worked example, status frame 9 ([hookX=58, postLit=1, spark=1]):
 * the rope rule draws a 1x2 dash at y=5 for every x in [0,58) where
 * x mod 4 < 2; that is x = 0,1, 4,5, ... 56,57. The hook then starts at
 * x=58, so its first row (1,4,3,1) becomes (59,4,3,1). The lit post is
 * (76,1,3,14), and spark 1 is the pixels (74,0) and (74,15).
 */
const GOLDEN: Array<{ scene: SceneName; index: number; rects: string[] }> = [
  {
    // status first frame: no rope yet, hook at x=0, unlit post.
    scene: "status",
    index: 0,
    rects: [
      "1,4,3,1,accent", "0,5,2,1,accent", "3,5,10,1,accent", "0,6,2,1,accent",
      "3,6,11,1,accent", "1,7,3,1,accent", "13,7,2,1,accent", "14,8,2,1,accent",
      "8,9,2,1,accent", "14,9,2,1,accent", "8,10,4,1,accent", "14,10,2,1,accent",
      "9,11,2,1,accent", "14,11,2,1,accent", "10,12,2,1,accent", "13,12,2,1,accent",
      "11,13,3,1,accent", "76,1,3,14,post",
    ],
  },
  {
    scene: "status",
    index: 9,
    rects: [
      "0,5,1,2,accent", "1,5,1,2,accent", "4,5,1,2,accent", "5,5,1,2,accent",
      "8,5,1,2,accent", "9,5,1,2,accent", "12,5,1,2,accent", "13,5,1,2,accent",
      "16,5,1,2,accent", "17,5,1,2,accent", "20,5,1,2,accent", "21,5,1,2,accent",
      "24,5,1,2,accent", "25,5,1,2,accent", "28,5,1,2,accent", "29,5,1,2,accent",
      "32,5,1,2,accent", "33,5,1,2,accent", "36,5,1,2,accent", "37,5,1,2,accent",
      "40,5,1,2,accent", "41,5,1,2,accent", "44,5,1,2,accent", "45,5,1,2,accent",
      "48,5,1,2,accent", "49,5,1,2,accent", "52,5,1,2,accent", "53,5,1,2,accent",
      "56,5,1,2,accent", "57,5,1,2,accent", "59,4,3,1,accent", "58,5,2,1,accent",
      "61,5,10,1,accent", "58,6,2,1,accent", "61,6,11,1,accent", "59,7,3,1,accent",
      "71,7,2,1,accent", "72,8,2,1,accent", "66,9,2,1,accent", "72,9,2,1,accent",
      "66,10,4,1,accent", "72,10,2,1,accent", "67,11,2,1,accent", "72,11,2,1,accent",
      "68,12,2,1,accent", "71,12,2,1,accent", "69,13,3,1,accent", "76,1,3,14,accent",
      "74,0,1,1,spark", "74,15,1,1,spark",
    ],
  },
  {
    // status spark 2 replaces spark 1's two pixels with three.
    scene: "status",
    index: 10,
    rects: [
      "0,5,1,2,accent", "1,5,1,2,accent", "4,5,1,2,accent", "5,5,1,2,accent",
      "8,5,1,2,accent", "9,5,1,2,accent", "12,5,1,2,accent", "13,5,1,2,accent",
      "16,5,1,2,accent", "17,5,1,2,accent", "20,5,1,2,accent", "21,5,1,2,accent",
      "24,5,1,2,accent", "25,5,1,2,accent", "28,5,1,2,accent", "29,5,1,2,accent",
      "32,5,1,2,accent", "33,5,1,2,accent", "36,5,1,2,accent", "37,5,1,2,accent",
      "40,5,1,2,accent", "41,5,1,2,accent", "44,5,1,2,accent", "45,5,1,2,accent",
      "48,5,1,2,accent", "49,5,1,2,accent", "52,5,1,2,accent", "53,5,1,2,accent",
      "56,5,1,2,accent", "57,5,1,2,accent", "59,4,3,1,accent", "58,5,2,1,accent",
      "61,5,10,1,accent", "58,6,2,1,accent", "61,6,11,1,accent", "59,7,3,1,accent",
      "71,7,2,1,accent", "72,8,2,1,accent", "66,9,2,1,accent", "72,9,2,1,accent",
      "66,10,4,1,accent", "72,10,2,1,accent", "67,11,2,1,accent", "72,11,2,1,accent",
      "68,12,2,1,accent", "71,12,2,1,accent", "69,13,3,1,accent", "76,1,3,14,accent",
      "75,0,1,1,spark", "73,2,1,1,spark", "73,13,1,1,spark",
    ],
  },
  {
    // status last frame reels back to the still hook.
    scene: "status",
    index: 27,
    rects: [
      "1,4,3,1,accent", "0,5,2,1,accent", "3,5,10,1,accent", "0,6,2,1,accent",
      "3,6,11,1,accent", "1,7,3,1,accent", "13,7,2,1,accent", "14,8,2,1,accent",
      "8,9,2,1,accent", "14,9,2,1,accent", "8,10,4,1,accent", "14,10,2,1,accent",
      "9,11,2,1,accent", "14,11,2,1,accent", "10,12,2,1,accent", "13,12,2,1,accent",
      "11,13,3,1,accent", "76,1,3,14,post",
    ],
  },
  {
    // streaming phase 0: dashes at x = 0,1, 4,5, ... 12,13.
    scene: "streaming",
    index: 0,
    rects: [
      "0,5,1,2,accent", "1,5,1,2,accent", "4,5,1,2,accent", "5,5,1,2,accent",
      "8,5,1,2,accent", "9,5,1,2,accent", "12,5,1,2,accent", "13,5,1,2,accent",
      "17,4,3,1,accent", "16,5,2,1,accent", "19,5,10,1,accent", "16,6,2,1,accent",
      "19,6,11,1,accent", "17,7,3,1,accent", "29,7,2,1,accent", "30,8,2,1,accent",
      "24,9,2,1,accent", "30,9,2,1,accent", "24,10,4,1,accent", "30,10,2,1,accent",
      "25,11,2,1,accent", "30,11,2,1,accent", "26,12,2,1,accent", "29,12,2,1,accent",
      "27,13,3,1,accent",
    ],
  },
  {
    // streaming phase 3: the dash pattern shifts by three.
    scene: "streaming",
    index: 7,
    rects: [
      "0,5,1,2,accent", "3,5,1,2,accent", "4,5,1,2,accent", "7,5,1,2,accent",
      "8,5,1,2,accent", "11,5,1,2,accent", "12,5,1,2,accent", "15,5,1,2,accent",
      "17,4,3,1,accent", "16,5,2,1,accent", "19,5,10,1,accent", "16,6,2,1,accent",
      "19,6,11,1,accent", "17,7,3,1,accent", "29,7,2,1,accent", "30,8,2,1,accent",
      "24,9,2,1,accent", "30,9,2,1,accent", "24,10,4,1,accent", "30,10,2,1,accent",
      "25,11,2,1,accent", "30,11,2,1,accent", "26,12,2,1,accent", "29,12,2,1,accent",
      "27,13,3,1,accent",
    ],
  },
  {
    // done is the hook alone.
    scene: "done",
    index: 0,
    rects: [
      "1,4,3,1,accent", "0,5,2,1,accent", "3,5,10,1,accent", "0,6,2,1,accent",
      "3,6,11,1,accent", "1,7,3,1,accent", "13,7,2,1,accent", "14,8,2,1,accent",
      "8,9,2,1,accent", "14,9,2,1,accent", "8,10,4,1,accent", "14,10,2,1,accent",
      "9,11,2,1,accent", "14,11,2,1,accent", "10,12,2,1,accent", "13,12,2,1,accent",
      "11,13,3,1,accent",
    ],
  },
  {
    // snag stage 0: a full rope, then it breaks.
    scene: "snag",
    index: 0,
    rects: [
      "0,5,1,2,danger", "1,5,1,2,danger", "4,5,1,2,danger", "5,5,1,2,danger",
      "8,5,1,2,danger", "9,5,1,2,danger", "12,5,1,2,danger", "13,5,1,2,danger",
      "16,5,1,2,danger", "17,5,1,2,danger", "20,5,1,2,danger", "21,5,1,2,danger",
      "25,4,3,1,danger", "24,5,2,1,danger", "27,5,10,1,danger", "24,6,2,1,danger",
      "27,6,11,1,danger", "25,7,3,1,danger", "37,7,2,1,danger", "38,8,2,1,danger",
      "32,9,2,1,danger", "38,9,2,1,danger", "32,10,4,1,danger", "38,10,2,1,danger",
      "33,11,2,1,danger", "38,11,2,1,danger", "34,12,2,1,danger", "37,12,2,1,danger",
      "35,13,3,1,danger",
    ],
  },
  {
    // snag stage 1: the rope snaps into two pieces and throws the spark pixels.
    scene: "snag",
    index: 8,
    rects: [
      "0,5,1,2,danger", "1,5,1,2,danger", "4,5,1,2,danger", "5,5,1,2,danger",
      "8,5,1,2,danger", "9,5,1,2,danger", "16,5,1,2,danger", "17,5,1,2,danger",
      "20,5,1,2,danger", "21,5,1,2,danger", "25,4,3,1,danger", "24,5,2,1,danger",
      "27,5,10,1,danger", "24,6,2,1,danger", "27,6,11,1,danger", "25,7,3,1,danger",
      "37,7,2,1,danger", "38,8,2,1,danger", "32,9,2,1,danger", "38,9,2,1,danger",
      "32,10,4,1,danger", "38,10,2,1,danger", "33,11,2,1,danger", "38,11,2,1,danger",
      "34,12,2,1,danger", "37,12,2,1,danger", "35,13,3,1,danger",
      "12,1,1,1,spark", "13,10,1,1,spark", "11,0,1,1,spark", "14,11,1,1,spark",
      "10,2,1,1,spark", "15,9,1,1,spark",
    ],
  },
  {
    // snag stage 2, drop 3: the held last frame, with frayed ends.
    scene: "snag",
    index: 31,
    rects: [
      "0,5,1,2,danger", "1,5,1,2,danger", "4,5,1,2,danger", "5,5,1,2,danger",
      "8,5,1,2,danger", "9,5,1,2,danger", "16,8,1,2,danger", "17,8,1,2,danger",
      "20,8,1,2,danger", "21,8,1,2,danger", "25,7,3,1,danger", "24,8,2,1,danger",
      "27,8,10,1,danger", "24,9,2,1,danger", "27,9,11,1,danger", "25,10,3,1,danger",
      "37,10,2,1,danger", "38,11,2,1,danger", "32,12,2,1,danger", "38,12,2,1,danger",
      "32,13,4,1,danger", "38,13,2,1,danger", "33,14,2,1,danger", "38,14,2,1,danger",
      "34,15,2,1,danger", "37,15,2,1,danger", "35,16,3,1,danger",
      "10,7,1,1,danger", "11,8,1,1,danger", "15,9,1,1,danger", "14,8,1,1,danger",
    ],
  },
  {
    // logoHover first frame: hookX 0.
    scene: "logoHover",
    index: 0,
    rects: [
      "1,4,3,1,accent", "0,5,2,1,accent", "3,5,10,1,accent", "0,6,2,1,accent",
      "3,6,11,1,accent", "1,7,3,1,accent", "13,7,2,1,accent", "14,8,2,1,accent",
      "8,9,2,1,accent", "14,9,2,1,accent", "8,10,4,1,accent", "14,10,2,1,accent",
      "9,11,2,1,accent", "14,11,2,1,accent", "10,12,2,1,accent", "13,12,2,1,accent",
      "11,13,3,1,accent",
    ],
  },
  {
    // logoHover last frame: hookX is 0 again.
    scene: "logoHover",
    index: 15,
    rects: [
      "1,4,3,1,accent", "0,5,2,1,accent", "3,5,10,1,accent", "0,6,2,1,accent",
      "3,6,11,1,accent", "1,7,3,1,accent", "13,7,2,1,accent", "14,8,2,1,accent",
      "8,9,2,1,accent", "14,9,2,1,accent", "8,10,4,1,accent", "14,10,2,1,accent",
      "9,11,2,1,accent", "14,11,2,1,accent", "10,12,2,1,accent", "13,12,2,1,accent",
      "11,13,3,1,accent",
    ],
  },
  {
    // statusCatch frame 0: [hookX 2, arc 0, sag 2]; t = 0 and t = 1/2.
    scene: "statusCatch",
    index: 0,
    rects: [
      "0,5,1,2,accent", "1,7,1,2,accent", "3,4,3,1,accent", "2,5,2,1,accent",
      "5,5,10,1,accent", "2,6,2,1,accent", "5,6,11,1,accent", "3,7,3,1,accent",
      "15,7,2,1,accent", "16,8,2,1,accent", "10,9,2,1,accent", "16,9,2,1,accent",
      "10,10,4,1,accent", "16,10,2,1,accent", "11,11,2,1,accent", "16,11,2,1,accent",
      "12,12,2,1,accent", "15,12,2,1,accent", "13,13,3,1,accent",
    ],
  },
  {
    // statusCatch frame 11: the catch, with chipLit, chipJolt and spark 1.
    scene: "statusCatch",
    index: 11,
    rects: [
      "0,5,1,2,accent", "1,5,1,2,accent", "4,5,1,2,accent", "5,5,1,2,accent",
      "8,5,1,2,accent", "9,5,1,2,accent", "12,5,1,2,accent", "13,5,1,2,accent",
      "16,5,1,2,accent", "17,5,1,2,accent", "20,5,1,2,accent", "21,5,1,2,accent",
      "24,5,1,2,accent", "25,5,1,2,accent", "28,5,1,2,accent", "29,5,1,2,accent",
      "32,5,1,2,accent", "33,5,1,2,accent", "36,5,1,2,accent", "37,5,1,2,accent",
      "41,4,3,1,accent", "40,5,2,1,accent", "43,5,10,1,accent", "40,6,2,1,accent",
      "43,6,11,1,accent", "41,7,3,1,accent", "53,7,2,1,accent", "54,8,2,1,accent",
      "48,9,2,1,accent", "54,9,2,1,accent", "48,10,4,1,accent", "54,10,2,1,accent",
      "49,11,2,1,accent", "54,11,2,1,accent", "50,12,2,1,accent", "53,12,2,1,accent",
      "51,13,3,1,accent", "56,3,1,1,spark", "56,13,1,1,spark",
    ],
  },
  {
    // statusCatch frame 12: spark 2, still lit and jolted.
    scene: "statusCatch",
    index: 12,
    rects: [
      "0,5,1,2,accent", "1,5,1,2,accent", "4,5,1,2,accent", "5,5,1,2,accent",
      "8,5,1,2,accent", "9,5,1,2,accent", "12,5,1,2,accent", "13,5,1,2,accent",
      "16,5,1,2,accent", "17,5,1,2,accent", "20,5,1,2,accent", "21,5,1,2,accent",
      "24,5,1,2,accent", "25,5,1,2,accent", "28,5,1,2,accent", "29,5,1,2,accent",
      "32,5,1,2,accent", "33,5,1,2,accent", "36,5,1,2,accent", "37,5,1,2,accent",
      "41,4,3,1,accent", "40,5,2,1,accent", "43,5,10,1,accent", "40,6,2,1,accent",
      "43,6,11,1,accent", "41,7,3,1,accent", "53,7,2,1,accent", "54,8,2,1,accent",
      "48,9,2,1,accent", "54,9,2,1,accent", "48,10,4,1,accent", "54,10,2,1,accent",
      "49,11,2,1,accent", "54,11,2,1,accent", "50,12,2,1,accent", "53,12,2,1,accent",
      "51,13,3,1,accent", "57,1,1,1,spark", "58,8,1,1,spark", "57,15,1,1,spark",
    ],
  },
  {
    // statusCatch last frame = first: the loop wraps here.
    scene: "statusCatch",
    index: 36,
    rects: [
      "0,5,1,2,accent", "1,7,1,2,accent", "3,4,3,1,accent", "2,5,2,1,accent",
      "5,5,10,1,accent", "2,6,2,1,accent", "5,6,11,1,accent", "3,7,3,1,accent",
      "15,7,2,1,accent", "16,8,2,1,accent", "10,9,2,1,accent", "16,9,2,1,accent",
      "10,10,4,1,accent", "16,10,2,1,accent", "11,11,2,1,accent", "16,11,2,1,accent",
      "12,12,2,1,accent", "15,12,2,1,accent", "13,13,3,1,accent",
    ],
  },
  {
    // statusRetry first frame.
    scene: "statusRetry",
    index: 0,
    rects: [
      "0,5,1,2,accent", "1,7,1,2,accent", "3,4,3,1,accent", "2,5,2,1,accent",
      "5,5,10,1,accent", "2,6,2,1,accent", "5,6,11,1,accent", "3,7,3,1,accent",
      "15,7,2,1,accent", "16,8,2,1,accent", "10,9,2,1,accent", "16,9,2,1,accent",
      "10,10,4,1,accent", "16,10,2,1,accent", "11,11,2,1,accent", "16,11,2,1,accent",
      "12,12,2,1,accent", "15,12,2,1,accent", "13,13,3,1,accent",
    ],
  },
  {
    // statusRetry catch: chipLit, chipJolt and spark 1.
    scene: "statusRetry",
    index: 28,
    rects: [
      "0,5,1,2,accent", "1,5,1,2,accent", "4,5,1,2,accent", "5,5,1,2,accent",
      "8,5,1,2,accent", "9,5,1,2,accent", "12,5,1,2,accent", "13,5,1,2,accent",
      "16,5,1,2,accent", "17,5,1,2,accent", "20,5,1,2,accent", "21,5,1,2,accent",
      "24,5,1,2,accent", "25,5,1,2,accent", "28,5,1,2,accent", "29,5,1,2,accent",
      "32,5,1,2,accent", "33,5,1,2,accent", "36,5,1,2,accent", "37,5,1,2,accent",
      "41,4,3,1,accent", "40,5,2,1,accent", "43,5,10,1,accent", "40,6,2,1,accent",
      "43,6,11,1,accent", "41,7,3,1,accent", "53,7,2,1,accent", "54,8,2,1,accent",
      "48,9,2,1,accent", "54,9,2,1,accent", "48,10,4,1,accent", "54,10,2,1,accent",
      "49,11,2,1,accent", "54,11,2,1,accent", "50,12,2,1,accent", "53,12,2,1,accent",
      "51,13,3,1,accent", "56,3,1,1,spark", "56,13,1,1,spark",
    ],
  },
  {
    // statusRetry spark 2.
    scene: "statusRetry",
    index: 29,
    rects: [
      "0,5,1,2,accent", "1,5,1,2,accent", "4,5,1,2,accent", "5,5,1,2,accent",
      "8,5,1,2,accent", "9,5,1,2,accent", "12,5,1,2,accent", "13,5,1,2,accent",
      "16,5,1,2,accent", "17,5,1,2,accent", "20,5,1,2,accent", "21,5,1,2,accent",
      "24,5,1,2,accent", "25,5,1,2,accent", "28,5,1,2,accent", "29,5,1,2,accent",
      "32,5,1,2,accent", "33,5,1,2,accent", "36,5,1,2,accent", "37,5,1,2,accent",
      "41,4,3,1,accent", "40,5,2,1,accent", "43,5,10,1,accent", "40,6,2,1,accent",
      "43,6,11,1,accent", "41,7,3,1,accent", "53,7,2,1,accent", "54,8,2,1,accent",
      "48,9,2,1,accent", "54,9,2,1,accent", "48,10,4,1,accent", "54,10,2,1,accent",
      "49,11,2,1,accent", "54,11,2,1,accent", "50,12,2,1,accent", "53,12,2,1,accent",
      "51,13,3,1,accent", "57,1,1,1,spark", "58,8,1,1,spark", "57,15,1,1,spark",
    ],
  },
  {
    // statusRetry last frame = first.
    scene: "statusRetry",
    index: 53,
    rects: [
      "0,5,1,2,accent", "1,7,1,2,accent", "3,4,3,1,accent", "2,5,2,1,accent",
      "5,5,10,1,accent", "2,6,2,1,accent", "5,6,11,1,accent", "3,7,3,1,accent",
      "15,7,2,1,accent", "16,8,2,1,accent", "10,9,2,1,accent", "16,9,2,1,accent",
      "10,10,4,1,accent", "16,10,2,1,accent", "11,11,2,1,accent", "16,11,2,1,accent",
      "12,12,2,1,accent", "15,12,2,1,accent", "13,13,3,1,accent",
    ],
  },
];

describe("golden frames", () => {
  for (const item of GOLDEN) {
    it(`${item.scene} frame ${item.index}`, () => {
      expect(keys(sceneFrame(item.scene, item.index))).toEqual(item.rects);
    });
  }
});
