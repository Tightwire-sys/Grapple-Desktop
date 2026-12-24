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
import type { ChatFile } from "../core/chat-file";
import { parseResult } from "../core/tools/envelope";
import { getAppInfo } from "../ipc/app";
import { deleteKey, keyStatus, saveKey } from "../ipc/keys";
import { cancelSend } from "../ipc/send";
import { openRouterModels } from "../ipc/openrouter";
import { toolSearch } from "../ipc/search";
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
vi.mock("../ipc/search", () => ({ toolSearch: vi.fn() }));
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
const encoder = new TextEncoder();

let mem: MemoryLibrary;
let settingsStore = "";
const undoStore = new Map<string, string>();

function makeChat(
  title: string,
  options: { tools?: boolean; filesDir?: string; made?: ChatFile["made"] } = {},
): ChatFile {
  return {
    grapple: 2,
    id: `chat-${title.toLowerCase()}`,
    title,
    createdAt: NOW,
    updatedAt: NOW,
    tools: { files: options.tools ?? true },
    ...(options.filesDir === undefined ? {} : { filesDir: options.filesDir }),
    ...(options.made === undefined ? {} : { made: options.made }),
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
  };
}

function seedChat(path: string, chat: ChatFile): void {
  const slash = path.lastIndexOf("/");
  const dir = slash === -1 ? "" : path.slice(0, slash);
  if (dir.length > 0 && !mem.has(dir)) {
    let current = "";
    for (const part of dir.split("/")) {
      current = current.length === 0 ? part : `${current}/${part}`;
      if (!mem.has(current)) mem.seedFolder(current);
    }
  }
  mem.seedFile(path, JSON.stringify(chat, null, 2));
}

function makeDeps(send: ReplyDeps["send"]): ReplyDeps {
  let next = 0;
  return {
    now: () => NOW,
    sleep: async () => {},
    newId: () => `id-${++next}`,
    send,
  };
}

