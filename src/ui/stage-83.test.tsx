// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import App from "./App";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import { CHAT_SEARCH_DEBOUNCE_MS } from "../core/config";
import { serializeChat } from "../core/chat-file";
import type { ChatFile } from "../core/chat-file";
import { getAppInfo } from "../ipc/app";
import { deleteKey, keyStatus } from "../ipc/keys";
import { cancelSend } from "../ipc/send";
import { openRouterModels } from "../ipc/openrouter";
import { ollamaModels, ollamaShow } from "../ipc/ollama";
import { attachmentGet, attachmentPick, attachmentPut } from "../ipc/attachments";
import {
  draftsRead,
  draftsWrite,
  libraryCloud,
  libraryCreateFolder,
  libraryDesktopRead,
  libraryDesktopWrite,
  libraryLayoutRead,
  libraryLayoutWrite,
  libraryList,
  libraryPoll,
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
import { clearChatFactsCache } from "./files/chat-facts";
import { clearThreadSummaryCache } from "./files/thread-summary";
import { resetDraftsForTests } from "./files/drafts";
import { MemoryLibrary } from "./test-utils/memory-library";
import { resetPrefsForTests } from "./prefs";
import { TEST_LAST_MODEL } from "./test-utils/fake-anthropic";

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
  draftsRead: vi.fn(),
  draftsWrite: vi.fn(),
  libraryRoot: vi.fn(),
  libraryList: vi.fn(),
  libraryRead: vi.fn(),
  libraryReadBytes: vi.fn(),
  libraryPutBytes: vi.fn(),
  librarySize: vi.fn(),
  libraryWrite: vi.fn(),
  libraryPoll: vi.fn(),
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

class MockResizeObserver {
  constructor(_callback: ResizeObserverCallback) {}
  observe() {}
  unobserve() {}
  disconnect() {}
}
if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;
}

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
    for (let index = 0; index < 40; index += 1) await Promise.resolve();
  });
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
    for (let index = 0; index < 40; index += 1) await Promise.resolve();
  });
}

function makeChat(
  id: string,
  title: string,
  messages: Array<{ id: string; role: "user" | "assistant"; text: string; parentId: string | null }>,
  options: {
    threads?: ChatFile["threads"];
  } = {},
): ChatFile {
  const head = messages[messages.length - 1]?.id ?? null;
  const mainThread: ChatFile["threads"][number] = {
    id: "main",
    name: "main",
    head,
    forkedFrom: null,
    model: { provider: "anthropic", id: "claude-opus-5-5" },
    createdAt: NOW,
    updatedAt: NOW,
  };
  return {
    grapple: 2,
    id,
    title,
    createdAt: NOW,
    updatedAt: NOW,
    threads: options.threads ?? [mainThread],
    messages: messages.map((message) => ({
      ...message,
      createdAt: NOW,
      receiptId: message.role === "assistant" ? "r1" : undefined,
    })),
    receipts:
      messages.some((message) => message.role === "assistant")
        ? {
            r1: {
              id: "r1",
              provider: "anthropic",
              model: "claude-opus-5-5",
              startedAt: NOW,
              finishedAt: NOW,
              request: {
                url: "https://api.anthropic.com/v1/messages",
                headers: {},
                body: "{}",
              },
              response: { stopReason: "end_turn" },
              usage: { inputTokens: 10, outputTokens: 5 },
              cost: { actualCents: 0.1, priceFileDate: "2026-11-03" },
            },
          }
        : {},
  };
}

function seedChatFile(path: string, chat: ChatFile): void {
  const slash = path.lastIndexOf("/");
  const dir = slash === -1 ? "" : path.slice(0, slash);
  if (dir.length > 0 && !mem.has(dir)) {
    let current = "";
    for (const part of dir.split("/")) {
      current = current.length === 0 ? part : `${current}/${part}`;
      if (!mem.has(current)) mem.seedFolder(current);
    }
  }
  const serialized = serializeChat(chat);
  if (!serialized.ok) throw new Error("Could not serialize the test chat.");
  mem.seedFile(path, serialized.text);
}

function seedSimple(path: string, id: string, title: string, text: string): void {
  seedChatFile(
    path,
    makeChat(id, title, [
      { id: "u1", role: "user", text: "Hello there", parentId: null },
      { id: "a1", role: "assistant", text, parentId: "u1" },
    ]),
  );
}

