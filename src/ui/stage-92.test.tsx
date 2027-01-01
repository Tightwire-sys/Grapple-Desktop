// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import App from "./App";
import ExportSheet from "./ExportSheet";
import ReceiptPanel from "./ReceiptPanel";
import { buildExportData } from "../core/export";
import { renderExportPage } from "./export/page";
import { costFor, formatCents } from "../core/cost";
import { costTotals } from "../core/library-view";
import type { Receipt } from "../core/types";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import type { SendRequest } from "../core/providers/send-events";
import { parseChat } from "../core/chat-file";
import type { ChatFile } from "../core/chat-file";
import { RESEARCH_HELPER_SYSTEM_TEXT, RESEARCH_PLAN_SYSTEM_TEXT } from "../core/research/texts";
import type { ModelRef } from "../core/types";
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
import { webFetch } from "../ipc/web";
import { clearChatFactsCache } from "./files/chat-facts";
import { clearThreadSummaryCache } from "./files/thread-summary";
import { clearModelCache } from "./model-picker/ModelPicker";
import { MemoryLibrary } from "./test-utils/memory-library";
import { resetChatStore } from "./files/chat-store";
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
  plan?: string;
  report?: string;
  helperText?: (call: number) => string;
  failHelper?: boolean;
  failReport?: boolean;
  helperUsage?: { input: number; output: number };
  summaryText?: string;
  helperGate?: () => Promise<void>;
  helperSecondGate?: () => Promise<void>;
  reportGate?: () => Promise<void>;
  planGate?: () => Promise<void>;
}): ReplyDeps["send"] {
  const helperCalls = new Map<string, number>();
  return async (request, onEvent) => {
    options.requests.push(request);
    const body = JSON.parse(request.body) as { system?: string; messages?: unknown[] };
    const system = body.system ?? "";
    let helperCount = 0;
    if (system.startsWith("You summarize earlier messages in a chat")) {
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 200, requestId: "req_summary" });
      onEvent({
        type: "chunk",
        bytes: encoder.encode(textStream(options.summaryText ?? "Summary.", 100, 20)),
      });
      onEvent({ type: "end" });
      return;
    }
    if (system === RESEARCH_HELPER_SYSTEM_TEXT) {
      const key = JSON.stringify(body.messages?.[0]);
      helperCount = helperCalls.get(key) ?? 0;
      helperCalls.set(key, helperCount + 1);
      if (helperCount === 0 && options.helperGate !== undefined) await options.helperGate();
      if (helperCount === 1 && options.helperSecondGate !== undefined) {
        await options.helperSecondGate();
      }
    }
    if (system === RESEARCH_PLAN_SYSTEM_TEXT && options.planGate !== undefined) {
      await options.planGate();
    }
    onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
    if (system === RESEARCH_PLAN_SYSTEM_TEXT) {
      onEvent({ type: "head", status: 200, requestId: "req_plan" });
      onEvent({
        type: "chunk",
        bytes: encoder.encode(textStream(options.plan ?? "Question one\nQuestion two")),
      });
      onEvent({ type: "end" });
      return;
    }
    if (system === RESEARCH_HELPER_SYSTEM_TEXT) {
      const count = helperCount;
      if (options.failHelper === true) {
        onEvent({ type: "head", status: 500, requestId: "req_fail" });
        onEvent({
          type: "chunk",
          bytes: encoder.encode(
            JSON.stringify({ error: { type: "server_error", message: "helper boom" } }),
          ),
        });
        onEvent({ type: "end" });
        return;
      }
      onEvent({ type: "head", status: 200, requestId: `req_h_${count}` });
      const first = (body.messages?.length ?? 0) === 1;
      const usage = options.helperUsage ?? { input: 1000, output: 100 };
      onEvent({
        type: "chunk",
        bytes: encoder.encode(
          first
            ? toolStream("https://a.example/page", usage.input, 10)
            : textStream(
                options.helperText?.(count) ?? "Finding one [https://a.example/page].",
                100,
                50,
              ),
        ),
      });
      onEvent({ type: "end" });
      return;
    }
    if (system.includes("What I couldn't confirm")) {
      if (options.reportGate !== undefined) await options.reportGate();
      if (options.failReport === true) {
        onEvent({ type: "head", status: 500, requestId: "req_report_fail" });
        onEvent({
          type: "chunk",
          bytes: encoder.encode(
            JSON.stringify({ error: { type: "server_error", message: "report boom" } }),
          ),
        });
        onEvent({ type: "end" });
        return;
      }
      onEvent({ type: "head", status: 200, requestId: "req_report" });
      onEvent({
        type: "chunk",
        bytes: encoder.encode(
          textStream(
            options.report ??
              "## Answer heading\n\nFact one [1].\n\n### What I couldn't confirm\nNothing.",
          ),
        ),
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

describe("stage 92: the whole flow in the chat", () => {
  it("plans, edits, starts, reports, shows receipt lines that add up, saves a document and opens again", async () => {
    const path = "Chats/Research.grapple.json";
    mem.seedFile(path, JSON.stringify({ ...emptyChat(), id: "chat-1", title: "Research" }));
    const requests: SendRequest[] = [];
    const send = researchSend({ requests });
    renderApp(makeDeps({ send }));
    await openChatFromHome("Chats", "Research");
    await waitFor(() => expect(document.querySelector("button.rd-research-toggle")).toBeTruthy());
    const pill = document.querySelector("button.rd-research-toggle") as HTMLButtonElement;
    expect(pill.textContent).toBe("Research");
    expect(pill.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(pill);
    expect(pill.getAttribute("aria-pressed")).toBe("true");
    await sendFromComposer("Should our town lend e-bikes?");

    const planCard = await screen.findByTestId("research-plan");
    expect(within(planCard).getByText("Here's the plan")).toBeTruthy();
    expect(within(planCard).getByText("One helper looks into each question. Change anything before you start.")).toBeTruthy();
    const q1 = within(planCard).getByLabelText("Question 1") as HTMLInputElement;
    expect(q1.value).toBe("Question one");
    fireEvent.change(q1, { target: { value: "Edited question one" } });
    expect(q1.value).toBe("Edited question one");
    // The pill is off for the next message.
    expect(
      (document.querySelector("button.rd-research-toggle") as HTMLButtonElement).getAttribute(
        "aria-pressed",
      ),
    ).toBe("false");

    fireEvent.click(within(planCard).getByRole("button", { name: "Start" }));
    const reportText = await screen.findByText(/Fact one/);
    expect(reportText).toBeTruthy();
    await waitFor(() =>
      expect(document.querySelector(".rd-sources-title")?.textContent).toBe(
        "1 cited, 1 pages read",
      ),
    );
    expect(screen.getByRole("button", { name: "Save as a document" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Show helpers" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show helpers" }));
    await waitFor(() => expect(screen.getByTestId("research-helpers")).toBeTruthy());
    expect(within(screen.getByTestId("research-helpers")).getAllByRole("button")).toHaveLength(2);

    const savedChat = [...mem.nodes.entries()].find(([key]) => key.endsWith(".grapple.json"));
    expect(savedChat).toBeTruthy();
    const parsed = parseChat(savedChat![1].text);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const research = parsed.chat.messages.find((message) => message.research !== undefined)?.research;
    expect(research?.state).toBe("done");
    expect(research?.parts.every((part) => part.state === "done")).toBe(true);
    expect(research?.parts[0]?.question).toBe("Edited question one");
    const reportMessage = parsed.chat.messages.find(
      (message) => message.research?.state === "done",
    );
    expect(reportMessage?.sources?.length).toBe(1);
    expect(reportMessage?.sources?.[0]?.title).toBe("Page One");
    expect(reportMessage?.receiptId).toBeTruthy();
    expect(parsed.chat.receipts[research?.planReceiptId ?? ""]?.research).toBe("plan");

    // The report receipt lists Plan, each helper, Web searches, Report and one Total.
    await waitFor(() =>
      expect(screen.getByTestId("receipt-research-plan")).toBeTruthy(),
    );
    expect(document.querySelectorAll('[data-testid="receipt-research-helper"]').length).toBe(2);
    expect(screen.getByTestId("receipt-research-searches")).toBeTruthy();
    expect(screen.getByTestId("receipt-research-report")).toBeTruthy();
    expect(screen.getByTestId("cost-amount").textContent).not.toBe("Unknown");

    // Save as a document writes a Word file beside the chat's own files.
    fireEvent.click(screen.getByRole("button", { name: "Save as a document" }));
    await waitFor(() => {
      expect(
        vi
          .mocked(libraryPutBytes)
          .mock.calls.some(([callPath]) => callPath.endsWith("Answer heading.docx")),
      ).toBe(true);
    });
  });
});

describe("stage 92: Stop, Write it now, Continue, Try again", () => {
  it("Stop goes back to the plan, then Start runs the rest", async () => {
    mem.seedFile("Chats/Stop.grapple.json", JSON.stringify({ ...emptyChat(), id: "chat-stop" }));
    const requests: SendRequest[] = [];
    const gate = deferred<void>();
    const send = researchSend({ requests, helperGate: () => gate.promise });
    renderApp(makeDeps({ send }));
    await openChatFromHome("Chats", "Stop");
    await waitFor(() => expect(document.querySelector("button.rd-research-toggle")).toBeTruthy());
    fireEvent.click(document.querySelector("button.rd-research-toggle") as HTMLButtonElement);
    await sendFromComposer("Big question?");
    const planCard = await screen.findByTestId("research-plan");
    fireEvent.click(within(planCard).getByRole("button", { name: "Start" }));
    await waitFor(() => expect(screen.getByTestId("research-running")).toBeTruthy());
    await waitFor(() =>
      expect(
        [...document.querySelectorAll("button")].some((button) => button.textContent === "Stop"),
      ).toBe(true),
    );
    const stopButtons = [...document.querySelectorAll("button")].filter(
      (button) => button.textContent === "Stop",
    );
    fireEvent.click(stopButtons[stopButtons.length - 1] as HTMLButtonElement);
    await waitFor(() => expect(screen.getByTestId("research-plan")).toBeTruthy());
    expect(screen.getByText(/Stopped\..*spent\. Questions already answered won't be researched again\./)).toBeTruthy();
    gate.resolve(undefined);
    // Starting again runs the remaining questions and finishes the report.
    fireEvent.click(within(screen.getByTestId("research-plan")).getByRole("button", { name: "Start" }));
    await waitFor(() => expect(screen.getByText(/Fact one/)).toBeTruthy(), { timeout: 15_000 });
  });

  it("Write it now starts nothing new and then writes the report", async () => {
    mem.seedFile("Chats/Write.grapple.json", JSON.stringify({ ...emptyChat(), id: "chat-write" }));
    const requests: SendRequest[] = [];
    const firstGate = deferred<void>();
    const secondGate = deferred<void>();
    const send = researchSend({
      requests,
      plan: "Question one\nQuestion two\nQuestion three\nQuestion four",
      helperGate: () => firstGate.promise,
      helperSecondGate: () => secondGate.promise,
    });
    renderApp(makeDeps({ send }));
    await openChatFromHome("Chats", "Write");
    await waitFor(() => expect(document.querySelector("button.rd-research-toggle")).toBeTruthy());
    fireEvent.click(document.querySelector("button.rd-research-toggle") as HTMLButtonElement);
    await sendFromComposer("Big question?");
    const planCard = await screen.findByTestId("research-plan");
    fireEvent.click(within(planCard).getByRole("button", { name: "Start" }));
    const running = await screen.findByTestId("research-running");
    await waitFor(() => expect(screen.getByTestId("receipt-research-plan")).toBeTruthy());
    expect(screen.getByText("So far")).toBeTruthy();
    const writeNow = within(running).getByRole("button", { name: "Write it now" }) as HTMLButtonElement;
    expect(writeNow.disabled).toBe(true);
    firstGate.resolve(undefined);
    await waitFor(() => expect(writeNow.disabled).toBe(false));
    fireEvent.click(writeNow);
    secondGate.resolve(undefined);
    await waitFor(() => expect(screen.getByText(/Fact one/)).toBeTruthy());
    expect(screen.queryByTestId("research-running")).toBeNull();
    // The fourth question never started a helper.
    const helperBodies = requests
      .map((request) => JSON.parse(request.body) as { system?: string; messages?: unknown[] })
      .filter((body) => body.system === RESEARCH_HELPER_SYSTEM_TEXT);
    expect(JSON.stringify(helperBodies)).not.toContain("Question four");
  });

  it("shows the key card when no model can search", async () => {
    window.localStorage.setItem(
      "grapple.searchChoice.v1",
      JSON.stringify("exa"),
    );
    const chat: ChatFile = {
      ...emptyChat(),
      id: "chat-key",
      threads: [
        {
          ...emptyChat().threads[0]!,
          model: { provider: "deepseek", id: "deepseek-flash" },
        },
      ],
    };
    mem.seedFile("Chats/Key.grapple.json", JSON.stringify(chat));
    const requests: SendRequest[] = [];
    // No helper models can search either.
    window.localStorage.setItem(
      "grapple.helpers.v1",
      JSON.stringify({ on: true, models: [] }),
    );
    renderApp(makeDeps({ send: researchSend({ requests }) }));
    await openChatFromHome("Chats", "Key");
    await waitFor(() => expect(document.querySelector("button.rd-research-toggle")).toBeTruthy());
    fireEvent.click(document.querySelector("button.rd-research-toggle") as HTMLButtonElement);
    await sendFromComposer("Big question?");
    const card = await screen.findByTestId("research-needs-search");
    expect(within(card).getByText("Research needs web search")).toBeTruthy();
    expect(card.textContent).toContain("DeepSeek Flash can't search the web by itself");
    expect(requests).toHaveLength(0);
  });

  it("Continue adds the message and writes a new report for unfinished questions", async () => {
    mem.seedFile("Chats/Continue.grapple.json", JSON.stringify({ ...emptyChat(), id: "chat-continue" }));
    const requests: SendRequest[] = [];
    const send = researchSend({
      requests,
      helperUsage: { input: 150_000, output: 10 },
      plan: "Question one\nQuestion two\nQuestion three\nQuestion four",
    });
    renderApp(makeDeps({ send }));
    await openChatFromHome("Chats", "Continue");
    await waitFor(() => expect(document.querySelector("button.rd-research-toggle")).toBeTruthy());
    fireEvent.click(document.querySelector("button.rd-research-toggle") as HTMLButtonElement);
    await sendFromComposer("Big question?");
    const planCard = await screen.findByTestId("research-plan");
    fireEvent.click(within(planCard).getByRole("button", { name: "Start" }));
    const limitCard = await screen.findByTestId("research-limit", undefined, { timeout: 15_000 });
    expect(limitCard.textContent).toContain("Stopped at your $1.00 limit");
    fireEvent.click(screen.getByRole("button", { name: "Continue with $1.00 more" }));
    await waitFor(() =>
      expect(screen.getByText("Continue the research with $1.00 more.")).toBeTruthy(),
    );
    await waitFor(
      () =>
        expect(
          screen.getAllByRole("button", { name: "Save as a document" }).length,
        ).toBeGreaterThanOrEqual(2),
      { timeout: 15_000 },
    );
    // The first report stays and the continued report is below it.
    expect(screen.getAllByText(/Fact one/).length).toBeGreaterThanOrEqual(2);
  });

  it("Try again repeats the report when the report failed", async () => {
    mem.seedFile("Chats/Retry.grapple.json", JSON.stringify({ ...emptyChat(), id: "chat-retry" }));
    const requests: SendRequest[] = [];
    let failReport = true;
    const base = researchSend({ requests, failReport: true });
    const send: ReplyDeps["send"] = async (request, onEvent) => {
      const body = JSON.parse(request.body) as { system?: string };
      const report = (body.system ?? "").includes("What I couldn't confirm");
      if (report && failReport) {
        return base(request, onEvent);
      }
      const good = researchSend({ requests, failReport: false });
      return good(request, onEvent);
    };
    renderApp(makeDeps({ send }));
    await openChatFromHome("Chats", "Retry");
    await waitFor(() => expect(document.querySelector("button.rd-research-toggle")).toBeTruthy());
    fireEvent.click(document.querySelector("button.rd-research-toggle") as HTMLButtonElement);
    await sendFromComposer("Big question?");
    const planCard = await screen.findByTestId("research-plan");
    fireEvent.click(within(planCard).getByRole("button", { name: "Start" }));
    const failed = await screen.findByTestId("research-failed", undefined, { timeout: 15_000 });
    expect(failed.textContent).toContain("report boom");
    const before = requests.length;
    failReport = false;
    fireEvent.click(within(failed).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.getByText(/Fact one/)).toBeTruthy());
    // Try again repeated only the report, not the helpers.
    const helperRequests = requests
      .slice(before)
      .filter((request) => {
        const body = JSON.parse(request.body) as { system?: string };
        return body.system === RESEARCH_HELPER_SYSTEM_TEXT;
      });
    expect(helperRequests).toHaveLength(0);
  });
});

describe("stage 92: quitting in the middle and receipts", () => {
  it("opens a saved running research reply as stopped with running parts unfinished", async () => {
    const chat: ChatFile = {
      ...emptyChat(),
      id: "chat-quit",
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
          text: "",
          createdAt: NOW,
          research: {
            question: "Big question?",
            state: "running",
            limitCents: 100,
            parts: [
              { id: "p1", question: "Done one", state: "done", pages: 2, threadId: "h1" },
              { id: "p2", question: "Cut off one", state: "running", pages: 0 },
            ],
          },
        },
      ],
    };
    mem.seedFile("Chats/Quit.grapple.json", JSON.stringify(chat));
    renderApp();
    await openChatFromHome("Chats", "Quit");
    const plan = await screen.findByTestId("research-plan");
    expect(plan.textContent).toContain("Stopped.");
    const first = within(plan).getByLabelText("Question 1") as HTMLInputElement;
    const second = within(plan).getByLabelText("Question 2") as HTMLInputElement;
    expect(first.readOnly).toBe(true);
    expect(second.readOnly).toBe(false);
  });

  it("shows search costs once and helper lines net, adding up to the Total", () => {
    const mk = (
      id: string,
      webSearchRequests: number,
    ): Receipt => ({
      id,
      provider: "anthropic",
      model: "claude-sonnet-5-5",
      startedAt: NOW,
      finishedAt: NOW,
      request: { url: "https://api.anthropic.com/v1/messages", headers: {}, body: "{}" },
      response: { status: 200, stopReason: "end_turn" },
      usage: { inputTokens: 1000, outputTokens: 100, webSearchRequests },
    });
    const plan = mk("plan", 0);
    const helper1 = mk("h1", 2);
    const helper2 = mk("h2", 1);
    const report = mk("report", 0);
    const totalCents =
      [plan, helper1, helper2, report].reduce((sum, item) => {
        const cost = costFor(item);
        return sum + (cost.kind === "known" ? cost.cents : 0);
      }, 0);
    render(
      <ReceiptPanel
        receipt={report}
        research={{
          plan,
          helpers: [
            {
              threadId: "t1",
              receiptId: "h1",
              model: { provider: "anthropic", id: "claude-sonnet-5-5" },
              steps: 2,
              receipt: helper1,
            },
            {
              threadId: "t2",
              receiptId: "h2",
              model: { provider: "anthropic", id: "claude-sonnet-5-5" },
              steps: 2,
              receipt: helper2,
            },
          ],
          searches: { count: 3, cents: 3, own: false },
        }}
      />,
    );
    expect(screen.getByTestId("receipt-research-plan").textContent).toContain(formatCents(0.3));
    expect(screen.getByTestId("receipt-research-searches").textContent).toContain("3, 3.00¢");
    expect(screen.getAllByTestId("receipt-research-helper")[0]?.textContent).toContain(
      formatCents(0.3),
    );
    expect(screen.getByTestId("cost-amount").textContent).toBe(formatCents(totalCents));
  });
});

describe("stage 92: exported research chat", () => {
  it("keeps the report, sources and full total, and leaves helper findings out", () => {
    const receipt = (id: string, cents: number): Receipt => ({
      id,
      provider: "openrouter",
      model: "acme/tools",
      startedAt: NOW,
      finishedAt: NOW,
      request: { url: "https://openrouter.ai/api/v1/chat/completions", headers: {}, body: "{}" },
      response: { status: 200, stopReason: "end_turn" },
      usage: { inputTokens: 10, outputTokens: 5 },
      cost: { actualCents: cents, priceFileDate: "OpenRouter" },
    });
    const chat: ChatFile = {
      ...emptyChat(),
      id: "research-export",
      title: "Research export",
      threads: [
        {
          id: "main",
          name: "main",
          head: "a1",
          forkedFrom: null,
          model: { provider: "openrouter", id: "acme/tools" },
          createdAt: NOW,
          updatedAt: NOW,
        },
        {
          id: "h1",
          name: "Question one",
          head: "h1-a",
          forkedFrom: null,
          model: { provider: "openrouter", id: "acme/tools" },
          createdAt: NOW,
          updatedAt: NOW,
          helperOf: { threadId: "main", messageId: "a1" },
        },
      ],
      messages: [
        { id: "u1", parentId: null, role: "user", text: "Big question?", createdAt: NOW },
        {
          id: "a1",
          parentId: "u1",
          role: "assistant",
          text: "## Heading\n\nFact one.\n\n### What I couldn't confirm\nNothing.",
          createdAt: NOW,
          receiptId: "r-report",
          citations: [{ at: 21, source: 1 }],
          sources: [{ url: "https://a.example/page", title: "Page One" }],
          research: {
            question: "Big question?",
            state: "done",
            limitCents: 100,
            planReceiptId: "r-plan",
            parts: [
              {
                id: "p1",
                question: "Question one",
                state: "done",
                pages: 4,
                threadId: "h1",
              },
            ],
          },
        },
        { id: "h1-u", parentId: null, role: "user", text: "Helper task", createdAt: NOW },
        {
          id: "h1-a",
          parentId: "h1-u",
          role: "assistant",
          text: "SECRET_HELPER_FINDINGS",
          createdAt: NOW,
          receiptId: "r-h1",
        },
      ],
      receipts: {
        "r-plan": { ...receipt("r-plan", 10), research: "plan" },
        "r-h1": receipt("r-h1", 5),
        "r-report": receipt("r-report", 3),
      },
    };
    const built = buildExportData({
      chat,
      switches: { receipts: true, images: true, steps: false },
    });
    const html = renderExportPage(built.data);
    expect(html).toContain("Fact one.");
    expect(html).toContain("Page One");
    expect(html).toContain("https://a.example/page");
    expect(html).toContain("18.00¢");
    expect(html).toContain("18.00¢");
    expect(html).not.toContain("SECRET_HELPER_FINDINGS");
  });
});

function savedChat(): ChatFile {
  const entry = [...mem.nodes.entries()].find(([key]) => key.endsWith(".grapple.json"));
  expect(entry).toBeTruthy();
  const parsed = parseChat(entry![1].text);
  expect(parsed.ok).toBe(true);
  if (!parsed.ok) throw new Error(parsed.error.message);
  return parsed.chat;
}

function allReceiptSum(chat: ChatFile): number {
  let sum = 0;
  for (const receipt of Object.values(chat.receipts)) {
    const cost = costFor(receipt);
    expect(cost.kind).not.toBe("unknown");
    if (cost.kind === "known") sum += cost.cents;
  }
  return sum;
}

describe("stage 92 fixes: earlier receipts, totals and limits", () => {
  it("keeps paid work across Stop and Start and makes every total match the receipts", async () => {
    mem.seedFile(
      "Chats/StopTotals.grapple.json",
      JSON.stringify({ ...emptyChat(), id: "chat-stop-totals" }),
    );
    const requests: SendRequest[] = [];
    const secondGate = deferred<void>();
    const send = researchSend({
      requests,
      helperUsage: { input: 200_000, output: 10 },
      helperSecondGate: () => secondGate.promise,
    });
    renderApp(makeDeps({ send }));
    await openChatFromHome("Chats", "StopTotals");
    await waitFor(() => expect(document.querySelector("button.rd-research-toggle")).toBeTruthy());
    fireEvent.click(document.querySelector("button.rd-research-toggle") as HTMLButtonElement);
    await sendFromComposer("Big question?");
    const planCard = await screen.findByTestId("research-plan");
    fireEvent.click(within(planCard).getByRole("button", { name: "Start" }));
    await waitFor(() => expect(requests.length).toBeGreaterThanOrEqual(5));
    await waitFor(() => expect(screen.getByTestId("research-running")).toBeTruthy());
    const stopButtons = [...document.querySelectorAll("button")].filter(
      (button) => button.textContent === "Stop",
    );
    fireEvent.click(stopButtons[stopButtons.length - 1] as HTMLButtonElement);
    await waitFor(() => expect(screen.getByTestId("research-plan")).toBeTruthy());
    const stopped = savedChat();
    const stoppedSum = allReceiptSum(stopped);
    expect(stoppedSum).toBeGreaterThan(0);
    expect(screen.getByTestId("research-plan").textContent).toContain(
      `${formatCents(stoppedSum).replace(/\.00¢$/, "¢")} spent.`,
    );
    secondGate.resolve(undefined);
    fireEvent.click(
      within(screen.getByTestId("research-plan")).getByRole("button", { name: "Start" }),
    );
    await waitFor(
      () => expect(savedChat().messages.some((item) => item.research?.state === "done")).toBe(true),
      { timeout: 15_000 },
    );
    const done = savedChat();
    const sum = allReceiptSum(done);
    expect(sum).toBeGreaterThan(stoppedSum);
    expect(costTotals(done.messages, done.receipts).unknownCount).toBe(0);
    expect(costTotals(done.messages, done.receipts).knownCents).toBeCloseTo(sum, 6);
    const researchMessage = done.messages.find((item) => item.research?.state === "done");
    expect(researchMessage?.research?.earlierReceiptIds?.length).toBeGreaterThan(0);
    await waitFor(() =>
      expect(screen.getByTestId("cost-amount").textContent).toBe(formatCents(sum)),
    );
    expect(screen.getByTestId("receipt-research-earlier")).toBeTruthy();
    const exported = buildExportData({
      chat: done,
      switches: { receipts: true, images: true, steps: false },
    });
    expect(exported.data.header.totalText).toBe(formatCents(sum));
  });

  it("keeps a paid failed report receipt through Try again and totals every receipt once", async () => {
    mem.seedFile(
      "Chats/PaidRetry.grapple.json",
      JSON.stringify({ ...emptyChat(), id: "chat-paid-retry" }),
    );
    const requests: SendRequest[] = [];
    const base = researchSend({ requests });
    let reportAttempts = 0;
    const failedReportStream = [
      'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_R","usage":{"input_tokens":1000}}}\n\n',
      'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Partial"}}\n\n',
      'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
      'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":100}}\n\n',
      'event: error\ndata: {"type":"error","error":{"type":"server_error","message":"report boom"}}\n\n',
    ].join("");
    const send: ReplyDeps["send"] = async (request, onEvent) => {
      const body = JSON.parse(request.body) as { system?: string };
      if (
        (body.system ?? "").includes("What I couldn't confirm") &&
        reportAttempts === 0
      ) {
        reportAttempts += 1;
        requests.push(request);
        onEvent({
          type: "request",
          url: request.url,
          headers: request.headers,
          body: request.body,
        });
        onEvent({ type: "head", status: 200, requestId: "req_report_fail" });
        onEvent({ type: "chunk", bytes: encoder.encode(failedReportStream) });
        onEvent({ type: "end" });
        return;
      }
      return base(request, onEvent);
    };
    renderApp(makeDeps({ send }));
    await openChatFromHome("Chats", "PaidRetry");
    await waitFor(() => expect(document.querySelector("button.rd-research-toggle")).toBeTruthy());
    fireEvent.click(document.querySelector("button.rd-research-toggle") as HTMLButtonElement);
    await sendFromComposer("Big question?");
    const planCard = await screen.findByTestId("research-plan");
    fireEvent.click(within(planCard).getByRole("button", { name: "Start" }));
    const failedCard = await screen.findByTestId("research-failed", undefined, {
      timeout: 15_000,
    });
    const failedReceiptId = savedChat().messages.find(
      (item) => item.research?.state === "failed",
    )?.receiptId;
    expect(failedReceiptId).toBeTruthy();
    fireEvent.click(within(failedCard).getByRole("button", { name: "Try again" }));
    await waitFor(
      () => expect(savedChat().messages.some((item) => item.research?.state === "done")).toBe(true),
      { timeout: 15_000 },
    );
    const done = savedChat();
    const failedReceipt = done.receipts[failedReceiptId!];
    expect(failedReceipt).toBeTruthy();
    expect(costFor(failedReceipt!).kind).toBe("known");
    const sum = allReceiptSum(done);
    expect(costTotals(done.messages, done.receipts).unknownCount).toBe(0);
    expect(costTotals(done.messages, done.receipts).knownCents).toBeCloseTo(sum, 6);
    const researchMessage = done.messages.find((item) => item.research?.state === "done");
    expect(researchMessage?.research?.earlierReceiptIds).toContain(failedReceiptId);
    await waitFor(() =>
      expect(screen.getByTestId("cost-amount").textContent).toBe(formatCents(sum)),
    );
    const earlierLine = screen.getByTestId("receipt-research-earlier");
    expect(earlierLine).toBeTruthy();
    const exported = buildExportData({
      chat: done,
      switches: { receipts: true, images: true, steps: false },
    });
    expect(exported.data.header.totalText).toBe(formatCents(sum));
  });

  it("nets earlier search fees into the Web searches line", () => {
    const mk = (id: string, webSearchRequests: number): Receipt => ({
      id,
      provider: "anthropic",
      model: "claude-sonnet-5-5",
      startedAt: NOW,
      finishedAt: NOW,
      request: { url: "https://api.anthropic.com/v1/messages", headers: {}, body: "{}" },
      response: { status: 200, stopReason: "end_turn" },
      usage: { inputTokens: 1000, outputTokens: 100, webSearchRequests },
    });
    const plan = mk("plan", 0);
    const earlier = mk("earlier", 1);
    const helper = mk("helper", 1);
    const report = mk("report", 0);
    const totalCents = [plan, earlier, helper, report].reduce((sum, item) => {
      const cost = costFor(item);
      return sum + (cost.kind === "known" ? cost.cents : 0);
    }, 0);
    render(
      <ReceiptPanel
        receipt={report}
        research={{
          plan,
          earlier: [earlier],
          helpers: [
            {
              threadId: "t1",
              receiptId: "helper",
              model: { provider: "anthropic", id: "claude-sonnet-5-5" },
              steps: 2,
              receipt: helper,
            },
          ],
          searches: { count: 2, cents: 2, own: false },
        }}
      />,
    );
    const earlierLine = screen.getByTestId("receipt-research-earlier");
    expect(earlierLine.textContent).toContain(
      formatCents((costFor(earlier) as { cents: number }).cents - 1),
    );
    expect(screen.getByTestId("receipt-research-searches").textContent).toContain("2, 2.00¢");
    expect(screen.getByTestId("cost-amount").textContent).toBe(formatCents(totalCents));
  });
});

describe("stage 92 fixes: never write a report with nothing to report", () => {
  it("runs the plan again after a failed plan instead of sending a report", async () => {
    mem.seedFile(
      "Chats/FailedPlan.grapple.json",
      JSON.stringify({ ...emptyChat(), id: "chat-failed-plan" }),
    );
    const requests: SendRequest[] = [];
    const base = researchSend({ requests });
    let failed = false;
    const send: ReplyDeps["send"] = async (request, onEvent) => {
      const body = JSON.parse(request.body) as { system?: string };
      if (body.system === RESEARCH_PLAN_SYSTEM_TEXT && !failed) {
        failed = true;
        requests.push(request);
        onEvent({
          type: "request",
          url: request.url,
          headers: request.headers,
          body: request.body,
        });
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
      return base(request, onEvent);
    };
    renderApp(makeDeps({ send }));
    await openChatFromHome("Chats", "FailedPlan");
    await waitFor(() => expect(document.querySelector("button.rd-research-toggle")).toBeTruthy());
    fireEvent.click(document.querySelector("button.rd-research-toggle") as HTMLButtonElement);
    await sendFromComposer("Big question?");
    const failedCard = await screen.findByTestId("research-failed");
    expect(screen.queryByTestId("research-needs-search")).toBeNull();
    fireEvent.click(within(failedCard).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.getByTestId("research-plan")).toBeTruthy());
    const systems = requests.map(
      (request) => (JSON.parse(request.body) as { system?: string }).system ?? "",
    );
    expect(systems.filter((system) => system === RESEARCH_PLAN_SYSTEM_TEXT)).toHaveLength(2);
    expect(systems.some((system) => system.includes("What I couldn't confirm"))).toBe(false);
  });

  it("stays on the plan when the report alone could pass the limit", async () => {
    const chat: ChatFile = {
      ...emptyChat(),
      id: "chat-report-cost",
      threads: [
        {
          ...emptyChat().threads[0]!,
          model: { provider: "anthropic", id: "claude-opus-5-5" },
          head: "a1",
        },
      ],
      messages: [
        { id: "u1", parentId: null, role: "user", text: "Big question?", createdAt: NOW },
        {
          id: "a1",
          parentId: "u1",
          role: "assistant",
          text: "",
          createdAt: NOW,
          research: {
            question: "Big question?",
            state: "plan",
            limitCents: 50,
            planReceiptId: "r-plan",
            parts: [{ id: "p1", question: "One", state: "waiting", pages: 0 }],
          },
        },
      ],
      receipts: {
        "r-plan": {
          id: "r-plan",
          provider: "anthropic",
          model: "claude-opus-5-5",
          startedAt: NOW,
          finishedAt: NOW,
          research: "plan",
          request: { url: "https://api.anthropic.com/v1/messages", headers: {}, body: "{}" },
          response: { status: 200 },
          usage: { inputTokens: 200_000, outputTokens: 1_000 },
        },
      },
    };
    mem.seedFile("Chats/ReportCost.grapple.json", JSON.stringify(chat));
    const requests: SendRequest[] = [];
    renderApp(makeDeps({ send: researchSend({ requests }) }));
    await openChatFromHome("Chats", "ReportCost");
    const planCard = await screen.findByTestId("research-plan");
    expect(planCard.textContent).toContain(
      "This model's report alone could pass your limit. Raise the limit, or pick another model.",
    );
    fireEvent.click(within(planCard).getByRole("button", { name: "Start" }));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(requests).toHaveLength(0);
    expect(screen.getByTestId("research-plan")).toBeTruthy();
  });

  it("shows the failed card with no findings instead of sending a report", async () => {
    mem.seedFile(
      "Chats/NoFindings.grapple.json",
      JSON.stringify({ ...emptyChat(), id: "chat-no-findings" }),
    );
    const requests: SendRequest[] = [];
    const send = researchSend({
      requests,
      plan: "One question",
      helperText: () => "   ",
    });
    renderApp(makeDeps({ send }));
    await openChatFromHome("Chats", "NoFindings");
    await waitFor(() => expect(document.querySelector("button.rd-research-toggle")).toBeTruthy());
    fireEvent.click(document.querySelector("button.rd-research-toggle") as HTMLButtonElement);
    await sendFromComposer("Big question?");
    const planCard = await screen.findByTestId("research-plan");
    fireEvent.click(within(planCard).getByRole("button", { name: "Start" }));
    const failedCard = await screen.findByTestId("research-failed", undefined, {
      timeout: 15_000,
    });
    expect(failedCard.textContent).toContain(
      "No question could be answered, so there's no report.",
    );
    const systems = requests.map(
      (request) => (JSON.parse(request.body) as { system?: string }).system ?? "",
    );
    expect(systems.some((system) => system.includes("What I couldn't confirm"))).toBe(false);
  });

  it("shows the failed card, not the web search card, for a plan that failed before searching", async () => {
    const chat: ChatFile = {
      ...emptyChat(),
      id: "chat-summary-failed",
      threads: [{ ...emptyChat().threads[0]!, head: "a1" }],
      messages: [
        { id: "u1", parentId: null, role: "user", text: "Big question?", createdAt: NOW },
        {
          id: "a1",
          parentId: "u1",
          role: "assistant",
          text: "",
          createdAt: NOW,
          research: {
            question: "Big question?",
            state: "failed",
            limitCents: 100,
            parts: [],
          },
        },
      ],
    };
    mem.seedFile("Chats/SummaryFailed.grapple.json", JSON.stringify(chat));
    renderApp(makeDeps({ send: researchSend({ requests: [] }) }));
    await openChatFromHome("Chats", "SummaryFailed");
    const failedCard = await screen.findByTestId("research-failed");
    expect(failedCard.textContent).toContain("Research failed");
    expect(screen.queryByTestId("research-needs-search")).toBeNull();
  });
});

describe("stage 92 fixes: limit cards, canceled plans, busy and documents", () => {
  it("marks helpers cut by the limit unfinished and lists them under Show helpers (two questions)", async () => {
    mem.seedFile(
      "Chats/TwoQuestions.grapple.json",
      JSON.stringify({ ...emptyChat(), id: "chat-two-questions" }),
    );
    const requests: SendRequest[] = [];
    const send = researchSend({
      requests,
      plan: "Question one\nQuestion two",
      helperUsage: { input: 200_000, output: 10 },
    });
    renderApp(makeDeps({ send }));
    await openChatFromHome("Chats", "TwoQuestions");
    await waitFor(() => expect(document.querySelector("button.rd-research-toggle")).toBeTruthy());
    fireEvent.click(document.querySelector("button.rd-research-toggle") as HTMLButtonElement);
    await sendFromComposer("Big question?");
    const planCard = await screen.findByTestId("research-plan");
    fireEvent.click(within(planCard).getByRole("button", { name: "Start" }));
    const limitCard = await screen.findByTestId("research-limit", undefined, {
      timeout: 15_000,
    });
    expect(limitCard.textContent).toContain("2 questions weren't finished.");
    const done = savedChat();
    const info = done.messages.find((item) => item.research?.state === "done")?.research;
    expect(info?.hitLimit).toBe(true);
    expect(info?.parts.filter((part) => part.state === "unfinished")).toHaveLength(2);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Show helpers" })).toBeTruthy(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Show helpers" }));
    await waitFor(() => expect(screen.getByTestId("research-helpers")).toBeTruthy());
    expect(within(screen.getByTestId("research-helpers")).getAllByRole("button")).toHaveLength(2);
  });

  it("marks helpers cut by the limit unfinished and lists all of them (four questions)", async () => {
    mem.seedFile(
      "Chats/FourQuestions.grapple.json",
      JSON.stringify({ ...emptyChat(), id: "chat-four-questions" }),
    );
    const requests: SendRequest[] = [];
    const send = researchSend({
      requests,
      plan: "Question one\nQuestion two\nQuestion three\nQuestion four",
      helperUsage: { input: 100_000, output: 10 },
    });
    renderApp(makeDeps({ send }));
    await openChatFromHome("Chats", "FourQuestions");
    await waitFor(() => expect(document.querySelector("button.rd-research-toggle")).toBeTruthy());
    fireEvent.click(document.querySelector("button.rd-research-toggle") as HTMLButtonElement);
    await sendFromComposer("Big question?");
    const planCard = await screen.findByTestId("research-plan");
    fireEvent.click(within(planCard).getByRole("button", { name: "Start" }));
    const limitCard = await screen.findByTestId("research-limit", undefined, {
      timeout: 15_000,
    });
    expect(limitCard.textContent).not.toContain("0 questions weren't finished");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Show helpers" })).toBeTruthy(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Show helpers" }));
    await waitFor(() => expect(screen.getByTestId("research-helpers")).toBeTruthy());
    const done = savedChat();
    const info = done.messages.find((item) => item.research?.state === "done")?.research;
    const withThread = info?.parts.filter((part) => part.threadId !== undefined).length ?? 0;
    expect(withThread).toBeGreaterThan(0);
    expect(within(screen.getByTestId("research-helpers")).getAllByRole("button")).toHaveLength(
      withThread,
    );
  });

  it("shows only the status line while the plan is written and keeps a canceled plan canceled", async () => {
    mem.seedFile(
      "Chats/CancelPlan.grapple.json",
      JSON.stringify({ ...emptyChat(), id: "chat-cancel-plan" }),
    );
    const requests: SendRequest[] = [];
    const planGate = deferred<void>();
    const send = researchSend({ requests, planGate: () => planGate.promise });
    renderApp(makeDeps({ send }));
    await openChatFromHome("Chats", "CancelPlan");
    await waitFor(() => expect(document.querySelector("button.rd-research-toggle")).toBeTruthy());
    fireEvent.click(document.querySelector("button.rd-research-toggle") as HTMLButtonElement);
    await sendFromComposer("Big question?");
    await waitFor(() => expect(requests).toHaveLength(1));
    expect(screen.queryByTestId("research-plan")).toBeNull();
    await waitFor(() => expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    planGate.resolve(undefined);
    await screen.findByText("Research canceled.");
    await waitFor(() => expect(savedChat().messages[1]?.research?.state).toBe("cancelled"));
    expect(screen.queryByTestId("research-plan")).toBeNull();
  });

  it("disables Start and sends nothing while another reply is running", async () => {
    mem.seedFile(
      "Chats/BusyStart.grapple.json",
      JSON.stringify({ ...emptyChat(), id: "chat-busy-start" }),
    );
    const requests: SendRequest[] = [];
    const helperGate = deferred<void>();
    const normalGate = deferred<void>();
    const base = researchSend({ requests, helperGate: () => helperGate.promise });
    const send: ReplyDeps["send"] = async (request, onEvent) => {
      const body = JSON.parse(request.body) as { system?: string };
      const system = body.system ?? "";
      const research =
        system === RESEARCH_PLAN_SYSTEM_TEXT ||
        system === RESEARCH_HELPER_SYSTEM_TEXT ||
        system.includes("What I couldn't confirm");
      if (!research) await normalGate.promise;
      return base(request, onEvent);
    };
    renderApp(makeDeps({ send }));
    await openChatFromHome("Chats", "BusyStart");
    await waitFor(() => expect(document.querySelector("button.rd-research-toggle")).toBeTruthy());
    fireEvent.click(document.querySelector("button.rd-research-toggle") as HTMLButtonElement);
    await sendFromComposer("Big question?");
    const planCard = await screen.findByTestId("research-plan");
    fireEvent.click(within(planCard).getByRole("button", { name: "Start" }));
    await screen.findByTestId("research-running");
    const stopButtons = [...document.querySelectorAll("button")].filter(
      (button) => button.textContent === "Stop",
    );
    fireEvent.click(stopButtons[stopButtons.length - 1] as HTMLButtonElement);
    await screen.findByTestId("research-plan");
    await sendFromComposer("Another message?");
    await waitFor(() => expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy());
    const startButton = within(screen.getByTestId("research-plan")).getByRole("button", {
      name: "Start",
    }) as HTMLButtonElement;
    expect(startButton.disabled).toBe(true);
    const before = requests.length;
    fireEvent.click(startButton);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(requests.length).toBe(before);
    normalGate.resolve(undefined);
    helperGate.resolve(undefined);
  });

  it("saves nothing when the folder cannot be listed, and compares names without case", async () => {
    mem.seedFolder("Project");
    const reportMessage: ChatFile = {
      ...emptyChat(),
      id: "chat-save-doc",
      threads: [{ ...emptyChat().threads[0]!, head: "a1" }],
      messages: [
        { id: "u1", parentId: null, role: "user", text: "Big question?", createdAt: NOW },
        {
          id: "a1",
          parentId: "u1",
          role: "assistant",
          text: "## Answer heading\n\nFact one.\n\n### What I couldn't confirm\nNothing.",
          createdAt: NOW,
          research: { question: "Big question?", state: "done", limitCents: 100, parts: [] },
        },
      ],
    };
    mem.seedFile("Project/Research.grapple.json", JSON.stringify(reportMessage));
    mem.seedFile("Project/answer heading.docx", "existing");
    renderApp(makeDeps({ send: researchSend({ requests: [] }) }));
    await openChatFromHome("Project", "Research");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Save as a document" })).toBeTruthy(),
    );
    vi.mocked(libraryPutBytes).mockClear();
    vi.mocked(libraryList).mockImplementation(async (dir) => mem.listEntries(dir));
    fireEvent.click(screen.getByRole("button", { name: "Save as a document" }));
    await waitFor(() => {
      expect(
        vi.mocked(libraryPutBytes).mock.calls.some(([callPath]) =>
          callPath.endsWith("Answer heading 2.docx"),
        ),
      ).toBe(true);
    });
    expect(
      vi.mocked(libraryPutBytes).mock.calls.some(([callPath]) =>
        callPath.endsWith("/Answer heading.docx"),
      ),
    ).toBe(false);
    vi.mocked(libraryPutBytes).mockClear();
    vi.mocked(libraryList).mockImplementation(async (dir) => {
      if (dir === "Project") throw new Error("cannot list");
      return mem.listEntries(dir);
    });
    fireEvent.click(screen.getByRole("button", { name: "Save as a document" }));
    await screen.findByText("Couldn't save this document.");
    expect(vi.mocked(libraryPutBytes)).not.toHaveBeenCalled();
  });
});

