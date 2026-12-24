// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import FilePane from "./workspace/FilePane";
import { WorkspaceContext } from "./workspace/workspace-context";
import type { WorkspaceContextValue } from "./workspace/workspace-context";
import { FILE_DOC_MAX_BYTES, FILE_IMAGE_MAX_BYTES, PANE_FILE_W } from "../core/config";
import {
  libraryRead,
  libraryReadBytes,
  librarySize,
  libraryWrite,
  memoryRead,
  memoryWrite,
} from "../ipc/library";

const pdfMock = vi.hoisted(() => {
  const state = {
    drawCount: 0,
    getDocument: vi.fn(),
  };
  class FakeTextLayer {
    container: HTMLElement;
    constructor(options: { container: HTMLElement }) {
      this.container = options.container;
    }
    async render() {
      const span = document.createElement("span");
      span.textContent = "text";
      this.container.appendChild(span);
    }
    cancel() {}
  }
  return {
    state,
    module: {
      GlobalWorkerOptions: { workerPort: null as Worker | null },
      TextLayer: FakeTextLayer,
      getDocument: state.getDocument,
    },
  };
});

vi.mock("pdfjs-dist", () => pdfMock.module);
vi.mock("pdfjs-dist/web/pdf_viewer.css", () => ({}));
vi.mock("../ipc/library", () => ({
  libraryRead: vi.fn(),
  libraryReadBytes: vi.fn(),
  librarySize: vi.fn(),
  libraryWrite: vi.fn(),
  memoryRead: vi.fn(),
  memoryWrite: vi.fn(),
}));

class FakeIntersectionObserver {
  static instances: FakeIntersectionObserver[] = [];
  callback: IntersectionObserverCallback;
  elements: Element[] = [];
  disconnected = false;
  constructor(callback: IntersectionObserverCallback) {
    this.callback = callback;
    FakeIntersectionObserver.instances.push(this);
  }
  observe(element: Element) {
    this.elements.push(element);
  }
  unobserve(_element: Element) {
    this.elements = [];
  }
  disconnect() {
    this.disconnected = true;
  }
  takeRecords() {
    return [];
  }
  intersectAll() {
    const entries = this.elements
      .filter(() => !this.disconnected)
      .map(
        (target) =>
          ({
            target,
            isIntersecting: true,
            intersectionRatio: 1,
          }) as unknown as IntersectionObserverEntry,
      );
    this.callback(entries, this as unknown as IntersectionObserver);
  }
}

function latestObserver(): FakeIntersectionObserver {
  const active = FakeIntersectionObserver.instances.filter((item) => !item.disconnected);
  const observer = active[active.length - 1];
  if (!observer) throw new Error("No IntersectionObserver");
  return observer;
}

function fileBuffer(name: string): ArrayBuffer {
  const buffer = readFileSync(`${process.cwd()}/tests/fixtures/files/${name}`);
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
}

function renderPane(path: string) {
  const context = {
    libraryRev: 0,
    ops: { bumpLibrary: vi.fn() },
  } as unknown as WorkspaceContextValue;
  return render(
    <WorkspaceContext.Provider value={context}>
      <FilePane path={path} active onClose={() => {}} />
    </WorkspaceContext.Provider>,
  );
}

function setupPdfMock() {
  pdfMock.state.drawCount = 0;
  const pages = [
    { width: 400, height: 600 },
    { width: 400, height: 300 },
  ].map((dim, index) => ({
    getViewport: ({ scale }: { scale: number }) => ({
      width: dim.width * scale,
      height: dim.height * scale,
    }),
    render: () => {
      pdfMock.state.drawCount += 1;
      return { promise: Promise.resolve(), cancel: vi.fn() };
    },
    streamTextContent: () => ({}),
    getTextContent: async () => ({ items: [], styles: {} }),
    index,
  }));
  const doc = {
    numPages: 2,
    getPage: async (number: number) => pages[number - 1]!,
    destroy: async () => {},
  };
  pdfMock.state.getDocument.mockReturnValue({
    promise: Promise.resolve(doc),
    destroy: vi.fn(),
  });
}

