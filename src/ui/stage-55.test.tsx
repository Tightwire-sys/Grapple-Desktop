// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { base64ToBytes, bytesToBase64 } from "../core/images";
import { streamingAnthropicSend, TEST_LAST_MODEL, TEST_REPLY } from "./test-utils/fake-anthropic";
import App from "./App";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import type { SendEvent, SendRequest } from "../core/providers/send-events";
import { TOOL_CATALOG_WAIT_MS } from "../core/config";
import type { OllamaShowInfo } from "../core/effort";
import ReceiptPanel from "./ReceiptPanel";
import type { ReceiptHelperLine } from "./ReceiptPanel";
import Settings from "./Settings";
import { AssistantMessage } from "./workspace/ChatPanel";
import type { Message, ModelRef, Receipt, ToolCallView, ToolRoundView } from "../core/types";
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
import { flushPrefs, prefsSnapshot, resetPrefsForTests } from "./prefs";
import { composerInput, pressInComposer, typeInComposer } from "./test-utils/composer";
import { MemoryLibrary } from "./test-utils/memory-library";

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

const NOW = "2026-12-16T10:00:00.000Z";
const CHAT_PATH = "Chats/Chat.grapple.json";
const HAIKU: ModelRef = { provider: "anthropic", id: "claude-haiku-5-5" };
const OPUS: ModelRef = { provider: "anthropic", id: "claude-opus-5-5" };
const OPENROUTER_FIXTURE = JSON.stringify({
  data: [
    {
      id: "acme/tools",
      name: "Acme: Tools",
      pricing: { prompt: "0.000001", completion: "0.000002" },
      architecture: { input_modalities: ["text"] },
      supported_parameters: ["tools", "temperature"],
    },
    {
      id: "acme/plain",
      name: "Acme: Plain",
      pricing: { prompt: "0.000001", completion: "0.000002" },
      architecture: { input_modalities: ["text"] },
      supported_parameters: ["temperature"],
    },
  ],
});
const encoder = new TextEncoder();
const OPENROUTER_STREAM = readFileSync(
  `${process.cwd()}/tests/fixtures/openrouter/stream-text.sse`,
  "utf8",
);
const OLLAMA_STREAM = readFileSync(
  `${process.cwd()}/tests/fixtures/ollama/stream-text.ndjson`,
  "utf8",
);

let mem: MemoryLibrary;
let settingsStore = "";
const undoStore = new Map<string, string>();

function anthropicReceipt(
  id: string,
  model: string,
  extra: Partial<Receipt> = {},
): Receipt {
  return {
    id,
    provider: "anthropic",
    model,
    startedAt: NOW,
    finishedAt: NOW,
    request: {
      url: "https://api.anthropic.com/v1/messages",
      headers: { "content-type": "application/json" },
      body: "{}",
    },
    response: { status: 200, stopReason: "end_turn" },
    usage: { inputTokens: 100_000, outputTokens: 0 },
    ...extra,
  };
}

function helperChatText(): string {
  const mainReceipt: Receipt = anthropicReceipt("r-main", "claude-opus-5-5", {
    threadId: "main",
  });
  const helperReceipt: Receipt = anthropicReceipt("r-h", "claude-haiku-5-5", {
    threadId: "helper-1",
    route: { reason: "default" },
  });
  return JSON.stringify(
    {
      grapple: 2,
      id: "chat-helper",
      title: "Chat",
      createdAt: NOW,
      updatedAt: NOW,
      tools: { files: true },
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
        {
          id: "helper-1",
          name: "Read Target's return policy",
          head: "h2",
          forkedFrom: null,
          model: HAIKU,
          createdAt: NOW,
          updatedAt: NOW,
          helperOf: { threadId: "main", messageId: "a1" },
        },
      ],
      messages: [
        {
          id: "u1",
          parentId: null,
          role: "user",
          text: "Compare return policies",
          createdAt: NOW,
        },
        {
          id: "a1",
          parentId: "u1",
          role: "assistant",
          text: "Here are the policies.",
          createdAt: NOW,
          receiptId: "r-main",
          rounds: [
            {
              text: "",
              calls: [
                {
                  id: "call-1",
                  name: "delegate",
                  input: { task: "Read Target's return policy" },
                  result: { content: "90 days", isError: false },
                  state: "done",
                  helper: {
                    threadId: "helper-1",
                    model: HAIKU,
                    route: { reason: "default" },
                    state: "done",
                    steps: 2,
                  },
                },
              ],
            },
          ],
        },
        {
          id: "h1",
          parentId: null,
          role: "user",
          text: "Read Target's return policy",
          createdAt: NOW,
        },
        {
          id: "h2",
          parentId: "h1",
          role: "assistant",
          text: "90 days",
          createdAt: NOW,
          receiptId: "r-h",
        },
      ],
      receipts: { "r-main": mainReceipt, "r-h": helperReceipt },
    },
    null,
    2,
  );
}

