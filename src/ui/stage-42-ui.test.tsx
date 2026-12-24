// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import App from "./App";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import type { SendRequest } from "../core/providers/send-events";
import { aboutPrompt, systemText } from "../core/about";
import { toolsGuide } from "../core/tools/guide";
import {
  parseChat,
  pathToMessage,
  threadPath,
  versionsOf,
} from "../core/chat-file";
import type { ChatFile, ChatMessage, ChatThread } from "../core/chat-file";
import {
  CHAT_SELECT_EDGE_PX,
  CHAT_SELECT_SCROLL_MAX_PX,
  STREAM_FLUSH_MS,
} from "../core/config";
import { estimateTokens } from "../core/memory";
import { nowLine, storedNowLine } from "../core/now";
import type { Receipt } from "../core/types";
import { getAppInfo } from "../ipc/app";
import { deleteKey, keyStatus, saveKey } from "../ipc/keys";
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
import { clearChatFactsCache } from "./files/chat-facts";
import { clearThreadSummaryCache } from "./files/thread-summary";
import { resetPrefsForTests } from "./prefs";
import { MemoryLibrary } from "./test-utils/memory-library";
import { pressInComposer, typeInComposer } from "./test-utils/composer";

const mdRenders = vi.hoisted(() => ({ byText: new Map<string, number>() }));
vi.mock("./Markdown", () => ({
  default: ({ text }: { text: string }) => {
    mdRenders.byText.set(text, (mdRenders.byText.get(text) ?? 0) + 1);
    return <div>{text}</div>;
  },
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
vi.mock("../ipc/attachments", () => ({
  attachmentPut: vi.fn(),
  attachmentGet: vi.fn(),
  attachmentPick: vi.fn(),
}));
vi.mock("../ipc/library", () => ({
  libraryRoot: vi.fn(),
  libraryList: vi.fn(),
  libraryRead: vi.fn(),
  libraryWrite: vi.fn(),
  libraryReadBytes: vi.fn(),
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
  profilePickFolder: vi.fn(),
  settingsRead: vi.fn(),
  settingsWrite: vi.fn(),
  undoPut: vi.fn(),
  undoGet: vi.fn(),
}));

const NOW = "2026-12-15T22:24:00.000Z";
const CHAT_PATH = "Chats/Test.grapple.json";
const encoder = new TextEncoder();
const STREAM = readFileSync(`${process.cwd()}/tests/fixtures/anthropic/stream-text.sse`, "utf8");

let mem: MemoryLibrary;
let settingsStore = "";
const undoStore = new Map<string, string>();

function localTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

function expectedLine(): string {
  return storedNowLine(new Date(NOW), localTimeZone());
}

function timeValue(): string {
  return nowLine(new Date(NOW), localTimeZone());
}

function receipt(id: string, cents = 0.5): Receipt {
  return {
    id,
    provider: "anthropic",
    model: "claude-opus-5-5",
    startedAt: NOW,
    finishedAt: NOW,
    request: {
      url: "https://api.anthropic.com/v1/messages",
      headers: { "content-type": "application/json", "anthropic-version": "2026-10-21" },
      body: "{}",
    },
    response: { status: 200, requestId: `req_${id}`, stopReason: "end_turn" },
    usage: { inputTokens: 10, outputTokens: 5 },
    cost: { actualCents: cents, priceFileDate: "2026-11-03" },
  };
}

function chatMessage(
  id: string,
  role: "user" | "assistant",
  text: string,
  parentId: string | null,
  extra: Partial<ChatMessage> = {},
): ChatMessage {
  return {
    id,
    parentId,
    role,
    text,
    createdAt: NOW,
    ...extra,
  };
}

function baseChat(
  messages: ChatMessage[],
  head: string | null,
  receipts: Record<string, Receipt> = {},
  tips: string[] = [],
): ChatFile {
  const thread: ChatThread = {
    id: "main",
    name: "main",
    head,
    forkedFrom: null,
    model: { provider: "anthropic", id: "claude-opus-5-5" },
    createdAt: NOW,
    updatedAt: NOW,
    ...(tips.length === 0 ? {} : { tips }),
  };
  return {
    grapple: 2,
    id: "chat-test",
    title: "Test",
    createdAt: NOW,
    updatedAt: NOW,
    threads: [thread],
    messages,
    receipts,
  };
}

function completedChat(): ChatFile {
  return baseChat(
    [
      chatMessage("u1", "user", "Hello", null),
      chatMessage("a1", "assistant", "Old reply", "u1", { receiptId: "r1" }),
    ],
    "a1",
    { r1: receipt("r1") },
  );
}

function emptyChat(): ChatFile {
  return baseChat([], null);
}

function seedChat(path: string, chat: ChatFile): void {
  const slash = path.lastIndexOf("/");
  const dir = slash === -1 ? "" : path.slice(0, slash);
  if (dir.length > 0 && !mem.has(dir)) {
    const parts = dir.split("/");
    let current = "";
    for (const part of parts) {
      current = current.length === 0 ? part : `${current}/${part}`;
      if (!mem.has(current)) mem.seedFolder(current);
    }
  }
  mem.seedFile(path, JSON.stringify(chat, null, 2));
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

function anthropicSend(
  requests: SendRequest[],
  options: { hold?: Promise<void> } = {},
): ReplyDeps["send"] {
  return async (request, onEvent) => {
    requests.push(request);
    onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
    onEvent({ type: "head", status: 200, requestId: "req_test" });
    onEvent({ type: "chunk", bytes: encoder.encode(STREAM) });
    if (options.hold) await options.hold;
    onEvent({ type: "end" });
  };
}

function renderApp(deps: ReplyDeps = makeDeps(anthropicSend([]))) {
  return render(
    <ReplyDepsProvider deps={deps}>
      <App />
    </ReplyDepsProvider>,
  );
}

function activeWorkspace(): HTMLElement {
  const panel = [...document.querySelectorAll<HTMLElement>(".tab-panel")].find(
    (el) => !el.hasAttribute("hidden"),
  );
  const workspace = panel?.querySelector<HTMLElement>(".rd-work");
  if (!workspace) throw new Error("No active workspace");
  return workspace;
}

async function openChatFromHome(folder: string, name: string): Promise<void> {
  const home = await screen.findByTestId("home-view");
  const folderRow = await waitFor(() => {
    const rows = [...home.querySelectorAll<HTMLElement>(".rd-frow")];
    const found =
      rows.find(
        (row) => row.querySelector(".rd-frow-name > span:last-child")?.textContent === `${folder}/`,
      ) ??
      rows.find((item) => item.querySelector(".rd-frow-name > span:last-child")?.textContent === name);
    if (!found) throw new Error(`No folder ${folder} or file ${name}`);
    return found;
  });
  if (folderRow.querySelector(".rd-frow-name > span:last-child")?.textContent === `${folder}/`) {
    fireEvent.doubleClick(folderRow);
  }
  const row = await waitFor(() => {
    const found = [...home.querySelectorAll<HTMLElement>(".rd-frow")].find(
      (item) => item.querySelector(".rd-frow-name > span:last-child")?.textContent === name,
    );
    if (!found) throw new Error(`No file ${name}`);
    return found;
  });
  await act(async () => {
    fireEvent.doubleClick(row);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function savedChat(path = CHAT_PATH): ChatFile {
  const raw = [...mem.writes].reverse().find((write) => write.path === path);
  const text = raw?.contents ?? mem.read(path);
  const parsed = parseChat(text);
  if (!parsed.ok) throw new Error(parsed.error.message);
  return parsed.chat;
}

async function typeAndSend(text: string): Promise<void> {
  typeInComposer(text);
  await act(async () => {
    pressInComposer("Enter");
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function expectDisabled(button: HTMLElement, disabled = true): void {
  expect((button as HTMLButtonElement).disabled).toBe(disabled);
}

beforeEach(() => {
  resetPrefsForTests();
  window.localStorage.clear();
  window.localStorage.setItem("grapple.chatNaming.v1", "off");
  clearChatFactsCache();
  clearThreadSummaryCache();
  settingsStore = "";
  undoStore.clear();
  mem = new MemoryLibrary();
  mem.seedFolder("Chats");
  mem.desktopText = JSON.stringify({ version: 1, pins: [{ path: "Chats", x: 0, y: 0 }], boxes: [] });
  vi.mocked(getAppInfo).mockResolvedValue({ name: "Grapple", version: "0.1.0" });
  vi.mocked(keyStatus).mockImplementation(async (provider: string) => provider === "anthropic");
  vi.mocked(saveKey).mockResolvedValue(undefined);
  vi.mocked(deleteKey).mockResolvedValue(undefined);
  vi.mocked(cancelSend).mockResolvedValue(undefined);
  vi.mocked(openRouterModels).mockResolvedValue('{"data":[]}');
  vi.mocked(libraryRoot).mockResolvedValue("/Users/test/Documents/Grapple");
  vi.mocked(libraryList).mockImplementation(async (dir) => mem.listEntries(dir));
  vi.mocked(libraryRead).mockImplementation(async (path) => mem.read(path));
  vi.mocked(libraryWrite).mockImplementation(async (path, contents) => mem.write(path, contents));
  vi.mocked(toolWrite).mockImplementation(async (path, contents) => mem.write(path, contents));
  vi.mocked(memoryRead).mockImplementation(async () => mem.memoryRead());
  vi.mocked(memoryWrite).mockImplementation(async (contents: string) => mem.memoryWrite(contents));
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
  vi.mocked(undoPut).mockImplementation(async (id, text) => {
    undoStore.set(id, text);
  });
  vi.mocked(undoGet).mockImplementation(async (id) => {
    const value = undoStore.get(id);
    if (value === undefined) throw { kind: "internal", message: "No undo copy." };
    return value;
  });
});

afterEach(() => {
  cleanup();
  resetPrefsForTests();
  vi.clearAllMocks();
});

describe("stage 42: the date line in the chat and receipt", () => {
  it("stores the date line on the message, sends it in the payload and hides it from the bubble", async () => {
    seedChat(CHAT_PATH, emptyChat());
    const requests: SendRequest[] = [];
    renderApp(makeDeps(anthropicSend(requests)));
    await openChatFromHome("Chats", "Test");
    await waitFor(() => expect(document.querySelector(".t-model")?.textContent).toContain("Claude Opus 5.5"));
    await typeAndSend("Hello");
    await waitFor(() => expect(screen.getAllByTestId("assistant-message")).toHaveLength(1));
    await waitFor(() => expect(requests).toHaveLength(1));

    const line = expectedLine();
    const body = JSON.parse(requests[0]!.body) as { messages: Array<{ role: string; content: string }> };
    expect(body.messages[0]).toEqual({ role: "user", content: `${line}\n\nHello` });
    const saved = savedChat();
    const user = saved.messages.find((m) => m.role === "user")!;
    expect(user.text).toBe("Hello");
    expect(user.now).toBe(line);
    const bubble = screen.getByTestId("user-message");
    expect(bubble.querySelector(".rd-msg-body")?.textContent).toBe("Hello");
    expect(bubble.textContent).not.toContain("Now:");
    expect(bubble.textContent).not.toContain("Local time from Grapple");
    expect(bubble.textContent).not.toContain("America/");
    await waitFor(() => {
      const slip = document.querySelector(".t-slip");
      expect(slip?.textContent).toContain(timeValue());
    });
    const lines = [...document.querySelectorAll<HTMLElement>(".t-slip .t-line")];
    const timeLine = lines.find((item) => item.querySelector(".k")?.textContent === "Time");
    expect(timeLine?.querySelector(".v")?.textContent).toBe(timeValue());
    expect(document.querySelector('[data-testid="request-body"]')?.textContent).toContain(
      `${line}\\n\\nHello`,
    );
  });

  it("replays a stored date line byte for byte and adds none to old chats", async () => {
    const storedNow = "Now: Tue 2026-12-15, 10:24 PM, America/New_York";
    const chat = baseChat(
      [
        chatMessage("u1", "user", "Stored", null, { now: storedNow }),
        chatMessage("a1", "assistant", "Old reply", "u1", { receiptId: "r1" }),
        chatMessage("u2", "user", "Follow up", "a1"),
      ],
      "u2",
      { r1: receipt("r1") },
    );
    seedChat(CHAT_PATH, chat);
    const requests: SendRequest[] = [];
    renderApp(makeDeps(anthropicSend(requests)));
    await openChatFromHome("Chats", "Test");
    await waitFor(() => expect(screen.getAllByTestId("assistant-message")).toHaveLength(1));

    // Old stored message keeps its line; the new message gets the panel clock's line.
    typeInComposer("Again");
    await act(async () => {
      pressInComposer("Enter");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(requests).toHaveLength(1));
    const body = JSON.parse(requests[0]!.body) as {
      messages: Array<{ role: string; content: string }>;
    };
    expect(body.messages[0]?.content).toBe(`${storedNow}\n\nStored`);
    expect(body.messages[2]?.content).toBe("Follow up");
    expect(body.messages[3]?.content).toBe(`${expectedLine()}\n\nAgain`);
  });
});

describe("stage 42: folder instructions on send and receipt", () => {
  it("sends about.md in the project folder and shows Folder instructions sent", async () => {
    mem.seedFolder("Project");
    mem.seedFile("Project/about.md", "Use metric units.\nBe brief.\n\n");
    seedChat("Project/Test.grapple.json", emptyChat());
    const requests: SendRequest[] = [];
    renderApp(makeDeps(anthropicSend(requests)));
    await openChatFromHome("Project", "Test");
    await waitFor(() => expect(document.querySelector(".t-model")?.textContent).toContain("Claude Opus 5.5"));
    await typeAndSend("Hello");
    await waitFor(() => expect(requests).toHaveLength(1));
    const about = aboutPrompt("Use metric units.\nBe brief.\n\n")!;
    const body = JSON.parse(requests[0]!.body) as { system?: string };
    expect(body.system).toBe(systemText(toolsGuide("Project", true, true), undefined, about));
    await waitFor(() => {
      const section = document.querySelector('[data-testid="about-sent"]');
      expect(section?.textContent).toContain("Project/about.md");
      expect(section?.textContent).toContain(about);
      expect(section?.textContent).toContain(`≈${estimateTokens(about)} tok`);
    });
  });

  it("no longer reads the plain Chats/about.md for a chat in Chats", async () => {
    mem.seedFile("Chats/about.md", "Only for general chats.\n");
    seedChat(CHAT_PATH, emptyChat());
    const requests: SendRequest[] = [];
    renderApp(makeDeps(anthropicSend(requests)));
    await openChatFromHome("Chats", "Test");
    await waitFor(() => expect(document.querySelector(".t-model")?.textContent).toContain("Claude Opus 5.5"));
    await typeAndSend("Hello");
    await waitFor(() => expect(requests).toHaveLength(1));
    const body = JSON.parse(requests[0]!.body) as { system?: string };
    expect(body.system).toBe(toolsGuide("Chats", true, true));
  });

  it("sends nothing when about.md is too long and says so on the receipt", async () => {
    mem.seedFolder("Project");
    const long = "x".repeat(4 * 5000);
    mem.seedFile("Project/about.md", long);
    seedChat("Project/Long.grapple.json", emptyChat());
    const requests: SendRequest[] = [];
    renderApp(makeDeps(anthropicSend(requests)));
    await openChatFromHome("Project", "Long");
    await waitFor(() => expect(document.querySelector(".t-model")?.textContent).toContain("Claude Opus 5.5"));
    await typeAndSend("Hello");
    await waitFor(() => expect(requests).toHaveLength(1));
    const body = JSON.parse(requests[0]!.body) as { system?: string };
    expect(body.system).toBe(toolsGuide("Project", true, true));
    const prompt = aboutPrompt(long)!;
    const tokens = estimateTokens(prompt);
    await waitFor(() => {
      const slip = document.querySelector(".t-slip")?.textContent ?? "";
      expect(slip).toContain("Folder instructions");
      expect(slip).toContain(
        `not sent, too long (≈${new Intl.NumberFormat("en-US").format(tokens)} tok, limit 4,000)`,
      );
    });
    expect(document.querySelector('[data-testid="about-sent"]')).toBeNull();
  });

  it("still sends the message when about.md cannot be read", async () => {
    mem.seedFolder("Broken");
    seedChat("Broken/Test.grapple.json", emptyChat());
    const requests: SendRequest[] = [];
    const baseRead = vi.mocked(libraryRead).getMockImplementation()!;
    vi.mocked(libraryRead).mockImplementation(async (path) => {
      if (path === "Broken/about.md") throw new Error("disk error");
      return baseRead(path);
    });
    renderApp(makeDeps(anthropicSend(requests)));
    await openChatFromHome("Broken", "Test");
    await waitFor(() => expect(document.querySelector(".t-model")?.textContent).toContain("Claude Opus 5.5"));
    await typeAndSend("Hello");
    await waitFor(() => expect(requests).toHaveLength(1));
    const body = JSON.parse(requests[0]!.body) as { system?: string };
    expect(body.system).toBe(toolsGuide("Broken", true, true));
    expect(screen.getAllByTestId("assistant-message")).toHaveLength(1);
  });

  it("keeps memory first and about second in the system text", async () => {
    mem.seedFolder("Project");
    mem.seedFile("Project/about.md", "About text.");
    mem.memoryText = "# Memory\n\n- One fact.\n";
    seedChat("Project/Test.grapple.json", emptyChat());
    const requests: SendRequest[] = [];
    renderApp(makeDeps(anthropicSend(requests)));
    await openChatFromHome("Project", "Test");
    await waitFor(() => expect(document.querySelector(".t-model")?.textContent).toContain("Claude Opus 5.5"));
    await typeAndSend("Hello");
    await waitFor(() => expect(requests).toHaveLength(1));
    const body = JSON.parse(requests[0]!.body) as { system?: string };
    expect(body.system).toBe(
      systemText(
        toolsGuide("Project", true, true),
        "About the person you are helping (from Grapple memory):\n- One fact.",
        aboutPrompt("About text.")!,
      ) ?? undefined,
    );
  });
});

describe("stage 42: redo, edit and versions in the UI", () => {
  it("shows redo and edit on finished messages and hides them while any reply streams", async () => {
    seedChat(CHAT_PATH, completedChat());
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const requests: SendRequest[] = [];
    renderApp(makeDeps(anthropicSend(requests, { hold: gate })));
    await openChatFromHome("Chats", "Test");
    await waitFor(() => expect(screen.getAllByTestId("assistant-message")).toHaveLength(1));
    const message = screen.getByTestId("assistant-message");
    const user = screen.getByTestId("user-message");
    expect(within(message).getByRole("button", { name: /redo/i })).toBeTruthy();
    expect(within(user).getByRole("button", { name: /edit/i })).toBeTruthy();

    typeInComposer("Streaming");
    await act(async () => {
      pressInComposer("Enter");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(document.querySelector(".rd-send")?.textContent).toContain("Stop"));
    expect(document.querySelectorAll(".rd-msg-act")).toHaveLength(0);
    await act(async () => {
      release();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await waitFor(() => expect(document.querySelectorAll(".rd-msg-act").length).toBeGreaterThan(0));
  });

  it("opens the redo menu with the reply's model, recent models and Other models", async () => {
    window.localStorage.setItem(
      "grapple.model-usage",
      JSON.stringify([
        { provider: "anthropic", id: "claude-opus-5-5", at: "2026-12-15T10:00:00.000Z" },
        { provider: "anthropic", id: "claude-haiku-5-5", at: "2026-12-15T10:01:00.000Z" },
        { provider: "deepseek", id: "deepseek-flash", at: "2026-12-15T10:02:00.000Z" },
        { provider: "anthropic", id: "claude-sonnet-5-5", at: "2026-12-15T10:03:00.000Z" },
        { provider: "deepseek", id: "deepseek-v4-pro", at: "2026-12-15T10:04:00.000Z" },
        { provider: "anthropic", id: "claude-haiku-5-5", at: "2026-12-15T10:05:00.000Z" },
      ]),
    );
    seedChat(CHAT_PATH, completedChat());
    renderApp();
    await openChatFromHome("Chats", "Test");
    await waitFor(() => expect(screen.getAllByTestId("assistant-message")).toHaveLength(1));
    fireEvent.click(within(screen.getByTestId("assistant-message")).getByRole("button", { name: /redo/i }));
    const menu = await screen.findByRole("menu", { name: "Redo menu" });
    const items = within(menu)
      .getAllByRole("menuitem")
      .map((item) => item.textContent);
    expect(items[0]).toBe("Redo with Claude Opus 5.5");
    expect(items[items.length - 1]).toBe("Other models…");
    expect(items).not.toContain("Claude Opus 5.5");
    expect(items).toContain("Claude Haiku 5.5");
    expect(items).toContain("DeepSeek Flash");
    expect(items.filter((item) => item !== "Other models…").length).toBeLessThanOrEqual(6);
    expect(items.slice(1, -1).length).toBeLessThanOrEqual(4);
    expect(within(menu).getAllByRole("separator")).toHaveLength(1);
  });

  it("redoes with another model without changing the composer model, keeps versions and switches receipts", async () => {
    window.localStorage.setItem(
      "grapple.model-usage",
      JSON.stringify([
        { provider: "anthropic", id: "claude-haiku-5-5", at: "2026-12-15T10:01:00.000Z" },
      ]),
    );
    seedChat(CHAT_PATH, completedChat());
    const requests: SendRequest[] = [];
    renderApp(makeDeps(anthropicSend(requests)));
    await openChatFromHome("Chats", "Test");
    await waitFor(() => expect(screen.getAllByTestId("assistant-message")).toHaveLength(1));
    expect(document.querySelector(".t-model")?.textContent).toContain("Claude Opus 5.5");

    fireEvent.click(within(screen.getByTestId("assistant-message")).getByRole("button", { name: /redo/i }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Claude Haiku 5.5" }));
    await waitFor(() => expect(requests).toHaveLength(1));
    expect((JSON.parse(requests[0]!.body) as { model: string }).model).toBe("claude-haiku-5-5");
    await waitFor(() =>
      expect(screen.getAllByTestId("assistant-message").some((el) => el.textContent?.includes("Hello, world."))).toBe(true),
    );
    expect(document.querySelector(".t-model")?.textContent).toContain("Claude Opus 5.5");
    const saved = savedChat();
    expect(saved.threads[0]?.model).toEqual({ provider: "anthropic", id: "claude-opus-5-5" });
    expect(saved.messages.filter((m) => m.role === "assistant")).toHaveLength(2);
    const newReply = saved.messages.find((m) => m.id !== "a1" && m.role === "assistant")!;
    expect(newReply.parentId).toBe("u1");
    expect(newReply.versionOf).toBe("a1");
    expect(saved.threads[0]?.head).toBe(newReply.id);
    expect(saved.threads[0]?.tips).toEqual(["a1"]);
    expect(saved.receipts[newReply.receiptId!]?.model).toBe("claude-haiku-5-5");

    const reply = screen.getByTestId("assistant-message");
    const ver = within(reply).getByLabelText("Version 2 of 2");
    expect(ver.textContent).toContain("2/2");
    expectDisabled(within(ver).getByRole("button", { name: "Previous version" }), false);
    expectDisabled(within(ver).getByRole("button", { name: "Next version" }));
    fireEvent.click(within(ver).getByRole("button", { name: "Previous version" }));
    await waitFor(() => expect(screen.getByTestId("assistant-message").textContent).toContain("Old reply"));
    const back = savedChat();
    expect(back.threads[0]?.head).toBe("a1");
    expect(back.threads[0]?.tips).toEqual([newReply.id]);
    await waitFor(() => {
      const slip = document.querySelector(".t-slip");
      expect(slip?.textContent).toContain("Receipt #1");
    });
    const verBack = within(screen.getByTestId("assistant-message")).getByLabelText("Version 1 of 2");
    expect(verBack.textContent).toContain("1/2");
    expectDisabled(within(verBack).getByRole("button", { name: "Previous version" }));
    expectDisabled(within(verBack).getByRole("button", { name: "Next version" }), false);
    fireEvent.click(within(verBack).getByRole("button", { name: "Next version" }));
    await waitFor(() => expect(screen.getByTestId("assistant-message").textContent).toContain("Hello, world."));
  });

  it("uses the composer's model picker for Other models and applies it to this redo only", async () => {
    seedChat(CHAT_PATH, completedChat());
    const requests: SendRequest[] = [];
    renderApp(makeDeps(anthropicSend(requests)));
    await openChatFromHome("Chats", "Test");
    await waitFor(() => expect(screen.getAllByTestId("assistant-message")).toHaveLength(1));
    fireEvent.click(within(screen.getByTestId("assistant-message")).getByRole("button", { name: /redo/i }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Other models…" }));
    const option = await screen.findByRole("option", { name: /Claude Haiku 5\.5/ });
    fireEvent.click(option);
    await waitFor(() => expect(requests).toHaveLength(1));
    expect(JSON.parse(requests[0]!.body).model).toBe("claude-haiku-5-5");
    expect(document.querySelector(".t-model")?.textContent).toContain("Claude Opus 5.5");
  });

  it("has Redo in the reply context menu", async () => {
    seedChat(CHAT_PATH, completedChat());
    const requests: SendRequest[] = [];
    renderApp(makeDeps(anthropicSend(requests)));
    await openChatFromHome("Chats", "Test");
    await waitFor(() => expect(screen.getAllByTestId("assistant-message")).toHaveLength(1));
    fireEvent.contextMenu(screen.getByTestId("assistant-message"));
    const item = await screen.findByRole("menuitem", { name: "Redo" });
    fireEvent.click(item);
    await waitFor(() => expect(requests).toHaveLength(1));
    expect(JSON.parse(requests[0]!.body).model).toBe("claude-opus-5-5");
  });

  it("edits a user message in place with the keys, note, disabled Throw and versions", async () => {
    seedChat(CHAT_PATH, completedChat());
    const requests: SendRequest[] = [];
    renderApp(makeDeps(anthropicSend(requests)));
    await openChatFromHome("Chats", "Test");
    await waitFor(() => expect(screen.getAllByTestId("assistant-message")).toHaveLength(1));
    const user = screen.getByTestId("user-message");
    fireEvent.click(within(user).getByRole("button", { name: "edit" }));

    const editing = document.querySelector<HTMLElement>(".rd-msg--you[data-editing]");
    expect(editing).toBeTruthy();
    const textarea = editing!.querySelector<HTMLTextAreaElement>("textarea.rd-msg-body")!;
    expect(textarea.value).toBe("Hello");
    expect(editing!.querySelector(".rd-msg-meta")?.textContent).toContain("editing");
    expect(editing!.querySelector(".rd-msg-edit-note")?.textContent).toBe(
      "Throwing makes version 2. Version 1 and its replies are kept.",
    );
    const throwButton = within(editing!).getByRole("button", { name: "Throw" });
    expect(within(editing!).getByRole("button", { name: "Cancel" })).toBeTruthy();
    expectDisabled(throwButton);

    // Clicking away keeps the edit open.
    fireEvent.pointerDown(document.body);
    expect(document.querySelector(".rd-msg--you[data-editing]")).toBeTruthy();

    // Shift+Return does not throw; Escape cancels.
    fireEvent.change(textarea, { target: { value: "Changed" } });
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: true });
    expect(requests).toHaveLength(0);
    fireEvent.keyDown(textarea, { key: "Escape" });
    expect(document.querySelector(".rd-msg--you[data-editing]")).toBeNull();
    expect(requests).toHaveLength(0);

    // Empty with no images disables Throw; unchanged disables it too; Cancel drops the change.
    fireEvent.click(within(screen.getByTestId("user-message")).getByRole("button", { name: "edit" }));
    let area = document.querySelector<HTMLTextAreaElement>(".rd-msg--you[data-editing] textarea")!;
    fireEvent.change(area, { target: { value: "" } });
    expectDisabled(within(document.querySelector(".rd-msg--you[data-editing]")!).getByRole("button", { name: "Throw" }));
    fireEvent.change(area, { target: { value: "Cancelled text" } });
    fireEvent.click(within(document.querySelector(".rd-msg--you[data-editing]")!).getByRole("button", { name: "Cancel" }));
    expect(document.querySelector(".rd-msg--you[data-editing]")).toBeNull();

    // Return throws: commitEdit then a normal send with the composer's model.
    fireEvent.click(within(screen.getByTestId("user-message")).getByRole("button", { name: "edit" }));
    area = document.querySelector<HTMLTextAreaElement>(".rd-msg--you[data-editing] textarea")!;
    fireEvent.change(area, { target: { value: "Edited hello" } });
    const enabledThrow = within(document.querySelector(".rd-msg--you[data-editing]")!).getByRole("button", { name: "Throw" });
    expectDisabled(enabledThrow, false);
    fireEvent.keyDown(area, { key: "Enter" });
    await waitFor(() => expect(requests).toHaveLength(1));
    expect(JSON.parse(requests[0]!.body).model).toBe("claude-opus-5-5");
    await waitFor(() =>
      expect(screen.getByTestId("assistant-message").textContent).toContain("Hello, world."),
    );
    const saved = savedChat();
    const oldUser = saved.messages.find((m) => m.id === "u1")!;
    expect(oldUser.text).toBe("Hello");
    const newUser = saved.messages.find((m) => m.id !== "u1" && m.role === "user")!;
    expect(newUser.text).toBe("Edited hello");
    expect(newUser.parentId).toBeNull();
    expect(newUser.versionOf).toBe("u1");
    expect(newUser.now).toBe(expectedLine());
    expect(saved.messages.find((m) => m.id === "a1")?.text).toBe("Old reply");
    expect(saved.threads[0]?.tips).toContain("a1");
    expectInvariantLite(saved);

    // The user switcher sits before edit; its ends are disabled and it switches versions.
    const editedBubble = screen.getAllByTestId("user-message").find((el) => el.textContent?.includes("Edited hello"))!;
    const meta = editedBubble.querySelector(".rd-msg-meta")!;
    const ver = within(editedBubble).getByLabelText("Version 2 of 2");
    const editButton = within(editedBubble).getByRole("button", { name: "edit" });
    expect(meta.compareDocumentPosition(ver) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(ver.compareDocumentPosition(editButton) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(ver.textContent).toContain("2/2");
    expectDisabled(within(ver).getByRole("button", { name: "Next version" }));
    fireEvent.click(within(ver).getByRole("button", { name: "Previous version" }));
    await waitFor(() => {
      const bubbles = screen.getAllByTestId("user-message");
      expect(bubbles[0]?.textContent).toContain("Hello");
    });
    const restored = savedChat();
    expect(restored.threads[0]?.head).toBe("a1");
    expect(threadPath(restored, "main").map((m) => m.id)).toEqual(["u1", "a1"]);
    expect(within(screen.getByTestId("user-message")).getByLabelText("Version 1 of 2")).toBeTruthy();
    expect(versionsOf(restored, "main", "u1")).toMatchObject({ index: 0, count: 2 });
  });

  it("shows only head paths in the Threads pane, never versions", async () => {
    seedChat(CHAT_PATH, completedChat());
    const requests: SendRequest[] = [];
    renderApp(makeDeps(anthropicSend(requests)));
    await openChatFromHome("Chats", "Test");
    await waitFor(() => expect(screen.getAllByTestId("assistant-message")).toHaveLength(1));
    fireEvent.click(within(screen.getByTestId("assistant-message")).getByRole("button", { name: /redo/i }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /Redo with Claude Opus 5\.5/ }));
    await waitFor(() => expect(requests).toHaveLength(1));
    await waitFor(() => expect(document.querySelectorAll(".rd-ver").length).toBeGreaterThan(0));
    const head = within(activeWorkspace()).getByRole("tab", { name: "threads" });
    fireEvent.click(head);
    const pane = activeWorkspace().querySelector(".rd-right")!;
    expect(pane.querySelector(".rd-ver")).toBeNull();
    expect(pane.querySelectorAll(".rd-tmap-node")).toHaveLength(1);
  });
});

function expectInvariantLite(chat: ChatFile): void {
  const reachable = new Set<string>();
  for (const thread of chat.threads) {
    for (const message of pathToMessage(chat, thread.head)) reachable.add(message.id);
    for (const tip of thread.tips ?? []) {
      for (const message of pathToMessage(chat, tip)) reachable.add(message.id);
    }
  }
  for (const message of chat.messages) expect(reachable.has(message.id)).toBe(true);
}

describe("stage 42: section 34 CSS is present", () => {
  it("copies the redo, edit and version styles", () => {
    const css = readFileSync(`${process.cwd()}/src/ui/styles/readout.css`, "utf8");
    for (const selector of [
      ".rd-msg-act",
      ".rd-ver",
      ".rd-msg--you[data-editing]",
      ".rd-msg-edit-acts",
      ".rd-msg-edit-note",
    ]) {
      expect(css).toContain(selector);
    }
  });
});

function anthropicTextSse(deltas: string[]): string {
  return [
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_stream","model":"claude-opus-5-5","usage":{"input_tokens":10}}}\n\n',
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
    ...deltas.map(
      (text) =>
        `event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } })}\n\n`,
    ),
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":5}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ].join("");
}

function deepSeekSse(reasoning: string[], text: string[]): string {
  const lines = [
    `data: ${JSON.stringify({ id: "chatcmpl-test", model: "deepseek-flash", choices: [{ index: 0, delta: {}, finish_reason: null }] })}`,
    ...reasoning.map(
      (piece) =>
        `data: ${JSON.stringify({ id: "chatcmpl-test", model: "deepseek-flash", choices: [{ index: 0, delta: { reasoning_content: piece }, finish_reason: null }] })}`,
    ),
    ...text.map(
      (piece) =>
        `data: ${JSON.stringify({ id: "chatcmpl-test", model: "deepseek-flash", choices: [{ index: 0, delta: { content: piece }, finish_reason: null }] })}`,
    ),
    `data: ${JSON.stringify({ id: "chatcmpl-test", model: "deepseek-flash", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5 } })}`,
    "data: [DONE]",
  ];
  return `${lines.join("\n\n")}\n\n`;
}

function fakeAnimationFrames() {
  const originalRaf = window.requestAnimationFrame;
  const originalCancel = window.cancelAnimationFrame;
  let next = 1;
  const frames = new Map<number, FrameRequestCallback>();
  window.requestAnimationFrame = ((callback: FrameRequestCallback) => {
    const id = next;
    next += 1;
    frames.set(id, callback);
    return id;
  }) as typeof window.requestAnimationFrame;
  window.cancelAnimationFrame = ((id: number) => {
    frames.delete(id);
  }) as typeof window.cancelAnimationFrame;
  // Hold the STREAM_FLUSH_MS fallback too, so a busy machine can't fire it between two frames.
  const originalSet = globalThis.setTimeout;
  const originalClear = globalThis.clearTimeout;
  let nextHeld = -1;
  const held = new Map<number, () => void>();
  globalThis.setTimeout = ((callback: () => void, ms?: number, ...rest: unknown[]) => {
    if (ms !== STREAM_FLUSH_MS) return originalSet(callback, ms, ...(rest as []));
    const id = nextHeld;
    nextHeld -= 1;
    held.set(id, callback);
    return id;
  }) as unknown as typeof setTimeout;
  globalThis.clearTimeout = ((id: number) => {
    if (!held.delete(id)) originalClear(id);
  }) as unknown as typeof clearTimeout;
  return {
    heldFlushes: () => held.size,
    fireFlushTimers: () => {
      const callbacks = [...held.values()];
      held.clear();
      for (const callback of callbacks) callback();
    },
    pending: () => frames.size,
    run: () => {
      const callbacks = [...frames.values()];
      frames.clear();
      for (const callback of callbacks) callback(0);
    },
    runNext: () => {
      const first = frames.entries().next();
      if (first.done) return false;
      frames.delete(first.value[0]);
      first.value[1](0);
      return true;
    },
    restore: () => {
      globalThis.setTimeout = originalSet;
      globalThis.clearTimeout = originalClear;
      window.requestAnimationFrame = originalRaf;
      window.cancelAnimationFrame = originalCancel;
    },
  };
}

function seedDeepSeekEmptyChat(): void {
  const chat = emptyChat();
  chat.threads[0]!.model = { provider: "deepseek", id: "deepseek-flash" };
  seedChat(CHAT_PATH, chat);
}

describe("stage 42 fix round: stream batching", () => {
  it("batches many deltas between two frames into one state update and keeps the joined text", async () => {
    const frames = fakeAnimationFrames();
    seedDeepSeekEmptyChat();
    vi.mocked(keyStatus).mockResolvedValue(true);
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const reasoning = Array.from({ length: 40 }, (_, index) => `r${index}`);
    const text = ["Héllo", " ", "🙂", " world"];
    const send: ReplyDeps["send"] = async (request, onEvent) => {
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 200, requestId: "req_test" });
      onEvent({ type: "chunk", bytes: encoder.encode(deepSeekSse(reasoning, text)) });
      await gate;
      onEvent({ type: "end" });
    };
    try {
      renderApp(makeDeps(send));
      await openChatFromHome("Chats", "Test");
      await waitFor(() => expect(document.querySelector(".t-model")?.textContent).toContain("DeepSeek Flash"));
      act(() => frames.run());
      typeInComposer("Go");
      await act(async () => {
        pressInComposer("Enter");
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(document.querySelector('[data-testid="reply-text"]')).toBeNull();
      const joined = text.join("");
      const beforeMarkdown = mdRenders.byText.get(joined) ?? 0;
      let flushMarkdownDelta = -1;
      for (let step = 0; step < 4 && flushMarkdownDelta === -1 && frames.pending() > 0; step += 1) {
        act(() => {
          frames.runNext();
        });
        if (document.querySelector('[data-testid="reply-text"]') !== null) {
          flushMarkdownDelta = (mdRenders.byText.get(joined) ?? 0) - beforeMarkdown;
        }
      }
      expect(flushMarkdownDelta).toBe(1);
      expect(document.querySelector('[data-testid="reply-text"]')?.textContent).toBe(joined);
      await act(async () => {
        release();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      await waitFor(() => expect(screen.queryByText("Grappling DeepSeek Flash…")).toBeNull());
      const saved = savedChat();
      const reply = saved.messages.find((message) => message.role === "assistant")!;
      expect(reply.text).toBe(joined);
      expect(reply.reasoning).toBe(reasoning.join(""));
    } finally {
      release();
      frames.restore();
    }
  });

  it("flushes before a tool_round so earlier text does not leak into the final reply", async () => {
    const frames = fakeAnimationFrames();
    seedChat(CHAT_PATH, emptyChat());
    const first = [
      'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","usage":{"input_tokens":5}}}\n\n',
      'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Prelude"}}\n\n',
      'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
      'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"toolu_1","name":"list_files","input":{}}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{}"}}\n\n',
      'event: content_block_stop\ndata: {"type":"content_block_stop","index":1}\n\n',
      'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":4}}\n\n',
      'event: message_stop\ndata: {"type":"message_stop"}\n\n',
    ].join("");
    const streams = [first, anthropicTextSse(["Final"])];
    let call = 0;
    const send: ReplyDeps["send"] = async (request, onEvent) => {
      const body = streams[call] ?? anthropicTextSse(["No more."]);
      call += 1;
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 200, requestId: `req_${call}` });
      onEvent({ type: "chunk", bytes: encoder.encode(body) });
      onEvent({ type: "end" });
    };
    try {
      renderApp(makeDeps(send));
      await openChatFromHome("Chats", "Test");
      await waitFor(() => expect(document.querySelector(".t-model")?.textContent).toContain("Claude Opus 5.5"));
      await typeAndSend("Go");
      await waitFor(() => expect(screen.getByTestId("assistant-message").textContent).toContain("Final"));
      const saved = savedChat();
      const reply = saved.messages.find((message) => message.role === "assistant")!;
      expect(reply.text).toBe("Final");
      expect(reply.rounds?.[0]?.text).toBe("Prelude");
    } finally {
      frames.restore();
    }
  });

  it("flushes after STREAM_FLUSH_MS when no animation frame comes", async () => {
    const frames = fakeAnimationFrames();
    seedChat(CHAT_PATH, emptyChat());
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const send: ReplyDeps["send"] = async (request, onEvent) => {
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 200, requestId: "req_test" });
      onEvent({ type: "chunk", bytes: encoder.encode(anthropicTextSse(["Timer", " flush"])) });
      await gate;
      onEvent({ type: "end" });
    };
    try {
      renderApp(makeDeps(send));
      await openChatFromHome("Chats", "Test");
      await waitFor(() => expect(document.querySelector(".t-model")?.textContent).toContain("Claude Opus 5.5"));
      act(() => frames.run());
      typeInComposer("Go");
      await act(async () => {
        pressInComposer("Enter");
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(document.querySelector('[data-testid="reply-text"]')).toBeNull();
      expect(frames.heldFlushes()).toBe(1);
      act(() => frames.fireFlushTimers());
      expect(document.querySelector('[data-testid="reply-text"]')?.textContent).toBe("Timer flush");
      await act(async () => {
        release();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    } finally {
      release();
      frames.restore();
    }
  });

  it("does not re-render a non-streaming row when a delta arrives", async () => {
    const frames = fakeAnimationFrames();
    seedChat(CHAT_PATH, completedChat());
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const send: ReplyDeps["send"] = async (request, onEvent) => {
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 200, requestId: "req_test" });
      onEvent({ type: "chunk", bytes: encoder.encode(anthropicTextSse(["New", " reply"])) });
      await gate;
      onEvent({ type: "end" });
    };
    try {
      renderApp(makeDeps(send));
      await openChatFromHome("Chats", "Test");
      await waitFor(() => expect(screen.getAllByTestId("assistant-message")).toHaveLength(1));
      act(() => frames.run());
      typeInComposer("Go");
      await act(async () => {
        pressInComposer("Enter");
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      const before = mdRenders.byText.get("Old reply") ?? 0;
      expect(before).toBeGreaterThan(0);
      await act(async () => {
        frames.run();
      });
      const replyTexts = document.querySelectorAll('[data-testid="reply-text"]');
      expect(replyTexts[replyTexts.length - 1]?.textContent).toContain("New reply");
      expect(mdRenders.byText.get("Old reply") ?? 0).toBe(before);
      await act(async () => {
        release();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    } finally {
      release();
      frames.restore();
    }
  });
});

function fakeRect(top: number, bottom: number, left: number, right: number): DOMRect {
  return {
    top,
    bottom,
    left,
    right,
    width: right - left,
    height: bottom - top,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

function setupSelectionGeometry() {
  const thread = document.querySelector<HTMLElement>(".t-thread")!;
  const foot = document.querySelector<HTMLElement>(".rd-chat-foot")!;
  thread.getBoundingClientRect = () => fakeRect(100, 500, 50, 650);
  foot.getBoundingClientRect = () => fakeRect(450, 600, 50, 650);
  let scrollTop = 200;
  Object.defineProperty(thread, "scrollTop", {
    configurable: true,
    get: () => scrollTop,
    set: (value: number) => {
      scrollTop = value;
    },
  });
  return { thread, foot, getScrollTop: () => scrollTop };
}

function installCaret() {
  const node = document.createTextNode("hello");
  const range = { startContainer: node, startOffset: 2 } as unknown as Range;
  const caretDoc = document as Document & {
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  const originalCaret = caretDoc.caretRangeFromPoint;
  const caret = vi.fn(() => range);
  caretDoc.caretRangeFromPoint = caret;
  const extend = vi.fn();
  const selectionSpy = vi.spyOn(window, "getSelection").mockReturnValue({
    extend,
    setBaseAndExtent: vi.fn(),
    removeAllRanges: vi.fn(),
    addRange: vi.fn(),
    isCollapsed: true,
  } as unknown as Selection);
  return {
    caret,
    extend,
    node,
    restore: () => {
      if (originalCaret === undefined) {
        Reflect.deleteProperty(caretDoc, "caretRangeFromPoint");
      } else {
        caretDoc.caretRangeFromPoint = originalCaret;
      }
      selectionSpy.mockRestore();
    },
  };
}

describe("stage 42 fix round: selecting while the chat scrolls", () => {
  it("scrolls down in the bottom edge zone, up in the top edge zone, and caps the speed", async () => {
    const frames = fakeAnimationFrames();
    seedChat(CHAT_PATH, completedChat());
    renderApp();
    await openChatFromHome("Chats", "Test");
    await waitFor(() => expect(screen.getAllByTestId("assistant-message")).toHaveLength(1));
    act(() => frames.run());
    const { thread, getScrollTop } = setupSelectionGeometry();
    try {
      fireEvent.pointerDown(thread, {
        button: 0,
        clientX: 300,
        clientY: 300,
        pointerId: 1,
        pointerType: "mouse",
      });
      const bottomZone = 450 - CHAT_SELECT_EDGE_PX;
      fireEvent.pointerMove(window, {
        clientX: 300,
        clientY: bottomZone + 10,
        pointerId: 1,
        pointerType: "mouse",
      });
      expect(frames.pending()).toBe(1);
      act(() => frames.run());
      expect(getScrollTop()).toBe(210);
      expect(frames.pending()).toBe(1);

      fireEvent.pointerMove(window, {
        clientX: 300,
        clientY: 100 + CHAT_SELECT_EDGE_PX - 10,
        pointerId: 1,
        pointerType: "mouse",
      });
      act(() => frames.run());
      expect(getScrollTop()).toBe(200);

      fireEvent.pointerMove(window, {
        clientX: 300,
        clientY: 1000,
        pointerId: 1,
        pointerType: "mouse",
      });
      const beforeBottom = getScrollTop();
      act(() => frames.run());
      expect(getScrollTop() - beforeBottom).toBe(CHAT_SELECT_SCROLL_MAX_PX);

      fireEvent.pointerMove(window, {
        clientX: 300,
        clientY: -1000,
        pointerId: 1,
        pointerType: "mouse",
      });
      const beforeTop = getScrollTop();
      act(() => frames.run());
      expect(beforeTop - getScrollTop()).toBe(CHAT_SELECT_SCROLL_MAX_PX);
      fireEvent.pointerUp(window, { pointerId: 1, pointerType: "mouse" });
    } finally {
      frames.restore();
    }
  });

  it("clamps the pointer over the composer and extends the selection there", async () => {
    const frames = fakeAnimationFrames();
    const caret = installCaret();
    seedChat(CHAT_PATH, completedChat());
    renderApp();
    await openChatFromHome("Chats", "Test");
    await waitFor(() => expect(screen.getAllByTestId("assistant-message")).toHaveLength(1));
    act(() => frames.run());
    const { thread } = setupSelectionGeometry();
    try {
      fireEvent.pointerDown(thread, {
        button: 0,
        clientX: 300,
        clientY: 300,
        pointerId: 1,
        pointerType: "mouse",
      });
      fireEvent.pointerMove(window, {
        clientX: 700,
        clientY: 480,
        pointerId: 1,
        pointerType: "mouse",
      });
      expect(frames.pending()).toBe(1);
      act(() => frames.run());
      expect(caret.caret).toHaveBeenCalledWith(649, 449);
      expect(caret.extend).toHaveBeenCalledWith(caret.node, 2);
      fireEvent.pointerUp(window, { pointerId: 1, pointerType: "mouse" });
    } finally {
      caret.restore();
      frames.restore();
    }
  });

  it("does nothing without is-selecting-chat and stops on pointerup", async () => {
    const frames = fakeAnimationFrames();
    const caret = installCaret();
    seedChat(CHAT_PATH, completedChat());
    renderApp();
    await openChatFromHome("Chats", "Test");
    await waitFor(() => expect(screen.getAllByTestId("assistant-message")).toHaveLength(1));
    act(() => frames.run());
    const work = document.querySelector<HTMLElement>(".rd-work")!;
    const { thread, getScrollTop } = setupSelectionGeometry();
    try {
      fireEvent.pointerMove(window, {
        clientX: 300,
        clientY: 440,
        pointerId: 1,
        pointerType: "mouse",
      });
      expect(frames.pending()).toBe(0);
      expect(caret.caret).not.toHaveBeenCalled();
      expect(caret.extend).not.toHaveBeenCalled();
      expect(getScrollTop()).toBe(200);

      fireEvent.pointerDown(thread, {
        button: 0,
        clientX: 300,
        clientY: 300,
        pointerId: 1,
        pointerType: "mouse",
      });
      fireEvent.pointerMove(window, {
        clientX: 300,
        clientY: 440,
        pointerId: 1,
        pointerType: "mouse",
      });
      expect(frames.pending()).toBe(1);
      fireEvent.pointerUp(window, { pointerId: 1, pointerType: "mouse" });
      expect(work.classList.contains("is-selecting-chat")).toBe(false);
      expect(frames.pending()).toBe(0);
      act(() => frames.run());
      expect(getScrollTop()).toBe(200);
      expect(caret.extend).not.toHaveBeenCalled();
      fireEvent.pointerMove(window, {
        clientX: 300,
        clientY: 440,
        pointerId: 1,
        pointerType: "mouse",
      });
      expect(frames.pending()).toBe(0);
    } finally {
      caret.restore();
      frames.restore();
    }
  });
});
