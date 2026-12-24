import { describe, expect, it } from "vitest";
import { boxSelect, clickSelect, selectAll } from "./list-selection";
import type { ListSelection } from "./list-selection";

const ORDER = ["a", "b", "c", "d", "e"];
const NONE: ListSelection = { selected: [], anchor: null };
const NO_MODS = { shift: false, toggle: false };

describe("clickSelect", () => {
  it("selects only the clicked path and makes it the anchor", () => {
    expect(clickSelect({ selected: ["b", "c"], anchor: "b" }, "d", NO_MODS, ORDER)).toEqual({
      selected: ["d"],
      anchor: "d",
    });
  });

  it("selects a range from the anchor in both directions and keeps the anchor", () => {
    expect(clickSelect({ selected: ["b"], anchor: "b" }, "d", { shift: true, toggle: false }, ORDER)).toEqual({
      selected: ["b", "c", "d"],
      anchor: "b",
    });
    expect(clickSelect({ selected: ["d"], anchor: "d" }, "b", { shift: true, toggle: false }, ORDER)).toEqual({
      selected: ["b", "c", "d"],
      anchor: "d",
    });
  });

  it("treats Shift with no anchor as a plain click", () => {
    expect(clickSelect(NONE, "c", { shift: true, toggle: false }, ORDER)).toEqual({
      selected: ["c"],
      anchor: "c",
    });
  });

  it("adds and removes on the toggle key, moving the anchor", () => {
    const added = clickSelect({ selected: ["a"], anchor: "a" }, "c", { shift: false, toggle: true }, ORDER);
    expect(added).toEqual({ selected: ["a", "c"], anchor: "c" });
    const removed = clickSelect(added, "a", { shift: false, toggle: true }, ORDER);
    expect(removed).toEqual({ selected: ["c"], anchor: "a" });
  });

  it("treats a path missing from the order as a plain click", () => {
    expect(
      clickSelect({ selected: ["a", "b"], anchor: "a" }, "zzz", { shift: true, toggle: false }, ORDER),
    ).toEqual({ selected: ["zzz"], anchor: "zzz" });
  });
});

describe("boxSelect", () => {
  const rows = [
    { path: "a", top: 0, bottom: 20, left: 0, right: 100 },
    { path: "b", top: 20, bottom: 40, left: 0, right: 100 },
    { path: "c", top: 40, bottom: 60, left: 0, right: 100 },
    { path: "d", top: 60, bottom: 80, left: 0, right: 100 },
  ];

  it("returns every intersecting row, counting touching edges, in row order", () => {
    expect(boxSelect([], rows, { left: 10, top: 20.5, right: 50, bottom: 45 }, false)).toEqual([
      "b",
      "c",
    ]);
    // Touching the bottom edge of a and the top edge of c.
    expect(boxSelect([], rows, { left: 10, top: 20, right: 50, bottom: 40 }, false)).toEqual([
      "a",
      "b",
      "c",
    ]);
  });

  it("adds to the base without duplicates when additive", () => {
    expect(
      boxSelect(["d", "b"], rows, { left: 10, top: 10, right: 50, bottom: 30 }, true),
    ).toEqual(["d", "b", "a"]);
  });
});

describe("selectAll", () => {
  it("selects every path in order", () => {
    expect(selectAll(ORDER)).toEqual({ selected: [...ORDER], anchor: "a" });
    expect(selectAll([])).toEqual({ selected: [], anchor: null });
  });
});
