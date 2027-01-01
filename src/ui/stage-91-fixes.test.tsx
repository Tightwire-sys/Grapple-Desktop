// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import App from "./App";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import type { SendRequest } from "../core/providers/send-events";
import { parseChat, serializeChat } from "../core/chat-file";
import type { ChatFile, ChatMessage, ChatSummary } from "../core/chat-file";
import { costTotals } from "../core/library-view";
import type { Message, Receipt, ToolCallView, ToolRoundView } from "../core/types";
import { AssistantMessage } from "./workspace/ChatPanel";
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
import { typeInComposer, pressInComposer } from "./test-utils/composer";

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
  settingsRead: vi.fn(),
  settingsWrite: vi.fn(),
  undoPut: vi.fn(),
  undoGet: vi.fn(),
}));

const NOW = "2026-12-23T10:00:00.000Z";
const CHAT_PATH = "Chats/Test.grapple.json";
const encoder = new TextEncoder();
const SUMMARY_TEXT =
  "#### What you asked for\nQuestion one.\n#### What's done\nAnswered one.\n#### Facts to keep\nNone.\n#### Still open\nNothing.";

function sse(text: string): string {
  return [
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","usage":{"input_tokens":100,"cache_creation_input_tokens":0,"cache_read_input_tokens":0}}}\n\n',
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
    `event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":${JSON.stringify(text)}}}\n\n`,
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":20}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ].join("");
}

function okSend(requests: SendRequest[], texts: string[]): ReplyDeps["send"] {
  let index = 0;
  return async (request, onEvent) => {
    requests.push(request);
    const text = texts[Math.min(index, texts.length - 1)] ?? "";
    index += 1;
    onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
    onEvent({ type: "head", status: 200, requestId: "req_1" });
    onEvent({ type: "chunk", bytes: encoder.encode(sse(text)) });
    onEvent({ type: "end" });
  };
}

let mem: MemoryLibrary;

function makeDeps(send: ReplyDeps["send"]): ReplyDeps {
  let next = 0;
  return {
    now: () => NOW,
    sleep: async () => {},
    newId: () => `id-${++next}`,
    send,
  };
}

function chatMessage(
  id: string,
  parentId: string | null,
  role: "user" | "assistant",
  text: string,
  receiptId?: string,
): ChatMessage {
  return {
    id,
    parentId,
    role,
    text,
    createdAt: NOW,
    ...(receiptId === undefined ? {} : { receiptId }),
  };
}

function receipt(id: string, inputTokens: number, outputTokens: number): Receipt {
  return {
    id,
    provider: "anthropic",
    model: "claude-haiku-5-5",
    threadId: "main",
    startedAt: NOW,
    finishedAt: NOW,
    request: { url: "https://api.anthropic.com/v1/messages", headers: {}, body: "{}" },
    response: { status: 200, stopReason: "end_turn" },
    usage: { inputTokens, outputTokens },
    cost: { actualCents: 1, priceFileDate: "2026-12-23" },
  };
}

function tokensText(label: string, tokens: number): string {
  const prefix = `${label} `;
  return `${prefix}${"x".repeat(tokens * 4 - prefix.length)}`;
}

function chatWithTokens(
  tokens: number,
  autoTrigger = false,
  withSideThread = false,
): ChatFile {
  const userTokens = Math.floor(tokens / 2);
  const assistantTokens = tokens - userTokens;
  const messages: ChatMessage[] = [
    chatMessage("m-1", null, "user", tokensText("Question 1", userTokens)),
    chatMessage("m-2", "m-1", "assistant", tokensText("Reply 1", assistantTokens), "r-1"),
    chatMessage("m-3", "m-2", "user", "Question 2"),
    chatMessage("m-4", "m-3", "assistant", "Reply 2", "r-2"),
    chatMessage("m-5", "m-4", "user", "Question 3"),
    chatMessage("m-6", "m-5", "assistant", "Reply 3", "r-3"),
  ];
  const threads: ChatFile["threads"] = [
    {
      id: "main",
      name: "main",
      head: "m-6",
      forkedFrom: null,
      model: { provider: "anthropic", id: "claude-haiku-5-5" },
      createdAt: NOW,
      updatedAt: NOW,
    },
  ];
  const receipts: Record<string, Receipt> = {
    "r-1": receipt("r-1", 100, 20),
    "r-2": receipt("r-2", 120, 20),
    "r-3": receipt("r-3", autoTrigger ? 850_000 : 150, 50),
  };
  if (withSideThread) {
    messages.push(
      chatMessage("s-1", "m-6", "user", "Side question"),
      chatMessage("s-2", "s-1", "assistant", "Side reply", "r-side"),
    );
    threads.push({
      id: "side",
      name: "side",
      head: "s-2",
      forkedFrom: "m-6",
      model: { provider: "anthropic", id: "claude-haiku-5-5" },
      createdAt: NOW,
      updatedAt: NOW,
    });
    receipts["r-side"] = receipt("r-side", 100, 20);
  }
  return {
    grapple: 2,
    id: "chat-1",
    title: "Test",
    createdAt: NOW,
    updatedAt: NOW,
    threads,
    messages,
    receipts,
  };
}

function longChat(withSideThread = false): ChatFile {
  return chatWithTokens(2_000, true, withSideThread);
}

function summaryTextForAfterTokens(afterTokens: number): string {
  const emptyBlock = "<summary_of_earlier_messages>\n\n</summary_of_earlier_messages>";
  return "S".repeat(afterTokens * 4 - 1 - emptyBlock.length);
}

function withSummary(
  chat: ChatFile,
  id: string,
  upTo: string,
  beforeTokens: number,
  afterTokens: number,
  text: string,
  createdAt = NOW,
): ChatFile {
  const entry: ChatSummary = {
    id,
    upTo,
    text,
    model: { provider: "anthropic", id: "claude-haiku-5-5" },
    receiptIds: [`rs-${id}`],
    beforeTokens,
    afterTokens,
    createdAt,
  };
  return {
    ...chat,
    summaries: [...(chat.summaries ?? []), entry],
    receipts: {
      ...chat.receipts,
      [`rs-${id}`]: {
        id: `rs-${id}`,
        provider: "anthropic",
        model: "claude-haiku-5-5",
        startedAt: NOW,
        finishedAt: NOW,
        request: { url: "", headers: {}, body: "{}" },
        response: { status: 200 },
        summary: true,
        usage: { inputTokens: 100, outputTokens: 20 },
        cost: { actualCents: 1, priceFileDate: "2026-12-23" },
      },
    },
  };
}

function seedChat(chat: ChatFile): void {
  const text = serializeChat(chat);
  if (!text.ok) throw new Error(text.error.message);
  mem.seedFolder("Chats");
  mem.seedFile(CHAT_PATH, text.text);
}

function savedChat(): ChatFile {
  const raw = [...mem.writes].reverse().find((write) => write.path === CHAT_PATH);
  const parsed = parseChat(raw?.contents ?? mem.read(CHAT_PATH));
  if (!parsed.ok) throw new Error(parsed.error.message);
  return parsed.chat;
}

async function openChat(): Promise<void> {
  const home = await screen.findByTestId("home-view");
  const folder = await waitFor(() => {
    const found = [...home.querySelectorAll<HTMLElement>(".rd-frow")].find(
      (row) => row.querySelector(".rd-frow-name > span:last-child")?.textContent === "Chats/",
    );
    if (!found) throw new Error("No Chats folder");
    return found;
  });
  fireEvent.doubleClick(folder);
  const row = await waitFor(() => {
    const found = [...home.querySelectorAll<HTMLElement>(".rd-frow")].find(
      (item) => item.querySelector(".rd-frow-name > span:last-child")?.textContent === "Test",
    );
    if (!found) throw new Error("No Test chat");
    return found;
  });
  await act(async () => {
    fireEvent.doubleClick(row);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await waitFor(() => expect(screen.getAllByTestId("assistant-message").length).toBeGreaterThan(0));
}

async function sendTextInComposer(text: string): Promise<void> {
  typeInComposer(text);
  await act(async () => {
    pressInComposer("Enter");
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function runCompact(): Promise<void> {
  typeInComposer("/comp");
  await waitFor(() => expect(document.querySelector(".rd-slash")).not.toBeNull());
  await act(async () => {
    fireEvent.click(document.querySelector(".rd-slash-row")!);
    await new Promise((resolve) => setTimeout(resolve, 0));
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
  mem.desktopText = JSON.stringify({ version: 1, pins: [], boxes: [] });
  vi.mocked(getAppInfo).mockResolvedValue({ name: "Grapple", version: "0.1.0" });
  vi.mocked(keyStatus).mockImplementation(async (provider: string) => provider === "anthropic");
  vi.mocked(deleteKey).mockResolvedValue(undefined);
  vi.mocked(cancelSend).mockResolvedValue(undefined);
  vi.mocked(openRouterModels).mockResolvedValue('{"data":[]}');
  vi.mocked(skillsList).mockResolvedValue([]);
  vi.mocked(mcpList).mockResolvedValue({ servers: [], configError: null });
  vi.mocked(libraryRoot).mockResolvedValue("/Users/test/Documents/Grapple");
  vi.mocked(libraryList).mockImplementation(async (dir) => mem.listEntries(dir));
  vi.mocked(libraryRead).mockImplementation(async (path) => mem.read(path));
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

describe("stage 91: automatic summary in the app", () => {
  it("summarizes at 850,000 tokens, sends the two requests in order, and saves the chat", async () => {
    seedChat(longChat());
    const requests: SendRequest[] = [];
    render(
      <ReplyDepsProvider deps={makeDeps(okSend(requests, [SUMMARY_TEXT, "Reply after summary."]))}>
        <App />
      </ReplyDepsProvider>,
    );
    await openChat();
    expect(screen.getAllByTestId("assistant-message")).toHaveLength(3);
    await sendTextInComposer("One more");
    await waitFor(() => expect(requests).toHaveLength(2));
    const first = JSON.parse(requests[0]!.body) as {
      model: string;
      max_tokens: number;
      system?: string;
      tools?: unknown;
      messages: Array<{ role: string; content: unknown }>;
    };
    expect(first.max_tokens).toBe(8_000);
    expect(first.tools).toBeUndefined();
    expect(first.system).toContain("#### What you asked for");
    expect(first.messages).toHaveLength(1);
    expect(first.messages[0]?.content).toContain("Question 1");
    expect(first.messages[0]?.content).not.toContain("Question 3");

    const second = JSON.parse(requests[1]!.body) as {
      messages: Array<{ role: string; content: unknown }>;
    };
    expect(JSON.stringify(second.messages)).toContain("summary_of_earlier_messages");
    await waitFor(() => {
      const saved = savedChat();
      expect(saved.summaries).toHaveLength(1);
      expect(saved.summaries?.[0]?.upTo).toBe("m-2");
      expect(saved.messages).toHaveLength(8);
      expect(saved.messages.some((message) => message.text === "One more")).toBe(true);
      expect(saved.messages.some((message) => message.text === "Reply after summary.")).toBe(true);
    });
  });

  it("saves the new message after a failed summary", async () => {
    seedChat(longChat());
    const requests: SendRequest[] = [];
    const send: ReplyDeps["send"] = async (request, onEvent) => {
      requests.push(request);
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 500, requestId: "req_err" });
      onEvent({
        type: "chunk",
        bytes: encoder.encode('{"error":{"type":"overloaded_error","message":"Overloaded"}}'),
      });
      onEvent({ type: "end" });
    };
    render(
      <ReplyDepsProvider deps={makeDeps(send)}>
        <App />
      </ReplyDepsProvider>,
    );
    await openChat();
    await sendTextInComposer("One more");
    await waitFor(() =>
      expect(document.querySelector('[data-testid="summary-failure"]')).not.toBeNull(),
    );
    await waitFor(() => {
      const saved = savedChat();
      expect(saved.messages).toHaveLength(7);
      expect(saved.messages[saved.messages.length - 1]?.text).toBe("One more");
      expect(saved.messages[saved.messages.length - 1]?.role).toBe("user");
    });
  });

  it("clears the old summary failure card when a later message is sent", async () => {
    seedChat(longChat());
    const requests: SendRequest[] = [];
    let calls = 0;
    const send: ReplyDeps["send"] = async (request, onEvent) => {
      calls += 1;
      requests.push(request);
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      if (calls === 1) {
        onEvent({ type: "head", status: 500, requestId: "req_err" });
        onEvent({
          type: "chunk",
          bytes: encoder.encode('{"error":{"type":"overloaded_error","message":"Overloaded"}}'),
        });
        onEvent({ type: "end" });
        return;
      }
      onEvent({ type: "head", status: 200, requestId: "req_ok" });
      onEvent({ type: "chunk", bytes: encoder.encode(sse(calls === 2 ? SUMMARY_TEXT : "Later reply.")) });
      onEvent({ type: "end" });
    };
    render(
      <ReplyDepsProvider deps={makeDeps(send)}>
        <App />
      </ReplyDepsProvider>,
    );
    await openChat();
    await sendTextInComposer("One more");
    await waitFor(() =>
      expect(document.querySelector('[data-testid="summary-failure"]')).not.toBeNull(),
    );
    await sendTextInComposer("Later");
    await waitFor(() => expect(requests).toHaveLength(3));
    await waitFor(() =>
      expect(document.querySelector('[data-testid="summary-failure"]')).toBeNull(),
    );
    await waitFor(() => {
      const saved = savedChat();
      expect(saved.messages.some((message) => message.text === "Later")).toBe(true);
      expect(saved.messages.some((message) => message.text === "Later reply.")).toBe(true);
    });
  });

  it("clears the summary failure card when another thread opens", async () => {
    seedChat(longChat(true));
    const requests: SendRequest[] = [];
    const send: ReplyDeps["send"] = async (request, onEvent) => {
      requests.push(request);
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 500, requestId: "req_err" });
      onEvent({
        type: "chunk",
        bytes: encoder.encode('{"error":{"type":"overloaded_error","message":"Overloaded"}}'),
      });
      onEvent({ type: "end" });
    };
    render(
      <ReplyDepsProvider deps={makeDeps(send)}>
        <App />
      </ReplyDepsProvider>,
    );
    await openChat();
    await runCompact();
    await waitFor(() =>
      expect(document.querySelector('[data-testid="summary-failure"]')).not.toBeNull(),
    );
    const thread = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(".rd-row--thread");
      if (!found) throw new Error("No side thread row");
      return found;
    });
    await act(async () => {
      fireEvent.click(thread);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() =>
      expect(document.querySelector('[data-testid="summary-failure"]')).toBeNull(),
    );
  });

  it.each([
    ["one token shorter", 999, true],
    ["the same size", 1000, false],
    ["longer", 1001, false],
  ])("before a reply refuses a summary %s", async (_name, afterTokens, used) => {
    seedChat(chatWithTokens(1000, true));
    const requests: SendRequest[] = [];
    render(
      <ReplyDepsProvider
        deps={makeDeps(
          okSend(requests, [summaryTextForAfterTokens(afterTokens), "Reply after summary."]),
        )}
      >
        <App />
      </ReplyDepsProvider>,
    );
    await openChat();
    await sendTextInComposer("One more");
    await waitFor(() => expect(requests).toHaveLength(2));
    const summaryBody = JSON.parse(requests[0]!.body) as { system: string };
    expect(summaryBody.system.endsWith("Use at most 350 words.")).toBe(true);
    const mainBody = requests[1]!.body;
    if (used) {
      await waitFor(() => expect(savedChat().summaries).toHaveLength(1));
      expect(savedChat().summaries?.[0]?.beforeTokens).toBe(1000);
      expect(savedChat().summaries?.[0]?.afterTokens).toBe(afterTokens);
      expect(mainBody).toContain("summary_of_earlier_messages");
    } else {
      await waitFor(() =>
        expect(savedChat().messages.some((item) => item.text === "Reply after summary.")).toBe(
          true,
        ),
      );
      const saved = savedChat();
      expect(document.querySelector('[data-testid="summary-failure"]')).toBeNull();
      expect(saved.summaries ?? []).toHaveLength(0);
      expect(mainBody).not.toContain("summary_of_earlier_messages");
      const summaryReceipt = Object.values(saved.receipts).find(
        (receipt) => receipt.summary === true,
      );
      expect(summaryReceipt).toBeDefined();
      const total = costTotals(saved.messages, saved.receipts);
      const without = costTotals(
        saved.messages,
        Object.fromEntries(
          Object.entries(saved.receipts).filter(([id]) => id !== summaryReceipt?.id),
        ),
      );
      expect(total.knownCents).toBeGreaterThan(without.knownCents);
    }
  });

  it("sends the same bytes as a send with no summary after a refused summary", async () => {
    seedChat(chatWithTokens(1000, true));
    const requests: SendRequest[] = [];
    render(
      <ReplyDepsProvider
        deps={makeDeps(
          okSend(requests, [summaryTextForAfterTokens(1001), "Reply after summary."]),
        )}
      >
        <App />
      </ReplyDepsProvider>,
    );
    await openChat();
    await sendTextInComposer("One more");
    await waitFor(() => expect(requests).toHaveLength(2));
    await waitFor(() =>
      expect(savedChat().messages.some((item) => item.text === "Reply after summary.")).toBe(
        true,
      ),
    );
    const refusedBody = requests[1]!.body;

    cleanup();
    resetChatStore();
    resetPrefsForTests();
    resetDraftsForTests();
    hydratePrefs({});
    clearChatFactsCache();
    clearThreadSummaryCache();
    mem = new MemoryLibrary();
    mem.desktopText = JSON.stringify({ version: 1, pins: [], boxes: [] });
    seedChat(chatWithTokens(1000, false));
    const plainRequests: SendRequest[] = [];
    render(
      <ReplyDepsProvider
        deps={makeDeps(okSend(plainRequests, ["Reply after summary."]))}
      >
        <App />
      </ReplyDepsProvider>,
    );
    await openChat();
    await sendTextInComposer("One more");
    await waitFor(() => expect(plainRequests).toHaveLength(1));
    expect(refusedBody).toBe(plainRequests[0]!.body);
  });

  it("does not show a too-long saved summary, and falls back to an older good one", async () => {
    seedChat(
      withSummary(chatWithTokens(1000, false), "bad", "m-4", 1000, 1000, "BAD SUMMARY"),
    );
    render(
      <ReplyDepsProvider deps={makeDeps(okSend([], ["Reply."]))}>
        <App />
      </ReplyDepsProvider>,
    );
    await openChat();
    expect(document.querySelector(".rd-fold-line")).toBeNull();
    expect(document.body.textContent).not.toContain("BAD SUMMARY");

    cleanup();
    resetChatStore();
    resetPrefsForTests();
    resetDraftsForTests();
    hydratePrefs({});
    clearChatFactsCache();
    clearThreadSummaryCache();
    mem = new MemoryLibrary();
    mem.desktopText = JSON.stringify({ version: 1, pins: [], boxes: [] });
    const older = withSummary(
      chatWithTokens(1000, false),
      "good",
      "m-2",
      1000,
      100,
      "GOOD SUMMARY",
      "2026-12-22T10:00:00.000Z",
    );
    seedChat(withSummary(older, "bad", "m-4", 1000, 1200, "BAD SUMMARY", NOW));
    render(
      <ReplyDepsProvider deps={makeDeps(okSend([], ["Reply."]))}>
        <App />
      </ReplyDepsProvider>,
    );
    await openChat();
    const fold = document.querySelector<HTMLElement>(".rd-fold-line");
    expect(fold?.textContent).toBe("Earlier messages summarized");
    fireEvent.click(fold!);
    expect(document.querySelector(".rd-fold-card")?.textContent).toContain("GOOD SUMMARY");
    expect(document.querySelector(".rd-fold-card")?.textContent).not.toContain("BAD SUMMARY");
  });
});

describe("stage 91: cleaned tool result labels", () => {
  function renderCall(cleaned: ToolCallView["cleaned"]): HTMLElement {
    const calls: ToolCallView[] = [
      {
        id: "t1",
        name: "mcp__srv__build",
        input: {},
        result: { content: "sent", isError: false },
        state: "done",
        ...(cleaned === undefined ? {} : { cleaned }),
      },
    ];
    const rounds: ToolRoundView[] = [{ text: "", calls }];
    const message: Message = {
      id: "m1",
      role: "assistant",
      text: "Done.",
      createdAt: NOW,
      rounds: rounds as Message["rounds"],
    };
    const { container } = render(
      <AssistantMessage
        message={message}
        receipt={undefined}
        streaming={false}
        onSelect={() => {}}
        onOpenSettings={() => {}}
      />,
    );
    fireEvent.click(container.querySelector(".rd-steps-head")!);
    return container;
  }

  it("uses uncleanedTokens for the cleaned-from label", () => {
    const container = renderCall({
      original: "long",
      originalTokens: 5_000,
      uncleanedTokens: 4_310,
      sentTokens: 96,
    });
    expect(container.querySelector(".rd-step-clean")?.textContent).toBe(
      "96 tok, cleaned from 4,310",
    );
  });

  it("reads only cleaned when uncleanedTokens is not above sentTokens", () => {
    const container = renderCall({
      original: "long",
      originalTokens: 5_000,
      uncleanedTokens: 96,
      sentTokens: 96,
    });
    expect(container.querySelector(".rd-step-clean")?.textContent).toBe("96 tok, cleaned");
  });

  it("keeps chats without uncleanedTokens as they were", () => {
    const container = renderCall({
      original: "long",
      originalTokens: 4_310,
      sentTokens: 96,
    });
    expect(container.querySelector(".rd-step-clean")?.textContent).toBe(
      "96 tok, cleaned from 4,310",
    );
  });
});