function makeDeps(overrides: Partial<ReplyDeps> = {}): ReplyDeps {
  let next = 0;
  let tick = 0;
  const base = Date.parse(NOW);
  return {
    now: () => new Date(base + tick++ * 1000).toISOString(),
    sleep: async () => {},
    newId: () => `id-${++next}`,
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

function renderStrictApp(deps: ReplyDeps = makeDeps()) {
  return render(
    <StrictMode>
      <ReplyDepsProvider deps={deps}>
        <App />
      </ReplyDepsProvider>
    </StrictMode>,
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

function helperCard(): HTMLElement {
  const card = screen.getByTestId("helper-settings");
  return card;
}

function helperModelRow(card: HTMLElement, label: string): HTMLElement | undefined {
  return [...card.querySelectorAll<HTMLElement>(".rd-set")].find(
    (row) => row.querySelector(".rd-tx b")?.textContent === label,
  );
}

function helperModelsFromPrefs(): ModelRef[] {
  const raw = prefsSnapshot()["grapple.helpers.v1"];
  if (raw === undefined) return [];
  return (JSON.parse(raw) as { models: ModelRef[] }).models;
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
  vi.mocked(libraryPutBytes).mockImplementation(async () => {});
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
  vi.useRealTimers();
  resetPrefsForTests();
  clearModelCache();
  vi.clearAllMocks();
});

describe("stage 55 UI: helper rows in the steps box", () => {
  function helperCall(
    id: string,
    task: string,
    extra: Partial<ToolCallView> = {},
  ): ToolCallView {
    return {
      id,
      name: "delegate",
      input: { task },
      result: { content: "answer", isError: false },
      state: "done",
      helper: {
        threadId: `helper-${id}`,
        model: HAIKU,
        route: { reason: "default" },
        state: "running",
        steps: 3,
        lastVerb: "searching",
      },
      ...extra,
    };
  }

  function helperReply(rounds: ToolRoundView[], extra: Partial<Message> = {}): Message {
    return {
      id: "a1",
      role: "assistant",
      text: "Done.",
      createdAt: NOW,
      rounds: rounds as Message["rounds"],
      ...extra,
    };
  }

  it("shows Sent helpers, running state text, model chip and route title, and opens on click", () => {
    const onOpenHelper = vi.fn();
    const message = helperReply([
      {
        text: "",
        calls: [
          helperCall("1", "Read Target's return policy\nwith more detail"),
          helperCall("2", "Read Costco's return policy", {
            helper: {
              threadId: "helper-2",
              model: { provider: "deepseek", id: "deepseek-flash" },
              route: { reason: "asked" },
              state: "running",
              steps: 1,
              lastVerb: "searching",
            },
          }),
        ],
      },
    ]);
    const { container } = render(
      <AssistantMessage
        message={message}
        receipt={undefined}
        streaming={true}
        onSelect={() => {}}
        onOpenSettings={() => {}}
        onOpenHelper={onOpenHelper}
      />,
    );
    const head = container.querySelector<HTMLButtonElement>(".rd-steps-head")!;
    expect(head.textContent).toContain("Sent helpers");
    expect(head.querySelector(".rd-steps-n")?.textContent).toBe("2 helpers");
    const rows = [...container.querySelectorAll<HTMLButtonElement>(".rd-step--helper")];
    expect(rows).toHaveLength(2);
    expect(rows[0]?.dataset.state).toBe("running");
    expect(rows[0]?.querySelector(".rd-step-ico")).toBeTruthy();
    expect(rows[0]?.querySelector(".rd-step-verb")?.textContent).toBe("helper");
    expect(rows[0]?.querySelector(".rd-step-name")?.textContent).toBe(
      "Read Target's return policy",
    );
    expect(rows[0]?.querySelector(".rd-helper-model")?.textContent).toBe("Claude Haiku 5.5");
    expect(rows[0]?.querySelector(".rd-helper-model")?.getAttribute("title")).toBe(
      "Your default helper model.",
    );
    expect(rows[0]?.querySelector(".rd-step-state")?.textContent).toBe("3 steps · searching");
    expect(rows[1]?.querySelector(".rd-helper-model")?.textContent).toBe("DeepSeek Flash");
    expect(rows[1]?.querySelector(".rd-helper-model")?.getAttribute("title")).toBe(
      "The main model asked for this one.",
    );
    expect(rows[1]?.querySelector(".rd-step-state")?.textContent).toBe("1 step · searching");
    fireEvent.click(rows[0]!);
    expect(onOpenHelper).toHaveBeenCalledWith("helper-1");
  });

  it("shows done, stopped and failed states", () => {
    const message = helperReply([
      {
        text: "",
        calls: [
          helperCall("1", "Done task", {
            helper: {
              threadId: "helper-1",
              model: HAIKU,
              route: { reason: "default" },
              state: "done",
              steps: 4,
            },
          }),
          helperCall("2", "Stopped task", {
            helper: {
              threadId: "helper-2",
              model: HAIKU,
              route: { reason: "chat-model" },
              state: "stopped",
              steps: 1,
            },
          }),
          helperCall("3", "Failed task", {
            state: "error",
            result: { content: "status: error\ncode: HELPER_FAILED\nreason: boom", isError: true },
            helper: {
              threadId: "helper-3",
              model: HAIKU,
              route: { reason: "asked-unavailable", asked: "x" },
              state: "error",
              steps: 2,
            },
          }),
        ],
      },
    ]);
    const { container } = render(
      <AssistantMessage
        message={message}
        receipt={undefined}
        streaming={false}
        onSelect={() => {}}
        onOpenSettings={() => {}}
      />,
    );
    const head = container.querySelector<HTMLButtonElement>(".rd-steps-head")!;
    fireEvent.click(head);
    const rows = [...container.querySelectorAll<HTMLButtonElement>(".rd-step--helper")];
    expect(rows.map((row) => row.dataset.state)).toEqual(["done", "stopped", "error"]);
    expect(rows.map((row) => row.querySelector(".rd-step-state")?.textContent)).toEqual([
      "done, 4 steps",
      "stopped",
      "failed",
    ]);
    expect(rows[2]?.querySelector(".rd-helper-model")?.getAttribute("title")).toBe(
      "The main model asked for x, which isn't in your helper models, so your default was used.",
    );
  });
});

describe("stage 55 UI: receipt helpers and route", () => {
  const parent = anthropicReceipt("r-main", "claude-opus-5-5");
  const helperA = anthropicReceipt("r-a", "claude-haiku-5-5", {
    threadId: "helper-a",
    route: { reason: "default" },
  });
  const helperB = anthropicReceipt("r-b", "claude-haiku-5-5", {
    threadId: "helper-b",
    route: { reason: "asked" },
  });
  const helperC = anthropicReceipt("r-c", "claude-haiku-5-5", {
    threadId: "helper-c",
    route: { reason: "default" },
  });
  const lines: ReceiptHelperLine[] = [
    {
      threadId: "helper-a",
      receiptId: "r-a",
      model: HAIKU,
      steps: 2,
      receipt: helperA,
    },
    {
      threadId: "helper-b",
      receiptId: "r-b",
      model: HAIKU,
      steps: 4,
      receipt: helperB,
    },
    {
      threadId: "helper-c",
      receiptId: "r-c",
      model: HAIKU,
      steps: 1,
      receipt: helperC,
    },
  ];

  it("lists helpers after the call list, totals them in, and opens a helper receipt on click", () => {
    const onOpenHelperReceipt = vi.fn();
    const { container } = render(
      <ReceiptPanel
        receipt={parent}
        helpers={lines}
        onOpenHelperReceipt={onOpenHelperReceipt}
      />,
    );
    const block = container.querySelector<HTMLElement>('[data-testid="receipt-helpers"]')!;
    expect(block.textContent).toContain("Helpers");
    expect(block.querySelector("small")?.textContent).toBe("3");
    expect(block.textContent).toContain("3.00¢");
    expect(container.querySelector('[data-testid="cost-amount"]')?.textContent).toBe("43.00¢");
    const rows = [...container.querySelectorAll<HTMLElement>('[data-testid="receipt-helper"]')];
    expect(rows).toHaveLength(3);
    expect(rows.map((row) => row.tagName)).toEqual(["DIV", "DIV", "DIV"]);
    expect(rows.every((row) => row.classList.contains("t-line"))).toBe(true);
    const buttons = rows.map((row) => row.querySelector<HTMLButtonElement>("button.t-num")!);
    expect(buttons.map((button) => button.textContent)).toEqual([
      "Helper 1",
      "Helper 2",
      "Helper 3",
    ]);
    expect(buttons.every((button) => button.getAttribute("title") === "Open this helper's receipt")).toBe(
      true,
    );
    expect(rows[0]?.querySelector("small")?.textContent).toBe("Claude Haiku 5.5 · 2 steps");
    expect(rows[1]?.querySelector("small")?.textContent).toBe("Claude Haiku 5.5 · 4 steps");
    expect(rows[2]?.querySelector("small")?.textContent).toBe("Claude Haiku 5.5 · 1 step");
    expect(rows[0]?.textContent).toContain("1.00¢");
    expect(container.textContent).not.toContain("Read Target's return policy");
    expect(container.textContent).not.toContain("Read Costco's return policy");
    expect(container.textContent).not.toContain("Read Walmart's return policy");
    fireEvent.click(buttons[0]!);
    expect(onOpenHelperReceipt).toHaveBeenCalledWith(lines[0]);
    onOpenHelperReceipt.mockClear();
    fireEvent.click(buttons[1]!);
    expect(onOpenHelperReceipt).toHaveBeenCalledWith(lines[1]);
  });

  it("shows the model-chosen route line on each helper receipt", () => {
    const texts: Array<[Receipt["route"], string]> = [
      [{ reason: "asked" }, "The main model asked for this one."],
      [{ reason: "default" }, "Your default helper model."],
      [{ reason: "chat-model" }, "Same as this chat. Add helper models in Settings."],
      [
        { reason: "asked-unavailable", asked: "deepseek-flash" },
        "The main model asked for deepseek-flash, which isn't in your helper models, so your default was used.",
      ],
    ];
    for (const [route, expected] of texts) {
      const { container } = render(
        <ReceiptPanel
          receipt={anthropicReceipt("r-route", "claude-haiku-5-5", {
            threadId: "helper-1",
            ...(route === undefined ? {} : { route }),
          })}
        />,
      );
      const line = container.querySelector<HTMLElement>('[data-testid="receipt-route"]')!;
      expect(line.textContent).toContain("Model chosen");
      expect(line.textContent).toContain(expected);
      cleanup();
    }
  });
});

describe("stage 55 UI: app shell helper thread", () => {
  it("shows helper rows, helper receipt, banner, hidden composer and back button", async () => {
    mem.seedFile(CHAT_PATH, helperChatText());
    renderApp();
    await openChatFromHome("Chats", "Chat");

    await waitFor(() => expect(document.querySelector(".rd-steps-head")).toBeTruthy());
    expect(screen.getByTestId("receipt-helpers").textContent).toContain("Helpers");
    expect(screen.getByTestId("receipt-helpers").textContent).toContain("1.00¢");
    expect(screen.getByTestId("cost-amount").textContent).toBe("41.00¢");

    const stepsHead = document.querySelector<HTMLButtonElement>(".rd-steps-head")!;
    fireEvent.click(stepsHead);
    const row = document.querySelector<HTMLButtonElement>(".rd-step--helper")!;
    expect(row).toBeTruthy();
    expect(row.querySelector(".rd-step-state")?.textContent).toBe("done, 2 steps");
    expect(row.querySelector(".rd-helper-model")?.getAttribute("title")).toBe(
      "Your default helper model.",
    );
    fireEvent.click(row);

    await waitFor(() => expect(document.querySelector(".rd-helper-banner")).toBeTruthy());
    const banner = document.querySelector<HTMLElement>(".rd-helper-banner")!;
    expect(banner.querySelector(".rd-helper-banner-title")?.textContent).toBe(
      'Helper for "Compare return policies"',
    );
    expect(banner.querySelector(".rd-helper-banner-text")?.textContent).toBe(
      "It could look, search and read, but not change anything. Only its last message went back to the main reply.",
    );
    expect(banner.querySelector(".rd-helper-model")?.textContent).toBe("Claude Haiku 5.5");
    expect(banner.querySelector(".rd-helper-model")?.getAttribute("title")).toBe(
      "Your default helper model.",
    );
    expect(screen.queryByRole("button", { name: "Throw" })).toBeNull();
    expect(screen.getByRole("button", { name: "Back to the main reply" })).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByTestId("receipt-route").textContent).toContain(
        "Your default helper model.",
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: "Back to the main reply" }));
    await waitFor(() => expect(document.querySelector(".rd-helper-banner")).toBeNull());
    expect(screen.queryByRole("button", { name: "Back to the main reply" })).toBeNull();
    await waitFor(() => expect(document.querySelector(".rd-chat-foot .t-composer")).toBeTruthy());

    fireEvent.click(
      document.querySelector<HTMLButtonElement>('[data-testid="receipt-helper"] button.t-num')!,
    );
    await waitFor(() => expect(document.querySelector(".rd-helper-banner")).toBeTruthy());
    await waitFor(() =>
      expect(screen.getByTestId("receipt-route").textContent).toContain(
        "Your default helper model.",
      ),
    );
  });
});

