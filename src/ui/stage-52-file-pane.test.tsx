// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import FilePane from "./workspace/FilePane";
import { WorkspaceContext } from "./workspace/workspace-context";
import type { WorkspaceContextValue } from "./workspace/workspace-context";
import { FILE_SAVE_DEBOUNCE_MS } from "../core/config";
import { HTML_PREVIEW_PREFIX } from "../core/html-preview";
import { MEMORY_FILE_PATH } from "../core/memory";
import {
  libraryRead,
  libraryReadBytes,
  librarySize,
  libraryWrite,
  memoryRead,
  memoryWrite,
} from "../ipc/library";
import { fileExport, fileReveal } from "../ipc/export";

vi.mock("./workspace/PdfView", () => ({ default: () => <div data-testid="pdf-view" /> }));
vi.mock("./workspace/DocxView", () => ({ default: () => <div data-testid="docx-view" /> }));
vi.mock("../ipc/library", () => ({
  libraryRead: vi.fn(),
  libraryReadBytes: vi.fn(),
  librarySize: vi.fn(),
  libraryWrite: vi.fn(),
  memoryRead: vi.fn(),
  memoryWrite: vi.fn(),
}));
vi.mock("../ipc/export", () => ({ fileExport: vi.fn(), fileReveal: vi.fn() }));

const encoder = new TextEncoder();
const texts = new Map<string, string>();
const buffers = new Map<string, ArrayBuffer>();

function seedText(path: string, text: string): void {
  texts.set(path, text);
}

function seedBytes(path: string, bytes: Uint8Array): void {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  buffers.set(path, copy);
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

function editorView(): EditorView {
  const dom = document.querySelector<HTMLElement>(".rd-doc-cm .cm-editor");
  if (!dom) throw new Error("No CodeMirror editor");
  const view = EditorView.findFromDOM(dom);
  if (!view) throw new Error("No editor view");
  return view;
}

function replaceDoc(text: string): void {
  const view = editorView();
  act(() => {
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
  });
}

function exportButton(): HTMLButtonElement {
  const button = document.querySelector<HTMLButtonElement>(".rd-doc-bar .rd-export-btn");
  if (!button) throw new Error("No Export button");
  return button;
}

async function openExportMenu(): Promise<void> {
  fireEvent.click(exportButton());
  await screen.findByRole("menu");
}

function menuLabels(): string[] {
  return screen.queryAllByRole("menuitem").map((item) => item.textContent ?? "");
}

beforeEach(() => {
  texts.clear();
  buffers.clear();
  vi.mocked(librarySize).mockImplementation(async (path) => {
    const text = texts.get(path);
    if (text !== undefined) return encoder.encode(text).length;
    const bytes = buffers.get(path);
    if (bytes !== undefined) return bytes.byteLength;
    throw { kind: "internal", message: "No such file." };
  });
  vi.mocked(libraryRead).mockImplementation(async (path) => {
    const text = texts.get(path);
    if (text === undefined) throw { kind: "internal", message: "No such file." };
    return text;
  });
  vi.mocked(libraryReadBytes).mockImplementation(async (path) => {
    const bytes = buffers.get(path);
    if (!bytes) throw { kind: "internal", message: "No such file." };
    return bytes;
  });
  vi.mocked(libraryWrite).mockImplementation(async (path, contents) => {
    texts.set(path, contents);
  });
  vi.mocked(memoryRead).mockResolvedValue("");
  vi.mocked(memoryWrite).mockResolvedValue(undefined);
  vi.mocked(fileExport).mockResolvedValue(undefined);
  vi.mocked(fileReveal).mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("stage 52: the HTML page view", () => {
  it("opens an .html file on Page in an iframe with the allow-popups sandbox and the prefixed text", async () => {
    const text = "<!doctype html><h1>Formula sheet</h1><a href=\"https://example.com/\">Link</a>";
    seedText("Project/sheet.html", text);
    renderPane("Project/sheet.html");

    const frame = await waitFor(() => {
      const found = document.querySelector<HTMLIFrameElement>(".rd-doc-html-frame");
      if (!found) throw new Error("No page frame");
      return found;
    });
    expect(frame.closest(".rd-doc-html")).toBeTruthy();
    expect(frame.getAttribute("sandbox")).toBe("allow-popups");
    expect(frame.getAttribute("title")).toBe("Page preview of sheet.html");
    expect(frame.getAttribute("srcdoc")).toBe(HTML_PREVIEW_PREFIX + text);

    const seg = screen.getByRole("group", { name: "View" });
    expect(within(seg).getByRole("button", { name: "Page" }).getAttribute("aria-pressed")).toBe("true");
    expect(within(seg).getByRole("button", { name: "Source" }).getAttribute("aria-pressed")).toBe("false");
    expect(document.querySelector(".rd-doc-cm .cm-editor")).toBeNull();
  });

  it("shows CodeMirror in Source, saves an edit, and shows the saved text back on Page", async () => {
    const original = "<h1>Original</h1>";
    const edited = "<h1>Edited</h1><script>document.body." + "inner" + "HTML='x'</script>";
    seedText("Project/sheet.htm", original);
    renderPane("Project/sheet.htm");
    await waitFor(() => expect(document.querySelector(".rd-doc-html-frame")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "Source" }));
    await waitFor(() => expect(document.querySelector(".rd-doc-cm .cm-editor")).toBeTruthy());
    expect(editorView().state.doc.toString()).toBe(original);

    vi.useFakeTimers();
    replaceDoc(edited);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(FILE_SAVE_DEBOUNCE_MS);
      await Promise.resolve();
      await Promise.resolve();
    });
    vi.useRealTimers();
    await waitFor(() => expect(vi.mocked(libraryWrite)).toHaveBeenCalledWith("Project/sheet.htm", edited));
    expect(texts.get("Project/sheet.htm")).toBe(edited);

    fireEvent.click(screen.getByRole("button", { name: "Page" }));
    const frame = await waitFor(() => {
      const found = document.querySelector<HTMLIFrameElement>(".rd-doc-html-frame");
      if (!found) throw new Error("No page frame");
      return found;
    });
    expect(frame.getAttribute("srcdoc")).toBe(HTML_PREVIEW_PREFIX + edited);
  });
});

