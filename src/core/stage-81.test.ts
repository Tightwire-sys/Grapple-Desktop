import { afterEach, describe, expect, it, vi } from "vitest";
import { TOOL_DOWNLOAD_WAIT_MS } from "./config";
import { parseResult } from "./tools/envelope";
import { executeReadTool, prepareWriteTool } from "./tools/execute";
import type { ToolHost } from "./tools/execute";
import { formatSearchResult } from "./tools/search";
import type { SearchFileMatch, ToolSearchResponse } from "./tools/search";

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
    text: `line ${start + index}`,
  }));
}

afterEach(() => {
  vi.useRealTimers();
});

describe("stage 81: tool path normalization", () => {
  it("treats ., ./, docs/, ./docs and an empty path the way the brief says for lists and searches", async () => {
    const listed: string[] = [];
    const searched: string[] = [];
    const h = host({
      list: async (dir) => {
        listed.push(dir);
        return [];
      },
      search: async (_root, path) => {
        searched.push(path);
        return { files: [], filesSearched: 0, totalWords: 0 };
      },
    });
    for (const path of [".", "./", "./docs", "docs/", ""]) {
      const listedOutcome = await executeReadTool("list_files", { path }, "Thesis", h);
      expect(listedOutcome.result.isError).toBe(false);
      const searchOutcome = await executeReadTool(
        "search_files",
        { query: "needle", path },
        "Thesis",
        h,
      );
      expect(searchOutcome.result.isError).toBe(false);
    }
    expect(listed).toEqual(["Thesis", "Thesis", "Thesis/docs", "Thesis/docs", "Thesis"]);
    expect(searched).toEqual(["", "", "docs", "docs", ""]);
  });

  it("keeps refusing traversal and hidden folders for all three tools", async () => {
    const list = vi.fn(async () => []);
    const search = vi.fn(async () => ({ files: [], filesSearched: 0, totalWords: 0 }));
    const read = vi.fn(async () => "text");
    const h = host({ list, search, read });
    for (const path of ["../x", "./../x", ".grapple"]) {
      for (const name of ["list_files", "search_files"] as const) {
        const outcome = await executeReadTool(
          name,
          name === "list_files" ? { path } : { query: "needle", path },
          "Thesis",
          h,
        );
        expect(parseResult(outcome.result.content).code, `${name} ${path}`).toBe(
          "PATH_OUTSIDE",
        );
      }
      const readOutcome = await executeReadTool("read_file", { path }, "Thesis", h);
      expect(parseResult(readOutcome.result.content).code, `read_file ${path}`).toBe(
        "PATH_OUTSIDE",
      );
    }
    expect(list).not.toHaveBeenCalled();
    expect(search).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  it("normalizes ./ and trailing slashes for read_file, but keeps . and ./ and empty as errors", async () => {
    const read = vi.fn(async () => "hello");
    const h = host({ read });
    const folded = await executeReadTool(
      "read_file",
      { path: "./notes.md/" },
      "Thesis",
      h,
    );
    expect(folded.result.isError).toBe(false);
    expect(read).toHaveBeenCalledWith("Thesis/notes.md");

    for (const path of [".", "./", ""]) {
      const outcome = await executeReadTool("read_file", { path }, "Thesis", h);
      expect(parseResult(outcome.result.content).code, path).toBe("PATH_OUTSIDE");
    }
  });

  it("normalizes a linked trailing slash for list_files and search_files", async () => {
    const listed: string[] = [];
    const searched: string[] = [];
    const h = host({
      links: async () => [{ name: "Survey data", mode: "read", exists: true }],
      list: async (dir) => {
        listed.push(dir);
        return [];
      },
      search: async (_root, path) => {
        searched.push(path);
        return { files: [], filesSearched: 0, totalWords: 0 };
      },
    });
    await executeReadTool(
      "list_files",
      { path: "@Survey data/" },
      "Thesis",
      h,
    );
    await executeReadTool(
      "search_files",
      { query: "needle", path: "@Survey data/" },
      "Thesis",
      h,
    );
    expect(listed).toEqual(["@Survey data"]);
    expect(searched).toEqual(["@Survey data"]);
  });
});

describe("stage 81: search results fill 25 lines and say when they cut", () => {
  const HINT = "Narrow it with path or glob, or use read_file to see more of a file.";

  it("shows all 25 lines of one file with 293 matches and the real first number in hits=", () => {
    const response: ToolSearchResponse = {
      files: [
        fileMatch("notes/a.md", {
          matchingLines: 293,
          lines: linesFor("notes/a.md", 25),
        }),
      ],
      filesSearched: 1,
      totalWords: 1000,
    };
    const parsed = parseResult(formatSearchResult(response));
    expect(parsed.status).toBe("truncated");
    expect(parsed.meta).toBe("hits=25/293");
    expect(parsed.headers.hint).toBe(HINT);
    const lines = parsed.payload.split("\n");
    expect(lines.slice(0, 25)).toEqual(
      linesFor("notes/a.md", 25).map((hit) => `notes/a.md:${hit.line}: ${hit.text}`),
    );
    expect(lines.slice(25)).toEqual([
      "",
      "Hits by folder:",
      "notes/  293",
    ]);
  });

  it("shows 25 lines for 30 files with one match each", () => {
    const files = Array.from({ length: 30 }, (_, index) =>
      fileMatch(`notes/f${String(index).padStart(2, "0")}.md`),
    );
    const parsed = parseResult(
      formatSearchResult({ files, filesSearched: 30, totalWords: 300 }),
    );
    expect(parsed.status).toBe("truncated");
    expect(parsed.meta).toBe("hits=25/30");
    expect(parsed.headers.hint).toBe(HINT);
    const lines = parsed.payload.split("\n");
    expect(lines.slice(0, 25)).toHaveLength(25);
    expect(lines).toContain("Hits by folder:");
    expect(lines).toContain("notes/  30");
  });

  it("fills up to 25 from the next best lines in ranked file order, keeping each file together", () => {
    const a = fileMatch("notes/a.md", {
      matchingLines: 20,
      lines: linesFor("notes/a.md", 20),
    });
    const b = fileMatch("refs/b.md", {
      matchingLines: 6,
      lines: linesFor("refs/b.md", 6),
    });
    const parsed = parseResult(
      formatSearchResult({ files: [b, a], filesSearched: 2, totalWords: 100 }),
    );
    expect(parsed.status).toBe("truncated");
    expect(parsed.meta).toBe("hits=25/26");
    expect(parsed.headers.hint).toBe(HINT);
    const lines = parsed.payload.split("\n").slice(0, 25);
    expect(lines.slice(0, 20)).toEqual(
      linesFor("notes/a.md", 20).map((hit) => `notes/a.md:${hit.line}: ${hit.text}`),
    );
    expect(lines.slice(20)).toEqual(
      linesFor("refs/b.md", 5).map((hit) => `refs/b.md:${hit.line}: ${hit.text}`),
    );
  });

  it("adds no hint when every match is shown", () => {
    const parsed = parseResult(
      formatSearchResult({
        files: [fileMatch("notes/a.md")],
        filesSearched: 1,
        totalWords: 5,
      }),
    );
    expect(parsed.status).toBe("ok");
    expect(parsed.headers.hint).toBeUndefined();
  });

  it("writes the cloud note, singular, plural and joined to the other notes", () => {
    const noteOf = (extra: Partial<ToolSearchResponse>) =>
      parseResult(
        formatSearchResult({
          files: [],
          filesSearched: 0,
          totalWords: 0,
          ...extra,
        }),
      ).headers.note;
    expect(noteOf({ cloud: 1 })).toBe(
      "1 item is in iCloud and not on this Mac, so it wasn't searched. Use read_file on it to download it.",
    );
    expect(noteOf({ cloud: 14 })).toBe(
      "14 items are in iCloud and not on this Mac, so they weren't searched. Use read_file on one to download it.",
    );
    expect(
      noteOf({ capped: true, cloud: 2, missedTime: 1, unreadable: 1 }),
    ).toBe(
      "Stopped at 5000 files in a linked folder. 2 items are in iCloud and not on this Mac, so they weren't searched. Use read_file on one to download it. 1 PDF or Word file wasn't read in time. Search again to include it. 1 PDF or Word file couldn't be read.",
    );
  });

  it("adds the cut hint to a legacy hits search and shows 25 lines", () => {
    const hits = Array.from({ length: 40 }, (_, index) => ({
      path: `notes/f${String(index).padStart(2, "0")}.md`,
      line: 1,
      text: "hit",
    }));
    const parsed = parseResult(formatSearchResult({ hits, stopped: false }));
    expect(parsed.status).toBe("truncated");
    expect(parsed.meta).toBe("hits=25/40");
    expect(parsed.headers.hint).toBe(HINT);
    expect(parsed.payload.split("\n").slice(0, 25)).toHaveLength(25);
    expect(parsed.payload.split("\n").slice(25)).toEqual([
      "",
      "Hits by folder:",
      "notes/  40",
    ]);
  });
});

describe("stage 81: tools wait 30 seconds for a download, then return NOT_DOWNLOADED", () => {
  const REASON = "This file is in iCloud and hasn't finished downloading.";
  const HINT = "Try again in a moment, or ask the person to check their internet connection.";

  it("times out read_file after 30 seconds", async () => {
    vi.useFakeTimers();
    const pending = new Promise<string>(() => {});
    const outcome = executeReadTool(
      "read_file",
      { path: "notes/a.md" },
      "Thesis",
      host({ read: () => pending, cloud: async () => true }),
    );
    await vi.advanceTimersByTimeAsync(TOOL_DOWNLOAD_WAIT_MS - 1);
    let settled = false;
    void outcome.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const parsed = parseResult((await outcome).result.content);
    expect(parsed.code).toBe("NOT_DOWNLOADED");
    expect(parsed.reason).toBe(REASON);
    expect(parsed.hint).toBe(HINT);
  });

  it("has no limit for a file already on this Mac", async () => {
    vi.useFakeTimers();
    let resolveRead!: (value: string) => void;
    const read = new Promise<string>((resolve) => {
      resolveRead = resolve;
    });
    const outcome = executeReadTool(
      "read_file",
      { path: "notes/local.md" },
      "Thesis",
      host({ read: () => read, cloud: async () => false }),
    );
    await vi.advanceTimersByTimeAsync(TOOL_DOWNLOAD_WAIT_MS + 1_000);
    let settled = false;
    void outcome.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    resolveRead("local text");
    const done = await outcome;
    expect(done.result.isError).toBe(false);
    expect(done.result.content).toContain("local text");
  });

  it("maps a download failure from Rust and from render_page to NOT_DOWNLOADED", async () => {
    const failed = await executeReadTool(
      "read_file",
      { path: "notes/a.md" },
      "Thesis",
      host({
        read: async () => {
          throw { kind: "download_failed", message: "nope" };
        },
      }),
    );
    const parsed = parseResult(failed.result.content);
    expect(parsed.code).toBe("NOT_DOWNLOADED");
    expect(parsed.reason).toBe(REASON);

    vi.useFakeTimers();
    const rendered = executeReadTool(
      "render_page",
      { path: "paper.pdf", page: 1 },
      "Thesis",
      host({
        renderPage: () => new Promise(() => {}),
        cloud: async () => true,
      }),
    );
    await vi.advanceTimersByTimeAsync(TOOL_DOWNLOAD_WAIT_MS);
    const renderedParsed = parseResult((await rendered).result.content);
    expect(renderedParsed.code).toBe("NOT_DOWNLOADED");
  });

  it("makes edit_file return NOT_DOWNLOADED and change nothing after 30 seconds", async () => {
    vi.useFakeTimers();
    const write = vi.fn(async () => {});
    const pending = prepareWriteTool(
      "edit_file",
      { path: "notes/a.md", old_text: "a", new_text: "b" },
      "Thesis",
      host({
        read: () => new Promise<string>(() => {}),
        write,
        cloud: async () => true,
      }),
    );
    await vi.advanceTimersByTimeAsync(TOOL_DOWNLOAD_WAIT_MS);
    const outcome = await pending;
    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error("expected an error");
    const parsed = parseResult(outcome.result.content);
    expect(parsed.code).toBe("NOT_DOWNLOADED");
    expect(parsed.reason).toBe(REASON);
    expect(parsed.hint).toBe(HINT);
    expect(write).not.toHaveBeenCalled();
  });
});