function makeDeps(): ReplyDeps {
  let next = 0;
  return {
    now: () => NOW,
    sleep: async () => {},
    newId: () => `id-${++next}`,
    send: async () => {},
  };
}

function renderApp() {
  return render(
    <ReplyDepsProvider deps={makeDeps()}>
      <App />
    </ReplyDepsProvider>,
  );
}

function searchDialog(): HTMLElement | null {
  return screen.queryByRole("dialog", { name: "Search chats" });
}

async function openSearch(): Promise<{ dialog: HTMLElement; input: HTMLInputElement }> {
  fireEvent.click(screen.getByRole("button", { name: "Search chats" }));
  const dialog = searchDialog();
  if (!dialog) throw new Error("No search dialog");
  const input = within(dialog).getByRole("combobox", { name: "Search your chats" }) as HTMLInputElement;
  return { dialog, input };
}

async function typeQuery(input: HTMLInputElement, query: string): Promise<void> {
  fireEvent.change(input, { target: { value: query } });
  await advance(CHAT_SEARCH_DEBOUNCE_MS);
  await flush();
}

function dialogRows(): HTMLElement[] {
  const dialog = searchDialog();
  if (!dialog) return [];
  return [...dialog.querySelectorAll<HTMLElement>('[role="option"]')];
}

function activeRowText(): string {
  const row = searchDialog()?.querySelector<HTMLElement>('[role="option"][data-active]');
  return row?.textContent ?? "";
}

function tabNames(): string[] {
  const list = screen.getByRole("tablist", { name: "Tabs" });
  return within(list)
    .queryAllByRole("tab")
    .filter((tab) => tab.classList.contains("rd-tab"))
    .map((tab) => tab.getAttribute("aria-label") ?? "");
}

function activeWorkspace(): HTMLElement {
  const workspace = [...screen.getAllByTestId("workspace")].find(
    (panel) => panel.closest(".tab-panel")?.hasAttribute("hidden") === false,
  );
  if (!workspace) throw new Error("No active workspace");
  return workspace;
}

