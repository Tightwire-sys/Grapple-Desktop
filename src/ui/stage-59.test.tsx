// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import App from "./App";
import Settings from "./Settings";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import type { SendRequest } from "../core/providers/send-events";
import type { ChatFile } from "../core/chat-file";
import type { ModelRef, Receipt } from "../core/types";
import { NAMING_SYSTEM_TEXT } from "../core/chat-naming";
import { titleFromMessage } from "../core/conversation";
import { costFor, formatCents } from "../core/cost";
import { getAppInfo } from "../ipc/app";
import { deleteKey, keyStatus, saveKey } from "../ipc/keys";
import { cancelSend } from "../ipc/send";
import { openRouterModels } from "../ipc/openrouter";
import { ollamaModels, ollamaShow } from "../ipc/ollama";
import { openLink } from "../ipc/export";
import { whisperModels, whisperRemove } from "../ipc/voice";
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
  toolWrite,
  profilesRead,
  profilesWrite,
  settingsRead,
  settingsWrite,
  undoGet,
  undoPut,
} from "../ipc/library";
import { attachmentGet, attachmentPick, attachmentPut } from "../ipc/attachments";
import { toolSearch } from "../ipc/search";
import { clearChatFactsCache } from "./files/chat-facts";
import { clearThreadSummaryCache } from "./files/thread-summary";
import { clearModelCache } from "./model-picker/ModelPicker";
import { MemoryLibrary } from "./test-utils/memory-library";
import {
  flushPrefs,
  hydratePrefs,
  loadChatNaming,
  prefsSnapshot,
  resetPrefsForTests,
  saveChatNaming,
} from "./prefs";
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
vi.mock("../ipc/ollama", () => ({
  ollamaModels: vi.fn(),
  ollamaShow: vi.fn(),
  invalidateOllamaModels: vi.fn(),
  openOllamaKeys: vi.fn(),
}));
vi.mock("../ipc/voice", () => ({
  whisperModels: vi.fn(),
  whisperRemove: vi.fn(),
}));
vi.mock("../ipc/export", () => ({
  openLink: vi.fn(),
  fileExport: vi.fn(),
  fileReveal: vi.fn(),
}));
vi.mock("../ipc/attachments", () => ({
  attachmentPut: vi.fn(),
  attachmentGet: vi.fn(),
  attachmentPick: vi.fn(),
}));
vi.mock("../ipc/search", () => ({ toolSearch: vi.fn() }));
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

const NOW = "2026-12-17T10:00:00.000Z";
const OLD_TITLE = "hey so can you explain how prompt cachin";
const RAMBLING = "hey so can you explain how prompt caching works";
const NEW_TITLE = "Prompt caching and long chat costs";
const OPUS: ModelRef = { provider: "anthropic", id: "claude-opus-5-5" };
const HAIKU: ModelRef = { provider: "anthropic", id: "claude-haiku-5-5" };
const DEEPSEEK: ModelRef = { provider: "deepseek", id: "deepseek-flash" };
const encoder = new TextEncoder();

function centsOf(receipt: Receipt): number {
  const cost = costFor(receipt);
  if (cost.kind === "known") return cost.cents;
  if (cost.kind === "free") return 0;
  return 0;
}

let mem: MemoryLibrary;
let settingsStore = "";
const undoStore = new Map<string, string>();

function anthropicReceipt(id: string, extra: Partial<Receipt> = {}): Receipt {
  return {
    id,
    provider: "anthropic",
    model: "claude-opus-5-5",
    startedAt: NOW,
    finishedAt: NOW,
    request: { url: "https://api.anthropic.com/v1/messages", headers: {}, body: "{}" },
    response: { status: 200, stopReason: "end_turn" },
    usage: { inputTokens: 1000, outputTokens: 10 },
    ...extra,
  };
}

function anthropicStream(text: string, input = 1000, output = 10): string {
  return [
    `event: message_start\ndata: {"type":"message_start","message":{"id":"msg_TEST","usage":{"input_tokens":${input}}}}\n\n`,
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
    text.length === 0
      ? ""
      : `event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":${JSON.stringify(text)}}}\n\n`,
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
    `event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":${output}}}\n\n`,
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ].join("");
}

