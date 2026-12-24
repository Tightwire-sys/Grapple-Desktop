import { describe, expect, it } from "vitest";
import {
  CHAT_MIN_W,
  PANE_FILE_MAX,
  PANE_FILE_MIN,
  PANE_FILE_W,
  PANE_LEFT_MAX,
  PANE_LEFT_MIN,
  PANE_LEFT_W,
  PANE_RAIL_W,
  PANE_RIGHT_MIN,
  PANE_RIGHT_W,
} from "./config";
import { dragLimit, fitPanes } from "./panes";
import type { PaneSizes } from "./panes";

const wanted: PaneSizes = { left: PANE_LEFT_W, right: PANE_RIGHT_W, open: true };

describe("fitting the panes", () => {
  it("changes nothing when the chat is wide enough", () => {
    const fit = fitPanes(1400, wanted);
    expect(fit).toEqual({ left: PANE_LEFT_W, right: PANE_RIGHT_W, rail: false });
  });

  it("shrinks the left column first", () => {
    const fit = fitPanes(PANE_LEFT_W + PANE_RIGHT_W + CHAT_MIN_W - 40, wanted);
    expect(fit.left).toBe(PANE_LEFT_W - 40);
    expect(fit.right).toBe(PANE_RIGHT_W);
    expect(fit.rail).toBe(false);
  });

  it("then shrinks the right pane", () => {
    const fit = fitPanes(PANE_LEFT_MIN + PANE_RIGHT_W + CHAT_MIN_W - 20, wanted);
    expect(fit.left).toBe(PANE_LEFT_MIN);
    expect(fit.right).toBe(PANE_RIGHT_W - 20);
    expect(fit.rail).toBe(false);
  });

  it("then collapses the right pane to the rail", () => {
    const fit = fitPanes(PANE_LEFT_MIN + PANE_RIGHT_MIN + CHAT_MIN_W - 1, wanted);
    expect(fit.left).toBe(PANE_LEFT_MIN);
    expect(fit.rail).toBe(true);
    expect(fit.right).toBe(PANE_RAIL_W);
  });

  it("keeps a closed right pane on the rail", () => {
    const fit = fitPanes(1400, { ...wanted, open: false });
    expect(fit).toEqual({ left: PANE_LEFT_W, right: PANE_RAIL_W, rail: true });
  });

  it("growing back returns to the saved sizes", () => {
    const small = fitPanes(PANE_LEFT_MIN + PANE_RIGHT_MIN + CHAT_MIN_W - 1, wanted);
    expect(small.rail).toBe(true);
    expect(fitPanes(1400, wanted)).toEqual({
      left: PANE_LEFT_W,
      right: PANE_RIGHT_W,
      rail: false,
    });
  });

  it("uses the file width and limits while the file tab shows", () => {
    const filePane: PaneSizes = { ...wanted, tab: "file", fileRight: 600 };
    expect(fitPanes(1600, filePane)).toEqual({
      left: PANE_LEFT_W,
      right: 600,
      rail: false,
    });
    expect(fitPanes(1600, { ...wanted, tab: "file" }).right).toBe(PANE_FILE_W);
    expect(fitPanes(1600, { ...wanted, tab: "file", fileRight: 9999 }).right).toBe(
      PANE_FILE_MAX,
    );
  });

  it("shrinks and collapses the file pane with its own minimum", () => {
    const filePane: PaneSizes = { ...wanted, tab: "file", fileRight: PANE_FILE_W };
    const shrunk = fitPanes(PANE_LEFT_MIN + PANE_FILE_W + CHAT_MIN_W - 40, filePane);
    expect(shrunk.left).toBe(PANE_LEFT_MIN);
    expect(shrunk.right).toBe(PANE_FILE_W - 40);
    expect(shrunk.rail).toBe(false);
    const collapsed = fitPanes(
      PANE_LEFT_MIN + PANE_FILE_MIN + CHAT_MIN_W - 1,
      filePane,
    );
    expect(collapsed.rail).toBe(true);
    expect(collapsed.right).toBe(PANE_RAIL_W);
  });

  it("keeps the receipt width separate from the file width", () => {
    const sizes: PaneSizes = { left: PANE_LEFT_W, right: 380, open: true, fileRight: 600 };
    expect(fitPanes(1600, { ...sizes, tab: "receipt" }).right).toBe(380);
    expect(fitPanes(1600, { ...sizes, tab: "file" }).right).toBe(600);
  });
});

describe("limiting a live sash drag", () => {
  it("keeps the dragged pane inside its own limits and leaves room for the chat", () => {
    const table: Array<[number, number, number, number, number, number]> = [
      // window, other pane, min, max, wanted, expected
      [1000, 260, 360, 760, 760, 380],
      [1000, 260, 360, 760, 300, 360],
      [1000, 260, 360, 760, 100, 360],
      [1200, 260, 360, 760, 760, 580],
      [1400, 260, 360, 760, 760, 760],
      [960, 360, 200, 380, 380, 240],
      [960, 200, 360, 760, 760, 400],
      [800, 200, 360, 760, 760, 360],
    ];
    for (const [windowWidth, other, min, max, wanted, expected] of table) {
      expect(
        dragLimit(windowWidth, other, min, max, wanted),
        `${windowWidth}/${other}/${wanted}`,
      ).toBe(expected);
    }
    expect(PANE_LEFT_MAX).toBe(380);
  });

  it("fits a file pane at the 960px minimum window with the chat at least 360px", () => {
    const filePane: PaneSizes = {
      left: 380,
      right: 300,
      open: true,
      tab: "file",
      fileRight: 760,
    };
    const fit = fitPanes(960, filePane);
    expect(fit.rail).toBe(false);
    expect(fit.left).toBe(PANE_LEFT_MIN);
    expect(fit.right).toBeGreaterThanOrEqual(PANE_FILE_MIN);
    expect(960 - fit.left - fit.right).toBeGreaterThanOrEqual(CHAT_MIN_W);
  });
});
