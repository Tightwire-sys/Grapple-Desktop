// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import App from "./App";
import PromptComposer from "./composer/PromptComposer";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import type { ImportNode } from "../core/import";
import type { LoadedImage, ModelRef } from "../core/types";
import { IMPORT_MAX_FILES } from "../core/config";
import type { NativeDragDropEvent } from "../ipc/drag-drop";
import { getAppInfo } from "../ipc/app";
import { deleteKey, keyStatus } from "../ipc/keys";
import { cancelSend } from "../ipc/send";
import { attachmentPick, attachmentPut, attachmentPutPath } from "../ipc/attachments";
import {
  libraryCreateFolder,
  libraryDesktopRead,
  libraryDesktopWrite,
  libraryImportCopy,
  libraryImportScan,
  libraryLayoutRead,
  libraryLayoutWrite,
  libraryList,
  libraryRead,
  libraryReadBytes,
  libraryRename,
  librarySize,
  libraryRoot,
  libraryTrash,
  libraryTrashDelete,
  libraryTrashEmpty,
  libraryTrashList,
  libraryTrashPurge,
  libraryTrashRestore,
  libraryUntrash,
  libraryWrite,
  memoryRead,
  memoryWrite,
  profilesRead,
  profilesWrite,
  settingsRead,
  settingsWrite,
  undoGet,
  undoPut,
} from "../ipc/library";
import { clearChatFactsCache } from "./files/chat-facts";
import { resetPrefsForTests } from "./prefs";
import { MemoryLibrary } from "./test-utils/memory-library";
import { pressInComposer, typeInComposer } from "./test-utils/composer";
import { streamingAnthropicSend, TEST_LAST_MODEL } from "./test-utils/fake-anthropic";

const nativeDrag = vi.hoisted(() => {
  const listeners = new Set<(event: unknown) => void>();
  return {
    add: (handler: (event: unknown) => void) => {
      listeners.add(handler);
      return Promise.resolve(() => {
        listeners.delete(handler);
      });
    },
    emit: (event: unknown) => {
      for (const listener of [...listeners]) listener(event);
    },
  };
});

vi.mock("../ipc/drag-drop", () => ({
  onNativeDragDrop: (handler: (event: unknown) => void) => nativeDrag.add(handler),
}));
vi.mock("../ipc/app", () => ({ getAppInfo: vi.fn() }));
vi.mock("../ipc/keys", () => ({ keyStatus: vi.fn(), saveKey: vi.fn(), deleteKey: vi.fn() }));
vi.mock("../ipc/send", () => ({ send: vi.fn(), cancelSend: vi.fn() }));
vi.mock("../ipc/attachments", () => ({
  attachmentPick: vi.fn().mockResolvedValue({ files: [], errors: [] }),
  attachmentPut: vi.fn(),
  attachmentPutPath: vi.fn(),
  attachmentGet: vi.fn(),
}));
vi.mock("./files/doc-tools", () => ({
  readDocument: vi.fn(),
  renderPage: vi.fn(),
}));
vi.mock("../ipc/ollama", () => ({
  ollamaShow: vi.fn().mockResolvedValue({ capabilities: [], thinkLevels: [], thinkDefault: null }),
  ollamaModels: vi.fn(),
  invalidateOllamaModels: vi.fn(),
  openOllamaKeys: vi.fn(),
}));
vi.mock("./model-picker/ModelPicker", () => ({
  default: () => <button type="button">model</button>,
}));
vi.mock("../ipc/library", () => ({
  libraryRoot: vi.fn(),
  libraryList: vi.fn(),
  libraryRead: vi.fn(),
  libraryReadBytes: vi.fn(),
  librarySize: vi.fn(),
  libraryWrite: vi.fn(),
  libraryPutBytes: vi.fn(),
  toolWrite: vi.fn(),
  libraryCreateFolder: vi.fn(),
  libraryImportScan: vi.fn(),
  libraryImportCopy: vi.fn(),
  libraryRename: vi.fn(),
  libraryTrash: vi.fn(),
  libraryUntrash: vi.fn(),
  libraryTrashList: vi.fn(),
  libraryTrashRestore: vi.fn(),
  libraryTrashDelete: vi.fn(),
  libraryTrashEmpty: vi.fn(),
  libraryTrashPurge: vi.fn(),
  libraryLayoutRead: vi.fn(),
  libraryLayoutWrite: vi.fn(),
  libraryDesktopRead: vi.fn(),
  libraryDesktopWrite: vi.fn(),
  profilesRead: vi.fn(),
  profilesWrite: vi.fn(),
  profilePickFolder: vi.fn(),
  settingsRead: vi.fn(),
  settingsWrite: vi.fn(),
  memoryRead: vi.fn(),
  memoryWrite: vi.fn(),
  undoPut: vi.fn(),
  undoGet: vi.fn(),
}));