beforeEach(() => {
  vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
  FakeIntersectionObserver.instances = [];
  vi.stubGlobal(
    "Worker",
    class {
      terminate() {}
      postMessage() {}
      addEventListener() {}
      removeEventListener() {}
    },
  );
  Object.defineProperty(window, "devicePixelRatio", { value: 2, configurable: true });
  vi.mocked(libraryRead).mockRejectedValue(new Error("not a text file"));
  vi.mocked(libraryWrite).mockResolvedValue(undefined);
  vi.mocked(memoryRead).mockResolvedValue("");
  vi.mocked(memoryWrite).mockResolvedValue(undefined);
  setupPdfMock();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("stage 46 Part A: PDF in the file pane", () => {
  it("sizes two page boxes before drawing, draws at device resolution and has a text layer", async () => {
    vi.mocked(librarySize).mockResolvedValue(850);
    vi.mocked(libraryReadBytes).mockResolvedValue(fileBuffer("two-pages.pdf"));
    renderPane("Project/paper.pdf");

    await waitFor(() => expect(document.querySelectorAll(".rd-doc-page")).toHaveLength(2));
    const pages = [...document.querySelectorAll<HTMLElement>(".rd-doc-page")];
    const fitScale = (PANE_FILE_W - 32) / 400;
    expect(Number.parseFloat(pages[0]!.style.width)).toBeCloseTo(400 * fitScale, 1);
    expect(Number.parseFloat(pages[0]!.style.height)).toBeCloseTo(600 * fitScale, 1);
    expect(Number.parseFloat(pages[1]!.style.height)).toBeCloseTo(300 * fitScale, 1);
    expect(pdfMock.state.drawCount).toBe(0);
    expect(document.querySelectorAll(".rd-doc-page canvas")).toHaveLength(0);
    expect(document.querySelectorAll(".rd-doc-pageno")).toHaveLength(2);
    expect(document.querySelector(".rd-doc-pageno")?.textContent).toBe("1");

    await waitFor(() =>
      expect(FakeIntersectionObserver.instances.some((item) => !item.disconnected)).toBe(true),
    );
    await act(async () => {
      latestObserver().intersectAll();
      await Promise.resolve();
      await Promise.resolve();
    });
    await waitFor(() => expect(pdfMock.state.drawCount).toBeGreaterThanOrEqual(1));
    const canvas = pages[0]!.querySelector("canvas") as HTMLCanvasElement;
    expect(canvas).toBeTruthy();
    expect(canvas.width).toBe(Math.round(400 * fitScale * 2));
    expect(canvas.height).toBe(Math.round(600 * fitScale * 2));
    expect(canvas.style.width).toBe(`${400 * fitScale}px`);
    await waitFor(() =>
      expect(pages[0]!.querySelector(".textLayer span")?.textContent).toBe("text"),
    );
    expect(pdfMock.state.getDocument).toHaveBeenCalledWith(
      expect.objectContaining({
        isEvalSupported: false,
        enableXfa: false,
        useSystemFonts: true,
        useWasm: false,
      }),
    );
  });

  it("starts at Fit and steps through 75, 125, 150, 200 and 50 percent", async () => {
    vi.mocked(librarySize).mockResolvedValue(850);
    vi.mocked(libraryReadBytes).mockResolvedValue(fileBuffer("two-pages.pdf"));
    renderPane("Project/paper.pdf");
    await waitFor(() => expect(document.querySelectorAll(".rd-doc-page")).toHaveLength(2));
    const zoom = () => document.querySelector<HTMLElement>(".rd-doc-zoom")!;
    await waitFor(() => expect(zoom()).toBeTruthy());
    const label = () => zoom().querySelector(".rd-doc-zoom-val")?.textContent;
    expect(label()).toBe("Fit");
    const fitScale = (PANE_FILE_W - 32) / 400;
    const width = () => Number.parseFloat(document.querySelector<HTMLElement>(".rd-doc-page")!.style.width);

    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    expect(label()).toBe("125%");
    expect(width()).toBeCloseTo(400 * 1.25, 2);

    fireEvent.click(screen.getByRole("button", { name: "Zoom out" }));
    expect(label()).toBe("100%");
    fireEvent.click(screen.getByRole("button", { name: "Zoom out" }));
    expect(label()).toBe("75%");
    fireEvent.click(screen.getByRole("button", { name: "Zoom out" }));
    expect(label()).toBe("50%");
    expect((screen.getByRole("button", { name: "Zoom out" }) as HTMLButtonElement).disabled).toBe(true);

    for (const expected of ["75%", "100%", "125%", "150%", "200%"]) {
      fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
      expect(label()).toBe(expected);
    }
    expect((screen.getByRole("button", { name: "Zoom in" }) as HTMLButtonElement).disabled).toBe(true);
    expect(fitScale).toBeGreaterThan(1);
  });

  it("shows the too-large panel without reading an oversized document or image", async () => {
    vi.mocked(librarySize).mockResolvedValue(FILE_DOC_MAX_BYTES + 1);
    const first = renderPane("Project/huge.pdf");
    expect(await screen.findByText("This file is too large to show here.")).toBeTruthy();
    expect(vi.mocked(libraryReadBytes)).not.toHaveBeenCalled();
    first.unmount();

    vi.mocked(librarySize).mockResolvedValue(FILE_IMAGE_MAX_BYTES + 1);
    renderPane("Project/huge.png");
    expect(await screen.findByText("This file is too large to show here.")).toBeTruthy();
    expect(vi.mocked(libraryReadBytes)).not.toHaveBeenCalled();
  });
});

describe("stage 46 Part A: Word in the file pane", () => {
  it("renders the two fixture pages, blocks link clicks and leaves no script", async () => {
    vi.mocked(librarySize).mockResolvedValue(1312);
    vi.mocked(libraryReadBytes).mockResolvedValue(fileBuffer("two-pages.docx"));
    renderPane("Project/report.docx");

    const host = await waitFor(
      () => {
        const found = document.querySelector<HTMLElement>(".rd-doc-docx");
        if (!found) throw new Error("No docx container");
        return found;
      },
      { timeout: 4000 },
    );
    await waitFor(() => expect(host.querySelectorAll("section.docx").length).toBe(2), {
      timeout: 4000,
    });
    expect(host.textContent).toContain("Page one");
    expect(host.textContent).toContain("Page two");
    expect(host.querySelectorAll("script")).toHaveLength(0);

    const link = document.createElement("a");
    link.href = "https://example.com/";
    link.textContent = "link";
    host.appendChild(link);
    const event = new MouseEvent("click", { bubbles: true, cancelable: true });
    link.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });
});

describe("stage 46 Part A: images in the file pane", () => {
  it("renders an image as a data URL and opens the viewer on click", async () => {
    vi.mocked(librarySize).mockResolvedValue(68);
    vi.mocked(libraryReadBytes).mockResolvedValue(fileBuffer("tiny.png"));
    renderPane("Project/tiny.png");
    const img = await waitFor(() => {
      const found = document.querySelector<HTMLImageElement>(".rd-doc-img img");
      if (!found) throw new Error("No image yet");
      return found;
    });
    expect(img.src.startsWith("data:image/png;base64,")).toBe(true);
    const expected = `data:image/png;base64,${Buffer.from(fileBuffer("tiny.png")).toString("base64")}`;
    expect(img.src).toBe(expected);
    fireEvent.click(img);
    expect(await screen.findByRole("dialog", { name: "Image viewer" })).toBeTruthy();
  });
});

describe("stage 47 Part A: section 39", () => {
  it("has the revised section 39 in readout.css", () => {
    const css = readFileSync(`${process.cwd()}/src/ui/styles/readout.css`, "utf8");
    const headRule = /\.t-composer-head \{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(headRule).toContain("align-items: center");
    expect(headRule).toContain("gap: 6px");
    expect(headRule).toContain("min-width: 0");
    expect(headRule).toContain("padding: 4px 8px 4px 10px");
    expect(headRule).toContain("border-bottom: 1px solid var(--border)");
    expect(headRule).toContain("-webkit-user-select: none");
    expect(headRule).toContain("user-select: none");
    expect(css).toContain(".t-composer:focus-within .t-composer-head { display: flex;");
    expect(css).toContain(".t-composer-head .t-rt-tools { flex: 1 1 auto; flex-wrap: wrap; min-width: 0; }");
    expect(css).toContain(".t-composer-head .rd-mic-pct { font: 11px/1 var(--font-mono); color: var(--text-muted); font-variant-numeric: tabular-nums; }");
  });
});
