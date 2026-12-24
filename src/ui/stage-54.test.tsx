// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import App from "./App";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import type { SendEvent, SendRequest } from "../core/providers/send-events";
import { parseChat } from "../core/chat-file";
import type { Message, ModelRef, Receipt } from "../core/types";
import { getAppInfo } from "../ipc/app";
import { deleteKey, keyStatus, saveKey } from "../ipc/keys";
import { cancelSend } from "../ipc/send";
import { openRouterModels } from "../ipc/openrouter";
import { ollamaModels, ollamaShow } from "../ipc/ollama";
import { openLink } from "../ipc/export";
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
import { resetPrefsForTests } from "./prefs";
import { MemoryLibrary } from "./test-utils/memory-library";
import { composerInput, pressInComposer, typeInComposer } from "./test-utils/composer";
import { AssistantMessage } from "./workspace/ChatPanel";
import ReceiptPanel from "./ReceiptPanel";
import PromptComposer from "./composer/PromptComposer";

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

const NOW = "2026-12-16T10:00:00.000Z";
const CHAT_PATH = "Chats/Chat.grapple.json";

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

let mem: MemoryLibrary;
let settingsStore = "";
const undoStore = new Map<string, string>();

function makeChat(options: { model?: { provider: string; id: string } } = {}): string {
  return JSON.stringify(
    {
      grapple: 2,
      id: "chat-web",
      title: "Chat",
      createdAt: NOW,
      updatedAt: NOW,
      filesDir: "Chats/Chat",
      threads: [
        {
          id: "main",
          name: "main",
          head: null,
          forkedFrom: null,
          model: options.model ?? { provider: "anthropic", id: "claude-opus-5-5" },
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

function savedChat(): ReturnType<typeof parseChat> {
  const paths = ["Chat/Chat.grapple.json", CHAT_PATH];
  const raw = [...mem.writes].reverse().find((write) => paths.includes(write.path));
  const at = paths.find((path) => mem.has(path));
  const text = raw?.contents ?? (at === undefined ? "" : mem.read(at));
  return parseChat(text);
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

beforeEach(() => {
  resetPrefsForTests();
  window.localStorage.clear();
  window.localStorage.setItem("grapple.chatNaming.v1", "off");
  window.localStorage.setItem(
    "grapple.lastModel.v1",
    JSON.stringify({ provider: "anthropic", id: "claude-opus-5-5" }),
  );
  clearChatFactsCache();
  clearThreadSummaryCache();
  settingsStore = "";
  undoStore.clear();
  mem = new MemoryLibrary();
  mem.seedFolder("Chats");
  mem.seedFolder("Chats/Chat");
  mem.seedFile("Chats/Chat/about.md", "# About\n");
  mem.desktopText = JSON.stringify({
    version: 1,
    pins: [{ path: "Chats", x: 0, y: 0 }],
    boxes: [],
  });
  vi.mocked(getAppInfo).mockResolvedValue({ name: "Grapple", version: "0.1.0" });
  vi.mocked(keyStatus).mockImplementation(async (provider: string) =>
    provider === "anthropic" || provider === "deepseek" || provider === "openrouter",
  );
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
  vi.clearAllMocks();
});

describe("stage 54 Part A: the Web pill", () => {
  it("toggles and saves tools.web, on by default", async () => {
    mem.seedFile(CHAT_PATH, makeChat());
    renderApp();
    await openChatFromHome("Chats", "Chat");
    const web = await waitFor(
      () => screen.getByRole("button", { name: "Web" }) as HTMLButtonElement,
    );
    expect(web.disabled).toBe(false);
    expect(web.getAttribute("aria-pressed")).toBe("true");
    expect(web.title).toBe(
      "Let the model search the web. $0.01 a search, shown in the receipt.",
    );

    fireEvent.click(web);
    await waitFor(() => expect(web.getAttribute("aria-pressed")).toBe("false"));
    await waitFor(() => {
      const parsed = savedChat();
      expect(parsed.ok && parsed.chat.tools?.web).toBe(false);
    });

    fireEvent.click(web);
    await waitFor(() => expect(web.getAttribute("aria-pressed")).toBe("true"));
    await waitFor(() => {
      const parsed = savedChat();
      expect(parsed.ok && parsed.chat.tools?.web).toBe(true);
    });
  });

  it("lets DeepSeek open links, and keeps Web off for a model without tools", async () => {
    const deepseek = makeComposer({ provider: "deepseek", id: "deepseek-flash" });
    const deepseekWeb = screen.getByRole("button", { name: "Web" }) as HTMLButtonElement;
    expect(deepseekWeb.disabled).toBe(false);
    expect(deepseekWeb.title).toBe(
      "Let the model open links. Choose your own search key in Settings to search.",
    );
    deepseek.unmount();

    makeComposer({ provider: "ollama", id: "qwen3:8b" });
    const ollamaWeb = screen.getByRole("button", { name: "Web" }) as HTMLButtonElement;
    expect(ollamaWeb.disabled).toBe(true);
    await waitFor(() => expect(ollamaWeb.title).toBe("This model can't use tools."));
  });

  it("uses the OpenRouter price and disables a model whose listing has no tools", async () => {
    makeComposer({ provider: "openrouter", id: "acme/tools" });
    const web = screen.getByRole("button", { name: "Web" }) as HTMLButtonElement;
    await waitFor(() =>
      expect(web.title).toBe(
        "Let the model search the web. $0.007 a search, shown in the receipt.",
      ),
    );
    expect(web.disabled).toBe(false);
    cleanup();

    makeComposer({ provider: "openrouter", id: "acme/plain" });
    const plain = screen.getByRole("button", { name: "Web" }) as HTMLButtonElement;
    await waitFor(() => expect(plain.disabled).toBe(true));
    expect(plain.title).toBe("This model can't use tools.");
  });
});

describe("stage 54 Part A fix: Tools and Web on the New tab page", () => {
  const encoder = new TextEncoder();
  const stream = [
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","usage":{"input_tokens":5}}}\n\n',
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hi"}}\n\n',
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":1}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ].join("");

  async function openNewTab(): Promise<HTMLElement> {
    renderApp();
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    return screen.findByTestId("new-tab-page");
  }

  it("shows both pills", async () => {
    const page = await openNewTab();
    const tools = within(page).getByRole("button", { name: "Tools" }) as HTMLButtonElement;
    const web = within(page).getByRole("button", { name: "Web" }) as HTMLButtonElement;
    expect(tools.disabled).toBe(false);
    expect(web.disabled).toBe(false);
    expect(tools.getAttribute("aria-pressed")).toBe("true");
    expect(web.getAttribute("aria-pressed")).toBe("true");
  });

  it("saves Web off and sends a first request with no search tool", async () => {
    const bodies: string[] = [];
    const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
      bodies.push(request.body);
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 200, requestId: "req_1" });
      onEvent({ type: "chunk", bytes: encoder.encode(stream) });
      onEvent({ type: "end" });
    };
    renderApp(makeDeps({ send }));
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    const page = await screen.findByTestId("new-tab-page");
    const web = within(page).getByRole("button", { name: "Web" }) as HTMLButtonElement;
    expect(web.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(web);
    expect(web.getAttribute("aria-pressed")).toBe("false");

    typeInComposer("Hello");
    await act(async () => {
      fireEvent.click(within(page).getByRole("button", { name: "Throw" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).not.toContain("web_search");
    await waitFor(() => {
      const write = [...mem.writes]
        .reverse()
        .find((item) => item.path.endsWith(".grapple.json"));
      expect(write).toBeTruthy();
      const parsed = parseChat(write!.contents);
      expect(parsed.ok && parsed.chat.tools?.web).toBe(false);
    });
  });

  it("keeps Web on for DeepSeek on the New tab page, with own-key search chosen in Settings", async () => {
    window.localStorage.setItem(
      "grapple.lastModel.v1",
      JSON.stringify({ provider: "deepseek", id: "deepseek-flash" }),
    );
    const page = await openNewTab();
    const web = within(page).getByRole("button", { name: "Web" }) as HTMLButtonElement;
    expect(web.disabled).toBe(false);
    expect(web.title).toBe(
      "Let the model open links. Choose your own search key in Settings to search.",
    );
  });
});

describe("stage 54 Part C: a sent search reply", () => {
  const encoder = new TextEncoder();
  const stream = [
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_web","usage":{"input_tokens":20,"server_tool_use":{"web_search_requests":1}}}}\n\n',
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"server_tool_use","id":"srvtoolu_1","name":"web_search","input":{}}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"query\\":\\"Fed rate decision\\"}"}}\n\n',
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
    'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"web_search_tool_result","tool_use_id":"srvtoolu_1","content":[{"type":"web_search_result","url":"https://federalreserve.gov/x","title":"FOMC statement","encrypted_content":"enc"}]}}\n\n',
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":1}\n\n',
    'event: content_block_start\ndata: {"type":"content_block_start","index":2,"content_block":{"type":"text","text":""}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":2,"delta":{"type":"text_delta","text":"Rates held."}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":2,"delta":{"type":"citations_delta","citation":{"type":"web_search_result_location","url":"https://federalreserve.gov/x","title":"FOMC statement","cited_text":"held","encrypted_index":"ei"}}}\n\n',
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":2}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":4,"server_tool_use":{"web_search_requests":1}}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ].join("");

  it("shows the search step, citation number and sources, and makes the source clickable", async () => {
    mem.seedFile(CHAT_PATH, makeChat());
    const bodies: string[] = [];
    const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
      bodies.push(request.body);
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 200, requestId: "req_web" });
      onEvent({ type: "chunk", bytes: encoder.encode(stream) });
      onEvent({ type: "end" });
    };
    renderApp(makeDeps({ send }));
    await openChatFromHome("Chats", "Chat");
    const web = await waitFor(
      () => screen.getByRole("button", { name: "Web" }) as HTMLButtonElement,
    );
    expect(web.getAttribute("aria-pressed")).toBe("true");
    await sendNow("What did the Fed decide?");
    await waitFor(() => expect(document.querySelector(".rd-sources .rd-source")).toBeTruthy());
    expect(bodies[0]).toContain('"type":"web_search_20250305"');
    const cite = document.querySelector<HTMLButtonElement>("button.rd-cite");
    expect(cite?.textContent).toBe("1");
    fireEvent.click(cite!);
    expect(vi.mocked(openLink)).toHaveBeenCalledWith("https://federalreserve.gov/x");

    const head = document.querySelector<HTMLButtonElement>(".rd-steps-head")!;
    expect(head.textContent).toContain("Searched the web");
    expect(head.querySelector(".rd-steps-n")?.textContent).toBe("1 search");
    fireEvent.click(head);
    const step = document.querySelector(".rd-step");
    expect(step?.textContent).toContain("search");
    expect(step?.textContent).toContain("Fed rate decision");
    expect(step?.textContent).toContain("1 result");
    expect(step?.querySelector('svg[data-icon="search-16"]')).toBeTruthy();

    const source = document.querySelector<HTMLButtonElement>(".rd-source")!;
    fireEvent.click(source);
    expect(vi.mocked(openLink)).toHaveBeenCalledWith("https://federalreserve.gov/x");
    const saved = savedChat();
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    const reply = saved.chat.messages.find((message) => message.role === "assistant")!;
    expect(reply.text).toBe("Rates held.");
    expect(reply.sources?.[0]?.url).toBe("https://federalreserve.gov/x");
    expect(reply.citations).toEqual([{ at: 11, source: 1 }]);
  });
});

describe("stage 54 Part C: sources and citation marks", () => {
  function replyMessage(extra: Partial<Message> = {}): Message {
    return {
      id: "m1",
      role: "assistant",
      text: "Hello world",
      createdAt: NOW,
      ...extra,
    };
  }

  function renderReply(message: Message) {
    return render(
      <AssistantMessage
        message={message}
        receipt={undefined}
        streaming={false}
        onSelect={() => {}}
        onOpenSettings={() => {}}
      />,
    );
  }

  it("renders numbered source buttons under the reply and opens one through openLink", () => {
    const message = replyMessage({
      sources: [
        {
          url: "https://federalreserve.gov/newsevents/pressreleases/monetary20261216a.htm",
          title: "Federal Reserve issues FOMC statement",
          citedText: "held its target range steady",
        },
        { url: "https://reuters.com/markets/us/fed-holds-rates-2026-12-16" },
      ],
    });
    const { container } = renderReply(message);
    const buttons = [...container.querySelectorAll<HTMLButtonElement>(".rd-sources .rd-source")];
    expect(buttons).toHaveLength(2);
    expect(buttons[0]?.querySelector(".rd-source-n")?.textContent).toBe("1");
    expect(buttons[0]?.querySelector(".rd-source-title")?.textContent).toBe(
      "Federal Reserve issues FOMC statement",
    );
    expect(buttons[0]?.querySelector(".rd-source-host")?.textContent).toBe("federalreserve.gov");
    expect(buttons[1]?.querySelector(".rd-source-title")?.textContent).toBe(
      "https://reuters.com/markets/us/fed-holds-rates-2026-12-16",
    );
    expect(buttons[1]?.querySelector(".rd-source-host")?.textContent).toBe("reuters.com");
    expect(container.querySelector(".rd-sources-title")?.textContent).toBe("Sources");
    fireEvent.click(buttons[0]!);
    expect(vi.mocked(openLink)).toHaveBeenCalledWith(
      "https://federalreserve.gov/newsevents/pressreleases/monetary20261216a.htm",
    );
  });

  it("lists a javascript: source but does not make it clickable", () => {
    const message = replyMessage({
      sources: [{ url: "javascript:alert(1)", title: "Bad" }],
    });
    const { container } = renderReply(message);
    const button = container.querySelector<HTMLButtonElement>(".rd-source")!;
    expect(button).toBeTruthy();
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(vi.mocked(openLink)).not.toHaveBeenCalled();
  });

  it("renders and clicks a .rd-cite button for a grapple-cite mark, leaving the message text unchanged", () => {
    const message = replyMessage({
      text: "Hello world",
      citations: [{ at: 5, source: 1 }],
      sources: [{ url: "https://example.com/a", title: "Example" }],
    });
    const before = message.text;
    const { container } = renderReply(message);
    const cite = container.querySelector<HTMLButtonElement>("button.rd-cite");
    expect(cite).toBeTruthy();
    expect(cite?.textContent).toBe("1");
    expect(container.querySelector(".markdown")?.textContent).toContain("Hello1 world");
    fireEvent.click(cite!);
    expect(vi.mocked(openLink)).toHaveBeenCalledWith("https://example.com/a");
    expect(message.text).toBe(before);
  });
});

describe("stage 54 Part D: receipt web search line", () => {
  function receipt(overrides: Partial<Receipt>): Receipt {
    return {
      id: "r1",
      provider: "anthropic",
      model: "claude-opus-5-5",
      startedAt: NOW,
      finishedAt: "2026-12-16T10:00:01.000Z",
      request: { url: "https://api.anthropic.com/v1/messages", headers: {}, body: "{}" },
      response: { status: 200, stopReason: "end_turn" },
      usage: { inputTokens: 1_000_000, outputTokens: 0, webSearchRequests: 2 },
      ...overrides,
    };
  }

  it("shows Claude's Web search line with N × $0.01 and includes it in the total", () => {
    render(<ReceiptPanel receipt={receipt({})} />);
    const line = screen.getByTestId("web-search-cost");
    expect(line.textContent).toContain("Web search");
    expect(line.querySelector("small")?.textContent).toBe("2 × $0.01");
    expect(line.textContent).toContain("2.00¢");
    expect(screen.getByTestId("cost-amount").textContent).toBe("402.00¢");
  });

  it("shows OpenRouter's Web search line without adding the fee to usage.cost again", () => {
    render(
      <ReceiptPanel
        receipt={receipt({
          provider: "openrouter",
          model: "anthropic/claude-sonnet-5.5",
          request: {
            url: "https://openrouter.ai/api/v1/chat/completions",
            headers: {},
            body: "{}",
          },
          usage: {
            inputTokens: 100,
            outputTokens: 20,
            costUsd: 0.0354,
            webSearchRequests: 2,
          },
          cost: { actualCents: 3.54, priceFileDate: "openrouter" },
        })}
      />,
    );
    const line = screen.getByTestId("web-search-cost");
    expect(line.textContent).toContain("Web search");
    expect(line.querySelector("small")?.textContent).toBe("2 × $0.007");
    expect(line.textContent).toContain("1.40¢");
    expect(screen.getByTestId("cost-amount").textContent).toBe("3.54¢");
    expect(screen.getByText("Charged by OpenRouter")).toBeTruthy();
  });
});

// Keep helpers referenced for potential future use in this stage's manual flows.
void composerInput;
void pressInComposer;
void typeInComposer;