function renderApp(deps: ReplyDeps) {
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

function toolResultContents(body: string): string[] {
  const parsed = JSON.parse(body) as {
    messages?: Array<{ content?: unknown }>;
  };
  const out: string[] = [];
  for (const message of parsed.messages ?? []) {
    if (!Array.isArray(message.content)) continue;
    for (const block of message.content as Array<Record<string, unknown>>) {
      if (block.type === "tool_result" && typeof block.content === "string") {
        out.push(block.content);
      }
    }
  }
  return out;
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

async function sendNow(text: string): Promise<void> {
  const activeEditor = document.querySelector<HTMLElement>(
    ".tab-panel:not([hidden]) .t-composer-input",
  );
  if (activeEditor) fireEvent.focus(activeEditor);
  typeInComposer(text);
  await act(async () => {
    pressInComposer("Enter");
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function waitWriteCard(): Promise<HTMLElement> {
  return waitFor(() => {
    const card = document.querySelector<HTMLElement>(".rd-write");
    if (!card) throw new Error("No write card");
    return card;
  });
}

function activeTopTab(): HTMLElement {
  const top = within(screen.getByRole("tablist", { name: "Tabs" }));
  const selected = top
    .getAllByRole("tab")
    .find((tab) => tab.getAttribute("aria-selected") === "true");
  if (!selected) throw new Error("No selected top tab");
  return selected;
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

function savedChatAt(path: string): ChatFile {
  const raw = [...mem.writes].reverse().find((write) => write.path === path);
  const text = raw?.contents ?? mem.read(path);
  const parsed = parseChat(text);
  if (!parsed.ok) throw new Error(parsed.error.message);
  return parsed.chat;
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
  mem.desktopText = JSON.stringify({ version: 1, pins: [{ path: "Chats", x: 0, y: 0 }], boxes: [] });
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
  vi.mocked(toolSearch).mockImplementation(async (root, path, query) => {
    if (!mem.has(root)) throw { kind: "internal", message: "No such folder." };
    const base = path.length > 0 ? `${root}/${path}` : root;
    const hits: Array<{ path: string; line: number; text: string }> = [];
    for (const [filePath, node] of mem.nodes) {
      if (node.kind !== "file") continue;
      if (!filePath.startsWith(`${base}/`)) continue;
      node.text.split("\n").forEach((line, at) => {
        if (line.toLowerCase().includes(query.toLowerCase())) {
          hits.push({ path: filePath.slice(base.length + 1), line: at + 1, text: line });
        }
      });
    }
    return { hits, stopped: false };
  });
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

describe("stage 43: a folder per chat in Chats", () => {
  it("shows the first-write card for a Chats chat", async () => {
    seedChat("Chats/Alpha.grapple.json", makeChat("Alpha"));
    const fake = scriptedSend([
      toolStream([
        { id: "c1", name: "create_file", input: { path: "notes.md", content: "alpha-only" } },
      ]),
      textStream("Alpha made."),
    ]);
    renderApp(makeDeps(fake.send));
    await openChatFromHome("Chats", "Alpha");
    await sendNow("Alpha");
    const alphaCard = await waitWriteCard();
    expect(alphaCard.textContent).toContain("Alpha/notes.md");
    expect(alphaCard.textContent).toContain("New folder for this chat");
    expect(alphaCard.textContent).toContain("Alpha/");
    expect(alphaCard.textContent).toContain(
      "Grapple will make this folder in your library, move this chat into it, and save notes.md there. Files this chat makes from now on go in this folder too.",
    );
    fireEvent.click(within(alphaCard).getByRole("button", { name: "Deny" }));
    await waitFor(() => expect(mem.has("Chats/Alpha.grapple.json")).toBe(true));
    expect(mem.has("Alpha")).toBe(false);
  });

  it("moves Alpha out of Chats into its own folder", async () => {
    seedChat("Chats/Alpha.grapple.json", makeChat("Alpha"));
    const fake = scriptedSend([
      toolStream([
        { id: "c1", name: "create_file", input: { path: "notes.md", content: "alpha-only" } },
      ]),
      textStream("Alpha made."),
    ]);
    renderApp(makeDeps(fake.send));

    await openChatFromHome("Chats", "Alpha");
    await sendNow("Alpha");
    const alphaCard = await waitWriteCard();
    fireEvent.click(within(alphaCard).getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(mem.read("Alpha/notes.md")).toBe("alpha-only"));
    await waitFor(() => expect(mem.has("Alpha/Alpha.grapple.json")).toBe(true));
    expect(mem.has("Chats/Alpha.grapple.json")).toBe(false);
    await waitFor(() => expect(screen.getByText("Alpha made.")).toBeTruthy());
    await clickRecentPath("Alpha/Alpha.grapple.json");
  });

  it("keeps Alpha's lists, search and reads inside Alpha and away from Beta", async () => {
    mem.seedFolder("Alpha");
    mem.seedFile("Alpha/about.md", "");
    mem.seedFile("Alpha/notes.md", "alpha-only");
    seedChat("Alpha/Alpha.grapple.json", makeChat("Alpha"));
    mem.seedFolder("Beta");
    mem.seedFile("Beta/about.md", "");
    mem.seedFile("Beta/notes.md", "beta-only");
    seedChat("Beta/Beta.grapple.json", makeChat("Beta"));
    const fake = scriptedSend([
      toolStream([
        { id: "a1", name: "list_files", input: {} },
        { id: "a2", name: "search_files", input: { query: "beta-only" } },
        { id: "a3", name: "read_file", input: { path: "notes.md" } },
        { id: "a4", name: "read_file", input: { path: "../Beta/notes.md" } },
      ]),
      textStream("Alpha inspected."),
    ]);
    renderApp(makeDeps(fake.send));
    await openChatFromHome("Alpha", "Alpha");
    await sendNow("inspect alpha");
    await waitFor(() => expect(screen.getByText("Alpha inspected.")).toBeTruthy());
    const alphaResults = toolResultContents(fake.bodies[1]!)
      .slice(-4)
      .map((content) => parseResult(content));
    expect(alphaResults[0]).toMatchObject({ status: "ok", meta: "entries=3/3" });
    expect(alphaResults[0]!.payload).toContain("notes.md");
    expect(alphaResults[0]!.payload).toContain("Alpha.grapple.json");
    expect(alphaResults[1]).toMatchObject({ status: "ok", meta: "hits=0" });
    expect(alphaResults[2]).toMatchObject({ status: "ok", payload: "alpha-only" });
    expect(alphaResults[3]).toMatchObject({ status: "error", code: "PATH_OUTSIDE" });
    const alphaListing = alphaResults[0]!.payload;
    expect(alphaListing).not.toContain("Beta");
    expect(alphaListing).not.toContain("Beta.grapple.json");
  });

  it("isolates Beta's files, listings, searches and chat file from Alpha", async () => {
    mem.seedFolder("Alpha");
    mem.seedFile("Alpha/about.md", "");
    mem.seedFile("Alpha/notes.md", "alpha-only");
    seedChat("Alpha/Alpha.grapple.json", makeChat("Alpha"));
    seedChat("Chats/Beta.grapple.json", makeChat("Beta"));
    const fake = scriptedSend([
      toolStream([
        { id: "c2", name: "create_file", input: { path: "notes.md", content: "beta-only" } },
      ]),
      textStream("Beta made."),
      toolStream([
        { id: "b1", name: "list_files", input: {} },
        { id: "b2", name: "search_files", input: { query: "alpha-only" } },
        { id: "b3", name: "read_file", input: { path: "notes.md" } },
      ]),
      textStream("Beta inspected."),
    ]);
    renderApp(makeDeps(fake.send));

    await openChatFromHome("Chats", "Beta");
    await sendNow("Beta");
    const betaCard = await waitWriteCard();
    expect(betaCard.textContent).toContain("Beta/notes.md");
    fireEvent.click(within(betaCard).getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(mem.read("Beta/notes.md")).toBe("beta-only"));
    await waitFor(() => expect(mem.has("Beta/Beta.grapple.json")).toBe(true));
    expect(mem.has("Chats/Beta.grapple.json")).toBe(false);
    await waitFor(() => expect(screen.getByText("Beta made.")).toBeTruthy());

    await clickRecentPath("Beta/Beta.grapple.json");
    await sendNow("inspect beta");
    await waitFor(() => expect(screen.getByText("Beta inspected.")).toBeTruthy());
    const betaResults = toolResultContents(fake.bodies[3]!)
      .slice(-3)
      .map((content) => parseResult(content));
    expect(betaResults[0]).toMatchObject({ status: "ok", meta: "entries=3/3" });
    expect(betaResults[0]!.payload).toContain("notes.md");
    expect(betaResults[0]!.payload).toContain("Beta.grapple.json");
    expect(betaResults[1]).toMatchObject({ status: "ok", meta: "hits=0" });
    expect(betaResults[2]).toMatchObject({ status: "ok", payload: "beta-only" });
    expect(betaResults[0]!.payload).not.toContain("Alpha");
  });

  it("gives an empty listing and NOT_FOUND before the chat's folder exists", async () => {
    seedChat("Chats/Empty.grapple.json", makeChat("Empty"));
    const fake = scriptedSend([
      toolStream([
        { id: "e1", name: "list_files", input: {} },
        { id: "e2", name: "read_file", input: { path: "missing.md" } },
        { id: "e3", name: "search_files", input: { query: "anything" } },
      ]),
      textStream("Done."),
    ]);
    renderApp(makeDeps(fake.send));
    await openChatFromHome("Chats", "Empty");
    await sendNow("inspect");
    await waitFor(() => expect(screen.getByText("Done.")).toBeTruthy());
    const results = toolResultContents(fake.bodies[1]!).map((content) => parseResult(content));
    expect(results[0]).toMatchObject({ status: "ok", meta: "entries=0/0" });
    expect(results[1]).toMatchObject({ status: "error", code: "NOT_FOUND" });
    expect(results[2]).toMatchObject({ status: "ok", meta: "hits=0" });
    expect(mem.has("Chats/Empty")).toBe(false);
    expect(mem.has("Empty")).toBe(false);
    expect(savedChatAt("Chats/Empty.grapple.json").filesDir).toBeUndefined();
  });

  it("moves into a unique top-level folder on the first write, and a rename keeps the folder", async () => {
    mem.seedFolder("Chat");
    seedChat("Chats/Start.grapple.json", makeChat("Chat"));
    const fake = scriptedSend([
      toolStream([
        { id: "u1", name: "create_file", input: { path: "notes.md", content: "kept" } },
      ]),
      textStream("Done."),
    ]);
    renderApp(makeDeps(fake.send));
    await openChatFromHome("Chats", "Start");
    await sendNow("Chat");
    const card = await waitWriteCard();
    expect(card.textContent).toContain("Chat 2/notes.md");
    expect(card.textContent).toContain("New folder for this chat");
    expect(card.textContent).toContain("Chat 2/");
    expect(card.textContent).toContain(
      "Grapple will make this folder in your library, move this chat into it, and save notes.md there. Files this chat makes from now on go in this folder too.",
    );
    fireEvent.click(within(card).getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(mem.read("Chat 2/notes.md")).toBe("kept"));
    await waitFor(() => expect(mem.has("Chat 2/Start.grapple.json")).toBe(true));
    expect(savedChatAt("Chat 2/Start.grapple.json").filesDir).toBeUndefined();
    expect(mem.has("Chats/Start.grapple.json")).toBe(false);

    const title = await waitFor(() => document.querySelector<HTMLElement>(".t-title") as HTMLElement);
    fireEvent.doubleClick(title);
    const input = await screen.findByLabelText("Chat title");
    fireEvent.change(input, { target: { value: "Renamed" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(mem.has("Chat 2/Renamed.grapple.json")).toBe(true));
    expect(mem.has("Chat 2/Start.grapple.json")).toBe(false);
    expect(mem.read("Chat 2/notes.md")).toBe("kept");
  });

  it("keeps a stage 43 filesDir until the next write, then moves it and the chat to the top level", async () => {
    seedChat(
      "Chats/Trip.grapple.json",
      makeChat("Trip", {
        filesDir: "Chats/Trip",
        made: [{ path: "Chats/Trip/old.md", threadId: "main", messageId: "m1" }],
      }),
    );
    mem.seedFolder("Chats/Trip");
    mem.seedFile("Chats/Trip/about.md", "Trip rules.");
    mem.seedFile("Chats/Trip/old.md", "old note");
    mem.seedFile("Chats/about.md", "Plain chats rules.");
    const fake = scriptedSend([
      textStream("First."),
      toolStream([
        { id: "t1", name: "update_about", input: { content: "New trip rules." } },
      ]),
      textStream("Updated."),
      textStream("Third."),
    ]);
    renderApp(makeDeps(fake.send));
    await openChatFromHome("Chats", "Trip");
    await sendNow("Hi");
    await waitFor(() => expect(screen.getByText("First.")).toBeTruthy());
    const first = JSON.parse(fake.bodies[0]!) as { system?: string };
    expect(first.system).toBe(
      systemText(toolsGuide("Chats", true, true), undefined, aboutPrompt("Trip rules.")!),
    );
    expect(first.system).not.toContain("Plain chats rules.");
    expect(savedChatAt("Chats/Trip.grapple.json").filesDir).toBe("Chats/Trip");

    await sendNow("Update the instructions");
    const card = await waitWriteCard();
    expect(card.textContent).toContain("Chats/Trip/about.md");
    expect(card.textContent).toContain(
      'Grapple will move this chat and its folder "Trip" to the top of your library, and save about.md there.',
    );
    fireEvent.click(within(card).getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(mem.read("Trip/about.md")).toBe("New trip rules."));
    expect(mem.has("Chats/Trip")).toBe(false);
    expect(mem.has("Chats/Trip.grapple.json")).toBe(false);
    expect(mem.has("Trip/Trip.grapple.json")).toBe(true);
    expect(mem.read("Trip/old.md")).toBe("old note");
    expect(mem.read("Chats/about.md")).toBe("Plain chats rules.");
    await waitFor(() => expect(screen.getByText("Updated.")).toBeTruthy());
    expect(savedChatAt("Trip/Trip.grapple.json").filesDir).toBeUndefined();
    await waitFor(() =>
      expect(savedChatAt("Trip/Trip.grapple.json").made?.[0]?.path).toBe("Trip/old.md"),
    );

    await sendNow("Again");
    await waitFor(() => expect(screen.getByText("Third.")).toBeTruthy());
    const third = JSON.parse(fake.bodies[3]!) as { system?: string };
    expect(third.system).toBe(
      systemText(toolsGuide("Trip", true, true), undefined, aboutPrompt("New trip rules.")!),
    );
  });

  it("keeps project chats sharing the whole project folder", async () => {
    mem.seedFolder("Project");
    mem.seedFile("Project/notes.md", "project note");
    seedChat("Project/Test.grapple.json", makeChat("Test"));
    const fake = scriptedSend([
      toolStream([{ id: "p1", name: "read_file", input: { path: "notes.md" } }]),
      textStream("Read it."),
    ]);
    renderApp(makeDeps(fake.send));
    await openChatFromHome("Project", "Test");
    await sendNow("read the note");
    await waitFor(() => expect(screen.getByText("Read it.")).toBeTruthy());
    const results = toolResultContents(fake.bodies[1]!).map((content) => parseResult(content));
    expect(results[0]).toMatchObject({ status: "ok", payload: "project note" });
    expect(savedChatAt("Project/Test.grapple.json").filesDir).toBeUndefined();
  });

  it("still lists old loose made files under a chat in the sidebar", async () => {
    mem.seedFile("Chats/old.md", "old loose file");
    seedChat(
      "Chats/Old.grapple.json",
      makeChat("Old", {
        made: [{ path: "Chats/old.md", threadId: "main", messageId: "m1" }],
      }),
    );
    renderApp(makeDeps(scriptedSend([]).send));
    await openChatFromHome("Chats", "Old");
    const row = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(
        '.rd-row--made[data-made-path="Chats/old.md"]',
      );
      if (!found) throw new Error("No made row");
      return found;
    });
    expect(row.textContent).toContain("old.md");
  });
});


describe("stage 46 Part B: the first Allowed write turns a Chats chat into a folder", () => {
  function chatFilesInLibrary(): string[] {
    return [...mem.nodes.entries()]
      .filter(([path, node]) => node.kind === "file" && path.endsWith(".grapple.json"))
      .map(([path]) => path)
      .sort();
  }

  it("moves the chat, writes the file, and updates the tab, Recent and pins, while later calls use the folder", async () => {
    seedChat("Chats/Alpha.grapple.json", makeChat("Alpha"));
    mem.desktopText = JSON.stringify({
      version: 1,
      pins: [
        { path: "Chats/Alpha.grapple.json", x: 0, y: 0 },
        { path: "Chats", x: 112, y: 0 },
      ],
      boxes: [],
    });
    const fake = scriptedSend([
      toolStream([
        { id: "c1", name: "create_file", input: { path: "notes.md", content: "hello" } },
      ]),
      toolStream([{ id: "r1", name: "read_file", input: { path: "notes.md" } }]),
      textStream("Done."),
    ]);
    renderApp(makeDeps(fake.send));
    await openChatFromHome("Chats", "Alpha");
    await sendNow("Alpha");
    const card = await waitWriteCard();
    expect(card.textContent).toContain("New folder for this chat");
    expect(card.textContent).toContain(
      "Grapple will make this folder in your library, move this chat into it, and save notes.md there. Files this chat makes from now on go in this folder too.",
    );
    expect(activeTopTab().querySelector(".rd-tab-proj")?.textContent).toBe("Chats");
    fireEvent.click(within(card).getByRole("button", { name: "Allow" }));

    await waitFor(() => expect(mem.read("Alpha/notes.md")).toBe("hello"));
    await waitFor(() => expect(mem.has("Alpha/Alpha.grapple.json")).toBe(true));
    expect(mem.has("Chats/Alpha.grapple.json")).toBe(false);
    expect(mem.has("Alpha/about.md")).toBe(true);
    expect(savedChatAt("Alpha/Alpha.grapple.json").filesDir).toBeUndefined();
    await waitFor(() => expect(screen.getByText("Done.")).toBeTruthy());

    expect(activeTopTab().querySelector(".rd-tab-proj")?.textContent).toBe("Alpha");
    const recent = [...document.querySelectorAll<HTMLElement>('[data-testid="recent-chat"]')];
    expect(recent.some((row) => row.dataset.path === "Alpha/Alpha.grapple.json")).toBe(true);
    expect(recent.some((row) => row.dataset.path === "Chats/Alpha.grapple.json")).toBe(false);
    await waitFor(() => {
      const pins = JSON.parse(mem.desktopText) as { pins: Array<{ path: string }> };
      expect(pins.pins[0]?.path).toBe("Alpha/Alpha.grapple.json");
    });

    const readResult = toolResultContents(fake.bodies[2]!)
      .map((content) => parseResult(content))
      .find((result) => result.payload === "hello");
    expect(readResult).toMatchObject({ status: "ok", payload: "hello" });
    expect(chatFilesInLibrary()).toEqual(["Alpha/Alpha.grapple.json"]);
  });

  it("on Deny, nothing changes and the model gets DENIED", async () => {
    seedChat("Chats/Alpha.grapple.json", makeChat("Alpha"));
    mem.desktopText = JSON.stringify({
      version: 1,
      pins: [{ path: "Chats/Alpha.grapple.json", x: 0, y: 0 }],
      boxes: [],
    });
    const fake = scriptedSend([
      toolStream([
        { id: "c1", name: "create_file", input: { path: "notes.md", content: "hello" } },
      ]),
      textStream("Stopped."),
    ]);
    renderApp(makeDeps(fake.send));
    await openChatFromHome("Chats", "Alpha");
    await sendNow("Alpha");
    const card = await waitWriteCard();
    fireEvent.click(within(card).getByRole("button", { name: "Deny" }));
    await waitFor(() => expect(screen.getByText("Stopped.")).toBeTruthy());
    expect(mem.has("Chats/Alpha.grapple.json")).toBe(true);
    expect(mem.has("Alpha")).toBe(false);
    expect(mem.has("Alpha/notes.md")).toBe(false);
    expect(activeTopTab().querySelector(".rd-tab-proj")?.textContent).toBe("Chats");
    const pins = JSON.parse(mem.desktopText) as { pins: Array<{ path: string }> };
    expect(pins.pins[0]?.path).toBe("Chats/Alpha.grapple.json");
    const denied = toolResultContents(fake.bodies[1]!)
      .map((content) => parseResult(content))
      .find((result) => result.status === "error");
    expect(denied?.code).toBe("DENIED");
  });

  it("Undo removes the created file but keeps the folder and the move", async () => {
    seedChat("Chats/Alpha.grapple.json", makeChat("Alpha"));
    const fake = scriptedSend([
      toolStream([
        { id: "c1", name: "create_file", input: { path: "notes.md", content: "hello" } },
      ]),
      textStream("Done."),
    ]);
    renderApp(makeDeps(fake.send));
    await openChatFromHome("Chats", "Alpha");
    await sendNow("Alpha");
    const card = await waitWriteCard();
    fireEvent.click(within(card).getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(mem.read("Alpha/notes.md")).toBe("hello"));
    await waitFor(() => expect(screen.getByText("Done.")).toBeTruthy());
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(mem.has("Alpha/notes.md")).toBe(false));
    expect(mem.has("Alpha")).toBe(true);
    expect(mem.has("Alpha/Alpha.grapple.json")).toBe(true);
    expect(mem.has("Chats/Alpha.grapple.json")).toBe(false);
  });

  it("keeps a chat that never writes as a plain file in Chats", async () => {
    seedChat("Chats/Alpha.grapple.json", makeChat("Alpha"));
    const fake = scriptedSend([textStream("Just chatting.")]);
    renderApp(makeDeps(fake.send));
    await openChatFromHome("Chats", "Alpha");
    await sendNow("Hi");
    await waitFor(() => expect(screen.getByText("Just chatting.")).toBeTruthy());
    expect(mem.has("Chats/Alpha.grapple.json")).toBe(true);
    expect(mem.has("Alpha")).toBe(false);
    expect(savedChatAt("Chats/Alpha.grapple.json").filesDir).toBeUndefined();
  });

  it("reports MOVE_FAILED when the move cannot finish and leaves what happened in place", async () => {
    seedChat("Chats/Alpha.grapple.json", makeChat("Alpha"));
    const fake = scriptedSend([
      toolStream([
        { id: "c1", name: "create_file", input: { path: "notes.md", content: "hello" } },
      ]),
      textStream("Could not move."),
    ]);
    renderApp(makeDeps(fake.send));
    await openChatFromHome("Chats", "Alpha");
    await sendNow("Alpha");
    const card = await waitWriteCard();
    vi.mocked(libraryRename).mockRejectedValueOnce({ kind: "internal", message: "move failed" });
    fireEvent.click(within(card).getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(screen.getByText("Could not move.")).toBeTruthy());
    const results = toolResultContents(fake.bodies[1]!).map((content) => parseResult(content));
    expect(results.some((result) => result.code === "MOVE_FAILED")).toBe(true);
    expect(mem.has("Alpha")).toBe(true);
    expect(mem.has("Alpha/notes.md")).toBe(false);
    expect(mem.has("Chats/Alpha.grapple.json")).toBe(true);
  });
});

describe("stage 48 Part G: a clear card when a chat becomes a folder", () => {
  it("still shows the folder card with Allow writes in this chat on, then shows the moved line", async () => {
    seedChat(
      "Chats/Long.grapple.json",
      makeChat("Can you create a 1 page formula sheet for me"),
    );
    const fake = scriptedSend([
      toolStream([
        { id: "r1", name: "remember", input: { fact: "I prefer metric units." } },
      ]),
      textStream("Remembered."),
      toolStream([
        { id: "c1", name: "create_file", input: { path: "notes.md", content: "alpha-only" } },
      ]),
      textStream("Made."),
    ]);
    renderApp(makeDeps(fake.send));
    await openChatFromHome("Chats", "Long");
    await sendNow("Can you create a 1 page formula sheet for me");
    const rememberCard = await waitWriteCard();
    fireEvent.click(
      within(rememberCard).getByRole("button", { name: "Allow writes in this chat" }),
    );
    await waitFor(() => expect(mem.memoryText).toContain("- I prefer metric units."));
    await waitFor(() => expect(screen.getByText("Remembered.")).toBeTruthy());

    await sendNow("Make a file");
    const card = await waitWriteCard();
    expect(card.textContent).toContain("New folder for this chat");
    expect(card.textContent).toContain("Can you create a 1/");
    expect(card.textContent).toContain(
      "Grapple will make this folder in your library, move this chat into it, and save notes.md there. Files this chat makes from now on go in this folder too.",
    );
    expect(
      within(card).queryByRole("button", { name: "Allow writes in this chat" }),
    ).toBeNull();
    expect(within(card).getByRole("button", { name: "Allow" })).toBeTruthy();
    expect(within(card).getByRole("button", { name: "Deny" })).toBeTruthy();

    fireEvent.click(within(card).getByRole("button", { name: "Allow" }));
    await waitFor(() =>
      expect(mem.read("Can you create a 1/notes.md")).toBe("alpha-only"),
    );
    expect(mem.has("Can you create a 1/Long.grapple.json")).toBe(true);
    expect(mem.has("Chats/Long.grapple.json")).toBe(false);
    const moved = await waitFor(() => {
      const found = [...document.querySelectorAll<HTMLElement>(".rd-made-file")].find(
        (tile) => tile.querySelector(".rd-made-name")?.textContent === "Can you create a 1/",
      );
      if (!found) throw new Error("No moved tile");
      return found;
    });
    expect(moved.querySelector(".rd-made-sub")?.textContent).toBe("this chat moved here");
    expect(moved.querySelector("svg")).toBeTruthy();
    fireEvent.click(moved.querySelector(".rd-made-name") as HTMLElement);
    await waitFor(() => expect(screen.getByText("Made.")).toBeTruthy());
  });

  it("moves nothing and shows no moved line on Deny", async () => {
    seedChat(
      "Chats/Alpha.grapple.json",
      makeChat("Alpha"),
    );
    const fake = scriptedSend([
      toolStream([
        { id: "c1", name: "create_file", input: { path: "notes.md", content: "hello" } },
      ]),
      textStream("Stopped."),
    ]);
    renderApp(makeDeps(fake.send));
    await openChatFromHome("Chats", "Alpha");
    await sendNow("Alpha");
    const card = await waitWriteCard();
    expect(card.textContent).toContain("New folder for this chat");
    fireEvent.click(within(card).getByRole("button", { name: "Deny" }));
    await waitFor(() => expect(screen.getByText("Stopped.")).toBeTruthy());
    expect(mem.has("Chats/Alpha.grapple.json")).toBe(true);
    expect(mem.has("Alpha")).toBe(false);
    expect(document.querySelector(".rd-made-file")).toBeNull();
  });
});

describe("stage 88 fix round: folders for the owner's page", () => {
  it("makes test-page after Allow and saves the owner's page in one call", async () => {
    seedChat(
      "Chats/Page.grapple.json",
      makeChat("Create a standalone HTML page"),
    );
    const html = "<!doctype html><h1>Page</h1>";
    const fake = scriptedSend([
      toolStream([
        {
          id: "c1",
          name: "create_file",
          input: { path: "test-page/index.html", content: html },
        },
      ]),
      textStream("Made it."),
    ]);
    renderApp(makeDeps(fake.send));
    await openChatFromHome("Chats", "Page");
    await sendNow("Create a standalone HTML page");
    const card = await waitWriteCard();
    expect(card.textContent).toContain("Create a standalone HTML page/test-page/index.html");
    fireEvent.click(within(card).getByRole("button", { name: "Allow" }));
    const path = "Create a standalone HTML page/test-page/index.html";
    await waitFor(() => expect(mem.read(path)).toBe(html));
    await waitFor(() => expect(screen.getByText("Made it.")).toBeTruthy());
    expect(mem.has("Chats/Page.grapple.json")).toBe(false);
    expect(mem.has("Create a standalone HTML page/Page.grapple.json")).toBe(true);
    const results = toolResultContents(fake.bodies[1]!).map((content) => parseResult(content));
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ status: "ok" });
    expect(results[0]!.headers.note).toBe(
      'This chat now has its own folder, "Create a standalone HTML page". Paths start inside it.',
    );
  });

  it("makes nothing for a nested path after Deny", async () => {
    seedChat("Chats/Alpha.grapple.json", makeChat("Alpha"));
    const fake = scriptedSend([
      toolStream([
        {
          id: "c1",
          name: "create_file",
          input: { path: "test-page/index.html", content: "<h1>Page</h1>" },
        },
      ]),
      textStream("Stopped."),
    ]);
    renderApp(makeDeps(fake.send));
    await openChatFromHome("Chats", "Alpha");
    await sendNow("Alpha");
    const card = await waitWriteCard();
    expect(card.textContent).toContain("Alpha/test-page/index.html");
    fireEvent.click(within(card).getByRole("button", { name: "Deny" }));
    await waitFor(() => expect(screen.getByText("Stopped.")).toBeTruthy());
    expect(mem.has("Chats/Alpha.grapple.json")).toBe(true);
    expect(mem.has("Alpha")).toBe(false);
    expect(mem.has("Alpha/test-page")).toBe(false);
    expect(mem.has("Chats/test-page")).toBe(false);
    expect(vi.mocked(libraryCreateFolder)).not.toHaveBeenCalled();
  });

  it("says the chat moved when the write fails after the move", async () => {
    seedChat("Chats/Alpha.grapple.json", makeChat("Alpha"));
    const fake = scriptedSend([
      toolStream([
        { id: "c1", name: "create_file", input: { path: "notes.md", content: "hello" } },
      ]),
      textStream("Could not save."),
    ]);
    renderApp(makeDeps(fake.send));
    await openChatFromHome("Chats", "Alpha");
    await sendNow("Alpha");
    const card = await waitWriteCard();
    vi.mocked(toolWrite).mockRejectedValueOnce({ kind: "internal", message: "disk full" });
    fireEvent.click(within(card).getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(screen.getByText("Could not save.")).toBeTruthy());
    const results = toolResultContents(fake.bodies[1]!).map((content) => parseResult(content));
    expect(results[0]).toMatchObject({ status: "error", code: "INTERNAL" });
    expect(results[0]!.reason).toBe(
      "The chat moved into its new folder, but the file wasn't saved.",
    );
    expect(results[0]!.headers.note).toBe(
      'This chat now has its own folder, "Alpha". Paths start inside it.',
    );
    expect(results.some((result) => result.code === "MOVE_FAILED")).toBe(false);
    expect(mem.has("Alpha/Alpha.grapple.json")).toBe(true);
    expect(mem.has("Alpha/notes.md")).toBe(false);
  });
});
