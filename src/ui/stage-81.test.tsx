// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import App from "./App";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import { serializeChat } from "../core/chat-file";
import type { ChatFile } from "../core/chat-file";
import { TOOL_DOWNLOAD_WAIT_MS } from "../core/config";
import { getAppInfo } from "../ipc/app";
import { deleteKey, keyStatus } from "../ipc/keys";
import { cancelSend } from "../ipc/send";
import { openRouterModels } from "../ipc/openrouter";
import { ollamaModels, ollamaShow } from "../ipc/ollama";
import { attachmentPick } from "../ipc/attachments";
import {
  libraryCloud,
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
  notesList,
  notesRead,
  notesTrash,
  notesWrite,
  profilesRead,
  profilesWrite,
  settingsRead,
  settingsWrite,
  toolWrite,
  undoGet,
  undoPut,
} from "../ipc/library";
import {
  linkCloud,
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
import { clearChatFactsCache, getChatFacts } from "./files/chat-facts";
import { clearThreadSummaryCache, getThreadSummary } from "./files/thread-summary";
import LinkedFilesView from "./workspace/LinkedFilesView";
import { MemoryLibrary } from "./test-utils/memory-library";
import {
  flushPrefs,
  hydratePrefs,
  resetPrefsForTests,
  saveAppearance,
} from "./prefs";
import { TEST_LAST_MODEL } from "./test-utils/fake-anthropic";
import { composerText, typeInComposer } from "./test-utils/composer";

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
  libraryCloud: vi.fn(),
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
  linkCloud: vi.fn(),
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

const NOW = "2026-12-22T10:00:00.000Z";
let mem: MemoryLibrary;
let settingsStore = "";

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flush(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 30; index += 1) await Promise.resolve();
  });
}

