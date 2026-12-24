import { describe, expect, it, vi } from "vitest";
import {
  FILE_DOC_MAX_BYTES,
  TOOL_SEARCH_DOC_MEMORY_BYTES,
  TOOL_SEARCH_DOC_TIME_MS,
  TOOL_SEARCH_FILE_HITS,
  TOOL_SEARCH_LINE_MAX,
  TOOL_SEARCH_MAX_HITS,
  TOOL_SEARCH_PREFIX_MIN,
  TOOL_SEARCH_REGEX_MAX_CHARS,
} from "./config";
import { parseResult } from "./tools/envelope";
import { TOOL_DEFINITIONS } from "./tools/definitions";
import { executeReadTool } from "./tools/execute";
import type { ToolHost } from "./tools/execute";
import { formatSearchResult } from "./tools/search";
import type { SearchFileMatch, ToolSearchResponse } from "./tools/search";
import { searchWithDocuments } from "./tools/search-docs";
import type { SearchDocumentDeps } from "./tools/search-docs";
import { searchNotes } from "./recall";

function host(overrides: Partial<ToolHost> = {}): ToolHost {
  return {
    project: "Thesis",
    list: async () => [],
    read: async () => "",
    write: async () => {},
    trash: async () => "",
    undoPut: async () => {},
    undoGet: async () => "",
    permission: async () => "allow",
    ...overrides,
  };
}

function fileMatch(
  path: string,
  overrides: Partial<SearchFileMatch> = {},
): SearchFileMatch {
  return {
    path,
    length: 10,
    counts: [1],
    hasQuery: false,
    matchingLines: 1,
    lines: [{ path, line: 1, text: "needle" }],
    ...overrides,
  };
}

function linesFor(path: string, count: number, start = 1) {
  return Array.from({ length: count }, (_, index) => ({
    path,
    line: start + index,
    text: `needle ${start + index}`,
  }));
}

describe("stage 80: tool definitions", () => {
  it("describes search_files with the new limits, regex parameter and query text", () => {
    const search = TOOL_DEFINITIONS.find((tool) => tool.name === "search_files")!;
    expect(search.description).toBe(
      `Find lines in the project's text, PDF and Word files. Give a few key words: any of them can match, and the files that fit best come first. Set regex to true to use a regular expression instead, checked one line at a time, with files in path order. Don't use this to read a whole file; use read_file. Returns at most ${TOOL_SEARCH_MAX_HITS} matching lines, each cut to ${TOOL_SEARCH_LINE_MAX} characters, and skips files over 1 MB. PDF and Word files can be up to 50 MB, and their results show a page, such as p3, instead of a line number.`,
    );
    const schema = search.input_schema as {
      properties: Record<string, { type: string; description: string }>;
      required: string[];
    };
    expect(Object.keys(schema.properties)).toEqual(["query", "path", "glob", "regex"]);
    expect(schema.properties.query?.description).toBe(
      "The words to look for, or a regular expression when regex is true; case doesn't matter.",
    );
    expect(schema.properties.regex?.type).toBe("boolean");
    expect(schema.properties.regex?.description).toBe(
      "Set to true to treat query as a regular expression.",
    );
    expect(schema.required).toEqual(["query"]);
  });

  it("keeps the stage 80 limits in config", () => {
    expect(TOOL_SEARCH_REGEX_MAX_CHARS).toBe(1000);
    expect(TOOL_SEARCH_DOC_TIME_MS).toBe(10_000);
    expect(TOOL_SEARCH_DOC_MEMORY_BYTES).toBe(64 * 1024 * 1024);
    expect(TOOL_SEARCH_FILE_HITS).toBe(5);
    expect(TOOL_SEARCH_PREFIX_MIN).toBe(3);
    expect(FILE_DOC_MAX_BYTES).toBe(50 * 1024 * 1024);
  });
});

