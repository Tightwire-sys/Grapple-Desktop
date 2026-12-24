import { describe, expect, it } from "vitest";
import { planMigration } from "./migrate-alpha";
import type { MigrationEntry } from "./migrate-alpha";
import { parseLayout } from "./layout";

const BOX = { id: "a", name: "Group", x: 32, y: 48, w: 320, h: 200 };

function entries(list: MigrationEntry[]): MigrationEntry[] {
  return list;
}

describe("the alpha migration", () => {
  it("moves two loose chats into Chats and pins the folders", () => {
    const layout = parseLayout(
      JSON.stringify({
        version: 1,
        folders: {
          "": {
            view: "desktop",
            positions: { Thesis: [48, 40], Trip: [160, 40] },
            boxes: [BOX],
            viewport: { x: 10, y: 20, zoom: 1 },
          },
        },
      }),
    );
    const plan = planMigration(
      entries([
        { name: "Thesis", kind: "folder" },
        { name: "Trip", kind: "folder" },
        { name: "One.grapple.json", kind: "chat" },
        { name: "Two.grapple.json", kind: "chat" },
      ]),
      layout,
    );

    expect(plan.createChats).toBe(true);
    expect(plan.moves).toEqual([
      { from: "One.grapple.json", to: "Chats/One.grapple.json" },
      { from: "Two.grapple.json", to: "Chats/Two.grapple.json" },
    ]);
    expect(plan.desktop.pins.slice(0, 2)).toEqual([
      { path: "Thesis", x: 48, y: 40 },
      { path: "Trip", x: 160, y: 40 },
    ]);
    expect(plan.desktop.pins.map((pin) => pin.path)).toContain("Chats");
    const chatsPin = plan.desktop.pins.find((pin) => pin.path === "Chats");
    expect(chatsPin && chatsPin.x % 16).toBe(0);
    expect(chatsPin && chatsPin.y % 16).toBe(0);
    expect(plan.desktop.boxes).toEqual([BOX]);
    expect(plan.desktop.viewport).toEqual({ x: 10, y: 20, zoom: 1 });
  });

  it("adds a number when a moved chat clashes inside Chats", () => {
    const plan = planMigration(
      entries([
        { name: "Chats", kind: "folder" },
        { name: "Plan.grapple.json", kind: "chat" },
        { name: "Plan.grapple.json", kind: "chat", dir: "Chats" },
      ]),
      parseLayout(""),
    );
    expect(plan.createChats).toBe(false);
    expect(plan.moves).toEqual([
      { from: "Plan.grapple.json", to: "Chats/Plan 2.grapple.json" },
    ]);

    const third = planMigration(
      entries([
        { name: "Chats", kind: "folder" },
        { name: "Plan.grapple.json", kind: "chat" },
        { name: "Plan.grapple.json", kind: "chat", dir: "Chats" },
        { name: "Plan 2.grapple.json", kind: "chat", dir: "Chats" },
      ]),
      parseLayout(""),
    );
    expect(third.moves).toEqual([
      { from: "Plan.grapple.json", to: "Chats/Plan 3.grapple.json" },
    ]);
  });

  it("creates a free slot for folders with no saved position", () => {
    const plan = planMigration(
      entries([{ name: "Alpha", kind: "folder" }, { name: "Beta", kind: "folder" }]),
      parseLayout(""),
    );
    const byPath = Object.fromEntries(plan.desktop.pins.map((pin) => [pin.path, pin]));
    expect(byPath.Alpha).toEqual({ path: "Alpha", x: 0, y: 0 });
    expect(byPath.Beta).toEqual({ path: "Beta", x: 112, y: 0 });
    expect(byPath.Chats).toEqual({ path: "Chats", x: 224, y: 0 });
    for (const pin of plan.desktop.pins) {
      expect(pin.x % 16).toBe(0);
      expect(pin.y % 16).toBe(0);
    }
  });

  it("keeps an existing Chats folder and is idempotent on the second run", () => {
    const layout = parseLayout(
      JSON.stringify({
        version: 1,
        folders: {
          "": {
            view: "desktop",
            positions: { Alpha: [16, 16] },
            boxes: [BOX],
          },
          Chats: { view: "list" },
        },
      }),
    );
    const firstEntries = entries([
      { name: "Alpha", kind: "folder" },
      { name: "Chats", kind: "folder" },
      { name: "One.grapple.json", kind: "chat" },
      { name: "Loose.grapple.json", kind: "chat", dir: "Chats" },
    ]);
    const first = planMigration(firstEntries, layout);
    expect(first.createChats).toBe(false);
    expect(first.moves).toEqual([{ from: "One.grapple.json", to: "Chats/One.grapple.json" }]);
    expect(first.desktop.pins).toEqual([
      { path: "Alpha", x: 16, y: 16 },
      { path: "Chats", x: 224, y: 0 },
    ]);

    const secondEntries = entries([
      { name: "Alpha", kind: "folder" },
      { name: "Chats", kind: "folder" },
      { name: "One.grapple.json", kind: "chat", dir: "Chats" },
      { name: "Loose.grapple.json", kind: "chat", dir: "Chats" },
    ]);
    const second = planMigration(secondEntries, layout);
    expect(second.createChats).toBe(false);
    expect(second.moves).toEqual([]);
    expect(second.desktop).toEqual(first.desktop);
  });
});