describe("stage 52: the roomier bar and Export", () => {
  it("shows Export in the bar for every ready file", async () => {
    const files: Array<{ path: string; text?: string; bytes?: Uint8Array }> = [
      { path: "Project/notes.md", text: "# Notes\n" },
      { path: "Project/readme.txt", text: "plain text" },
      { path: "Project/sheet.html", text: "<h1>Sheet</h1>" },
      { path: "Project/paper.pdf", bytes: new Uint8Array([37, 80, 68, 70]) },
      { path: "Project/report.docx", bytes: new Uint8Array([80, 75]) },
      { path: "Project/photo.png", bytes: new Uint8Array([137, 80, 78, 71]) },
    ];
    for (const item of files) {
      if (item.text !== undefined) seedText(item.path, item.text);
      if (item.bytes !== undefined) seedBytes(item.path, item.bytes);
      renderPane(item.path);
      await waitFor(() => expect(document.querySelector(".rd-doc-bar .rd-export-btn")).toBeTruthy());
      const button = exportButton();
      expect(button.textContent, item.path).toBe("Export");
      const htmlPage = item.path.endsWith(".html");
      expect(button.getAttribute("aria-haspopup"), item.path).toBe(htmlPage ? null : "menu");
      if (htmlPage) {
        expect(document.querySelector(".rd-doc-state"), item.path).toBeNull();
      } else {
        expect(document.querySelector(".rd-doc-state")?.textContent, item.path).toBe("Saved");
      }
      cleanup();
    }
  });

  it("hides Export for memory.md and any path under .grapple/", async () => {
    vi.mocked(memoryRead).mockResolvedValue("# Memory\n\n- One fact.\n");
    renderPane(MEMORY_FILE_PATH);
    await waitFor(() => expect(document.querySelector(".rd-doc-state")?.textContent).toBe("Saved"));
    expect(document.querySelector(".rd-export-btn")).toBeNull();
    cleanup();

    seedText(".grapple/other.md", "# Other\n");
    renderPane(".grapple/other.md");
    await waitFor(() => expect(document.querySelector(".rd-doc-state")?.textContent).toBe("Saved"));
    expect(document.querySelector(".rd-export-btn")).toBeNull();
  });

  it("offers Export… and Show in Finder for PDF, Word, an image, Markdown and text files, with no Print item", async () => {
    const files: Array<{ path: string; text?: string; bytes?: Uint8Array }> = [
      { path: "Project/paper.pdf", bytes: new Uint8Array([37, 80, 68, 70]) },
      { path: "Project/report.docx", bytes: new Uint8Array([80, 75]) },
      { path: "Project/photo.png", bytes: new Uint8Array([137, 80, 78, 71]) },
      { path: "Project/notes.md", text: "# Notes\n" },
      { path: "Project/readme.txt", text: "plain text" },
    ];
    for (const item of files) {
      if (item.text !== undefined) seedText(item.path, item.text);
      if (item.bytes !== undefined) seedBytes(item.path, item.bytes);
      renderPane(item.path);
      await waitFor(() => expect(document.querySelector(".rd-doc-bar .rd-export-btn")).toBeTruthy());
      await openExportMenu();
      const labels = menuLabels();
      expect(labels, item.path).toHaveLength(2);
      expect(labels[0]?.startsWith("Export…"), item.path).toBe(true);
      expect(labels[1], item.path).toBe("Show in Finder");
      expect(labels.some((label) => /print/i.test(label)), item.path).toBe(false);
      cleanup();
    }
  });

  it("keeps the Export menu in Source and makes Page's Export a plain button", async () => {
    seedText("Project/sheet.html", "<h1>Sheet</h1>");
    renderPane("Project/sheet.html");
    await waitFor(() => expect(document.querySelector(".rd-doc-bar .rd-export-btn")).toBeTruthy());
    const pageButton = exportButton();
    expect(pageButton.getAttribute("aria-haspopup")).toBeNull();
    expect(document.querySelector(".rd-doc-state")).toBeNull();
    fireEvent.click(pageButton);
    await waitFor(() => expect(vi.mocked(fileExport)).toHaveBeenCalledWith("Project/sheet.html"));

    vi.mocked(fileExport).mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Source" }));
    await waitFor(() => expect(document.querySelector(".rd-doc-state")?.textContent).toBe("Saved"));
    await openExportMenu();
    expect(menuLabels()).toHaveLength(2);
    fireEvent.keyDown(window, { key: "Escape" });
  });

  it("calls the IPC wrappers with the file's path", async () => {
    seedText("Project/notes.md", "# Notes\n");
    renderPane("Project/notes.md");
    await waitFor(() => expect(document.querySelector(".rd-doc-bar .rd-export-btn")).toBeTruthy());

    await openExportMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: /Export/ }));
    await waitFor(() => expect(vi.mocked(fileExport)).toHaveBeenCalledWith("Project/notes.md"));

    await openExportMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Show in Finder" }));
    await waitFor(() => expect(vi.mocked(fileReveal)).toHaveBeenCalledWith("Project/notes.md"));
  });

  it("exports with Shift-Command-E while the file pane has focus", async () => {
    seedText("Project/notes.md", "# Notes\n");
    renderPane("Project/notes.md");
    await waitFor(() => expect(document.querySelector(".rd-doc-bar .rd-export-btn")).toBeTruthy());
    const pane = document.querySelector<HTMLElement>(".rd-doc")!;
    fireEvent.keyDown(pane, { key: "e", metaKey: true, shiftKey: true });
    await waitFor(() => expect(vi.mocked(fileExport)).toHaveBeenCalledWith("Project/notes.md"));
  });
});
