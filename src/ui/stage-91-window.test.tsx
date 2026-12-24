// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import App from "./App";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import { parseChat, serializeChat } from "../core/chat-file";
import type { ChatFile, ChatMessage } from "../core/chat-file";
import type { Receipt } from "../core/types";
import { getAppInfo } from "../ipc/app";
import { deleteKey, keyStatus } from "../ipc/keys";
import { cancelSend } from "../ipc/send";
import { openRouterModels } from "../ipc/openrouter";
import { chatExport, fileExport, fileReveal, openLink } from "../ipc/export";
import { attachmentGet } from "../ipc/attachments";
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
import { skillsList } from "../ipc/skills";
import { mcpList } from "../ipc/mcp";
import { clearChatFactsCache } from "./files/chat-facts";
import { clearThreadSummaryCache } from "./files/thread-summary";
import { resetChatStore } from "./files/chat-store";
import { MemoryLibrary } from "./test-utils/memory-library";
import { TEST_LAST_MODEL } from "./test-utils/fake-anthropic";
import { resetStartupForTest } from "./pixels/StartupOverlay";
import { hydratePrefs, resetPrefsForTests } from "./prefs";
import { resetDraftsForTests } from "./files/drafts";
import { typeInComposer } from "./test-utils/composer";

vi.mock("./Markdown", () => ({
  default: ({ text }: { text: string }) => <div className="md-test">{text}</div>,
}));
vi.mock("../ipc/app", () => ({ getAppInfo: vi.fn() }));
vi.mock("../ipc/keys", () => ({ keyStatus: vi.fn(), saveKey: vi.fn(), deleteKey: vi.fn() }));
vi.mock("../ipc/send", () => ({ send: vi.fn(), cancelSend: vi.fn() }));
vi.mock("../ipc/openrouter", () => ({
  openRouterModels: vi.fn(),
  openRouterSignIn: vi.fn(),
  cancelOpenRouterSignIn: vi.fn(),
  openOpenRouterKeys: vi.fn(),
}));
vi.mock("../ipc/skills", () => ({
  skillsList: vi.fn(),
  skillsRead: vi.fn(),
  skillsWrite: vi.fn(),
  skillsTrash: vi.fn(),
}));
vi.mock("../ipc/mcp", () => ({
  mcpList: vi.fn(),
  mcpServerReady: vi.fn(),
  mcpCall: vi.fn(),
  mcpCancelCall: vi.fn(),
}));
vi.mock("../ipc/attachments", () => ({
  attachmentPut: vi.fn(),
  attachmentGet: vi.fn(),
  attachmentPick: vi.fn(),
}));
vi.mock("../ipc/export", () => ({
  chatExport: vi.fn(),
  fileExport: vi.fn(),
  fileReveal: vi.fn(),
  openLink: vi.fn(),
}));
vi.mock("../ipc/library", () => ({
  libraryRoot: vi.fn(),
  libraryList: vi.fn(),
  libraryRead: vi.fn(),
  libraryWrite: vi.fn(),
  libraryReadBytes: vi.fn(),
  librarySize: vi.fn(),
  toolWrite: vi.fn(),
  memoryRead: vi.fn(),
  memoryWrite: vi.fn(),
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
  settingsRead: vi.fn(),
  settingsWrite: vi.fn(),
  undoPut: vi.fn(),
  undoGet: vi.fn(),
}));

const NOW = "2026-12-20T12:00:00.000Z";
const CHAT_PATH = "Chats/Test.grapple.json";
let mem: MemoryLibrary;

function chatMessage(
  id: string,
  parentId: string | null,
  role: "user" | "assistant",
  text: string,
  extra: Partial<ChatMessage> = {},
): ChatMessage {
  return { id, parentId, role, text, createdAt: NOW, ...extra };
}

