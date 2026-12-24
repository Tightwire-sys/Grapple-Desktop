import { describe, expect, it } from "vitest";
import {
  recognizeConflictCopy,
  mergeDesktopText,
  mergeLayoutText,
  mergeSettingsText,
  orderConflictCopies,
} from "./sync";
import { parseLayout, serializeLayout } from "./layout";
import { parseDesktop, serializeDesktop } from "./desktop";
import { parseSettingsFile, serializeSettingsFile } from "./settings-file";

describe("recognizing sync service conflict files", () => {
  it("recognizes Grapple's own conflict copies", () => {
    expect(
      recognizeConflictCopy("Thesis plan (conflict 2026-12-21 14.03).grapple.json", []),
    ).toEqual({
      kind: "grapple",
      original: "Thesis plan.grapple.json",
    });
    expect(recognizeConflictCopy("notes (conflict 2026-12-21 14.03) 2.md", [])).toEqual({
      kind: "grapple",
      original: "notes.md",
    });
  });

  it("recognizes Dropbox conflicted copies in both shapes", () => {
    expect(
      recognizeConflictCopy(
        "Plan (conflicted copy 2026-12-21 140300).grapple.json",
        ["Plan.grapple.json"],
      ),
    ).toEqual({ kind: "dropbox", original: "Plan.grapple.json" });
    expect(
      recognizeConflictCopy("Plan (Mac's conflicted copy 2026-12-21).grapple.json", [
        "Plan.grapple.json",
      ]),
    ).toEqual({ kind: "dropbox", original: "Plan.grapple.json" });
    expect(recognizeConflictCopy("notes (conflicted copy).md", ["notes.md"])).toEqual({
      kind: "dropbox",
      original: "notes.md",
    });
  });

  it("recognizes an iCloud numbered copy only when the original exists and both have the same chat id", () => {
    const ids = new Map<string, string | null>([
      ["Plan.grapple.json", "c1"],
      ["Plan 2.grapple.json", "c1"],
      ["Other.grapple.json", "c1"],
      ["Other 2.grapple.json", "c2"],
    ]);
    expect(
      recognizeConflictCopy("Plan 2.grapple.json", ["Plan.grapple.json", "Plan 2.grapple.json"], ids),
    ).toEqual({ kind: "icloud", original: "Plan.grapple.json" });
    expect(
      recognizeConflictCopy(
        "Other 2.grapple.json",
        ["Other.grapple.json", "Other 2.grapple.json"],
        ids,
      ),
    ).toBeNull();
    expect(recognizeConflictCopy("Plan 2.grapple.json", ["Plan 2.grapple.json"], ids)).toBeNull();
    expect(
      recognizeConflictCopy("Plan 2.grapple.json", ["Plan.grapple.json", "Plan 2.grapple.json"]),
    ).toBeNull();
    expect(
      recognizeConflictCopy(
        "Plan 2.grapple.json",
        ["Plan.grapple.json", "Plan 2.grapple.json"],
        new Map([["Plan.grapple.json", ""], ["Plan 2.grapple.json", ""]]),
      ),
    ).toBeNull();
  });

  it("leaves named files alone", () => {
    expect(recognizeConflictCopy("Plan.grapple.json", ["Plan.grapple.json"])).toBeNull();
    expect(recognizeConflictCopy("Plan 2.grapple.json", ["Plan.grapple.json"])).toBeNull();
    expect(recognizeConflictCopy("Plan (notes).grapple.json", ["Plan.grapple.json"])).toBeNull();
  });

  it("orders every conflict copy right after its original", () => {
    const items = [
      { name: "a.grapple.json" },
      { name: "copy-a.grapple.json" },
      { name: "b.grapple.json" },
      { name: "copy-b.grapple.json" },
      { name: "c.grapple.json" },
    ];
    const originals: Record<string, string> = {
      "copy-a.grapple.json": "a.grapple.json",
      "copy-b.grapple.json": "b.grapple.json",
    };
    expect(
      orderConflictCopies(items, (item) => originals[item.name] ?? null).map((item) => item.name),
    ).toEqual([
      "a.grapple.json",
      "copy-a.grapple.json",
      "b.grapple.json",
      "copy-b.grapple.json",
      "c.grapple.json",
    ]);
  });
});