describe("stage 80: core search arguments and errors", () => {
  it("splits plain queries into unique words and passes them as the fifth argument", async () => {
    const seen: unknown[] = [];
    const h = host({
      search: async (root, path, query, glob, options) => {
        seen.push([root, path, query, glob, options]);
        return { files: [], filesSearched: 0, totalWords: 0 };
      },
    });
    await executeReadTool(
      "search_files",
      { query: "Precalc, precalc and the", path: "notes", glob: "*.md" },
      "Thesis",
      h,
    );
    expect(seen).toEqual([
      [
        "Thesis",
        "notes",
        "Precalc, precalc and the",
        "*.md",
        { regex: false, words: ["precalc"] },
      ],
    ]);

    const extra: Array<{ query: string; regex?: unknown; words?: string[] }> = [];
    const probe = host({
      search: async (_root, _path, query, _glob, options) => {
        extra.push({ query, regex: options?.regex, words: options?.words });
        return { files: [], filesSearched: 0, totalWords: 0 };
      },
    });
    for (const query of ["=>", "the and of"]) {
      await executeReadTool("search_files", { query }, "Thesis", probe);
    }
    await executeReadTool(
      "search_files",
      { query: "\\d+", regex: true },
      "Thesis",
      probe,
    );
    await executeReadTool(
      "search_files",
      { query: "true", regex: "true" },
      "Thesis",
      probe,
    );
    expect(extra).toEqual([
      { query: "=>", regex: false, words: [] },
      { query: "the and of", regex: false, words: [] },
      { query: "\\d+", regex: true, words: [] },
      { query: "true", regex: false, words: ["true"] },
    ]);
  });

  it("refuses a pattern over 1,000 characters before calling search", async () => {
    const search = vi.fn();
    const outcome = await executeReadTool(
      "search_files",
      { query: "a".repeat(1001), regex: true },
      "Thesis",
      host({ search }),
    );
    expect(search).not.toHaveBeenCalled();
    const parsed = parseResult(outcome.result.content);
    expect(parsed.status).toBe("error");
    expect(parsed.code).toBe("BAD_PATTERN");
    expect(parsed.reason).toBe("That pattern isn't valid.");
    expect(parsed.hint).toBe(
      "Lookarounds and backreferences aren't supported. Fix the pattern, or search for plain words.",
    );
  });

  it("maps Rust's bad_pattern error to BAD_PATTERN and keeps NOT_FOUND for other failures", async () => {
    const bad = await executeReadTool(
      "search_files",
      { query: "(?=look)", regex: true },
      "Thesis",
      host({
        search: async () => {
          throw { kind: "bad_pattern", message: "That pattern isn't valid." };
        },
      }),
    );
    const parsed = parseResult(bad.result.content);
    expect(parsed.code).toBe("BAD_PATTERN");
    expect(parsed.reason).toBe("That pattern isn't valid.");
    expect(parsed.hint).toBe(
      "Lookarounds and backreferences aren't supported. Fix the pattern, or search for plain words.",
    );

    const missing = await executeReadTool(
      "search_files",
      { query: "anything" },
      "Thesis",
      host({
        search: async () => {
          throw new Error("nope");
        },
      }),
    );
    const missingParsed = parseResult(missing.result.content);
    expect(missingParsed.code).toBe("NOT_FOUND");
    expect(missingParsed.reason).toBe("That file doesn't exist.");
    expect(missingParsed.hint).toBe("Call list_files to see what's there.");
  });
});

