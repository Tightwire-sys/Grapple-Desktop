// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import App from "./App";
import Markdown from "./Markdown";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import type { SendRequest } from "../core/providers/send-events";
import type { Aside, ChatFile } from "../core/chat-file";
import type { ModelRef, Receipt } from "../core/types";
import { ASIDE_SYSTEM_TEXT } from "../core/asides";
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
import { hydratePrefs, resetPrefsForTests } from "./prefs";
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
const CHAT_PATH = "Chats/Chat.grapple.json";
const HAIKU: ModelRef = { provider: "anthropic", id: "claude-haiku-5-5" };
const OPUS: ModelRef = { provider: "anthropic", id: "claude-opus-5-5" };
const encoder = new TextEncoder();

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
    usage: { inputTokens: 1000, outputTokens: 20 },
    ...extra,
  };
}

function openRouterAsideReceipt(id: string): Receipt {
  return {
    id,
    provider: "openrouter",
    model: "acme/plain",
    startedAt: NOW,
    finishedAt: NOW,
    request: {
      url: "https://openrouter.ai/api/v1/chat/completions",
      headers: {},
      body: JSON.stringify({ model: "acme/plain", messages: [] }),
    },
    response: { status: 200, stopReason: "end_turn" },
    usage: { inputTokens: 100, outputTokens: 10 },
    cost: { actualCents: 0.02, priceFileDate: "openrouter" },
    aside: true,
  };
}