function receipt(): Receipt {
  return {
    id: "r1",
    provider: "anthropic",
    model: "claude-sonnet-5-5",
    startedAt: NOW,
    finishedAt: "2026-12-20T12:00:04.200Z",
    request: { url: "https://api.anthropic.com/v1/messages", headers: {}, body: "{}" },
    response: { status: 200, stopReason: "end_turn" },
    usage: { inputTokens: 4_705, outputTokens: 164, cacheReadTokens: 4_208 },
  };
}

function sampleChat(title = "Test"): ChatFile {
  const imageSha = "a".repeat(64);
  return {
    grapple: 2,
    id: "chat-1",
    title,
    createdAt: NOW,
    updatedAt: NOW,
    threads: [
      {
        id: "main",
        name: "main",
        head: "a1",
        forkedFrom: null,
        model: { provider: "anthropic", id: "claude-sonnet-5-5" },
        createdAt: NOW,
        updatedAt: NOW,
      },
    ],
    messages: [
      chatMessage("u1", null, "user", "Four nights in this flat.", {
        images: [
          {
            sha256: imageSha,
            ext: "png",
            mediaType: "image/png",
            bytes: 10,
            name: "flat.png",
            width: 10,
            height: 10,
          },
        ],
        files: [
          {
            sha256: "c".repeat(64),
            ext: "txt",
            name: "budget.csv",
            bytes: 10,
            kind: "text",
          },
        ],
      }),
      chatMessage("a1", "u1", "assistant", "The answer is **$1,658**.", {
        receiptId: "r1",
        rounds: [
          {
            text: "",
            calls: [
              {
                id: "t1",
                name: "read_file",
                input: { path: "Thesis/budget.csv" },
                result: { content: "secret result", isError: false },
                state: "done",
              },
            ],
          },
        ],
      }),
    ],
    receipts: { r1: receipt() },
  };
}

function seedChat(path: string, chat: ChatFile): void {
  const text = serializeChat(chat);
  if (!text.ok) throw new Error(text.error.message);
  const parent = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
  if (parent.length > 0 && !mem.has(parent)) {
    const parts = parent.split("/");
    let current = "";
    for (const part of parts) {
      current = current.length === 0 ? part : `${current}/${part}`;
      if (!mem.has(current)) mem.seedFolder(current);
    }
  }
  mem.seedFile(path, text.text);
}

function makeDeps(send: ReplyDeps["send"] = async () => {}): ReplyDeps {
  let next = 0;
  return {
    now: () => NOW,
    sleep: async () => {},
    newId: () => `id-${++next}`,
    send,
  };
}

function renderApp(deps: ReplyDeps = makeDeps()) {
  return render(
    <ReplyDepsProvider deps={deps}>
      <App />
    </ReplyDepsProvider>,
  );
}