describe("stage 80: word search ranking and formatting", () => {
  it("orders whole-query files first, then rare words above common ones, then path", () => {
    const whole = fileMatch("z-whole.md", {
      hasQuery: true,
      counts: [0],
      lines: [{ path: "z-whole.md", line: 1, text: "whole query" }],
    });
    const common = Array.from({ length: 5 }, (_, index) =>
      fileMatch(`common-${index}.md`, {
        length: 10,
        counts: [1, 0],
        lines: [{ path: `common-${index}.md`, line: 1, text: "common" }],
      }),
    );
    const rare = fileMatch("z-rare.md", {
      length: 10,
      counts: [0, 1],
      lines: [{ path: "z-rare.md", line: 1, text: "rare" }],
    });
    const tieA = fileMatch("a-tie.md", {
      length: 10,
      counts: [0, 1],
      lines: [{ path: "a-tie.md", line: 1, text: "tie" }],
    });
    const tieB = fileMatch("b-tie.md", {
      length: 10,
      counts: [0, 1],
      lines: [{ path: "b-tie.md", line: 1, text: "tie" }],
    });
    const response: ToolSearchResponse = {
      files: [tieB, ...common, rare, tieA, whole],
      filesSearched: 9,
      totalWords: 90,
    };
    const parsed = parseResult(formatSearchResult(response));
    expect(parsed.payload.split("\n").map((line) => line.split(":")[0])).toEqual([
      "z-whole.md",
      "a-tie.md",
      "b-tie.md",
      "z-rare.md",
      "common-0.md",
      "common-1.md",
      "common-2.md",
      "common-3.md",
      "common-4.md",
    ]);
  });

  it("shows a document page instead of a line number", () => {
    const response: ToolSearchResponse = {
      files: [
        fileMatch("paper.pdf", {
          counts: [1],
          lines: [{ path: "paper.pdf", line: 3, text: "the needle" }],
        }),
        fileMatch("notes.docx", {
          counts: [1],
          lines: [{ path: "notes.docx", line: 2, text: "another needle" }],
        }),
      ],
      filesSearched: 2,
      totalWords: 20,
    };
    const parsed = parseResult(formatSearchResult(response));
    expect(parsed.payload).toBe(
      "notes.docx:p2: another needle\npaper.pdf:p3: the needle",
    );
  });

  it("shows all 25 matching lines of one file when they fit", () => {
    const response: ToolSearchResponse = {
      files: [
        fileMatch("notes.md", {
          matchingLines: 25,
          lines: linesFor("notes.md", 25),
        }),
      ],
      filesSearched: 1,
      totalWords: 100,
    };
    const parsed = parseResult(formatSearchResult(response));
    expect(parsed.status).toBe("ok");
    expect(parsed.meta).toBe("hits=25/25");
    expect(parsed.payload.split("\n")).toHaveLength(25);
  });

  it("fills up to 25 lines from the ranked files when there are more than 25 matches", () => {
    const many = fileMatch("notes/a.md", {
      matchingLines: 20,
      lines: linesFor("notes/a.md", 20),
    });
    const some = fileMatch("refs/b.md", {
      matchingLines: 6,
      lines: linesFor("refs/b.md", 6),
    });
    const response: ToolSearchResponse = {
      files: [many, some],
      filesSearched: 2,
      totalWords: 20,
    };
    const parsed = parseResult(formatSearchResult(response));
    expect(parsed.status).toBe("truncated");
    expect(parsed.meta).toBe(`hits=${TOOL_SEARCH_MAX_HITS}/26`);
    const payloadLines = parsed.payload.split("\n");
    const aLines = payloadLines.filter((line) => line.startsWith("notes/a.md:"));
    const bLines = payloadLines.filter((line) => line.startsWith("refs/b.md:"));
    expect(aLines).toHaveLength(20);
    expect(bLines).toHaveLength(5);
    expect(payloadLines.slice(25)).toEqual([
      "",
      "Hits by folder:",
      "notes/  20",
      "refs/  6",
    ]);
  });

  it("uses the 25 lines a file Rust sends when five a file would be fewer than 25", () => {
    const many = fileMatch("notes/a.md", {
      matchingLines: 30,
      lines: linesFor("notes/a.md", 25),
    });
    const parsed = parseResult(
      formatSearchResult({
        files: [many],
        filesSearched: 1,
        totalWords: 30,
      }),
    );
    expect(parsed.status).toBe("truncated");
    expect(parsed.meta).toBe(`hits=${TOOL_SEARCH_MAX_HITS}/30`);
    expect(parsed.payload.split("\n").slice(0, 25)).toHaveLength(25);
  });

  it("writes each missed-document note, singular and plural, joined to the linked-folder note", () => {
    const noteOf = (extra: Partial<ToolSearchResponse>) =>
      parseResult(
        formatSearchResult({
          files: [],
          filesSearched: 0,
          totalWords: 0,
          ...extra,
        }),
      );
    expect(noteOf({ missedTime: 12 }).headers.note).toBe(
      "12 PDF or Word files weren't read in time. Search again to include them.",
    );
    expect(noteOf({ missedTime: 1 }).headers.note).toBe(
      "1 PDF or Word file wasn't read in time. Search again to include it.",
    );
    expect(noteOf({ noText: 3 }).headers.note).toBe(
      "3 PDF or Word files have no text to search.",
    );
    expect(noteOf({ noText: 1 }).headers.note).toBe(
      "1 PDF or Word file has no text to search.",
    );
    expect(noteOf({ unreadable: 1 }).headers.note).toBe(
      "1 PDF or Word file couldn't be read.",
    );
    expect(noteOf({ unreadable: 4 }).headers.note).toBe(
      "4 PDF or Word files couldn't be read.",
    );
    const combined = noteOf({
      capped: true,
      missedTime: 12,
      unreadable: 1,
      noText: 0,
    });
    expect(combined.headers.note).toBe(
      "Stopped at 5000 files in a linked folder. 12 PDF or Word files weren't read in time. Search again to include them. 1 PDF or Word file couldn't be read.",
    );
    expect(noteOf({ missedTime: 0 }).headers.note).toBeUndefined();
    expect(noteOf({ missedTime: 2 }).meta).toBe("hits=0");
  });

  it("keeps the old hits-only formatting and adds document notes to it", () => {
    const legacy = parseResult(
      formatSearchResult({
        hits: [{ path: "notes.md", line: 2, text: "  needle  " }],
        stopped: false,
        noText: 1,
      }),
    );
    expect(legacy.status).toBe("ok");
    expect(legacy.meta).toBe("hits=1/1");
    expect(legacy.headers.note).toBe("1 PDF or Word file has no text to search.");
    expect(legacy.payload).toBe("notes.md:2: needle");
  });
});

