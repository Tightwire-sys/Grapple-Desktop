// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import App from "./App";
import PromptComposer from "./composer/PromptComposer";
import ReceiptPanel from "./ReceiptPanel";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import type { SendEvent, SendRequest } from "../core/providers/send-events";
import type { ChatFile } from "../core/chat-file";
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
import { clearChatFactsCache } from "./files/chat-facts";
import { clearThreadSummaryCache } from "./files/thread-summary";
import { clearModelCache } from "./model-picker/ModelPicker";
import { MemoryLibrary } from "./test-utils/memory-library";
import { resetPrefsForTests } from "./prefs";
import { pressInComposer, typeInComposer } from "./test-utils/composer";
import { effectiveDeclaration } from "./test-utils/css";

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

const NOW = "2026-12-18T10:00:00.000Z";
const SONNET: ModelRef = { provider: "anthropic", id: "claude-sonnet-5-5" };
const OPUS: ModelRef = { provider: "anthropic", id: "claude-opus-5-5" };
const DEEPSEEK: ModelRef = { provider: "deepseek", id: "deepseek-flash" };
const encoder = new TextEncoder();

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
      {...props}
    />,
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

function anthropicStream(text: string): string {
  return [
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_TEST","usage":{"input_tokens":1000}}}\n\n',
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
    `event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":${JSON.stringify(text)}}}\n\n`,
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":10}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ].join("");
}

function receipt(body: string): Receipt {
  return {
    id: "r1",
    provider: "anthropic",
    model: "claude-sonnet-5-5",
    startedAt: NOW,
    finishedAt: NOW,
    request: { url: "https://api.anthropic.com/v1/messages", headers: {}, body },
    response: { status: 200, stopReason: "end_turn" },
    usage: { inputTokens: 100, outputTokens: 10 },
  };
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

describe("stage 60 Part A: the Effort chip and menu", () => {
  it("is hidden for a model with no effort setting", () => {
    makeComposer({ provider: "demo", id: "grapple-demo" });
    expect(document.querySelector("button.rd-effort")).toBeNull();
  });

  it("shows the chip and lists Default plus only the offered rows and the note", async () => {
    makeComposer(SONNET);
    const chip = document.querySelector("button.rd-effort") as HTMLButtonElement;
    expect(chip).toBeTruthy();
    expect(chip.getAttribute("aria-haspopup")).toBe("menu");
    expect(chip.getAttribute("data-level")).toBe("default");
    expect(chip.textContent).toBe("Effort Default ▾");

    fireEvent.click(chip);
    await waitFor(() =>
      expect(document.querySelectorAll('[role="menuitemradio"]')).toHaveLength(4),
    );
    const rows = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
    expect(rows[0]?.textContent).toContain("Default (high)");
    expect(rows[0]?.querySelector("small")?.textContent).toBe(
      "What the model does when nothing is sent",
    );
    expect(rows[0]?.querySelector(".tick")?.textContent).toBe("✓");
    expect(rows[1]?.textContent).toContain("Low");
    expect(rows[1]?.querySelector("small")?.textContent).toBe(
      "Fastest and cheapest. Fine for chat and quick questions",
    );
    expect(rows[2]?.textContent).toContain("Medium");
    expect(rows[2]?.querySelector("small")?.textContent).toBe("A balance of depth and cost");
    expect(rows[3]?.textContent).toContain("High");
    expect(rows[3]?.querySelector("small")?.textContent).toBe(
      "Thinks hardest. Slower, and uses more tokens",
    );
    expect(document.querySelector("p.rd-effort-note")?.textContent).toBe(
      "Changing effort partway through a chat can make the next reply re-read the chat at full price.",
    );
  });

  it("offers only Low and High for DeepSeek", async () => {
    makeComposer(DEEPSEEK);
    const chip = document.querySelector("button.rd-effort") as HTMLButtonElement;
    expect(chip.textContent).toBe("Effort Default ▾");
    fireEvent.click(chip);
    await waitFor(() =>
      expect(document.querySelectorAll('[role="menuitemradio"]')).toHaveLength(3),
    );
    const rows = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining("Default (high)"),
      expect.stringContaining("Low"),
      expect.stringContaining("High"),
    ]);
  });

  it("picking Low calls onEffortChange and shows Low picked", async () => {
    const onEffortChange = vi.fn();
    const { rerender } = render(
      <PromptComposer
        value=""
        onChange={() => {}}
        onSubmit={() => {}}
        placeholder="Message"
        model={SONNET}
        onModelChange={() => {}}
        onOpenSettings={() => {}}
        effort={null}
        onEffortChange={onEffortChange}
      />,
    );
    fireEvent.click(document.querySelector("button.rd-effort") as HTMLButtonElement);
    await waitFor(() =>
      expect(document.querySelectorAll('[role="menuitemradio"]')).toHaveLength(4),
    );
    const rows = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
    fireEvent.click(rows[1]!);
    expect(onEffortChange).toHaveBeenCalledWith("low");
    rerender(
      <PromptComposer
        value=""
        onChange={() => {}}
        onSubmit={() => {}}
        placeholder="Message"
        model={SONNET}
        onModelChange={() => {}}
        onOpenSettings={() => {}}
        effort="low"
        onEffortChange={onEffortChange}
      />,
    );
    const chip = document.querySelector("button.rd-effort") as HTMLButtonElement;
    expect(chip.getAttribute("data-level")).toBe("low");
    expect(chip.textContent).toBe("Effort Low ▾");
  });

  it("moves Effort into the menu at data-fit 4", () => {
    makeComposer(SONNET);
    const row = document.querySelector(".t-composer-row") as HTMLElement;
    const chip = document.querySelector("button.rd-effort") as HTMLElement;
    expect(document.querySelector(".rd-effort-key")?.textContent).toBe("Effort");
    row.setAttribute("data-fit", "3");
    expect(effectiveDeclaration(chip, ["display"])).not.toBe("none");
    row.setAttribute("data-fit", "4");
    expect(effectiveDeclaration(chip, ["display"])).toBe("none");
  });

  it("shows the chip from Ollama's show reply and hides it for boolean values", async () => {
    vi.mocked(ollamaShow).mockResolvedValue({
      capabilities: ["completion"],
      thinkLevels: ["low", "medium", "high"],
      thinkDefault: "low",
    });
    makeComposer({ provider: "ollama", id: "qwen3:8b" });
    await waitFor(() =>
      expect(document.querySelector("button.rd-effort")).toBeTruthy(),
    );
    fireEvent.click(document.querySelector("button.rd-effort") as HTMLButtonElement);
    await waitFor(() =>
      expect(document.querySelectorAll('[role="menuitemradio"]')).toHaveLength(4),
    );
    const rows = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
    expect(rows[0]?.textContent).toContain("Default (low)");
  });
});

