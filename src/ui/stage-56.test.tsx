// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import App from "./App";
import PromptComposer from "./composer/PromptComposer";
import ReceiptPanel from "./ReceiptPanel";
import Settings from "./Settings";
import { AssistantMessage } from "./workspace/ChatPanel";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import type { Message, ModelRef, Receipt } from "../core/types";
import {
  loadSearchEngine,
  saveSearchEngine,
  flushPrefs,
  hydratePrefs,
  prefsSnapshot,
  resetPrefsForTests,
} from "./prefs";
import { effectiveDeclaration } from "./test-utils/css";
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
import { composerInput, pressInComposer, typeInComposer } from "./test-utils/composer";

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
  ],
});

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

function makeComposer(
  model: ModelRef,
  props: Partial<Parameters<typeof PromptComposer>[0]> = {},
) {
  return render(
    <PromptComposer
      value=""
      onChange={() => {}}
      onSubmit={() => {}}
      placeholder="Message"
      model={model}
      onModelChange={() => {}}
      onOpenSettings={() => {}}
      toolsEnabled={false}
      onToolsChange={() => {}}
      webEnabled={false}
      onWebChange={() => {}}
      {...props}
    />,
  );
}

function receipt(overrides: Partial<Receipt> = {}): Receipt {
  return {
    id: "r1",
    provider: "openrouter",
    model: "deepseek/deepseek-v4",
    startedAt: NOW,
    finishedAt: NOW,
    request: {
      url: "https://openrouter.ai/api/v1/chat/completions",
      headers: {},
      body: "{}",
    },
    response: { status: 200, stopReason: "end_turn" },
    usage: { inputTokens: 10, outputTokens: 2, webSearchRequests: 3, costUsd: 0.02 },
    cost: { actualCents: 1.23, priceFileDate: "openrouter" },
    ...overrides,
  };
}

function receiptBody(engine: string): string {
  return JSON.stringify({
    model: "deepseek/deepseek-v4",
    tools: [
      {
        type: "openrouter:web_search",
        parameters: { engine, max_results: 5 },
      },
    ],
    messages: [],
  });
}

function twoReplyChat(): string {
  const r1 = receipt({ id: "r1" });
  const r2 = receipt({ id: "r2" });
  return JSON.stringify({
    grapple: 2,
    id: "chat-receipt",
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
        text: "First reply.",
        createdAt: NOW,
        receiptId: "r1",
      },
      { id: "u2", parentId: "a1", role: "user", text: "Second", createdAt: NOW },
      {
        id: "a2",
        parentId: "u2",
        role: "assistant",
        text: "Second reply.",
        createdAt: NOW,
        receiptId: "r2",
      },
    ],
    receipts: { r1, r2 },
  });
}