async function settle(): Promise<void> {
  await flush();
  await advance(50);
  await flush();
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  resetPrefsForTests();
  resetDraftsForTests();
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
  vi.mocked(getAppInfo).mockResolvedValue({ name: "Grapple", version: "0.1.0" });
  vi.mocked(keyStatus).mockImplementation(async (provider: string) => provider === "anthropic");
  vi.mocked(deleteKey).mockResolvedValue(undefined);
  vi.mocked(cancelSend).mockResolvedValue(undefined);
  vi.mocked(openRouterModels).mockResolvedValue('{"data":[]}');
  vi.mocked(ollamaModels).mockResolvedValue('{"models":[]}');
  vi.mocked(ollamaShow).mockResolvedValue({ capabilities: [], thinkLevels: [], thinkDefault: null });
  vi.mocked(attachmentPick).mockResolvedValue({ files: [], errors: [] });
  vi.mocked(attachmentPut).mockResolvedValue({
    sha256: "11".repeat(32),
    bytes: 1,
    mediaType: "image/png",
    ext: "png",
  });
  vi.mocked(attachmentGet).mockResolvedValue("");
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
    return {};
  });
  vi.mocked(libraryPoll).mockResolvedValue([]);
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
  vi.mocked(draftsRead).mockResolvedValue("");
  vi.mocked(draftsWrite).mockResolvedValue(undefined);
  vi.mocked(profilesRead).mockResolvedValue("");
  vi.mocked(profilesWrite).mockResolvedValue(undefined);
  vi.mocked(settingsRead).mockImplementation(async () => settingsStore);
  vi.mocked(settingsWrite).mockImplementation(async (contents) => {
    settingsStore = contents;
  });
  vi.mocked(undoPut).mockResolvedValue(undefined);
  vi.mocked(undoGet).mockResolvedValue("");
  vi.mocked(projectLinks).mockResolvedValue([]);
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
  resetDraftsForTests();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("stage 83: opening the panel", () => {
  it("has the Search chats button in the top bar on Home and every tab", async () => {
    renderApp();
    await settle();
    const button = screen.getByRole("button", { name: "Search chats" });
    expect(button.classList.contains("rd-find-btn")).toBe(true);
    expect(button.getAttribute("title")).toBe("Search chats ⌘K");
    expect(button.querySelector('svg[data-icon="search-16"]')).toBeTruthy();
    const top = document.querySelector(".rd-top")!;
    const profile = screen.getByRole("button", { name: /Profile:/ });
    expect(top.contains(button)).toBe(true);
    expect(button.compareDocumentPosition(profile) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    await settle();
    expect(screen.getByRole("button", { name: "Search chats" })).toBeTruthy();
  });

  it("opens with ⌘K on Home, a chat and a New tab, and toggles closed, restoring focus", async () => {
    seedSimple("Project/Trip.grapple.json", "chat-trip", "Trip", "Take the train to Porto.");
    renderApp();
    await settle();

    const home = screen.getByRole("tab", { name: "Home" });
    home.focus();
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    expect(searchDialog()).toBeTruthy();
    expect(document.activeElement).toBe(
      within(searchDialog()!).getByRole("combobox", { name: "Search your chats" }),
    );
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    expect(searchDialog()).toBeNull();
    expect(document.activeElement).toBe(home);

    const row = document.querySelector<HTMLElement>('[data-path="Project/Trip.grapple.json"]');
    if (!row) {
      fireEvent.doubleClick(document.querySelector<HTMLElement>('[data-path="Project"]')!);
      await settle();
    }
    fireEvent.doubleClick(
      document.querySelector<HTMLElement>('[data-path="Project/Trip.grapple.json"]')!,
    );
    await settle();
    expect(activeWorkspace().querySelector(".t-title")?.textContent).toBe("Trip");

    const composer = document.querySelector<HTMLElement>(".t-composer-input");
    composer?.focus();
    fireEvent.keyDown(composer ?? window, { key: "k", metaKey: true });
    expect(searchDialog()).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    await flush();
    expect(searchDialog()).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    await settle();
    screen.getByRole("button", { name: "New tab" }).focus();
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    expect(searchDialog()).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    await flush();
    expect(searchDialog()).toBeNull();
  });

  it("does nothing while Settings is open, and Escape restores focus unless a result was opened", async () => {
    seedSimple("Project/Trip.grapple.json", "chat-trip", "Trip", "Take the train to Porto.");
    renderApp();
    await settle();

    const profile = screen.getByRole("button", { name: /Profile:/ });
    fireEvent.click(profile);
    fireEvent.click(screen.getByRole("menuitem", { name: "Settings" }));
    await settle();
    expect(screen.getByRole("dialog", { name: "Settings" })).toBeTruthy();
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    expect(searchDialog()).toBeNull();

    fireEvent.keyDown(document.activeElement ?? window, { key: "Escape" });
    await settle();
    expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull();

    const button = screen.getByRole("button", { name: "Search chats" });
    button.focus();
    fireEvent.keyDown(button, { key: "k", metaKey: true });
    const dialog = searchDialog()!;
    const input = within(dialog).getByRole("combobox", { name: "Search your chats" });
    fireEvent.keyDown(input, { key: "Escape" });
    await flush();
    expect(searchDialog()).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it("traps Tab inside the dialog and closes on a click outside", async () => {
    renderApp();
    await settle();
    const { dialog, input } = await openSearch();
    input.focus();
    fireEvent.keyDown(input, { key: "Tab" });
    expect(dialog.contains(document.activeElement)).toBe(true);
    fireEvent.mouseDown(dialog.parentElement!);
    await flush();
    expect(searchDialog()).toBeNull();
  });
});

describe("stage 83: results, order and keys", () => {
  beforeEach(() => {
    seedChatFile(
      "Chats/Portugal.grapple.json",
      makeChat("chat-portugal", "Trip to Portugal", [
        { id: "u1", role: "user", text: "We land in Lisbon. Is the train better?", parentId: null },
        { id: "a1", role: "assistant", text: "Take the train from Apolónia.", parentId: "u1" },
        { id: "u2", role: "user", text: "Another train note about animals.", parentId: "a1" },
        { id: "a2", role: "assistant", text: "A fourth train line.", parentId: "u2" },
      ]),
    );
    seedSimple(
      "Project/Budget.grapple.json",
      "chat-budget",
      "Kitchen remodeling budget",
      "The budget is the plan.",
    );
  });

  it("shows Recent with nothing typed, then filters after the debounce and shows counts", async () => {
    renderApp();
    await settle();
    const { dialog, input } = await openSearch();
    await settle();
    expect(within(dialog).getByText("Recent")).toBeTruthy();
    const recentTitles = [...dialog.querySelectorAll(".rd-find-title")].map(
      (node) => node.textContent,
    );
    expect(recentTitles).toContain("Portugal");
    expect(recentTitles).toContain("Budget");

    fireEvent.change(input, { target: { value: "train" } });
    await flush();
    expect(dialog.querySelector(".rd-find-foot")?.textContent).not.toContain("messages in");
    await advance(CHAT_SEARCH_DEBOUNCE_MS);
    await settle();
    expect(within(dialog).getByText("4 messages in 1 chat")).toBeTruthy();
    const rows = dialog.querySelectorAll(".rd-find-row--hit");
    expect(rows).toHaveLength(3);
    expect(within(dialog).getByText("1 more in this chat")).toBeTruthy();
    expect(dialog.querySelector(".rd-find-title")?.textContent).toBe("Portugal");

    fireEvent.click(within(dialog).getByText("1 more in this chat"));
    await flush();
    expect(dialog.querySelectorAll(".rd-find-row--hit")).toHaveLength(4);

    fireEvent.change(input, { target: { value: "quokka" } });
    await advance(CHAT_SEARCH_DEBOUNCE_MS);
    await settle();
    expect(within(dialog).getByText("No chats have “quokka”.")).toBeTruthy();
  });

  it("matches titles and phrases, shows You and Reply, thread names and highlighted words", async () => {
    seedChatFile(
      "Chats/Threaded.grapple.json",
      makeChat(
        "chat-threaded",
        "House plans",
        [
          { id: "u1", role: "user", text: "Can you turn these quotes into a budget?", parentId: null },
          { id: "a1", role: "assistant", text: "Here is the budget for the kitchen.", parentId: "u1" },
          { id: "u2", role: "user", text: "Is a late fee in the budget?", parentId: "a1" },
          { id: "a2", role: "assistant", text: "Yes, the late fee is in the budget.", parentId: "u2" },
        ],
        {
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
            {
              id: "side",
              name: "Cushion for surprises",
              head: "a2",
              forkedFrom: "a1",
              model: { provider: "anthropic", id: "claude-opus-5-5" },
              createdAt: NOW,
              updatedAt: NOW,
            },
          ],
        },
      ),
    );
    renderApp();
    await settle();
    const { dialog, input } = await openSearch();
    await typeQuery(input, "late fee");
    const text = dialog.textContent ?? "";
    expect(text).toContain("Threaded");
    expect(text).toContain("You");
    expect(text).toContain("Reply");
    expect(text).toContain("in Cushion for surprises");
    const marks = [...dialog.querySelectorAll("mark")].map((mark) => mark.textContent);
    expect(marks).toContain("late fee");
  });

  it("moves through every row with Up and Down, keeps the first highlighted, and opens with Enter and ⌘Enter", async () => {
    renderApp();
    await settle();
    const { input } = await openSearch();
    await typeQuery(input, "train");
    const rows = () => dialogRows();
    expect(rows().length).toBeGreaterThan(1);
    expect(rows()[0]!.hasAttribute("data-active")).toBe(true);
    expect(activeRowText()).toContain("Portugal");

    fireEvent.keyDown(input, { key: "ArrowDown" });
    await flush();
    expect(rows()[1]!.hasAttribute("data-active")).toBe(true);
    fireEvent.keyDown(input, { key: "ArrowUp" });
    await flush();
    expect(rows()[0]!.hasAttribute("data-active")).toBe(true);

    fireEvent.keyDown(input, { key: "ArrowDown" });
    await flush();
    fireEvent.keyDown(input, { key: "Enter" });
    await settle();
    expect(searchDialog()).toBeNull();
    expect(activeWorkspace().querySelector(".t-title")?.textContent).toBe("Trip to Portugal");

    const before = tabNames().length;
    const second = await openSearch();
    await typeQuery(second.input, "budget");
    fireEvent.keyDown(second.input, { key: "Enter", metaKey: true });
    await settle();
    expect(searchDialog()).toBeNull();
    expect(tabNames().length).toBe(before + 1);
    expect(tabNames()).toContain("Kitchen remodeling budget");
  });
});

describe("stage 83: landing on a message", () => {
  const originalCss = Object.getOwnPropertyDescriptor(globalThis, "CSS");
  const originalHighlight = Object.getOwnPropertyDescriptor(globalThis, "Highlight");
  let highlights: Map<string, { ranges: Range[] }>;

  beforeEach(() => {
    highlights = new Map();
    class FakeHighlight {
      ranges: Range[];
      constructor(...ranges: Range[]) {
        this.ranges = ranges;
      }
    }
    Object.defineProperty(globalThis, "CSS", {
      configurable: true,
      value: {
        highlights: {
          set: (name: string, value: { ranges: Range[] }) => highlights.set(name, value),
          delete: (name: string) => highlights.delete(name),
        },
      },
    });
    Object.defineProperty(globalThis, "Highlight", {
      configurable: true,
      value: FakeHighlight,
    });
  });

  afterEach(() => {
    if (originalCss) Object.defineProperty(globalThis, "CSS", originalCss);
    else Reflect.deleteProperty(globalThis, "CSS");
    if (originalHighlight) Object.defineProperty(globalThis, "Highlight", originalHighlight);
    else Reflect.deleteProperty(globalThis, "Highlight");
  });

  it("opens a main-thread message, highlights it and scrolls it to the upper third, then clears on click and send", async () => {
    seedChatFile(
      "Project/Main.grapple.json",
      makeChat("chat-main", "Main chat", [
        { id: "u1", role: "user", text: "First question", parentId: null },
        { id: "a1", role: "assistant", text: "The answer mentions Apolónia clearly.", parentId: "u1" },
      ]),
    );
    renderApp();
    await settle();

    const clientHeight = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "clientHeight",
    );
    const scrollHeight = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "scrollHeight",
    );
    Object.defineProperty(HTMLElement.prototype, "clientHeight", {
      configurable: true,
      get() {
        return this.classList?.contains("t-thread") ? 300 : 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
      configurable: true,
      get() {
        return this.classList?.contains("t-thread") ? 1000 : 0;
      },
    });
    const originalRect = Range.prototype.getBoundingClientRect;
    Range.prototype.getBoundingClientRect = function () {
      return {
        top: 450,
        left: 0,
        bottom: 470,
        right: 20,
        width: 20,
        height: 20,
        x: 0,
        y: 450,
        toJSON: () => ({}),
      } as DOMRect;
    };
    try {
      const { input } = await openSearch();
      await typeQuery(input, "apolonia");
      const hit = [...searchDialog()!.querySelectorAll<HTMLElement>(".rd-find-row--hit")][0]!;
      fireEvent.click(hit);
      await settle();

      const range = highlights.get("grapple-find")?.ranges[0];
      expect(range).toBeTruthy();
      expect(range!.toString()).toBe("Apolónia");
      const thread = document.querySelector<HTMLElement>(".tab-panel:not([hidden]) .t-thread")!;
      expect(thread.scrollTop).toBe(350);

      fireEvent.click(activeWorkspace().querySelector(".t-chat")!);
      await flush();
      expect(highlights.has("grapple-find")).toBe(false);
    } finally {
      Range.prototype.getBoundingClientRect = originalRect;
      if (clientHeight) Object.defineProperty(HTMLElement.prototype, "clientHeight", clientHeight);
      if (scrollHeight) Object.defineProperty(HTMLElement.prototype, "scrollHeight", scrollHeight);
    }
  });

  it("opens a side thread message with its thread, and a chat already open in a tab goes to that tab", async () => {
    seedChatFile(
      "Project/Threads.grapple.json",
      makeChat(
        "chat-threads",
        "Threads chat",
        [
          { id: "u1", role: "user", text: "Main question about something", parentId: null },
          { id: "a1", role: "assistant", text: "Main answer.", parentId: "u1" },
          { id: "u2", role: "user", text: "Side question about zebras", parentId: "a1" },
          { id: "a2", role: "assistant", text: "Side reply about zebras.", parentId: "u2" },
        ],
        {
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
            {
              id: "side",
              name: "Zebra side",
              head: "a2",
              forkedFrom: "a1",
              model: { provider: "anthropic", id: "claude-opus-5-5" },
              createdAt: NOW,
              updatedAt: NOW,
            },
          ],
        },
      ),
    );
    renderApp();
    await settle();

    const { input } = await openSearch();
    await typeQuery(input, "zebras");
    const hit = [...searchDialog()!.querySelectorAll<HTMLElement>(".rd-find-row--hit")][0]!;
    expect(hit.textContent).toContain("in Zebra side");
    fireEvent.click(hit);
    await settle();
    expect(activeWorkspace().textContent).toContain("Side reply about zebras.");
    expect(highlights.get("grapple-find")?.ranges[0]?.toString()).toBe("zebras");

    const third = await openSearch();
    await typeQuery(third.input, "something");
    const mainHit = [...searchDialog()!.querySelectorAll<HTMLElement>(".rd-find-row--hit")][0]!;
    fireEvent.click(mainHit);
    await settle();
    expect(tabNames()).toContain("Threads chat");
    expect(activeWorkspace().textContent).toContain("Main answer.");
  });

  it("goes to a chat already open in a tab instead of opening a second one", async () => {
    seedSimple("Project/Main.grapple.json", "chat-main", "Main chat", "A reply about zebras.");
    renderApp();
    await settle();

    const openOnce = await openSearch();
    await typeQuery(openOnce.input, "zebras");
    fireEvent.click(searchDialog()!.querySelector<HTMLElement>(".rd-find-chat .rd-find-row")!);
    await settle();
    expect(tabNames().filter((name) => name === "Main chat")).toHaveLength(1);

    const again = await openSearch();
    await typeQuery(again.input, "zebras");
    fireEvent.click(searchDialog()!.querySelector<HTMLElement>(".rd-find-row--hit")!);
    await settle();
    expect(tabNames().filter((name) => name === "Main chat")).toHaveLength(1);
  });

  it("opens a chat normally when the message is gone by then", async () => {
    seedSimple("Project/Main.grapple.json", "chat-main", "Main chat", "A reply about zebras.");
    renderApp();
    await settle();
    const { input } = await openSearch();
    await typeQuery(input, "zebras");
    const hit = searchDialog()!.querySelector<HTMLElement>(".rd-find-row--hit")!;

    seedSimple("Project/Main.grapple.json", "chat-main", "Main chat", "The reply changed completely.");
    fireEvent.click(hit);
    await settle();
    expect(activeWorkspace().textContent).toContain("The reply changed completely.");
    expect(highlights.has("grapple-find")).toBe(false);
  });

  it("only scrolls when the CSS Custom Highlight API is missing", async () => {
    seedSimple("Project/Main.grapple.json", "chat-main", "Main chat", "A reply about zebras.");
    Object.defineProperty(globalThis, "CSS", { configurable: true, value: undefined });
    renderApp();
    await settle();
    const { input } = await openSearch();
    await typeQuery(input, "zebras");
    fireEvent.click(searchDialog()!.querySelector<HTMLElement>(".rd-find-row--hit")!);
    await settle();
    expect(activeWorkspace().textContent).toContain("A reply about zebras.");
  });
});

