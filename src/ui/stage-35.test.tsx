// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import App from "./App";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import type { SendEvent, SendRequest } from "../core/providers/send-events";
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
  librarySize,
  libraryTrash,
  libraryTrashDelete,
  libraryTrashEmpty,
  libraryTrashList,
  libraryTrashPurge,
  libraryTrashRestore,
  libraryUntrash,
  libraryWrite,
  toolWrite,
  profilesRead,
  profilesWrite,
  settingsRead,
  settingsWrite,
  undoGet,
  undoPut,
} from "../ipc/library";
import { clearChatFactsCache } from "./files/chat-facts";
import { clearThreadSummaryCache } from "./files/thread-summary";
import { resetPrefsForTests } from "./prefs";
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
vi.mock("../ipc/attachments", () => ({
  attachmentPut: vi.fn(),
  attachmentGet: vi.fn(),
  attachmentPick: vi.fn(),
}));
vi.mock("../ipc/library", () => ({
  libraryRoot: vi.fn(),
  libraryList: vi.fn(),
  libraryRead: vi.fn(),
  librarySize: vi.fn(),
  libraryWrite: vi.fn(),
  libraryReadBytes: vi.fn(),
  toolWrite: vi.fn(),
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

const NOW = "2026-12-01T10:00:00.000Z";
const encoder = new TextEncoder();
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

function makeChat(options: { model?: { provider: string; id: string }; tools?: boolean } = {}): string {
  return JSON.stringify(
    {
      grapple: 2,
      id: "chat-tools",
      title: "Chat",
      createdAt: NOW,
      updatedAt: NOW,
      ...(options.tools === undefined ? {} : { tools: { files: options.tools } }),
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
  const base = Date.parse("2026-12-02T10:00:00.000Z");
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
    onEvent({ type: "chunk", bytes: encoder.encode(streams[index] ?? textStream("No more script.")) });
    onEvent({ type: "end" });
  };
  return { bodies, send };
}

async function openChatFromHome(folder: string, name: string): Promise<void> {
  const home = await screen.findByTestId("home-view");
  const folderRow = await waitFor(() => {
    const rows = [...home.querySelectorAll<HTMLElement>(".rd-frow")];
    if (rows.length === 0) throw new Error("No rows yet");
    const found =
      rows.find(
        (row) => row.querySelector(".rd-frow-name > span:last-child")?.textContent === `${folder}/`,
      ) ??
      rows.find(
        (item) => item.querySelector(".rd-frow-name > span:last-child")?.textContent === name,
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
      fireEvent.focus(composerInput());
    }
    typeInComposer(text);
  }
  await act(async () => {
    pressInComposer("Enter");
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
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

async function clickRecentPath(path: string): Promise<void> {
  const row = await waitFor(() => {
    const found = document.querySelector<HTMLElement>(
      `[data-testid="recent-chat"][data-path="${path}"]`,
    );
    if (!found) throw new Error(`No recent row ${path}`);
    return found;
  });
  await act(async () => {
    fireEvent.click(row);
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
  mem.seedFile("Chats/Chat/notes.md", "one\ntwo\nthree\n");
  mem.desktopText = JSON.stringify({
    version: 1,
    pins: [{ path: "Chats", x: 0, y: 0 }],
    boxes: [],
  });
  vi.mocked(getAppInfo).mockResolvedValue({ name: "Grapple", version: "0.1.0" });
  vi.mocked(keyStatus).mockImplementation(async (provider: string) =>
    provider === "anthropic" || provider === "openrouter",
  );
  vi.mocked(saveKey).mockResolvedValue(undefined);
  vi.mocked(deleteKey).mockResolvedValue(undefined);
  vi.mocked(cancelSend).mockResolvedValue(undefined);
  vi.mocked(openRouterModels).mockResolvedValue(OPENROUTER_FIXTURE);
  vi.mocked(libraryRoot).mockResolvedValue("/Users/test/Documents/Grapple");
  vi.mocked(libraryList).mockImplementation(async (dir) => mem.listEntries(dir));
  vi.mocked(libraryRead).mockImplementation(async (path) => mem.read(path));
  vi.mocked(librarySize).mockImplementation(async (path: string) => {
    const node = mem.nodes.get(path);
    if (!node || node.kind !== "file") throw { kind: "internal", message: "No such file." };
    return new TextEncoder().encode(node.text).length;
  });
  vi.mocked(libraryWrite).mockImplementation(async (path, contents) => mem.write(path, contents));
  vi.mocked(toolWrite).mockImplementation(async (path, contents) => mem.write(path, contents));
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

describe("stage 35: the Tools toggle", () => {
  it("is called Tools, disabled for models that can't use tools, and on by default", async () => {
    mem.seedFile("Chats/Chat.grapple.json", makeChat());
    renderApp();
    await openChatFromHome("Chats", "Chat");
    const toggle = await waitFor(
      () => screen.getByRole("button", { name: "Tools" }) as HTMLButtonElement,
    );
    expect(toggle.disabled).toBe(false);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(toggle.title).toBe(
      "Let the model read, search and edit files in this folder, read PDF and Word text, and save memory. You approve every change. It can also look at pages and images.",
    );

    fireEvent.click(document.querySelector(".t-composer .t-model") as HTMLButtonElement);
    fireEvent.click(await screen.findByRole("option", { name: /Plain/ }));
    await waitFor(() => {
      const plainToggle = screen.getByRole("button", { name: "Tools" }) as HTMLButtonElement;
      expect(plainToggle.disabled).toBe(true);
      expect(plainToggle.title).toBe("This model can't use tools.");
    });
  });

  it("flips aria-pressed and saves tools.files true and false", async () => {
    mem.seedFile("Chats/Chat.grapple.json", makeChat());
    renderApp();
    await openChatFromHome("Chats", "Chat");
    const toggle = await waitFor(
      () => screen.getByRole("button", { name: "Tools" }) as HTMLButtonElement,
    );
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute("aria-pressed")).toBe("false"));
    await waitFor(() => {
      const parsed = savedChat();
      expect(parsed.ok && parsed.chat.tools?.files).toBe(false);
    });
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute("aria-pressed")).toBe("true"));
    await waitFor(() => {
      const parsed = savedChat();
      expect(parsed.ok && parsed.chat.tools?.files).toBe(true);
    });
  });

  it("keeps a saved off value when the chat is reopened", async () => {
    mem.seedFile("Chats/Chat.grapple.json", makeChat({ tools: false }));
    renderApp();
    await openChatFromHome("Chats", "Chat");
    const toggle = await waitFor(
      () => screen.getByRole("button", { name: "Tools" }) as HTMLButtonElement,
    );
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
  });

  it("disables the toggle on an OpenRouter model without tools and enables it on one with tools", async () => {
    mem.seedFile("Chats/Chat.grapple.json", makeChat());
    renderApp();
    await openChatFromHome("Chats", "Chat");
    const modelButton = await waitFor(
      () => document.querySelector(".t-composer .t-model") as HTMLButtonElement,
    );
    fireEvent.click(modelButton);
    fireEvent.click(await screen.findByRole("option", { name: /Plain/ }));
    await waitFor(() => {
      const toggle = screen.getByRole("button", { name: "Tools" }) as HTMLButtonElement;
      expect(toggle.disabled).toBe(true);
      expect(toggle.title).toBe("This model can't use tools.");
    });
    fireEvent.click(document.querySelector(".t-composer .t-model") as HTMLButtonElement);
    fireEvent.click(await screen.findByRole("option", { name: /Tools/ }));
    await waitFor(() => {
      const toggle = screen.getByRole("button", { name: "Tools" }) as HTMLButtonElement;
      expect(toggle.disabled).toBe(false);
    });
  });
});

describe("stage 35: reads and writes", () => {
  it("reads without asking and shows one quiet step line", async () => {
    mem.seedFile("Chats/Chat.grapple.json", makeChat({ tools: true }));
    const fake = scriptedSend([
      toolStream([{ id: "toolu_1", name: "read_file", input: { path: "about.md" } }]),
      textStream("It says hi."),
    ]);
    renderApp(makeDeps({ send: fake.send }));
    await openChatFromHome("Chats", "Chat");
    await sendNow("Read about");
    const step = await waitStep(/about\.md/);
    expect(step.dataset.state).toBe("done");
    expect(step.textContent).toContain("read");
    expect(document.querySelector(".rd-write")).toBeNull();
    expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
    await waitFor(() => expect(screen.getByText("It says hi.")).toBeTruthy());
    expect(fake.bodies).toHaveLength(2);
    expect(fake.bodies[1]).toContain("A small project.");
  });

  it("shows the write card, applies Allow, then the made line opens the file", async () => {
    mem.seedFile("Chats/Chat.grapple.json", makeChat({ tools: true }));
    const fake = scriptedSend([
      toolStream([
        {
          id: "toolu_1",
          name: "create_file",
          input: { path: "new-notes.md", content: "line one\nline two\n" },
        },
      ]),
      textStream("Created it."),
    ]);
    renderApp(makeDeps({ send: fake.send }));
    await openChatFromHome("Chats", "Chat");
    await sendNow("Make a note");
    const card = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(".rd-write");
      if (!found) throw new Error("No write card");
      return found;
    });
    expect(card.textContent).toContain("new-notes.md");
    expect(card.querySelector(".rd-write-count")?.textContent).toBe("2 lines");
    expect(card.querySelectorAll(".rd-diff-line--add")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Allow writes in this chat" })).toBeTruthy();
    fireEvent.click(within(card).getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(mem.has("Chat/new-notes.md")).toBe(true));
    await waitFor(() => expect(document.querySelector(".rd-write")).toBeNull());
    const step = await waitStep(/new-notes\.md/);
    expect(step.textContent).toContain("created");
    const madeFile = await waitFor(() => {
      const found = document.querySelector<HTMLButtonElement>(".rd-made-file .rd-made-name");
      if (!found) throw new Error("No made file");
      return found;
    });
    expect(madeFile.closest(".rd-made-file")?.textContent).toContain("new-notes.md");
    expect(madeFile.disabled).toBe(false);
    await act(async () => {
      fireEvent.click(madeFile);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => {
      const tab = screen.getByRole("tab", { name: "new-notes.md" });
      expect(tab).toBeTruthy();
    });
    const pane = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(".rd-right .rd-doc-read");
      if (!found) throw new Error("No rendered file");
      return found;
    });
    expect(pane.textContent).toContain("line one");
    expect(pane.textContent).toContain("line two");
  });

  it("Deny tells the model and the reply continues", async () => {
    mem.seedFile("Chats/Chat.grapple.json", makeChat({ tools: true }));
    const fake = scriptedSend([
      toolStream([
        { id: "toolu_1", name: "create_file", input: { path: "nope.md", content: "no" } },
      ]),
      textStream("Okay, I won't."),
    ]);
    renderApp(makeDeps({ send: fake.send }));
    await openChatFromHome("Chats", "Chat");
    await sendNow("Make it");
    const card = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(".rd-write");
      if (!found) throw new Error("No write card");
      return found;
    });
    fireEvent.click(within(card).getByRole("button", { name: "Deny" }));
    await waitFor(() => expect(document.querySelector(".rd-write")).toBeNull());
    const step = await waitStep(/nope\.md/);
    expect(step.dataset.state).toBe("denied");
    expect(step.textContent).toContain("denied");
    expect(mem.has("Chat/nope.md")).toBe(false);
    await waitFor(() => expect(screen.getByText("Okay, I won't.")).toBeTruthy());
    expect(fake.bodies[1]).toContain("The person denied this change.");
  });

  it("shows the edit diff lines and Undo restores the previous text", async () => {
    mem.seedFile("Chats/Chat.grapple.json", makeChat({ tools: true }));
    const fake = scriptedSend([
      toolStream([
        {
          id: "toolu_1",
          name: "edit_file",
          input: { path: "notes.md", old_text: "two", new_text: "TWO" },
        },
      ]),
      textStream("Edited."),
    ]);
    renderApp(makeDeps({ send: fake.send }));
    await openChatFromHome("Chats", "Chat");
    await sendNow("Change two");
    const card = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(".rd-write");
      if (!found) throw new Error("No write card");
      return found;
    });
    expect(card.querySelector(".rd-write-count")?.textContent).toBe("+1 −1");
    expect(card.querySelector(".rd-diff-line--hunk")?.textContent).toContain("@@");
    expect(card.querySelector(".rd-diff-line--del")?.textContent).toContain("-two");
    expect(card.querySelector(".rd-diff-line--add")?.textContent).toContain("+TWO");
    fireEvent.click(within(card).getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(mem.read("Chat/notes.md")).toBe("one\nTWO\nthree\n"));
    const step = await waitStep(/notes\.md/);
    fireEvent.click(within(step).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(mem.read("Chat/notes.md")).toBe("one\ntwo\nthree\n"));
    await waitFor(() =>
      expect(document.querySelector<HTMLElement>(".rd-step[data-state='undone']")).toBeTruthy(),
    );
    await waitFor(() => {
      const parsed = savedChat();
      if (!parsed.ok) throw new Error("bad chat");
      const call = parsed.chat.messages.flatMap((message) => message.rounds ?? [])[0]?.calls[0];
      expect(call?.state).toBe("undone");
    });
  });

  it("replace_file shows the whole-file diff, writes on Allow, and Undo restores the old text", async () => {
    mem.seedFile("Chats/Chat.grapple.json", makeChat({ tools: true }));
    const fake = scriptedSend([
      toolStream([
        {
          id: "toolu_1",
          name: "replace_file",
          input: { path: "notes.md", content: "one\nTWO\nthree\n" },
        },
      ]),
      textStream("Replaced."),
    ]);
    renderApp(makeDeps({ send: fake.send }));
    await openChatFromHome("Chats", "Chat");
    await sendNow("Rewrite notes");
    const card = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(".rd-write");
      if (!found) throw new Error("No write card");
      return found;
    });
    expect(card.textContent).toContain("notes.md");
    expect(card.querySelector(".rd-write-count")?.textContent).toBe("+1 −1");
    expect(card.querySelector(".rd-diff-line--del")?.textContent).toContain("-two");
    expect(card.querySelector(".rd-diff-line--add")?.textContent).toContain("+TWO");
    fireEvent.click(within(card).getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(mem.read("Chat/notes.md")).toBe("one\nTWO\nthree\n"));
    const step = await waitStep(/notes\.md/);
    expect(step.textContent).toContain("replaced");
    fireEvent.click(within(step).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(mem.read("Chat/notes.md")).toBe("one\ntwo\nthree\n"));
  });

  it("refuses Undo when the file changed after the edit", async () => {
    mem.seedFile("Chats/Chat.grapple.json", makeChat({ tools: true }));
    const fake = scriptedSend([
      toolStream([
        {
          id: "toolu_1",
          name: "edit_file",
          input: { path: "notes.md", old_text: "two", new_text: "TWO" },
        },
      ]),
      textStream("Edited."),
    ]);
    renderApp(makeDeps({ send: fake.send }));
    await openChatFromHome("Chats", "Chat");
    await sendNow("Change two");
    const card = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(".rd-write");
      if (!found) throw new Error("No write card");
      return found;
    });
    fireEvent.click(within(card).getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(screen.getByText("Edited.")).toBeTruthy());
    const step = await waitStep(/notes\.md/);
    mem.write("Chat/notes.md", "someone else changed it");
    fireEvent.click(within(step).getByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(
        screen.getByText("This file changed after the edit. Undo would lose those changes."),
      ).toBeTruthy(),
    );
    expect(mem.read("Chat/notes.md")).toBe("someone else changed it");
    expect(step.dataset.state).toBe("done");
  });

  it("Undo of a created file moves it to the Trash and disables the made file", async () => {
    mem.seedFile("Chats/Chat.grapple.json", makeChat({ tools: true }));
    const fake = scriptedSend([
      toolStream([
        { id: "toolu_1", name: "create_file", input: { path: "temp.md", content: "hi" } },
      ]),
      textStream("Done."),
    ]);
    renderApp(makeDeps({ send: fake.send }));
    await openChatFromHome("Chats", "Chat");
    await sendNow("Create temp");
    const card = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(".rd-write");
      if (!found) throw new Error("No write card");
      return found;
    });
    fireEvent.click(within(card).getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(screen.getByText("Done.")).toBeTruthy());
    const madeFile = await waitFor(() => {
      const found = document.querySelector<HTMLButtonElement>(".rd-made-file .rd-made-name");
      if (!found) throw new Error("No made file");
      return found;
    });
    expect(madeFile.disabled).toBe(false);
    const undo = await waitFor(() => {
      const found = document.querySelector<HTMLButtonElement>(".rd-made-file .rd-made-undo");
      if (!found) throw new Error("No Undo on the file tile");
      return found;
    });
    fireEvent.click(undo);
    await waitFor(() => expect(mem.has("Chat/temp.md")).toBe(false));
    expect(mem.trashCalls).toContain("Chat/temp.md");
    await waitFor(() => {
      const madeNow = document.querySelector<HTMLElement>(".rd-made-file");
      expect(madeNow?.hasAttribute("data-missing")).toBe(true);
      expect(
        (madeNow?.querySelector(".rd-made-name") as HTMLButtonElement | null)?.disabled,
      ).toBe(true);
      expect(madeNow?.textContent).toContain("undone");
    });
  });

  it("Allow writes in this chat applies the next write and clears when the tab closes", async () => {
    mem.seedFile("Chats/Chat.grapple.json", makeChat({ tools: true }));
    const fake = scriptedSend([
      toolStream([
        {
          id: "toolu_1",
          name: "edit_file",
          input: { path: "notes.md", old_text: "one", new_text: "ONE" },
        },
      ]),
      toolStream([
        {
          id: "toolu_2",
          name: "edit_file",
          input: { path: "notes.md", old_text: "two", new_text: "TWO" },
        },
      ]),
      textStream("Edited both."),
      toolStream([
        {
          id: "toolu_3",
          name: "edit_file",
          input: { path: "notes.md", old_text: "three", new_text: "THREE" },
        },
      ]),
      textStream("Edited after reopen."),
    ]);
    renderApp(makeDeps({ send: fake.send }));
    await openChatFromHome("Chats", "Chat");
    await sendNow("Edit notes");
    const card = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(".rd-write");
      if (!found) throw new Error("No write card");
      return found;
    });
    fireEvent.click(within(card).getByRole("button", { name: "Allow writes in this chat" }));
    await waitFor(() => expect(mem.read("Chat/notes.md")).toBe("ONE\nTWO\nthree\n"));
    await waitFor(() => expect(screen.getByText("Edited both.")).toBeTruthy());
    for (const head of document.querySelectorAll<HTMLButtonElement>(
      ".rd-steps-head[aria-expanded='false']",
    )) {
      fireEvent.click(head);
    }
    expect(screen.getByText("Allowed for this chat.")).toBeTruthy();
    expect(document.querySelector(".rd-write")).toBeNull();

    fireEvent.click(document.querySelector(".rd-tab-close") as HTMLElement);
    await waitFor(() => expect(document.querySelectorAll(".rd-tab").length).toBe(0));
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    await clickRecentPath("Chat/Chat.grapple.json");
    await sendNow("Edit again");
    await waitFor(() => expect(document.querySelector(".rd-write")).toBeTruthy());
    expect(mem.read("Chat/notes.md")).toBe("ONE\nTWO\nthree\n");
  });

  it("shows the nudge line after 15 tool calls and keeps going", async () => {
    mem.seedFile("Chats/Chat.grapple.json", makeChat({ tools: true }));
    const calls = Array.from({ length: 15 }, (_, index) => ({
      id: `toolu_${index}`,
      name: "read_file",
      input: { path: "about.md" },
    }));
    const fake = scriptedSend([toolStream(calls), textStream("Done after 15.")]);
    renderApp(makeDeps({ send: fake.send }));
    await openChatFromHome("Chats", "Chat");
    await sendNow("Read a lot");
    await waitFor(() =>
      expect(document.querySelector(".rd-nudge")?.textContent).toBe(
        "15 tool calls so far. Stop is always available.",
      ),
    );
    for (const head of document.querySelectorAll<HTMLButtonElement>(
      ".rd-steps-head[aria-expanded='false']",
    )) {
      fireEvent.click(head);
    }
    await waitFor(() =>
      expect(document.querySelectorAll(".rd-step")).toHaveLength(15),
    );
    await waitFor(() => expect(screen.getByText("Done after 15.")).toBeTruthy());
    expect(fake.bodies).toHaveLength(2);
  });

  it("lists a created file under its chat, hides it from its folder, and removes it on Undo", async () => {
    mem.seedFile("Chats/Chat.grapple.json", makeChat({ tools: true }));
    const fake = scriptedSend([
      toolStream([
        { id: "toolu_1", name: "create_file", input: { path: "sidebar.md", content: "hi" } },
      ]),
      textStream("Done."),
    ]);
    renderApp(makeDeps({ send: fake.send }));
    await openChatFromHome("Chats", "Chat");
    await sendNow("Make a file");
    const card = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(".rd-write");
      if (!found) throw new Error("No write card");
      return found;
    });
    fireEvent.click(within(card).getByRole("button", { name: "Allow" }));
    const madeRow = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(
        '.rd-row--made[data-made-path="Chat/sidebar.md"]',
      );
      if (!found) throw new Error("No made row");
      return found;
    });
    expect(madeRow.textContent).toContain("sidebar.md");
    expect(madeRow.querySelector('[data-icon="file-md-16"]')).toBeTruthy();
    const folderRows = [...document.querySelectorAll<HTMLElement>(".rd-row:not(.rd-row--made) .rd-row-name")];
    expect(folderRows.some((row) => row.textContent === "sidebar.md")).toBe(false);
    expect(
      [...document.querySelectorAll<HTMLElement>(".rd-row-name")].filter(
        (row) => row.textContent === "sidebar.md",
      ),
    ).toHaveLength(1);

    await waitFor(() => expect(screen.getByText("Done.")).toBeTruthy());
    const replyText = document.querySelector<HTMLElement>('[data-testid="reply-text"]');
    const made = document.querySelector<HTMLElement>(".rd-made");
    expect(replyText).toBeTruthy();
    expect(made).toBeTruthy();
    expect(
      replyText!.compareDocumentPosition(made!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    fireEvent.click(
      document.querySelector<HTMLButtonElement>(".rd-made .rd-made-undo") as HTMLButtonElement,
    );
    await waitFor(() =>
      expect(
        document.querySelector('.rd-row--made[data-made-path="Chat/sidebar.md"]'),
      ).toBeNull(),
    );
    await waitFor(() => {
      const parsed = savedChat();
      expect(
        parsed.ok && parsed.chat.made?.some((item) => item.path === "Chat/sidebar.md") === true,
      ).toBe(false);
    });
  });

  it("lists a file made in a side thread under that thread's row", async () => {
    const raw = JSON.parse(
      readFileSync(`${process.cwd()}/tests/fixtures/chat-v2-branched.grapple.json`, "utf8"),
    ) as {
      tools?: unknown;
      filesDir?: string;
      threads: Array<{ model: { provider: string; id: string } }>;
    };
    raw.tools = { files: true };
    raw.filesDir = "Chats/Chat";
    for (const thread of raw.threads) {
      thread.model = { provider: "anthropic", id: "claude-opus-5-5" };
    }
    mem.seedFile("Chats/Chat.grapple.json", JSON.stringify(raw, null, 2));
    const fake = scriptedSend([
      toolStream([
        { id: "toolu_1", name: "create_file", input: { path: "thread-note.md", content: "hi" } },
      ]),
      textStream("Done."),
    ]);
    renderApp(makeDeps({ send: fake.send }));
    await openChatFromHome("Chats", "Chat");
    const threadRow = await waitFor(() => {
      const found = [...document.querySelectorAll<HTMLElement>(".rd-row--thread")].find((row) =>
        row.textContent?.includes("Make it shorter"),
      );
      if (!found) throw new Error("No side thread row");
      return found;
    });
    fireEvent.click(threadRow);
    await waitFor(() => {
      const selected = [...document.querySelectorAll<HTMLElement>(".rd-row--thread")].find(
        (row) =>
          row.textContent?.includes("Make it shorter") &&
          row.getAttribute("aria-selected") === "true",
      );
      if (!selected) throw new Error("Side thread is not selected");
      return selected;
    });
    await sendNow("Make a thread file");
    const card = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(".rd-write");
      if (!found) throw new Error("No write card");
      return found;
    });
    fireEvent.click(within(card).getByRole("button", { name: "Allow" }));
    const madeRow = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(
        '.rd-row--made[data-made-path="Chat/thread-note.md"]',
      );
      if (!found) throw new Error("No made row under thread");
      return found;
    });
    expect(madeRow.previousElementSibling?.classList.contains("rd-row--thread")).toBe(true);
    await waitFor(() => {
      const parsed = savedChat();
      if (!parsed.ok) throw new Error("bad chat");
      expect(
        parsed.chat.made?.find((item) => item.path === "Chat/thread-note.md")?.threadId,
      ).toBe("thread-make-it-shorter");
    });
  });

  it("Stop while a write waits denies it and sends nothing more", async () => {
    mem.seedFile("Chats/Chat.grapple.json", makeChat({ tools: true }));
    const fake = scriptedSend([
      toolStream([
        { id: "toolu_1", name: "create_file", input: { path: "stopped.md", content: "no" } },
      ]),
      textStream("Should never be sent."),
    ]);
    renderApp(makeDeps({ send: fake.send }));
    await openChatFromHome("Chats", "Chat");
    await sendNow("Create stopped");
    await waitFor(() => expect(document.querySelector(".rd-write")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(document.querySelector(".rd-write")).toBeNull());
    expect(mem.has("Chat/stopped.md")).toBe(false);
    expect(fake.bodies).toHaveLength(1);
    const step = await waitStep("denied");
    expect(step.dataset.state).toBe("denied");
  });
});

