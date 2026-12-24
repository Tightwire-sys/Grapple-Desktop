// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import App from "./App";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import { getAppInfo } from "../ipc/app";
import { deleteKey, keyStatus } from "../ipc/keys";
import { cancelSend } from "../ipc/send";
import { openRouterModels } from "../ipc/openrouter";
import {
  libraryCreateFolder,
  libraryDesktopRead,
  libraryDesktopWrite,
  libraryLayoutRead,
  libraryLayoutWrite,
  libraryList,
  libraryRead,
  libraryRename,
  libraryRoot,
  libraryTrash,
  libraryTrashDelete,
  libraryTrashEmpty,
  libraryTrashList,
  libraryTrashPurge,
  libraryTrashRestore,
  libraryUntrash,
  libraryWrite,
  profilesRead,
  profilesWrite,
  settingsRead,
  settingsWrite,
} from "../ipc/library";
import { parseChat, threadPath } from "../core/chat-file";
import type { ChatFile } from "../core/chat-file";
import { clearChatFactsCache } from "./files/chat-facts";
import { clearThreadSummaryCache } from "./files/thread-summary";
import { flushPrefs, resetPrefsForTests } from "./prefs";
import { MemoryLibrary } from "./test-utils/memory-library";
import { streamingAnthropicSend } from "./test-utils/fake-anthropic";
import { pressInComposer, typeInComposer } from "./test-utils/composer";

vi.mock("../ipc/app", () => ({ getAppInfo: vi.fn() }));
vi.mock("../ipc/keys", () => ({ keyStatus: vi.fn(), saveKey: vi.fn(), deleteKey: vi.fn() }));
vi.mock("../ipc/send", () => ({ send: vi.fn(), cancelSend: vi.fn() }));
vi.mock("../ipc/openrouter", () => ({
  openRouterModels: vi.fn(),
  openRouterSignIn: vi.fn(),
  cancelOpenRouterSignIn: vi.fn(),
  openOpenRouterKeys: vi.fn(),
}));
vi.mock("../ipc/library", () => ({
  libraryRoot: vi.fn(),
  libraryList: vi.fn(),
  libraryRead: vi.fn(),
  libraryWrite: vi.fn(),
  libraryReadBytes: vi.fn(),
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
}));

const V1 = `${process.cwd()}/tests/fixtures/chat-v1.grapple.json`;
const V2 = `${process.cwd()}/tests/fixtures/chat-v2-branched.grapple.json`;
const CHAT_PATH = "Chats/Chat.grapple.json";
let mem: MemoryLibrary;
let settingsStore = "";

