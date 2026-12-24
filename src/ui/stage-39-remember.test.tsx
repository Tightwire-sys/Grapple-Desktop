// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import App from "./App";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import type { SendEvent, SendRequest } from "../core/providers/send-events";
import { aboutPrompt, systemText } from "../core/about";
import { toolsGuide } from "../core/tools/guide";
import { parseChat } from "../core/chat-file";
import { getAppInfo } from "../ipc/app";
import { deleteKey, keyStatus, saveKey } from "../ipc/keys";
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
import { clearChatFactsCache } from "./files/chat-facts";
import { clearThreadSummaryCache } from "./files/thread-summary";
import { resetPrefsForTests } from "./prefs";
import { MemoryLibrary } from "./test-utils/memory-library";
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
  profilePickFolder: vi.fn(),
  settingsRead: vi.fn(),
  settingsWrite: vi.fn(),
  undoPut: vi.fn(),
  undoGet: vi.fn(),
}));

const NOW = "2026-12-16T10:00:00.000Z";
const CHAT_PATH = "Chats/Chat.grapple.json";
const encoder = new TextEncoder();

let mem: MemoryLibrary;
let settingsStore = "";
const undoStore = new Map<string, string>();

function makeChat(options: { memory?: "off" } = {}): string {
  return JSON.stringify(
    {
      grapple: 2,
      id: "chat-remember",
      title: "Chat",
      createdAt: NOW,
      updatedAt: NOW,
      ...(options.memory === undefined ? {} : { memory: options.memory }),
      filesDir: "Chats/Chat",
      threads: [
        {
          id: "main",
          name: "main",
          head: null,
          forkedFrom: null,
          model: { provider: "anthropic", id: "claude-opus-5-5" },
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

function renderApp(deps: ReplyDeps) {
  return render(
    <ReplyDepsProvider deps={deps}>
      <App />
    </ReplyDepsProvider>,
  );
}

async function openChatFromHome(folder: string, name: string): Promise<void> {
  const home = await screen.findByTestId("home-view");
  const folderRow = await waitFor(() => {
    const rows = [...home.querySelectorAll<HTMLElement>(".rd-frow")];
    const found =
      rows.find(
        (row) =>
          row.querySelector(".rd-frow-name > span:last-child")?.textContent === `${folder}/`,
      ) ??
      rows.find(
        (item) =>
          item.querySelector(".rd-frow-name > span:last-child")?.textContent === name,
      );
    if (!found) throw new Error(`No folder ${folder} or file ${name}`);
    return found;
  });
  if (folderRow.querySelector(".rd-frow-name > span:last-child")?.textContent === `${folder}/`) {
    fireEvent.doubleClick(folderRow);
  }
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

async function sendNow(text = "Go"): Promise<void> {
  if (text.length > 0) {
    if (screen.queryByRole("button", { name: "Formatting" }) === null) {
      fireEvent.focus(document.querySelector<HTMLElement>(".t-composer-input")!);
    }
    typeInComposer(text);
  }
  await act(async () => {
    pressInComposer("Enter");
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function toolStream(
  calls: Array<{ id: string; name: string; input: unknown }>,
  text = "",
): string {
  const parts: string[] = [
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","usage":{"input_tokens":10}}}\n\n',
  ];
  let index = 0;
  if (text.length > 0) {
    parts.push(
      `event: content_block_start\ndata: {"type":"content_block_start","index":${index},"content_block":{"type":"text","text":""}}\n\n`,
      `event: content_block_delta\ndata: {"type":"content_block_delta","index":${index},"delta":{"type":"text_delta","text":${JSON.stringify(text)}}}\n\n`,
      `event: content_block_stop\ndata: {"type":"content_block_stop","index":${index}}\n\n`,
    );
    index += 1;
  }
  for (const call of calls) {
    parts.push(
      `event: content_block_start\ndata: {"type":"content_block_start","index":${index},"content_block":{"type":"tool_use","id":${JSON.stringify(call.id)},"name":${JSON.stringify(call.name)},"input":{}}}\n\n`,
      `event: content_block_delta\ndata: {"type":"content_block_delta","index":${index},"delta":{"type":"input_json_delta","partial_json":${JSON.stringify(JSON.stringify(call.input))}}}\n\n`,
      `event: content_block_stop\ndata: {"type":"content_block_stop","index":${index}}\n\n`,
    );
    index += 1;
  }
  parts.push(
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":4}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  );
  return parts.join("");
}

function textStream(text: string): string {
  return [
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_2","usage":{"input_tokens":10}}}\n\n',
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
    `event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":${JSON.stringify(text)}}}\n\n`,
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":3}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ].join("");
}

function scriptedSend(streams: string[]) {
  const bodies: string[] = [];
  const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
    const index = bodies.length;
    bodies.push(request.body);
    onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
    onEvent({ type: "head", status: 200, requestId: `req_${index + 1}` });
    onEvent({ type: "chunk", bytes: encoder.encode(streams[index] ?? textStream("Done.")) });
    onEvent({ type: "end" });
  };
  return { bodies, send };
}

function activeWorkspace(): HTMLElement {
  const panel = [...document.querySelectorAll<HTMLElement>(".tab-panel")].find(
    (el) => !el.hasAttribute("hidden"),
  );
  const workspace = panel?.querySelector<HTMLElement>(".rd-work");
  if (!workspace) throw new Error("No active workspace");
  return workspace;
}

function openPaneTab(name: RegExp): void {
  const head = activeWorkspace().querySelector<HTMLElement>(".rd-pane-head")!;
  fireEvent.click(within(head).getByRole("tab", { name }));
}

async function waitCard(): Promise<HTMLElement> {
  return waitFor(() => {
    const found = document.querySelector<HTMLElement>(".rd-write");
    if (!found) throw new Error("No card");
    return found;
  });
}

async function waitStep(text: string | RegExp): Promise<HTMLElement> {
  return waitFor(() => {
    for (const head of document.querySelectorAll<HTMLButtonElement>(
      ".rd-steps-head[aria-expanded='false']",
    )) {
      fireEvent.click(head);
    }
    const steps = [...document.querySelectorAll<HTMLElement>(".rd-step")];
    const found = steps.find((step) =>
      typeof text === "string" ? step.textContent?.includes(text) : text.test(step.textContent ?? ""),
    );
    if (!found) throw new Error(`No step matching ${String(text)}`);
    return found;
  });
}

beforeEach(() => {
  resetPrefsForTests();
  window.localStorage.clear();
  window.localStorage.setItem("grapple.chatNaming.v1", "off");
  clearChatFactsCache();
  clearThreadSummaryCache();
  settingsStore = "";
  undoStore.clear();
  mem = new MemoryLibrary();
  mem.seedFolder("Chats");
  mem.seedFolder("Chats/Chat");
  mem.seedFile("Chats/Chat/about.md", "# About\nA small project.\n");
  mem.desktopText = JSON.stringify({
    version: 1,
    pins: [{ path: "Chats", x: 0, y: 0 }],
    boxes: [],
  });
  vi.mocked(getAppInfo).mockResolvedValue({ name: "Grapple", version: "0.1.0" });
  vi.mocked(keyStatus).mockImplementation(async (provider: string) => provider === "anthropic");
  vi.mocked(saveKey).mockResolvedValue(undefined);
  vi.mocked(deleteKey).mockResolvedValue(undefined);
  vi.mocked(cancelSend).mockResolvedValue(undefined);
  vi.mocked(openRouterModels).mockResolvedValue('{"data":[]}');
  vi.mocked(libraryRoot).mockResolvedValue("/Users/test/Documents/Grapple");
  vi.mocked(libraryList).mockImplementation(async (dir) => mem.listEntries(dir));
  vi.mocked(libraryRead).mockImplementation(async (path) => mem.read(path));
  vi.mocked(libraryWrite).mockImplementation(async (path, contents) => mem.write(path, contents));
  vi.mocked(toolWrite).mockImplementation(async (path, contents) => mem.write(path, contents));
  vi.mocked(memoryRead).mockImplementation(async () => mem.memoryRead());
  vi.mocked(memoryWrite).mockImplementation(async (contents: string) => mem.memoryWrite(contents));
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

describe("stage 39: the remember tool", () => {
  it("asks first, Allow saves the fact, and the Memory tab shows it", async () => {
    mem.seedFile(CHAT_PATH, makeChat());
    const fake = scriptedSend([
      toolStream([
        {
          id: "toolu_1",
          name: "remember",
          input: { fact: "I prefer metric units." },
        },
      ]),
      textStream("Remembered it."),
    ]);
    renderApp(makeDeps({ send: fake.send }));
    await openChatFromHome("Chats", "Chat");
    openPaneTab(/memory/i);
    await sendNow("Remember that I prefer metric units");

    const card = await waitCard();
    expect(card.querySelector(".rd-write-title")?.textContent).toBe("Remember this?");
    expect(card.querySelector(".rd-write-fact")?.textContent).toBe("I prefer metric units.");
    expect(within(card).getByRole("button", { name: "Allow" })).toBeTruthy();
    expect(within(card).getByRole("button", { name: "Deny" })).toBeTruthy();
    expect(within(card).getByRole("button", { name: "Allow writes in this chat" })).toBeTruthy();
    expect(mem.memoryText).toBe("");

    fireEvent.click(within(card).getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(mem.memoryText).toContain("- I prefer metric units."));
    expect(mem.memoryText).toBe("# Memory\n\n- I prefer metric units.\n");
    await waitFor(() => expect(document.querySelector(".rd-write")).toBeNull());
    const step = await waitStep("Remembered");
    expect(step.textContent).toContain("remember");
    await waitFor(() => expect(screen.getByText("Remembered it.")).toBeTruthy());
    await waitFor(() =>
      expect(document.querySelector(".rd-mem-row .rd-mem-tx")?.textContent).toBe(
        "I prefer metric units.",
      ),
    );
    const parsed = parseChat(mem.read(CHAT_PATH));
    expect(parsed.ok).toBe(true);
  });

  it("shows remember in Trajectory and Undo forgets that line", async () => {
    mem.seedFile(CHAT_PATH, makeChat());
    const fake = scriptedSend([
      toolStream([
        {
          id: "toolu_1",
          name: "remember",
          input: { fact: "I prefer metric units." },
        },
      ]),
      textStream("Remembered it."),
    ]);
    renderApp(makeDeps({ send: fake.send }));
    await openChatFromHome("Chats", "Chat");
    await sendNow("Remember that I prefer metric units");
    const card = await waitCard();
    fireEvent.click(within(card).getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(mem.memoryText).toContain("- I prefer metric units."));
    const step = await waitStep("Remembered");
    await waitFor(() => expect(screen.getByText("Remembered it.")).toBeTruthy());
    openPaneTab(/receipt/i);
    await waitFor(() => {
      const names = [...document.querySelectorAll<HTMLElement>(".rd-traj-name")].map(
        (node) => node.textContent,
      );
      expect(names).toContain("remember I prefer metric units.");
    });
    const undo = within(step).getByRole("button", { name: "Undo" });
    fireEvent.click(undo);
    await waitFor(() => expect(mem.memoryText).not.toContain("I prefer metric units."));
    await waitFor(() => expect(step.textContent).toContain("undone"));
  });

  it("Allow writes in this chat applies later remember calls without a card", async () => {
    mem.seedFile(CHAT_PATH, makeChat());
    const fake = scriptedSend([
      toolStream([
        {
          id: "toolu_1",
          name: "remember",
          input: { fact: "I prefer metric units." },
        },
        {
          id: "toolu_2",
          name: "remember",
          input: { fact: "My timezone is CET." },
        },
      ]),
      textStream("Saved both."),
    ]);
    renderApp(makeDeps({ send: fake.send }));
    await openChatFromHome("Chats", "Chat");
    await sendNow("Remember these");
    const card = await waitCard();
    fireEvent.click(within(card).getByRole("button", { name: "Allow writes in this chat" }));
    await waitFor(() => expect(mem.memoryText).toContain("- I prefer metric units."));
    await waitFor(() => expect(mem.memoryText).toContain("- My timezone is CET."));
    await waitFor(() => expect(document.querySelector(".rd-write")).toBeNull());
    fireEvent.click(document.querySelector(".rd-steps-head[aria-expanded='false']") as HTMLElement);
    expect(document.querySelectorAll(".rd-step")).toHaveLength(2);
  });

  it("Deny keeps memory unchanged and tells the model", async () => {
    mem.seedFile(CHAT_PATH, makeChat());
    const fake = scriptedSend([
      toolStream([
        {
          id: "toolu_1",
          name: "remember",
          input: { fact: "I prefer metric units." },
        },
      ]),
      textStream("Okay."),
    ]);
    renderApp(makeDeps({ send: fake.send }));
    await openChatFromHome("Chats", "Chat");
    await sendNow("Remember this");
    const card = await waitCard();
    fireEvent.click(within(card).getByRole("button", { name: "Deny" }));
    await waitFor(() => expect(document.querySelector(".rd-write")).toBeNull());
    const step = await waitStep("denied");
    expect(step.dataset.state).toBe("denied");
    expect(mem.memoryText).toBe("");
    await waitFor(() => expect(screen.getByText("Okay.")).toBeTruthy());
    expect(fake.bodies[1]).toContain("The person denied this change.");
  });

  it("refuses with no card when memory is off in this chat", async () => {
    mem.seedFile(CHAT_PATH, makeChat({ memory: "off" }));
    const fake = scriptedSend([
      toolStream([
        {
          id: "toolu_1",
          name: "remember",
          input: { fact: "I prefer metric units." },
        },
      ]),
      textStream("Memory is off."),
    ]);
    renderApp(makeDeps({ send: fake.send }));
    await openChatFromHome("Chats", "Chat");
    await sendNow("Remember this");
    const step = await waitStep("Memory is off in this chat.");
    expect(step.dataset.state).toBe("error");
    expect(document.querySelector(".rd-write")).toBeNull();
    expect(mem.memoryText).toBe("");
    expect(memoryWrite).not.toHaveBeenCalled();
    expect(fake.bodies[1]).toContain("Memory is off in this chat.");
    expect(JSON.parse(fake.bodies[0]!).system).toBe(
      systemText(
        toolsGuide("Chats", true, true),
        undefined,
        aboutPrompt("# About\nA small project.\n")!,
      ),
    );
    expect(fake.bodies[0]).not.toContain("About the person you are helping");
  });

  it("refuses a duplicate ignoring case and surrounding spaces", async () => {
    mem.memoryText = "# Memory\n\n- I prefer metric units.\n";
    mem.seedFile(CHAT_PATH, makeChat());
    const fake = scriptedSend([
      toolStream([
        {
          id: "toolu_1",
          name: "remember",
          input: { fact: "  i prefer metric units.  " },
        },
      ]),
      textStream("Already knew that."),
    ]);
    renderApp(makeDeps({ send: fake.send }));
    await openChatFromHome("Chats", "Chat");
    await sendNow("Remember this");
    const step = await waitStep("Already remembered.");
    expect(step.dataset.state).toBe("error");
    expect(document.querySelector(".rd-write")).toBeNull();
    expect(mem.memoryText).toBe("# Memory\n\n- I prefer metric units.\n");
    expect(fake.bodies[1]).toContain("Already remembered.");
  });

  it("refuses a fact over the limit without asking", async () => {
    mem.seedFile(CHAT_PATH, makeChat());
    const fake = scriptedSend([
      toolStream([
        {
          id: "toolu_1",
          name: "remember",
          input: { fact: "x".repeat(281) },
        },
      ]),
      textStream("Too long."),
    ]);
    renderApp(makeDeps({ send: fake.send }));
    await openChatFromHome("Chats", "Chat");
    await sendNow("Remember this");
    const step = await waitStep("Keep it under 280 characters.");
    expect(step.dataset.state).toBe("error");
    expect(document.querySelector(".rd-write")).toBeNull();
    expect(mem.memoryText).toBe("");
    expect(fake.bodies[1]).toContain("Keep it under 280 characters.");
  });

  it("folds newlines in a remembered fact into spaces", async () => {
    mem.seedFile(CHAT_PATH, makeChat());
    const fake = scriptedSend([
      toolStream([
        {
          id: "toolu_1",
          name: "remember",
          input: { fact: "Line one\nLine two" },
        },
      ]),
      textStream("Done."),
    ]);
    renderApp(makeDeps({ send: fake.send }));
    await openChatFromHome("Chats", "Chat");
    await sendNow("Remember this");
    const card = await waitCard();
    expect(card.querySelector(".rd-write-fact")?.textContent).toBe("Line one Line two");
    fireEvent.click(within(card).getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(mem.memoryText).toContain("- Line one Line two"));
  });
});