function chatFile(extra: Partial<ChatFile> = {}): ChatFile {
  return {
    grapple: 2,
    id: "chat-1",
    title: "Chat",
    createdAt: NOW,
    updatedAt: NOW,
    threads: [
      {
        id: "main",
        name: "main",
        head: "a2",
        forkedFrom: null,
        model: OPUS,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ],
    messages: [
      { id: "u1", parentId: null, role: "user", text: "First", createdAt: NOW },
      {
        id: "a1",
        parentId: "u1",
        role: "assistant",
        text: "Prompt caching makes a long chat cheaper; the unchanged start of the conversation is reused.",
        createdAt: NOW,
        receiptId: "r1",
      },
      { id: "u2", parentId: "a1", role: "user", text: "Second", createdAt: NOW },
      {
        id: "a2",
        parentId: "u2",
        role: "assistant",
        text: "A second reply with **bold** and plain text.",
        createdAt: NOW,
        receiptId: "r2",
      },
    ],
    receipts: {
      r1: anthropicReceipt("r1"),
      r2: anthropicReceipt("r2"),
    },
    ...extra,
  };
}

function chatWithAside(): ChatFile {
  const aside: Aside = {
    id: "aside-1",
    messageId: "a1",
    passage: "the unchanged start",
    occurrence: 0,
    question: "Does it survive edits?",
    answer: "Yes, until a byte changes near the top.",
    model: { provider: "openrouter", id: "acme/plain" },
    receiptId: "r-aside",
    createdAt: NOW,
  };
  return chatFile({
    asides: [aside],
    receipts: {
      ...chatFile().receipts,
      "r-aside": openRouterAsideReceipt("r-aside"),
    },
  });
}

function chatWithTwoAsides(): ChatFile {
  const first: Aside = {
    id: "aside-1",
    messageId: "a1",
    passage: "the unchanged start",
    occurrence: 0,
    question: "Does it survive edits?",
    answer: "Yes, until a byte changes near the top.",
    model: { provider: "openrouter", id: "acme/plain" },
    receiptId: "r-aside-1",
    createdAt: NOW,
  };
  const second: Aside = {
    id: "aside-2",
    messageId: "a1",
    passage: "Prompt caching",
    occurrence: 0,
    question: "Why is it cheap?",
    answer: "Because the prefix is reused.",
    model: { provider: "openrouter", id: "acme/plain" },
    receiptId: "r-aside-2",
    createdAt: NOW,
  };
  return chatFile({
    asides: [first, second],
    receipts: {
      ...chatFile().receipts,
      "r-aside-1": openRouterAsideReceipt("r-aside-1"),
      "r-aside-2": openRouterAsideReceipt("r-aside-2"),
    },
  });
}

function anthropicStream(text: string): string {
  return [
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_TEST","usage":{"input_tokens":1000}}}\n\n',
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
    text.length === 0
      ? ""
      : `event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":${JSON.stringify(text)}}}\n\n`,
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":10}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ].join("");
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

function renderApp(deps: ReplyDeps = makeDeps()) {
  return render(
    <ReplyDepsProvider deps={deps}>
      <App />
    </ReplyDepsProvider>,
  );
}

function capturingSend(reply = "Aside answer.") {
  const requests: SendRequest[] = [];
  const send: ReplyDeps["send"] = async (request, onEvent) => {
    requests.push(request);
    onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
    onEvent({ type: "head", status: 200, requestId: `req_${requests.length}` });
    onEvent({ type: "chunk", bytes: encoder.encode(anthropicStream(reply)) });
    onEvent({ type: "end" });
  };
  return { requests, send };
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

function textNodeIn(root: Node, needle: string): Text {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (node.data.includes(needle)) return node;
  }
  throw new Error(`No text node with ${needle}`);
}

function selectText(root: Node, needle: string): void {
  const node = textNodeIn(root, needle);
  const start = node.data.indexOf(needle);
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, start + needle.length);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

function selectAcross(startRoot: Node, startNeedle: string, endRoot: Node, endNeedle: string): void {
  const startNode = textNodeIn(startRoot, startNeedle);
  const endNode = textNodeIn(endRoot, endNeedle);
  const range = document.createRange();
  range.setStart(startNode, startNode.data.indexOf(startNeedle));
  range.setEnd(endNode, endNode.data.indexOf(endNeedle) + endNeedle.length);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

function clearSelection(): void {
  window.getSelection()?.removeAllRanges();
}

async function showBarFor(root: Node, needle: string): Promise<HTMLElement> {
  selectText(root, needle);
  fireEvent.pointerUp(window);
  return waitFor(() => {
    const bar = document.querySelector(".rd-selbar") as HTMLElement | null;
    if (!bar) throw new Error("No selection bar");
    return bar;
  });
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
  clearSelection();
  Reflect.deleteProperty(navigator, "clipboard");
  clearChatFactsCache();
  clearThreadSummaryCache();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("stage 58 Part A: the selection bar", () => {
  it("shows Ask, Quote and Copy for a selection inside one reply body, and hides on Esc", async () => {
    mem.seedFile(CHAT_PATH, JSON.stringify(chatFile()));
    renderApp();
    await openChatFromHome("Chats", "Chat");
    const replies = await screen.findAllByTestId("assistant-message");
    const body = replies[0]!.querySelector('[data-testid="reply-text"]') as HTMLElement;
    const bar = await showBarFor(body, "Prompt caching");
    expect(bar.querySelector('svg[data-icon="ask-16"]')).toBeTruthy();
    const labels = [...bar.querySelectorAll("button")].map((button) => button.textContent?.trim());
    expect(labels).toEqual(["Ask", "Quote", "Copy"]);
    expect(bar.querySelectorAll(".rd-selbar-sep")).toHaveLength(2);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(document.querySelector(".rd-selbar")).toBeNull();
  });

  it("does not show across two messages, in a user message, or on a streaming reply", async () => {
    let release: () => void = () => {};
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const deps = makeDeps({
      send: async (request, onEvent) => {
        onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
        onEvent({ type: "head", status: 200, requestId: "req_stream" });
        onEvent({ type: "chunk", bytes: encoder.encode(anthropicStream("Streaming reply text")) });
        await pending;
      },
    });
    mem.seedFile(CHAT_PATH, JSON.stringify(chatFile()));
    renderApp(deps);
    await openChatFromHome("Chats", "Chat");
    const replies = await screen.findAllByTestId("assistant-message");
    const firstBody = replies[0]!.querySelector('[data-testid="reply-text"]') as HTMLElement;
    const secondBody = replies[1]!.querySelector('[data-testid="reply-text"]') as HTMLElement;

    selectAcross(firstBody, "Prompt", secondBody, "second");
    fireEvent.pointerUp(window);
    expect(document.querySelector(".rd-selbar")).toBeNull();

    const userBody = document.querySelector(".rd-msg--you .rd-msg-body") as HTMLElement;
    selectText(userBody, "First");
    fireEvent.pointerUp(window);
    expect(document.querySelector(".rd-selbar")).toBeNull();

    clearSelection();
    typeInComposer("Another");
    await act(async () => {
      pressInComposer("Enter");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const streamingReply = await waitFor(() => {
      const articles = screen.getAllByTestId("assistant-message");
      const last = articles[articles.length - 1] as HTMLElement;
      if (!last.querySelector('[data-testid="stream-caret"]')) throw new Error("not streaming yet");
      return last;
    });
    clearSelection();
    selectText(streamingReply, "Streaming");
    fireEvent.pointerUp(window);
    expect(document.querySelector(".rd-selbar")).toBeNull();
    release();
  });

  it("hides on scrolling and Copy writes the plain text", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    mem.seedFile(CHAT_PATH, JSON.stringify(chatFile()));
    renderApp();
    await openChatFromHome("Chats", "Chat");
    const replies = await screen.findAllByTestId("assistant-message");
    const body = replies[0]!.querySelector('[data-testid="reply-text"]') as HTMLElement;
    const bar = await showBarFor(body, "Prompt caching");
    fireEvent.click(within(bar).getByRole("button", { name: "Copy" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("Prompt caching"));
    expect(document.querySelector(".rd-selbar")).toBeNull();

    const thread = document.querySelector(".t-thread") as HTMLElement;
    await showBarFor(body, "Prompt caching");
    fireEvent.scroll(thread);
    expect(document.querySelector(".rd-selbar")).toBeNull();
  });
});

describe("stage 58 Part B: asking", () => {
  function setHelpers(models: ModelRef[]): void {
    hydratePrefs({
      "grapple.helpers.v1": JSON.stringify({ on: true, models }),
    });
  }

  it("asks with the first usable helper model, streams the answer, and saves the aside and receipt", async () => {
    setHelpers([HAIKU]);
    mem.seedFile(CHAT_PATH, JSON.stringify(chatFile()));
    const fake = capturingSend("It survives until a byte changes.");
    renderApp(makeDeps({ send: fake.send }));
    await openChatFromHome("Chats", "Chat");
    const replies = await screen.findAllByTestId("assistant-message");
    const body = replies[0]!.querySelector('[data-testid="reply-text"]') as HTMLElement;
    const bar = await showBarFor(body, "the unchanged start");
    fireEvent.click(within(bar).getByRole("button", { name: "Ask" }));
    const ask = await waitFor(() => {
      const element = document.querySelector(".rd-ask") as HTMLElement | null;
      if (!element) throw new Error("No ask popover");
      return element;
    });
    expect(ask.querySelector(".rd-ask-quote")?.textContent).toBe("the unchanged start");
    const input = ask.querySelector(".rd-ask-input") as HTMLInputElement;
    expect(input.placeholder).toBe("Ask about this…");
    expect(ask.querySelector(".rd-ask-model")?.textContent).toBe("Claude Haiku 5.5 ▾");
    expect(ask.querySelector(".rd-ask-foot")?.textContent).toContain(
      "Sends the passage, this reply and your question",
    );
    expect(ask.querySelector(".rd-ask-foot")?.textContent).toContain("⏎ ask");

    fireEvent.keyDown(input, { key: "Enter" });
    expect(fake.requests).toHaveLength(0);

    fireEvent.change(input, { target: { value: "Does it survive edits?" } });
    act(() => {
      fireEvent.keyDown(input, { key: "Enter" });
    });
    await waitFor(() => expect(fake.requests).toHaveLength(1));
    const bodyText = fake.requests[0]!.body;
    const parsed = JSON.parse(bodyText) as { system?: string; model: string; tools?: unknown };
    expect(parsed.model).toBe("claude-haiku-5-5");
    expect(parsed.system).toBe(ASIDE_SYSTEM_TEXT);
    expect(parsed.tools).toBeUndefined();
    expect(bodyText).toContain("<reply>");
    expect(bodyText).toContain("<passage>\\nthe unchanged start\\n</passage>");
    expect(bodyText).toContain("Does it survive edits?");

    await screen.findByText("It survives until a byte changes.");
    const mark = await waitFor(() => {
      const found = document.querySelector(".rd-asked") as HTMLElement | null;
      if (!found) throw new Error("No mark");
      return found;
    });
    expect(mark.getAttribute("data-aside-id")).toMatch(/^aside-/);
    expect(mark.querySelector(".rd-asked-n")?.textContent).toBe("1");

    const foot = document.querySelector(".rd-ask-foot") as HTMLElement;
    expect(foot.textContent).toContain("·");
    expect(foot.textContent).toContain("¢");
    expect(within(foot).getByRole("button", { name: "Receipt" })).toBeTruthy();
    expect(within(foot).getByRole("button", { name: "Continue in a side thread" })).toBeTruthy();

    await waitFor(() => {
      const written = mem.read(CHAT_PATH);
      expect(written).toContain('"asides"');
      const saved = JSON.parse(written) as ChatFile;
      expect(saved.asides).toHaveLength(1);
      expect(saved.asides![0]).toMatchObject({
        messageId: "a1",
        passage: "the unchanged start",
        occurrence: 0,
        question: "Does it survive edits?",
        answer: "It survives until a byte changes.",
        model: HAIKU,
      });
      expect(saved.receipts[saved.asides![0]!.receiptId]?.aside).toBe(true);
    });
  });

  it("renders the answer as Markdown, focuses .rd-ask, and keeps both foot buttons", async () => {
    setHelpers([HAIKU]);
    mem.seedFile(CHAT_PATH, JSON.stringify(chatFile()));
    let release: () => void = () => {};
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const send: ReplyDeps["send"] = async (request, onEvent) => {
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 200, requestId: "req_bold" });
      onEvent({
        type: "chunk",
        bytes: encoder.encode(anthropicStream("**grape.cool** is the domain.")),
      });
      await pending;
      onEvent({ type: "end" });
    };
    renderApp(makeDeps({ send }));
    await openChatFromHome("Chats", "Chat");
    const replies = await screen.findAllByTestId("assistant-message");
    const body = replies[0]!.querySelector('[data-testid="reply-text"]') as HTMLElement;
    const bar = await showBarFor(body, "the unchanged start");
    fireEvent.click(within(bar).getByRole("button", { name: "Ask" }));
    const input = await waitFor(() => {
      const element = document.querySelector(".rd-ask-input") as HTMLInputElement | null;
      if (!element) throw new Error("No input");
      return element;
    });
    fireEvent.change(input, { target: { value: "What is the domain?" } });
    act(() => {
      fireEvent.keyDown(input, { key: "Enter" });
    });
    await waitFor(() => {
      const answer = document.querySelector(".rd-ask-answer.markdown");
      if (!answer?.querySelector("strong")) throw new Error("No strong answer yet");
      return answer;
    });
    const streamingAnswer = document.querySelector(".rd-ask-answer.markdown") as HTMLElement;
    expect(streamingAnswer.querySelector("strong")?.textContent).toBe("grape.cool");
    expect(streamingAnswer.textContent).not.toContain("**");

    act(() => release());
    await waitFor(() => expect(document.querySelector(".rd-asked")).toBeTruthy());
    const ask = await waitFor(() => {
      const element = document.querySelector(".rd-ask") as HTMLElement | null;
      if (!element) throw new Error("No ask popover");
      if (element.querySelector("strong") === null) throw new Error("Not finished");
      return element;
    });
    expect(ask.tabIndex).toBe(-1);
    expect(ask.querySelector(".rd-ask-answer.markdown strong")?.textContent).toBe("grape.cool");
    expect(ask.querySelector(".rd-ask-answer.markdown")?.textContent).not.toContain("**");
    await waitFor(() => expect(document.activeElement).toBe(ask));
    expect(document.activeElement?.tagName).not.toBe("BUTTON");
    const foot = ask.querySelector(".rd-ask-foot") as HTMLElement;
    expect(within(foot).getByRole("button", { name: "Receipt" })).toBeTruthy();
    expect(within(foot).getByRole("button", { name: "Continue in a side thread" })).toBeTruthy();

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(document.querySelector(".rd-ask")).toBeNull());
    const mark = document.querySelector(".rd-asked") as HTMLElement;
    fireEvent.click(mark);
    const reopened = await waitFor(() => {
      const element = document.querySelector(".rd-ask") as HTMLElement | null;
      if (!element || element.querySelector("strong") === null) throw new Error("No reopened popover");
      return element;
    });
    expect(reopened.querySelector("strong")?.textContent).toBe("grape.cool");
    expect(reopened.textContent).not.toContain("**");
    await waitFor(() => expect(document.activeElement).toBe(reopened));
  });

  it("lets the chip's menu change the model for that aside only", async () => {
    setHelpers([HAIKU]);
    mem.seedFile(CHAT_PATH, JSON.stringify(chatFile()));
    const fake = capturingSend("First answer.");
    renderApp(makeDeps({ send: fake.send }));
    await openChatFromHome("Chats", "Chat");
    const replies = await screen.findAllByTestId("assistant-message");
    let body = replies[0]!.querySelector('[data-testid="reply-text"]') as HTMLElement;
    let bar = await showBarFor(body, "the unchanged start");
    fireEvent.click(within(bar).getByRole("button", { name: "Ask" }));
    const chip = await waitFor(() => {
      const button = document.querySelector(".rd-ask-model") as HTMLButtonElement | null;
      if (!button) throw new Error("No model chip");
      return button;
    });
    fireEvent.click(chip);
    const option = await screen.findByRole("menuitem", { name: "Claude Opus 5.5" });
    fireEvent.click(option);
    const input = document.querySelector(".rd-ask-input") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "Which model?" } });
    act(() => {
      fireEvent.keyDown(input, { key: "Enter" });
    });
    await waitFor(() => expect(fake.requests).toHaveLength(1));
    expect((JSON.parse(fake.requests[0]!.body) as { model: string }).model).toBe("claude-opus-5-5");
    await screen.findByText("First answer.");
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(document.querySelector(".rd-ask")).toBeNull());

    clearSelection();
    body = replies[0]!.querySelector('[data-testid="reply-text"]') as HTMLElement;
    bar = await showBarFor(body, "long chat");
    fireEvent.click(within(bar).getByRole("button", { name: "Ask" }));
    const chipAgain = await waitFor(() => {
      const button = document.querySelector(".rd-ask-model") as HTMLButtonElement | null;
      if (!button) throw new Error("No model chip");
      return button;
    });
    expect(chipAgain.textContent).toBe("Claude Haiku 5.5 ▾");
  });

  it("shows today's error text and does not save a failed aside", async () => {
    setHelpers([HAIKU]);
    mem.seedFile(CHAT_PATH, JSON.stringify(chatFile()));
    const send: ReplyDeps["send"] = async (request, onEvent) => {
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 401, requestId: "req_bad" });
      onEvent({ type: "chunk", bytes: encoder.encode('{"error":{"type":"authentication_error","message":"bad key"}}') });
      onEvent({ type: "end" });
    };
    renderApp(makeDeps({ send }));
    await openChatFromHome("Chats", "Chat");
    const replies = await screen.findAllByTestId("assistant-message");
    const body = replies[0]!.querySelector('[data-testid="reply-text"]') as HTMLElement;
    const bar = await showBarFor(body, "Prompt caching");
    fireEvent.click(within(bar).getByRole("button", { name: "Ask" }));
    const input = await waitFor(() => {
      const element = document.querySelector(".rd-ask-input") as HTMLInputElement | null;
      if (!element) throw new Error("No input");
      return element;
    });
    fireEvent.change(input, { target: { value: "What fails?" } });
    act(() => {
      fireEvent.keyDown(input, { key: "Enter" });
    });
    await screen.findByText("Claude didn't accept your key. Check it in Settings.");
    expect(document.querySelector(".rd-asked")).toBeNull();
    expect(mem.read(CHAT_PATH)).not.toContain('"asides"');
  });
});

