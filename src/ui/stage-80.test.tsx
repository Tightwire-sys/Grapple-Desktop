// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import App from "./App";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import { parseResult } from "../core/tools/envelope";
import { executeReadTool } from "../core/tools/execute";
import type { ToolHost } from "../core/tools/execute";
import { getAppInfo } from "../ipc/app";
import { deleteKey, keyStatus } from "../ipc/keys";
import { cancelSend } from "../ipc/send";
import { openRouterModels } from "../ipc/openrouter";
import { ollamaModels, ollamaShow } from "../ipc/ollama";
import { attachmentPick } from "../ipc/attachments";
import {
  libraryCreateFolder,
  libraryDesktopRead,
  libraryDesktopWrite,
  libraryLayoutRead,
  libraryLayoutWrite,
  libraryList,
  libraryPutBytes,
  libraryRead,
  libraryReadBytes,
  libraryRename,
  libraryRoot,
  librarySize,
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
  toolWrite,
  undoGet,
  undoPut,
} from "../ipc/library";
import {
  linkList,
  linkPath,
  linkPickFolder,
  linkPutBytes,
  linkRead,
  linkReadBytes,
  linkSetMode,
  linkShowInFinder,
  linkSize,
  linkTrash,
  linkUnlink,
  linkWrite,
  projectLinks,
} from "../ipc/links";
import { toolSearch } from "../ipc/search";
import { isFullscreen, onResized } from "../ipc/window";
import {
  whisperDownload,
  whisperDownloadCancel,
  whisperModels,
  whisperRemove,
  whisperSetModel,
  whisperTranscribe,
} from "../ipc/voice";
import { clearChatFactsCache } from "./files/chat-facts";
import { MemoryLibrary } from "./test-utils/memory-library";
import { resetPrefsForTests } from "./prefs";
import { TEST_LAST_MODEL } from "./test-utils/fake-anthropic";
import { typeInComposer } from "./test-utils/composer";

const pdfMock = vi.hoisted(() => ({ getDocument: vi.fn() }));

vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: { workerPort: null as Worker | null },
  getDocument: pdfMock.getDocument,
}));
vi.mock("../ipc/app", () => ({ getAppInfo: vi.fn() }));
vi.mock("../ipc/keys", () => ({ keyStatus: vi.fn(), saveKey: vi.fn(), deleteKey: vi.fn() }));
vi.mock("../ipc/send", () => ({ send: vi.fn(), cancelSend: vi.fn() }));
vi.mock("../ipc/voice", () => ({
  whisperModels: vi.fn(),
  whisperDownload: vi.fn(),
  whisperDownloadCancel: vi.fn(),
  whisperRemove: vi.fn(),
  whisperSetModel: vi.fn(),
  whisperTranscribe: vi.fn(),
}));
vi.mock("../ipc/openrouter", () => ({
  openRouterModels: vi.fn(),
  openRouterSignIn: vi.fn(),
  cancelOpenRouterSignIn: vi.fn(),
  openOpenRouterKeys: vi.fn(),
}));
vi.mock("../ipc/ollama", () => ({
  ollamaModels: vi.fn(),
  ollamaShow: vi.fn(),
  invalidateOllamaModels: vi.fn(),
  openOllamaKeys: vi.fn(),
  openOllamaDownload: vi.fn(),
}));
vi.mock("../ipc/attachments", () => ({
  attachmentPick: vi.fn(),
  attachmentPut: vi.fn(),
  attachmentPutPath: vi.fn(),
  attachmentGet: vi.fn(),
}));
vi.mock("../ipc/library", () => ({
  libraryRoot: vi.fn(),
  libraryList: vi.fn(),
  libraryRead: vi.fn(),
  libraryReadBytes: vi.fn(),
  libraryPutBytes: vi.fn(),
  librarySize: vi.fn(),
  libraryWrite: vi.fn(),
  toolWrite: vi.fn(),
  memoryRead: vi.fn(),
  memoryWrite: vi.fn(),
  notesList: vi.fn(),
  notesRead: vi.fn(),
  notesWrite: vi.fn(),
  notesTrash: vi.fn(),
  libraryCreateFolder: vi.fn(),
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
  undoPut: vi.fn(),
  undoGet: vi.fn(),
  libraryImportScan: vi.fn(),
  libraryImportCopy: vi.fn(),
}));
vi.mock("../ipc/links", () => ({
  projectLinks: vi.fn(),
  linkPath: vi.fn(),
  linkPickFolder: vi.fn(),
  linkRelink: vi.fn(),
  linkUnlink: vi.fn(),
  linkSetMode: vi.fn(),
  linkShowInFinder: vi.fn(),
  linkList: vi.fn(),
  linkRead: vi.fn(),
  linkSize: vi.fn(),
  linkReadBytes: vi.fn(),
  linkWrite: vi.fn(),
  linkPutBytes: vi.fn(),
  linkTrash: vi.fn(),
}));
vi.mock("../ipc/search", () => ({ toolSearch: vi.fn() }));
vi.mock("../ipc/window", () => ({ isFullscreen: vi.fn(), onResized: vi.fn() }));
vi.mock("../ipc/export", () => ({
  openLink: vi.fn(),
  fileExport: vi.fn(),
  fileReveal: vi.fn(),
}));
vi.mock("../ipc/documents", () => ({ pdfBuild: vi.fn() }));
vi.mock("./model-picker/ModelPicker", () => ({
  default: () => <button type="button">model</button>,
}));