describe("stage 92: New tab page pill and effort", () => {
  it("starts a chat with the Research pill on, then turns it off; hands effort to the first thread", async () => {
    window.localStorage.setItem(
      "grapple.lastModel.v1",
      JSON.stringify({ provider: "anthropic", id: "claude-sonnet-5-5" }),
    );
    const requests: SendRequest[] = [];
    const send = researchSend({ requests });
    renderApp(makeDeps({ send }));
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    const page = await screen.findByTestId("new-tab-page");
    // Pick Low effort on the New tab page.
    await waitFor(() => expect(within(page).getByRole("button", { name: /Effort/ })).toBeTruthy());
    fireEvent.click(within(page).getByRole("button", { name: /Effort/ }));
    await waitFor(() =>
      expect(document.querySelectorAll('[role="menuitemradio"]').length).toBe(4),
    );
    fireEvent.click(
      [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')][1]!,
    );
    const pill = within(page).getByRole("button", { name: "Research" });
    fireEvent.click(pill);
    expect(pill.getAttribute("aria-pressed")).toBe("true");
    await sendFromComposer("Big question?");
    const planCard = await screen.findByTestId("research-plan");
    expect(planCard).toBeTruthy();
    const planBody = JSON.parse(requests[0]!.body) as {
      output_config?: { effort?: string };
      system?: string;
    };
    expect(planBody.system).toBe(RESEARCH_PLAN_SYSTEM_TEXT);
    expect(planBody.output_config).toEqual({ effort: "low" });
    await waitFor(() => {
      const activeChat = [...mem.nodes.entries()].find(([key]) =>
        key.endsWith(".grapple.json"),
      );
      expect(activeChat).toBeTruthy();
    });
  });
});

describe("stage 92 fixes: saved effort waits for the model list", () => {
  it("waits before sending OpenRouter effort and includes it in the first request", async () => {
    const models = deferred<string>();
    vi.mocked(openRouterModels).mockReturnValue(models.promise);
    const chat: ChatFile = {
      ...emptyChat(),
      id: "chat-effort",
      threads: [
        {
          ...emptyChat().threads[0]!,
          model: { provider: "openrouter", id: "acme/tools" },
          effort: "low",
        },
      ],
    };
    mem.seedFile("Chats/Effort.grapple.json", JSON.stringify(chat));
    const requests: SendRequest[] = [];
    const send: ReplyDeps["send"] = async (request, onEvent) => {
      requests.push(request);
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 200, requestId: "req_effort" });
      onEvent({
        type: "chunk",
        bytes: encoder.encode(
          readFileSync(`${process.cwd()}/tests/fixtures/openrouter/stream-text.sse`, "utf8"),
        ),
      });
      onEvent({ type: "end" });
    };
    renderApp(makeDeps({ send }));
    await openChatFromHome("Chats", "Effort");
    await waitFor(() => expect(document.querySelector(".rd-research-toggle")).toBeTruthy());
    await sendFromComposer("Question with saved effort");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(requests).toHaveLength(0);
    models.resolve(
      JSON.stringify({
        data: [
          {
            id: "acme/tools",
            name: "Acme: Tools",
            pricing: { prompt: "0.000001", completion: "0.000002" },
            supported_parameters: ["tools", "reasoning"],
            reasoning: { supported_efforts: ["low", "high"] },
          },
        ],
      }),
    );
    await waitFor(() => expect(requests).toHaveLength(1));
    const body = JSON.parse(requests[0]!.body) as {
      reasoning?: { effort?: string };
      tools?: unknown[];
    };
    expect(body.reasoning).toEqual({ effort: "low" });
    expect(Array.isArray(body.tools)).toBe(true);
  });
});

