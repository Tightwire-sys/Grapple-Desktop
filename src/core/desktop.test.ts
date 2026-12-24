import { describe, expect, it } from "vitest";
import {
  addPin,
  emptyDesktop,
  parseDesktop,
  removePin,
  removePinsInside,
  renamePins,
  serializeDesktop,
} from "./desktop";

const EMPTY = { version: 1 as const, pins: [], boxes: [] };

describe("desktop.json", () => {
  it("round-trips pins, boxes and the viewport", () => {
    const desktop = {
      version: 1 as const,
      pins: [
        { path: "Thesis", x: 48, y: 40 },
        { path: "Chats/Plan.grapple.json", x: 160, y: 40 },
      ],
      boxes: [{ id: "a", name: "Group", x: 0, y: 0, w: 320, h: 200 }],
      viewport: { x: 10, y: 20, zoom: 0.8 },
    };
    expect(parseDesktop(serializeDesktop(desktop))).toEqual(desktop);
  });

  it("gives the empty desktop for missing or broken text", () => {
    for (const text of ["", "{", "null", "[]", '{"version":2,"pins":[]}', "{}"]) {
      expect(parseDesktop(text)).toEqual(EMPTY);
    }
    expect(emptyDesktop()).toEqual(EMPTY);
  });

  it("keeps valid pins and drops broken entries", () => {
    const desktop = parseDesktop(
      JSON.stringify({
        version: 1,
        pins: [
          { path: "Alpha", x: 16, y: 32 },
          { path: "", x: 0, y: 0 },
          { path: "Bad", x: "0", y: 0 },
          null,
        ],
        boxes: [{ id: "a", name: "Box", x: 0, y: 0, w: 120, h: 80 }, { id: "b" }],
      }),
    );
    expect(desktop.pins).toEqual([{ path: "Alpha", x: 16, y: 32 }]);
    expect(desktop.boxes.map((box) => box.id)).toEqual(["a"]);
  });

  it("adds a pin once and moves it when pinned again", () => {
    let desktop = emptyDesktop();
    desktop = addPin(desktop, "Alpha", 16, 16);
    desktop = addPin(desktop, "Beta", 128, 16);
    desktop = addPin(desktop, "Alpha", 240, 160);
    expect(desktop.pins).toEqual([
      { path: "Alpha", x: 240, y: 160 },
      { path: "Beta", x: 128, y: 16 },
    ]);
  });

  it("removes one pin", () => {
    const desktop = addPin(addPin(emptyDesktop(), "Alpha", 0, 0), "Beta", 112, 0);
    expect(removePin(desktop, "Alpha").pins).toEqual([{ path: "Beta", x: 112, y: 0 }]);
  });

  it("renames a chat pin and every pin inside a renamed folder", () => {
    const desktop = {
      ...emptyDesktop(),
      pins: [
        { path: "Alpha", x: 0, y: 0 },
        { path: "Alpha/Sub", x: 112, y: 0 },
        { path: "Alpha/One.grapple.json", x: 224, y: 0 },
        { path: "Alphabet", x: 336, y: 0 },
      ],
      boxes: [{ id: "a", name: "Group", x: 0, y: 0, w: 320, h: 200 }],
    };
    expect(renamePins(desktop, "Alpha/One.grapple.json", "Alpha/Two.grapple.json").pins).toEqual([
      { path: "Alpha", x: 0, y: 0 },
      { path: "Alpha/Sub", x: 112, y: 0 },
      { path: "Alpha/Two.grapple.json", x: 224, y: 0 },
      { path: "Alphabet", x: 336, y: 0 },
    ]);
    expect(renamePins(desktop, "Alpha", "Beta").pins).toEqual([
      { path: "Beta", x: 0, y: 0 },
      { path: "Beta/Sub", x: 112, y: 0 },
      { path: "Beta/One.grapple.json", x: 224, y: 0 },
      { path: "Alphabet", x: 336, y: 0 },
    ]);
  });

  it("removes pins at or inside a trashed path", () => {
    const desktop = {
      ...emptyDesktop(),
      pins: [
        { path: "Alpha", x: 0, y: 0 },
        { path: "Alpha/Sub", x: 112, y: 0 },
        { path: "Alpha/One.grapple.json", x: 224, y: 0 },
        { path: "Alphabet", x: 336, y: 0 },
      ],
    };
    expect(removePinsInside(desktop, "Alpha").pins).toEqual([{ path: "Alphabet", x: 336, y: 0 }]);
  });
});
