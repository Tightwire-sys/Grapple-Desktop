// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import App from "./App";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import type { SendRequest } from "../core/providers/send-events";
import { parseChat } from "../core/chat-file";
import type { ChatFile } from "../core/chat-file";
import { RESEARCH_HELPER_SYSTEM_TEXT, RESEARCH_PLAN_SYSTEM_TEXT } from "../core/research/texts";
import type { ModelRef, Receipt } from "../core/types";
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
import { searchKeyStatus, webFetch } from "../ipc/web";
import { clearChatFactsCache } from "./files/chat-facts";
import { clearThreadSummaryCache } from "./files/thread-summary";
import { clearModelCache } from "./model-picker/ModelPicker";
import { MemoryLibrary } from "./test-utils/memory-library";
import { resetPrefsForTests } from "./prefs";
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
vi.mock("../ipc/voice", () => ({ whisperModels: vi.fn(), whisperRemove: vi.fn() }));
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
vi.mock("../ipc/web", () => ({
  searchKeyStatus: vi.fn(),
  searchKeySet: vi.fn(),
  searchKeyClear: vi.fn(),
  webFetch: vi.fn(),
  webSearchOwn: vi.fn(),
}));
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

const NOW = "2026-12-23T10:00:00.000Z";
const SONNET: ModelRef = { provider: "anthropic", id: "claude-sonnet-5-5" };
const OPENAI: ModelRef = { provider: "openai", id: "gpt-6.2-sol" };
const encoder = new TextEncoder();

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve: (value) => resolve(value) };
}

let mem: MemoryLibrary;
let settingsStore = "";
const undoStore = new Map<string, string>();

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
        model: SONNET,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ],
    messages: [],
    receipts: {},
    ...extra,
  };
}

function textStream(text: string, input = 1000, output = 100): string {
  return [
    `event: message_start\ndata: {"type":"message_start","message":{"id":"msg_TEST","usage":{"input_tokens":${input}}}}\n\n`,
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
    `event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":${JSON.stringify(text)}}}\n\n`,
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
    `event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":${output}}}\n\n`,
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ].join("");
}

function toolStream(url: string, input = 1000, output = 10): string {
  return [
    `event: message_start\ndata: {"type":"message_start","message":{"id":"msg_T","usage":{"input_tokens":${input}}}}\n\n`,
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"tool-1","name":"fetch_page","input":{}}}\n\n',
    `event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":${JSON.stringify(JSON.stringify({ url }))}}}\n\n`,
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
    `event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":${output}}}\n\n`,
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ].join("");
}