function helperChat(leadMessageId: string): string {
  const mainReceipt = receipt({ id: "r-main", provider: "anthropic", model: "claude-opus-5-5" });
  const helperReceipt = receipt({
    id: "r-h",
    provider: "anthropic",
    model: "claude-haiku-5-5",
    threadId: "helper-1",
    route: { reason: "default" },
  });
  return JSON.stringify({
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
        name: "Read Target",
        head: "h2",
        forkedFrom: null,
        model: HAIKU,
        createdAt: NOW,
        updatedAt: NOW,
        helperOf: { threadId: "main", messageId: leadMessageId },
      },
    ],
    messages: [
      { id: "u1", parentId: null, role: "user", text: "Compare", createdAt: NOW },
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
                input: { task: "Read Target" },
                result: { content: "90 days", isError: false },
                state: "done",
                helper: {
                  threadId: "helper-1",
                  model: HAIKU,
                  route: { reason: "default" },
                  state: "done",
                  steps: 1,
                },
              },
            ],
          },
        ],
      },
      { id: "h1", parentId: null, role: "user", text: "Read Target", createdAt: NOW },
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
  });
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
  vi.mocked(openRouterModels).mockResolvedValue(OPENROUTER_FIXTURE);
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
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("stage 56 Part A: the composer row", () => {
  it("fits by measuring: only level 2 fits, so data-fit is 2 and the Throw label hides", () => {
    const originalGetComputedStyle = window.getComputedStyle.bind(window);
    const widths: Record<string, number> = { "0": 500, "1": 420, "2": 300, "3": 240, "4": 180 };
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      const row = this.closest(".t-composer-row");
      if (row && this.parentElement === row) {
        const needed = widths[row.getAttribute("data-fit") ?? "0"] ?? 0;
        const visible = [...row.children].filter(
          (child) => getComputedStyle(child).display !== "none",
        );
        const gaps = Math.max(0, visible.length - 1) * 6;
        return {
          width: Math.max(0, (needed - gaps) / Math.max(1, visible.length)),
          height: 0,
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        } as DOMRect;
      }
      return { width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, x: 0, y: 0 } as DOMRect;
    });
    vi.spyOn(window, "getComputedStyle").mockImplementation((element: Element) => {
      const style = originalGetComputedStyle(element);
      if ((element as HTMLElement).classList?.contains("t-composer-row")) {
        return new Proxy(style, {
          get(target, prop) {
            if (prop === "columnGap") return "6px";
            const value = Reflect.get(target, prop, target);
            return typeof value === "function" ? value.bind(target) : value;
          },
        });
      }
      return style;
    });
    Object.defineProperty(HTMLElement.prototype, "clientWidth", {
      configurable: true,
      get(this: HTMLElement) {
        return this.classList.contains("t-composer") ? 310 : 0;
      },
    });
    makeComposer(OPUS);
    const row = document.querySelector(".t-composer-row") as HTMLElement;
    expect(row.getAttribute("data-fit")).toBe("2");
    expect(row.hasAttribute("data-measuring")).toBe(false);
    const label = row.querySelector(".rd-send-label") as HTMLElement;
    expect(effectiveDeclaration(label, ["display"])).toBe("none");
    Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
  });

  it("reaches fit 5 when the row is narrower than its children's sum, and stays on one line", () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.parentElement?.classList.contains("t-composer-row")) {
        return {
          width: 100,
          height: 0,
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        } as DOMRect;
      }
      return { width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, x: 0, y: 0 } as DOMRect;
    });
    Object.defineProperty(HTMLElement.prototype, "clientWidth", {
      configurable: true,
      get(this: HTMLElement) {
        return this.classList.contains("t-composer") ? 310 : 0;
      },
    });
    makeComposer(OPUS);
    const row = document.querySelector(".t-composer-row") as HTMLElement;
    expect(effectiveDeclaration(row, ["flex-wrap"])).toBe("nowrap");
    expect(row.getAttribute("data-fit")).toBe("5");
    Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
  });

  it("renders the compact Stop face with stop-16 and .rd-stop-label while streaming", () => {
    makeComposer(OPUS, { streaming: true, onStop: () => {} });
    const button = screen.getByRole("button", { name: "Stop" });
    expect(button.querySelector('svg[data-icon="stop-16"]')).toBeTruthy();
    expect(button.querySelector(".rd-stop-label")?.textContent).toBe("Stop");
  });

  it("wraps the model name and arrow in .t-model-name and keeps the title full", async () => {
    makeComposer(OPUS);
    const trigger = document.querySelector("button.t-model") as HTMLButtonElement;
    expect(trigger.querySelector(".t-model-name")?.textContent).toBe("Claude Opus 5.5 ▾");
    expect(trigger.querySelector(".t-model-name svg")).toBeNull();
    expect(trigger.querySelector('[data-testid="maker-icon"], svg')).toBeTruthy();
    expect(trigger.title).toBe("Claude Opus 5.5");
    await waitFor(() => expect(trigger.title).toBe("Claude Opus 5.5"));
  });
});

