// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import App from "./App";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import type { SendEvent, SendRequest } from "../core/providers/send-events";
import type { ChatFile } from "../core/chat-file";
import { parseChat } from "../core/chat-file";
import { base64ToBytes, bytesToBase64 } from "../core/images";
import { getAppInfo } from "../ipc/app";
import { deleteKey, keyStatus, saveKey } from "../ipc/keys";
import { cancelSend } from "../ipc/send";
import { openRouterModels } from "../ipc/openrouter";
import { attachmentGet, attachmentPick, attachmentPut } from "../ipc/attachments";
import type { AttachmentPutResult } from "../ipc/attachments";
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

const NOW = "2026-12-16T10:00:00.000Z";
const encoder = new TextEncoder();
const OPENROUTER_FIXTURE = JSON.stringify({
  data: [
    {
      id: "acme/unknown",
      name: "Acme: Unknown",
      pricing: { prompt: "0.000001", completion: "0.000002" },
    },
  ],
});

let mem: MemoryLibrary;
let settingsStore = "";
let stashed = new Map<string, string>();
const undoStore = new Map<string, string>();

function makeDeps(overrides: Partial<ReplyDeps> = {}): ReplyDeps {
  let next = 0;
  let tick = 0;
  const base = Date.parse("2026-12-16T10:00:00.000Z");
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
    onEvent({ type: "chunk", bytes: encoder.encode(streams[index] ?? textStream("Done.")) });
    onEvent({ type: "end" });
  };
  return { bodies, send };
}

function deepseekStream(text: string): string {
  return [
    `data: {"id":"chatcmpl-1","model":"deepseek-v4-pro","choices":[{"index":0,"delta":{"content":${JSON.stringify(text)}},"finish_reason":null}]}\n\n`,
    'data: {"id":"chatcmpl-1","model":"deepseek-v4-pro","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":2,"prompt_tokens_cache_hit_tokens":0,"prompt_tokens_cache_miss_tokens":10}}\n\n',
    "data: [DONE]\n\n",
  ].join("");
}

