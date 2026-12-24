// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import PdfView from "./workspace/PdfView";
import DocxView from "./workspace/DocxView";
import { openLink } from "../ipc/export";

const pdfMock = vi.hoisted(() => {
  const state = {
    annotations: [] as Array<Record<string, unknown>>,
    getDocument: vi.fn(),
  };
  return { state, module: { GlobalWorkerOptions: { workerPort: null }, getDocument: state.getDocument } };
});

const docxMock = vi.hoisted(() => ({
  renderAsync: vi.fn(async (_blob: Blob, body: HTMLElement) => {
    body.replaceChildren();
    const web = document.createElement("a");
    web.href = "https://example.com/word";
    web.textContent = "web";
    const anchor = document.createElement("a");
    anchor.href = "#top";
    anchor.textContent = "anchor";
    body.append(web, anchor);
  }),
}));

vi.mock("pdfjs-dist", () => pdfMock.module);
vi.mock("pdfjs-dist/web/pdf_viewer.css", () => ({}));
vi.mock("docx-preview", () => ({ renderAsync: docxMock.renderAsync }));
vi.mock("../ipc/export", () => ({ openLink: vi.fn(), fileExport: vi.fn(), fileReveal: vi.fn() }));

function fileBuffer(name: string): ArrayBuffer {
  const buffer = readFileSync(`${process.cwd()}/tests/fixtures/files/${name}`);
  const copy = new ArrayBuffer(buffer.byteLength);
  new Uint8Array(copy).set(buffer);
  return copy;
}

beforeEach(() => {
  pdfMock.state.annotations = [];
  vi.stubGlobal(
    "Worker",
    class {
      terminate() {}
      postMessage() {}
      addEventListener() {}
      removeEventListener() {}
    },
  );
  vi.mocked(openLink).mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("stage 52 Part D: links open in the default browser", () => {
  it("draws one link box for a PDF URL annotation and skips an internal link", async () => {
    const annotations = [
      { subtype: "Link", url: "https://example.com/", rect: [10, 20, 110, 40] },
      { subtype: "Link", dest: "page-2", rect: [10, 60, 110, 80] },
    ];
    pdfMock.state.annotations = annotations;
    const page = {
      getViewport: ({ scale }: { scale: number }) => ({
        width: 400 * scale,
        height: 600 * scale,
        convertToViewportPoint: (x: number, y: number) => [x * scale, (600 - y) * scale],
      }),
      getAnnotations: async () => annotations,
      render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }),
      streamTextContent: () => ({}),
      getTextContent: async () => ({ items: [], styles: {} }),
    };
    const doc = {
      numPages: 1,
      getPage: async () => page,
      destroy: async () => {},
    };
    pdfMock.state.getDocument.mockReturnValue({
      promise: Promise.resolve(doc),
      destroy: vi.fn(),
    });

    render(
      <PdfView bytes={fileBuffer("links.pdf")} zoom="fit" onFitPercent={() => {}} />,
    );
    await waitFor(() => expect(document.querySelectorAll(".rd-doc-page")).toHaveLength(1));
    const links = document.querySelectorAll<HTMLAnchorElement>(".rd-doc-link");
    expect(links).toHaveLength(1);
    expect(links[0]!.getAttribute("href")).toBe("https://example.com/");
    fireEvent.click(links[0]!);
    await waitFor(() => expect(vi.mocked(openLink)).toHaveBeenCalledWith("https://example.com/"));
    expect(vi.mocked(openLink)).toHaveBeenCalledTimes(1);
  });

  it("opens a Word web link through openLink and leaves a # anchor alone", async () => {
    render(<DocxView bytes={fileBuffer("two-pages.docx")} zoom="fit" onFitPercent={() => {}} />);
    const web = await waitFor(() => {
      const found = document.querySelector<HTMLAnchorElement>('a[href="https://example.com/word"]');
      if (!found) throw new Error("No web link yet");
      return found;
    });
    const anchor = document.querySelector<HTMLAnchorElement>('a[href="#top"]')!;
    expect(anchor).toBeTruthy();

    fireEvent.click(anchor);
    expect(vi.mocked(openLink)).not.toHaveBeenCalled();

    const event = new MouseEvent("click", { bubbles: true, cancelable: true });
    web.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    await waitFor(() => expect(vi.mocked(openLink)).toHaveBeenCalledWith("https://example.com/word"));
  });
});