const V2 = `${process.cwd()}/tests/fixtures/chat-v2-branched.grapple.json`;
const CHAT_PATH = "Chats/Chat.grapple.json";

interface FakeProcessor {
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  onaudioprocess: ((event: { inputBuffer: { getChannelData: () => Float32Array } }) => void) | null;
}

let processors: FakeProcessor[] = [];
let trackStop = vi.fn();
let mem: MemoryLibrary;
let settingsStore = "";

class FakeAudioContext {
  sampleRate = 16000;
  destination = {};
  constructor(options?: AudioContextOptions) {
    this.sampleRate = options?.sampleRate ?? 16000;
  }
  createMediaStreamSource() {
    return { connect: vi.fn(), disconnect: vi.fn() };
  }
  createScriptProcessor() {
    const node: FakeProcessor = { connect: vi.fn(), disconnect: vi.fn(), onaudioprocess: null };
    processors.push(node);
    return node;
  }
  resume() {
    return Promise.resolve();
  }
  close() {
    return Promise.resolve();
  }
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function emitAudio(values: number[]): void {
  const processor = processors[processors.length - 1];
  if (!processor?.onaudioprocess) throw new Error("No audio processor is recording.");
  act(() => {
    processor.onaudioprocess?.({
      inputBuffer: { getChannelData: () => Float32Array.from(values) },
    });
  });
}

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    for (let index = 0; index < 20; index += 1) await Promise.resolve();
  });
}

function activeWorkspace(): HTMLElement {
  const panels = screen.getAllByTestId("workspace");
  const active = panels.find(
    (panel) => panel.closest(".tab-panel")?.hasAttribute("hidden") === false,
  );
  if (!active) throw new Error("No active workspace.");
  return active;
}

function rightPane(): HTMLElement {
  return activeWorkspace().querySelector(".rd-right") as HTMLElement;
}

function paneTab(name: RegExp): HTMLElement {
  const tabs = within(rightPane()).getByRole("tablist", { name: "Right pane" });
  const tab = within(tabs)
    .getAllByRole("tab")
    .find((item) => name.test(item.textContent ?? ""));
  if (!tab) throw new Error(`No right pane tab ${name}`);
  return tab;
}

function threadRing(name: string): HTMLElement {
  const node = [...activeWorkspace().querySelectorAll<HTMLElement>(".rd-tmap-node")].find(
    (item) => item.getAttribute("aria-label") === name,
  );
  if (!node) throw new Error(`No thread ring ${name}`);
  return node;
}

async function fileRow(name: string): Promise<HTMLElement> {
  return waitFor(() => {
    const home = screen.getByTestId("home-view");
    const found = [...home.querySelectorAll(".rd-frow")].find((row) =>
      ["", "/"].some(
        (suffix) =>
          row.querySelector(".rd-frow-name > span:last-child")?.textContent === `${name}${suffix}`,
      ),
    );
    if (!found) throw new Error(`No file row ${name}`);
    return found as HTMLElement;
  });
}

async function openChatFromHome(folder: string, name: string): Promise<void> {
  fireEvent.doubleClick(await fileRow(folder));
  const row = await fileRow(name);
  await act(async () => {
    fireEvent.doubleClick(row);
    await flush();
  });
}

function makeDeps(send: ReplyDeps["send"]): ReplyDeps {
  let next = 0;
  return {
    now: () => "2026-12-22T10:00:00.000Z",
    sleep: async () => {},
    newId: () => `id-${++next}`,
    send,
  };
}

