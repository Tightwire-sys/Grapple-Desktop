// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import App from "./App";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import { SYNC_POLL_MS } from "../core/config";
import { getAppInfo } from "../ipc/app";
import { deleteKey, keyStatus } from "../ipc/keys";
import { cancelSend } from "../ipc/send";
import { attachmentPick } from "../ipc/attachments";
import {
  libraryCreateFolder,
  libraryDesktopRead,
  libraryDesktopWrite,
  libraryLayoutRead,
  libraryLayoutWrite,
  libraryList,
  libraryPoll,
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
  undoGet,
  undoPut,
} from "../ipc/library";
import {
  linkList,
  linkPath,
  linkPickFolder,
  linkRead,
  linkReadBytes,
  linkRelink,
  linkSetMode,
  linkShowInFinder,
  linkSize,
  linkUnlink,
  projectLinks,
} from "../ipc/links";
import { toolSearch } from "../ipc/search";
import { clearChatFactsCache } from "./files/chat-facts";
import { MemoryLibrary } from "./test-utils/memory-library";
import { resetPrefsForTests } from "./prefs";
import { streamingAnthropicSend, TEST_LAST_MODEL } from "./test-utils/fake-anthropic";
import { pressInComposer, typeInComposer } from "./test-utils/composer";

vi.mock("../ipc/app", () => ({ getAppInfo: vi.fn() }));
vi.mock("../ipc/keys", () => ({ keyStatus: vi.fn(), saveKey: vi.fn(), deleteKey: vi.fn() }));
vi.mock("../ipc/send", () => ({ send: vi.fn(), cancelSend: vi.fn() }));
vi.mock("../ipc/attachments", () => ({
  attachmentPick: vi.fn(),
  attachmentPut: vi.fn(),
  attachmentPutPath: vi.fn(),
  attachmentGet: vi.fn(),
}));
vi.mock("../ipc/ollama", () => ({
  ollamaShow: vi.fn().mockResolvedValue({ capabilities: [], thinkLevels: [], thinkDefault: null }),
  ollamaModels: vi.fn().mockResolvedValue([]),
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
  libraryPoll: vi.fn(),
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

const NOW = "2026-12-21T10:00:00.000Z";
const CHAT_PATH = "Project/Chat.grapple.json";
const COPY_NAME = "Chat (conflict 2026-12-21 14.03).grapple.json";
let mem: MemoryLibrary;
let pollChanged: Set<string>;

function chatText(title: string, id = "chat-1", text = "Hello"): string {
  return JSON.stringify({
    grapple: 2,
    id,
    title,
    createdAt: NOW,
    updatedAt: NOW,
    threads: [
      {
        id: "main",
        name: "main",
        head: "m2",
        forkedFrom: null,
        model: { provider: "anthropic", id: "claude-opus-5-5" },
        createdAt: NOW,
        updatedAt: NOW,
      },
    ],
    messages: [
      { id: "m1", parentId: null, role: "user", text, createdAt: NOW },
      {
        id: "m2",
        parentId: "m1",
        role: "assistant",
        text: "Reply",
        createdAt: NOW,
        receiptId: "r1",
      },
    ],
    receipts: {
      r1: {
        id: "r1",
        provider: "anthropic",
        model: "claude-opus-5-5",
        startedAt: NOW,
        finishedAt: NOW,
        request: { url: "https://api.anthropic.com/v1/messages", headers: {}, body: "{}" },
        response: { stopReason: "end_turn" },
        usage: { inputTokens: 5, outputTokens: 2 },
        cost: { actualCents: 0.1, priceFileDate: "2026-11-03" },
      },
    },
  });
}

function gatedSleep() {
  let pending: Array<() => void> = [];
  let open = false;
  return {
    sleep: (): Promise<void> => {
      if (open) return Promise.resolve();
      return new Promise<void>((resolve) => pending.push(resolve));
    },
    releaseAll(): void {
      const waiting = pending;
      pending = [];
      for (const resolve of waiting) resolve();
    },
    auto(): void {
      open = true;
      this.releaseAll();
    },
  };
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

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function homeRow(name: string): Promise<HTMLElement> {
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

async function openProjectFolder(): Promise<HTMLElement> {
  renderApp();
  await screen.findByTestId("home-view");
  await act(async () => {
    fireEvent.doubleClick(await homeRow("Project"));
    await flush();
  });
  return screen.getByTestId("home-view");
}

async function openProjectChat(deps: ReplyDeps = makeDeps()): Promise<HTMLElement> {
  renderApp(deps);
  await screen.findByTestId("home-view");
  await act(async () => {
    fireEvent.doubleClick(await homeRow("Project"));
    await flush();
  });
  await act(async () => {
    fireEvent.doubleClick(await homeRow("Chat"));
    await flush();
  });
  return waitFor(() => {
    const workspace = [...screen.getAllByTestId("workspace")].find(
      (panel) => panel.closest(".tab-panel")?.hasAttribute("hidden") === false,
    );
    if (!workspace) throw new Error("No active workspace");
    return workspace;
  });
}

beforeEach(() => {
  resetPrefsForTests();
  window.localStorage.clear();
  window.localStorage.setItem("grapple.chatNaming.v1", "off");
  window.localStorage.setItem("grapple.lastModel.v1", TEST_LAST_MODEL);
  clearChatFactsCache();
  pollChanged = new Set();
  mem = new MemoryLibrary();
  mem.seedFolder("Chats");
  mem.seedFolder("Project");
  mem.seedFile(CHAT_PATH, chatText("Chat"));
  mem.desktopText = JSON.stringify({
    version: 1,
    pins: [{ path: "Project", x: 60, y: 60 }],
    boxes: [],
  });
  vi.mocked(getAppInfo).mockResolvedValue({ name: "Grapple", version: "0.1.0" });
  vi.mocked(keyStatus).mockResolvedValue(true);
  vi.mocked(deleteKey).mockResolvedValue(undefined);
  vi.mocked(cancelSend).mockResolvedValue(undefined);
  vi.mocked(attachmentPick).mockResolvedValue({ files: [], errors: [] });
  vi.mocked(libraryRoot).mockResolvedValue("/Users/test/Documents/Grapple");
  vi.mocked(libraryList).mockImplementation(async (dir) => mem.listEntries(dir));
  vi.mocked(libraryRead).mockImplementation(async (path) => mem.read(path));
  vi.mocked(libraryReadBytes).mockResolvedValue(new ArrayBuffer(0));
  vi.mocked(librarySize).mockResolvedValue(0);
  vi.mocked(libraryWrite).mockImplementation(async (path, contents) => {
    mem.write(path, contents);
    return {};
  });
  vi.mocked(libraryPoll).mockImplementation(async (paths: string[]) =>
    paths
      .filter((path) => pollChanged.has(path))
      .map((path) => ({ path, changed: true, missing: false })),
  );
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
    return {};
  });
  vi.mocked(libraryDesktopRead).mockImplementation(async () => mem.desktopRead());
  vi.mocked(libraryDesktopWrite).mockImplementation(async (contents) => {
    mem.desktopWrite(contents);
    return {};
  });
  vi.mocked(memoryRead).mockResolvedValue("");
  vi.mocked(memoryWrite).mockResolvedValue({});
  vi.mocked(undoPut).mockResolvedValue(undefined);
  vi.mocked(undoGet).mockResolvedValue("");
  vi.mocked(profilesRead).mockResolvedValue("");
  vi.mocked(profilesWrite).mockResolvedValue(undefined);
  vi.mocked(settingsRead).mockResolvedValue("");
  vi.mocked(settingsWrite).mockResolvedValue({});
  vi.mocked(toolSearch).mockResolvedValue({ hits: [], stopped: false });
  vi.mocked(projectLinks).mockResolvedValue([]);
  vi.mocked(linkPath).mockResolvedValue("/Users/test/Data");
  vi.mocked(linkPickFolder).mockResolvedValue({ name: "Data", mode: "read", exists: true });
  vi.mocked(linkRelink).mockResolvedValue(null);
  vi.mocked(linkUnlink).mockResolvedValue(undefined);
  vi.mocked(linkSetMode).mockResolvedValue(undefined);
  vi.mocked(linkShowInFinder).mockResolvedValue(undefined);
  vi.mocked(linkList).mockResolvedValue([]);
  vi.mocked(linkRead).mockResolvedValue("");
  vi.mocked(linkSize).mockResolvedValue(0);
  vi.mocked(linkReadBytes).mockResolvedValue(new ArrayBuffer(0));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("stage 74 Part B: outside changes to an open chat", () => {
  it("reloads in place when idle, keeping the scroll position, with no notice", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const workspace = await openProjectChat();
    const thread = workspace.querySelector<HTMLElement>(".t-thread")!;
    thread.scrollTop = 120;
    mem.seedFile(CHAT_PATH, chatText("Outside title"));
    pollChanged.add(CHAT_PATH);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SYNC_POLL_MS);
      await Promise.resolve();
      await Promise.resolve();
    });
    pollChanged.delete(CHAT_PATH);
    await waitFor(() =>
      expect(workspace.querySelector(".t-title")?.textContent).toBe("Outside title"),
    );
    expect(workspace.querySelector(".rd-notice")).toBeNull();
    expect(thread.scrollTop).toBe(120);
  });

  it("keeps our version while a reply is streaming", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const gate = gatedSleep();
    const send = streamingAnthropicSend({ sleep: gate.sleep }).send;
    const workspace = await openProjectChat(makeDeps({ send }));
    typeInComposer("A question");
    await act(async () => {
      pressInComposer("Enter");
      await flush();
    });
    await waitFor(() => expect(workspace.querySelector(".rd-msg--reply[data-streaming='true']")).toBeTruthy());
    mem.seedFile(CHAT_PATH, chatText("Outside title"));
    pollChanged.add(CHAT_PATH);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SYNC_POLL_MS);
      await Promise.resolve();
      await Promise.resolve();
    });
    pollChanged.delete(CHAT_PATH);
    await flush();
    expect(workspace.querySelector(".t-title")?.textContent).toBe("Chat");
    expect(workspace.querySelector(".rd-notice")).toBeNull();
    gate.auto();
    await flush();
  });
});