describe("stage 60 Part B: the receipt line", () => {
  it("shows Effort Low from the recorded body and none at Default", () => {
    const withEffort = JSON.stringify({
      model: "claude-sonnet-5-5",
      max_tokens: 128000,
      stream: true,
      messages: [],
      output_config: { effort: "low" },
    });
    const { unmount } = render(<ReceiptPanel receipt={receipt(withEffort)} />);
    const line = screen.getByTestId("receipt-effort");
    expect(line.textContent).toContain("Effort");
    expect(line.textContent).toContain("Low");
    unmount();

    render(<ReceiptPanel receipt={receipt(JSON.stringify({ model: "claude-sonnet-5-5" }))} />);
    expect(screen.queryByTestId("receipt-effort")).toBeNull();
  });

  it("reads DeepSeek's reasoning_effort from the body", () => {
    const body = JSON.stringify({ model: "deepseek-flash", reasoning_effort: "high" });
    render(
      <ReceiptPanel
        receipt={{
          ...receipt(body),
          id: "r2",
          provider: "deepseek",
          model: "deepseek-flash",
          request: {
            url: "https://api.deepseek.com/chat/completions",
            headers: {},
            body,
          },
        }}
      />,
    );
    expect(screen.getByTestId("receipt-effort").textContent).toContain("High");
  });
});