function makeDeps(overrides: Partial<ReplyDeps> = {}): ReplyDeps {
  let next = 0;
  let tick = 0;
  const base = Date.parse("2026-12-02T10:00:00.000Z");
  const sleep = overrides.sleep ?? (async () => {});
  return {
    now: () => new Date(base + tick++ * 1000).toISOString(),
    sleep,
    newId: () => `id-${++next}`,
    send: streamingAnthropicSend({ sleep }).send,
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

function branchedChat(title: string, threadId: string, threadName: string): string {
  const raw = JSON.parse(readFileSync(V2, "utf8")) as {
    id: string;
    title: string;
    threads: Array<{ id: string; name: string; model?: { provider: string; id: string } }>;
    receipts: Record<string, { threadId?: string }>;
  };
  raw.id = `chat-${threadId}`;
  raw.title = title;
  raw.threads[1]!.id = threadId;
  raw.threads[1]!.name = threadName;
  for (const receipt of Object.values(raw.receipts)) {
    if (receipt.threadId === "thread-make-it-shorter") receipt.threadId = threadId;
  }
  return JSON.stringify(raw, null, 2);
}

function demoBranchedChat(
  title = "Friday launch plan",
  threadId = "thread-make-it-shorter",
  threadName = "Make it shorter",
): string {
  return branchedChat(title, threadId, threadName);
}

function chatTabs(): HTMLElement[] {
  return [
    ...screen
      .getByRole("tablist", { name: "Tabs" })
      .querySelectorAll<HTMLElement>(".rd-tab"),
  ];
}

function tabNamed(title: string): HTMLElement {
  const found = chatTabs().find(
    (tab) => tab.querySelector(".rd-tab-title")?.textContent === title,
  );
  if (!found) throw new Error(`No chat tab ${title}`);
  return found;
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
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function openRowFromHome(name: string): Promise<void> {
  fireEvent.click(screen.getByRole("tab", { name: "Home" }));
  const row = await fileRow(name);
  await act(async () => {
    fireEvent.doubleClick(row);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function openSideThreadInNewTab(threadName: string): Promise<void> {
  await openThreads();
  fireEvent.contextMenu(ring(threadName));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Open in new tab" }));
  await waitFor(() => expect(chatTabs()).toHaveLength(2));
}

function activeWorkspace(): HTMLElement {
  const panels = screen.getAllByTestId("workspace");
  const active = panels.find(
    (panel) => panel.closest(".tab-panel")?.hasAttribute("hidden") === false,
  );
  if (!active) throw new Error("No active workspace.");
  return active;
}

function tree(): HTMLElement {
  return activeWorkspace().querySelector(".rd-dir") as HTMLElement;
}

function treeRow(name: string): HTMLElement | null {
  const rows = [...tree().querySelectorAll<HTMLElement>(".rd-row")];
  return rows.find((row) => row.querySelector(".rd-row-name")?.textContent === name) ?? null;
}

function threadRows(): HTMLElement[] {
  return [...tree().querySelectorAll<HTMLElement>(".rd-row--thread")];
}

function threadRow(name: string): HTMLElement | null {
  return (
    threadRows().find((row) => row.querySelector(".rd-row-name")?.textContent === name) ?? null
  );
}

function paneTab(name: RegExp): HTMLElement {
  const tabs = screen.getByRole("tablist", { name: "Right pane" });
  const tab = [...tabs.querySelectorAll<HTMLElement>('[role="tab"]')].find((item) =>
    name.test(item.textContent ?? ""),
  );
  if (!tab) throw new Error(`No right pane tab ${name}`);
  return tab;
}

function ring(label: string): HTMLElement {
  const node = [...activeWorkspace().querySelectorAll<HTMLElement>(".rd-tmap-node")].find(
    (item) => item.getAttribute("aria-label") === label,
  );
  if (!node) throw new Error(`No ring ${label}`);
  return node;
}

async function openThreads(): Promise<void> {
  await waitFor(() => expect(screen.getAllByTestId("assistant-message").length).toBeGreaterThan(0));
  fireEvent.click(paneTab(/threads/i));
}

function savedChat(path = CHAT_PATH): ChatFile {
  const parsed = parseChat(mem.read(path));
  if (!parsed.ok) throw new Error(parsed.error.message);
  return parsed.chat;
}

function originalV2(): ChatFile {
  const parsed = parseChat(readFileSync(V2, "utf8"));
  if (!parsed.ok) throw new Error(parsed.error.message);
  return parsed.chat;
}

async function send(text: string): Promise<void> {
  typeInComposer(text);
  await act(async () => {
    pressInComposer("Enter");
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  resetPrefsForTests();
  window.localStorage.clear();
  clearChatFactsCache();
  clearThreadSummaryCache();
  settingsStore = "";
  mem = new MemoryLibrary();
  mem.seedFolder("Chats");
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
  vi.mocked(libraryRoot).mockResolvedValue("/Users/test/Documents/Grapple");
  vi.mocked(libraryList).mockImplementation(async (dir) => mem.listEntries(dir));
  vi.mocked(libraryRead).mockImplementation(async (path) => mem.read(path));
  vi.mocked(libraryWrite).mockImplementation(async (path, contents) => mem.write(path, contents));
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
  vi.mocked(profilesRead).mockResolvedValue("");
  vi.mocked(profilesWrite).mockResolvedValue(undefined);
  vi.mocked(settingsRead).mockImplementation(async () => settingsStore);
  vi.mocked(settingsWrite).mockImplementation(async (contents) => {
    settingsStore = contents;
  });
});

afterEach(() => {
  cleanup();
  resetPrefsForTests();
  vi.clearAllMocks();
});

describe("stage 32 Part A: icons on every row", () => {
  it("uses the file viewer's icon and folder color on each project tree row", async () => {
    mem.seedFolder("Chats/Sub");
    mem.seedFile("Chats/about.md", "# Chats\n");
    mem.seedFile(CHAT_PATH, readFileSync(V2, "utf8"));
    mem.layoutText = JSON.stringify({
      version: 1,
      folders: {
        Chats: { view: "list", positions: {}, colors: { "Chats/Sub": "green" } },
      },
    });
    renderApp();
    fireEvent.doubleClick(await fileRow("Chats"));
    const homeAbout = await fileRow("about.md");
    const homeChat = await fileRow("Chat");
    const homeSub = await fileRow("Sub");
    const markup = (element: Element | null): string => {
      if (!element) throw new Error("No icon svg");
      return new XMLSerializer().serializeToString(element);
    };
    const homeIcons = {
      about: markup(homeAbout.querySelector(".rd-frow-ico svg")),
      chat: markup(homeChat.querySelector(".rd-frow-ico svg")),
      folder: markup(homeSub.querySelector(".rd-frow-ico svg")),
    };
    expect(homeIcons.folder).toContain('data-folder-color="green"');

    await act(async () => {
      fireEvent.doubleClick(homeChat);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(treeRow("about.md")).toBeTruthy());
    expect(treeRow("Chat")).toBeTruthy();
    expect(treeRow("Sub/")).toBeTruthy();
    expect(markup(treeRow("about.md")!.querySelector(".rd-row-ico svg"))).toBe(homeIcons.about);
    expect(markup(treeRow("Chat")!.querySelector(".rd-row-ico svg"))).toBe(homeIcons.chat);
    const folderIcon = treeRow("Sub/")!.querySelector(".rd-row-ico svg");
    expect(markup(folderIcon)).toBe(homeIcons.folder);
    expect(folderIcon?.getAttribute("data-folder-color")).toBe("green");
  });
});

describe("stage 32 Part B: threads in the sidebar", () => {
  it("nests threads for the active chat, counts them elsewhere, expands without opening, and remembers expanded chats", async () => {
    mem.seedFile(CHAT_PATH, readFileSync(V2, "utf8"));
    mem.seedFile(
      "Chats/Other.grapple.json",
      branchedChat("Other launch", "thread-other", "Other branch"),
    );
    mem.seedFile("Chats/Solo.grapple.json", readFileSync(V1, "utf8"));
    renderApp();
    await openChatFromHome("Chats", "Chat");
    await waitFor(() => expect(threadRow("Make it shorter")).toBeTruthy());

    const chatRow = treeRow("Chat")!;
    expect(chatRow.getAttribute("aria-selected")).toBe("true");
    expect(chatRow.querySelector(".rd-row-threads")).toBeNull();
    expect(threadRow("Make it shorter")!.querySelector('[data-icon="branch-16"]')).toBeTruthy();

    await waitFor(() =>
      expect(treeRow("Other")!.querySelector(".rd-row-threads")).toBeTruthy(),
    );
    expect(treeRow("Other")!.querySelector(".rd-row-threads")!.textContent).toBe("1");
    expect(threadRow("Other branch")).toBeNull();
    expect(threadRows()).toHaveLength(1);
    expect(treeRow("Solo")!.querySelector(".rd-row-threads")).toBeNull();

    fireEvent.click(treeRow("Other")!.querySelector(".rd-row-threads") as HTMLElement);
    await waitFor(() => expect(threadRow("Other branch")).toBeTruthy());
    expect(treeRow("Other")!.querySelector(".rd-row-threads")).toBeNull();
    expect(treeRow("Chat")!.getAttribute("aria-selected")).toBe("true");
    expect(
      document.querySelector('.rd-tab[aria-selected="true"] .rd-tab-title')?.textContent,
    ).toBe("Friday launch plan");

    await flushPrefs();
    expect(settingsStore).toContain("Chats/Other.grapple.json");
  });

  it("opens the right thread from its sidebar row, reusing the active tab and marking only the thread", async () => {
    mem.seedFile(CHAT_PATH, readFileSync(V2, "utf8"));
    renderApp();
    await openChatFromHome("Chats", "Chat");
    await waitFor(() => expect(threadRow("Make it shorter")).toBeTruthy());
    expect(threadRow("Make it shorter")!.getAttribute("aria-selected")).toBe("false");
    const tabCount = document.querySelectorAll(".rd-tab").length;

    await act(async () => {
      fireEvent.click(threadRow("Make it shorter")!);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() =>
      expect(screen.getByText("Doors open at nine. That is the launch.")).toBeTruthy(),
    );
    expect(threadRow("Make it shorter")!.getAttribute("aria-selected")).toBe("true");
    expect(treeRow("Chat")!.getAttribute("aria-selected")).toBe("false");
    expect(document.querySelectorAll(".rd-tab").length).toBe(tabCount);
  });

  it("shows promote and delete changes in the sidebar with no reload", async () => {
    mem.seedFile(CHAT_PATH, readFileSync(V2, "utf8"));
    renderApp();
    await openChatFromHome("Chats", "Chat");
    await waitFor(() => expect(threadRow("Make it shorter")).toBeTruthy());
    await openThreads();
    fireEvent.click(ring("Make it shorter"));
    await waitFor(() =>
      expect(activeWorkspace().querySelector(".rd-tmap-open-name")?.textContent).toBe(
        "Make it shorter",
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Promote to main" }));
    await waitFor(() => expect(savedChat().threads[1]?.name).toBe("former main"));
    await waitFor(() => expect(threadRow("former main")).toBeTruthy());
    expect(threadRow("Make it shorter")).toBeNull();

    fireEvent.contextMenu(ring("former main"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete thread" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete thread" }));
    await waitFor(() => expect(threadRows()).toHaveLength(0));
    expect(mem.trashCalls.some((path) => path.includes("former main"))).toBe(true);
  });

  it("lists former main after promote and opens its messages", async () => {
    mem.seedFile(CHAT_PATH, readFileSync(V2, "utf8"));
    renderApp();
    await openChatFromHome("Chats", "Chat");
    await waitFor(() => expect(threadRow("Make it shorter")).toBeTruthy());
    await openThreads();
    fireEvent.click(ring("Make it shorter"));
    fireEvent.click(screen.getByRole("button", { name: "Promote to main" }));
    await waitFor(() => expect(threadRow("former main")).toBeTruthy());

    await act(async () => {
      fireEvent.click(threadRow("former main")!);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() =>
      expect(screen.getByText("Add a budget line of $500.")).toBeTruthy(),
    );
  });

  it("shows a new branch in the sidebar after its first send", async () => {
    mem.seedFile(CHAT_PATH, readFileSync(V1, "utf8"));
    renderApp();
    await openChatFromHome("Chats", "Chat");
    await waitFor(() => expect(screen.getAllByTestId("assistant-message")).toHaveLength(2));
    fireEvent.click(
      screen.getAllByTestId("assistant-message")[0]!.querySelector(".rd-msg-branch") as HTMLElement,
    );
    await waitFor(() => expect(activeWorkspace().querySelector(".rd-branch-mark")).toBeTruthy());
    fireEvent.click(document.querySelector(".t-composer .t-model") as HTMLButtonElement);
    fireEvent.click(await screen.findByRole("option", { name: /Claude Opus 5\.5/ }));
    await send("Try a different intro");
    await waitFor(() => expect(threadRow("Try a different intro")).toBeTruthy());
    expect(treeRow("Chat")!.getAttribute("aria-selected")).toBe("false");
    expect(threadRow("Try a different intro")!.getAttribute("aria-selected")).toBe("true");
  });

  it("renames and deletes a thread in an expanded non-active chat", async () => {
    mem.seedFile(CHAT_PATH, readFileSync(V2, "utf8"));
    mem.seedFile(
      "Chats/Other.grapple.json",
      branchedChat("Other launch", "thread-other", "Other branch"),
    );
    renderApp();
    await openChatFromHome("Chats", "Chat");
    await waitFor(() => expect(treeRow("Other")!.querySelector(".rd-row-threads")).toBeTruthy());
    fireEvent.click(treeRow("Other")!.querySelector(".rd-row-threads") as HTMLElement);
    await waitFor(() => expect(threadRow("Other branch")).toBeTruthy());

    fireEvent.contextMenu(threadRow("Other branch")!);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));
    const input = await waitFor(() => {
      const found = tree().querySelector<HTMLInputElement>(".rd-row--thread input.rd-rename");
      if (!found) throw new Error("No sidebar rename input");
      return found;
    });
    fireEvent.change(input, { target: { value: "Renamed branch" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(threadRow("Renamed branch")).toBeTruthy());
    const parsed = parseChat(mem.read("Chats/Other.grapple.json"));
    expect(parsed.ok && parsed.chat.threads[1]!.name).toBe("Renamed branch");

    fireEvent.contextMenu(threadRow("Renamed branch")!);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete thread" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete thread" }));
    await waitFor(() => expect(threadRow("Renamed branch")).toBeNull());
    const after = parseChat(mem.read("Chats/Other.grapple.json"));
    expect(after.ok && after.chat.threads).toHaveLength(1);
    expect(mem.trashCalls.some((path) => path.includes("Other launch, Renamed branch"))).toBe(true);
  });

  it("deletes a thread from its sidebar row menu with the stage 31 confirm and Trash flow", async () => {
    mem.seedFile(CHAT_PATH, readFileSync(V2, "utf8"));
    renderApp();
    await openChatFromHome("Chats", "Chat");
    await waitFor(() => expect(threadRow("Make it shorter")).toBeTruthy());
    fireEvent.contextMenu(threadRow("Make it shorter")!);
    expect(await screen.findByRole("menuitem", { name: "Open" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Open in new tab" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Rename" })).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete thread" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain(
      'Delete "Make it shorter"? Its own messages go to Trash as a chat you can restore.',
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete thread" }));
    await waitFor(() => expect(threadRows()).toHaveLength(0));
    expect(mem.trashCalls.some((path) => path.includes("Make it shorter"))).toBe(true);
  });
});

describe("stage 32 Part C: rename", () => {
  it("renames from the map tip, Escape writes nothing, and main has no Rename item", async () => {
    mem.seedFile(CHAT_PATH, readFileSync(V2, "utf8"));
    const original = originalV2();
    renderApp();
    await openChatFromHome("Chats", "Chat");
    await openThreads();

    fireEvent.contextMenu(ring("main (main)"));
    await screen.findByRole("menuitem", { name: "Open in new tab" });
    expect(screen.queryByRole("menuitem", { name: "Rename" })).toBeNull();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menuitem", { name: "Open in new tab" })).toBeNull());

    fireEvent.contextMenu(ring("Make it shorter"));
    await screen.findByRole("menuitem", { name: "Rename" });
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "Open in new tab",
      "Rename",
      "Promote to main",
      "Delete thread",
    ]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename" }));
    const input = await waitFor(() => {
      const found = activeWorkspace().querySelector<HTMLInputElement>(
        ".rd-tmap-tip input.rd-rename",
      );
      if (!found) throw new Error("No rename input");
      return found;
    });
    expect(input.value).toBe("Make it shorter");
    const writes = mem.writes.length;
    fireEvent.change(input, { target: { value: "Cancel me" } });
    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(() =>
      expect(activeWorkspace().querySelector(".rd-tmap-tip input.rd-rename")).toBeNull(),
    );
    expect(mem.writes.length).toBe(writes);

    fireEvent.contextMenu(ring("Make it shorter"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));
    const typing = await waitFor(() => {
      const found = activeWorkspace().querySelector<HTMLInputElement>(
        ".rd-tmap-tip input.rd-rename",
      );
      if (!found) throw new Error("No rename input");
      return found;
    });
    fireEvent.change(typing, { target: { value: "  Shorter plan  " } });
    fireEvent.keyDown(typing, { key: "Enter" });
    await waitFor(() =>
      expect(mem.writes.some((write) => write.contents.includes('"Shorter plan"'))).toBe(true),
    );
    const saved = savedChat();
    expect(saved.threads[1]!.name).toBe("Shorter plan");
    expect(saved.messages).toEqual(original.messages);
    expect(saved.receipts).toEqual(original.receipts);
    await waitFor(() => expect(ring("Shorter plan")).toBeTruthy());
    await waitFor(() => expect(threadRow("Shorter plan")).toBeTruthy());
  });

  it("renames from the sidebar row, Escape writes nothing, and the map updates", async () => {
    mem.seedFile(CHAT_PATH, readFileSync(V2, "utf8"));
    const original = originalV2();
    renderApp();
    await openChatFromHome("Chats", "Chat");
    await waitFor(() => expect(threadRow("Make it shorter")).toBeTruthy());

    fireEvent.contextMenu(threadRow("Make it shorter")!);
    expect(await screen.findByRole("menuitem", { name: "Open" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Open in new tab" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Rename" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Delete thread" })).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename" }));
    const sidebarRenameInput = async (): Promise<HTMLInputElement> =>
      waitFor(() => {
        const found = tree().querySelector<HTMLInputElement>(".rd-row--thread input.rd-rename");
        if (!found) throw new Error("No sidebar rename input");
        return found;
      });
    const input = await sidebarRenameInput();
    expect(input.value).toBe("Make it shorter");
    const writes = mem.writes.length;
    fireEvent.change(input, { target: { value: "Cancel me" } });
    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(() =>
      expect(tree().querySelector(".rd-row--thread input.rd-rename")).toBeNull(),
    );
    expect(mem.writes.length).toBe(writes);

    fireEvent.contextMenu(threadRow("Make it shorter")!);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));
    const typing = await sidebarRenameInput();
    fireEvent.change(typing, { target: { value: "Shorter plan" } });
    fireEvent.keyDown(typing, { key: "Enter" });
    await waitFor(() => expect(mem.writes.length).toBeGreaterThan(writes));
    await waitFor(() => expect(threadRow("Shorter plan")).toBeTruthy());
    const saved = savedChat();
    expect(saved.threads[1]!.name).toBe("Shorter plan");
    expect(saved.messages).toEqual(original.messages);
    expect(saved.receipts).toEqual(original.receipts);

    await openThreads();
    await waitFor(() => expect(ring("Shorter plan")).toBeTruthy());
  });
});

describe("stage 32 fix: rule 72 one copy per chat", () => {
  it("keeps both messages when two tabs send in one chat, and each tab shows both on main", async () => {
    mem.seedFile(CHAT_PATH, demoBranchedChat());
    renderApp();
    await openChatFromHome("Chats", "Chat");
    await waitFor(() =>
      expect(within(activeWorkspace()).getByText("Add a budget line of $500.")).toBeTruthy(),
    );
    await openSideThreadInNewTab("Make it shorter");
    await waitFor(() =>
      expect(within(activeWorkspace()).getByText("Doors open at nine. That is the launch.")).toBeTruthy(),
    );
    fireEvent.click(ring("main (main)"));
    await waitFor(() =>
      expect(within(activeWorkspace()).getByText("Add a budget line of $500.")).toBeTruthy(),
    );
    expect(chatTabs()).toHaveLength(2);

    await send("From tab two");
    await waitFor(() =>
      expect(savedChat().messages.some((message) => message.text === "From tab two")).toBe(true),
    );

    fireEvent.click(chatTabs()[0]!);
    await waitFor(() =>
      expect(within(activeWorkspace()).getByText("From tab two")).toBeTruthy(),
    );
    await send("From tab one");
    await waitFor(() => {
      const chat = savedChat();
      const main = threadPath(chat, chat.threads[0]!.id).map((message) => message.text);
      expect(main).toContain("From tab two");
      expect(main).toContain("From tab one");
    });

    for (const tab of chatTabs()) {
      fireEvent.click(tab);
      await waitFor(() => {
        const active = activeWorkspace();
        expect(within(active).getByText("From tab two")).toBeTruthy();
        expect(within(active).getByText("From tab one")).toBeTruthy();
      });
    }
  });

  it("keeps a sidebar thread rename after a send from a hidden tab", async () => {
    mem.seedFile(CHAT_PATH, demoBranchedChat());
    renderApp();
    await openChatFromHome("Chats", "Chat");
    await waitFor(() =>
      expect(within(activeWorkspace()).getByText("Add a budget line of $500.")).toBeTruthy(),
    );
    await openSideThreadInNewTab("Make it shorter");
    await waitFor(() =>
      expect(within(activeWorkspace()).getByText("Doors open at nine. That is the launch.")).toBeTruthy(),
    );
    fireEvent.click(chatTabs()[0]!);
    await waitFor(() =>
      expect(within(activeWorkspace()).getByText("Add a budget line of $500.")).toBeTruthy(),
    );

    await waitFor(() => expect(threadRow("Make it shorter")).toBeTruthy());
    fireEvent.contextMenu(threadRow("Make it shorter")!);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));
    const input = await waitFor(() => {
      const found = tree().querySelector<HTMLInputElement>(".rd-row--thread input.rd-rename");
      if (!found) throw new Error("No sidebar rename input");
      return found;
    });
    fireEvent.change(input, { target: { value: "Shorter name" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(threadRow("Shorter name")).toBeTruthy());

    fireEvent.click(chatTabs()[1]!);
    await waitFor(() =>
      expect(within(activeWorkspace()).getByText("Doors open at nine. That is the launch.")).toBeTruthy(),
    );
    await send("After rename on side");
    await waitFor(() => {
      const chat = savedChat();
      expect(chat.threads.find((thread) => thread.id === "thread-make-it-shorter")?.name).toBe(
        "Shorter name",
      );
      expect(chat.messages.some((message) => message.text === "After rename on side")).toBe(true);
    });
  });

  it("falls a hidden tab back to main after a sidebar thread delete, and its send does not restore the thread", async () => {
    mem.seedFile(CHAT_PATH, demoBranchedChat());
    renderApp();
    await openChatFromHome("Chats", "Chat");
    await waitFor(() =>
      expect(within(activeWorkspace()).getByText("Add a budget line of $500.")).toBeTruthy(),
    );
    await openSideThreadInNewTab("Make it shorter");
    await waitFor(() =>
      expect(within(activeWorkspace()).getByText("Doors open at nine. That is the launch.")).toBeTruthy(),
    );
    fireEvent.click(chatTabs()[0]!);
    await waitFor(() =>
      expect(within(activeWorkspace()).getByText("Add a budget line of $500.")).toBeTruthy(),
    );

    await waitFor(() => expect(threadRow("Make it shorter")).toBeTruthy());
    fireEvent.contextMenu(threadRow("Make it shorter")!);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete thread" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete thread" }));
    await waitFor(() => expect(threadRows()).toHaveLength(0));
    expect(savedChat().threads).toHaveLength(1);

    fireEvent.click(chatTabs()[1]!);
    await waitFor(() =>
      expect(within(activeWorkspace()).getByText("Add a budget line of $500.")).toBeTruthy(),
    );
    expect(
      within(activeWorkspace()).queryByText("Doors open at nine. That is the launch."),
    ).toBeNull();
    await send("After delete");
    await waitFor(() => {
      const chat = savedChat();
      expect(chat.threads).toHaveLength(1);
      expect(chat.messages.some((message) => message.text === "After delete")).toBe(true);
    });
  });

  it("shares expanded chats across tabs without a reload", async () => {
    mem.seedFile(CHAT_PATH, demoBranchedChat());
    mem.seedFile(
      "Chats/Other.grapple.json",
      demoBranchedChat("Other launch", "thread-other", "Other branch"),
    );
    mem.seedFile(
      "Chats/Third.grapple.json",
      demoBranchedChat("Third launch", "thread-third", "Third branch"),
    );
    renderApp();
    await openChatFromHome("Chats", "Chat");
    await waitFor(() =>
      expect(within(activeWorkspace()).getByText("Add a budget line of $500.")).toBeTruthy(),
    );
    await openRowFromHome("Other");
    await waitFor(() =>
      expect(within(activeWorkspace()).getByText("Add a budget line of $500.")).toBeTruthy(),
    );
    await openRowFromHome("Third");
    await waitFor(() => expect(treeRow("Chat")!.querySelector(".rd-row-threads")).toBeTruthy());

    fireEvent.click(treeRow("Chat")!.querySelector(".rd-row-threads") as HTMLElement);
    await waitFor(() => expect(treeRow("Chat")!.querySelector(".rd-row-threads")).toBeNull());
    expect(threadRow("Make it shorter")).toBeTruthy();

    fireEvent.click(tabNamed("Other launch"));
    await waitFor(() => expect(threadRow("Make it shorter")).toBeTruthy());
    expect(treeRow("Chat")!.querySelector(".rd-row-threads")).toBeNull();
  });
});