describe("stage 74 Part A: the conflict notice", () => {
  it("reloads the original and shows the notice with Open copy", async () => {
    const workspace = await openProjectChat();
    vi.mocked(libraryWrite).mockImplementation(async (path, contents) => {
      if (path !== CHAT_PATH || !contents.includes("A question")) {
        mem.write(path, contents);
        return {};
      }
      mem.seedFile(CHAT_PATH, chatText("Outside title", "chat-1", "From the other Mac"));
      mem.seedFile(`Project/${COPY_NAME}`, contents);
      return { conflict: COPY_NAME };
    });
    typeInComposer("A question");
    await act(async () => {
      pressInComposer("Enter");
      await flush();
    });
    const notice = await waitFor(() => {
      const found = workspace.querySelector<HTMLElement>(".rd-notice");
      if (!found) throw new Error("No conflict notice");
      return found;
    });
    expect(notice.textContent).toContain(
      "This chat changed on another device. Your version is saved as “Chat (conflict 2026-12-21 14.03)”.",
    );
    await waitFor(() =>
      expect(workspace.querySelector(".t-title")?.textContent).toBe("Outside title"),
    );
    expect(workspace.textContent).toContain("From the other Mac");
    fireEvent.click(within(notice).getByRole("button", { name: "Open copy" }));
    await waitFor(() =>
      expect(
        within(screen.getByRole("tablist", { name: "Tabs" }))
          .getAllByRole("tab")
          .some((tab) => tab.getAttribute("aria-label")?.includes("Chat (conflict")),
      ).toBe(true),
    );
  });
});

