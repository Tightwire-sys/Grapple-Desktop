import { describe, expect, it } from "vitest";
import {
  BOX_COLORS,
  BOX_MIN_H,
  BOX_MIN_W,
  DEFAULT_BOX_COLOR,
  DEFAULT_LAYOUT,
  dropPositions,
  firstFreeSlot,
  folderLayout,
  moveFolderColor,
  nearestFreeSlot,
  parseLayout,
  pullInside,
  resizeBox,
  serializeLayout,
  TILE_H,
  TILE_W,
  solveWorkspace,
} from "./layout";
import {
  CHAT_MIN_W,
  PANE_FILE_MAX,
  PANE_FILE_MIN,
  PANE_FILE_W,
  PANE_LEFT_MAX,
  PANE_LEFT_MIN,
  PANE_LEFT_W,
  PANE_RAIL_W,
  PANE_RIGHT_MAX,
  PANE_RIGHT_MIN,
  PANE_RIGHT_W,
  WORK_GAP,
  WORK_PAD,
} from "./config";
import type { Box } from "./layout";

describe("the layout parser", () => {
  it("reads the example layout", () => {
    const layout = parseLayout(
      '{"version":1,"folders":{"":{"view":"desktop","positions":{"Test project":[32,48]}},"Test project":{"view":"list","positions":{},"sort":{"key":"modified","direction":"desc"}}}}',
    );

    expect(layout.folders[""]?.positions["Test project"]).toEqual([32, 48]);
    expect(layout.folders["Test project"]?.view).toBe("list");
    expect(layout.folders["Test project"]?.sort).toEqual({
      key: "modified",
      direction: "desc",
    });
  });

  it.each([
    ["missing", ""],
    ["broken json", "{"],
    ["not an object", "[1, 2]"],
    ["a newer version", '{"version": 2, "folders": {}}'],
    ["no folders", '{"version": 1}'],
  ])("falls back to the default layout for %s", (_name, text) => {
    expect(parseLayout(text)).toEqual(DEFAULT_LAYOUT);
  });

  it("ignores a broken folder or position but keeps the rest", () => {
    const layout = parseLayout(
      '{"version":1,"folders":{"Good":{"view":"list","positions":{"A":[16,32],"B":"nope","C":[1]}},"Bad":"x"}}',
    );

    expect(layout.folders.Good?.positions).toEqual({ A: [16, 32] });
    expect(layout.folders.Bad).toEqual({ view: "desktop", positions: {}, sort: null });
  });

  it("round-trips through serialisation", () => {
    const layout = parseLayout(
      '{"version":1,"folders":{"":{"view":"list","positions":{"A":[16,32]},"sort":{"key":"name","direction":"asc"}}}}',
    );
    expect(parseLayout(serializeLayout(layout))).toEqual(layout);
  });

  it("gives the default folder layout for a folder that was never opened", () => {
    expect(folderLayout(DEFAULT_LAYOUT, "Nowhere")).toEqual({
      view: "desktop",
      positions: {},
      sort: null,
    });
  });
});