const NOW = "2026-12-01T10:00:00.000Z";
const DEEPSEEK: ModelRef = { provider: "deepseek", id: "deepseek-flash" };

let mem: MemoryLibrary;
let scanTree: ImportNode[];

function fileNode(name: string, size = 10): ImportNode {
  return { kind: "file", name, size };
}

function folderNode(name: string, children: ImportNode[]): ImportNode {
  return { kind: "folder", name, children };
}

function sampleTree(): ImportNode[] {
  return [
    fileNode("notes.md", 7),
    fileNode("data.csv", 21),
    folderNode("Research", [fileNode("draft.md", 7)]),
  ];
}

function emitDrag(payload: NativeDragDropEvent): void {
  act(() => {
    nativeDrag.emit(payload);
  });
}

function pointAt(element: Element) {
  const lookup = vi.fn(() => element);
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: lookup,
  });
  return lookup;
}

function makeDeps(overrides: Partial<ReplyDeps> = {}): ReplyDeps {
  let next = 0;
  return {
    now: () => NOW,
    sleep: async () => {},
    newId: () => `id-${++next}`,
    send: async () => {},
    ...overrides,
  };
}

function renderApp(deps: ReplyDeps = makeDeps()) {
  return render(
    <ReplyDepsProvider deps={deps}>
      <App />
    </ReplyDepsProvider>,
  );
}