describe("stage 74 Part C: conflict copies in the Home list", () => {
  it("shows the copy right after its original with a Conflict copy note, and Keep this version replaces the original", async () => {
    mem.seedFile(`Project/${COPY_NAME}`, chatText("Kept copy", "chat-2", "Copy text"));
    const home = await openProjectFolder();
    const rows = [...home.querySelectorAll<HTMLElement>(".rd-frow")];
    const names = rows.map((row) => row.dataset.path);
    const original = names.indexOf(CHAT_PATH);
    expect(original).toBeGreaterThanOrEqual(0);
    expect(names[original + 1]).toBe(`Project/${COPY_NAME}`);
    const copyRow = rows[original + 1]!;
    expect(copyRow.querySelector(".rd-link-note")?.textContent).toBe("Conflict copy");
    expect(copyRow.querySelector(".rd-link-note")?.getAttribute("data-mode")).toBe("read");

    fireEvent.contextMenu(copyRow, { clientX: 40, clientY: 40 });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Keep this version" }));
    expect(mem.trashCalls).toEqual([]);
    expect(await screen.findByRole("button", { name: "Keep this version" })).toBeTruthy();
    const keepButtons = screen.getAllByRole("button", { name: "Keep this version" });
    fireEvent.click(keepButtons[keepButtons.length - 1]!);
    await waitFor(() => expect(mem.has(`Project/${COPY_NAME}`)).toBe(false));
    expect(mem.read(CHAT_PATH)).toContain("Kept copy");
    expect(mem.trashCalls).toContain(CHAT_PATH);
  });

  it("moves a conflict copy to the Trash with Delete copy", async () => {
    mem.seedFile(`Project/${COPY_NAME}`, chatText("Delete me", "chat-3", "Delete text"));
    const home = await openProjectFolder();
    const copyRow = home.querySelector<HTMLElement>(`.rd-frow[data-path="Project/${COPY_NAME}"]`);
    if (!copyRow) throw new Error("Missing conflict copy row");
    fireEvent.contextMenu(copyRow, { clientX: 40, clientY: 40 });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete copy" }));
    await waitFor(() => expect(mem.has(`Project/${COPY_NAME}`)).toBe(false));
    expect(mem.trashCalls).toContain(`Project/${COPY_NAME}`);
    expect(mem.has(CHAT_PATH)).toBe(true);
  });
});

