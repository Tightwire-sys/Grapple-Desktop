import { describe, expect, it } from "vitest";
import {
  IMPORT_MAX_FILES,
  IMPORT_MAX_FILE_MB,
  IMPORT_MAX_TOTAL_MB,
} from "./config";
import {
  importDoneText,
  importLimitText,
  importPillText,
  importProgressText,
  importTarget,
  planImport,
} from "./import";
import type { ImportNode } from "./import";

const MB = 1024 * 1024;

function file(name: string, size = 10): ImportNode {
  return { kind: "file", name, size };
}

function folder(name: string, children: ImportNode[]): ImportNode {
  return { kind: "folder", name, children };
}

describe("stage 71: where an import goes", () => {
  it("sends a drop to the folder tile, folder row, or the folder a file sits in", () => {
    expect(importTarget("folder", "Thesis")).toBe("Thesis");
    expect(importTarget("folder", "Thesis/Research")).toBe("Thesis/Research");
    expect(importTarget("file", "Thesis/notes.md")).toBe("Thesis");
    expect(importTarget("file", "Thesis/Research/notes.md")).toBe("Thesis/Research");
  });

  it("sends empty space to the library root or the list's own folder", () => {
    expect(importTarget("empty", "", "")).toBe("");
    expect(importTarget("empty", "", "Thesis")).toBe("Thesis");
  });
});

describe("stage 71: clashes work like Finder", () => {
  it("adds 2, then 3, and never overwrites", () => {
    const plan = planImport(
      [file("notes.md"), folder("Research", [file("draft.md")])],
      "Thesis",
      ["notes.md", "notes 2.md", "Research"],
    );
    expect(plan.topLevel.map((item) => item.name)).toEqual([
      "notes 3.md",
      "Research 2",
    ]);
    expect(plan.files[0]?.path).toBe("Thesis/notes 3.md");
    expect(plan.folders).toEqual(["Thesis/Research 2"]);
    expect(plan.files[1]?.path).toBe("Thesis/Research 2/draft.md");
    expect(plan.limit).toBeNull();
  });

  it("uses 2 for the first clash", () => {
    const plan = planImport([file("notes.md")], "", ["notes.md"]);
    expect(plan.topLevel[0]?.name).toBe("notes 2.md");
    expect(plan.files[0]?.path).toBe("notes 2.md");
    expect(plan.files[0]?.sourcePath).toBe("notes.md");
  });

  it("keeps a folder's name free of an extension suffix", () => {
    const plan = planImport([folder("Research", [])], "Thesis", ["Research", "Research 2"]);
    expect(plan.topLevel[0]?.name).toBe("Research 3");
    expect(plan.folders).toEqual(["Thesis/Research 3"]);
  });
});

describe("stage 71: skipped entries", () => {
  it("skips hidden names, symlinks and other entries, and counts them", () => {
    const tree: ImportNode[] = [
      folder("Research", [
        file("draft.md", 12),
        file(".DS_Store"),
        { kind: "symlink", name: "shortcut" },
        { kind: "other", name: "socket" },
      ]),
      file(".secret"),
      { kind: "symlink", name: "alias" },
    ];
    const plan = planImport(tree, "Thesis", []);
    expect(plan.topLevel.map((item) => item.name)).toEqual(["Research"]);
    expect(plan.folders).toEqual(["Thesis/Research"]);
    expect(plan.files.map((item) => item.path)).toEqual(["Thesis/Research/draft.md"]);
    expect(plan.files[0]?.sourcePath).toBe("Research/draft.md");
    expect(plan.fileCount).toBe(1);
    expect(plan.totalBytes).toBe(12);
    expect(plan.skipped).toBe(5);
  });
});

describe("stage 71: limits", () => {
  it("refuses too many files", () => {
    const children = Array.from({ length: IMPORT_MAX_FILES + 1 }, (_, index) =>
      file(`f${index}.txt`, 1),
    );
    const plan = planImport([folder("Big", children)], "Thesis", []);
    expect(plan.limit).toEqual({ kind: "files", count: IMPORT_MAX_FILES + 1 });
    expect(importLimitText(plan.limit!)).toBe(
      `Too much to copy: ${(IMPORT_MAX_FILES + 1).toLocaleString("en-US")} files (limit ${IMPORT_MAX_FILES.toLocaleString("en-US")})`,
    );
  });

  it("refuses too many total bytes", () => {
    const each = 90 * MB;
    const tree = Array.from({ length: 6 }, (_, index) => file(`part${index}.bin`, each));
    const plan = planImport(tree, "Thesis", []);
    expect(plan.limit).toEqual({ kind: "total", bytes: 6 * each });
    expect(importLimitText(plan.limit!)).toBe(
      `Too much to copy: ${Math.ceil((6 * each) / MB)} MB (limit ${IMPORT_MAX_TOTAL_MB} MB)`,
    );
  });

  it("refuses a single file over the per-file limit", () => {
    const plan = planImport(
      [file("video.mov", IMPORT_MAX_FILE_MB * MB + 1)],
      "Thesis",
      [],
    );
    expect(plan.limit).toEqual({ kind: "file", name: "video.mov" });
    expect(importLimitText(plan.limit!)).toContain("video.mov");
    expect(importLimitText(plan.limit!)).toContain(`${IMPORT_MAX_FILE_MB} MB`);
  });
});

describe("stage 71: count and notice wording", () => {
  it("uses item for one and items for many, and names the library at the root", () => {
    expect(importPillText(1, "Thesis")).toBe("Copy 1 item into Thesis");
    expect(importPillText(3, "Thesis")).toBe("Copy 3 items into Thesis");
    expect(importPillText(1, "")).toBe("Copy 1 item into your library");
    expect(importPillText(3, "")).toBe("Copy 3 items into your library");
  });

  it("writes the progress and done lines", () => {
    expect(importProgressText(24, 120)).toBe("Copying 24 of 120 files…");
    expect(importDoneText(1, "Thesis", 0)).toBe("Added 1 file to Thesis.");
    expect(importDoneText(120, "Thesis", 3)).toBe(
      "Added 120 files to Thesis. Skipped 3 hidden files.",
    );
    expect(importDoneText(2, "", 1)).toBe(
      "Added 2 files to your library. Skipped 1 hidden file.",
    );
  });
});