function makeChat(options: {
  title?: string;
  tools?: boolean;
  model?: ChatFile["threads"][number]["model"];
  messages?: ChatFile["messages"];
} = {}): ChatFile {
  const messages = options.messages ?? [];
  return {
    grapple: 2,
    id: "chat-stage-51",
    title: options.title ?? "Chat",
    createdAt: NOW,
    updatedAt: NOW,
    ...(options.tools === undefined ? {} : { tools: { files: options.tools } }),
    threads: [
      {
        id: "main",
        name: "main",
        head: messages[messages.length - 1]?.id ?? null,
        forkedFrom: null,
        model: options.model ?? { provider: "anthropic", id: "claude-opus-5-5" },
        createdAt: NOW,
        updatedAt: NOW,
      },
    ],
    messages,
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

function pngBytes(width = 640, height = 480, seed = 1, length = 300): Uint8Array {
  const bytes = new Uint8Array(length);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  bytes.fill(seed % 251, 24);
  return bytes;
}

function stashImage(name: string, seed: number): { sha256: string; ref: Record<string, unknown> } {
  const bytes = pngBytes(640, 480, seed);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  stashed.set(`${sha256}.png`, bytesToBase64(bytes));
  return {
    sha256,
    ref: {
      sha256,
      ext: "png",
      mediaType: "image/png",
      bytes: bytes.length,
      name,
      width: 640,
      height: 480,
    },
  };
}

async function tick(): Promise<void> {
  await act(async () => {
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

async function chooseModel(optionName: RegExp): Promise<void> {
  const button = document.querySelector(".t-composer .t-model") as HTMLButtonElement;
  fireEvent.click(button);
  fireEvent.click(await screen.findByRole("option", { name: optionName }));
  await tick();
}

beforeEach(() => {
  resetPrefsForTests();
  window.localStorage.clear();
  window.localStorage.setItem("grapple.lastModel.v1", TEST_LAST_MODEL);
  clearChatFactsCache();
  clearThreadSummaryCache();
  settingsStore = "";
  stashed = new Map();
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
  vi.mocked(keyStatus).mockImplementation(async (provider: string) =>
    provider === "anthropic" || provider === "deepseek" || provider === "openrouter",
  );
  vi.mocked(saveKey).mockResolvedValue(undefined);
  vi.mocked(deleteKey).mockResolvedValue(undefined);
  vi.mocked(cancelSend).mockResolvedValue(undefined);
  vi.mocked(openRouterModels).mockResolvedValue(OPENROUTER_FIXTURE);
  vi.mocked(attachmentPick).mockResolvedValue({ files: [], errors: [] });
  vi.mocked(attachmentPut).mockImplementation(async (base64: string): Promise<AttachmentPutResult> => {
    const bytes = base64ToBytes(base64);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    stashed.set(`${sha256}.png`, base64);
    return { sha256, bytes: bytes.length, mediaType: "image/png", ext: "png" };
  });
  vi.mocked(attachmentGet).mockImplementation(async (sha256: string, ext: string) => {
    const found = stashed.get(`${sha256}.${ext}`);
    if (found === undefined) throw { kind: "bad_attachment", message: "Missing." };
    return found;
  });
  vi.mocked(toolSearch).mockResolvedValue({ hits: [], stopped: false });
  vi.mocked(libraryRoot).mockResolvedValue("/Users/test/Documents/Grapple");
  vi.mocked(libraryList).mockImplementation(async (dir) => mem.listEntries(dir));
  vi.mocked(libraryRead).mockImplementation(async (path) => mem.read(path));
  vi.mocked(libraryReadBytes).mockImplementation(async (path) => {
    const bytes = base64ToBytes(mem.read(path));
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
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

describe("stage 51 Part D: needs you", () => {
  it("shows Waiting for you, marks other tabs and chat rows, and clears them after Deny", async () => {
    mem.seedFolder("Chats");
    mem.seedFolder("Chats/Chat");
    mem.seedFile("Chats/Chat/about.md", "# About\n");
    seedChat("Chats/Chat.grapple.json", makeChat({ title: "Chat", tools: true }));
    const fake = scriptedSend([
      toolStream([
        {
          id: "toolu_1",
          name: "create_file",
          input: { path: "notes.md", content: "one\ntwo\n" },
        },
      ]),
      textStream("Created."),
    ]);
    renderApp(makeDeps({ send: fake.send }));
    await openChatFromHome("Chats", "Chat");
    await sendNow("Make a note");

    const status = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(".rd-status[data-waiting]");
      if (!found) throw new Error("No waiting status");
      return found;
    });
    expect(status.textContent).toContain("Waiting for you");
    expect(status.querySelector(".rd-wait-why")?.textContent).toBe("Allow or Deny below");
    expect(screen.getByText("Waiting for you to allow or deny a change.")).toBeTruthy();

    const band = document.querySelector<HTMLElement>(".rd-write")!;
    expect(band.querySelector(".rd-move-card .rd-move-ico svg")).toBeTruthy();
    expect(document.querySelector(".rd-tab[aria-selected='true'] .rd-tab-needs")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    await waitFor(() => {
      const needsTab = document.querySelector(".rd-tab:not([aria-selected='true']) .rd-tab-needs");
      if (!needsTab) throw new Error("No need mark on the other tab");
      return needsTab;
    });
    expect(
      document.querySelector(".rd-tab:not([aria-selected='true']) .rd-tab-needs")?.getAttribute(
        "aria-label",
      ),
    ).toBe("Needs you");

    const recentRow = await waitFor(() => {
      const rows = [
        ...document.querySelectorAll<HTMLElement>(
          '[data-testid="recent-chat"][data-path="Chats/Chat.grapple.json"]',
        ),
      ];
      const found = rows.find((row) => row.querySelector(".rd-row-state--needs"));
      if (!found) throw new Error("No need mark on the recent row");
      return found;
    });
    expect(recentRow.querySelector(".rd-row-state--needs")?.getAttribute("aria-label")).toBe(
      "Needs you",
    );
    const treeRow = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(
        '[data-tree-path="Chats/Chat.grapple.json"] .rd-row-state--needs',
      );
      if (!found) throw new Error("No need mark on the tree row");
      return found;
    });
    expect(treeRow.getAttribute("aria-label")).toBe("Needs you");

    const chatTab = document
      .querySelector<HTMLElement>(".rd-tab:not([aria-selected='true']) .rd-tab-needs")
      ?.closest<HTMLElement>(".rd-tab");
    expect(chatTab).toBeTruthy();
    fireEvent.click(chatTab!);
    await waitFor(() => {
      const active = document.querySelector(".rd-tab[aria-selected='true']");
      expect(active?.querySelector(".rd-tab-needs")).toBeNull();
    });

    const deny = within(document.querySelector<HTMLElement>(".rd-write")!).getByRole("button", {
      name: "Deny",
    });
    fireEvent.click(deny);
    await waitFor(() => expect(document.querySelector(".rd-write")).toBeNull());
    await waitFor(() => {
      expect(document.querySelector(".rd-tab-needs")).toBeNull();
      expect(document.querySelector(".rd-row-state--needs")).toBeNull();
      expect(document.querySelector(".rd-status[data-waiting]")).toBeNull();
    });
  });
});

describe("stage 51 Part E: the vision notice", () => {
  function imageChat(names: string[]): ChatFile {
    const images = names.map((name, index) => stashImage(name, index + 1).ref);
    return makeChat({
      title: "Chat",
      messages: [
        {
          id: "u1",
          parentId: null,
          role: "user",
          text: "What is this?",
          createdAt: NOW,
          images: images as never,
        },
        {
          id: "a1",
          parentId: "u1",
          role: "assistant",
          text: "A picture.",
          createdAt: NOW,
        },
      ],
    });
  }

  it("shows the notice after a switch to DeepSeek V4 Pro with the image count, and Switch back restores the model", async () => {
    seedChat("Project/Chat.grapple.json", imageChat(["one.png", "two.png"]));
    renderApp();
    await openChatFromHome("Project", "Chat");
    await waitFor(() => expect(screen.getByText("A picture.")).toBeTruthy());
    await chooseModel(/DeepSeek V4 Pro/);
    const note = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(".rd-vnote");
      if (!found) throw new Error("No vision notice");
      return found;
    });
    expect(note.getAttribute("role")).toBe("status");
    expect(note.querySelector(".rd-vnote-ico [data-icon='image-16']")).toBeTruthy();
    expect(note.querySelector(".rd-vnote-title")?.textContent).toBe(
      "DeepSeek V4 Pro has no image vision",
    );
    expect(note.querySelector(".rd-vnote-text")?.textContent).toBe(
      "This chat has 2 images, and this model can't see images at all. Grapple will send a short note in place of each one, so the model knows an image was there. Switch back to a model with vision to include them.",
    );
    expect(
      [...note.querySelectorAll(".rd-vnote-acts button")].map((button) => button.textContent),
    ).toEqual(["Switch back to Claude Opus 5.5", "Keep DeepSeek V4 Pro"]);
    expect(
      note.closest(".rd-chat-foot")?.firstElementChild === note ||
        note.compareDocumentPosition(document.querySelector<HTMLElement>(".t-composer")!) &
          Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    fireEvent.click(
      within(note).getByRole("button", { name: "Switch back to Claude Opus 5.5" }),
    );
    await waitFor(() => expect(document.querySelector(".rd-vnote")).toBeNull());
    expect(document.querySelector(".t-composer .t-model")?.textContent).toContain(
      "Claude Opus 5.5",
    );
  });

  it("uses 1 image for one image and Keep hides the notice", async () => {
    seedChat("Project/Chat.grapple.json", imageChat(["one.png"]));
    renderApp();
    await openChatFromHome("Project", "Chat");
    await waitFor(() => expect(screen.getByText("A picture.")).toBeTruthy());
    await chooseModel(/DeepSeek V4 Pro/);
    const note = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(".rd-vnote");
      if (!found) throw new Error("No vision notice");
      return found;
    });
    expect(note.querySelector(".rd-vnote-text")?.textContent).toContain("This chat has 1 image,");
    fireEvent.click(within(note).getByRole("button", { name: "Keep DeepSeek V4 Pro" }));
    await waitFor(() => expect(document.querySelector(".rd-vnote")).toBeNull());
    expect(document.querySelector(".t-composer .t-model")?.textContent).toContain(
      "DeepSeek V4 Pro",
    );
  });

  it("shows no notice for a chat with no images", async () => {
    seedChat(
      "Project/Chat.grapple.json",
      makeChat({
        title: "Chat",
        messages: [
          {
            id: "u1",
            parentId: null,
            role: "user",
            text: "Hello",
            createdAt: NOW,
          },
          {
            id: "a1",
            parentId: "u1",
            role: "assistant",
            text: "Hi there.",
            createdAt: NOW,
          },
        ],
      }),
    );
    renderApp();
    await openChatFromHome("Project", "Chat");
    await waitFor(() => expect(screen.getByText("Hi there.")).toBeTruthy());
    await chooseModel(/DeepSeek V4 Pro/);
    expect(document.querySelector(".rd-vnote")).toBeNull();
  });

  it("shows no notice when the new model's vision is unknown", async () => {
    seedChat("Project/Chat.grapple.json", imageChat(["one.png"]));
    renderApp();
    await openChatFromHome("Project", "Chat");
    await waitFor(() => expect(screen.getByText("A picture.")).toBeTruthy());
    await chooseModel(/Unknown/);
    await tick();
    expect(document.querySelector(".rd-vnote")).toBeNull();
  });

  it("sends a note in place of each history image to DeepSeek V4 Pro and keeps the stored chat", async () => {
    seedChat("Project/Chat.grapple.json", imageChat(["one.png"]));
    const bodies: string[] = [];
    const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
      bodies.push(request.body);
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 200, requestId: "req_1" });
      onEvent({ type: "chunk", bytes: encoder.encode(deepseekStream("I can't see it.")) });
      onEvent({ type: "end" });
    };
    renderApp(makeDeps({ send }));
    await openChatFromHome("Project", "Chat");
    await waitFor(() => expect(screen.getByText("A picture.")).toBeTruthy());
    await chooseModel(/DeepSeek V4 Pro/);
    await sendNow("Explain");
    await waitFor(() => expect(bodies).toHaveLength(1));
    const body = JSON.parse(bodies[0]!) as {
      model: string;
      messages: Array<{ role: string; content: unknown }>;
    };
    expect(body.model).toBe("deepseek-v4-pro");
    const noted = body.messages.find(
      (message) =>
        typeof message.content === "string" && message.content.includes("Image not sent"),
    );
    expect(noted?.content).toContain(
      "[Image not sent: one.png. DeepSeek V4 Pro has no image vision.]",
    );
    expect(bodies[0]).not.toContain("data:image/png;base64");
    expect(bodies[0]).not.toContain("image_url");
    await waitFor(() => {
      const raw = mem.read("Project/Chat.grapple.json");
      const parsed = parseChat(raw);
      expect(parsed.ok).toBe(true);
      if (parsed.ok) {
        expect(parsed.chat.messages[0]?.images).toHaveLength(1);
      }
    });
  });
});