describe("stage 74 Part D: the Link a folder button", () => {
  it("sits after New folder in the project toolbar and opens the folder picker", async () => {
    const workspace = await openProjectChat();
    const toolbar = workspace.querySelector<HTMLElement>(".rd-left .rd-toolbar")!;
    const buttons = [...toolbar.querySelectorAll<HTMLElement>("button.rd-tool")];
    const labels = buttons.map((button) => button.getAttribute("aria-label"));
    const newFolder = labels.indexOf("New folder");
    expect(newFolder).toBeGreaterThanOrEqual(0);
    expect(labels[newFolder + 1]).toBe("Link a folder");
    const linkButton = buttons[newFolder + 1]!;
    expect(linkButton.getAttribute("title")).toBe("Link a folder");
    expect(linkButton.querySelector(".rd-link-ico .rd-link-mark svg")?.getAttribute("viewBox")).toBe(
      "0 0 10 10",
    );
    fireEvent.click(linkButton);
    await waitFor(() => expect(vi.mocked(linkPickFolder)).toHaveBeenCalledWith("Project"));
  });

  it("makes New folder in one click with no menu", async () => {
    const workspace = await openProjectChat();
    const toolbar = workspace.querySelector<HTMLElement>(".rd-left .rd-toolbar")!;
    const newFolder = within(toolbar).getByRole("button", { name: "New folder" });
    fireEvent.click(newFolder);
    expect(await screen.findByRole("textbox", { name: "Folder name" })).toBeTruthy();
    expect(screen.queryByRole("menu", { name: "New folder" })).toBeNull();
  });
});
