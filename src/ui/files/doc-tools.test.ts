// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import JSZip from "jszip";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseResult } from "../../core/tools/envelope";
import { executeReadTool } from "../../core/tools/execute";
import type { ToolHost } from "../../core/tools/execute";
import { libraryReadBytes } from "../../ipc/library";

const pdfMock = vi.hoisted(() => ({ getDocument: vi.fn() }));

vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: { workerPort: null as Worker | null },
  getDocument: pdfMock.getDocument,
}));
vi.mock("../../ipc/library", () => ({
  libraryReadBytes: vi.fn(),
}));

function bufferOf(name: string): ArrayBuffer {
  const buffer = readFileSync(`${process.cwd()}/tests/fixtures/files/${name}`);
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
}

function setupPdf(items: Array<{ str: string; hasEOL?: boolean }[]>): void {
  const pages = items.map((pageItems) => ({
    getTextContent: async () => ({ items: pageItems, styles: {} }),
    getViewport: ({ scale }: { scale: number }) => ({ width: 100 * scale, height: 200 * scale }),
    render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }),
  }));
  const doc = {
    numPages: pages.length,
    getPage: async (number: number) => pages[number - 1],
    destroy: async () => {},
  };
  pdfMock.getDocument.mockReturnValue({ promise: Promise.resolve(doc), destroy: vi.fn() });
}

async function makeDocx(bodyXml: string): Promise<ArrayBuffer> {
  const zip = new JSZip();
  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>${bodyXml}</w:body>
</w:document>`,
  );
  const bytes = await zip.generateAsync({ type: "uint8array" });
  const copy = new Uint8Array(bytes);
  return copy.buffer;
}

beforeEach(() => {
  vi.stubGlobal(
    "Worker",
    class {
      terminate() {}
      postMessage() {}
      addEventListener() {}
      removeEventListener() {}
    },
  );
  vi.mocked(libraryReadBytes).mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("stage 48 Part A: doc-tools", () => {
  it("reads PDF pages with getTextContent and hasEOL newlines", async () => {
    setupPdf([
      [
        { str: "Hello", hasEOL: true },
        { str: "world", hasEOL: false },
      ],
      [{ str: "Page two", hasEOL: true }],
    ]);
    vi.mocked(libraryReadBytes).mockResolvedValue(bufferOf("two-pages.pdf"));
    const { readDocument } = await import("./doc-tools");
    const result = await readDocument("Project/paper.pdf");
    expect(result.pages).toEqual(["Hello\nworld", "Page two\n"]);
    expect(libraryReadBytes).toHaveBeenCalledWith("Project/paper.pdf", 50 * 1024 * 1024);
  });

  it("reads the two-page Word fixture", async () => {
    vi.mocked(libraryReadBytes).mockResolvedValue(bufferOf("two-pages.docx"));
    const { readDocument } = await import("./doc-tools");
    const result = await readDocument("Project/report.docx");
    expect(result.pages).toEqual(["Page one", "Page two"]);
    expect(result.noPageBreaks).toBe(false);
  });

  it("reads table rows, tabs and line breaks, and flags a Word file with no markers", async () => {
    const bytes = await makeDocx(`
      <w:p><w:r><w:t>Intro</w:t><w:tab/><w:t>Here</w:t><w:br/><w:t>Next</w:t></w:r></w:p>
      <w:tbl>
        <w:tr>
          <w:tc><w:p><w:r><w:t>Left</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:t>Right</w:t></w:r></w:p></w:tc>
        </w:tr>
      </w:tbl>
    `);
    vi.mocked(libraryReadBytes).mockResolvedValue(bytes);
    const { readDocument } = await import("./doc-tools");
    const result = await readDocument("Project/table.docx");
    expect(result.pages).toEqual(["Intro\tHere\nNext\nLeft | Right"]);
    expect(result.noPageBreaks).toBe(true);

    const host: ToolHost = {
      project: "Project",
      list: async () => [],
      read: async () => "",
      write: async () => {},
      trash: async () => "",
      undoPut: async () => {},
      undoGet: async () => "",
      permission: async () => "allow",
      readDocument,
    };
    const outcome = await executeReadTool(
      "read_file",
      { path: "table.docx" },
      "Project",
      host,
    );
    const parsed = parseResult(outcome.result.content);
    expect(parsed.payload).toBe(
      "--- page 1 of 1 (Word didn't save page breaks) ---\nIntro\tHere\nNext\nLeft | Right",
    );
  });

  it("splits pages at w:lastRenderedPageBreak", async () => {
    const bytes = await makeDocx(`
      <w:p><w:r><w:t>Before</w:t><w:lastRenderedPageBreak/><w:t>After</w:t></w:r></w:p>
    `);
    vi.mocked(libraryReadBytes).mockResolvedValue(bytes);
    const { readDocument } = await import("./doc-tools");
    const result = await readDocument("Project/breaks.docx");
    expect(result.pages).toEqual(["Before", "After"]);
    expect(result.noPageBreaks).toBe(false);
  });
});
