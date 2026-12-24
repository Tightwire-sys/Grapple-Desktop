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
import { flushPrefs, resetPrefsForTests } from "./prefs";
import { MemoryLibrary } from "./test-utils/memory-library";
import { streamingAnthropicSend, TEST_LAST_MODEL } from "./test-utils/fake-anthropic";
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

async function openChatFromHome(folder: string | null, name: string): Promise<void> {
  if (folder !== null) {
    fireEvent.doubleClick(await fileRow(folder));
  }
  const row = await fileRow(name);
  await act(async () => {
    fireEvent.doubleClick(row);
    await new Promise((resolve) => setTimeout(resolve, 0));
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

function threadRows(): HTMLElement[] {
  return [...activeWorkspace().querySelectorAll<HTMLElement>(".rd-tmap-node")];
}

function threadRing(name: string): HTMLElement {
  const node = threadRows().find((item) => item.getAttribute("aria-label") === name);
  if (!node) throw new Error(`No thread ring ${name}`);
  return node;
}

function latestChat(): ChatFile {
  const last = mem.writes[mem.writes.length - 1];
  if (!last) throw new Error("No chat write yet.");
  const parsed = parseChat(last.contents);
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
  window.localStorage.setItem("grapple.lastModel.v1", TEST_LAST_MODEL);
  clearChatFactsCache();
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

describe("stage 30: right pane tabs and Threads list", () => {
  it("has Receipt and Threads tabs, lists the threads with no cost, and remembers the pane tab", async () => {
    mem.seedFile(CHAT_PATH, readFileSync(V2, "utf8"));
    renderApp();
    await openChatFromHome("Chats", "Chat");
    await waitFor(() =>
      expect(screen.getAllByTestId("assistant-message")).toHaveLength(2),
    );

    const tablist = within(rightPane()).getByRole("tablist", { name: "Right pane" });
    const tabs = within(tablist).getAllByRole("tab");
    expect(tabs).toHaveLength(3);
    expect(tabs[0]!.textContent).toMatch(/receipt/i);
    expect(tabs[1]!.textContent).toMatch(/threads/i);
    expect(tabs[2]!.textContent).toMatch(/memory/i);
    expect(tabs[0]!.getAttribute("aria-selected")).toBe("true");
    expect(tabs[1]!.getAttribute("aria-selected")).toBe("false");
    expect(tabs[2]!.getAttribute("aria-selected")).toBe("false");
    for (const tab of tabs) {
      expect(tab.querySelector('svg[width="16"][height="16"]')).toBeTruthy();
    }
    expect(within(rightPane()).getByRole("button", { name: /hide/i })).toBeTruthy();

    fireEvent.click(paneTab(/threads/i));
    expect(paneTab(/threads/i).getAttribute("aria-selected")).toBe("true");
    const map = activeWorkspace().querySelector(".rd-tmap-wrap");
    expect(map).toBeTruthy();
    expect(map?.querySelector(".rd-tmap svg")).toBeTruthy();
    const rows = threadRows();
    expect(rows).toHaveLength(2);
    expect(rows[0]!.getAttribute("aria-label")).toBe("main (main)");
    expect(rows[0]!.getAttribute("aria-current")).toBe("true");
    expect(rows[1]!.getAttribute("aria-label")).toBe("Make it shorter");
    expect(map?.textContent).not.toMatch(/¢/);
    expect(map?.querySelector(".rd-tmap-open-name")?.textContent).toBe("main (main)");
    expect(map?.querySelector(".rd-threads-hint")).toBeNull();

    await flushPrefs();
    const paneWrites = vi
      .mocked(settingsWrite)
      .mock.calls.map((call) => call[0])
      .filter((text) => text.includes("grapple.panes.v1"));
    expect(paneWrites.length).toBeGreaterThan(0);
    const saved = JSON.parse(paneWrites[paneWrites.length - 1]!) as {
      values: Record<string, string>;
    };
    expect(JSON.parse(saved.values["grapple.panes.v1"]!).tab).toBe("threads");
  });

  it("shows both icons on the collapsed rail and reopens on the chosen tab", async () => {
    mem.seedFile(CHAT_PATH, readFileSync(V2, "utf8"));
    renderApp();
    await openChatFromHome("Chats", "Chat");
    await screen.findAllByTestId("assistant-message");

    fireEvent.click(within(rightPane()).getByRole("button", { name: /hide/i }));
    const rail = activeWorkspace().querySelector(".rd-rail") as HTMLElement;
    expect(rail).toBeTruthy();
    expect(within(rail).getByRole("button", { name: "Show receipt" })).toBeTruthy();
    const showThreads = within(rail).getByRole("button", { name: /show threads/i });
    fireEvent.click(showThreads);
    expect(paneTab(/threads/i).getAttribute("aria-selected")).toBe("true");
    expect(activeWorkspace().querySelector(".rd-tmap")).toBeTruthy();
  });

  it("switches histories between main and a side thread and names the thread on the receipt", async () => {
    mem.seedFile(CHAT_PATH, readFileSync(V2, "utf8"));
    renderApp();
    await openChatFromHome("Chats", "Chat");
    await waitFor(() =>
      expect(screen.getAllByTestId("assistant-message")).toHaveLength(2),
    );
    expect(screen.queryByText("Doors open at nine. That is the launch.")).toBeNull();
    expect(screen.queryByText("Add a budget line of $500.")).toBeTruthy();

    fireEvent.click(paneTab(/threads/i));
    fireEvent.click(threadRing("Make it shorter"));
    await waitFor(() =>
      expect(screen.getByText("Doors open at nine. That is the launch.")).toBeTruthy(),
    );
    expect(screen.queryByText("Add a budget line of $500.")).toBeNull();

    fireEvent.click(
      screen.getAllByTestId("assistant-message")[1]!.querySelector(".rd-receipt-link") as HTMLElement,
    );
    await waitFor(() =>
      expect(paneTab(/receipt/i).getAttribute("aria-selected")).toBe("true"),
    );
    const slip = activeWorkspace().querySelector(".t-slip") as HTMLElement;
    const threadLine = [...slip.querySelectorAll(".t-line")].find(
      (line) => line.querySelector(".k")?.textContent === "Thread",
    );
    expect(threadLine?.querySelector(".v")?.textContent).toBe("Make it shorter");

    fireEvent.click(paneTab(/threads/i));
    fireEvent.click(threadRing("main (main)"));
    await waitFor(() =>
      expect(screen.getByText("Add a budget line of $500.")).toBeTruthy(),
    );
    expect(screen.queryByText("Doors open at nine. That is the launch.")).toBeNull();
    fireEvent.click(
      screen.getAllByTestId("assistant-message")[1]!.querySelector(".rd-receipt-link") as HTMLElement,
    );
    await waitFor(() =>
      expect(paneTab(/receipt/i).getAttribute("aria-selected")).toBe("true"),
    );
    const mainSlip = activeWorkspace().querySelector(".t-slip") as HTMLElement;
    const mainThreadLine = [...mainSlip.querySelectorAll(".t-line")].find(
      (line) => line.querySelector(".k")?.textContent === "Thread",
    );
    expect(mainThreadLine?.querySelector(".v")?.textContent).toBe("main");
  });

  it("opens a thread from its row menu in a new tab through the one door", async () => {
    mem.seedFile(CHAT_PATH, readFileSync(V2, "utf8"));
    renderApp();
    await openChatFromHome("Chats", "Chat");
    await screen.findAllByTestId("assistant-message");
    fireEvent.click(paneTab(/threads/i));

    fireEvent.contextMenu(threadRing("Make it shorter"));
    const item = await screen.findByRole("menuitem", { name: "Open in new tab" });
    fireEvent.click(item);
    await waitFor(() =>
      expect(within(screen.getByRole("tablist", { name: "Tabs" })).getAllByRole("tab")).toHaveLength(
        3,
      ),
    );
    expect(screen.getByRole("tablist", { name: "Tabs" }).querySelectorAll(".rd-tab")).toHaveLength(
      2,
    );
    expect(screen.getByText("Doors open at nine. That is the launch.")).toBeTruthy();
  });
});

describe("stage 30: branching", () => {
  it("offers branch on finished replies only, opens a draft, and Escape drops it with nothing written", async () => {
    mem.seedFile(CHAT_PATH, readFileSync(V1, "utf8"));
    renderApp();
    await openChatFromHome("Chats", "Chat");
    await waitFor(() =>
      expect(screen.getAllByTestId("assistant-message")).toHaveLength(2),
    );

    const replies = screen.getAllByTestId("assistant-message");
    for (const reply of replies) {
      const button = reply.querySelector(".rd-msg-branch") as HTMLButtonElement;
      expect(button).toBeTruthy();
      expect(button.textContent).toBe("Branch");
      expect(button.querySelector('[data-icon="branch-16"]')).toBeTruthy();
      expect(button.getAttribute("aria-pressed")).toBe("false");
      expect(button.getAttribute("title")).toBe("Branch from this reply");
    }
    const writesBefore = mem.writes.length;
    fireEvent.contextMenu(replies[0]!);
    const menuItem = await screen.findByRole("menuitem", { name: "Branch from this reply" });
    fireEvent.click(menuItem);

    await waitFor(() =>
      expect(activeWorkspace().querySelector(".rd-branch-mark")?.textContent).toBe(
        "branched here",
      ),
    );
    expect(screen.getAllByTestId("assistant-message")).toHaveLength(1);
    expect(screen.getAllByTestId("user-message")).toHaveLength(1);
    const marked = screen.getAllByTestId("assistant-message")[0]!;
    expect(marked.querySelector(".rd-msg-branch")?.getAttribute("aria-pressed")).toBe("true");
    expect(activeWorkspace().querySelector(".t-composer-input")).toBe(document.activeElement);
    expect(mem.writes.length).toBe(writesBefore);
    fireEvent.click(paneTab(/threads/i));
    expect(threadRows()).toHaveLength(1);

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() =>
      expect(activeWorkspace().querySelector(".rd-branch-mark")).toBeNull(),
    );
    expect(screen.getAllByTestId("assistant-message")).toHaveLength(2);
    expect(
      screen.getAllByTestId("assistant-message")[0]!.querySelector(".rd-msg-branch")?.getAttribute(
        "aria-pressed",
      ),
    ).toBe("false");
    expect(mem.writes.length).toBe(writesBefore);

    fireEvent.click(
      screen.getAllByTestId("assistant-message")[0]!.querySelector(".rd-msg-branch") as HTMLElement,
    );
    await waitFor(() => expect(activeWorkspace().querySelector(".rd-branch-mark")).toBeTruthy());
    fireEvent.click(threadRing("main (main)"));
    await waitFor(() => expect(activeWorkspace().querySelector(".rd-branch-mark")).toBeNull());
    expect(mem.writes.length).toBe(writesBefore);
  });

  it("has no branch action on a reply while it streams, and has one once it finishes", async () => {
    let pending: Array<() => void> = [];
    let open = false;
    const sleep = (): Promise<void> => {
      if (open) return Promise.resolve();
      return new Promise<void>((resolve) => pending.push(resolve));
    };
    renderApp(makeDeps({ sleep }));
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    typeInComposer("Hello");
    await act(async () => {
      pressInComposer("Enter");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const streamingReply = screen.getByTestId("assistant-message");
    expect(streamingReply.querySelector(".rd-msg-branch")).toBeNull();
    await act(async () => {
      open = true;
      const waiting = pending;
      pending = [];
      for (const resolve of waiting) resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() =>
      expect(screen.getByTestId("assistant-message").querySelector(".rd-msg-branch")).toBeTruthy(),
    );
  });

  it("commits a branch on first send with its derived name, reply model, head and receipt thread", async () => {
    mem.seedFile(CHAT_PATH, readFileSync(V1, "utf8"));
    renderApp();
    await openChatFromHome("Chats", "Chat");
    await waitFor(() =>
      expect(screen.getAllByTestId("assistant-message")).toHaveLength(2),
    );
    const slipBefore = activeWorkspace().querySelector(".t-slip") as HTMLElement;
    expect(
      [...slipBefore.querySelectorAll(".t-line")].some(
        (line) => line.querySelector(".k")?.textContent === "Thread",
      ),
    ).toBe(false);

    fireEvent.click(
      screen.getAllByTestId("assistant-message")[0]!.querySelector(".rd-msg-branch") as HTMLElement,
    );
    await waitFor(() =>
      expect(within(activeWorkspace()).getByRole("button", { name: /Demo \(removed\)/ })).toBeTruthy(),
    );
    fireEvent.click(document.querySelector(".t-composer .t-model") as HTMLButtonElement);
    fireEvent.click(await screen.findByRole("option", { name: /Claude Haiku 5\.5/ }));
    await send("Try a different intro");

    await waitFor(() =>
      expect(mem.writes.some((write) => write.contents.includes('"grapple": 2'))).toBe(true),
    );
    const chat = latestChat();
    expect(chat.threads).toHaveLength(2);
    const side = chat.threads[1]!;
    expect(side).toMatchObject({
      name: "Try a different intro",
      forkedFrom: "msg-2",
      model: { provider: "anthropic", id: "claude-haiku-5-5" },
    });
    expect(side.head).not.toBeNull();
    const path = threadPath(chat, side.id);
    expect(path.map((message) => message.id)).toEqual([
      "msg-1",
      "msg-2",
      path[2]!.id,
      path[3]!.id,
    ]);
    expect(path[2]).toMatchObject({ role: "user", text: "Try a different intro", parentId: "msg-2" });
    expect(path[3]).toMatchObject({ role: "assistant", parentId: path[2]!.id });
    const main = chat.threads[0]!;
    expect(main.head).toBe("msg-4");
    expect(main.updatedAt).toBe("2026-12-01T21:53:03.220Z");
    expect(main.model).toEqual({ provider: "anthropic", id: "claude-haiku-5-5" });
    expect(side.updatedAt).toBe(path[3]!.createdAt);
    const replyReceiptId = path[3]!.receiptId!;
    expect(chat.receipts[replyReceiptId]?.threadId).toBe(side.id);

    const slip = activeWorkspace().querySelector(".t-slip") as HTMLElement;
    const threadLine = [...slip.querySelectorAll(".t-line")].find(
      (line) => line.querySelector(".k")?.textContent === "Thread",
    );
    expect(threadLine?.querySelector(".v")?.textContent).toBe("Try a different intro");

    fireEvent.click(paneTab(/threads/i));
    expect(threadRows()).toHaveLength(2);
    expect(threadRing("Try a different intro").getAttribute("aria-current")).toBe("true");
    expect(activeWorkspace().querySelector(".rd-tmap-open-name")?.textContent).toBe(
      "Try a different intro",
    );

    fireEvent.click(threadRing("main (main)"));
    await waitFor(() =>
      expect(screen.getByText("Start with the room, not the product.", { exact: false })).toBeTruthy(),
    );
    expect(activeWorkspace().querySelector(".t-composer .t-model")?.textContent).toContain(
      "Claude Haiku 5.5",
    );
  });

  it("never loses or moves earlier messages through branch, send and switch (rule 70)", async () => {
    mem.seedFile(CHAT_PATH, readFileSync(V1, "utf8"));
    const original = JSON.parse(readFileSync(V1, "utf8")) as {
      messages: Array<Record<string, unknown>>;
    };
    renderApp();
    await openChatFromHome("Chats", "Chat");
    await waitFor(() =>
      expect(screen.getAllByTestId("assistant-message")).toHaveLength(2),
    );

    fireEvent.click(
      screen.getAllByTestId("assistant-message")[0]!.querySelector(".rd-msg-branch") as HTMLElement,
    );
    await waitFor(() => expect(activeWorkspace().querySelector(".rd-branch-mark")).toBeTruthy());
    fireEvent.click(document.querySelector(".t-composer .t-model") as HTMLButtonElement);
    fireEvent.click(await screen.findByRole("option", { name: /Claude Haiku 5\.5/ }));
    await send("First branch");
    await waitFor(() =>
      expect(mem.writes.some((write) => write.contents.includes('"grapple": 2'))).toBe(true),
    );

    fireEvent.click(paneTab(/threads/i));
    fireEvent.click(threadRing("main (main)"));
    await waitFor(() =>
      expect(screen.getByText("Start with the room, not the product.", { exact: false })).toBeTruthy(),
    );
    const mainReply = screen
      .getAllByTestId("assistant-message")
      .find((reply) => reply.textContent?.includes("Start with the room"));
    expect(mainReply).toBeTruthy();
    fireEvent.click(mainReply!.querySelector(".rd-msg-branch") as HTMLElement);
    await waitFor(() => expect(activeWorkspace().querySelector(".rd-branch-mark")).toBeTruthy());
    await send("Second branch");
    await waitFor(() => {
      const chat = latestChat();
      expect(chat.threads).toHaveLength(3);
    });

    const chat = latestChat();
    for (const old of original.messages) {
      const found = chat.messages.find((message) => message.id === old.id);
      expect(found, `message ${String(old.id)} survived`).toMatchObject(old);
    }
    expect(chat.threads.map((thread) => thread.name)).toEqual([
      "main",
      "First branch",
      "Second branch",
    ]);
    expect(chat.messages.map((message) => message.id).sort()).toEqual(
      [...new Set(chat.messages.map((message) => message.id))].sort(),
    );
    for (const thread of chat.threads) {
      expect(threadPath(chat, thread.id).length).toBeGreaterThan(0);
    }

    const pathsBefore = Object.fromEntries(
      chat.threads.map((thread) => [thread.id, threadPath(chat, thread.id).map((m) => m.id)]),
    );
    const firstId = chat.threads.find((thread) => thread.name === "First branch")!.id;
    const secondId = chat.threads.find((thread) => thread.name === "Second branch")!.id;
    const beforePromote = structuredClone(chat.messages);

    fireEvent.click(threadRing("First branch"));
    await waitFor(() =>
      expect(activeWorkspace().querySelector(".rd-tmap-open-name")?.textContent).toBe(
        "First branch",
      ),
    );
    const writesBeforePromote = mem.writes.length;
    fireEvent.click(within(activeWorkspace()).getByRole("button", { name: "Promote to main" }));
    await waitFor(() => expect(mem.writes.length).toBeGreaterThan(writesBeforePromote));
    const promoted = latestChat();
    expect(promoted.threads[0]).toMatchObject({ id: firstId, name: "main" });
    expect(promoted.messages).toEqual(beforePromote);
    for (const thread of promoted.threads) {
      expect(threadPath(promoted, thread.id).map((m) => m.id)).toEqual(pathsBefore[thread.id]);
    }

    fireEvent.click(threadRing("Second branch"));
    await waitFor(() =>
      expect(activeWorkspace().querySelector(".rd-tmap-open-name")?.textContent).toBe(
        "Second branch",
      ),
    );
    fireEvent.click(within(activeWorkspace()).getByRole("button", { name: "Delete thread" }));
    const dialog = await screen.findByRole("alertdialog");
    const writesBeforeDelete = mem.writes.length;
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete thread" }));
    await waitFor(() => expect(mem.writes.length).toBeGreaterThan(writesBeforeDelete + 1));
    const remaining = latestChat();
    const remainingThreads = promoted.threads.filter((thread) => thread.id !== secondId);
    const remainingIds = new Set(
      remainingThreads.flatMap((thread) =>
        threadPath(promoted, thread.id).map((message) => message.id),
      ),
    );
    expect(remaining.threads.map((thread) => thread.id)).toEqual(
      remainingThreads.map((thread) => thread.id),
    );
    expect(remaining.messages).toEqual(
      promoted.messages.filter((message) => remainingIds.has(message.id)),
    );
    const removedWrite = mem.writes.find((write) =>
      write.contents.includes('"title": "' + promoted.title + ', Second branch"'),
    );
    expect(removedWrite).toBeTruthy();
    const removed = parseChat(removedWrite!.contents);
    expect(removed.ok).toBe(true);
    if (removed.ok) {
      expect(removed.chat.messages.map((message) => message.id)).toEqual(
        threadPath(promoted, secondId).map((message) => message.id),
      );
      for (const message of removed.chat.messages) {
        const old = promoted.messages.find((item) => item.id === message.id);
        expect(message).toMatchObject({
          id: old?.id,
          parentId: old?.parentId,
          text: old?.text,
        });
      }
    }
    const allSurviving = new Map(
      [...remaining.messages, ...(removed.ok ? removed.chat.messages : [])].map((message) => [
        message.id,
        message,
      ]),
    );
    for (const originalMessage of beforePromote) {
      expect(allSurviving.get(originalMessage.id)).toMatchObject({
        id: originalMessage.id,
        parentId: originalMessage.parentId,
        text: originalMessage.text,
      });
    }
  });

  it("switches the model on a side thread only", async () => {
    mem.seedFile(CHAT_PATH, readFileSync(V2, "utf8"));
    renderApp();
    await openChatFromHome("Chats", "Chat");
    await waitFor(() =>
      expect(screen.getAllByTestId("assistant-message")).toHaveLength(2),
    );
    fireEvent.click(paneTab(/threads/i));
    fireEvent.click(threadRing("Make it shorter"));
    await waitFor(() =>
      expect(screen.getByText("Doors open at nine. That is the launch.")).toBeTruthy(),
    );

    fireEvent.click(activeWorkspace().querySelector(".t-composer .t-model") as HTMLButtonElement);
    fireEvent.click(await screen.findByRole("option", { name: /Claude Sonnet 5\.5/ }));
    await waitFor(() =>
      expect(activeWorkspace().querySelector(".t-composer .t-model")?.textContent).toContain(
        "Claude Sonnet 5.5",
      ),
    );
    await send("Try the side model");
    await waitFor(() => expect(mem.writes.length).toBeGreaterThan(0));
    const chat = latestChat();
    expect(chat.threads.find((thread) => thread.id === "main")?.model).toEqual({
      provider: "anthropic",
      id: "claude-haiku-5-5",
    });
    expect(
      chat.threads.find((thread) => thread.id === "thread-make-it-shorter")?.model,
    ).toEqual({ provider: "anthropic", id: "claude-sonnet-5-5" });

    fireEvent.click(paneTab(/threads/i));
    fireEvent.click(threadRing("main (main)"));
    await waitFor(() =>
      expect(activeWorkspace().querySelector(".t-composer .t-model")?.textContent).toContain(
        "Claude Haiku 5.5",
      ),
    );
  });

  it("shows no branch action on a streaming reply or an error", async () => {
    const errorChat = readFileSync(V2, "utf8").replace(
      /"stopReason": "end_turn"/g,
      '"error": {"kind": "no_key", "message": "Add a key."}',
    );
    mem.seedFile(CHAT_PATH, errorChat);
    renderApp();
    await openChatFromHome("Chats", "Chat");
    await waitFor(() =>
      expect(screen.getAllByTestId("assistant-message")).toHaveLength(2),
    );
    for (const reply of screen.getAllByTestId("assistant-message")) {
      expect(reply.querySelector(".rd-msg-branch")).toBeNull();
      fireEvent.contextMenu(reply);
      expect(screen.queryByRole("menuitem", { name: "Branch from this reply" })).toBeNull();
      fireEvent.keyDown(document, { key: "Escape" });
    }
  });

  it("reopens a saved tab on its remembered thread and opens other chats on main", async () => {
    mem.seedFile(CHAT_PATH, readFileSync(V2, "utf8"));
    window.localStorage.setItem(
      "grapple.tabs.v1",
      JSON.stringify({
        version: 1,
        active: 0,
        tabs: [{ kind: "chat", path: CHAT_PATH, thread: "thread-make-it-shorter" }],
      }),
    );
    renderApp();
    await waitFor(() =>
      expect(screen.getByText("Doors open at nine. That is the launch.")).toBeTruthy(),
    );
    expect(screen.queryByText("Add a budget line of $500.")).toBeNull();
    await flushPrefs();
    expect(settingsStore).toContain("thread-make-it-shorter");

    cleanup();
    resetPrefsForTests();
    window.localStorage.clear();
    renderApp();
    fireEvent.click(screen.getByRole("tab", { name: "Home" }));
    await openChatFromHome("Chats", "Chat");
    await waitFor(() =>
      expect(screen.getByText("Add a budget line of $500.")).toBeTruthy(),
    );
    expect(screen.queryByText("Doors open at nine. That is the launch.")).toBeNull();
  });
});
