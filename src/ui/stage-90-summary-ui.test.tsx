// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import App from "./App";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import type { SendRequest } from "../core/providers/send-events";
import { parseChat } from "../core/chat-file";
import type { ChatFile } from "../core/chat-file";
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
import { MemoryLibrary } from "./test-utils/memory-library";
import { TEST_LAST_MODEL } from "./test-utils/fake-anthropic";
import { resetStartupForTest } from "./pixels/StartupOverlay";
import { resetPrefsForTests } from "./prefs";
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

const SUMMARY_TEXT =
  "#### What you asked for\nQuestion one.\n#### What's done\nAnswered one.\n#### Facts to keep\nNone.\n#### Still open\nNothing.";

function successSend(requests: SendRequest[], text = SUMMARY_TEXT): ReplyDeps["send"] {
  return async (request, onEvent) => {
    requests.push(request);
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

function seedThreeExchanges(): void {
  mem.seedChat(
    CHAT_PATH,
    "Test",
    [
      { cents: 0.5, input: 100, output: 20, provider: "anthropic" },
      { cents: 0.5, input: 100, output: 20, provider: "anthropic" },
      { cents: 0.5, input: 100, output: 20, provider: "anthropic" },
    ],
    undefined,
    { provider: "anthropic", id: "claude-haiku-5-5" },
  );
}

function savedChat(): ChatFile {
  const raw = [...mem.writes].reverse().find((write) => write.path === CHAT_PATH);
  const text = raw?.contents ?? mem.read(CHAT_PATH);
  const parsed = parseChat(text);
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
  await waitFor(() => expect(screen.getAllByTestId("assistant-message")).toHaveLength(3));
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
  vi.clearAllMocks();
});

describe("stage 90: summarizing from the chat", () => {
  it("runs /compact, shows the summary line and card, and stores the summary and receipt", async () => {
    seedThreeExchanges();
    const requests: SendRequest[] = [];
    render(
      <ReplyDepsProvider deps={makeDeps(successSend(requests))}>
        <App />
      </ReplyDepsProvider>,
    );
    await openChat();
    await runCompact();
    await waitFor(() => expect(requests).toHaveLength(1));
    const body = JSON.parse(requests[0]!.body) as {
      model: string;
      max_tokens: number;
      system: string;
      tools?: unknown;
      messages: Array<{ role: string; content: string }>;
      cache_control?: unknown;
    };
    expect(body.max_tokens).toBe(8_000);
    expect(body.tools).toBeUndefined();
    expect(body.cache_control).toBeUndefined();
    expect(body.system).toContain("#### What you asked for");
    expect(body.messages).toHaveLength(1);
    expect(body.messages[0]?.content).toContain("Question 1");
    expect(body.messages[0]?.content).not.toContain("Question 3");

    const fold = await waitFor(() => {
      const found = document.querySelector(".rd-fold-line");
      if (!found) throw new Error("No summary line yet");
      return found;
    });
    expect(fold.textContent).toBe("Earlier messages summarized");
    expect(screen.getAllByTestId("assistant-message")).toHaveLength(3);
    fireEvent.click(fold);
    const card = document.querySelector(".rd-fold-card")!;
    expect(card.textContent).toContain("What you asked for");
    expect(card.textContent).toContain("tok became");
    fireEvent.click(card.querySelector<HTMLButtonElement>(".rd-live-btn")!);
    await waitFor(() =>
      expect(document.querySelector(".t-slip")?.textContent).toContain("claude-haiku-5-5"),
    );

    await waitFor(() => expect(savedChat().summaries).toHaveLength(1));
    const saved = savedChat();
    expect(saved.messages).toHaveLength(6);
    expect(saved.summaries?.[0]?.upTo).toBe("m-2");
    const summaryReceipt = saved.receipts[saved.summaries![0]!.receiptIds[0]!];
    expect(summaryReceipt?.summary).toBe(true);
  });

  it("shows a failure card without 'Your message wasn't sent' after /compact and retries on Try again", async () => {
    seedThreeExchanges();
    let calls = 0;
    const requests: SendRequest[] = [];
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
      onEvent({ type: "chunk", bytes: encoder.encode(sse(SUMMARY_TEXT)) });
      onEvent({ type: "end" });
    };
    render(
      <ReplyDepsProvider deps={makeDeps(send)}>
        <App />
      </ReplyDepsProvider>,
    );
    await openChat();
    await runCompact();
    const card = await waitFor(() => {
      const found = document.querySelector('[data-testid="summary-failure"]');
      if (!found) throw new Error("No failure card yet");
      return found;
    });
    expect(card.textContent).toContain("Couldn't summarize the earlier messages");
    expect(card.textContent).toContain("Overloaded");
    expect(card.textContent).not.toContain("Your message wasn't sent");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(requests).toHaveLength(2));
    await waitFor(() =>
      expect(document.querySelector(".rd-fold-line")?.textContent).toBe(
        "Earlier messages summarized",
      ),
    );
    expect(screen.getAllByTestId("assistant-message")).toHaveLength(3);
  });

  it("stops the summary call with Stop and asks for no reply", async () => {
    seedThreeExchanges();
    const gate: { release: (() => void) | null } = { release: null };
    const send: ReplyDeps["send"] = async (request, onEvent) => {
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 200, requestId: "req_hold" });
      onEvent({
        type: "chunk",
        bytes: encoder.encode(
          'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_h","usage":{"input_tokens":10}}}\n\n',
        ),
      });
      await new Promise<void>((resolve) => {
        gate.release = resolve;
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
      expect(document.querySelector('[data-testid="summary-running"]')).not.toBeNull(),
    );
    expect(document.querySelector('[data-testid="summary-running"]')?.textContent).toContain(
      "Summarizing earlier messages…",
    );
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    await waitFor(() =>
      expect(document.querySelector('[data-testid="summary-running"]')).toBeNull(),
    );
    expect(document.querySelector(".rd-fold-line")).toBeNull();
    expect(screen.getAllByTestId("assistant-message")).toHaveLength(3);
    gate.release?.();
  });
});