async function startWaitingSend(): Promise<{
  transcription: ReturnType<typeof deferred<string>>;
  send: ReturnType<typeof vi.fn>;
}> {
  const transcription = deferred<string>();
  vi.mocked(whisperTranscribe).mockReturnValue(transcription.promise);
  const send = vi.fn(async () => {});
  render(
    <ReplyDepsProvider deps={makeDeps(send)}>
      <App />
    </ReplyDepsProvider>,
  );
  await openChatFromHome("Chats", "Chat");
  await waitFor(() => expect(screen.getAllByTestId("assistant-message")).toHaveLength(2));
  typeInComposer("");
  await flush();
  fireEvent.click(screen.getByRole("button", { name: "Record voice memo" }));
  await flush();
  expect(screen.getByRole("button", { name: "Stop recording" })).toBeTruthy();
  emitAudio([0.25, 0.25, 0.25, 0.25]);
  fireEvent.click(screen.getByRole("button", { name: "Throw grapple (send)" }));
  await flush();
  expect(trackStop).toHaveBeenCalled();
  expect(document.querySelector(".rd-voice-pill")?.textContent).toContain(
    "Transcribing, then sending",
  );
  return { transcription, send };
}

beforeEach(() => {
  resetPrefsForTests();
  window.localStorage.clear();
  window.localStorage.setItem("grapple.lastModel.v1", TEST_LAST_MODEL);
  window.localStorage.setItem("grapple.chatNaming.v1", "off");
  clearChatFactsCache();
  settingsStore = "";
  processors = [];
  trackStop = vi.fn();
  mem = new MemoryLibrary();
  mem.seedFolder("Chats");
  mem.seedFile(CHAT_PATH, readFileSync(V2, "utf8"));
  mem.desktopText = JSON.stringify({
    version: 1,
    pins: [{ path: "Chats", x: 0, y: 0 }],
    boxes: [],
  });
  vi.mocked(getAppInfo).mockResolvedValue({ name: "Grapple", version: "0.1.0" });
  vi.mocked(keyStatus).mockImplementation(async (provider: string) => provider === "anthropic");
  vi.mocked(deleteKey).mockResolvedValue(undefined);
  vi.mocked(cancelSend).mockResolvedValue(undefined);
  vi.mocked(openRouterModels).mockResolvedValue('{"data":[]}');
  vi.mocked(ollamaModels).mockResolvedValue('{"models":[]}');
  vi.mocked(ollamaShow).mockResolvedValue({ capabilities: [], thinkLevels: [], thinkDefault: null });
  vi.mocked(attachmentPick).mockResolvedValue({ files: [], errors: [] });
  vi.mocked(libraryRoot).mockResolvedValue("/Users/test/Documents/Grapple");
  vi.mocked(libraryList).mockImplementation(async (dir) => mem.listEntries(dir));
  vi.mocked(libraryRead).mockImplementation(async (path) => mem.read(path));
  vi.mocked(libraryReadBytes).mockResolvedValue(new ArrayBuffer(0));
  vi.mocked(libraryPutBytes).mockResolvedValue(undefined);
  vi.mocked(librarySize).mockResolvedValue(0);
  vi.mocked(libraryWrite).mockImplementation(async (path, contents) => {
    mem.write(path, contents);
  });
  vi.mocked(toolWrite).mockResolvedValue(undefined);
  vi.mocked(libraryCreateFolder).mockImplementation(async (path) => mem.createFolder(path));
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
  vi.mocked(profilesRead).mockResolvedValue("");
  vi.mocked(profilesWrite).mockResolvedValue(undefined);
  vi.mocked(settingsRead).mockImplementation(async () => settingsStore);
  vi.mocked(settingsWrite).mockImplementation(async (contents) => {
    settingsStore = contents;
  });
  vi.mocked(undoPut).mockResolvedValue(undefined);
  vi.mocked(undoGet).mockResolvedValue("");
  vi.mocked(projectLinks).mockResolvedValue([
    { name: "Survey data", mode: "read", exists: true },
  ]);
  vi.mocked(linkPath).mockResolvedValue("/Users/test/Survey data");
  vi.mocked(linkList).mockResolvedValue([]);
  vi.mocked(linkRead).mockResolvedValue("");
  vi.mocked(linkSize).mockResolvedValue(0);
  vi.mocked(linkReadBytes).mockResolvedValue(new ArrayBuffer(0));
  vi.mocked(linkWrite).mockResolvedValue(undefined);
  vi.mocked(linkPutBytes).mockResolvedValue(undefined);
  vi.mocked(linkTrash).mockResolvedValue("");
  vi.mocked(linkPickFolder).mockResolvedValue(null);
  vi.mocked(linkSetMode).mockResolvedValue(undefined);
  vi.mocked(linkShowInFinder).mockResolvedValue(undefined);
  vi.mocked(linkUnlink).mockResolvedValue(undefined);
  vi.mocked(toolSearch).mockResolvedValue({ hits: [], stopped: false });
  vi.mocked(isFullscreen).mockResolvedValue(false);
  vi.mocked(onResized).mockResolvedValue(() => {});
  vi.mocked(whisperModels).mockResolvedValue(["base"]);
  vi.mocked(whisperDownload).mockResolvedValue(undefined);
  vi.mocked(whisperDownloadCancel).mockResolvedValue(undefined);
  vi.mocked(whisperRemove).mockResolvedValue(undefined);
  vi.mocked(whisperSetModel).mockResolvedValue(undefined);
  vi.mocked(whisperTranscribe).mockResolvedValue("");
  Object.defineProperty(window, "AudioContext", {
    configurable: true,
    value: FakeAudioContext,
  });
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: vi.fn().mockResolvedValue({
        getTracks: () => [{ stop: trackStop }],
      }),
    },
  });
});

