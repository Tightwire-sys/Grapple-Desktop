// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const pdfMock = vi.hoisted(() => ({ getDocument: vi.fn() }));

vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: { workerPort: null as Worker | null },
  getDocument: pdfMock.getDocument,
}));
vi.mock("../ipc/library", () => ({
  libraryReadBytes: vi.fn(),
}));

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
  pdfMock.getDocument.mockReturnValue({
    promise: Promise.resolve(doc),
    destroy: vi.fn(),
  });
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
  const buffer = readFileSync(`${process.cwd()}/tests/fixtures/files/two-pages.pdf`);
  setupPdf([
    [{ str: "Page one", hasEOL: true }],
    [{ str: "Page two", hasEOL: true }],
  ]);
  expect(buffer.length).toBeGreaterThan(0);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("stage 49: attachment extraction", () => {
  it("extracts the same PDF fixture to the same text twice", async () => {
    const { readDocument } = await import("../ui/files/doc-tools");
    const buffer = readFileSync(`${process.cwd()}/tests/fixtures/files/two-pages.pdf`);
    const bytes = buffer.buffer.slice(
      buffer.byteOffset,
      buffer.byteOffset + buffer.byteLength,
    ) as ArrayBuffer;
    const first = await readDocument(bytes, "pdf");
    const second = await readDocument(bytes, "pdf");
    expect(first.pages).toEqual(["Page one\n", "Page two\n"]);
    expect(second).toEqual(first);
  });
});
