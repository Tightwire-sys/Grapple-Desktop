import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { STARTUP_ANIM_MS, STARTUP_MAX_MS } from "../src/core/config";
import { INTRO_POOL } from "../src/core/pixels/intros";
import type { IntroDefinition } from "../src/core/pixels/intros";
import type { PixelRect } from "../src/core/pixels/rects";

const root = join(__dirname, "..");

const LAB_INTROS = [
  { id: "receipt-printout", title: "Receipt printout", durationMs: 2100 },
  { id: "tumble-slam", title: "Tumble and hook slam", durationMs: 2200 },
  { id: "pixel-swarm", title: "Pixel swarm snap", durationMs: 2200 },
  { id: "model-relay", title: "Model relay", durationMs: 2700 },
  { id: "key-guard", title: "Key guard unmask", durationMs: 2000 },
] as const;

const ALLOWED_FILLS = new Set([
  "var(--px-fg)",
  "var(--px-mute)",
  "var(--px-line2)",
  "var(--px-panel)",
  "var(--px-sunk)",
  "var(--px-accent)",
  "var(--px-ok)",
  "var(--px-hook-3)",
  "var(--px-hook-4)",
  "var(--px-hook-5)",
  "var(--px-hook-6)",
  "var(--px-paper)",
]);

interface Fixture {
  id: string;
  title: string;
  frames: number;
  durationMs: number;
  samples: Array<{ frame: number; rects: PixelRect[] }>;
}

function poolIntro(id: string): IntroDefinition {
  const intro = INTRO_POOL.find((item) => item.id === id);
  expect(intro, `missing intro ${id}`).toBeTruthy();
  return intro as IntroDefinition;
}

function fixture(id: string): Fixture {
  return JSON.parse(
    readFileSync(join(root, "tests/fixtures/intro-goldens", `${id}.json`), "utf8"),
  ) as Fixture;
}

function key(rect: PixelRect): string {
  return `${rect.x},${rect.y},${rect.w},${rect.h},${rect.fill}`;
}

describe("the five lab intros (stage 33 A1, A5, A7)", () => {
  for (const spec of LAB_INTROS) {
    it(`${spec.id} matches its golden fixture at start, middle and end`, () => {
      const intro = poolIntro(spec.id);
      const expected = fixture(spec.id);
      expect(intro.title).toBe(spec.title);
      expect(intro.durationMs).toBe(spec.durationMs);
      expect(intro.frames).toBe(Math.round((spec.durationMs / 1000) * 16));
      expect(intro.viewBox).toEqual({ width: 160, height: 56 });
      expect(expected.id).toBe(spec.id);
      expect(expected.frames).toBe(intro.frames);
      expect(expected.durationMs).toBe(spec.durationMs);
      expect(expected.samples.map((sample) => sample.frame)).toEqual([
        0,
        Math.floor(intro.frames / 2),
        intro.frames - 1,
      ]);
      for (const sample of expected.samples) {
        expect(intro.draw(sample.frame).map(key), `${spec.id} frame ${sample.frame}`).toEqual(
          sample.rects.map(key),
        );
      }
    });
  }

  it("draws only the listed pixel tokens across every frame", () => {
    for (const spec of LAB_INTROS) {
      const intro = poolIntro(spec.id);
      let count = 0;
      for (let frame = 0; frame < intro.frames; frame += 1) {
        for (const rect of intro.draw(frame)) {
          expect(
            ALLOWED_FILLS.has(rect.fill),
            `${spec.id} frame ${frame} uses ${rect.fill}`,
          ).toBe(true);
          count += 1;
        }
      }
      expect(count).toBeGreaterThan(0);
    }
  });

  it("uses the OpenRouter chip in the relay and never Gemini", () => {
    const relay = poolIntro("model-relay");
    const rects = new Set(relay.draw(0).map(key));
    const glyph = [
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
    ] as const;
    for (const [px, py] of glyph) {
      expect(rects.has(`${141 + 4 + px},${4 + 2 + py},1,1,var(--px-accent)`)).toBe(true);
    }
    const oldGeminiOnly = [
      [2, 0],
      [2, 2],
      [4, 2],
      [2, 4],
    ] as const;
    for (const [px, py] of oldGeminiOnly) {
      expect(rects.has(`${141 + 4 + px},${4 + 2 + py},1,1,var(--px-accent)`)).toBe(false);
    }
    const dir = join(root, "src/core/pixels/intros");
    for (const name of readdirSync(dir)) {
      const text = readFileSync(join(dir, name), "utf8");
      expect(/gemini/i.test(text), `${name} mentions Gemini`).toBe(false);
    }
  });

  it("gives every pool intro a durationMs at most STARTUP_MAX_MS", () => {
    expect(STARTUP_MAX_MS).toBe(3000);
    expect(INTRO_POOL.map((intro) => intro.id)).toEqual([
      "hook-assemble",
      "seven-hook",
      "blueprint-plot",
      "winch-hoist",
      "receipt-printout",
      "tumble-slam",
      "pixel-swarm",
      "model-relay",
      "key-guard",
    ]);
    for (const intro of INTRO_POOL.slice(0, 4)) {
      expect(intro.durationMs).toBe(STARTUP_ANIM_MS);
    }
    for (const spec of LAB_INTROS) {
      expect(poolIntro(spec.id).durationMs).toBe(spec.durationMs);
    }
    for (const intro of INTRO_POOL) {
      expect(intro.durationMs, intro.id).toBeGreaterThan(0);
      expect(intro.durationMs, intro.id).toBeLessThanOrEqual(STARTUP_MAX_MS);
    }
  });
});