describe("desktop placement", () => {
  it("puts a new item in the first free slot in reading order", () => {
    expect(firstFreeSlot([], 2)).toEqual([0, 0]);
    expect(firstFreeSlot([[0, 0]], 2)).toEqual([112, 0]);
    expect(firstFreeSlot([[0, 0], [112, 0]], 2)).toEqual([0, 112]);
    // A gap is filled before moving on.
    expect(firstFreeSlot([[0, 0], [224, 0]], 2)).toEqual([112, 0]);
  });

  it("avoids icons that sit off the slot origin", () => {
    expect(firstFreeSlot([[32, 48]], 6)).toEqual([224, 0]);
  });

  it("keeps the 104×112 slots on the 16px grid", () => {
    const taken: Array<[number, number]> = [];
    for (let index = 0; index < 20; index += 1) {
      const slot = firstFreeSlot(taken, 4);
      expect(slot[0] % 16).toBe(0);
      expect(slot[1] % 16).toBe(0);
      taken.push(slot);
    }
  });

  it("finds the free slot nearest the view's centre", () => {
    expect(nearestFreeSlot([], [52, 56], 6)).toEqual([0, 0]);
    expect(nearestFreeSlot([], [300, 150], 6)).toEqual([224, 112]);
  });

  it("leaves the centre slot when something already sits there", () => {
    // Ring 1 around [0, 0]; four slots are equally near, so the top one wins.
    expect(nearestFreeSlot([[0, 0]], [52, 56], 6)).toEqual([0, -112]);
  });

  it("scans past a whole taken ring, nearest first and top-left on a tie", () => {
    const ring: Array<[number, number]> = [];
    for (const y of [-112, 0, 112]) {
      for (const x of [-112, 0, 112]) ring.push([x, y]);
    }
    const slot = nearestFreeSlot(ring, [52, 56], 6);
    expect(slot).toEqual([0, -224]);
    expect(Math.max(Math.abs(slot[0] / 112), Math.abs(slot[1] / 112))).toBe(2);
  });

  it("moves a drag by its delta, not by the pointer's corner, and never snaps", () => {
    // Grabbed 10px inside the tile's corner, released 42px later: +32, not 42.
    expect(dropPositions([[0, 0]], { dx: 42 - 10, dy: 42 - 10 })).toEqual([[32, 32]]);
    expect(dropPositions([[16, 16]], { dx: 21, dy: 3 })).toEqual([[37, 19]]);
  });

  it("drops at exactly origin plus a whole-pixel delta", () => {
    expect(dropPositions([[16, 16]], { dx: 37, dy: 13 })).toEqual([[53, 29]]);
  });

  it("moves a whole selection by the same delta, keeping the arrangement", () => {
    const origins: Array<[number, number]> = [
      [0, 0],
      [112, 0],
      [0, 112],
    ];
    expect(dropPositions(origins, { dx: 17, dy: 5 })).toEqual([
      [17, 5],
      [129, 5],
      [17, 117],
    ]);
  });

  it("never drops a tile above or left of the given bounds", () => {
    const bounds = { left: 0, top: 0, right: 25000, bottom: 25000 };
    expect(dropPositions([[0, 0]], { dx: -40, dy: -40 }, bounds)).toEqual([[0, 0]]);
    expect(dropPositions([[16, 16]], { dx: -40, dy: -40 }, bounds)).toEqual([[0, 0]]);
    // Without bounds the canvas has a negative half, so a drop may cross zero.
    expect(dropPositions([[16, 16]], { dx: -40, dy: -40 })).toEqual([[-24, -24]]);
  });

  it("clamps a drop so the tile stays fully inside the given bounds", () => {
    // Bounds of 0..760 by 0..400 keep 104×112 tiles inside.
    const bounds = { left: 0, top: 0, right: 760, bottom: 400 };
    expect(dropPositions([[600, 300]], { dx: 200, dy: 200 }, bounds)).toEqual([[656, 288]]);
    expect(dropPositions([[600, 300]], { dx: 200, dy: 200 })).toEqual([[800, 500]]);
  });

  it("keeps a drop inside the negative half of the canvas", () => {
    const bounds = { left: -25000, top: -25000, right: 25000, bottom: 25000 };
    expect(dropPositions([[-24900, -24900]], { dx: -400, dy: -400 }, bounds)).toEqual([
      [-25000, -25000],
    ]);
  });
});