function makeChat(title: string, text = "Hi there"): ChatFile {
  return {
    grapple: 2,
    id: `chat-${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
    title,
    createdAt: NOW,
    updatedAt: NOW,
    tools: { files: true },
    threads: [
      {
        id: "main",
        name: "main",
        head: "a1",
        forkedFrom: null,
        model: { provider: "anthropic", id: "claude-opus-5-5" },
        createdAt: NOW,
        updatedAt: NOW,
      },
    ],
    messages: [
      { id: "u1", parentId: null, role: "user", text: "Hello", createdAt: NOW },
      { id: "a1", parentId: "u1", role: "assistant", text, createdAt: NOW, receiptId: "r1" },
    ],
    receipts: {
      r1: {
        id: "r1",
        provider: "anthropic",
        model: "claude-haiku-5-5",
        startedAt: NOW,
        finishedAt: NOW,
        request: { url: "https://api.anthropic.com/v1/messages", headers: {}, body: "{}" },
        response: { stopReason: "end_turn" },
        usage: { inputTokens: 10, outputTokens: 5 },
        cost: { actualCents: 0.1, priceFileDate: "2026-11-03" },
      },
    },
  };
}

function seedChat(path: string, title: string, text?: string): void {
  const slash = path.lastIndexOf("/");
  const dir = slash === -1 ? "" : path.slice(0, slash);
  if (dir.length > 0 && !mem.has(dir)) {
    let current = "";
    for (const part of dir.split("/")) {
      current = current.length === 0 ? part : `${current}/${part}`;
      if (!mem.has(current)) mem.seedFolder(current);
    }
  }
  const serialized = serializeChat(makeChat(title, text));
  if (!serialized.ok) throw new Error("Could not serialize the test chat.");
  mem.seedFile(path, serialized.text);
}

function makeDeps(send: ReplyDeps["send"]): ReplyDeps {
  let next = 0;
  return {
    now: () => NOW,
    sleep: async () => {},
    newId: () => `id-${++next}`,
    send,
  };
}

function renderApp(send: ReplyDeps["send"] = async () => {}) {
  return render(
    <ReplyDepsProvider deps={makeDeps(send)}>
      <App />
    </ReplyDepsProvider>,
  );
}

async function openHomeRow(path: string): Promise<void> {
  const slash = path.lastIndexOf("/");
  if (slash > 0) {
    const parent = path.slice(0, slash);
    if (document.querySelector(`[data-path="${parent}"]`) === null) {
      await openHomeRow(parent);
    }
  }
  await waitFor(() => {
    expect(document.querySelector(`[data-path="${path}"]`)).toBeTruthy();
  });
  const row = document.querySelector<HTMLElement>(`[data-path="${path}"]`)!;
  await act(async () => {
    fireEvent.doubleClick(row);
    await flush();
  });
}

function treeRow(path: string): HTMLElement {
  const row = document.querySelector<HTMLElement>(`[data-tree-path="${path}"]`);
  if (!row) throw new Error(`No tree row ${path}`);
  return row;
}

function docEmpty(): HTMLElement | null {
  return document.querySelector<HTMLElement>(".rd-doc-empty");
}

beforeEach(() => {
  resetPrefsForTests();
  window.localStorage.clear();
  window.localStorage.setItem("grapple.lastModel.v1", TEST_LAST_MODEL);
  window.localStorage.setItem("grapple.chatNaming.v1", "off");
  clearChatFactsCache();
  clearThreadSummaryCache();
  settingsStore = "";
  mem = new MemoryLibrary();
  mem.seedFolder("Chats");
  mem.seedFolder("Project");
  mem.seedFile("Project/about.md", "# Project");
  seedChat("Project/Chat.grapple.json", "Chat", "Hi there");
  mem.desktopText = JSON.stringify({
    version: 1,
    pins: [{ path: "Project", x: 0, y: 0 }],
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
  vi.mocked(libraryRead).mockImplementation(async (path, options) => {
    const optionValue = options as { download?: boolean } | undefined;
    if (optionValue?.download === false && mem.cloud.has(path)) {
      throw { kind: "not_downloaded", message: "This file is in iCloud and not on this Mac." };
    }
    return mem.read(path);
  });
  vi.mocked(libraryReadBytes).mockResolvedValue(new ArrayBuffer(0));
  vi.mocked(libraryPutBytes).mockResolvedValue(undefined);
  vi.mocked(librarySize).mockImplementation(async (path) => {
    try {
      return new TextEncoder().encode(mem.read(path)).length;
    } catch {
      return 0;
    }
  });
  vi.mocked(libraryWrite).mockImplementation(async (path, contents) => {
    mem.write(path, contents);
  });
  vi.mocked(libraryCloud).mockImplementation(async (path) => mem.cloud.has(path));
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
  vi.mocked(notesList).mockResolvedValue([]);
  vi.mocked(notesRead).mockResolvedValue("");
  vi.mocked(notesWrite).mockResolvedValue(undefined);
  vi.mocked(notesTrash).mockResolvedValue("");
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
  vi.mocked(linkCloud).mockResolvedValue(false);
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
});

afterEach(() => {
  cleanup();
  resetPrefsForTests();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("stage 81: cloud marks on rows", () => {
  it("shows the cloud before the row menu in the tree and before a folder's count", async () => {
    mem.seedFile("Project/notes.md", "# Notes");
    mem.cloud.add("Project/notes.md");
    mem.seedFolder("Project/Sub");
    mem.cloud.add("Project/Sub");
    renderApp();
    await openHomeRow("Project/Chat.grapple.json");
    await waitFor(() => expect(document.querySelector('[data-tree-path="Project/notes.md"]')).toBeTruthy());

    const notes = treeRow("Project/notes.md");
    const cloud = notes.querySelector<HTMLElement>(".rd-cloud");
    expect(cloud).not.toBeNull();
    expect(cloud!.getAttribute("role")).toBe("img");
    expect(cloud!.getAttribute("aria-label")).toBe("In iCloud, not on this Mac");
    expect(cloud!.getAttribute("title")).toBe("In iCloud, not on this Mac");
    expect(cloud!.nextElementSibling?.className).toContain("rd-row-more");

    const folder = treeRow("Project/Sub");
    const folderCloud = folder.querySelector<HTMLElement>(".rd-cloud");
    expect(folderCloud).not.toBeNull();
    expect(folderCloud!.nextElementSibling?.className).toContain("rd-row-meta");
  });

  it("shows the cloud in the Home list and in a linked folder view", async () => {
    mem.seedFile("Project/notes.md", "# Notes");
    mem.cloud.add("Project/notes.md");
    renderApp();
    await openHomeRow("Project");
    await waitFor(() => expect(document.querySelector('[data-path="Project/notes.md"]')).toBeTruthy());
    const row = document.querySelector<HTMLElement>('[data-path="Project/notes.md"]')!;
    expect(row.querySelector(".rd-cloud")?.getAttribute("aria-label")).toBe(
      "In iCloud, not on this Mac",
    );

    cleanup();
    vi.mocked(linkList).mockResolvedValue([
      { name: "data.md", kind: "other", modified: 1, cloud: true },
      { name: "Folder", kind: "folder", modified: 1, cloud: true },
    ]);
    render(
      <LinkedFilesView
        project="Project"
        name="Survey data"
        path="@Survey data"
        libraryRev={0}
        onPathChange={() => {}}
        onOpenFile={() => {}}
      />,
    );
    await waitFor(() =>
      expect(document.querySelectorAll(".rd-cloud")).toHaveLength(2),
    );
  });
});

describe("stage 81: opening a cloud file", () => {
  it("shows downloading, the slow note, the failure and opens a late finish", async () => {
    mem.seedFile("Project/notes.md", "# Notes");
    mem.cloud.add("Project/notes.md");
    renderApp();
    await openHomeRow("Project/Chat.grapple.json");
    await waitFor(() => expect(treeRow("Project/notes.md")).toBeTruthy());
    const gate = deferred<string>();
    vi.mocked(libraryRead).mockImplementation(async (path) => {
      if (path === "Project/notes.md") return gate.promise;
      return mem.read(path);
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await act(async () => {
      fireEvent.click(treeRow("Project/notes.md"));
      await flush();
    });
    expect(docEmpty()?.textContent).toContain("Downloading from iCloud");
    expect(docEmpty()?.querySelector(".rd-mic-dots")).not.toBeNull();
    expect(treeRow("Project/notes.md").querySelector(".rd-cloud")?.hasAttribute("data-busy")).toBe(
      true,
    );
    expect(treeRow("Project/notes.md").querySelector(".rd-cloud")?.getAttribute("aria-label")).toBe(
      "Downloading from iCloud",
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(docEmpty()?.textContent).toContain(
      "This is taking a while. You can keep working in other chats and files.",
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(110_000);
    });
    expect(docEmpty()?.textContent).toContain(
      "Couldn’t download this file from iCloud. Check your internet connection.",
    );
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();

    mem.cloud.delete("Project/notes.md");
    vi.useRealTimers();
    await act(async () => {
      gate.resolve("# Notes\n\nHello world");
      await flush();
    });
    await waitFor(() => {
      expect(docEmpty()).toBeNull();
      expect(document.body.textContent).toContain("Hello world");
    });
    expect(treeRow("Project/notes.md").querySelector(".rd-cloud")).toBeNull();
  });

  it("restarts the download when Try again is pressed", async () => {
    mem.seedFile("Project/notes.md", "# Notes");
    mem.cloud.add("Project/notes.md");
    renderApp();
    await openHomeRow("Project/Chat.grapple.json");
    await waitFor(() => expect(treeRow("Project/notes.md")).toBeTruthy());
    const first = deferred<string>();
    const second = deferred<string>();
    let calls = 0;
    vi.mocked(libraryRead).mockImplementation(async (path) => {
      if (path === "Project/notes.md") {
        calls += 1;
        return calls === 1 ? first.promise : second.promise;
      }
      return mem.read(path);
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await act(async () => {
      fireEvent.click(treeRow("Project/notes.md"));
      await flush();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000);
    });
    expect(docEmpty()?.textContent).toContain("Couldn’t download this file from iCloud.");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      await flush();
    });
    expect(docEmpty()?.textContent).toContain("Downloading from iCloud");
    expect(docEmpty()?.textContent).not.toContain("Couldn’t download");
    expect(calls).toBe(2);
    mem.cloud.delete("Project/notes.md");
    vi.useRealTimers();
    await act(async () => {
      second.resolve("# Notes\n\nSecond try");
      await flush();
    });
    await waitFor(() => expect(document.body.textContent).toContain("Second try"));
  });

  it("never flashes the block for a normal file and only clears the cloud after leaving", async () => {
    mem.seedFile("Project/notes.md", "# Notes");
    mem.seedFile("Project/plain.md", "# Plain");
    mem.cloud.add("Project/notes.md");
    renderApp();
    await openHomeRow("Project/Chat.grapple.json");
    await waitFor(() => expect(treeRow("Project/plain.md")).toBeTruthy());
    const notesGate = deferred<string>();
    const plainGate = deferred<string>();
    vi.mocked(libraryRead).mockImplementation(async (path) => {
      if (path === "Project/notes.md") return notesGate.promise;
      if (path === "Project/plain.md") return plainGate.promise;
      return mem.read(path);
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await act(async () => {
      fireEvent.click(treeRow("Project/plain.md"));
      await flush();
    });
    expect(docEmpty()).toBeNull();
    vi.useRealTimers();
    await act(async () => {
      plainGate.resolve("# Plain");
      await flush();
    });
    await waitFor(() => expect(document.body.textContent).toContain("Plain"));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    await act(async () => {
      fireEvent.click(treeRow("Project/notes.md"));
      await flush();
    });
    expect(docEmpty()?.textContent).toContain("Downloading from iCloud");
    await act(async () => {
      fireEvent.click(treeRow("Project/plain.md"));
      await flush();
    });
    mem.cloud.delete("Project/notes.md");
    vi.useRealTimers();
    await act(async () => {
      notesGate.resolve("# Late notes");
      await flush();
    });
    await waitFor(() => {
      expect(treeRow("Project/notes.md").querySelector(".rd-cloud")).toBeNull();
      expect(document.body.textContent).not.toContain("Late notes");
    });
  });
});

describe("stage 81: opening a cloud chat", () => {
  it("shows this chat's download messages and opens on a late finish", async () => {
    seedChat("Project/Cloud.grapple.json", "Cloud", "Cloud reply");
    mem.cloud.add("Project/Cloud.grapple.json");
    renderApp();
    await openHomeRow("Project");
    const gate = deferred<string>();
    vi.mocked(libraryRead).mockImplementation(async (path, options) => {
      const optionValue = options as { download?: boolean } | undefined;
      if (optionValue?.download === false && mem.cloud.has(path)) {
        throw { kind: "not_downloaded", message: "This file is in iCloud and not on this Mac." };
      }
      if (path === "Project/Cloud.grapple.json") return gate.promise;
      return mem.read(path);
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await act(async () => {
      fireEvent.doubleClick(document.querySelector('[data-path="Project/Cloud.grapple.json"]')!);
      await flush();
    });
    expect(docEmpty()?.textContent).toContain("Downloading from iCloud");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000);
    });
    expect(docEmpty()?.textContent).toContain(
      "Couldn’t download this chat from iCloud. Check your internet connection.",
    );
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();

    mem.cloud.delete("Project/Cloud.grapple.json");
    vi.useRealTimers();
    await act(async () => {
      gate.resolve(mem.read("Project/Cloud.grapple.json"));
      await flush();
    });
    await waitFor(() => expect(document.body.textContent).toContain("Cloud reply"));
  });
});

describe("stage 81: totals and thread summaries use no-download reads", () => {
  it("refreshes cached facts and thread summaries after download with the same modified time", async () => {
    seedChat("Project/Cached.grapple.json", "Cached", "Hello");
    const path = "Project/Cached.grapple.json";
    mem.cloud.add(path);
    const first = await getChatFacts(path, 100, true);
    expect(first.total.unknownCount).toBe(1);
    expect(vi.mocked(libraryRead)).toHaveBeenCalledWith(path, { download: false });

    mem.cloud.delete(path);
    const facts = await getChatFacts(path, 100, false);
    expect(facts.total.unknownCount).toBe(0);
    expect(facts.tokens).toBeGreaterThan(0);
    expect(vi.mocked(libraryRead)).toHaveBeenCalledTimes(2);

    clearThreadSummaryCache();
    vi.mocked(libraryRead).mockClear();
    mem.cloud.add(path);
    expect(await getThreadSummary(path, 100, 1, true)).toEqual([]);
    expect(vi.mocked(libraryRead)).toHaveBeenCalledWith(path, { download: false });
    mem.cloud.delete(path);
    expect((await getThreadSummary(path, 100, 1, false)).length).toBeGreaterThan(0);
    expect(vi.mocked(libraryRead)).toHaveBeenCalledTimes(2);
  });
});

describe("stage 81: sending when about.md or memory cannot download", () => {
  it("keeps the message and sends nothing when about.md fails to download", async () => {
    const send = vi.fn(async () => {});
    renderApp(send);
    await openHomeRow("Project/Chat.grapple.json");
    await waitFor(() => expect(document.querySelector('[data-tree-path="Project/Chat.grapple.json"]')).toBeTruthy());
    typeInComposer("Keep this text");
    await flush();
    vi.mocked(libraryRead).mockImplementation(async (path, options) => {
      const optionValue = options as { download?: boolean } | undefined;
      if (path === "Project/about.md" && optionValue?.download !== false) {
        throw { kind: "download_failed", message: "nope" };
      }
      return mem.read(path);
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Throw grapple (send)" }));
      await flush();
    });
    expect(send).not.toHaveBeenCalled();
    expect(screen.getByText(
      "Couldn’t download this folder’s about.md from iCloud. Nothing was sent.",
    )).toBeTruthy();
    expect(composerText()).toBe("Keep this text");
  });

  it("keeps the message and sends nothing when memory fails to download", async () => {
    const send = vi.fn(async () => {});
    renderApp(send);
    await openHomeRow("Project/Chat.grapple.json");
    await waitFor(() => expect(document.querySelector('[data-tree-path="Project/Chat.grapple.json"]')).toBeTruthy());
    typeInComposer("Keep memory text");
    await flush();
    vi.mocked(memoryRead).mockRejectedValue({ kind: "download_failed", message: "nope" });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Throw grapple (send)" }));
      await flush();
    });
    expect(send).not.toHaveBeenCalled();
    expect(screen.getByText(
      "Couldn’t download your memory from iCloud. Nothing was sent.",
    )).toBeTruthy();
    expect(composerText()).toBe("Keep memory text");
  });
});

describe("stage 81: the 30-second tool wait lives in config", () => {
  it("is 30 seconds", () => {
    expect(TOOL_DOWNLOAD_WAIT_MS).toBe(30_000);
  });
});

describe("stage 81 fix: a cloud file that downloads but isn't text", () => {
  it("shows the normal file message and clears the busy cloud", async () => {
    mem.seedFile("Project/bad.md", "# Bad");
    mem.cloud.add("Project/bad.md");
    renderApp();
    await openHomeRow("Project/Chat.grapple.json");
    await waitFor(() => expect(treeRow("Project/bad.md")).toBeTruthy());
    vi.mocked(libraryRead).mockImplementation(async (path) => {
      if (path === "Project/bad.md") {
        mem.cloud.delete("Project/bad.md");
        throw { kind: "internal", message: "That file is not text." };
      }
      return mem.read(path);
    });
    await act(async () => {
      fireEvent.click(treeRow("Project/bad.md"));
      await flush();
    });
    await waitFor(() =>
      expect(docEmpty()?.textContent).toContain("Grapple can't show this kind of file yet."),
    );
    expect(docEmpty()?.textContent).not.toContain("Couldn’t download");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    await waitFor(() => expect(treeRow("Project/bad.md").querySelector(".rd-cloud")).toBeNull());
  });

  it("shows the normal chat message and clears the busy cloud", async () => {
    seedChat("Project/Bad.grapple.json", "Bad", "Hi");
    mem.cloud.add("Project/Bad.grapple.json");
    renderApp();
    await openHomeRow("Project");
    vi.mocked(libraryRead).mockImplementation(async (path) => {
      if (path === "Project/Bad.grapple.json") {
        mem.cloud.delete("Project/Bad.grapple.json");
        throw { kind: "internal", message: "That file is not text." };
      }
      return mem.read(path);
    });
    await act(async () => {
      fireEvent.doubleClick(document.querySelector('[data-path="Project/Bad.grapple.json"]')!);
      await flush();
    });
    await waitFor(() =>
      expect(document.body.textContent).toContain("This chat could not be read."),
    );
    expect(document.body.textContent).not.toContain("Couldn’t download this chat");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });
});

describe("stage 81 fix: failed startup reads keep what was saved", () => {
  it("moves nothing and writes nothing when desktop.json cannot be read at startup", async () => {
    seedChat("Loose.grapple.json", "Loose");
    vi.mocked(libraryDesktopRead).mockRejectedValue({ kind: "download_failed" });
    renderApp();
    await act(async () => {
      await flush();
    });
    await waitFor(() => expect(libraryDesktopRead).toHaveBeenCalled());
    expect(libraryRename).not.toHaveBeenCalled();
    expect(libraryCreateFolder).not.toHaveBeenCalled();
    expect(libraryDesktopWrite).not.toHaveBeenCalled();
    expect(mem.has("Loose.grapple.json")).toBe(true);
  });

  it("keeps saved layout positions and colors when one view changes after a failed read", async () => {
    mem.layoutText = JSON.stringify({
      version: 1,
      folders: {
        Project: {
          view: "list",
          positions: { "Chat.grapple.json": [16, 32] },
          sort: null,
          colors: { Sub: "red" },
        },
      },
    });
    let layoutBack = false;
    vi.mocked(libraryLayoutRead).mockImplementation(async () => {
      if (!layoutBack) throw { kind: "download_failed" };
      return mem.layoutText;
    });
    renderApp();
    await openHomeRow("Project");
    await waitFor(() => expect(screen.getByRole("button", { name: "Icon view" })).toBeTruthy());
    layoutBack = true;
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Icon view" }));
      await flush();
    });
    await waitFor(() => expect(libraryLayoutWrite).toHaveBeenCalled());
    const saved = JSON.parse(mem.layoutText) as {
      folders: Record<
        string,
        {
          view: string;
          positions: Record<string, number[]>;
          colors?: Record<string, string>;
        }
      >;
    };
    expect(saved.folders.Project?.view).toBe("icons");
    expect(saved.folders.Project?.positions["Chat.grapple.json"]).toEqual([16, 32]);
    expect(saved.folders.Project?.colors?.Sub).toBe("red");
  });

  it("writes only the setting the person changes after a failed settings read", async () => {
    hydratePrefs({});
    saveAppearance("light");
    await flushPrefs();
    const written = JSON.parse(settingsStore) as { values: Record<string, string> };
    expect(written.values).toEqual({ "grapple.appearance": "light" });
  });
});

describe("stage 81 fix: sending gives up after 30 seconds only for cloud files", () => {
  it("shows the about.md message and keeps the message after 30 seconds", async () => {
    const send = vi.fn(async () => {});
    renderApp(send);
    await openHomeRow("Project/Chat.grapple.json");
    await waitFor(() =>
      expect(document.querySelector('[data-tree-path="Project/Chat.grapple.json"]')).toBeTruthy(),
    );
    typeInComposer("Keep about text");
    await flush();
    mem.cloud.add("Project/about.md");
    vi.mocked(libraryRead).mockImplementation(async (path, options) => {
      const optionValue = options as { download?: boolean } | undefined;
      if (path === "Project/about.md" && optionValue?.download !== false) {
        return new Promise<string>(() => {});
      }
      return mem.read(path);
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Throw grapple (send)" }));
      await flush();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
      await flush();
    });
    expect(send).not.toHaveBeenCalled();
    expect(
      screen.getByText("Couldn’t download this folder’s about.md from iCloud. Nothing was sent."),
    ).toBeTruthy();
    expect(composerText()).toBe("Keep about text");
  });

  it("shows the memory message and keeps the message after 30 seconds", async () => {
    const send = vi.fn(async () => {});
    renderApp(send);
    await openHomeRow("Project/Chat.grapple.json");
    await waitFor(() =>
      expect(document.querySelector('[data-tree-path="Project/Chat.grapple.json"]')).toBeTruthy(),
    );
    typeInComposer("Keep memory text");
    await flush();
    mem.cloud.add(".grapple/memory.md");
    vi.mocked(memoryRead).mockImplementation(() => new Promise<string>(() => {}));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Throw grapple (send)" }));
      await flush();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
      await flush();
    });
    expect(send).not.toHaveBeenCalled();
    expect(
      screen.getByText("Couldn’t download your memory from iCloud. Nothing was sent."),
    ).toBeTruthy();
    expect(composerText()).toBe("Keep memory text");
  });
});