describe("merge rules for Grapple's own small files", () => {
  it("applies our layout change to what is on disk", () => {
    const base = parseLayout("");
    base.folders.Thesis = { view: "desktop", positions: { "a.md": [0, 0] }, sort: null };
    const disk = parseLayout(serializeLayout(base));
    disk.folders.Thesis = { ...disk.folders.Thesis!, view: "list" };
    disk.folders.Trip = { view: "icons", positions: {}, sort: null };
    const ours = parseLayout(serializeLayout(base));
    ours.folders.Thesis = {
      ...ours.folders.Thesis!,
      positions: { "a.md": [112, 0] },
    };
    ours.folders.NewFolder = { view: "list", positions: {}, sort: null };
    const merged = parseLayout(
      mergeLayoutText("", serializeLayout(ours), serializeLayout(disk)),
    );
    expect(merged.folders.Thesis?.view).toBe("list");
    expect(merged.folders.Thesis?.positions["a.md"]).toEqual([112, 0]);
    expect(merged.folders.Trip?.view).toBe("icons");
    expect(merged.folders.NewFolder?.view).toBe("list");
  });

  it("keeps a folder removed in ours but leaves other disk changes alone", () => {
    const base = parseLayout("");
    base.folders.A = { view: "desktop", positions: {}, sort: null };
    const disk = parseLayout(serializeLayout(base));
    disk.folders.B = { view: "icons", positions: {}, sort: null };
    const ours = parseLayout(serializeLayout(base));
    delete ours.folders.A;
    const merged = parseLayout(
      mergeLayoutText("", serializeLayout(ours), serializeLayout(disk)),
    );
    expect(merged.folders.A).toBeUndefined();
    expect(merged.folders.B?.view).toBe("icons");
  });

  it("merges desktop pins and boxes by path and id", () => {
    const base = parseDesktop(
      JSON.stringify({
        version: 1,
        pins: [{ path: "Thesis", x: 0, y: 0 }],
        boxes: [{ id: "b1", name: "Old", x: 0, y: 0, w: 120, h: 80 }],
      }),
    );
    const disk = parseDesktop(serializeDesktop(base));
    disk.pins = [...disk.pins, { path: "Trip", x: 200, y: 0 }];
    disk.boxes = [{ id: "b2", name: "Disk", x: 10, y: 10, w: 120, h: 80 }];
    const ours = parseDesktop(serializeDesktop(base));
    ours.pins = [{ path: "Thesis", x: 60, y: 60 }];
    ours.boxes = [{ id: "b1", name: "Ours", x: 5, y: 5, w: 120, h: 80 }];
    const merged = parseDesktop(
      mergeDesktopText("", serializeDesktop(ours), serializeDesktop(disk)),
    );
    expect(merged.pins).toEqual([
      { path: "Thesis", x: 60, y: 60 },
      { path: "Trip", x: 200, y: 0 },
    ]);
    expect(merged.boxes.map((box) => box.id).sort()).toEqual(["b1", "b2"]);
    expect(merged.boxes.find((box) => box.id === "b1")?.name).toBe("Ours");
  });

  it("merges settings values key by key", () => {
    const base = parseSettingsFile(
      serializeSettingsFile({ version: 1, values: { "grapple.appearance": "dark", a: "1" } }),
    );
    const disk = parseSettingsFile(
      serializeSettingsFile({
        version: 1,
        values: { "grapple.appearance": "light", b: "2" },
      }),
    );
    const ours = parseSettingsFile(
      serializeSettingsFile({
        version: 1,
        values: { "grapple.appearance": "dark", a: "changed", c: "3" },
      }),
    );
    const merged = parseSettingsFile(
      mergeSettingsText(
        serializeSettingsFile(base),
        serializeSettingsFile(ours),
        serializeSettingsFile(disk),
      ),
    );
    expect(merged.values).toEqual({
      "grapple.appearance": "light",
      a: "changed",
      b: "2",
      c: "3",
    });
  });
});