describe("stage 83: reading chats and footer notices", () => {
  it("does not read an unchanged chat twice, but reads a changed one again", async () => {
    seedSimple("Project/One.grapple.json", "chat-one", "One", "A reply about zebras.");
    renderApp();
    await settle();
    vi.mocked(libraryRead).mockClear();

    const first = await openSearch();
    await typeQuery(first.input, "zebras");
    await settle();
    const path = "Project/One.grapple.json";
    const reads = () =>
      vi.mocked(libraryRead).mock.calls.filter(([called]) => called === path).length;
    expect(reads()).toBe(0);
    expect(searchDialog()!.textContent).toContain("One");
    fireEvent.keyDown(first.input, { key: "Escape" });
    await flush();

    const second = await openSearch();
    await typeQuery(second.input, "zebras");
    await settle();
    expect(reads()).toBe(0);
    fireEvent.keyDown(second.input, { key: "Escape" });
    await flush();

    const changed = serializeChat(
      makeChat("chat-one", "One", [
        { id: "u1", role: "user", text: "Hello there", parentId: null },
        { id: "a1", role: "assistant", text: "A reply about zebras and more.", parentId: "u1" },
      ]),
    );
    if (!changed.ok) throw new Error("Could not serialize the changed chat.");
    mem.seedFile(path, changed.text);
    const third = await openSearch();
    await typeQuery(third.input, "zebras");
    await settle();
    expect(reads()).toBe(1);
  });

  it("does not download an iCloud chat, searches its title from the file name and counts it", async () => {
    mem.seedChat("Project/Cloud zebra.grapple.json", "Cloud zebra", [{ input: 10, output: 5 }]);
    mem.cloud.add("Project/Cloud zebra.grapple.json");
    renderApp();
    await settle();
    vi.mocked(libraryRead).mockClear();

    const { dialog, input } = await openSearch();
    await typeQuery(input, "zebra");
    await settle();
    expect(dialog.textContent).toContain("Cloud zebra");
    expect(dialog.textContent).toContain("1 chat is in iCloud and wasn't searched");
    const cloudReads = vi
      .mocked(libraryRead)
      .mock.calls.filter(([path]) => path === "Project/Cloud zebra.grapple.json");
    expect(cloudReads).toHaveLength(0);
  });

  it("counts chats that can't be read and leaves them out of the results", async () => {
    mem.seedFile("Project/Broken.grapple.json", "{ not json", 10);
    seedSimple("Project/Good.grapple.json", "chat-good", "Good", "A zebra reply.");
    renderApp();
    await settle();
    const { dialog, input } = await openSearch();
    await typeQuery(input, "zebra");
    await settle();
    expect(dialog.textContent).toContain("Good");
    expect(dialog.textContent).toContain("1 chat couldn't be read");
    expect(dialog.textContent).not.toContain("Broken");
  });

  it("shows Searching… while chats are read and results appear as each one arrives", async () => {
    renderApp();
    await settle();

    const gateA = deferred<string>();
    const gateB = deferred<string>();
    const chatA = serializeChat(
      makeChat("chat-a", "Alpha", [
        { id: "u1", role: "user", text: "Hello", parentId: null },
        { id: "a1", role: "assistant", text: "Zebra in A", parentId: "u1" },
      ]),
    );
    const chatB = serializeChat(
      makeChat("chat-b", "Beta", [
        { id: "u1", role: "user", text: "Hello", parentId: null },
        { id: "a1", role: "assistant", text: "Zebra in B", parentId: "u1" },
      ]),
    );
    if (!chatA.ok || !chatB.ok) throw new Error("Could not serialize chats.");
    mem.seedFolder("Fresh");
    mem.seedFile("Fresh/A.grapple.json", chatA.text, 20);
    mem.seedFile("Fresh/B.grapple.json", chatB.text, 30);
    vi.mocked(libraryRead).mockImplementation(async (path) => {
      if (path === "Fresh/A.grapple.json") return gateA.promise;
      if (path === "Fresh/B.grapple.json") return gateB.promise;
      return mem.read(path);
    });

    const { dialog, input } = await openSearch();
    fireEvent.change(input, { target: { value: "zebra" } });
    await advance(CHAT_SEARCH_DEBOUNCE_MS);
    await flush();
    expect(dialog.querySelector(".rd-find-foot")?.textContent).toContain("Searching…");

    await act(async () => {
      gateA.resolve(chatA.text);
      await Promise.resolve();
      await Promise.resolve();
    });
    await flush();
    expect(
      [...dialog.querySelectorAll(".rd-find-title")].map((node) => node.textContent),
    ).toEqual(["A"]);
    expect(dialog.querySelector(".rd-find-foot")?.textContent).toContain("Searching…");

    await act(async () => {
      gateB.resolve(chatB.text);
      await Promise.resolve();
      await Promise.resolve();
    });
    await settle();
    expect(
      [...dialog.querySelectorAll(".rd-find-title")].map((node) => node.textContent),
    ).toEqual(["B", "A"]);
    expect(dialog.querySelector(".rd-find-foot")?.textContent).not.toContain("Searching…");
    expect(dialog.querySelector(".rd-find-foot")?.textContent).toContain("2 messages in 2 chats");
  });
});