describe("stage 98 fixes: summary before deep research", () => {
  function summaryTextForAfterTokens(afterTokens: number): string {
    const emptyBlock = "<summary_of_earlier_messages>\n\n</summary_of_earlier_messages>";
    return "S".repeat(afterTokens * 4 - 1 - emptyBlock.length);
  }

  function chatForResearchSummary(tokens: number, autoTrigger: boolean): ChatFile {
    const userTokens = Math.floor(tokens / 2);
    const assistantTokens = tokens - userTokens;
    const text = (label: string, count: number) => {
      const prefix = `${label} `;
      return `${prefix}${"x".repeat(count * 4 - prefix.length)}`;
    };
    const receipt = (id: string, inputTokens: number): Receipt => ({
      id,
      provider: "anthropic",
      model: "claude-sonnet-5-5",
      startedAt: NOW,
      finishedAt: NOW,
      request: { url: "https://api.anthropic.com/v1/messages", headers: {}, body: "{}" },
      response: { status: 200, stopReason: "end_turn" },
      usage: { inputTokens, outputTokens: 20 },
    });
    return {
      ...emptyChat(),
      id: "chat-research-summary",
      title: "SummaryResearch",
      threads: [{ ...emptyChat().threads[0]!, head: "m-6", model: SONNET }],
      messages: [
        { id: "m-1", parentId: null, role: "user", text: text("Question 1", userTokens), createdAt: NOW },
        {
          id: "m-2",
          parentId: "m-1",
          role: "assistant",
          text: text("Reply 1", assistantTokens),
          createdAt: NOW,
          receiptId: "r-1",
        },
        { id: "m-3", parentId: "m-2", role: "user", text: "Question 2", createdAt: NOW },
        {
          id: "m-4",
          parentId: "m-3",
          role: "assistant",
          text: "Reply 2",
          createdAt: NOW,
          receiptId: "r-2",
        },
        { id: "m-5", parentId: "m-4", role: "user", text: "Question 3", createdAt: NOW },
        {
          id: "m-6",
          parentId: "m-5",
          role: "assistant",
          text: "Reply 3",
          createdAt: NOW,
          receiptId: "r-3",
        },
      ],
      receipts: {
        "r-1": receipt("r-1", 100),
        "r-2": receipt("r-2", 120),
        "r-3": receipt("r-3", autoTrigger ? 850_000 : 150),
      },
    };
  }

  it.each([
    ["one token shorter", 999, true],
    ["the same size", 1000, false],
    ["longer", 1001, false],
  ])("before deep research handles a summary %s", async (_name, afterTokens, used) => {
    mem.seedFile(
      "Chats/SummaryResearch.grapple.json",
      JSON.stringify(chatForResearchSummary(1000, true)),
    );
    const requests: SendRequest[] = [];
    const send = researchSend({
      requests,
      summaryText: summaryTextForAfterTokens(afterTokens),
    });
    renderApp(makeDeps({ send }));
    await openChatFromHome("Chats", "SummaryResearch");
    await waitFor(() => expect(document.querySelector("button.rd-research-toggle")).toBeTruthy());
    fireEvent.click(document.querySelector("button.rd-research-toggle") as HTMLButtonElement);
    await sendFromComposer("Should we research?");
    await screen.findByTestId("research-plan");
    expect(requests.length).toBeGreaterThanOrEqual(2);
    const summaryBody = JSON.parse(requests[0]!.body) as { system: string };
    expect(summaryBody.system.endsWith("Use at most 350 words.")).toBe(true);
    const planRequest = requests
      .map((request) => ({ request, body: JSON.parse(request.body) as { system?: string; messages: unknown } }))
      .find((item) => item.body.system === RESEARCH_PLAN_SYSTEM_TEXT);
    expect(planRequest).toBeDefined();
    const planMessages = JSON.stringify(planRequest?.body.messages);
    expect(planMessages).toContain("Should we research?");
    if (used) {
      expect(planMessages).toContain("summary_of_earlier_messages");
      expect(planMessages).not.toContain("Question 1");
    } else {
      expect(planMessages).not.toContain("summary_of_earlier_messages");
      expect(planMessages).toContain("Question 1");
    }
    await waitFor(() => {
      const saved = savedChat();
      if (used) {
        expect(saved.summaries).toHaveLength(1);
        expect(saved.summaries?.[0]?.beforeTokens).toBe(1000);
        expect(saved.summaries?.[0]?.afterTokens).toBe(afterTokens);
      } else {
        expect(saved.summaries ?? []).toHaveLength(0);
        expect(Object.values(saved.receipts).some((receipt) => receipt.summary === true)).toBe(
          true,
        );
      }
    });
  });

  it("sends the same plan bytes as research with no summary after a refused summary", async () => {
    mem.seedFile(
      "Chats/SummaryResearch.grapple.json",
      JSON.stringify(chatForResearchSummary(1000, true)),
    );
    const requests: SendRequest[] = [];
    renderApp(
      makeDeps({
        send: researchSend({ requests, summaryText: summaryTextForAfterTokens(1001) }),
      }),
    );
    await openChatFromHome("Chats", "SummaryResearch");
    await waitFor(() => expect(document.querySelector("button.rd-research-toggle")).toBeTruthy());
    fireEvent.click(document.querySelector("button.rd-research-toggle") as HTMLButtonElement);
    await sendFromComposer("Should we research?");
    await screen.findByTestId("research-plan");
    const planRequest = requests.find((request) => {
      const body = JSON.parse(request.body) as { system?: string };
      return body.system === RESEARCH_PLAN_SYSTEM_TEXT;
    });
    expect(planRequest).toBeDefined();
    const refusedPlanBody = planRequest!.body;

    cleanup();
    resetChatStore();
    resetPrefsForTests();
    hydratePrefs({});
    clearChatFactsCache();
    clearThreadSummaryCache();
    mem = new MemoryLibrary();
    mem.seedFolder("Chats");
    mem.desktopText = JSON.stringify({ version: 1, pins: [], boxes: [] });
    mem.seedFile(
      "Chats/SummaryResearch.grapple.json",
      JSON.stringify(chatForResearchSummary(1000, false)),
    );
    const plainRequests: SendRequest[] = [];
    renderApp(makeDeps({ send: researchSend({ requests: plainRequests }) }));
    await openChatFromHome("Chats", "SummaryResearch");
    await waitFor(() => expect(document.querySelector("button.rd-research-toggle")).toBeTruthy());
    fireEvent.click(document.querySelector("button.rd-research-toggle") as HTMLButtonElement);
    await sendFromComposer("Should we research?");
    await screen.findByTestId("research-plan");
    expect(plainRequests[0]?.body).toBe(refusedPlanBody);
  });
});

describe("stage 92 fixes: ExportSheet", () => {
  it("builds once per change and tries again after an error when a switch changes", async () => {
    const engine = await import("./export/engine");
    const spy = vi.spyOn(engine, "buildExportPage");
    const chat: ChatFile = {
      ...emptyChat(),
      title: "Export",
      threads: [
        {
          ...emptyChat().threads[0]!,
          head: "a1",
        },
      ],
      messages: [
        { id: "u1", parentId: null, role: "user", text: "Hi", createdAt: NOW },
        { id: "a1", parentId: "u1", role: "assistant", text: "Hello", createdAt: NOW },
      ],
    };
    spy.mockImplementationOnce(() => {
      throw new Error("boom");
    });
    render(<ExportSheet chat={chat} onClose={() => {}} />);
    await waitFor(() => expect(screen.getByText("Grapple couldn't build this page.")).toBeTruthy());
    expect(spy).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("switch", { name: "Receipts" }));
    await waitFor(() => expect(spy.mock.calls.length).toBeGreaterThanOrEqual(2));
    await waitFor(() => expect(screen.queryByText("Grapple couldn't build this page.")).toBeNull());
  });
});
