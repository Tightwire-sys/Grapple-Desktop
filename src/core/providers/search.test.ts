import { describe, expect, it } from "vitest";
import {
  TOOL_SEARCH_LINE_MAX,
  TOOL_SEARCH_MAX_HITS,
  TOOL_SEARCH_SCAN_MAX,
} from "../config";
import { formatSearchResult } from "../tools/search";
import { parseResult } from "../tools/envelope";

function hit(path: string, line: number, text: string) {
  return { path, line, text };
}

describe("stage 41: search_files formatting", () => {
  it("formats each hit as path:line: text and keeps small results ok", () => {
    const text = formatSearchResult({
      hits: [
        hit("notes/a.md", 3, "  mention Zotero here  "),
        hit("notes/b.md", 12, "another Zotero line"),
      ],
      stopped: false,
    });
    const parsed = parseResult(text);
    expect(parsed.status).toBe("ok");
    expect(parsed.meta).toBe("hits=2/2");
    expect(parsed.payload).toBe(
      "notes/a.md:3: mention Zotero here\nnotes/b.md:12: another Zotero line",
    );
  });

  it("returns no hits as ok with meta hits=0 and an empty payload", () => {
    const parsed = parseResult(formatSearchResult({ hits: [], stopped: false }));
    expect(parsed.status).toBe("ok");
    expect(parsed.meta).toBe("hits=0");
    expect(parsed.payload).toBe("");
  });

  it("cuts long hit text at the line maximum with an ellipsis", () => {
    const long = "x".repeat(TOOL_SEARCH_LINE_MAX + 20);
    const parsed = parseResult(
      formatSearchResult({ hits: [hit("notes.md", 1, `  ${long}  `)], stopped: false }),
    );
    expect(parsed.payload).toBe(
      `notes.md:1: ${"x".repeat(TOOL_SEARCH_LINE_MAX)}…`,
    );
  });

  it("returns 25 hits, a blank line and folder counts when there are more than 25", () => {
    const hits = [
      ...Array.from({ length: 100 }, (_, index) =>
        hit(`notes/file-${String(index).padStart(3, "0")}.md`, 1, "Zotero"),
      ),
      ...Array.from({ length: 40 }, (_, index) =>
        hit(`refs/file-${String(index).padStart(3, "0")}.md`, 1, "Zotero"),
      ),
    ];
    const total = hits.length;
    expect(total).toBe(140);
    const parsed = parseResult(formatSearchResult({ hits, stopped: false }));
    expect(parsed.status).toBe("truncated");
    expect(parsed.meta).toBe(`hits=${TOOL_SEARCH_MAX_HITS}/${total}`);
    const lines = parsed.payload.split("\n");
    expect(lines.slice(0, 25)).toEqual(
      hits.slice(0, 25).map((item) => `${item.path}:${item.line}: Zotero`),
    );
    expect(lines[25]).toBe("");
    expect(lines[26]).toBe("Hits by folder:");
    expect(lines.slice(27)).toEqual(["notes/  100", "refs/  40"]);
  });

  it("reports 500+/… when Rust stopped early", () => {
    const hits = Array.from({ length: TOOL_SEARCH_SCAN_MAX }, (_, index) =>
      hit(`notes/file-${String(index).padStart(3, "0")}.md`, 1, "hit"),
    );
    const parsed = parseResult(formatSearchResult({ hits, stopped: true }));
    expect(parsed.status).toBe("truncated");
    expect(parsed.meta).toBe("hits=500+/…");
    expect(parsed.payload.split("\n").slice(26, 28)).toEqual(["Hits by folder:", "notes/  500"]);
  });
});