describe("stage 58 Part D: the mark", () => {
  it("wraps the passage across a bold and plain run with one number", () => {
    const { container } = render(
      <Markdown
        text="A second reply with **bold** and plain text."
        marks={[{ id: "aside-1", passage: "reply with bold", occurrence: 0, n: 1 }]}
      />,
    );
    const spans = [...container.querySelectorAll<HTMLElement>(".rd-asked")];
    expect(spans.length).toBe(2);
    expect(spans.every((span) => span.dataset.asideId === "aside-1")).toBe(true);
    expect(spans[0]!.textContent).toContain("reply with ");
    expect(spans[1]!.textContent).toContain("bold");
    const numbers = container.querySelectorAll(".rd-asked-n");
    expect(numbers).toHaveLength(1);
    expect(numbers[0]!.textContent).toBe("1");
    expect(spans[1]!.contains(numbers[0]!)).toBe(true);
  });

  it("marks the second occurrence when occurrence is 1 and shows no mark for a missing passage", () => {
    const { container, rerender } = render(
      <Markdown
        text="one two one"
        marks={[{ id: "aside-2", passage: "one", occurrence: 1, n: 1 }]}
      />,
    );
    const spans = [...container.querySelectorAll<HTMLElement>(".rd-asked")];
    expect(spans).toHaveLength(1);
    expect(spans[0]!.textContent).toBe("one1");
    const paragraph = container.querySelector(".markdown-body p")!;
    expect(paragraph.textContent).toBe("one two one1");

    rerender(
      <Markdown
        text="one two one"
        marks={[{ id: "aside-3", passage: "missing", occurrence: 0, n: 1 }]}
      />,
    );
    expect(container.querySelector(".rd-asked")).toBeNull();
  });

  it("reopens the saved aside's answer when clicked, with its Receipt and side-thread action", async () => {
    mem.seedFile(CHAT_PATH, JSON.stringify(chatWithAside()));
    renderApp();
    await openChatFromHome("Chats", "Chat");
    const mark = await waitFor(() => {
      const found = document.querySelector(".rd-asked") as HTMLElement | null;
      if (!found) throw new Error("No mark");
      return found;
    });
    fireEvent.click(mark);
    const ask = await waitFor(() => {
      const element = document.querySelector(".rd-ask") as HTMLElement | null;
      if (!element) throw new Error("No ask popover");
      return element;
    });
    expect(ask.querySelector(".rd-ask-quote")?.textContent).toBe("the unchanged start");
    expect(ask.textContent).toContain("Does it survive edits?");
    expect(ask.textContent).toContain("Yes, until a byte changes near the top.");
    const foot = ask.querySelector(".rd-ask-foot") as HTMLElement;
    expect(foot.textContent).toContain("0.02¢");
    expect(within(foot).getByRole("button", { name: "Receipt" })).toBeTruthy();
    expect(within(foot).getByRole("button", { name: "Continue in a side thread" })).toBeTruthy();

    fireEvent.click(within(foot).getByRole("button", { name: "Receipt" }));
    const panel = await screen.findByTestId("receipt-panel");
    expect(panel.textContent).toContain("acme/plain");
    expect(panel.textContent).toContain("0.02¢");
  });

  it("continues in a side thread from the reply, with the quote, question and answer", async () => {
    mem.seedFile(CHAT_PATH, JSON.stringify(chatWithAside()));
    renderApp();
    await openChatFromHome("Chats", "Chat");
    const mark = await waitFor(() => {
      const found = document.querySelector(".rd-asked") as HTMLElement | null;
      if (!found) throw new Error("No mark");
      return found;
    });
    fireEvent.click(mark);
    const continueButton = await screen.findByRole("button", { name: "Continue in a side thread" });
    fireEvent.click(continueButton);
    const quote = await waitFor(() => {
      const element = document.querySelector(".rd-msg--you blockquote") as HTMLElement | null;
      if (!element) throw new Error("No branch quote");
      return element;
    });
    expect(quote.textContent?.trim()).toBe("the unchanged start");
    const user = quote.closest(".rd-msg--you") as HTMLElement;
    expect(user.textContent).toContain("Does it survive edits?");
    const replies = screen.getAllByTestId("assistant-message");
    const reply = replies[replies.length - 1]!.querySelector('[data-testid="reply-text"]') as HTMLElement;
    expect(reply.textContent).toContain("Yes, until a byte changes near the top.");
    expect(document.querySelectorAll(".rd-asked")).toHaveLength(0);
    await waitFor(() => {
      const saved = JSON.parse(mem.read(CHAT_PATH)) as ChatFile;
      expect(saved.threads).toHaveLength(2);
      const thread = saved.threads[1]!;
      expect(thread.model).toEqual({ provider: "openrouter", id: "acme/plain" });
      expect(thread.forkedFrom).toBe("a1");
      expect(saved.asides?.[0]?.continuedTo).toBe(thread.id);
      expect(saved.messages.some((message) => message.text === "> the unchanged start\n\nDoes it survive edits?")).toBe(true);
    });
  });

  it("hides a continued aside's mark, renumbers other marks, and restores it when the side thread is removed", async () => {
    mem.seedFile(CHAT_PATH, JSON.stringify(chatWithTwoAsides()));
    renderApp();
    await openChatFromHome("Chats", "Chat");
    await waitFor(() => expect(document.querySelectorAll(".rd-asked")).toHaveLength(2));
    expect(
      document.querySelector('.rd-asked[data-aside-id="aside-1"] .rd-asked-n')?.textContent,
    ).toBe("1");
    expect(
      document.querySelector('.rd-asked[data-aside-id="aside-2"] .rd-asked-n')?.textContent,
    ).toBe("2");

    fireEvent.click(document.querySelector('.rd-asked[data-aside-id="aside-1"]') as HTMLElement);
    const continueButton = await screen.findByRole("button", { name: "Continue in a side thread" });
    fireEvent.click(continueButton);
    await waitFor(() => expect(document.querySelectorAll(".rd-asked")).toHaveLength(1));
    const second = document.querySelector(".rd-asked") as HTMLElement;
    expect(second.dataset.asideId).toBe("aside-2");
    expect(second.querySelector(".rd-asked-n")?.textContent).toBe("1");
    await waitFor(() => {
      const saved = JSON.parse(mem.read(CHAT_PATH)) as ChatFile;
      expect(saved.threads).toHaveLength(2);
      expect(saved.asides?.find((item) => item.id === "aside-1")?.continuedTo).toBe(saved.threads[1]?.id);
    });

    const pane = screen.getByTestId("workspace");
    const tabs = within(pane).getAllByRole("tab");
    const threadsTab = tabs.find((tab) => /threads/i.test(tab.textContent ?? ""));
    if (!threadsTab) throw new Error("No threads tab");
    fireEvent.click(threadsTab);
    const threadFoot = await waitFor(() => {
      const element = pane.querySelector(".rd-tmap-foot") as HTMLElement | null;
      if (!element) throw new Error("No thread map foot");
      return element;
    });
    fireEvent.click(within(threadFoot).getByRole("button", { name: "Delete thread" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete thread" }));
    await waitFor(() => {
      const mark = document.querySelector('.rd-asked[data-aside-id="aside-1"]');
      if (!mark) throw new Error("Mark not restored");
      expect(mark.querySelector(".rd-asked-n")?.textContent).toBe("1");
      expect(document.querySelector('.rd-asked[data-aside-id="aside-2"] .rd-asked-n')?.textContent).toBe("2");
    });
    await waitFor(() => {
      const saved = JSON.parse(mem.read(CHAT_PATH)) as ChatFile;
      expect(saved.asides?.find((item) => item.id === "aside-1")?.continuedTo).toBeUndefined();
    });
  });
});

describe("stage 58 Part E: Quote", () => {
  it("shows the chip, removes it, and disables Throw when there is no typed text", async () => {
    mem.seedFile(CHAT_PATH, JSON.stringify(chatFile()));
    renderApp();
    await openChatFromHome("Chats", "Chat");
    const replies = await screen.findAllByTestId("assistant-message");
    const body = replies[0]!.querySelector('[data-testid="reply-text"]') as HTMLElement;
    const bar = await showBarFor(body, "Prompt caching");
    fireEvent.click(within(bar).getByRole("button", { name: "Quote" }));
    const chip = await waitFor(() => {
      const element = document.querySelector(".rd-quote-chip") as HTMLElement | null;
      if (!element) throw new Error("No quote chip");
      return element;
    });
    expect(chip.querySelector("span")?.textContent).toBe("Prompt caching");
    const send = screen.getByRole("button", { name: "Throw grapple (send)" }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    fireEvent.click(within(chip).getByTitle("Remove the quote"));
    expect(document.querySelector(".rd-quote-chip")).toBeNull();
  });

  it("adds quote chips in order, ignores a duplicate, and removes only the chosen chip", async () => {
    mem.seedFile(CHAT_PATH, JSON.stringify(chatFile()));
    renderApp();
    await openChatFromHome("Chats", "Chat");
    const bodyNow = () =>
      screen
        .getAllByTestId("assistant-message")[0]!
        .querySelector('[data-testid="reply-text"]') as HTMLElement;
    let bar = await showBarFor(bodyNow(), "Prompt caching");
    fireEvent.click(within(bar).getByRole("button", { name: "Quote" }));
    await waitFor(() => expect(document.querySelectorAll(".rd-quote-chip")).toHaveLength(1));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    clearSelection();
    bar = await showBarFor(bodyNow(), "Prompt caching");
    fireEvent.click(within(bar).getByRole("button", { name: "Quote" }));
    expect(document.querySelectorAll(".rd-quote-chip")).toHaveLength(1);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    clearSelection();
    bar = await showBarFor(bodyNow(), "the unchanged start");
    fireEvent.click(within(bar).getByRole("button", { name: "Quote" }));
    await waitFor(() => expect(document.querySelectorAll(".rd-quote-chip")).toHaveLength(2));
    const labels = [...document.querySelectorAll(".rd-quote-chip > span")].map(
      (node) => node.textContent,
    );
    expect(labels).toEqual(["Prompt caching", "the unchanged start"]);
    const firstChip = document.querySelector(".rd-quote-chip") as HTMLElement;
    fireEvent.click(within(firstChip).getByTitle("Remove the quote"));
    await waitFor(() => expect(document.querySelectorAll(".rd-quote-chip")).toHaveLength(1));
    expect(document.querySelector(".rd-quote-chip > span")?.textContent).toBe("the unchanged start");
  });

  it("disables Quote at five passages", async () => {
    mem.seedFile(CHAT_PATH, JSON.stringify(chatFile()));
    renderApp();
    await openChatFromHome("Chats", "Chat");
    const bodyNow = () =>
      screen
        .getAllByTestId("assistant-message")[0]!
        .querySelector('[data-testid="reply-text"]') as HTMLElement;
    for (const passage of ["Prompt", "caching", "makes", "long", "chat"]) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      clearSelection();
      const bar = await showBarFor(bodyNow(), passage);
      fireEvent.click(within(bar).getByRole("button", { name: "Quote" }));
      await waitFor(() => expect(document.querySelector(".rd-selbar")).toBeNull());
    }
    await waitFor(() => expect(document.querySelectorAll(".rd-quote-chip")).toHaveLength(5));
    clearSelection();
    const bar = await showBarFor(bodyNow(), "cheaper");
    const quoteButton = within(bar).getByRole("button", { name: "Quote" }) as HTMLButtonElement;
    expect(quoteButton.disabled).toBe(true);
    expect(quoteButton.title).toBe("You can quote up to 5 passages");
  });

  it("sends two quoted passages separated by blank lines", async () => {
    mem.seedFile(CHAT_PATH, JSON.stringify(chatFile()));
    const fake = capturingSend("Quoted reply.");
    renderApp(makeDeps({ send: fake.send }));
    await openChatFromHome("Chats", "Chat");
    const bodyNow = () =>
      screen
        .getAllByTestId("assistant-message")[0]!
        .querySelector('[data-testid="reply-text"]') as HTMLElement;
    let bar = await showBarFor(bodyNow(), "Prompt caching");
    fireEvent.click(within(bar).getByRole("button", { name: "Quote" }));
    await waitFor(() => expect(document.querySelector(".rd-quote-chip")).toBeTruthy());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    clearSelection();
    bar = await showBarFor(bodyNow(), "the unchanged start");
    fireEvent.click(within(bar).getByRole("button", { name: "Quote" }));
    await waitFor(() => expect(document.querySelectorAll(".rd-quote-chip")).toHaveLength(2));
    typeInComposer("What about this?");
    await act(async () => {
      pressInComposer("Enter");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(fake.requests.length).toBeGreaterThan(0));
    const parsed = JSON.parse(fake.requests[0]!.body) as {
      messages: Array<{ role: string; content: string }>;
    };
    const users = parsed.messages.filter((message) => message.role === "user");
    const expected = "> Prompt caching\n\n> the unchanged start\n\nWhat about this?";
    expect(users[users.length - 1]?.content.endsWith(expected)).toBe(true);
    await waitFor(() => expect(document.querySelectorAll(".rd-quote-chip")).toHaveLength(0));
    const saved = JSON.parse(mem.read(CHAT_PATH)) as ChatFile;
    const stored = saved.messages.filter((message) => message.role === "user").pop();
    expect(stored?.text).toBe(expected);
  });

  it("sends the quoted passage, a blank line, then the typed text", async () => {
    mem.seedFile(CHAT_PATH, JSON.stringify(chatFile()));
    const fake = capturingSend("Quoted reply.");
    renderApp(makeDeps({ send: fake.send }));
    await openChatFromHome("Chats", "Chat");
    const replies = await screen.findAllByTestId("assistant-message");
    const body = replies[0]!.querySelector('[data-testid="reply-text"]') as HTMLElement;
    const bar = await showBarFor(body, "Prompt caching");
    fireEvent.click(within(bar).getByRole("button", { name: "Quote" }));
    await waitFor(() => expect(document.querySelector(".rd-quote-chip")).toBeTruthy());
    typeInComposer("What about this?");
    await act(async () => {
      pressInComposer("Enter");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(fake.requests.length).toBeGreaterThan(0));
    const parsed = JSON.parse(fake.requests[0]!.body) as {
      messages: Array<{ role: string; content: string }>;
    };
    const users = parsed.messages.filter((message) => message.role === "user");
    expect(users[users.length - 1]?.content.endsWith("> Prompt caching\n\nWhat about this?")).toBe(
      true,
    );
    await waitFor(() => expect(document.querySelector(".rd-quote-chip")).toBeNull());
    const saved = JSON.parse(mem.read(CHAT_PATH)) as ChatFile;
    const stored = saved.messages.filter((message) => message.role === "user").pop();
    expect(stored?.text).toBe("> Prompt caching\n\nWhat about this?");
  });
});

void readFileSync;