describe("the zoomable view and its boxes", () => {
  const BOXES = [
    { id: "a", name: "Launch work", x: 32, y: 48, w: 320, h: 200 },
    { id: "b", name: "", x: 0, y: 0, w: 120, h: 80 },
  ];

  it("keeps a saved view and every good box", () => {
    const layout = parseLayout(
      JSON.stringify({
        version: 1,
        folders: {
          "": { view: "desktop", positions: {}, viewport: { x: 100, y: 50, zoom: 1.5 }, boxes: BOXES },
        },
      }),
    );

    expect(layout.folders[""]?.viewport).toEqual({ x: 100, y: 50, zoom: 1.5 });
    expect(layout.folders[""]?.boxes).toEqual(BOXES);
  });

  it("drops a broken box and keeps the rest", () => {
    const layout = parseLayout(
      JSON.stringify({
        version: 1,
        folders: {
          "": {
            view: "desktop",
            positions: {},
            boxes: [
              BOXES[0],
              null,
              "box",
              { id: "c", x: 0, y: 0, w: 320, h: 200 },
              { id: "d", name: "bad x", x: "0", y: 0, w: 320, h: 200 },
              { id: "e", name: "no size", x: 0, y: 0 },
              { id: "f", name: "flat", x: 0, y: 0, w: 0, h: 200 },
              { id: "g", name: "negative", x: 0, y: 0, w: -10, h: 200 },
              BOXES[1],
            ],
          },
        },
      }),
    );

    expect(layout.folders[""]?.boxes?.map((box) => box.id)).toEqual(["a", "b"]);
  });

  it("falls back to the default view for a broken or out-of-range viewport", () => {
    const parse = (viewport: unknown) =>
      parseLayout(
        JSON.stringify({ version: 1, folders: { "": { view: "desktop", viewport } } }),
      ).folders[""]?.viewport;

    expect(parse({ x: 10, y: 20, zoom: 9 })).toEqual({ x: 10, y: 20, zoom: 2 });
    expect(parse({ x: 10, y: 20, zoom: 0.1 })).toEqual({ x: 10, y: 20, zoom: 0.4 });
    expect(parse({ x: 10, y: 20, zoom: 0.01 })).toEqual({ x: 10, y: 20, zoom: 0.4 });
    expect(parse({ x: "10", y: 20, zoom: 1 })).toEqual({ x: 0, y: 0, zoom: 1 });
    expect(parse({ x: 10, y: 20 })).toEqual({ x: 0, y: 0, zoom: 1 });
    expect(parse("zoomed")).toEqual({ x: 0, y: 0, zoom: 1 });
  });

  it("leaves the fields out of a folder that never had them", () => {
    const layout = parseLayout('{"version":1,"folders":{"":{"view":"list"}}}');
    expect(layout.folders[""]).toEqual({ view: "list", positions: {}, sort: null });
  });

  it("round-trips the view and the boxes through serialisation", () => {
    const layout = parseLayout(
      JSON.stringify({
        version: 1,
        folders: {
          "": { view: "desktop", viewport: { x: 16, y: 32, zoom: 0.67 }, boxes: BOXES },
        },
      }),
    );

    expect(parseLayout(serializeLayout(layout))).toEqual(layout);
  });
});

describe("resizing a box", () => {
  const box: Box = { id: "a", name: "Group", x: 100, y: 100, w: 320, h: 200 };

  it("grows and shrinks from the edge that was grabbed", () => {
    expect(resizeBox(box, "e", 50, 0)).toEqual({ ...box, w: 370 });
    expect(resizeBox(box, "s", 0, 40)).toEqual({ ...box, h: 240 });
    expect(resizeBox(box, "nw", 30, 20)).toEqual({ ...box, x: 130, y: 120, w: 290, h: 180 });
    expect(resizeBox(box, "ne", 30, 20)).toEqual({ ...box, y: 120, w: 350, h: 180 });
    expect(resizeBox(box, "sw", 30, 20)).toEqual({ ...box, x: 130, w: 290, h: 220 });
  });

  it("never goes below 120 by 80, and keeps the opposite edge still", () => {
    const flat = resizeBox(box, "w", 400, 0);
    expect(flat.w).toBe(BOX_MIN_W);
    expect(flat.x + flat.w).toBe(box.x + box.w);

    const short = resizeBox(box, "n", 0, 400);
    expect(short.h).toBe(BOX_MIN_H);
    expect(short.y + short.h).toBe(box.y + box.h);

    expect(resizeBox(box, "se", -500, -500)).toEqual({
      ...box,
      w: BOX_MIN_W,
      h: BOX_MIN_H,
    });
  });
});

describe("box colours", () => {
  it("round-trips a colour through the file", () => {
    const layout = parseLayout(
      JSON.stringify({
        version: 1,
        folders: {
          "": {
            view: "desktop",
            boxes: [{ id: "a", name: "Group", x: 0, y: 0, w: 320, h: 200, color: "green" }],
          },
        },
      }),
    );

    expect(layout.folders[""]?.boxes?.[0]?.color).toBe("green");
    expect(parseLayout(serializeLayout(layout))).toEqual(layout);
  });

  it("leaves an unknown colour off, so the box draws blue", () => {
    const layout = parseLayout(
      JSON.stringify({
        version: 1,
        folders: {
          "": {
            view: "desktop",
            boxes: [
              { id: "a", name: "Group", x: 0, y: 0, w: 320, h: 200, color: "chartreuse" },
              { id: "b", name: "Other", x: 0, y: 0, w: 320, h: 200, color: 7 },
            ],
          },
        },
      }),
    );

    expect(layout.folders[""]?.boxes?.map((box) => box.color)).toEqual([undefined, undefined]);
  });

  it("lists the six colours", () => {
    expect([...BOX_COLORS]).toEqual(["gray", "blue", "green", "amber", "red", "violet"]);
    expect(DEFAULT_BOX_COLOR).toBe("blue");
  });
});