afterEach(() => {
  cleanup();
  resetPrefsForTests();
  vi.useRealTimers();
  Reflect.deleteProperty(window, "AudioContext");
  Reflect.deleteProperty(navigator, "mediaDevices");
  vi.clearAllMocks();
});

describe("stage 80: dictation across branches", () => {
  it("drops a waiting send when the open thread changes and sends nothing", async () => {
    const { transcription, send } = await startWaitingSend();
    fireEvent.click(paneTab(/threads/i));
    fireEvent.click(threadRing("Make it shorter"));
    await flush();
    expect(screen.getByRole("button", { name: "Record voice memo" })).toBeTruthy();
    expect(document.querySelector(".rd-voice-pill")).toBeNull();
    await act(async () => {
      transcription.resolve("Wrong branch.");
      await transcription.promise;
    });
    await flush();
    expect(send).not.toHaveBeenCalled();
  });

  it("drops a waiting send when a new branch draft opens", async () => {
    const { transcription, send } = await startWaitingSend();
    const reply = screen.getAllByTestId("assistant-message")[1]!;
    fireEvent.click(reply.querySelector(".rd-msg-branch") as HTMLElement);
    await flush();
    expect(activeWorkspace().querySelector(".rd-branch-mark")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Record voice memo" })).toBeTruthy();
    await act(async () => {
      transcription.resolve("Wrong draft.");
      await transcription.promise;
    });
    await flush();
    expect(send).not.toHaveBeenCalled();
  });
});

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

describe("stage 80: linked PDF and Word files", () => {
  it("read_file reads a linked PDF and a linked Word file through the link bytes", async () => {
    vi.stubGlobal(
      "Worker",
      class {
        terminate() {}
        postMessage() {}
        addEventListener() {}
        removeEventListener() {}
      },
    );
    setupPdf([
      [
        { str: "Linked", hasEOL: true },
        { str: "PDF", hasEOL: false },
      ],
      [{ str: "Page two", hasEOL: false }],
    ]);
    const docxBuffer = readFileSync(`${process.cwd()}/tests/fixtures/files/two-pages.docx`);
    const docxBytes = docxBuffer.buffer.slice(
      docxBuffer.byteOffset,
      docxBuffer.byteOffset + docxBuffer.byteLength,
    );
    vi.mocked(linkReadBytes).mockImplementation(async (_project, path) => {
      if (path.endsWith(".docx")) return docxBytes;
      return new ArrayBuffer(0);
    });
    vi.mocked(libraryReadBytes).mockRejectedValue(new Error("not a library path"));
    const { readDocument } = await import("./files/doc-tools");
    const links = [{ name: "Survey data", mode: "read" as const, exists: true }];
    const host: ToolHost = {
      project: "Thesis",
      list: async () => [],
      read: async () => "",
      write: async () => {},
      trash: async () => "",
      undoPut: async () => {},
      undoGet: async () => "",
      permission: async () => "allow",
      links: async () => links,
      readDocument: (path) => readDocument(path, undefined, "Thesis"),
    };
    const pdf = await executeReadTool(
      "read_file",
      { path: "@Survey data/two-pages.pdf" },
      "Thesis",
      host,
    );
    const pdfParsed = parseResult(pdf.result.content);
    expect(pdf.result.isError).toBe(false);
    expect(pdfParsed.payload).toBe(
      "--- page 1 of 2 ---\nLinked\nPDF\n--- page 2 of 2 ---\nPage two",
    );
    expect(linkReadBytes).toHaveBeenCalledWith(
      "Thesis",
      "@Survey data/two-pages.pdf",
      50 * 1024 * 1024,
    );

    const docx = await executeReadTool(
      "read_file",
      { path: "@Survey data/two-pages.docx" },
      "Thesis",
      host,
    );
    const docxParsed = parseResult(docx.result.content);
    expect(docx.result.isError).toBe(false);
    expect(docxParsed.payload).toBe(
      "--- page 1 of 2 ---\nPage one\n--- page 2 of 2 ---\nPage two",
    );
    expect(linkReadBytes).toHaveBeenCalledWith(
      "Thesis",
      "@Survey data/two-pages.docx",
      50 * 1024 * 1024,
    );
    expect(libraryReadBytes).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