describe("stage 60: App integration", () => {
  it("picking Low sets data-level low and saves effort on the thread", async () => {
    const path = "Chats/Chat.grapple.json";
    mem.seedFile(path, JSON.stringify({ ...emptyChat(), id: "chat-1" }));
    renderApp();
    await openChatFromHome("Chats", "Chat");
    await waitFor(() => expect(document.querySelector("button.rd-effort")).toBeTruthy());
    fireEvent.click(document.querySelector("button.rd-effort") as HTMLButtonElement);
    await waitFor(() =>
      expect(document.querySelectorAll('[role="menuitemradio"]')).toHaveLength(4),
    );
    const rows = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
    fireEvent.click(rows[1]!);

    const chip = document.querySelector("button.rd-effort") as HTMLButtonElement;
    expect(chip.getAttribute("data-level")).toBe("low");
    expect(chip.textContent).toBe("Effort Low ▾");
    await waitFor(() => {
      const saved = JSON.parse(mem.read(path)) as ChatFile;
      expect(saved.threads[0]?.effort).toBe("low");
    });
  });

  it("changing to a model without the stored level resets to Default", async () => {
    vi.mocked(keyStatus).mockImplementation(async (provider: string) => provider === "deepseek");
    const chat: ChatFile = {
      ...emptyChat(),
      threads: [
        {
          ...emptyChat().threads[0]!,
          effort: "medium",
        },
      ],
    };
    mem.seedFile("Chats/Chat.grapple.json", JSON.stringify(chat));
    renderApp();
    await openChatFromHome("Chats", "Chat");
    await waitFor(() => expect(document.querySelector(".t-model")).toBeTruthy());
    fireEvent.click(document.querySelector(".t-model") as HTMLButtonElement);
    const option = await screen.findByRole("option", { name: /DeepSeek Flash/ });
    fireEvent.click(option);
    await waitFor(() => {
      const chip = document.querySelector("button.rd-effort") as HTMLButtonElement;
      expect(chip).toBeTruthy();
      expect(chip.getAttribute("data-level")).toBe("default");
      expect(chip.textContent).toBe("Effort Default ▾");
    });
    await waitFor(() => {
      const saved = JSON.parse(mem.read("Chats/Chat.grapple.json")) as ChatFile;
      expect(saved.threads[0]?.model).toEqual(DEEPSEEK);
      expect(saved.threads[0]?.effort).toBeUndefined();
    });
  });

  it("sends effort for the main reply and not for the automatic chat naming request", async () => {
    window.localStorage.setItem("grapple.chatNaming.v1", "auto");
    window.localStorage.setItem(
      "grapple.helpers.v1",
      JSON.stringify({ on: true, models: [{ provider: "anthropic", id: "claude-haiku-5-5" }] }),
    );
    const chat: ChatFile = {
      ...emptyChat(),
      threads: [
        {
          ...emptyChat().threads[0]!,
          model: SONNET,
          effort: "low",
        },
      ],
    };
    mem.seedFile("Chats/New chat.grapple.json", JSON.stringify(chat));
    const requests: SendRequest[] = [];
    const send: ReplyDeps["send"] = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
      requests.push(request);
      const body = JSON.parse(request.body) as { system?: string };
      const isNaming = typeof body.system === "string" && body.system.includes("You name chats.");
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 200, requestId: `req_${requests.length}` });
      onEvent({
        type: "chunk",
        bytes: encoder.encode(anthropicStream(isNaming ? "A short name" : "Reply.")),
      });
      onEvent({ type: "end" });
    };
    renderApp(makeDeps({ send }));
    await openChatFromHome("Chats", "New chat");
    await waitFor(() => expect(document.querySelector("button.rd-effort")).toBeTruthy());
    typeInComposer("A question");
    await act(async () => {
      pressInComposer("Enter");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(requests).toHaveLength(2));
    const mainBody = JSON.parse(requests[0]!.body) as {
      output_config?: { effort?: string };
    };
    const namingBody = JSON.parse(requests[1]!.body) as {
      output_config?: unknown;
      reasoning_effort?: unknown;
      reasoning?: unknown;
      think?: unknown;
    };
    expect(mainBody.output_config).toEqual({ effort: "low" });
    expect(namingBody.output_config).toBeUndefined();
    expect(namingBody.reasoning_effort).toBeUndefined();
    expect(namingBody.reasoning).toBeUndefined();
    expect(namingBody.think).toBeUndefined();
  });
});

// Keep imports referenced for the shared test utilities.
void OPUS;