async function tick(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function projectTile(): Promise<HTMLElement> {
  return waitFor(() => {
    const tile = document.querySelector<HTMLElement>(
      '.rd-desk .t-icon[data-path="Project"]',
    );
    if (!tile) throw new Error("Project tile is not ready");
    return tile;
  });
}

function homeRow(name: string): Promise<HTMLElement> {
  return waitFor(() => {
    const home = screen.getByTestId("home-view");
    const found = [...home.querySelectorAll<HTMLElement>(".rd-frow")].find((row) =>
      ["", "/"].some(
        (suffix) =>
          row.querySelector(".rd-frow-name > span:last-child")?.textContent === `${name}${suffix}`,
      ),
    );
    if (!found) throw new Error(`No row ${name}`);
    return found;
  });
}

async function dropOnProjectTiles(paths: string[], tree?: ImportNode[]): Promise<void> {
  if (tree !== undefined) scanTree = tree;
  const tile = await projectTile();
  pointAt(tile);
  emitDrag({ type: "enter", paths, position: { x: 100, y: 60 } });
  emitDrag({ type: "over", position: { x: 100, y: 60 } });
  emitDrag({ type: "drop", paths, position: { x: 100, y: 60 } });
}

beforeEach(() => {
  resetPrefsForTests();
  window.localStorage.clear();
  window.localStorage.setItem("grapple.chatNaming.v1", "off");
  window.localStorage.setItem("grapple.lastModel.v1", TEST_LAST_MODEL);
  Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 1 });
  clearChatFactsCache();
  mem = new MemoryLibrary();
  mem.seedFolder("Chats");
  mem.seedFolder("Project");
  mem.desktopText = JSON.stringify({
    version: 1,
    pins: [{ path: "Project", x: 60, y: 60 }],
    boxes: [],
  });
  scanTree = sampleTree();
  vi.mocked(getAppInfo).mockResolvedValue({ name: "Grapple", version: "0.1.0" });
  vi.mocked(keyStatus).mockImplementation(async (provider: string) => provider === "anthropic");
  vi.mocked(deleteKey).mockResolvedValue(undefined);
  vi.mocked(cancelSend).mockResolvedValue(undefined);
  vi.mocked(libraryRoot).mockResolvedValue("/Users/test/Documents/Grapple");
  vi.mocked(libraryList).mockImplementation(async (dir) => mem.listEntries(dir));
  vi.mocked(libraryRead).mockImplementation(async (path) => mem.read(path));
  vi.mocked(libraryReadBytes).mockResolvedValue(new ArrayBuffer(0));
  vi.mocked(librarySize).mockResolvedValue(0);
  vi.mocked(libraryWrite).mockImplementation(async (path, contents) => mem.write(path, contents));
  vi.mocked(libraryCreateFolder).mockImplementation(async (path) => mem.createFolder(path));
  vi.mocked(libraryImportScan).mockImplementation(async () => scanTree);
  vi.mocked(libraryImportCopy).mockImplementation(async (_source, dest) => {
    mem.seedFile(dest, "copied");
  });
  vi.mocked(libraryRename).mockImplementation(async (from, to) => mem.rename(from, to));
  vi.mocked(libraryTrash).mockImplementation(async (path) => mem.trash(path));
  vi.mocked(libraryUntrash).mockImplementation(async (name, to) => mem.untrash(name, to));
  vi.mocked(libraryTrashList).mockImplementation(async () => mem.trashList());
  vi.mocked(libraryTrashRestore).mockImplementation(async (name) => mem.restoreTrash(name));
  vi.mocked(libraryTrashDelete).mockImplementation(async (name) => mem.deleteTrash(name));
  vi.mocked(libraryTrashEmpty).mockImplementation(async () => mem.emptyTrash());
  vi.mocked(libraryTrashPurge).mockResolvedValue(0);
  vi.mocked(libraryLayoutRead).mockImplementation(async () => mem.layoutText);
  vi.mocked(libraryLayoutWrite).mockImplementation(async (contents) => {
    mem.layoutText = contents;
  });
  vi.mocked(libraryDesktopRead).mockImplementation(async () => mem.desktopRead());
  vi.mocked(libraryDesktopWrite).mockImplementation(async (contents) => mem.desktopWrite(contents));
  vi.mocked(memoryRead).mockResolvedValue("");
  vi.mocked(memoryWrite).mockResolvedValue(undefined);
  vi.mocked(undoPut).mockResolvedValue(undefined);
  vi.mocked(undoGet).mockResolvedValue("");
  vi.mocked(profilesRead).mockResolvedValue("");
  vi.mocked(profilesWrite).mockResolvedValue(undefined);
  vi.mocked(settingsRead).mockResolvedValue("");
  vi.mocked(settingsWrite).mockResolvedValue(undefined);
  vi.mocked(attachmentPick).mockResolvedValue({ files: [], errors: [] });
  vi.mocked(attachmentPut).mockResolvedValue({
    sha256: "a".repeat(64),
    bytes: 1,
    mediaType: "text/plain",
    ext: "txt",
  });
  vi.mocked(attachmentPutPath).mockResolvedValue({
    name: "drop.txt",
    base64: btoa("hello\n"),
    sha256: "a".repeat(64),
    bytes: 6,
    mediaType: "text/plain",
    ext: "txt",
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("stage 71: dropping files and folders into the library", () => {
  it("copies a native drop into a Home folder tile and shows the done notice", async () => {
    Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 2 });
    renderApp();
    await screen.findByTestId("home-view");
    const tile = await projectTile();
    const lookup = pointAt(tile);
    const paths = [
      "/Users/me/Drop/notes.md",
      "/Users/me/Drop/data.csv",
      "/Users/me/Drop/Research",
    ];
    emitDrag({ type: "enter", paths, position: { x: 100, y: 60 } });
    expect(lookup).toHaveBeenCalledWith(50, 30);
    emitDrag({ type: "over", position: { x: 100, y: 60 } });
    const pill = document.querySelector(".rd-desk .rd-import-pill");
    expect(pill?.textContent).toBe("Copy 3 items into Project");
    expect(tile.classList.contains("tile-drop")).toBe(true);
    emitDrag({ type: "drop", paths, position: { x: 100, y: 60 } });

    await waitFor(() => expect(vi.mocked(libraryImportScan)).toHaveBeenCalledWith(paths));
    await waitFor(() => expect(vi.mocked(libraryCreateFolder)).toHaveBeenCalledWith("Project/Research"));
    await waitFor(() => expect(vi.mocked(libraryImportCopy)).toHaveBeenCalledTimes(3));
    expect(vi.mocked(libraryImportCopy).mock.calls).toEqual([
      ["/Users/me/Drop/notes.md", "Project/notes.md"],
      ["/Users/me/Drop/data.csv", "Project/data.csv"],
      ["/Users/me/Drop/Research/draft.md", "Project/Research/draft.md"],
    ]);
    const notice = await waitFor(() => {
      const found = screen.getByTestId("home-view").querySelector(".rd-notice");
      if (!found || !found.textContent?.includes("Added 3 files to Project.")) {
        throw new Error("done notice not shown");
      }
      return found as HTMLElement;
    });
    expect(notice.textContent).toContain("Added 3 files to Project.");
    expect(within(notice).getByRole("button", { name: "Undo" })).toBeTruthy();
  });

  it("undoes the import by moving its top-level items to Trash", async () => {
    renderApp();
    await screen.findByTestId("home-view");
    await dropOnProjectTiles([
      "/Users/me/Drop/notes.md",
      "/Users/me/Drop/data.csv",
      "/Users/me/Drop/Research",
    ]);
    const notice = await waitFor(() => {
      const found = screen.getByTestId("home-view").querySelector(".rd-notice");
      if (!found || !found.textContent?.includes("Added 3 files to Project.")) {
        throw new Error("done notice not shown");
      }
      return found as HTMLElement;
    });
    await act(async () => {
      fireEvent.click(within(notice).getByRole("button", { name: "Undo" }));
      await tick();
    });
    await waitFor(() =>
      expect([...mem.trashCalls].sort()).toEqual([
        "Project/Research",
        "Project/data.csv",
        "Project/notes.md",
      ]),
    );
    await waitFor(() => expect(screen.getByTestId("home-view").querySelector(".rd-notice")).toBeNull());
  });

  it("stops partway on a failure, says how many files were added, and undoes them", async () => {
    let calls = 0;
    vi.mocked(libraryImportCopy).mockImplementation(async (_source, dest) => {
      calls += 1;
      if (calls === 2) throw { kind: "internal", message: "Disk full." };
      mem.seedFile(dest, "copied");
    });
    renderApp();
    await screen.findByTestId("home-view");
    await dropOnProjectTiles([
      "/Users/me/Drop/notes.md",
      "/Users/me/Drop/data.csv",
      "/Users/me/Drop/Research",
    ]);
    const notice = await waitFor(() => {
      const found = screen.getByTestId("home-view").querySelector(".rd-notice");
      if (!found || !found.textContent?.includes("Added 1 file to Project.")) {
        throw new Error("partial failure notice not shown");
      }
      return found as HTMLElement;
    });
    expect(notice.textContent).toContain("Disk full.");
    expect(vi.mocked(libraryImportCopy)).toHaveBeenCalledTimes(2);
    await act(async () => {
      fireEvent.click(within(notice).getByRole("button", { name: "Undo" }));
      await tick();
    });
    await waitFor(() =>
      expect([...mem.trashCalls].sort()).toEqual([
        "Project/Research",
        "Project/notes.md",
      ]),
    );
  });

  it("shows data-tone=no over the file limit and writes nothing", async () => {
    scanTree = [
      folderNode(
        "Big",
        Array.from({ length: IMPORT_MAX_FILES + 1 }, (_, index) => fileNode(`f${index}.txt`, 1)),
      ),
    ];
    renderApp();
    await screen.findByTestId("home-view");
    const tile = await projectTile();
    pointAt(tile);
    emitDrag({
      type: "enter",
      paths: ["/Users/me/Drop/Big"],
      position: { x: 100, y: 60 },
    });
    expect(document.querySelector(".rd-import-pill")?.textContent).toBe(
      "Copy 1 item into Project",
    );
    emitDrag({
      type: "drop",
      paths: ["/Users/me/Drop/Big"],
      position: { x: 100, y: 60 },
    });
    const pill = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(".rd-desk .rd-import-pill");
      if (!found || found.getAttribute("data-tone") !== "no") {
        throw new Error("limit pill not shown");
      }
      return found;
    });
    expect(pill.textContent).toBe("Too much to copy: 2,001 files (limit 2,000)");
    expect(vi.mocked(libraryCreateFolder)).not.toHaveBeenCalled();
    expect(vi.mocked(libraryImportCopy)).not.toHaveBeenCalled();
  });

  it("routes a drop on a file-list row into the folder the row sits in", async () => {
    mem.seedFile("Project/notes.md", "hello");
    scanTree = [fileNode("fresh.md", 5)];
    renderApp();
    await screen.findByTestId("home-view");
    await act(async () => {
      fireEvent.doubleClick(await homeRow("Project"));
      await tick();
    });
    const row = await homeRow("notes.md");
    pointAt(row);
    const paths = ["/Users/me/Drop/fresh.md"];
    emitDrag({ type: "enter", paths, position: { x: 10, y: 10 } });
    expect(document.querySelector(".rd-files .rd-import-pill")?.textContent).toBe(
      "Copy 1 item into Project",
    );
    emitDrag({ type: "drop", paths, position: { x: 10, y: 10 } });
    await waitFor(() =>
      expect(vi.mocked(libraryImportCopy)).toHaveBeenCalledWith(
        "/Users/me/Drop/fresh.md",
        "Project/fresh.md",
      ),
    );
    await waitFor(() =>
      expect(screen.getByTestId("home-view").querySelector(".rd-notice")?.textContent).toContain(
        "Added 1 file to Project.",
      ),
    );
  });
});

