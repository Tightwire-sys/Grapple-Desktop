// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import App from "./App";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import type { SendEvent, SendRequest } from "../core/providers/send-events";
import type { ChatFile } from "../core/chat-file";
import { base64ToBytes, bytesToBase64 } from "../core/images";
import { buildDocument, readDocumentSource } from "./files/doc-build";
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
  profilesRead,
  profilesWrite,
  settingsRead,
  settingsWrite,
  toolWrite,
  undoGet,
  undoPut,
} from "../ipc/library";
import { toolSearch } from "../ipc/search";
import { clearChatFactsCache } from "./files/chat-facts";
import { clearThreadSummaryCache } from "./files/thread-summary";
import { resetPrefsForTests } from "./prefs";
import { MemoryLibrary } from "./test-utils/memory-library";
import { TEST_LAST_MODEL } from "./test-utils/fake-anthropic";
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

const NOW = "2026-12-20T10:00:00.000Z";
const encoder = new TextEncoder();
let mem: MemoryLibrary;
let settingsStore = "";
const undoStore = new Map<string, string>();

function makeChat(): ChatFile {
  return {
    grapple: 2,
    id: "chat-doc",
    title: "Chat",
    createdAt: NOW,
    updatedAt: NOW,
    tools: { files: true },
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

function makeDeps(overrides: Partial<ReplyDeps> = {}): ReplyDeps {
  let next = 0;
  return {
    now: () => NOW,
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

function toolStream(calls: Array<{ id: string; name: string; input: unknown }>): string {
  const parts = [
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","usage":{"input_tokens":10}}}\n\n',
  ];
  calls.forEach((call, index) => {
    const json = JSON.stringify(call.input);
    parts.push(
      `event: content_block_start\ndata: {"type":"content_block_start","index":${index},"content_block":{"type":"tool_use","id":${JSON.stringify(call.id)},"name":${JSON.stringify(call.name)},"input":{}}}\n\n`,
      `event: content_block_delta\ndata: {"type":"content_block_delta","index":${index},"delta":{"type":"input_json_delta","partial_json":${JSON.stringify(json)}}}\n\n`,
      `event: content_block_stop\ndata: {"type":"content_block_stop","index":${index}}\n\n`,
    );
  });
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
  const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
    const body = streams.shift() ?? textStream("Done.");
    onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
    onEvent({ type: "head", status: 200, requestId: "req_TEST" });
    onEvent({ type: "chunk", bytes: encoder.encode(body) });
    onEvent({ type: "end" });
  };
  return { send };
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

async function sendNow(text: string): Promise<void> {
  if (screen.queryByRole("button", { name: "Formatting" }) === null) {
    fireEvent.focus(composerInput());
  }
  typeInComposer(text);
  await act(async () => {
    await act(async () => {
      pressInComposer("Enter");
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  });
}

function seedProject(): void {
  mem.seedFolder("Project");
  mem.seedFile("Project/about.md", "# About\n");
  mem.seedFile("Project/Chat.grapple.json", JSON.stringify(makeChat(), null, 2));
}

beforeEach(() => {
  resetPrefsForTests();
  window.localStorage.clear();
  window.localStorage.setItem("grapple.lastModel.v1", TEST_LAST_MODEL);
  clearChatFactsCache();
  clearThreadSummaryCache();
  settingsStore = "";
  undoStore.clear();
  mem = new MemoryLibrary();
  mem.seedFolder("Chats");
  mem.seedFolder("Project");
  mem.desktopText = JSON.stringify({
    version: 1,
    pins: [
      { path: "Chats", x: 0, y: 0 },
      { path: "Project", x: 1, y: 0 },
    ],
    boxes: [],
  });
  vi.mocked(getAppInfo).mockResolvedValue({ name: "Grapple", version: "0.1.0" });
  vi.mocked(keyStatus).mockResolvedValue(true);
  vi.mocked(saveKey).mockResolvedValue(undefined);
  vi.mocked(deleteKey).mockResolvedValue(undefined);
  vi.mocked(cancelSend).mockResolvedValue(undefined);
  vi.mocked(openRouterModels).mockResolvedValue(JSON.stringify({ data: [] }));
  vi.mocked(toolSearch).mockResolvedValue({ hits: [], stopped: false });
  vi.mocked(libraryRoot).mockResolvedValue("/Users/test/Documents/Grapple");
  vi.mocked(libraryList).mockImplementation(async (dir) => mem.listEntries(dir));
  vi.mocked(libraryRead).mockImplementation(async (path) => mem.read(path));
  vi.mocked(libraryReadBytes).mockImplementation(async (path) => {
    const bytes = base64ToBytes(mem.read(path));
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  });
  vi.mocked(librarySize).mockImplementation(async (path) => {
    const node = mem.nodes.get(path);
    if (!node || node.kind !== "file") throw { kind: "internal", message: "No such file." };
    return new TextEncoder().encode(node.text).length;
  });
  vi.mocked(libraryWrite).mockImplementation(async (path, contents) => mem.write(path, contents));
  vi.mocked(libraryPutBytes).mockImplementation(async (path, base64) => mem.write(path, base64));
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

describe("stage 66: undo for documents", () => {
  it("Undo of a created document trashes only the document", async () => {
    seedProject();
    const fake = scriptedSend([
      toolStream([
        {
          id: "toolu_1",
          name: "create_document",
          input: { path: "study-guide.docx", content: "# Sleep\n" },
        },
      ]),
      textStream("Made it."),
    ]);
    renderApp(makeDeps({ send: fake.send }));
    await openChatFromHome("Project", "Chat");
    await sendNow("Make a study guide");
    const card = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(".rd-write");
      if (!found) throw new Error("No write card");
      return found;
    });
    expect(card.querySelector(".rd-write-title")?.textContent).toBe("Make a document?");
    fireEvent.click(within(card).getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(mem.has("Project/study-guide.docx")).toBe(true));
    expect(mem.has("Project/study-guide.md")).toBe(false);
    await waitFor(() => expect(screen.getByText("Made it.")).toBeTruthy());
    const undo = await waitFor(() => {
      const found = document.querySelector<HTMLButtonElement>(".rd-made-file .rd-made-undo");
      if (!found) throw new Error("No made file Undo");
      return found;
    });
    expect(document.querySelector(".rd-made-file")?.textContent).toContain("study-guide.docx");
    expect(document.querySelector(".rd-made-sub span")?.textContent).toBe("created");
    fireEvent.click(undo);
    await waitFor(() => expect(mem.has("Project/study-guide.docx")).toBe(false));
    expect(mem.has("Project/study-guide.md")).toBe(false);
    expect(mem.trashCalls).toEqual(["Project/study-guide.docx"]);
  });

  it("Undo of an edit to a document restores its previous bytes", async () => {
    seedProject();
    const docBytes = await buildDocument("docx", "# One\n", "study-guide");
    const before = bytesToBase64(docBytes);
    mem.seedFile("Project/study-guide.docx", before);
    const fake = scriptedSend([
      toolStream([
        {
          id: "toolu_1",
          name: "edit_file",
          input: { path: "study-guide.docx", old_text: "# One", new_text: "# Two" },
        },
      ]),
      textStream("Edited it."),
    ]);
    renderApp(makeDeps({ send: fake.send }));
    await openChatFromHome("Project", "Chat");
    await sendNow("Change the heading");
    const card = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(".rd-write");
      if (!found) throw new Error("No write card");
      return found;
    });
    expect(card.querySelector(".rd-write-title")?.textContent).toBe("Update a document?");
    expect(card.querySelector(".rd-write-out")?.textContent).toContain("Rebuilds");
    fireEvent.click(within(card).getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(mem.nodes.get("Project/study-guide.docx")?.text).not.toBe(before));
    const afterAllow = mem.nodes.get("Project/study-guide.docx")?.text;
    expect(afterAllow).toBeTruthy();
    if (afterAllow !== undefined) {
      const parsed = await readDocumentSource(
        "Project/study-guide.docx",
        base64ToBytes(afterAllow),
      );
      expect(parsed).toEqual({ source: "# Two\n", fresh: true });
    }
    await waitFor(() => expect(screen.getByText("Edited it.")).toBeTruthy());
    for (const head of document.querySelectorAll<HTMLButtonElement>(
      ".rd-steps-head[aria-expanded='false']",
    )) {
      fireEvent.click(head);
    }
    const step = await waitFor(() => {
      const found = [...document.querySelectorAll<HTMLElement>(".rd-step")].find((row) =>
        row.textContent?.includes("study-guide.docx"),
      );
      if (!found) throw new Error("No edit step");
      return found;
    });
    fireEvent.click(within(step).getByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(mem.nodes.get("Project/study-guide.docx")?.text).toBe(before),
    );
  });
});