function researchSend(options: {
  requests: SendRequest[];
  findPlan?: (request: SendRequest) => boolean;
}): ReplyDeps["send"] {
  const helperCalls = new Map<string, number>();
  return async (request, onEvent) => {
    options.requests.push(request);
    const body = JSON.parse(request.body) as { system?: string; messages?: unknown[] };
    const system = body.system ?? "";
    onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
    if (system === RESEARCH_PLAN_SYSTEM_TEXT) {
      if (options.findPlan?.(request) === true) {
        onEvent({ type: "head", status: 500, requestId: "req_plan_fail" });
        onEvent({
          type: "chunk",
          bytes: encoder.encode(
            JSON.stringify({ error: { type: "server_error", message: "plan boom" } }),
          ),
        });
        onEvent({ type: "end" });
        return;
      }
      onEvent({ type: "head", status: 200, requestId: "req_plan" });
      onEvent({
        type: "chunk",
        bytes: encoder.encode(textStream("Question one\nQuestion two")),
      });
      onEvent({ type: "end" });
      return;
    }
    if (system === RESEARCH_HELPER_SYSTEM_TEXT) {
      const key = JSON.stringify(body.messages?.[0]);
      const count = helperCalls.get(key) ?? 0;
      helperCalls.set(key, count + 1);
      onEvent({ type: "head", status: 200, requestId: `req_h_${count}` });
      const first = (body.messages?.length ?? 0) === 1;
      onEvent({
        type: "chunk",
        bytes: encoder.encode(
          first
            ? toolStream("https://a.example/page")
            : textStream("Finding one [https://a.example/page].", 100, 50),
        ),
      });
      onEvent({ type: "end" });
      return;
    }
    if (system.includes("What I couldn't confirm")) {
      onEvent({ type: "head", status: 200, requestId: "req_report" });
      onEvent({
        type: "chunk",
        bytes: encoder.encode(textStream("## Answer\n\nFact one [1].")),
      });
      onEvent({ type: "end" });
      return;
    }
    onEvent({ type: "head", status: 200, requestId: "req_other" });
    onEvent({ type: "chunk", bytes: encoder.encode(textStream("Reply.")) });
    onEvent({ type: "end" });
  };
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

async function sendFromComposer(text: string): Promise<void> {
  typeInComposer(text);
  await act(async () => {
    pressInComposer("Enter");
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  resetPrefsForTests();
  window.localStorage.clear();
  window.localStorage.setItem("grapple.chatNaming.v1", "off");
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
  vi.mocked(keyStatus).mockResolvedValue(true);
  vi.mocked(saveKey).mockResolvedValue(undefined);
  vi.mocked(deleteKey).mockResolvedValue(undefined);
  vi.mocked(cancelSend).mockResolvedValue(undefined);
  vi.mocked(openRouterModels).mockResolvedValue('{"data":[]}');
  vi.mocked(ollamaModels).mockResolvedValue('{"models":[]}');
  vi.mocked(ollamaShow).mockResolvedValue({ capabilities: [], thinkLevels: [], thinkDefault: null });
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
  vi.mocked(searchKeyStatus).mockResolvedValue(false);
  vi.mocked(webFetch).mockResolvedValue({
    url: "https://a.example/page",
    status: 200,
    contentType: "text/html",
    cut: false,
    body: "<html><head><title>Page One</title></head><body>Page text</body></html>",
  });
  vi.mocked(libraryRoot).mockResolvedValue("/Users/test/Documents/Grapple");
  vi.mocked(libraryList).mockImplementation(async (dir) => mem.listEntries(dir));
  vi.mocked(libraryRead).mockImplementation(async (path) => mem.read(path));
  vi.mocked(libraryReadBytes).mockImplementation(async () => new ArrayBuffer(0));
  vi.mocked(libraryPutBytes).mockImplementation(async (path, base64) => {
    mem.seedFile(path, base64);
  });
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
  vi.mocked(settingsWrite).mockImplementation(async (text) => {
    settingsStore = text;
  });
  vi.mocked(undoPut).mockImplementation(async (id, text) => {
    undoStore.set(id, text);
  });
  vi.mocked(undoGet).mockImplementation(async (id) => undoStore.get(id) ?? "");
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function savedChat(): ChatFile | null {
  const entry = [...mem.nodes.entries()].find(([key, node]) =>
    key.endsWith(".grapple.json") && node.kind === "file",
  );
  if (!entry) return null;
  const parsed = parseChat(entry[1].text);
  return parsed.ok ? parsed.chat : null;
}

describe("stage 93: opening OpenAI chats", () => {
  function openAiChat(): ChatFile {
    const receipt: Receipt = {
      id: "r1",
      provider: "openai",
      model: "gpt-6.2-sol",
      startedAt: NOW,
      finishedAt: NOW,
      request: {
        url: "https://api.openai.com/v1/responses",
        headers: {},
        body: '{"model":"gpt-6.2-sol","store":false,"input":[],"stream":true}',
      },
      response: { status: 200, stopReason: "completed" },
      usage: { inputTokens: 10, outputTokens: 4 },
    };
    return {
      ...emptyChat(),
      id: "chat-openai",
      title: "OpenAI chat",
      threads: [
        {
          id: "main",
          name: "main",
          head: "a1",
          forkedFrom: null,
          model: OPENAI,
          createdAt: NOW,
          updatedAt: NOW,
        },
      ],
      messages: [
        { id: "u1", parentId: null, role: "user", text: "Hi", createdAt: NOW },
        {
          id: "a1",
          parentId: "u1",
          role: "assistant",
          text: "Hello from OpenAI",
          createdAt: NOW,
          receiptId: "r1",
        },
      ],
      receipts: { r1: receipt },
    };
  }

  it("opens a chat saved with an OpenAI model when the key is saved", async () => {
    mem.seedFile("Chats/OpenAI chat.grapple.json", JSON.stringify(openAiChat()));
    renderApp();
    await openChatFromHome("Chats", "OpenAI chat");
    expect(await screen.findByText("Hello from OpenAI")).toBeTruthy();
    await waitFor(() =>
      expect(document.querySelector(".t-model-name")?.textContent).toContain("GPT-6.2 Sol"),
    );
  });

  it("opens the same chat after the OpenAI key was removed", async () => {
    vi.mocked(keyStatus).mockImplementation(async (provider: string) => provider !== "openai");
    mem.seedFile("Chats/OpenAI chat.grapple.json", JSON.stringify(openAiChat()));
    renderApp();
    await openChatFromHome("Chats", "OpenAI chat");
    expect(await screen.findByText("Hello from OpenAI")).toBeTruthy();
    await waitFor(() =>
      expect(document.querySelector(".t-model-name")?.textContent).toContain("GPT-6.2 Sol"),
    );
  });
});

describe("stage 93: research fixes", () => {
  it("a double press on Start runs the research once", async () => {
    mem.seedFile("Chats/Start.grapple.json", JSON.stringify({ ...emptyChat(), id: "chat-start" }));
    const requests: SendRequest[] = [];
    renderApp(makeDeps({ send: researchSend({ requests }) }));
    await openChatFromHome("Chats", "Start");
    await waitFor(() => expect(document.querySelector("button.rd-research-toggle")).toBeTruthy());
    fireEvent.click(document.querySelector("button.rd-research-toggle") as HTMLButtonElement);
    await sendFromComposer("Big question?");
    const planCard = await screen.findByTestId("research-plan");
    const key = deferred<boolean>();
    window.localStorage.setItem("grapple.searchChoice.v1", JSON.stringify("own:brave"));
    vi.mocked(searchKeyStatus).mockReturnValue(key.promise);
    const start = within(planCard).getByRole("button", { name: "Start" });
    fireEvent.click(start);
    fireEvent.click(start);
    await act(async () => {
      key.resolve(true);
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByText(/Fact one/)).toBeTruthy(), { timeout: 15_000 });
    const bodies = requests.map((request) => JSON.parse(request.body) as { system?: string });
    expect(bodies.filter((body) => body.system === RESEARCH_PLAN_SYSTEM_TEXT)).toHaveLength(1);
    expect(
      bodies.filter((body) => body.system === RESEARCH_HELPER_SYSTEM_TEXT),
    ).toHaveLength(4);
    expect(bodies.filter((body) => (body.system ?? "").includes("What I couldn't confirm"))).toHaveLength(1);
  });

  it("a double press on Try again reruns the plan once", async () => {
    mem.seedFile("Chats/RetryPlan.grapple.json", JSON.stringify({ ...emptyChat(), id: "chat-retry-plan" }));
    const requests: SendRequest[] = [];
    let failPlan = true;
    renderApp(
      makeDeps({
        send: researchSend({
          requests,
          findPlan: () => failPlan,
        }),
      }),
    );
    await openChatFromHome("Chats", "RetryPlan");
    await waitFor(() => expect(document.querySelector("button.rd-research-toggle")).toBeTruthy());
    fireEvent.click(document.querySelector("button.rd-research-toggle") as HTMLButtonElement);
    await sendFromComposer("Big question?");
    const failed = await screen.findByTestId("research-failed");
    failPlan = false;
    const key = deferred<boolean>();
    window.localStorage.setItem("grapple.searchChoice.v1", JSON.stringify("own:brave"));
    vi.mocked(searchKeyStatus).mockReturnValue(key.promise);
    const retry = within(failed).getByRole("button", { name: "Try again" });
    fireEvent.click(retry);
    fireEvent.click(retry);
    await act(async () => {
      key.resolve(true);
      await Promise.resolve();
    });
    const planCard = await screen.findByTestId("research-plan");
    fireEvent.click(within(planCard).getByRole("button", { name: "Start" }));
    await waitFor(() => expect(screen.getByText(/Fact one/)).toBeTruthy(), { timeout: 15_000 });
    const bodies = requests.map((request) => JSON.parse(request.body) as { system?: string });
    expect(bodies.filter((body) => body.system === RESEARCH_PLAN_SYSTEM_TEXT)).toHaveLength(2);
    expect(
      bodies.filter((body) => body.system === RESEARCH_HELPER_SYSTEM_TEXT),
    ).toHaveLength(4);
    expect(bodies.filter((body) => (body.system ?? "").includes("What I couldn't confirm"))).toHaveLength(1);
  });

  it("Continue with $1.00 more adds $1.00 to the limit and writes a new report", async () => {
    const previous: ChatFile = {
      ...emptyChat(),
      id: "chat-continue-more",
      threads: [
        {
          ...emptyChat().threads[0]!,
          head: "a1",
        },
      ],
      messages: [
        { id: "u1", parentId: null, role: "user", text: "Big question?", createdAt: NOW },
        {
          id: "a1",
          parentId: "u1",
          role: "assistant",
          text: "Report",
          createdAt: NOW,
          receiptId: "r1",
          research: {
            question: "Big question?",
            state: "done",
            limitCents: 100,
            hitLimit: true,
            planReceiptId: "rp",
            parts: [
              { id: "p1", question: "Question one", state: "unfinished", pages: 1 },
            ],
          },
        },
      ],
      receipts: {
        rp: {
          id: "rp",
          provider: "anthropic",
          model: "claude-sonnet-5-5",
          startedAt: NOW,
          finishedAt: NOW,
          research: "plan",
          request: { url: "https://api.anthropic.com/v1/messages", headers: {}, body: "{}" },
          response: { status: 200 },
        },
        r1: {
          id: "r1",
          provider: "anthropic",
          model: "claude-sonnet-5-5",
          startedAt: NOW,
          finishedAt: NOW,
          request: { url: "https://api.anthropic.com/v1/messages", headers: {}, body: "{}" },
          response: { status: 200 },
        },
      },
    };
    mem.seedFile("Chats/Continue.grapple.json", JSON.stringify(previous));
    const requests: SendRequest[] = [];
    renderApp(makeDeps({ send: researchSend({ requests }) }));
    await openChatFromHome("Chats", "Continue");
    const limitCard = await screen.findByTestId("research-limit", undefined, { timeout: 15_000 });
    fireEvent.click(within(limitCard).getByRole("button", { name: "Continue with $1.00 more" }));
    await waitFor(() =>
      expect(screen.getByText("Continue the research with $1.00 more.")).toBeTruthy(),
    );
    await waitFor(
      () => {
        const chat = savedChat();
        const continued = chat?.messages.find(
          (item) =>
            item.role === "assistant" &&
            item.research !== undefined &&
            item.id !== "a1",
        );
        expect(continued?.research?.limitCents).toBe(200);
      },
      { timeout: 15_000 },
    );
  });
});
