import { describe, expect, it } from "vitest";
import {
  buildRecent,
  recentTag,
  removeRecent,
  renameRecent,
  touchRecent,
  type RecentItem,
} from "./recent";

function item(
  path: string,
  lastActivity: number,
  overrides: Partial<RecentItem> = {},
): RecentItem {
  const index = path.lastIndexOf("/");
  const folder = index === -1 ? "" : path.slice(0, index);
  const name = index === -1 ? path : path.slice(index + 1);
  return {
    path,
    title: name.replace(/\.grapple\.json$/, ""),
    folder,
    lastActivity,
    cents: 0.1,
    ...overrides,
  };
}

describe("recent chats", () => {
  it("orders by last activity, newest first, and keeps 30", () => {
    const items = Array.from({ length: 35 }, (_, index) =>
      item(`Chats/Chat ${index}.grapple.json`, index),
    );

    const recent = buildRecent(items);

    expect(recent).toHaveLength(30);
    expect(recent[0]?.title).toBe("Chat 34");
    expect(recent[29]?.title).toBe("Chat 5");
  });

  it("moves or adds an item to the top on touch", () => {
    const list = [
      item("Alpha/One.grapple.json", 300),
      item("Alpha/Two.grapple.json", 200),
    ];

    const moved = touchRecent(list, item("Alpha/Two.grapple.json", 400, { cents: 0.5 }));
    expect(moved.map((entry) => entry.path)).toEqual([
      "Alpha/Two.grapple.json",
      "Alpha/One.grapple.json",
    ]);
    expect(moved[0]?.lastActivity).toBe(400);
    expect(moved[0]?.cents).toBe(0.5);

    const added = touchRecent(moved, item("Beta/Three.grapple.json", 500));
    expect(added).toHaveLength(3);
    expect(added[0]?.path).toBe("Beta/Three.grapple.json");
  });

  it("moves a renamed folder's chats to the new paths", () => {
    const list = [
      item("Alpha/One.grapple.json", 300),
      item("Alpha/Sub/Two.grapple.json", 200),
      item("Beta/Three.grapple.json", 100),
    ];

    const next = renameRecent(list, "Alpha", "Gamma");

    expect(next.map((entry) => entry.path)).toEqual([
      "Gamma/One.grapple.json",
      "Gamma/Sub/Two.grapple.json",
      "Beta/Three.grapple.json",
    ]);
    expect(next.map((entry) => entry.folder)).toEqual(["Gamma", "Gamma/Sub", "Beta"]);
  });

  it("removes a chat, or every chat inside a trashed folder", () => {
    const list = [
      item("Alpha/One.grapple.json", 300),
      item("Alpha/Sub/Two.grapple.json", 200),
      item("Beta/Three.grapple.json", 100),
    ];

    expect(removeRecent(list, "Alpha/One.grapple.json").map((entry) => entry.path)).toEqual([
      "Alpha/Sub/Two.grapple.json",
      "Beta/Three.grapple.json",
    ]);
    expect(removeRecent(list, "Alpha").map((entry) => entry.path)).toEqual([
      "Beta/Three.grapple.json",
    ]);
  });

  it("tags chats outside the active folder, including subfolders and the root", () => {
    const same = item("Alpha/One.grapple.json", 1);
    const sub = item("Alpha/Sub/Two.grapple.json", 2);
    const other = item("Trip/Three.grapple.json", 3);
    const root = item("Loose.grapple.json", 4);

    expect(recentTag(same, "Alpha")).toBeNull();
    expect(recentTag(sub, "Alpha")).toBeNull();
    expect(recentTag(other, "Alpha")).toBe("~/Trip");
    expect(recentTag(root, "Alpha")).toBe("~");
    expect(recentTag(root, "")).toBeNull();
  });
});
