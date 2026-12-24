import { describe, expect, it } from "vitest";
import { TOOL_READ_MAX_CHARS } from "./config";
import { parseResult } from "./tools/envelope";
import { executeReadTool } from "./tools/execute";
import type { ToolHost } from "./tools/execute";

function host(
  docs: Record<string, { pages: string[]; noPageBreaks?: boolean }>,
  overrides: Partial<ToolHost> = {},
): ToolHost {
  return {
    project: "Thesis",
    list: async () => [],
    read: async () => "",
    write: async () => {},
    trash: async () => "",
    undoPut: async () => {},
    undoGet: async () => "",
    permission: async () => "allow",
    readDocument: async (path) => {
      const doc = docs[path];
      if (!doc) throw new Error("No such file.");
      return doc;
    },
    ...overrides,
  };
}

describe("stage 48 Part A: read_file reads PDF and Word", () => {
  it("returns page-marked text for a PDF with pages=first-last/total meta", async () => {
    const outcome = await executeReadTool(
      "read_file",
      { path: "paper.pdf" },
      "Thesis",
      host({ "Thesis/paper.pdf": { pages: ["First page\nline two", "Second page"] } }),
    );
    expect(outcome.result.isError).toBe(false);
    const parsed = parseResult(outcome.result.content);
    expect(parsed.status).toBe("ok");
    expect(parsed.meta).toBe("pages=1-2/2");
    expect(parsed.payload).toBe(
      [
        "--- page 1 of 2 ---",
        "First page\nline two",
        "--- page 2 of 2 ---",
        "Second page",
      ].join("\n"),
    );
  });

  it("honors start_page and end_page, inclusive, and marks a partial read truncated", async () => {
    const outcome = await executeReadTool(
      "read_file",
      { path: "report.docx", start_page: 2, end_page: 3 },
      "Thesis",
      host({
        "Thesis/report.docx": {
          pages: ["One", "Two", "Three", "Four"],
          noPageBreaks: false,
        },
      }),
    );
    const parsed = parseResult(outcome.result.content);
    expect(parsed.status).toBe("truncated");
    expect(parsed.meta).toBe("pages=2-3/4");
    expect(parsed.payload).toBe(
      "--- page 2 of 4 ---\nTwo\n--- page 3 of 4 ---\nThree",
    );
  });

  it("stops at whole pages when the cap is reached and hints start_page", async () => {
    const big = "x".repeat(Math.floor(TOOL_READ_MAX_CHARS * 0.6));
    const outcome = await executeReadTool(
      "read_file",
      { path: "big.pdf" },
      "Thesis",
      host({ "Thesis/big.pdf": { pages: [big, big, big] } }),
    );
    const parsed = parseResult(outcome.result.content);
    expect(parsed.status).toBe("truncated");
    expect(parsed.meta).toBe("pages=1-1/3");
    expect(parsed.headers.hint).toContain("start_page");
    expect(parsed.payload).toBe(`--- page 1 of 3 ---\n${big}`);
  });

  it("rejects out-of-range page requests with BAD_RANGE", async () => {
    const h = host({ "Thesis/a.pdf": { pages: ["One", "Two"] } });
    for (const input of [
      { path: "a.pdf", start_page: 0 },
      { path: "a.pdf", start_page: 3 },
      { path: "a.pdf", start_page: 2, end_page: 1 },
      { path: "a.pdf", start_page: 1.5 },
    ]) {
      const outcome = await executeReadTool("read_file", input, "Thesis", h);
      expect(parseResult(outcome.result.content).code).toBe("BAD_RANGE");
    }
  });

  it("gives the scanned-PDF hint with and without render_page", async () => {
    const scanned = { "Thesis/scan.pdf": { pages: ["", "  "] } };
    const withRender = await executeReadTool(
      "read_file",
      { path: "scan.pdf" },
      "Thesis",
      host(scanned, {
        renderPage: async () => ({
          mediaType: "image/png",
          base64: "iVBORw0KGgo=",
          width: 10,
          height: 10,
          pages: 2,
        }),
      }),
    );
    const a = parseResult(withRender.result.content);
    expect(a.payload).toBe("");
    expect(a.headers.hint).toBe("This PDF has no text layer. Use render_page to look at a page.");

    const withoutRender = await executeReadTool(
      "read_file",
      { path: "scan.pdf" },
      "Thesis",
      host(scanned),
    );
    const b = parseResult(withoutRender.result.content);
    expect(b.payload).toBe("");
    expect(b.headers.hint).toBe(
      "This PDF has no text layer, and this model can't see images.",
    );
  });

  it("uses the no-page-markers header for a Word file with no breaks", async () => {
    const outcome = await executeReadTool(
      "read_file",
      { path: "plain.docx" },
      "Thesis",
      host({
        "Thesis/plain.docx": { pages: ["Hello\nworld"], noPageBreaks: true },
      }),
    );
    const parsed = parseResult(outcome.result.content);
    expect(parsed.payload).toBe(
      "--- page 1 of 1 (Word didn't save page breaks) ---\nHello\nworld",
    );
  });

  it("still gives NOT_TEXT for .xlsx and hints at the extensions that work", async () => {
    const outcome = await executeReadTool(
      "read_file",
      { path: "sheet.xlsx" },
      "Thesis",
      host({}),
    );
    const parsed = parseResult(outcome.result.content);
    expect(parsed.code).toBe("NOT_TEXT");
    expect(parsed.hint).toContain(".pdf");
    expect(parsed.hint).toContain(".docx");
  });
});