describe("folder colours", () => {
  const colored = () =>
    parseLayout(
      JSON.stringify({
        version: 1,
        folders: {
          "": {
            view: "desktop",
            positions: { Alpha: [0, 0] },
            colors: { Alpha: "green" },
          },
          Beta: { view: "desktop", positions: {}, colors: { Beta: "amber" } },
        },
      }),
    );

  it("round-trips a colour through the file", () => {
    const layout = colored();
    expect(folderLayout(layout, "").colors).toEqual({ Alpha: "green" });
    expect(parseLayout(serializeLayout(layout))).toEqual(layout);
  });

  it("still parses a layout from before colours existed", () => {
    const layout = parseLayout(
      '{"version":1,"folders":{"":{"view":"desktop","positions":{"Alpha":[0,0]}}}}',
    );
    expect(folderLayout(layout, "").colors).toBeUndefined();
    expect(folderLayout(layout, "").positions.Alpha).toEqual([0, 0]);
  });

  it("drops a colour that is not one of the six", () => {
    const layout = parseLayout(
      JSON.stringify({
        version: 1,
        folders: {
          "": {
            view: "desktop",
            colors: { Alpha: "chartreuse", Beta: 7, Gamma: "violet" },
          },
        },
      }),
    );
    expect(folderLayout(layout, "").colors).toEqual({ Gamma: "violet" });
  });

  it("carries a colour through a rename in the same folder", () => {
    const layout = moveFolderColor(colored(), "Alpha", "Renamed");
    expect(folderLayout(layout, "").colors).toEqual({ Renamed: "green" });
    expect(folderLayout(layout, "").positions).toEqual({ Alpha: [0, 0] });
  });

  it("carries a colour into the target folder on a move", () => {
    const layout = moveFolderColor(colored(), "Alpha", "Beta/Alpha");
    expect(folderLayout(layout, "").colors).toEqual({});
    expect(folderLayout(layout, "Beta").colors).toEqual({
      Beta: "amber",
      "Beta/Alpha": "green",
    });
  });

  it("leaves an uncoloured folder alone", () => {
    const layout = moveFolderColor(colored(), "Beta", "Alpha/Beta");
    expect(folderLayout(layout, "").colors).toEqual({ Alpha: "green" });
    expect(folderLayout(layout, "Alpha").colors).toBeUndefined();
  });
});

describe("pulling saved items inside the canvas", () => {
  const BOUNDS = { left: -1600, top: -1000, right: 1600, bottom: 1000 };

  it("moves an item at x = 3000 inside onto a free slot without overlapping", () => {
    const layout = parseLayout(
      JSON.stringify({
        version: 1,
        folders: {
          "": {
            view: "desktop",
            positions: { Near: [0, 0], Far: [3000, 0] },
            sort: null,
          },
        },
      }),
    );
    const pulled = pullInside(layout, BOUNDS);
    const positions = pulled.folders[""]?.positions;
    expect(positions?.Near).toEqual([0, 0]);
    const far = positions?.Far;
    expect(far).toBeTruthy();
    if (!far) return;
    expect(far[0]).toBeGreaterThanOrEqual(BOUNDS.left);
    expect(far[1]).toBeGreaterThanOrEqual(BOUNDS.top);
    expect(far[0] + TILE_W).toBeLessThanOrEqual(BOUNDS.right);
    expect(far[1] + TILE_H).toBeLessThanOrEqual(BOUNDS.bottom);
    const overlapsNear =
      far[0] < TILE_W && far[0] + TILE_W > 0 && far[1] < TILE_H && far[1] + TILE_H > 0;
    expect(overlapsNear).toBe(false);
  });

  it("leaves a layout already inside the bounds untouched", () => {
    const layout = parseLayout(
      JSON.stringify({
        version: 1,
        folders: { "": { view: "desktop", positions: { A: [16, 32] } } },
      }),
    );
    expect(pullInside(layout, BOUNDS)).toBe(layout);
  });
});