function helperIconChatText(): string {
  const chat = JSON.parse(helperChatText()) as {
    threads: Array<Record<string, unknown>>;
    messages: Array<Record<string, unknown>>;
  };
  chat.threads.push({
    id: "side-1",
    name: "Side question",
    head: "s1",
    forkedFrom: "a1",
    model: OPUS,
    createdAt: NOW,
    updatedAt: NOW,
  });
  chat.messages.push({
    id: "s1",
    parentId: "a1",
    role: "user",
    text: "Side question",
    createdAt: NOW,
  });
  return JSON.stringify(chat, null, 2);
}

describe("stage 55 fix 4: helper icon", () => {
  it("shows helper-16 on the reply row and banner, branch-16 on a side thread, and no helper sidebar row", async () => {
    mem.seedFile(CHAT_PATH, helperIconChatText());
    renderApp();
    await openChatFromHome("Chats", "Chat");
    await waitFor(() => expect(document.querySelector(".rd-row--thread")).toBeTruthy());

    const threadRows = [...document.querySelectorAll<HTMLElement>(".rd-row--thread")];
    expect(threadRows).toHaveLength(1);
    const sideRow = threadRows[0]!;
    expect(sideRow.querySelector(".rd-row-name")?.textContent).toBe("Side question");
    expect(sideRow.querySelector('svg[data-icon="branch-16"]')).toBeTruthy();
    expect(sideRow.querySelector('svg[data-icon="helper-16"]')).toBeNull();
    expect(
      [...document.querySelectorAll<HTMLElement>(".rd-row--thread")].some(
        (row) =>
          row.querySelector(".rd-row-name")?.textContent === "Read Target's return policy",
      ),
    ).toBe(false);
    expect(document.querySelector(".rd-thread-tag")).toBeNull();

    const stepsHead = await waitFor(() => {
      const found = document.querySelector<HTMLButtonElement>(".rd-steps-head");
      if (!found) throw new Error("No steps head");
      return found;
    });
    fireEvent.click(stepsHead);
    const replyRow = document.querySelector<HTMLElement>(".rd-step--helper")!;
    expect(replyRow.querySelector('svg[data-icon="helper-16"]')).toBeTruthy();
    expect(replyRow.querySelector('svg[data-icon="branch-16"]')).toBeNull();

    fireEvent.click(replyRow);
    await waitFor(() => expect(document.querySelector(".rd-helper-banner")).toBeTruthy());
    const banner = document.querySelector<HTMLElement>(".rd-helper-banner")!;
    expect(banner.querySelector('svg[data-icon="helper-16"]')).toBeTruthy();
    expect(banner.querySelector('svg[data-icon="branch-16"]')).toBeNull();
  });
});

