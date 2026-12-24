import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { SPRITES, WORDMARK_GLYPHS } from "./sprites";
import { bitmapToRects } from "./rects";

const PACK = readFileSync(
  `${process.cwd()}/assets/pixel-pack/grapple-pixels.ts`,
  "utf8",
);

const REDRAWS = JSON.parse(
  readFileSync(`${process.cwd()}/docs/prototypes/icons/redraws.json`, "utf8"),
) as Record<string, string[]>;

/** The `rows` array of one asset in the pack, character for character. */
function packRows(id: string): string[] {
  const start = PACK.indexOf(`id: "${id}"`);
  expect(start, `assets/pixel-pack/grapple-pixels.ts has no ${id}`).toBeGreaterThanOrEqual(0);
  const rowsStart = PACK.indexOf("rows: [", start);
  const rowsEnd = PACK.indexOf("],", rowsStart);
  expect(rowsStart).toBeGreaterThan(start);
  const body = PACK.slice(rowsStart + "rows: [".length, rowsEnd);
  return [...body.matchAll(/"([^"]*)"/g)].map((match) => match[1] ?? "");
}

function packGlyph(glyph: string): string[] {
  const block = /GRAPPLE_WORDMARK_GLYPHS[^=]*=\s*\{([\s\S]*?)\n\};/.exec(PACK)?.[1] ?? "";
  const start = block.indexOf(`${glyph}: [`);
  const end = block.indexOf("],", start);
  expect(start, `the pack has no wordmark glyph ${glyph}`).toBeGreaterThanOrEqual(0);
  return [...block.slice(start, end).matchAll(/"([^"]*)"/g)].map((match) => match[1] ?? "");
}

describe("the ported sprites (rule 42)", () => {
  for (const id of Object.keys(SPRITES)) {
    it(`${id} matches its golden rows character for character`, () => {
      // The owner's stage 17 redraws are the source of truth for these sprites.
      const golden =
        id === "sceneKeychain" || id === "emptyNewTab"
          ? REDRAWS[id]
          : packRows(id);
      expect(SPRITES[id as keyof typeof SPRITES]).toEqual(golden);
    });
  }

  it("ports every sprite the stage names and nothing from a later feature", () => {
    expect(Object.keys(SPRITES).sort()).toEqual([
      "decorCornerTL",
      "decorKnotDivider",
      "decorReceiptEdge",
      "deskAboutMd",
      "deskChatFile",
      "deskFolderAbout",
      "deskFolderClosed",
      "deskFolderOpen",
      "deskTrash",
      "emptyNewTab",
      "emptyNoSearch",
      "emptyReceipt",
      "iconReceipt",
      "iconThrow",
      "providerClaude",
      "providerDemo",
      "sceneKeychain",
      "stampCacheHit",
      "stampDemoFree",
      "stampKeyRedacted",
      "stampMemoryUsed",
      "wallCrosshair",
      "wallDotGrid",
      "wallRopeWeave",
      "wallTopo",
    ]);
  });

  it("ports the receipt sawtooth edge rows from the pack (stage 27)", () => {
    expect(SPRITES.decorReceiptEdge).toEqual(packRows("decorReceiptEdge"));
    expect(SPRITES.decorReceiptEdge).toHaveLength(6);
    for (const row of SPRITES.decorReceiptEdge) expect(row).toHaveLength(16);
  });

  it("ports the memory stamp rows from the pack (stage 27)", () => {
    expect(SPRITES.stampMemoryUsed).toEqual(packRows("stampMemoryUsed"));
  });

  it("ports the wordmark glyphs the pack holds", () => {
    expect(Object.keys(WORDMARK_GLYPHS).sort()).toEqual(
      ["G", "a", "e", "l", "p", "r"].sort(),
    );
    for (const glyph of Object.keys(WORDMARK_GLYPHS)) {
      expect(WORDMARK_GLYPHS[glyph], glyph).toEqual(packGlyph(glyph));
    }
  });
});

describe("bitmapToRects", () => {
  it("merges a run of one channel into a single rect", () => {
    expect(bitmapToRects(["....", ".##.", "...."])).toEqual([
      { x: 1, y: 1, w: 2, h: 1, fill: "var(--px-accent)" },
    ]);
  });

  it("keeps separate runs apart and covers every row", () => {
    expect(bitmapToRects(["#.#", "###"])).toEqual([
      { x: 0, y: 0, w: 1, h: 1, fill: "var(--px-accent)" },
      { x: 2, y: 0, w: 1, h: 1, fill: "var(--px-accent)" },
      { x: 0, y: 1, w: 3, h: 1, fill: "var(--px-accent)" },
    ]);
  });

  it("maps the channel letters to their token names", () => {
    expect(bitmapToRects(["h#dsw@~-=+!"])).toEqual([
      { x: 0, y: 0, w: 1, h: 1, fill: "var(--px-accent-hi)" },
      { x: 1, y: 0, w: 1, h: 1, fill: "var(--px-accent)" },
      { x: 2, y: 0, w: 1, h: 1, fill: "var(--px-accent-lo)" },
      { x: 3, y: 0, w: 1, h: 1, fill: "var(--px-accent-soft)" },
      { x: 4, y: 0, w: 1, h: 1, fill: "var(--px-surface)" },
      { x: 5, y: 0, w: 1, h: 1, fill: "var(--px-fg)" },
      { x: 6, y: 0, w: 1, h: 1, fill: "var(--px-mute)" },
      { x: 7, y: 0, w: 1, h: 1, fill: "var(--px-line2)" },
      { x: 8, y: 0, w: 1, h: 1, fill: "var(--px-line)" },
      { x: 9, y: 0, w: 1, h: 1, fill: "var(--px-ok)" },
      { x: 10, y: 0, w: 1, h: 1, fill: "var(--px-warn)" },
    ]);
  });

  it("skips an unknown channel instead of failing", () => {
    expect(bitmapToRects([".z#z."])).toEqual([
      { x: 2, y: 0, w: 1, h: 1, fill: "var(--px-accent)" },
    ]);
  });

  it("takes an override for one channel", () => {
    expect(bitmapToRects(["#"], { "#": "currentColor" })).toEqual([
      { x: 0, y: 0, w: 1, h: 1, fill: "currentColor" },
    ]);
  });
});