describe("stage 41 fix round: a chat selection stays in the chat", () => {
  it("adds is-selecting-chat on pointerdown in the message list and removes it on pointerup and cancel", async () => {
    mem.seedFile("Chats/Chat.grapple.json", makeChat());
    renderApp();
    await openChatFromHome("Chats", "Chat");
    const work = document.querySelector<HTMLElement>(".rd-work")!;
    const thread = document.querySelector<HTMLElement>(".t-thread")!;
    fireEvent.pointerDown(thread, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
    expect(work.classList.contains("is-selecting-chat")).toBe(true);
    fireEvent.pointerUp(thread, { clientX: 10, clientY: 10, pointerId: 1 });
    expect(work.classList.contains("is-selecting-chat")).toBe(false);

    fireEvent.pointerDown(thread, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
    expect(work.classList.contains("is-selecting-chat")).toBe(true);
    fireEvent.pointerCancel(thread, { pointerId: 1 });
    expect(work.classList.contains("is-selecting-chat")).toBe(false);
  });

  it("does not add is-selecting-chat for a pointerdown in the composer", async () => {
    mem.seedFile("Chats/Chat.grapple.json", makeChat());
    renderApp();
    await openChatFromHome("Chats", "Chat");
    const work = document.querySelector<HTMLElement>(".rd-work")!;
    const composer = document.querySelector<HTMLElement>(".t-composer")!;
    fireEvent.pointerDown(composer, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
    expect(work.classList.contains("is-selecting-chat")).toBe(false);
    fireEvent.pointerUp(composer, { clientX: 10, clientY: 10, pointerId: 1 });
  });
});