describe("stage 55 fix 5: helper threads leave the sidebar", () => {
  function helperListChatText(title: string, id: string): string {
    const chat = JSON.parse(helperIconChatText()) as {
      id: string;
      title: string;
      threads: Array<Record<string, unknown>>;
      messages: Array<Record<string, unknown>>;
      receipts: Record<string, Record<string, unknown>>;
    };
    chat.id = id;
    chat.title = title;
    chat.threads.push({
      id: "helper-2",
      name: "Read Costco's return policy",
      head: "h4",
      forkedFrom: null,
      model: HAIKU,
      createdAt: NOW,
      updatedAt: NOW,
      helperOf: { threadId: "main", messageId: "a1" },
    });
    const baseReceipt = chat.receipts["r-h"]!;
    chat.receipts["r-h2"] = { ...baseReceipt, id: "r-h2", threadId: "helper-2" };
    chat.messages.push(
      {
        id: "h3",
        parentId: null,
        role: "user",
        text: "Read Costco's return policy",
        createdAt: NOW,
      },
      {
        id: "h4",
        parentId: "h3",
        role: "assistant",
        text: "60 days",
        createdAt: NOW,
        receiptId: "r-h2",
      },
    );
    const parentReply = chat.messages.find((message) => message.id === "a1") as {
      rounds: Array<{ text: string; calls: Array<Record<string, unknown>> }>;
    };
    const firstCall = parentReply.rounds[0]!.calls[0]!;
    parentReply.rounds[0]!.calls.push({
      ...firstCall,
      id: "call-2",
      input: { task: "Read Costco's return policy" },
      helper: {
        ...(firstCall.helper as Record<string, unknown>),
        threadId: "helper-2",
        steps: 3,
      },
    });
    return JSON.stringify(chat, null, 2);
  }

  it("shows only the side thread, counts one, keeps thread lists helper-free, and opens a helper from its reply row", async () => {
    mem.seedFile(CHAT_PATH, helperListChatText("Chat", "chat-list"));
    mem.seedFile("Chats/Other.grapple.json", helperListChatText("Other", "chat-list-other"));
    renderApp();
    await openChatFromHome("Chats", "Chat");
    await waitFor(() => expect(document.querySelector(".rd-row--thread")).toBeTruthy());

    const threadRows = [...document.querySelectorAll<HTMLElement>(".rd-row--thread")];
    expect(threadRows.map((row) => row.querySelector(".rd-row-name")?.textContent)).toEqual([
      "Side question",
    ]);
    const treeText = document.querySelector(".rd-dir")?.textContent ?? "";
    expect(treeText).not.toContain("Read Target's return policy");
    expect(treeText).not.toContain("Read Costco's return policy");
    expect(document.querySelector(".rd-thread-tag")).toBeNull();

    const treeRows = [...document.querySelectorAll<HTMLElement>(".rd-dir .rd-row")];
    const otherRow = treeRows.find(
      (row) => row.querySelector(".rd-row-name")?.textContent === "Other",
    )!;
    expect(otherRow.querySelector(".rd-row-threads")?.textContent).toBe("1");
    const chatRow = treeRows.find(
      (row) => row.querySelector(".rd-row-name")?.textContent === "Chat",
    )!;
    expect(chatRow.getAttribute("aria-selected")).toBe("true");

    const stepsHead = document.querySelector<HTMLButtonElement>(".rd-steps-head")!;
    fireEvent.click(stepsHead);
    const helperRows = [...document.querySelectorAll<HTMLButtonElement>(".rd-step--helper")];
    expect(helperRows).toHaveLength(2);
    fireEvent.click(helperRows[0]!);
    await waitFor(() => expect(document.querySelector(".rd-helper-banner")).toBeTruthy());
    expect(document.querySelector('.rd-row--thread[aria-selected="true"]')).toBeNull();
    expect(chatRow.getAttribute("aria-selected")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Back to the main reply" }));
    await waitFor(() => expect(document.querySelector(".rd-helper-banner")).toBeNull());
    expect(chatRow.getAttribute("aria-selected")).toBe("true");
  });
});

describe("stage 55 UI: Settings Helpers card", () => {
  it("shows the empty state and saves the helpers switch", async () => {
    render(<Settings version="0.1.0" />);
    const toggle = screen.getByRole("switch", { name: "Let the model use helpers" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("false"));
    expect(JSON.parse(prefsSnapshot()["grapple.helpers.v1"]!)).toEqual({
      on: false,
      models: [],
    });
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
    expect(JSON.parse(prefsSnapshot()["grapple.helpers.v1"]!)).toEqual({
      on: true,
      models: [],
    });
    await flushPrefs();

    fireEvent.click(screen.getByRole("button", { name: "Models and keys" }));
    const card = helperCard();
    expect(
      within(card).getByText("Helpers use these in order. With none, they use the chat's model."),
    ).toBeTruthy();
  });

  it("adds models with no duplicates, moves one up, removes them and restores the empty state", async () => {
    vi.mocked(keyStatus).mockImplementation(async (provider: string) =>
      provider === "anthropic" || provider === "deepseek",
    );
    render(<Settings version="0.1.0" />);
    fireEvent.click(screen.getByRole("button", { name: "Models and keys" }));
    const card = helperCard();

    fireEvent.click(within(card).getByRole("button", { name: "Add model" }));
    const claudeGroup = await screen.findByRole("group", { name: "Claude, direct" });
    const haikuOption = await within(claudeGroup).findByRole("option", {
      name: /Claude Haiku 5.5/,
    });
    fireEvent.click(haikuOption);
    await waitFor(() => expect(helperModelRow(card, "Claude Haiku 5.5")).toBeTruthy());
    expect(helperModelsFromPrefs()).toEqual([HAIKU]);
    expect(helperModelRow(card, "Claude Haiku 5.5")?.textContent).toContain("Default");

    fireEvent.click(within(card).getByRole("button", { name: "Add model" }));
    const deepseekGroup = await screen.findByRole("group", { name: "DeepSeek" });
    fireEvent.click(
      await within(deepseekGroup).findByRole("option", { name: /DeepSeek Flash/ }),
    );
    await waitFor(() => expect(helperModelRow(card, "DeepSeek Flash")).toBeTruthy());
    expect(helperModelsFromPrefs()).toEqual([HAIKU, { provider: "deepseek", id: "deepseek-flash" }]);
    expect(helperModelRow(card, "DeepSeek Flash")?.textContent).not.toContain("Default");

    fireEvent.click(within(card).getByRole("button", { name: "Add model" }));
    const claudeAgain = await screen.findByRole("group", { name: "Claude, direct" });
    fireEvent.click(
      await within(claudeAgain).findByRole("option", { name: /Claude Haiku 5.5/ }),
    );
    await waitFor(() =>
      expect(
        [...card.querySelectorAll(".rd-set")].filter((row) =>
          row.textContent?.includes("Claude Haiku 5.5"),
        ),
      ).toHaveLength(1),
    );
    expect(helperModelsFromPrefs()).toHaveLength(2);

    const deepseekRow = helperModelRow(card, "DeepSeek Flash")!;
    expect(helperModelRow(card, "Claude Haiku 5.5")?.textContent).not.toContain("Move up");
    fireEvent.click(within(deepseekRow).getByRole("button", { name: "Move up" }));
    await waitFor(() =>
      expect(helperModelsFromPrefs()).toEqual([
        { provider: "deepseek", id: "deepseek-flash" },
        HAIKU,
      ]),
    );
    expect(helperModelRow(card, "DeepSeek Flash")?.textContent).toContain("Default");

    fireEvent.click(
      within(helperModelRow(card, "DeepSeek Flash")!).getByRole("button", { name: "Remove" }),
    );
    await waitFor(() =>
      expect(helperModelRow(card, "DeepSeek Flash")).toBeUndefined(),
    );
    expect(helperModelsFromPrefs()).toEqual([HAIKU]);
    expect(helperModelRow(card, "Claude Haiku 5.5")?.textContent).toContain("Default");

    fireEvent.click(
      within(helperModelRow(card, "Claude Haiku 5.5")!).getByRole("button", { name: "Remove" }),
    );
    await waitFor(() =>
      expect(
        within(card).getByText("Helpers use these in order. With none, they use the chat's model."),
      ).toBeTruthy(),
    );
    expect(helperModelsFromPrefs()).toEqual([]);
    await flushPrefs();
  });
});

describe("stage 55 fix 1: the tool catalog is ready before sending", () => {
  function simpleChatText(model: ModelRef): string {
    return JSON.stringify(
      {
        grapple: 2,
        id: "chat-tools",
        title: "Chat",
        createdAt: NOW,
        updatedAt: NOW,
        tools: { files: true, web: true },
        threads: [
          {
            id: "main",
            name: "main",
            head: null,
            forkedFrom: null,
            model,
            createdAt: NOW,
            updatedAt: NOW,
          },
        ],
        messages: [],
        receipts: {},
      },
      null,
      2,
    );
  }

  function scriptedSend(stream: string) {
    const bodies: string[] = [];
    const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
      bodies.push(request.body);
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 200, requestId: "req_1" });
      onEvent({ type: "chunk", bytes: encoder.encode(stream) });
      onEvent({ type: "end" });
    };
    return { bodies, send };
  }

  function toolNames(body: string): string[] {
    const parsed = JSON.parse(body) as {
      tools?: Array<{ type?: string; function?: { name?: string } }>;
    };
    return (parsed.tools ?? []).map((tool) => tool.function?.name ?? tool.type ?? "");
  }

  async function sendNow(text: string): Promise<void> {
    if (screen.queryByRole("button", { name: "Formatting" }) === null) {
      fireEvent.focus(composerInput());
    }
    typeInComposer(text);
    await act(async () => {
      pressInComposer("Enter");
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  it("waits for the OpenRouter catalog after mount so the first New tab send has tools, web and delegate", async () => {
    window.localStorage.setItem(
      "grapple.lastModel.v1",
      JSON.stringify({ provider: "openrouter", id: "acme/tools" }),
    );
    vi.mocked(keyStatus).mockImplementation(async (provider) => provider === "openrouter");
    let resolveModels: ((text: string) => void) | null = null;
    const pending = new Promise<string>((resolve) => {
      resolveModels = resolve;
    });
    let calls = 0;
    vi.mocked(openRouterModels).mockImplementation(() => {
      calls += 1;
      return calls === 1 ? Promise.resolve(OPENROUTER_FIXTURE) : pending;
    });
    const { bodies, send } = scriptedSend(OPENROUTER_STREAM);
    renderApp(makeDeps({ send }));
    await waitFor(() => expect(openRouterModels).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    const page = await screen.findByTestId("new-tab-page");
    await waitFor(() =>
      expect(within(page).getByRole("button", { name: /acme\/tools/ })).toBeTruthy(),
    );
    typeInComposer("Launch helpers");
    await act(async () => {
      fireEvent.click(within(page).getByRole("button", { name: "Throw" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(bodies).toHaveLength(0);
    expect(document.querySelector(".rd-status")).toBeTruthy();
    expect(document.querySelector(".rd-status[data-waiting]")).toBeNull();
    await act(async () => {
      resolveModels?.(OPENROUTER_FIXTURE);
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(bodies).toHaveLength(1));
    const names = toolNames(bodies[0]!);
    expect(names).toContain("list_files");
    expect(names).toContain("delegate");
    expect(names).toContain("openrouter:web_search");
  });

  it("waits for Ollama capabilities to load late so the first send still has tools", async () => {
    mem.seedFile(
      CHAT_PATH,
      simpleChatText({ provider: "ollama", id: "qwen3:8b" }),
    );
    let resolveCaps: ((caps: OllamaShowInfo) => void) | null = null;
    const pending = new Promise<OllamaShowInfo>((resolve) => {
      resolveCaps = resolve;
    });
    vi.mocked(ollamaShow).mockReturnValue(pending);
    const { bodies, send } = scriptedSend(OLLAMA_STREAM);
    renderApp(makeDeps({ send }));
    await openChatFromHome("Chats", "Chat");
    await waitFor(() => expect(ollamaShow).toHaveBeenCalledWith("qwen3:8b"));
    await sendNow("Hello");
    expect(bodies).toHaveLength(0);
    expect(document.querySelector(".rd-status")).toBeTruthy();
    expect(document.querySelector(".rd-status[data-waiting]")).toBeNull();
    await act(async () => {
      resolveCaps?.({ capabilities: ["completion", "tools"], thinkLevels: [], thinkDefault: null });
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(bodies).toHaveLength(1));
    const names = toolNames(bodies[0]!);
    expect(names).toContain("list_files");
    expect(names).toContain("delegate");
  });

  it("sends without tools after TOOL_CATALOG_WAIT_MS when the catalog never loads", async () => {
    mem.seedFile(
      CHAT_PATH,
      simpleChatText({ provider: "openrouter", id: "acme/tools" }),
    );
    vi.mocked(openRouterModels).mockReturnValue(new Promise<string>(() => {}));
    const { bodies, send } = scriptedSend(OPENROUTER_STREAM);
    renderApp(makeDeps({ send }));
    await openChatFromHome("Chats", "Chat");
    if (screen.queryByRole("button", { name: "Formatting" }) === null) {
      fireEvent.focus(composerInput());
    }
    typeInComposer("Hello");
    vi.useFakeTimers();
    await act(async () => {
      pressInComposer("Enter");
      for (let i = 0; i < 100; i += 1) await Promise.resolve();
    });
    expect(bodies).toHaveLength(0);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(TOOL_CATALOG_WAIT_MS);
      for (let i = 0; i < 100; i += 1) await Promise.resolve();
    });
    expect(bodies).toHaveLength(1);
    expect(toolNames(bodies[0]!)).toEqual([]);
  });
});

describe("stage 55 fix 2: Add model picker above the Settings sheet", () => {
  it("keeps the sheet-scrim popover rule in readout.css", () => {
    const css = readFileSync(`${process.cwd()}/src/ui/styles/readout.css`, "utf8");
    expect(css).toContain(
      "body:has(.rd-sheet-scrim:not([hidden])) .t-popover-positioner { z-index: 60; }",
    );
  });
});

describe("stage 55 fix 3: preparing state and StrictMode", () => {
  function simpleChatText(model: ModelRef): string {
    return JSON.stringify(
      {
        grapple: 2,
        id: "chat-tools",
        title: "Chat",
        createdAt: NOW,
        updatedAt: NOW,
        tools: { files: true, web: true },
        threads: [
          {
            id: "main",
            name: "main",
            head: null,
            forkedFrom: null,
            model,
            createdAt: NOW,
            updatedAt: NOW,
          },
        ],
        messages: [],
        receipts: {},
      },
      null,
      2,
    );
  }

  function scriptedSend(stream: string) {
    const bodies: string[] = [];
    const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
      bodies.push(request.body);
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 200, requestId: "req_1" });
      onEvent({ type: "chunk", bytes: encoder.encode(stream) });
      onEvent({ type: "end" });
    };
    return { bodies, send };
  }

  function toolNames(body: string): string[] {
    const parsed = JSON.parse(body) as {
      tools?: Array<{ type?: string; function?: { name?: string } }>;
    };
    return (parsed.tools ?? []).map((tool) => tool.function?.name ?? tool.type ?? "");
  }

  async function sendNow(text: string): Promise<void> {
    if (screen.queryByRole("button", { name: "Formatting" }) === null) {
      fireEvent.focus(composerInput());
    }
    typeInComposer(text);
    await act(async () => {
      pressInComposer("Enter");
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  it("under StrictMode, a late OpenRouter catalog still sends tools and never shows Allow or Deny below", async () => {
    mem.seedFile(CHAT_PATH, simpleChatText({ provider: "openrouter", id: "acme/tools" }));
    vi.mocked(keyStatus).mockImplementation(async (provider) => provider === "openrouter");
    let resolveModels: ((text: string) => void) | null = null;
    const pending = new Promise<string>((resolve) => {
      resolveModels = resolve;
    });
    vi.mocked(openRouterModels).mockReturnValue(pending);
    const { bodies, send } = scriptedSend(OPENROUTER_STREAM);
    renderStrictApp(makeDeps({ send }));
    await openChatFromHome("Chats", "Chat");
    await waitFor(() => expect(openRouterModels).toHaveBeenCalled());
    await sendNow("Launch helpers");
    expect(bodies).toHaveLength(0);
    expect(document.querySelector(".rd-status")).toBeTruthy();
    expect(document.querySelector(".rd-status[data-waiting]")).toBeNull();
    expect(screen.queryByText("Allow or Deny below")).toBeNull();
    await act(async () => {
      resolveModels?.(OPENROUTER_FIXTURE);
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(bodies).toHaveLength(1));
    const names = toolNames(bodies[0]!);
    expect(names).toContain("list_files");
    expect(names).toContain("delegate");
    expect(names).toContain("openrouter:web_search");
    expect(screen.queryByText("Allow or Deny below")).toBeNull();
    expect(document.querySelector(".rd-status[data-waiting]")).toBeNull();
  });

  it("during the catalog wait shows Grappling and the model chip with no waiting state", async () => {
    mem.seedFile(CHAT_PATH, simpleChatText({ provider: "openrouter", id: "acme/tools" }));
    vi.mocked(keyStatus).mockImplementation(async (provider) => provider === "openrouter");
    let resolveModels: ((text: string) => void) | null = null;
    const pending = new Promise<string>((resolve) => {
      resolveModels = resolve;
    });
    vi.mocked(openRouterModels).mockReturnValue(pending);
    const { bodies, send } = scriptedSend(OPENROUTER_STREAM);
    renderApp(makeDeps({ send }));
    await openChatFromHome("Chats", "Chat");
    await waitFor(() => expect(openRouterModels).toHaveBeenCalled());
    await sendNow("Hello");
    const status = document.querySelector<HTMLElement>(".rd-status");
    expect(status?.textContent).toContain("Grappling");
    expect(status?.getAttribute("data-waiting")).toBeNull();
    expect(screen.getByTestId("model-chip").textContent).toBe("acme/tools");
    expect(screen.queryByText("Allow or Deny below")).toBeNull();
    await act(async () => {
      resolveModels?.(OPENROUTER_FIXTURE);
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(bodies).toHaveLength(1));
  });

  it("Stop during the catalog wait sends no request and clears the status", async () => {
    mem.seedFile(CHAT_PATH, simpleChatText({ provider: "openrouter", id: "acme/tools" }));
    vi.mocked(keyStatus).mockImplementation(async (provider) => provider === "openrouter");
    let resolveModels: ((text: string) => void) | null = null;
    const pending = new Promise<string>((resolve) => {
      resolveModels = resolve;
    });
    vi.mocked(openRouterModels).mockReturnValue(pending);
    const { bodies, send } = scriptedSend(OPENROUTER_STREAM);
    renderApp(makeDeps({ send }));
    await openChatFromHome("Chats", "Chat");
    await waitFor(() => expect(openRouterModels).toHaveBeenCalled());
    await sendNow("Hello");
    expect(document.querySelector(".rd-status")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Stop" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(bodies).toHaveLength(0);
    await waitFor(() => expect(document.querySelector(".rd-status")).toBeNull());
    await act(async () => {
      resolveModels?.(OPENROUTER_FIXTURE);
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(bodies).toHaveLength(0);
  });

  it("the attach-move prompt under StrictMode still completes after Allow", async () => {
    window.localStorage.setItem("grapple.lastModel.v1", TEST_LAST_MODEL);
    vi.mocked(keyStatus).mockImplementation(async (provider) => provider === "anthropic");
    const stashed = new Map<string, string>();
    vi.mocked(attachmentPut).mockImplementation(async (base64: string, ext?: string) => {
      const bytes = base64ToBytes(base64);
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      const resolvedExt = ext ?? "txt";
      stashed.set(`${sha256}.${resolvedExt}`, base64);
      return {
        sha256,
        bytes: bytes.length,
        mediaType: resolvedExt === "txt" ? "text/plain" : "application/octet-stream",
        ext: resolvedExt as "txt",
      };
    });
    vi.mocked(attachmentGet).mockImplementation(async (sha256: string, ext: string) => {
      const found = stashed.get(`${sha256}.${ext}`);
      if (found === undefined) throw { kind: "bad_attachment", message: "That attachment is missing." };
      return found;
    });
    const content = "hello from notes\n";
    const base64 = bytesToBase64(new TextEncoder().encode(content));
    const fake = streamingAnthropicSend();
    renderStrictApp(makeDeps({ send: fake.send }));
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    typeInComposer("Quarterly report");
    vi.mocked(attachmentPick).mockResolvedValueOnce({
      files: [{ name: "notes.txt", base64 }],
      errors: [],
    });
    fireEvent.click(screen.getByRole("button", { name: "Add files" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /From your Mac/ }));
    await waitFor(() => expect(document.querySelector(".rd-attach--file")).toBeTruthy());
    await act(async () => {
      pressInComposer("Enter");
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const card = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(".rd-write");
      if (!found) throw new Error("No move card");
      return found;
    });
    expect(card.textContent).toContain("New folder for this chat");
    await act(async () => {
      fireEvent.click(within(card).getByRole("button", { name: "Allow" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(fake.bodies).toHaveLength(1));
    expect(await screen.findByText(TEST_REPLY)).toBeTruthy();
    await waitFor(() => expect(document.querySelector(".rd-write")).toBeNull());
  });
});