function ComposerHarness() {
  const [value, setValue] = useState("");
  const [images, setImages] = useState<LoadedImage[]>([]);
  const [files, setFiles] = useState<Parameters<typeof PromptComposer>[0]["files"]>([]);
  return (
    <PromptComposer
      value={value}
      onChange={setValue}
      onSubmit={() => {}}
      placeholder="Message"
      model={DEEPSEEK}
      onModelChange={() => {}}
      onOpenSettings={() => {}}
      attachments={images}
      onAttachmentsChange={setImages}
      files={files}
      onFilesChange={setFiles}
    />
  );
}

describe("stage 71: drops on the prompt box", () => {
  it("shows the overlay over the prompt box and attaches a dropped file", async () => {
    const { container } = render(<ComposerHarness />);
    const composer = container.querySelector(".t-composer") as HTMLElement;
    pointAt(composer);
    vi.mocked(attachmentPutPath).mockResolvedValueOnce({
      name: "drop.txt",
      base64: btoa("hello\n"),
      sha256: "a".repeat(64),
      bytes: 6,
      mediaType: "text/plain",
      ext: "txt",
    });
    const paths = ["/Users/me/Drop/drop.txt"];
    emitDrag({ type: "enter", paths, position: { x: 10, y: 10 } });
    expect(composer.hasAttribute("data-dropping")).toBe(true);
    emitDrag({ type: "over", position: { x: 10, y: 10 } });
    expect(composer.hasAttribute("data-dropping")).toBe(true);
    emitDrag({ type: "drop", paths, position: { x: 10, y: 10 } });
    expect(composer.hasAttribute("data-dropping")).toBe(false);
    await waitFor(() => expect(vi.mocked(attachmentPutPath)).toHaveBeenCalledWith(paths[0]));
    await waitFor(() => expect(container.querySelector(".rd-attach--file")).toBeTruthy());
    expect(vi.mocked(attachmentPut)).not.toHaveBeenCalled();
  });

  it("shows the folder line and attaches nothing for a dropped folder", async () => {
    vi.mocked(attachmentPutPath).mockRejectedValueOnce({
      kind: "bad_attachment",
      message: "Folders go into the project: drop them on the file list.",
    });
    const { container } = render(<ComposerHarness />);
    const composer = container.querySelector(".t-composer") as HTMLElement;
    pointAt(composer);
    const paths = ["/Users/me/Drop/Research"];
    emitDrag({ type: "enter", paths, position: { x: 10, y: 10 } });
    expect(composer.hasAttribute("data-dropping")).toBe(true);
    emitDrag({ type: "drop", paths, position: { x: 10, y: 10 } });
    expect(composer.hasAttribute("data-dropping")).toBe(false);
    const error = await waitFor(() => {
      const found = container.querySelector(".rd-attach-err");
      if (!found) throw new Error("folder error not shown");
      return found;
    });
    expect(error.textContent).toBe(
      "Folders go into the project: drop them on the file list.",
    );
    expect(container.querySelectorAll(".rd-attach")).toHaveLength(0);
    expect(vi.mocked(attachmentPutPath)).toHaveBeenCalledWith(paths[0]);
  });

  it("clears the overlay on leave", async () => {
    const { container } = render(<ComposerHarness />);
    const composer = container.querySelector(".t-composer") as HTMLElement;
    pointAt(composer);
    emitDrag({ type: "enter", paths: ["/Users/me/Drop/drop.txt"], position: { x: 10, y: 10 } });
    expect(composer.hasAttribute("data-dropping")).toBe(true);
    emitDrag({ type: "leave" });
    expect(composer.hasAttribute("data-dropping")).toBe(false);
  });
});