describe("the workspace layout solver", () => {
  const widths = [PANE_LEFT_MIN, PANE_LEFT_W, PANE_LEFT_MAX];
  const rightWidths = [PANE_RIGHT_MIN, PANE_RIGHT_W, PANE_RIGHT_MAX];
  const fileWidths = [PANE_FILE_MIN, PANE_FILE_W, PANE_FILE_MAX];

  it("keeps the exact width, chat minimum and pane limits for every window and set of preferred widths", () => {
    for (let width = 960; width <= 2560; width += 1) {
      const cases = [
        { collapsed: false, rightMin: PANE_RIGHT_MIN, rightMax: PANE_RIGHT_MAX, rights: rightWidths },
        { collapsed: false, rightMin: PANE_FILE_MIN, rightMax: PANE_FILE_MAX, rights: fileWidths },
        { collapsed: true, rightMin: PANE_RIGHT_MIN, rightMax: PANE_RIGHT_MAX, rights: rightWidths },
      ];
      for (const item of cases) {
        for (const left of widths) {
          for (const right of item.rights) {
            const solved = solveWorkspace({
              width,
              left,
              right,
              rightMin: item.rightMin,
              rightMax: item.rightMax,
              collapsed: item.collapsed,
            });
            expect(
              solved.left + solved.chat + solved.right + 2 * WORK_PAD + 2 * WORK_GAP,
              `${width} ${left} ${right} collapsed=${item.collapsed}`,
            ).toBe(width);
            expect(solved.chat, `${width} ${left} ${right}`).toBeGreaterThanOrEqual(CHAT_MIN_W);
            expect(Number.isInteger(solved.left) && Number.isInteger(solved.chat) && Number.isInteger(solved.right)).toBe(true);
            if (item.collapsed) {
              expect(solved.rightCollapsed).toBe(true);
              expect(solved.right).toBe(PANE_RAIL_W);
            } else if (!solved.rightCollapsed) {
              expect(solved.right).toBeGreaterThanOrEqual(item.rightMin);
              expect(solved.right).toBeLessThanOrEqual(item.rightMax);
            }
            if (!solved.leftCollapsed) {
              expect(solved.left).toBeGreaterThanOrEqual(PANE_LEFT_MIN);
              expect(solved.left).toBeLessThanOrEqual(PANE_LEFT_MAX);
            }
          }
        }
      }
    }
  });

  it("shrinks the right pane before the left as the window narrows", () => {
    const wide = solveWorkspace({
      width: 1400,
      left: PANE_LEFT_W,
      right: PANE_RIGHT_W,
      rightMin: PANE_RIGHT_MIN,
      rightMax: PANE_RIGHT_MAX,
      collapsed: false,
    });
    const narrow = solveWorkspace({
      width: 1000,
      left: PANE_LEFT_W,
      right: PANE_RIGHT_W,
      rightMin: PANE_RIGHT_MIN,
      rightMax: PANE_RIGHT_MAX,
      collapsed: false,
    });
    expect(narrow.left).toBe(PANE_LEFT_W);
    expect(narrow.right).toBeLessThan(PANE_RIGHT_W);
    expect(narrow.chat).toBe(CHAT_MIN_W);
    expect(wide.left).toBe(PANE_LEFT_W);
    expect(wide.right).toBe(PANE_RIGHT_W);
  });

  it("collapses the right pane first when the window is too small for both minimums", () => {
    const width = 2 * WORK_PAD + 2 * WORK_GAP + CHAT_MIN_W + PANE_LEFT_MIN + PANE_RIGHT_MIN - 1;
    const solved = solveWorkspace({
      width,
      left: PANE_LEFT_MIN,
      right: PANE_RIGHT_MIN,
      rightMin: PANE_RIGHT_MIN,
      rightMax: PANE_RIGHT_MAX,
      collapsed: false,
    });
    expect(solved.rightCollapsed).toBe(true);
    expect(solved.leftCollapsed).toBe(false);
    expect(solved.right).toBe(PANE_RAIL_W);
    expect(solved.left).toBe(PANE_LEFT_MIN);
  });
});