async function openChat(title = "Test", path = CHAT_PATH): Promise<void> {
  const home = await screen.findByTestId("home-view");
  const folderName = path.includes("/") ? `${path.slice(0, path.lastIndexOf("/"))}/` : null;
  let root = home;
  if (folderName !== null) {
    const folder = await waitFor(() => {
      const found = [...home.querySelectorAll<HTMLElement>(".rd-frow")].find(
        (row) => row.querySelector(".rd-frow-name > span:last-child")?.textContent === folderName,
      );
      if (!found) throw new Error(`No ${folderName} folder`);
      return found;
    });
    fireEvent.doubleClick(folder);
    root = home;
  }
  const row = await waitFor(() => {
    const found = [...root.querySelectorAll<HTMLElement>(".rd-frow")].find(
      (item) => item.querySelector(".rd-frow-name > span:last-child")?.textContent === title,
    );
    if (!found) throw new Error(`No ${title} chat`);
    return found;
  });
  await act(async () => {
    fireEvent.doubleClick(row);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await waitFor(() =>
    expect(screen.getAllByTestId("assistant-message").length).toBeGreaterThan(0),
  );
}

function savedChat(path = CHAT_PATH): ChatFile {
  const raw = [...mem.writes].reverse().find((write) => write.path === path);
  const parsed = parseChat(raw?.contents ?? mem.read(path));
  if (!parsed.ok) throw new Error(parsed.error.message);
  return parsed.chat;
}

function srcdocOf(iframe: HTMLIFrameElement): string {
  return iframe.getAttribute("srcdoc") ?? "";
}

function preview(): HTMLIFrameElement {
  return screen.getByTitle("Preview of the exported chat") as HTMLIFrameElement;
}

async function exportFromTitleMenu(): Promise<void> {
  const head = document.querySelector<HTMLElement>(".t-chat-head")!;
  fireEvent.contextMenu(head, { clientX: 40, clientY: 40 });
  const item = await screen.findByRole("menuitem", { name: /Export/ });
  await act(async () => {
    fireEvent.click(item);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await screen.findByRole("dialog", { name: "Export this chat" });
}

async function waitReady(): Promise<void> {
  await waitFor(() => {
    const save = screen.getByRole("button", { name: "Save…" }) as HTMLButtonElement;
    expect(save.disabled).toBe(false);
  });
}

beforeEach(() => {
  resetStartupForTest();
  resetPrefsForTests();
  resetDraftsForTests();
  hydratePrefs({});
  resetChatStore();
  window.localStorage.clear();
  window.localStorage.setItem("grapple.lastModel.v1", TEST_LAST_MODEL);
  window.localStorage.setItem("grapple.chatNaming.v1", "off");
  clearChatFactsCache();
  clearThreadSummaryCache();
  mem = new MemoryLibrary();
  mem.seedFolder("Chats");
  mem.desktopText = JSON.stringify({ version: 1, pins: [], boxes: [] });
  vi.mocked(getAppInfo).mockResolvedValue({ name: "Grapple", version: "0.1.0" });
  vi.mocked(keyStatus).mockImplementation(async (provider: string) => provider === "anthropic");
  vi.mocked(deleteKey).mockResolvedValue(undefined);
  vi.mocked(cancelSend).mockResolvedValue(undefined);
  vi.mocked(openRouterModels).mockResolvedValue('{"data":[]}');
  vi.mocked(skillsList).mockResolvedValue([]);
  vi.mocked(mcpList).mockResolvedValue({ servers: [], configError: null });
  vi.mocked(attachmentGet).mockResolvedValue("iVBORw0KGgo=");
  vi.mocked(chatExport).mockResolvedValue(true);
  vi.mocked(fileExport).mockResolvedValue(undefined);
  vi.mocked(fileReveal).mockResolvedValue(undefined);
  vi.mocked(openLink).mockResolvedValue(undefined);
  vi.mocked(libraryRoot).mockResolvedValue("/Users/test/Documents/Grapple");
  vi.mocked(libraryList).mockImplementation(async (dir) => mem.listEntries(dir));
  vi.mocked(libraryRead).mockImplementation(async (path) => mem.read(path));
  vi.mocked(libraryWrite).mockImplementation(async (path, contents) => mem.write(path, contents));
  vi.mocked(librarySize).mockImplementation(async (path) => mem.read(path).length);
  vi.mocked(toolWrite).mockImplementation(async (path, contents) => mem.write(path, contents));
  vi.mocked(memoryRead).mockResolvedValue("");
  vi.mocked(memoryWrite).mockResolvedValue(undefined);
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
  vi.mocked(settingsRead).mockResolvedValue("");
  vi.mocked(settingsWrite).mockResolvedValue(undefined);
  vi.mocked(undoPut).mockResolvedValue(undefined);
  vi.mocked(undoGet).mockResolvedValue("");
});

afterEach(() => {
  cleanup();
  resetPrefsForTests();
  resetDraftsForTests();
  vi.clearAllMocks();
});

describe("stage 91: the export window", () => {
  it("previews the exact saved string and applies the switches and size at once", async () => {
    seedChat(CHAT_PATH, sampleChat());
    renderApp();
    await openChat();
    const writesBefore = mem.writes.length;
    await exportFromTitleMenu();
    await waitReady();
    const iframe = preview();
    expect(iframe.getAttribute("sandbox")).toBe("");
    let html = srcdocOf(iframe);
    expect(html).toContain("<!doctype html>");
    expect(html).toContain("The answer is <strong>$1,658</strong>.");
    expect(html).toContain("Inspect receipt");
    expect(html).toContain('data-receipts="on"');
    expect(html).toContain('data-images="on"');
    expect(html).toContain('data-steps="off"');
    expect(html).not.toContain("Read budget.csv");
    expect(html).toContain('src="data:image/png;base64,iVBORw0KGgo="');
    expect(screen.getByRole("switch", { name: "Receipts" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("switch", { name: "Images" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("switch", { name: "Steps" }).getAttribute("aria-checked")).toBe("false");
    const sizeText = () => document.querySelector(".rd-export-foot > span")?.textContent ?? "";
    const expectedSize = (value: string) => {
      const bytes = new TextEncoder().encode(value).length;
      return `${Math.round(bytes / 1024)} KB`;
    };
    expect(sizeText()).toBe(expectedSize(html));

    fireEvent.click(screen.getByRole("switch", { name: "Steps" }));
    await waitFor(() => expect(srcdocOf(preview())).toContain("Read budget.csv"));
    html = srcdocOf(preview());
    expect(html).toContain('data-steps="on"');
    expect(sizeText()).toBe(expectedSize(html));

    fireEvent.click(screen.getByRole("switch", { name: "Receipts" }));
    await waitFor(() => expect(srcdocOf(preview())).not.toContain("Inspect receipt"));
    html = srcdocOf(preview());
    expect(html).toContain('data-receipts="off"');
    expect(html).not.toContain("in total.");
    expect(sizeText()).toBe(expectedSize(html));

    fireEvent.click(screen.getByRole("switch", { name: "Images" }));
    await waitFor(() => expect(srcdocOf(preview())).not.toContain("data:image/png;base64"));
    html = srcdocOf(preview());
    expect(html).toContain('data-images="off"');
    expect(html).toContain("flat.png");
    expect(sizeText()).toBe(expectedSize(html));

    fireEvent.click(screen.getByRole("button", { name: "Save…" }));
    await waitFor(() => expect(chatExport).toHaveBeenCalledWith("Test", html));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mem.writes.length).toBe(writesBefore);

    await exportFromTitleMenu();
    await waitReady();
    expect(screen.getByRole("switch", { name: "Receipts" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("switch", { name: "Images" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("switch", { name: "Steps" }).getAttribute("aria-checked")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("says how many keys were hidden and uses the hidden title for saving", async () => {
    const key = ["sk", "ant", "A".repeat(28)].join("-");
    const chat = sampleChat(`Plan ${key}`);
    chat.messages[0]!.text = `Use ${key} here.`;
    mem.seedFile(CHAT_PATH, JSON.stringify(chat));
    renderApp();
    await openChat("Test");
    await exportFromTitleMenu();
    await waitReady();
    expect(screen.getByText("2 keys hidden.")).toBeTruthy();
    const html = srcdocOf(preview());
    expect(html).not.toContain(key);
    expect(html).toContain("[key hidden]");
    fireEvent.click(screen.getByRole("button", { name: "Save…" }));
    await waitFor(() => expect(chatExport).toHaveBeenCalled());
    const [name, text] = vi.mocked(chatExport).mock.calls[0]!;
    expect(name).not.toContain(key);
    expect(name).toContain("[key hidden]");
    expect(text).toBe(html);
  });

  it("keeps the window open when the save dialog is cancelled", async () => {
    vi.mocked(chatExport).mockResolvedValue(false);
    seedChat(CHAT_PATH, sampleChat());
    renderApp();
    await openChat();
    await exportFromTitleMenu();
    await waitReady();
    fireEvent.click(screen.getByRole("button", { name: "Save…" }));
    await waitFor(() => expect(chatExport).toHaveBeenCalled());
    expect(screen.queryByRole("dialog")).not.toBeNull();
  });
});

describe("stage 91: ways into the export", () => {
  it("opens from the tab menu, the sidebar tree menu and Shift-Command-E", async () => {
    seedChat(CHAT_PATH, sampleChat());
    renderApp();
    await openChat();

    const tab = document.querySelector<HTMLElement>(".rd-tab[aria-selected='true']")!;
    fireEvent.contextMenu(tab, { clientX: 40, clientY: 10 });
    const item = await screen.findByRole("menuitem", { name: /Export/ });
    fireEvent.click(item);
    await screen.findByRole("dialog", { name: "Export this chat" });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    const treeRow = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(
        `.rd-row[data-tree-path="${CHAT_PATH.replace(/"/g, '\\"')}"]`,
      );
      if (!found) throw new Error("No sidebar chat row");
      return found;
    });
    fireEvent.contextMenu(treeRow, { clientX: 40, clientY: 40 });
    fireEvent.click(await screen.findByRole("menuitem", { name: /Export/ }));
    await screen.findByRole("dialog", { name: "Export this chat" });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    fireEvent.keyDown(window, { key: "e", metaKey: true, shiftKey: true });
    await screen.findByRole("dialog", { name: "Export this chat" });
    await waitReady();
    expect(srcdocOf(preview())).toContain("The answer is");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  });

  it("opens from /export in the prompt bar", async () => {
    seedChat(CHAT_PATH, sampleChat());
    renderApp();
    await openChat();
    typeInComposer("/exp");
    await waitFor(() => expect(document.querySelector(".rd-slash")).not.toBeNull());
    const rows = [...document.querySelectorAll<HTMLElement>(".rd-slash-row")];
    const exportRow = rows.find((row) => row.textContent?.includes("/export"));
    expect(exportRow).toBeTruthy();
    expect(exportRow?.textContent).toContain("Save this chat as a web page");
    expect(exportRow?.textContent).toContain("⇧⌘E");
    await act(async () => {
      fireEvent.click(exportRow!);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await screen.findByRole("dialog", { name: "Export this chat" });
  });

  it("loads a chat from a recent row without opening a tab or changing the file", async () => {
    const other = "Chats/Unopened.grapple.json";
    const chat = sampleChat("Unopened");
    chat.id = "chat-2";
    chat.messages[1]!.text = "Unopened reply marker";
    seedChat(other, chat);
    renderApp();
    await screen.findByTestId("home-view");
    const writesBefore = mem.writes.length;
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    const row = await waitFor(() => {
      const found = [...document.querySelectorAll<HTMLElement>('[data-testid="recent-chat"]')].find(
        (item) => item.dataset.path === other,
      );
      if (!found) throw new Error("No recent row");
      return found;
    });
    fireEvent.contextMenu(row, { clientX: 40, clientY: 40 });
    const items = (await screen.findAllByRole("menuitem")).map((item) => item.textContent ?? "");
    const renameIndex = items.findIndex((label) => label.startsWith("Rename"));
    expect(renameIndex).toBeGreaterThanOrEqual(0);
    expect(items[renameIndex + 1]).toContain("Export…");
    fireEvent.click(screen.getByRole("menuitem", { name: /Export/ }));
    await waitFor(() =>
      expect(screen.queryByTitle("Preview of the exported chat")).not.toBeNull(),
    );
    await waitFor(() => {
      expect(srcdocOf(preview())).toContain("Unopened reply marker");
    });
    expect(screen.queryByRole("tab", { name: "Unopened" })).toBeNull();
    expect(mem.writes.length).toBe(writesBefore);
  });

  it("opens from a Home file row and its desktop pin", async () => {
    const path = "RootChat.grapple.json";
    const chat = sampleChat("RootChat");
    chat.messages[1]!.text = "Root chat reply marker";
    seedChat(path, chat);
    mem.desktopText = JSON.stringify({
      version: 1,
      pins: [{ path, x: 16, y: 16 }],
      boxes: [],
    });
    renderApp();
    await screen.findByTestId("home-view");
    const pin = await within(screen.getByTestId("files-home")).findByRole("button", {
      name: "RootChat",
    });
    fireEvent.contextMenu(pin, { clientX: 40, clientY: 40 });
    fireEvent.click(await screen.findByRole("menuitem", { name: /Export/ }));
    await screen.findByRole("dialog", { name: "Export this chat" });
    await waitFor(() => expect(srcdocOf(preview())).toContain("Root chat reply marker"));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    const row = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(`.rd-frow[data-path="${path}"]`);
      if (!found) throw new Error("No root chat row");
      return found;
    });
    fireEvent.contextMenu(row, { clientX: 40, clientY: 40 });
    fireEvent.click(await screen.findByRole("menuitem", { name: /Export/ }));
    await screen.findByRole("dialog", { name: "Export this chat" });
  });

  it("keeps Shift-Command-E on the file when focus is in the file pane", async () => {
    seedChat(CHAT_PATH, sampleChat());
    mem.seedFile("Chats/notes.md", "# Notes\n");
    renderApp();
    await openChat();
    fireEvent.click(screen.getByRole("tab", { name: "Home" }));
    const home = await screen.findByTestId("home-view");
    const fileRow = await waitFor(() => {
      const found = [...home.querySelectorAll<HTMLElement>(".rd-frow")].find(
        (item) => item.querySelector(".rd-frow-name > span:last-child")?.textContent === "notes.md",
      );
      if (!found) {
        const folder = [...home.querySelectorAll<HTMLElement>(".rd-frow")].find(
          (row) => row.querySelector(".rd-frow-name > span:last-child")?.textContent === "Chats/",
        );
        if (folder) fireEvent.doubleClick(folder);
        throw new Error("No notes row");
      }
      return found;
    });
    await act(async () => {
      fireEvent.doubleClick(fileRow);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const pane = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(".rd-doc");
      if (!found) throw new Error("No file pane");
      return found;
    });
    await waitFor(() =>
      expect(document.querySelector(".rd-doc-bar .rd-export-btn")).toBeTruthy(),
    );
    fireEvent.keyDown(pane, { key: "e", metaKey: true, shiftKey: true, bubbles: true });
    await waitFor(() => expect(fileExport).toHaveBeenCalledWith("Chats/notes.md"));
    expect(chatExport).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("turns Export off for an empty chat", async () => {
    const empty: ChatFile = {
      grapple: 2,
      id: "empty",
      title: "Empty",
      createdAt: NOW,
      updatedAt: NOW,
      threads: [
        {
          id: "main",
          name: "main",
          head: null,
          forkedFrom: null,
          model: { provider: "anthropic", id: "claude-sonnet-5-5" },
          createdAt: NOW,
          updatedAt: NOW,
        },
      ],
      messages: [],
      receipts: {},
    };
    seedChat("Chats/Empty.grapple.json", empty);
    renderApp();
    await screen.findByTestId("home-view");
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    const row = await waitFor(() => {
      const found = [...document.querySelectorAll<HTMLElement>('[data-testid="recent-chat"]')].find(
        (item) => item.dataset.path === "Chats/Empty.grapple.json",
      );
      if (!found) throw new Error("No recent row");
      return found;
    });
    fireEvent.contextMenu(row, { clientX: 40, clientY: 40 });
    const item = await screen.findByRole("menuitem", { name: /Export/ });
    expect(
      item.getAttribute("aria-disabled") === "true" ||
        (item as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(savedChat("Chats/Empty.grapple.json").messages).toEqual([]);
  });
});