describe("stage 80: shared BM25 and recall", () => {
  it("keeps recall's order for the existing notes", () => {
    const notes = [
      {
        slug: "title",
        title: "survey plans",
        keywords: [],
        updated: "2026-12-01",
        body: "unrelated words here and more words to keep the length similar",
      },
      {
        slug: "keyword",
        title: "other plans",
        keywords: ["survey"],
        updated: "2026-12-01",
        body: "unrelated words here and more words to keep the length similar",
      },
      {
        slug: "body",
        title: "other plans",
        keywords: [],
        updated: "2026-12-01",
        body: "unrelated words here and more words survey to keep the length similar",
      },
    ];
    const ranked = searchNotes("survey", notes);
    expect(ranked.map((item) => item.title)).toEqual([
      "survey plans",
      "other plans",
      "other plans",
    ]);
    expect(ranked[0]!.score).toBeGreaterThan(ranked[1]!.score);
    expect(ranked[1]!.score).toBeGreaterThan(ranked[2]!.score);
  });
});

describe("stage 80: reading documents for a search", () => {
  function docDeps(overrides: Partial<SearchDocumentDeps> = {}): SearchDocumentDeps {
    return {
      validatePattern: async () => {},
      pendingDocs: async () => [],
      putDoc: async () => true,
      unreadableDoc: async () => true,
      readDocument: async () => ({ pages: ["needle"] }),
      now: () => 0,
      toolSearch: async () => ({ files: [], filesSearched: 0, totalWords: 0 }),
      ...overrides,
    };
  }

  it("reads pending documents through the library path and stores their pages, then searches", async () => {
    const order: string[] = [];
    const readDocument = vi.fn(async (path: string) => {
      order.push(`read ${path}`);
      return { pages: ["page one needle", "page two"] };
    });
    const putDoc = vi.fn(async () => {
      order.push("put");
      return true;
    });
    const toolSearch = vi.fn(async () => ({
      files: [fileMatch("paper.pdf")],
      filesSearched: 1,
      totalWords: 5,
    }));
    const result = await searchWithDocuments(
      "Thesis",
      "notes",
      "needle",
      "*.pdf",
      { regex: false, words: ["needle"] },
      docDeps({
        pendingDocs: async () => [
          { path: "paper.pdf", size: 100, modified: 200 },
          { path: "@Survey data/form.docx", size: 50, modified: 60 },
        ],
        readDocument,
        putDoc,
        toolSearch,
      }),
    );
    expect(readDocument.mock.calls.map((call) => call[0])).toEqual([
      "Thesis/paper.pdf",
      "@Survey data/form.docx",
    ]);
    expect(putDoc.mock.calls).toEqual([
      ["Thesis", "paper.pdf", 100, 200, ["page one needle", "page two"]],
      [
        "Thesis",
        "@Survey data/form.docx",
        50,
        60,
        ["page one needle", "page two"],
      ],
    ]);
    expect(toolSearch).toHaveBeenCalledWith(
      "Thesis",
      "notes",
      "needle",
      "*.pdf",
      { regex: false, words: ["needle"] },
    );
    expect(result.files).toHaveLength(1);
    expect(order).toEqual([
      "read Thesis/paper.pdf",
      "put",
      "read @Survey data/form.docx",
      "put",
    ]);
  });

  it("records a document it cannot read and does not retry it", async () => {
    const stored = new Map<string, { size: number; modified: number }>();
    const unreadable = new Set<string>();
    const putDoc = vi.fn(
      async (_root: string, path: string, size: number, modified: number) => {
        stored.set(path, { size, modified });
        return true;
      },
    );
    const unreadableDoc = vi.fn(async (_root: string, path: string) => {
      unreadable.add(path);
      return true;
    });
    const readDocument = vi.fn(async (path: string) => {
      if (path.endsWith("bad.pdf")) throw new Error("damaged");
      return { pages: ["needle"] };
    });
    const deps = docDeps({
      pendingDocs: async () =>
        [
          { path: "bad.pdf", size: 1, modified: 2 },
          { path: "good.pdf", size: 3, modified: 4 },
        ].filter((doc) => !stored.has(doc.path) && !unreadable.has(doc.path)),
      readDocument,
      putDoc,
      unreadableDoc,
    });
    await searchWithDocuments("Thesis", "", "needle", undefined, { regex: false, words: ["needle"] }, deps);
    expect(unreadableDoc).toHaveBeenCalledWith("Thesis", "bad.pdf", 1, 2);
    expect(putDoc).toHaveBeenCalledWith("Thesis", "good.pdf", 3, 4, ["needle"]);
    expect(readDocument.mock.calls.map((call) => call[0])).toEqual([
      "Thesis/bad.pdf",
      "Thesis/good.pdf",
    ]);
    readDocument.mockClear();
    await searchWithDocuments("Thesis", "", "needle", undefined, { regex: false, words: ["needle"] }, deps);
    expect(readDocument).not.toHaveBeenCalled();
    expect(unreadableDoc).toHaveBeenCalledTimes(1);
  });

  it("stops starting new documents after 10 seconds and the next search finishes the rest", async () => {
    let clock = 0;
    const stored = new Set<string>();
    const readDocument = vi.fn(async (path: string) => {
      clock += 6000;
      return { pages: [`${path} needle`] };
    });
    const deps = docDeps({
      now: () => clock,
      pendingDocs: async () =>
        ["a.pdf", "b.pdf", "c.pdf"]
          .filter((path) => !stored.has(path))
          .map((path, index) => ({ path, size: index + 1, modified: 10 })),
      readDocument,
      putDoc: async (_root: string, path: string) => {
        stored.add(path);
        return true;
      },
    });
    await searchWithDocuments("Thesis", "", "needle", undefined, { regex: false, words: ["needle"] }, deps);
    expect(readDocument.mock.calls.map((call) => call[0])).toEqual([
      "Thesis/a.pdf",
      "Thesis/b.pdf",
    ]);
    readDocument.mockClear();
    await searchWithDocuments("Thesis", "", "needle", undefined, { regex: false, words: ["needle"] }, deps);
    expect(readDocument.mock.calls.map((call) => call[0])).toEqual([
      "Thesis/c.pdf",
    ]);
  });

  it("refuses an invalid pattern before asking for or reading any document", async () => {
    const pendingDocs = vi.fn(async () => [
      { path: "paper.pdf", size: 1, modified: 2 },
    ]);
    const readDocument = vi.fn();
    await expect(
      searchWithDocuments(
        "Thesis",
        "",
        "(?=a)",
        undefined,
        { regex: true, words: [] },
        docDeps({
          validatePattern: async () => {
            throw { kind: "bad_pattern", message: "That pattern isn't valid." };
          },
          pendingDocs,
          readDocument,
        }),
      ),
    ).rejects.toEqual({ kind: "bad_pattern", message: "That pattern isn't valid." });
    expect(pendingDocs).not.toHaveBeenCalled();
    expect(readDocument).not.toHaveBeenCalled();
  });
});
