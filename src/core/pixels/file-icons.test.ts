import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import type { FileKind } from "../file-kind";
import {
  DESK_FILE_ICON,
  FILE_ICONS,
  FILE_KIND_COLOR,
  FILE_KIND_ICON,
  REDRAW_ICONS,
  fileIconFill,
} from "./file-icons";

const DIR = `${process.cwd()}/docs/prototypes/file-icons`;
const NEW_ICONS = JSON.parse(
  readFileSync(`${DIR}/new-icons.json`, "utf8"),
) as Record<string, { grid: string[]; color: string | null }>;
const REDRAW_JSON = JSON.parse(
  readFileSync(`${DIR}/redraw.json`, "utf8"),
) as Record<string, string[]>;

const KINDS: FileKind[] = [
  "md",
  "text",
  "code",
  "data",
  "doc",
  "pdf",
  "image",
  "audio",
  "web",
  "archive",
  "other",
];

describe("stage 53: ported file kind icons", () => {
  it("matches every new grid character for character and has no extra file icon ids", () => {
    expect(Object.keys(FILE_ICONS).sort()).toEqual(Object.keys(NEW_ICONS).sort());
    for (const [id, entry] of Object.entries(NEW_ICONS)) {
      expect(FILE_ICONS[id as keyof typeof FILE_ICONS], id).toEqual(entry.grid);
    }
  });

  it("matches every redraw grid character for character and has no extras", () => {
    expect(Object.keys(REDRAW_ICONS).sort()).toEqual(Object.keys(REDRAW_JSON).sort());
    for (const [id, grid] of Object.entries(REDRAW_JSON)) {
      expect(REDRAW_ICONS[id as keyof typeof REDRAW_ICONS], id).toEqual(grid);
    }
  });

  it("matches each kind's color in the JSON, and text and other have none", () => {
    for (const kind of KINDS) {
      const expected = NEW_ICONS[`file-${kind}-16`]?.color ?? null;
      expect(FILE_KIND_COLOR[kind], kind).toBe(expected);
    }
    expect(FILE_KIND_COLOR.text).toBeNull();
    expect(FILE_KIND_COLOR.other).toBeNull();
  });

  it("maps every kind to its 16px and 32px icon ids", () => {
    expect(Object.keys(FILE_KIND_ICON).sort()).toEqual([...KINDS].sort());
    expect(Object.keys(DESK_FILE_ICON).sort()).toEqual([...KINDS].sort());
    for (const kind of KINDS) {
      expect(FILE_KIND_ICON[kind]).toBe(`file-${kind}-16`);
      expect(DESK_FILE_ICON[kind]).toBe(`desk-file-${kind}-32`);
    }
  });

  it("builds the channel map for a kind with no hex", () => {
    expect(fileIconFill("md")).toEqual({
      K: "var(--icon-ink)",
      P: "var(--icon-paper)",
      F: "var(--text-faint)",
      S: "var(--px-line)",
      C: "var(--px-accent)",
      c: "color-mix(in srgb, var(--px-accent) 62%, var(--px-ink))",
      L: "var(--band-ink)",
      Y: "var(--px-hook-5)",
    });
    const source = readFileSync(`${process.cwd()}/src/core/pixels/file-icons.ts`, "utf8");
    expect(source.includes("#")).toBe(false);
  });
});