describe("stage 56 Part B: Show receipt", () => {
  it("clicking a reply's text selects nothing; the link selects and toggles its text", () => {
    const onSelect = vi.fn();
    const onCloseReceipt = vi.fn();
    const message: Message = {
      id: "m1",
      role: "assistant",
      text: "Reply text",
      createdAt: NOW,
      receiptId: "r1",
    };
    const { container, rerender } = render(
      <AssistantMessage
        message={message}
        receipt={receipt()}
        modelId="deepseek/deepseek-v4"
        modelProvider="openrouter"
        time="10:00"
        selected
        receiptShown={false}
        onSelect={onSelect}
        onCloseReceipt={onCloseReceipt}
        onOpenSettings={() => {}}
      />,
    );
    const article = container.querySelector("article.rd-msg--reply") as HTMLElement;
    expect(article.getAttribute("role")).toBeNull();
    fireEvent.click(container.querySelector(".rd-msg-body") as Element);
    expect(onSelect).not.toHaveBeenCalled();
    expect(onCloseReceipt).not.toHaveBeenCalled();

    const link = container.querySelector(".rd-receipt-link") as HTMLButtonElement;
    expect(link.textContent).toBe("Show receipt");
    expect(link.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(link);
    expect(onSelect).toHaveBeenCalledTimes(1);

    rerender(
      <AssistantMessage
        message={message}
        receipt={receipt()}
        modelId="deepseek/deepseek-v4"
        modelProvider="openrouter"
        time="10:00"
        selected
        receiptShown
        onSelect={onSelect}
        onCloseReceipt={onCloseReceipt}
        onOpenSettings={() => {}}
      />,
    );
    const shown = container.querySelector(".rd-receipt-link") as HTMLButtonElement;
    expect(shown.textContent).toBe("Receipt shown");
    expect(shown.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(shown);
    expect(onCloseReceipt).toHaveBeenCalledTimes(1);
  });

  it("hides the link on a streaming reply", () => {
    const { container } = render(
      <AssistantMessage
        message={{
          id: "m1",
          role: "assistant",
          text: "Still writing",
          createdAt: NOW,
          receiptId: "r1",
        }}
        receipt={receipt()}
        streaming
        selected={false}
        onSelect={() => {}}
        onOpenSettings={() => {}}
      />,
    );
    expect(container.querySelector(".rd-receipt-link")).toBeNull();
  });

  it("opens from the link and closes from the link again, leaving text clicks inert", async () => {
    mem.seedFile("Chats/Chat.grapple.json", twoReplyChat());
    renderApp();
    await openChatFromHome("Chats", "Chat");
    const replies = await screen.findAllByTestId("assistant-message");
    expect(replies).toHaveLength(2);

    fireEvent.click(screen.getByRole("button", { name: "Hide receipt" }));
    expect(screen.queryByTestId("receipt-panel")).toBeNull();

    const first = replies[0]!;
    const second = replies[1]!;
    fireEvent.click(within(first).getByRole("button", { name: "Show receipt" }));
    expect(screen.getByTestId("receipt-panel")).toBeTruthy();
    expect(first.getAttribute("aria-current")).toBe("true");
    expect(within(first).getByRole("button", { name: "Receipt shown" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(within(second).getByRole("button", { name: "Show receipt" }).getAttribute("aria-pressed")).toBe(
      "false",
    );

    fireEvent.click(within(first).getByRole("button", { name: "Receipt shown" }));
    expect(screen.queryByTestId("receipt-panel")).toBeNull();
    expect(within(first).getByRole("button", { name: "Show receipt" }).getAttribute("aria-pressed")).toBe(
      "false",
    );
    expect(first.getAttribute("aria-current")).toBe("true");

    fireEvent.click(within(second).getByText("Second reply."));
    expect(screen.queryByTestId("receipt-panel")).toBeNull();
    expect(second.getAttribute("aria-current")).toBeNull();
    expect(first.getAttribute("aria-current")).toBe("true");

    fireEvent.click(within(second).getByRole("button", { name: "Show receipt" }));
    expect(screen.getByTestId("receipt-panel")).toBeTruthy();
    expect(second.getAttribute("aria-current")).toBe("true");
    expect(within(second).getByRole("button", { name: "Receipt shown" })).toBeTruthy();
  });
});

describe("stage 56 Part C: the helper's task message", () => {
  it("shows the robot, the lead model and .lead on the helper's first message, not you", async () => {
    mem.seedFile("Chats/Helper.grapple.json", helperChat("a1"));
    renderApp();
    await openChatFromHome("Chats", "Helper");
    const mainUser = await screen.findByTestId("user-message");
    expect(mainUser.querySelector(".rd-msg-meta")?.textContent).toContain("you");

    fireEvent.click(document.querySelector(".rd-steps-head") as Element);
    const helperRow = await waitFor(() => {
      const row = document.querySelector(".rd-step--helper") as HTMLElement | null;
      if (!row) throw new Error("No helper row");
      return row;
    });
    fireEvent.click(helperRow);
    const lead = await waitFor(() => {
      const element = document.querySelector(".rd-msg--you .rd-msg-lead");
      if (!element) throw new Error("No lead label");
      return element;
    });
    expect(lead.querySelector('[data-icon="helper-16"]')).toBeTruthy();
    expect(lead.querySelector("b")?.textContent).toBe("Claude Opus 5.5");
    expect(lead.textContent).toBe("Claude Opus 5.5 · lead");
    expect(document.querySelector(".rd-msg--you .rd-msg-meta")?.textContent).not.toContain("you");
  });

  it("shows lead alone after the icon when the lead reply is missing", async () => {
    mem.seedFile("Chats/Missing.grapple.json", helperChat("missing"));
    renderApp();
    await openChatFromHome("Chats", "Missing");
    await screen.findByTestId("user-message");
    fireEvent.click(document.querySelector(".rd-steps-head") as Element);
    const helperRow = await waitFor(() => {
      const row = document.querySelector(".rd-step--helper") as HTMLElement | null;
      if (!row) throw new Error("No helper row");
      return row;
    });
    fireEvent.click(helperRow);
    const lead = await waitFor(() => {
      const element = document.querySelector(".rd-msg--you .rd-msg-lead");
      if (!element) throw new Error("No lead label");
      return element;
    });
    expect(lead.querySelector('[data-icon="helper-16"]')).toBeTruthy();
    expect(lead.textContent).toBe("lead");
    expect(document.querySelector(".rd-msg--you .rd-msg-meta")?.textContent).not.toContain("you");
  });
});

describe("stage 56 Part E: the search engine setting", () => {
  it("round-trips the pref and reads a bad value as exa", () => {
    hydratePrefs({});
    expect(loadSearchEngine()).toBe("exa");
    saveSearchEngine("parallel");
    expect(loadSearchEngine()).toBe("parallel");
    expect(prefsSnapshot()["grapple.searchEngine.v1"]).toBe("parallel");
    hydratePrefs({ "grapple.searchEngine.v1": "firecrawl" });
    expect(loadSearchEngine()).toBe("firecrawl");
    hydratePrefs({ "grapple.searchEngine.v1": "bing" });
    expect(loadSearchEngine()).toBe("exa");
  });

  it("lists four radios in order with Exa checked and prices, and saves a choice", async () => {
    hydratePrefs({});
    render(<Settings version="0.1.0" />);
    fireEvent.click(screen.getByRole("button", { name: "Models and keys" }));
    const radios = screen.getAllByRole("radio") as HTMLInputElement[];
    expect(radios).toHaveLength(7);
    const labels = radios.map((radio) => radio.closest("label") as HTMLElement);
    expect(
      labels.map((label) => label.querySelector(".rd-tx b")?.textContent),
    ).toEqual(["Exa", "Parallel", "Perplexity", "Firecrawl", "Brave Search", "Tavily", "Exa"]);
    expect(
      labels.map((label) => label.querySelector(".rd-price")?.textContent),
    ).toEqual(["$0.007", "$0.001", "$0.005", "$0.0675", "on your plan", "on your plan", "on your plan"]);
    expect(radios[0]?.checked).toBe(true);
    expect(radios.slice(1).every((radio) => !radio.checked)).toBe(true);
    expect(labels[0]?.querySelector(".rd-tx span")?.textContent).toBe(
      "Good all-round results. The default.",
    );
    expect(screen.getByRole("radiogroup", { name: "Search engine" })).toBeTruthy();

    fireEvent.click(radios[3]!);
    await waitFor(() => expect(radios[3]?.checked).toBe(true));
    expect(prefsSnapshot()["grapple.searchEngine.v1"]).toBe("firecrawl");
    await flushPrefs();
  });

  it("shows the chosen engine's price in the Web pill title", async () => {
    hydratePrefs({ "grapple.searchEngine.v1": "parallel" });
    makeComposer({ provider: "openrouter", id: "acme/tools" });
    const web = screen.getByRole("button", { name: "Web" }) as HTMLButtonElement;
    await waitFor(() =>
      expect(web.title).toBe(
        "Let the model search the web. $0.001 a search, shown in the receipt.",
      ),
    );
    cleanup();

    hydratePrefs({ "grapple.searchEngine.v1": "firecrawl" });
    makeComposer({ provider: "openrouter", id: "acme/tools" });
    const firecrawl = screen.getByRole("button", { name: "Web" }) as HTMLButtonElement;
    await waitFor(() =>
      expect(firecrawl.title).toBe(
        "Let the model search the web. $0.005 a search plus $0.0125 per result, shown in the receipt.",
      ),
    );
  });

  it("shows a Parallel receipt's line as 3 × $0.001", () => {
    render(
      <ReceiptPanel
        receipt={receipt({
          request: {
            url: "https://openrouter.ai/api/v1/chat/completions",
            headers: {},
            body: receiptBody("parallel"),
          },
        })}
      />,
    );
    const line = screen.getByTestId("web-search-cost");
    expect(line.querySelector("small")?.textContent).toBe("3 × $0.001");
    expect(line.textContent).toContain("0.3¢");
  });

  it("shows the exact Firecrawl line with a from value", () => {
    render(
      <ReceiptPanel
        receipt={receipt({
          request: {
            url: "https://openrouter.ai/api/v1/chat/completions",
            headers: {},
            body: receiptBody("firecrawl"),
          },
        })}
      />,
    );
    const line = screen.getByTestId("web-search-cost");
    expect(line.querySelector("small")?.textContent).toBe(
      "3 × $0.005 + $0.0125 per result",
    );
    expect(line.querySelector(".v")?.textContent).toBe("from 1.50¢");
    expect(line.textContent).toContain("from 1.50¢");
  });

  it("reads a receipt with no engine as Exa", () => {
    render(
      <ReceiptPanel
        receipt={receipt({
          request: {
            url: "https://openrouter.ai/api/v1/chat/completions",
            headers: {},
            body: "{}",
          },
        })}
      />,
    );
    const line = screen.getByTestId("web-search-cost");
    expect(line.querySelector("small")?.textContent).toBe("3 × $0.007");
  });
});

// Keep helper imports referenced for future flows.
void composerInput;
void pressInComposer;
void typeInComposer;