describe("stage 71: clearing the project sidebar selection", () => {
  async function openProjectChat(): Promise<HTMLElement> {
    mem.seedChat("Project/One.grapple.json", "One");
    mem.seedChat("Project/Two.grapple.json", "Two");
    mem.seedChat("Project/Three.grapple.json", "Three");
    renderApp();
    await screen.findByTestId("home-view");
    await act(async () => {
      fireEvent.doubleClick(await homeRow("Project"));
      await tick();
    });
    await act(async () => {
      fireEvent.doubleClick(await homeRow("One"));
      await tick();
    });
    return waitFor(() => {
      const workspace = [...screen.getAllByTestId("workspace")].find(
        (panel) => panel.closest(".tab-panel")?.hasAttribute("hidden") === false,
      );
      if (!workspace) throw new Error("No active workspace");
      return workspace;
    });
  }

  function picked(workspace: HTMLElement): HTMLElement[] {
    return [...workspace.querySelectorAll<HTMLElement>(".rd-dir .rd-row[data-picked]")];
  }

  it("clears picks on empty space, outside the sidebar, and Escape, but not in a menu", async () => {
    const workspace = await openProjectChat();
    const rows = await waitFor(() => {
      const found = [...workspace.querySelectorAll<HTMLElement>(".rd-dir .rd-row[data-tree-path]")];
      if (found.length < 3) throw new Error("Rows not ready");
      return found;
    });
    fireEvent.click(rows[0] as HTMLElement, { shiftKey: true });
    fireEvent.click(rows[1] as HTMLElement, { shiftKey: true });
    await waitFor(() => expect(picked(workspace)).toHaveLength(2));

    const center = workspace.querySelector(".rd-center") as HTMLElement;
    fireEvent.pointerDown(center, { button: 0 });
    await waitFor(() => expect(picked(workspace)).toHaveLength(0));

    fireEvent.click(rows[0] as HTMLElement, { shiftKey: true });
    fireEvent.click(rows[1] as HTMLElement, { shiftKey: true });
    await waitFor(() => expect(picked(workspace)).toHaveLength(2));
    const dir = workspace.querySelector(".rd-dir") as HTMLElement;
    fireEvent.pointerDown(dir, { button: 0, clientX: 4, clientY: 300 });
    await waitFor(() => expect(picked(workspace)).toHaveLength(0));

    fireEvent.click(rows[0] as HTMLElement, { shiftKey: true });
    fireEvent.click(rows[1] as HTMLElement, { shiftKey: true });
    await waitFor(() => expect(picked(workspace)).toHaveLength(2));
    const menu = document.createElement("div");
    menu.className = "context-menu";
    document.body.append(menu);
    fireEvent.pointerDown(menu, { button: 0 });
    expect(picked(workspace)).toHaveLength(2);
    menu.remove();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(picked(workspace)).toHaveLength(0));
  });
});

