// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import App from "./App";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import type { SendRequest } from "../core/providers/send-events";
import type { Aside, ChatFile } from "../core/chat-file";
import type { ModelRef, Receipt } from "../core/types";
import { ASIDE_SYSTEM_TEXT } from "../core/asides";
import { ASK_INPUT_MAX_LINES } from "../core/config";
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

const NOW = "2026-12-20T10:00:00.000Z";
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

function baseChat(extra: Partial<ChatFile> = {}): ChatFile {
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
        text: "A second reply with bold and plain text.",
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

function asideChat(options: {
  answer: string;
  stopReason: string;
  provider?: Receipt["provider"];
}): ChatFile {
  const provider = options.provider ?? "anthropic";
  const model = provider === "openrouter" ? "acme/plain" : "claude-haiku-5-5";
  const aside: Aside = {
    id: "aside-1",
    messageId: "a1",
    passage: "the unchanged start",
    occurrence: 0,
    question: "Where is this?",
    answer: options.answer,
    model:
      provider === "openrouter"
        ? { provider: "openrouter", id: "acme/plain" }
        : { provider: "anthropic", id: "claude-haiku-5-5" },
    receiptId: "r-aside",
    createdAt: NOW,
  };
  const receipt: Receipt = {
    id: "r-aside",
    provider,
    model,
    startedAt: NOW,
    finishedAt: NOW,
    request: {
      url:
        provider === "openrouter"
          ? "https://openrouter.ai/api/v1/chat/completions"
          : "https://api.anthropic.com/v1/messages",
      headers: {},
      body:
        provider === "openrouter"
          ? JSON.stringify({ model, max_completion_tokens: 150, messages: [] })
          : JSON.stringify({ model, max_tokens: 150, messages: [] }),
    },
    response: { status: 200, stopReason: options.stopReason },
    usage: { inputTokens: 100, outputTokens: 20 },
    cost: { actualCents: 0.02, priceFileDate: provider === "openrouter" ? "openrouter" : "2026-12-01" },
    aside: true,
  };
  return baseChat({
    asides: [aside],
    receipts: { ...baseChat().receipts, "r-aside": receipt },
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

async function openAskForFirstReply(): Promise<HTMLElement> {
  const replies = await screen.findAllByTestId("assistant-message");
  const body = replies[0]!.querySelector('[data-testid="reply-text"]') as HTMLElement;
  const bar = await showBarFor(body, "the unchanged start");
  fireEvent.click(within(bar).getByRole("button", { name: "Ask" }));
  return waitFor(() => {
    const element = document.querySelector(".rd-ask") as HTMLElement | null;
    if (!element) throw new Error("No ask popover");
    return element;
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
  clearChatFactsCache();
  clearThreadSummaryCache();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

function setHelpers(models: ModelRef[]): void {
  hydratePrefs({
    "grapple.helpers.v1": JSON.stringify({ on: true, models }),
  });
}

describe("stage 70: the ask card field", () => {
  it("uses a wrapping field whose textarea grows to ASK_INPUT_MAX_LINES lines", async () => {
    setHelpers([HAIKU]);
    mem.seedFile(CHAT_PATH, JSON.stringify(baseChat()));
    renderApp(makeDeps({ send: capturingSend().send }));
    await openChatFromHome("Chats", "Chat");
    const ask = await openAskForFirstReply();
    const field = ask.querySelector(".rd-ask-field") as HTMLElement;
    expect(field).toBeTruthy();
    const input = field.querySelector("textarea.rd-ask-input") as HTMLTextAreaElement;
    expect(input).toBeTruthy();
    expect(input.getAttribute("rows")).toBe("1");
    const tools = field.querySelector(".rd-ask-tools") as HTMLElement;
    expect(tools).toBeTruthy();
    expect(tools.querySelector(".rd-ask-model")?.textContent).toBe("Claude Haiku 5.5 ▾");
    const send = within(tools).getByRole("button", { name: "Ask" }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    expect(send.querySelector("svg path")?.getAttribute("d")).toBe("M4 12 12 4M6 4h6v6");
    expect(ask.querySelector(".rd-ask-row")).toBeNull();
    expect(ASK_INPUT_MAX_LINES).toBe(4);

    let lines = 1;
    Object.defineProperty(input, "scrollHeight", {
      configurable: true,
      get: () => 21 * lines,
    });
    fireEvent.change(input, { target: { value: "one" } });
    expect(input.style.height).toBe("21px");
    lines = 2;
    fireEvent.change(input, { target: { value: "one\ntwo" } });
    expect(input.style.height).toBe("42px");
    lines = 6;
    fireEvent.change(input, { target: { value: "one\ntwo\nthree\nfour\nfive\nsix" } });
    expect(input.style.height).toBe("84px");
  });

  it("asks with Enter, leaves Shift+Enter to add a line, and asks when the send button is clicked", async () => {
    setHelpers([HAIKU]);
    mem.seedFile(CHAT_PATH, JSON.stringify(baseChat()));
    const fake = capturingSend("It survives.");
    renderApp(makeDeps({ send: fake.send }));
    await openChatFromHome("Chats", "Chat");
    const ask = await openAskForFirstReply();
    const input = ask.querySelector(".rd-ask-input") as HTMLTextAreaElement;
    const send = within(ask).getByRole("button", { name: "Ask" }) as HTMLButtonElement;

    fireEvent.change(input, { target: { value: "   " } });
    expect(send.disabled).toBe(true);
    fireEvent.change(input, { target: { value: "Does it survive?" } });
    expect(send.disabled).toBe(false);

    const notPrevented = fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    expect(notPrevented).toBe(true);
    expect(fake.requests).toHaveLength(0);

    fireEvent.click(send);
    await waitFor(() => expect(fake.requests).toHaveLength(1));
    const parsed = JSON.parse(fake.requests[0]!.body) as { system?: string; max_tokens?: number };
    expect(parsed.system).toBe(ASIDE_SYSTEM_TEXT);
    expect(parsed.max_tokens).toBe(150);
    await screen.findByText("It survives.");
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(document.querySelector(".rd-ask")).toBeNull());

    clearSelection();
    const again = await openAskForFirstReply();
    const againInput = again.querySelector(".rd-ask-input") as HTMLTextAreaElement;
    fireEvent.change(againInput, { target: { value: "Second question?" } });
    act(() => {
      fireEvent.keyDown(againInput, { key: "Enter" });
    });
    await waitFor(() => expect(fake.requests).toHaveLength(2));
  });

  it("renders the question as .rd-ask-q inside the thread before the waiting row and answer, with no inline style", async () => {
    setHelpers([HAIKU]);
    mem.seedFile(CHAT_PATH, JSON.stringify(baseChat()));
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const send: ReplyDeps["send"] = async (request, onEvent) => {
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 200, requestId: "req_aside" });
      await gate;
      onEvent({ type: "chunk", bytes: encoder.encode(anthropicStream("It survives.")) });
      onEvent({ type: "end" });
    };
    renderApp(makeDeps({ send }));
    await openChatFromHome("Chats", "Chat");
    const ask = await openAskForFirstReply();
    const input = ask.querySelector(".rd-ask-input") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "Where is this?" } });
    fireEvent.click(within(ask).getByRole("button", { name: "Ask" }));

    const waiting = await waitFor(() => {
      const thread = document.querySelector(".rd-ask-thread") as HTMLElement | null;
      if (!thread) throw new Error("No thread while asking");
      return thread;
    });
    const question = waiting.querySelector("p.rd-ask-q") as HTMLElement;
    expect(question.textContent).toBe("Where is this?");
    expect(question.classList.contains("rd-ask-question")).toBe(false);
    expect(question.getAttribute("style")).toBeNull();
    expect(waiting.querySelector(".rd-ask-wait")).toBeTruthy();
    expect(
      question.compareDocumentPosition(waiting.querySelector(".rd-ask-wait")!) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(document.querySelector(".rd-ask > .rd-ask-foot")).toBeTruthy();

    await act(async () => {
      release();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(document.querySelector(".rd-ask-wait")).toBeNull());
    const thread = document.querySelector(".rd-ask-thread") as HTMLElement;
    const answer = thread.querySelector(".rd-ask-answer.markdown") as HTMLElement;
    expect(answer.textContent).toContain("It survives.");
    expect(
      thread.querySelector(".rd-ask-q")!.compareDocumentPosition(answer) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});

describe("stage 70: the ask card model menu", () => {
  it("changes the chip label and the next ask uses the chosen model", async () => {
    setHelpers([HAIKU]);
    mem.seedFile(CHAT_PATH, JSON.stringify(baseChat()));
    const fake = capturingSend("Opus answer.");
    renderApp(makeDeps({ send: fake.send }));
    await openChatFromHome("Chats", "Chat");
    const ask = await openAskForFirstReply();
    const chip = ask.querySelector(".rd-ask-model") as HTMLButtonElement;
    expect(chip.textContent).toBe("Claude Haiku 5.5 ▾");

    fireEvent.click(chip);
    const option = await screen.findByRole("menuitem", { name: "Claude Opus 5.5" });
    fireEvent.click(option);
    expect(document.querySelector(".rd-ask .rd-ask-model")?.textContent).toBe(
      "Claude Opus 5.5 ▾",
    );

    const input = document.querySelector(".rd-ask-input") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "Which model?" } });
    act(() => {
      fireEvent.keyDown(input, { key: "Enter" });
    });
    await waitFor(() => expect(fake.requests).toHaveLength(1));
    expect((JSON.parse(fake.requests[0]!.body) as { model: string }).model).toBe(
      "claude-opus-5-5",
    );
  });
});

describe("stage 70: the cut-off line", () => {
  it("shows the cut-off line after a visible answer inside the thread", async () => {
    mem.seedFile(
      CHAT_PATH,
      JSON.stringify(
        asideChat({
          answer: "The answer stopped at the limit.",
          stopReason: "max_tokens",
        }),
      ),
    );
    renderApp();
    await openChatFromHome("Chats", "Chat");
    const mark = await waitFor(() => {
      const found = document.querySelector(".rd-asked") as HTMLElement | null;
      if (!found) throw new Error("No mark");
      return found;
    });
    fireEvent.click(mark);
    const thread = await waitFor(() => {
      const found = document.querySelector(".rd-ask-thread") as HTMLElement | null;
      if (!found) throw new Error("No ask thread");
      return found;
    });
    const answer = thread.querySelector(".rd-ask-answer.markdown") as HTMLElement;
    const cut = thread.querySelector("p.rd-ask-cut") as HTMLElement;
    expect(answer.textContent).toContain("The answer stopped at the limit.");
    expect(cut.textContent).toBe("Cut short at 150 tokens. Continue in a side thread for more.");
    expect(answer.compareDocumentPosition(cut) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("shows only the empty-answer line when the cap was reached with no visible text", async () => {
    mem.seedFile(
      CHAT_PATH,
      JSON.stringify(
        asideChat({ answer: "", stopReason: "length", provider: "openrouter" }),
      ),
    );
    renderApp();
    await openChatFromHome("Chats", "Chat");
    const mark = await waitFor(() => {
      const found = document.querySelector(".rd-asked") as HTMLElement | null;
      if (!found) throw new Error("No mark");
      return found;
    });
    fireEvent.click(mark);
    const thread = await waitFor(() => {
      const found = document.querySelector(".rd-ask-thread") as HTMLElement | null;
      if (!found) throw new Error("No ask thread");
      return found;
    });
    expect(thread.querySelector(".rd-ask-answer.markdown")).toBeNull();
    expect(thread.querySelector("p.rd-ask-cut")?.textContent).toBe(
      "The model used its 150-token limit before answering. Try another model, or continue in a side thread.",
    );
  });
});

describe("stage 70: the Latest pill", () => {
  it("is named Latest and scrolls the chat to the end", async () => {
    mem.seedFile(CHAT_PATH, JSON.stringify(baseChat()));
    renderApp();
    await openChatFromHome("Chats", "Chat");
    const thread = document.querySelector(".t-thread") as HTMLElement;
    let scrollHeight = 1200;
    Object.defineProperty(thread, "scrollHeight", {
      configurable: true,
      get: () => scrollHeight,
    });
    Object.defineProperty(thread, "clientHeight", {
      configurable: true,
      get: () => 200,
    });
    thread.scrollTop = 100;
    fireEvent.scroll(thread);
    const latest = await screen.findByRole("button", { name: "Latest" });
    expect(latest.classList.contains("rd-jump")).toBe(true);
    expect(latest.textContent).toBe("Latest");
    expect(latest.querySelector("svg path")?.getAttribute("d")).toBe("M8 3v10M4 9l4 4 4-4");
    expect(screen.queryByRole("button", { name: "↓ latest" })).toBeNull();
    fireEvent.click(latest);
    expect(thread.scrollTop).toBe(1000);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Latest" })).toBeNull());
    scrollHeight = 1200;
  });
});