function emptyChat(extra: Partial<ChatFile> = {}): ChatFile {
  return {
    grapple: 2,
    id: "chat-1",
    title: "New chat",
    createdAt: NOW,
    updatedAt: NOW,
    threads: [
      {
        id: "main",
        name: "main",
        head: null,
        forkedFrom: null,
        model: OPUS,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ],
    messages: [],
    receipts: {},
    ...extra,
  };
}

function oneTurnChat(extra: Partial<ChatFile> = {}): ChatFile {
  return {
    grapple: 2,
    id: "chat-1",
    title: OLD_TITLE,
    createdAt: NOW,
    updatedAt: NOW,
    threads: [
      {
        id: "main",
        name: "main",
        head: "u1",
        forkedFrom: null,
        model: OPUS,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ],
    messages: [{ id: "u1", parentId: null, role: "user", text: RAMBLING, createdAt: NOW }],
    receipts: {},
    ...extra,
  };
}

function namedChat(): ChatFile {
  const main = anthropicReceipt("r1");
  const naming: Receipt = {
    ...anthropicReceipt("r-name", {
      model: "claude-haiku-5-5",
      naming: true,
      usage: { inputTokens: 1000, outputTokens: 10 },
    }),
    request: {
      url: "https://api.anthropic.com/v1/messages",
      headers: { "anthropic-version": "2026-10-21" },
      body: JSON.stringify({
        model: "claude-haiku-5-5",
        max_tokens: 64,
        stream: true,
        system: NAMING_SYSTEM_TEXT,
        messages: [{ role: "user", content: `<message>\n${RAMBLING}\n</message>\n\n<reply>\nReply text\n</reply>` }],
      }),
    },
    response: { status: 200, requestId: "req_name", stopReason: "end_turn" },
  };
  const firstReply =
    "Prompt caching makes a long chat cheaper; the unchanged start of the conversation is reused.";
  return {
    grapple: 2,
    id: "chat-1",
    title: NEW_TITLE,
    createdAt: NOW,
    updatedAt: NOW,
    threads: [
      {
        id: "main",
        name: "main",
        head: "a1",
        forkedFrom: null,
        model: OPUS,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ],
    messages: [
      { id: "u1", parentId: null, role: "user", text: RAMBLING, createdAt: NOW },
      {
        id: "a1",
        parentId: "u1",
        role: "assistant",
        text: firstReply,
        createdAt: NOW,
        receiptId: "r1",
        namingReceiptId: "r-name",
        namedFrom: OLD_TITLE,
      },
    ],
    receipts: { r1: main, "r-name": naming },
  };
}

function makeDeps(overrides: Partial<ReplyDeps> = {}): ReplyDeps {
  let next = 0;
  let tick = 0;
  const base = Date.parse(NOW);
  return {
    now: () => new Date(base + tick++ * 1000).toISOString(),
    sleep: async () => {},
    newId: () => `${++next}`,
    send: async () => {},
    ...overrides,
  };
}

function autoSend(options: { main?: string; naming?: string } = {}) {
  const main = options.main ?? "Each request resends the whole conversation.";
  const naming = options.naming ?? "Prompt caching and long chat costs.";
  const requests: SendRequest[] = [];
  const send: ReplyDeps["send"] = async (request, onEvent) => {
    requests.push(request);
    onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
    onEvent({ type: "head", status: 200, requestId: `req_${requests.length}` });
    const parsed = JSON.parse(request.body) as { system?: string };
    const isNaming = parsed.system === NAMING_SYSTEM_TEXT;
    onEvent({
      type: "chunk",
      bytes: encoder.encode(anthropicStream(isNaming ? naming : main, isNaming ? 300 : 1000, isNaming ? 8 : 10)),
    });
    onEvent({ type: "end" });
  };
  return { requests, send };
}

function setNamingPrefs(models: ModelRef[], naming: "auto" | "off" = "auto"): void {
  hydratePrefs({
    "grapple.helpers.v1": JSON.stringify({ on: true, models }),
    "grapple.chatNaming.v1": naming,
  });
}

function renderApp(deps: ReplyDeps) {
  return render(
    <ReplyDepsProvider deps={deps}>
      <App />
    </ReplyDepsProvider>,
  );
}

async function openChatFromHome(folder: string, name: string): Promise<void> {
  const home = await screen.findByTestId("home-view");
  const folderRow = await waitFor(() => {
    const rows = [...home.querySelectorAll<HTMLElement>(".rd-frow")];
    const found = rows.find(
      (row) => row.querySelector(".rd-frow-name > span:last-child")?.textContent === `${folder}/`,
    );
    if (!found) throw new Error(`No folder ${folder}`);
    return found;
  });
  fireEvent.doubleClick(folderRow);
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

async function throwMessage(text: string): Promise<void> {
  typeInComposer(text);
  await act(async () => {
    pressInComposer("Enter");
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function renameViaTitle(title: string): Promise<void> {
  const span = document.querySelector(".t-title") as HTMLElement;
  fireEvent.doubleClick(span);
  const input = await waitFor(() => {
    const element = document.querySelector('input[aria-label="Chat title"]') as HTMLInputElement | null;
    if (!element) throw new Error("No title input");
    return element;
  });
  fireEvent.change(input, { target: { value: title } });
  await act(async () => {
    fireEvent.keyDown(input, { key: "Enter" });
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function savedChat(path: string): ChatFile {
  return JSON.parse(mem.read(path)) as ChatFile;
}

beforeEach(() => {
  resetPrefsForTests();
  window.localStorage.clear();
  clearModelCache();
  clearChatFactsCache();
  clearThreadSummaryCache();
  settingsStore = "";
  undoStore.clear();
  mem = new MemoryLibrary();
  mem.seedFolder("Chats");
  mem.desktopText = JSON.stringify({
    version: 1,
    pins: [{ path: "Chats", x: 0, y: 0 }],
    boxes: [],
  });
  vi.mocked(getAppInfo).mockResolvedValue({ name: "Grapple", version: "0.1.0" });
  vi.mocked(keyStatus).mockResolvedValue(false);
  vi.mocked(saveKey).mockResolvedValue(undefined);
  vi.mocked(deleteKey).mockResolvedValue(undefined);
  vi.mocked(cancelSend).mockResolvedValue(undefined);
  vi.mocked(openRouterModels).mockResolvedValue('{"data":[]}');
  vi.mocked(ollamaModels).mockResolvedValue('{"models":[]}');
  vi.mocked(ollamaShow).mockResolvedValue({
    capabilities: [],
    thinkLevels: [],
    thinkDefault: null,
  });
  vi.mocked(openLink).mockResolvedValue(undefined);
  vi.mocked(whisperModels).mockResolvedValue([]);
  vi.mocked(whisperRemove).mockResolvedValue(undefined);
  vi.mocked(attachmentPick).mockResolvedValue({ files: [], errors: [] });
  vi.mocked(attachmentPut).mockResolvedValue({
    sha256: "a".repeat(64),
    bytes: 1,
    mediaType: "image/png",
    ext: "png",
  });
  vi.mocked(attachmentGet).mockResolvedValue("");
  vi.mocked(toolSearch).mockResolvedValue({ hits: [], stopped: false });
  vi.mocked(libraryRoot).mockResolvedValue("/Users/test/Documents/Grapple");
  vi.mocked(libraryList).mockImplementation(async (dir) => mem.listEntries(dir));
  vi.mocked(libraryRead).mockImplementation(async (path) => mem.read(path));
  vi.mocked(libraryReadBytes).mockImplementation(async () => new ArrayBuffer(0));
  vi.mocked(libraryPutBytes).mockResolvedValue(undefined);
  vi.mocked(librarySize).mockImplementation(async (path: string) => {
    const node = mem.nodes.get(path);
    if (!node || node.kind !== "file") throw { kind: "internal", message: "No such file." };
    return new TextEncoder().encode(node.text).length;
  });
  vi.mocked(libraryWrite).mockImplementation(async (path, contents) => mem.write(path, contents));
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
  clearChatFactsCache();
  clearThreadSummaryCache();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("stage 59 Part A: when naming runs", () => {
  it("names the chat after the first reply and renames its file and tab", async () => {
    setNamingPrefs([DEEPSEEK, HAIKU]);
    mem.seedFile("Chats/New chat.grapple.json", JSON.stringify(emptyChat()));
    const fake = autoSend();
    renderApp(makeDeps({ send: fake.send }));
    await openChatFromHome("Chats", "New chat");
    await throwMessage(RAMBLING);

    await waitFor(() => expect(fake.requests).toHaveLength(2));
    const namingRequest = fake.requests[1]!;
    const body = JSON.parse(namingRequest.body) as {
      model: string;
      system: string;
      max_tokens: number;
      tools?: unknown;
      messages: Array<{ role: string; content: string }>;
    };
    expect(body.model).toBe("claude-haiku-5-5");
    expect(body.system).toBe(NAMING_SYSTEM_TEXT);
    expect(body.max_tokens).toBe(64);
    expect(body.tools).toBeUndefined();
    expect(body.messages[0]?.content).toContain(`<message>\n${RAMBLING}\n</message>`);
    expect(body.messages[0]?.content).toContain("<reply>\nEach request resends the whole conversation.\n</reply>");

    await waitFor(() => {
      const title = document.querySelector(".t-title");
      expect(title?.textContent).toBe(NEW_TITLE);
    });
    expect(document.querySelector(".t-title")?.classList.contains("is-named")).toBe(true);
    await act(async () => {
      fireEvent.animationEnd(document.querySelector(".t-title")!);
    });
    await waitFor(() =>
      expect(document.querySelector(".t-title")?.classList.contains("is-named")).toBe(false),
    );

    expect(mem.has("Chats/New chat.grapple.json")).toBe(false);
    const newPath = `Chats/${NEW_TITLE}.grapple.json`;
    expect(mem.has(newPath)).toBe(true);
    expect(document.querySelector(".rd-tab-title")?.textContent).toBe(NEW_TITLE);
    expect(
      [...document.querySelectorAll(".rd-row-name")].some((row) => row.textContent === NEW_TITLE),
    ).toBe(true);
    const saved = savedChat(newPath);
    expect(saved.title).toBe(NEW_TITLE);
    const reply = saved.messages.find((message) => message.role === "assistant")!;
    expect(reply.namingReceiptId).toBeTruthy();
    expect(reply.namedFrom).toBe(titleFromMessage(RAMBLING));
    const namingReceipt = saved.receipts[reply.namingReceiptId!];
    expect(namingReceipt?.naming).toBe(true);
    expect(namingReceipt?.request.body).toBe(namingRequest.body);
    expect(screen.getByTestId("reply-meta").querySelector(".rd-msg-fact--cost")?.textContent).toBe(
      formatCents(centsOf(saved.receipts[reply.receiptId!]!) + centsOf(namingReceipt!)),
    );
  });

  it("uses the chat's own model when the helper list has only other providers", async () => {
    setNamingPrefs([DEEPSEEK]);
    mem.seedFile("Chats/New chat.grapple.json", JSON.stringify(emptyChat()));
    const fake = autoSend({ naming: "Own model names it" });
    renderApp(makeDeps({ send: fake.send }));
    await openChatFromHome("Chats", "New chat");
    await throwMessage(RAMBLING);
    await waitFor(() => expect(fake.requests).toHaveLength(2));
    const body = JSON.parse(fake.requests[1]!.body) as { model: string };
    expect(body.model).toBe("claude-opus-5-5");
  });

  it("does not run after the second reply", async () => {
    setNamingPrefs([HAIKU]);
    const chat: ChatFile = {
      ...oneTurnChat(),
      threads: oneTurnChat().threads.map((thread) => ({ ...thread, head: "a1" })),
      messages: [
        ...oneTurnChat().messages,
        {
          id: "a1",
          parentId: "u1",
          role: "assistant",
          text: "First reply",
          createdAt: NOW,
          receiptId: "r1",
        },
      ],
      receipts: { r1: anthropicReceipt("r1") },
    };
    mem.seedFile("Chats/Chat.grapple.json", JSON.stringify(chat));
    const fake = autoSend();
    renderApp(makeDeps({ send: fake.send }));
    await openChatFromHome("Chats", "Chat");
    await throwMessage("Second question");
    await waitFor(() => expect(screen.getAllByTestId("assistant-message")).toHaveLength(2));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(fake.requests).toHaveLength(1);
    expect(document.querySelector(".t-title")?.textContent).toBe(OLD_TITLE);
  });

  it("does not run after a manual rename", async () => {
    setNamingPrefs([HAIKU]);
    mem.seedFile("Chats/Chat.grapple.json", JSON.stringify(oneTurnChat()));
    const fake = autoSend();
    renderApp(makeDeps({ send: fake.send }));
    await openChatFromHome("Chats", "Chat");
    await renameViaTitle("My own name");
    await throwMessage("A follow-up question");
    await waitFor(() => expect(screen.getAllByTestId("assistant-message")).toHaveLength(1));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(fake.requests).toHaveLength(1);
    expect(document.querySelector(".t-title")?.textContent).toBe("My own name");
  });

  it("does not run when the setting is Off", async () => {
    setNamingPrefs([HAIKU], "off");
    mem.seedFile("Chats/New chat.grapple.json", JSON.stringify(emptyChat()));
    const fake = autoSend();
    renderApp(makeDeps({ send: fake.send }));
    await openChatFromHome("Chats", "New chat");
    await throwMessage(RAMBLING);
    await waitFor(() => expect(screen.getAllByTestId("assistant-message")).toHaveLength(1));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(fake.requests).toHaveLength(1);
    expect(document.querySelector(".t-title")?.textContent).toBe(OLD_TITLE);
    expect(document.querySelector(".t-title")?.classList.contains("is-named")).toBe(false);
  });

  it("does not run after an error", async () => {
    setNamingPrefs([HAIKU]);
    mem.seedFile("Chats/New chat.grapple.json", JSON.stringify(emptyChat()));
    const requests: SendRequest[] = [];
    const send: ReplyDeps["send"] = async (request, onEvent) => {
      requests.push(request);
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 401, requestId: "req_bad" });
      onEvent({
        type: "chunk",
        bytes: encoder.encode('{"error":{"type":"authentication_error","message":"bad key"}}'),
      });
      onEvent({ type: "end" });
    };
    renderApp(makeDeps({ send }));
    await openChatFromHome("Chats", "New chat");
    await throwMessage(RAMBLING);
    await waitFor(() => expect(screen.getAllByTestId("assistant-message")).toHaveLength(1));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(requests).toHaveLength(1);
  });

  it("does not run when a message already has a namingReceiptId", async () => {
    setNamingPrefs([HAIKU]);
    const chat: ChatFile = {
      ...oneTurnChat(),
      messages: [
        {
          id: "u1",
          parentId: null,
          role: "user",
          text: RAMBLING,
          createdAt: NOW,
          namingReceiptId: "r-old",
        },
      ],
    };
    mem.seedFile("Chats/Chat.grapple.json", JSON.stringify(chat));
    const fake = autoSend();
    renderApp(makeDeps({ send: fake.send }));
    await openChatFromHome("Chats", "Chat");
    await throwMessage("Continue.");
    await waitFor(() => expect(screen.getAllByTestId("assistant-message")).toHaveLength(1));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(fake.requests).toHaveLength(1);
  });

  it("does not run for a branch's first reply", async () => {
    setNamingPrefs([HAIKU]);
    const chat: ChatFile = {
      ...oneTurnChat(),
      threads: [
        ...oneTurnChat().threads.map((thread) => ({ ...thread, head: "a1" })),
        {
          id: "side-1",
          name: "Side",
          head: "s1",
          forkedFrom: "a1",
          model: OPUS,
          createdAt: NOW,
          updatedAt: NOW,
        },
      ],
      messages: [
        ...oneTurnChat().messages,
        {
          id: "a1",
          parentId: "u1",
          role: "assistant",
          text: "First reply",
          createdAt: NOW,
          receiptId: "r1",
        },
        { id: "s1", parentId: "a1", role: "user", text: "Side question", createdAt: NOW },
      ],
      receipts: { r1: anthropicReceipt("r1") },
    };
    mem.seedFile("Chats/Chat.grapple.json", JSON.stringify(chat));
    const fake = autoSend();
    renderApp(makeDeps({ send: fake.send }));
    await openChatFromHome("Chats", "Chat");
    const sideRow = await waitFor(() => {
      const row = document.querySelector(".rd-row--thread") as HTMLElement | null;
      if (!row) throw new Error("No side thread row");
      return row;
    });
    fireEvent.click(sideRow);
    await waitFor(() => expect(document.querySelector(".t-title")).toBeTruthy());
    await throwMessage("Another side question");
    await waitFor(() => expect(screen.getAllByTestId("assistant-message")).toHaveLength(2));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(fake.requests).toHaveLength(1);
  });
});

describe("stage 59 Part C: folding into the first reply", () => {
  it("shows the combined cost, the Chat name line, opens the naming receipt, and Use the old name restores it", async () => {
    const chat = namedChat();
    const fileName = `${OLD_TITLE}.grapple.json`;
    mem.seedFile(`Chats/${NEW_TITLE}.grapple.json`, JSON.stringify(chat));
    renderApp(makeDeps());
    await openChatFromHome("Chats", NEW_TITLE);
    await waitFor(() => expect(screen.getByTestId("receipt-panel")).toBeTruthy());

    const mainReceipt = chat.receipts.r1!;
    const namingReceipt = chat.receipts["r-name"]!;
    const combined = formatCents(centsOf(mainReceipt) + centsOf(namingReceipt));
    const meta = screen.getByTestId("reply-meta");
    expect(meta.querySelector(".rd-msg-fact--cost")?.textContent).toBe(combined);
    expect(screen.getByTestId("cost-amount").textContent).toBe(combined);

    const namingLine = await waitFor(() => {
      const line = document.querySelector<HTMLElement>('[data-testid="receipt-naming"]');
      if (!line) throw new Error("No Chat name line");
      return line;
    });
    expect(namingLine.textContent).toContain("Chat name");
    expect(namingLine.textContent).toContain("Claude Haiku 5.5");
    expect(namingLine.textContent).toContain(formatCents(centsOf(namingReceipt)));

    expect(document.querySelector(".t-title.is-named")).toBeNull();
    const oldNameButton = within(namingLine).getByRole("button", { name: "Use the old name" });
    fireEvent.click(oldNameButton);
    await waitFor(() => expect(document.querySelector(".t-title")?.textContent).toBe(OLD_TITLE));
    await waitFor(() => expect(mem.has(`Chats/${fileName}`)).toBe(true));
    expect(mem.has(`Chats/${NEW_TITLE}.grapple.json`)).toBe(false);
    expect(document.querySelector(".t-title.is-named")).toBeNull();
    expect(document.querySelector(".rd-tab-title")?.textContent).toBe(OLD_TITLE);
    expect(
      within(document.querySelector<HTMLElement>('[data-testid="receipt-naming"]')!).queryByRole(
        "button",
        { name: "Use the old name" },
      ),
    ).toBeNull();

    fireEvent.click(
      within(document.querySelector<HTMLElement>('[data-testid="receipt-naming"]')!).getByRole(
        "button",
        { name: "Chat name" },
      ),
    );
    await waitFor(() => {
      const panel = screen.getByTestId("receipt-panel");
      expect(panel.textContent).toContain("claude-haiku-5-5");
      expect(panel.textContent).toContain(NAMING_SYSTEM_TEXT);
      expect(panel.textContent).toContain("req_name");
    });
  });

  it("counts the naming cost once in the receipt total and chat file", async () => {
    const chat = namedChat();
    mem.seedFile(`Chats/${NEW_TITLE}.grapple.json`, JSON.stringify(chat));
    renderApp(makeDeps());
    await openChatFromHome("Chats", NEW_TITLE);
    const combined = formatCents(centsOf(chat.receipts.r1!) + centsOf(chat.receipts["r-name"]!));
    expect(screen.getByTestId("cost-amount").textContent).toBe(combined);
    const saved = savedChat(`Chats/${NEW_TITLE}.grapple.json`);
    expect(Object.keys(saved.receipts)).toHaveLength(2);
  });
});

describe("stage 59 Part D: the race", () => {
  it("discards a name when the chat was renamed in flight, but keeps and counts the receipt", async () => {
    setNamingPrefs([HAIKU]);
    mem.seedFile("Chats/New chat.grapple.json", JSON.stringify(emptyChat()));
    let releaseNaming: () => void = () => {};
    const namingGate = new Promise<void>((resolve) => {
      releaseNaming = resolve;
    });
    const requests: SendRequest[] = [];
    const send: ReplyDeps["send"] = async (request, onEvent) => {
      requests.push(request);
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 200, requestId: `req_${requests.length}` });
      const parsed = JSON.parse(request.body) as { system?: string };
      const isNaming = parsed.system === NAMING_SYSTEM_TEXT;
      if (isNaming) await namingGate;
      onEvent({
        type: "chunk",
        bytes: encoder.encode(
          anthropicStream(
            isNaming ? "Auto generated name" : "First reply text",
            isNaming ? 300 : 1000,
            isNaming ? 8 : 10,
          ),
        ),
      });
      onEvent({ type: "end" });
    };
    renderApp(makeDeps({ send }));
    await openChatFromHome("Chats", "New chat");
    await throwMessage(RAMBLING);
    await waitFor(() => expect(requests).toHaveLength(2));

    await renameViaTitle("My manual name");
    expect(document.querySelector(".t-title")?.textContent).toBe("My manual name");
    await act(async () => {
      releaseNaming();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const path = "Chats/My manual name.grapple.json";
    await waitFor(() => {
      const saved = savedChat(path);
      expect(Object.values(saved.receipts).some((item) => item.naming === true)).toBe(true);
    });
    expect(document.querySelector(".t-title")?.textContent).toBe("My manual name");
    expect(document.querySelector(".t-title.is-named")).toBeNull();
    expect(mem.has("Chats/New chat.grapple.json")).toBe(false);
    expect(mem.has(path)).toBe(true);
    const saved = savedChat(path);
    const reply = saved.messages.find((message) => message.role === "assistant")!;
    expect(reply.namingReceiptId).toBeTruthy();
    expect(saved.receipts[reply.namingReceiptId!]?.naming).toBe(true);
    const meta = screen.getByTestId("reply-meta");
    expect(meta.querySelector(".rd-msg-fact--cost")?.textContent).toBe(
      formatCents(centsOf(saved.receipts[reply.receiptId!]!) + centsOf(saved.receipts[reply.namingReceiptId!]!)),
    );
  });
});

describe("stage 59 Part E: the setting", () => {
  it("stores and reads back auto/off, and malformed storage reads as auto", async () => {
    hydratePrefs({});
    expect(loadChatNaming()).toBe("auto");
    saveChatNaming("off");
    expect(loadChatNaming()).toBe("off");
    await flushPrefs();
    expect(prefsSnapshot()["grapple.chatNaming.v1"]).toBe("off");
    saveChatNaming("auto");
    await flushPrefs();
    expect(prefsSnapshot()["grapple.chatNaming.v1"]).toBe("auto");
    hydratePrefs({ "grapple.chatNaming.v1": "weird" });
    expect(loadChatNaming()).toBe("auto");
    hydratePrefs({ "grapple.chatNaming.v1": "off" });
    expect(loadChatNaming()).toBe("off");
  });

  it("shows the Name chats for me switch in General with its help line", async () => {
    render(<Settings version="0.1.0" />);
    expect(
      screen.getByText(
        "After the first reply, the chat's own model writes a short name. Its cost is part of that reply.",
      ),
    ).toBeTruthy();
    const toggle = screen.getByRole("switch", { name: "Name chats for me" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("false"));
    expect(prefsSnapshot()["grapple.chatNaming.v1"]).toBe("off");
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
    expect(prefsSnapshot()["grapple.chatNaming.v1"]).toBe("auto");
    await flushPrefs();
  });
});

describe("stage 59 CSS", () => {
  it("has section 52 in readout.css", () => {
    const css = readFileSync(`${process.cwd()}/src/ui/styles/readout.css`, "utf8");
    expect(css).toContain("@keyframes rd-named");
    expect(css).toContain(".t-title.is-named");
  });
});