describe("stage 71: the chat spacer after a short reply", () => {
  it("settles the spacer to zero when the reply finishes", async () => {
    const fake = streamingAnthropicSend({ reply: "Short reply." });
    renderApp(makeDeps({ send: fake.send }));
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    const thread = document.querySelector<HTMLElement>(
      ".tab-panel:not([hidden]) .t-thread",
    ) as HTMLElement;
    const replyBottom = 160;
    const padding = 40;
    const realHeight = replyBottom + padding;
    const spacerHeight = (): number => {
      const element = thread.querySelector<HTMLElement>('[data-testid="thread-spacer"]');
      if (!element) return 0;
      return Number.parseFloat(element.style.height || "0") || 0;
    };
    Object.defineProperty(thread, "scrollHeight", {
      configurable: true,
      get: () => realHeight + spacerHeight(),
    });
    Object.defineProperty(thread, "clientHeight", { configurable: true, get: () => 200 });
    let scrollTop = 0;
    Object.defineProperty(thread, "scrollTop", {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = value;
      },
    });
    const rect = (top: number): DOMRect =>
      ({
        x: 0,
        y: top,
        width: 0,
        height: 0,
        top,
        left: 0,
        right: 0,
        bottom: top,
        toJSON: () => ({}),
      }) as DOMRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.classList.contains("t-thread")) return rect(100);
      if (this.matches('[data-testid="user-message"]')) return rect(500 - thread.scrollTop);
      return rect(0);
    });
    typeInComposer("Short question");
    await act(async () => {
      pressInComposer("Enter");
      await tick();
    });
    await waitFor(() =>
      expect(document.querySelector('[data-testid="reply-text"]')?.textContent).toContain(
        "Short reply.",
      ),
    );
    await waitFor(() => expect(screen.queryByText(/Grappling Claude/)).toBeNull());
    await waitFor(() => expect(spacerHeight()).toBe(0), { timeout: 2000 });
    expect(thread.scrollHeight - thread.clientHeight).toBeLessThanOrEqual(
      replyBottom + padding,
    );
    expect(thread.scrollTop).toBe(Math.max(0, thread.scrollHeight - thread.clientHeight));
  });

  it("never adds a spacer when a chat opens from history", async () => {
    mem.seedChat("Project/History.grapple.json", "History");
    renderApp();
    await screen.findByTestId("home-view");
    await act(async () => {
      fireEvent.doubleClick(await homeRow("Project"));
      await tick();
    });
    await act(async () => {
      fireEvent.doubleClick(await homeRow("History"));
      await tick();
    });
    const thread = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(
        ".tab-panel:not([hidden]) .t-thread",
      );
      if (!found) throw new Error("No thread");
      return found;
    });
    const spacer = thread.querySelector<HTMLElement>('[data-testid="thread-spacer"]');
    expect(Number.parseFloat(spacer?.style.height || "0")).toBe(0);
  });
});
