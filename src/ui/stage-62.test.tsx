// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import App from "./App";
import ReceiptPanel from "./ReceiptPanel";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import type { SendRequest } from "../core/providers/send-events";
import type { ModelRef, Receipt } from "../core/types";
import { PANE_RIGHT_W } from "../core/config";
import { NAMING_SYSTEM_TEXT } from "../core/chat-naming";
import { getAppInfo } from "../ipc/app";
import { deleteKey, keyStatus, saveKey } from "../ipc/keys";
import { cancelSend } from "../ipc/send";
import { openRouterModels } from "../ipc/openrouter";
import { ollamaModels, ollamaShow } from "../ipc/ollama";
import { openLink } from "../ipc/export";
import { whisperModels, whisperRemove } from "../ipc/voice";
import { isFullscreen, onResized } from "../ipc/window";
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
import { serializeSettingsFile } from "../core/settings-file";
import { firstProfile, serializeProfiles } from "../core/profiles";
import { pressInComposer, typeInComposer } from "./test-utils/composer";
import { TEST_LAST_MODEL } from "./test-utils/fake-anthropic";

vi.mock("../ipc/app", () => ({ getAppInfo: vi.fn() }));
vi.mock("../ipc/keys", () => ({ keyStatus: vi.fn(), saveKey: vi.fn(), deleteKey: vi.fn() }));
vi.mock("../ipc/send", () => ({ send: vi.fn(), cancelSend: vi.fn() }));
vi.mock("../ipc/window", () => ({ isFullscreen: vi.fn(), onResized: vi.fn() }));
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

const ROOT = process.cwd();
const NOW = "2026-12-17T10:00:00.000Z";
const FIXTURE = `${ROOT}/tests/fixtures/chat-v1.grapple.json`;
const HAIKU: ModelRef = { provider: "anthropic", id: "claude-haiku-5-5" };
const encoder = new TextEncoder();

function css(path: string): string {
  return readFileSync(`${ROOT}/${path}`, "utf8");
}

function fixtureText(): string {
  return readFileSync(FIXTURE, "utf8");
}

function anthropicStream(text: string, input = 1000, output = 10): string {
  return [
    `event: message_start\ndata: {"type":"message_start","message":{"id":"msg_TEST","usage":{"input_tokens":${input}}}}\n\n`,
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
    text.length === 0
      ? ""
      : `event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":${JSON.stringify(text)}}}\n\n`,
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
    `event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":${output}}}\n\n`,
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ].join("");
}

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

let mem: MemoryLibrary;
let settingsStore = "";

function setSettings(values: Record<string, string>): void {
  settingsStore = serializeSettingsFile({ version: 1, values });
}

function activeWorkspace(): HTMLElement {
  const panels = screen.getAllByTestId("workspace");
  const active = panels.find(
    (panel) => panel.closest(".tab-panel")?.hasAttribute("hidden") === false,
  );
  if (!active) throw new Error("No active workspace.");
  return active;
}

function paneHead(): HTMLElement {
  return activeWorkspace().querySelector<HTMLElement>(".rd-pane-head")!;
}

async function openHomePath(segments: string[]): Promise<void> {
  await screen.findByTestId("home-view");
  for (const segment of segments) {
    const row = await waitFor(() => {
      const home = screen.getByTestId("home-view");
      const rows = [...home.querySelectorAll<HTMLElement>(".rd-frow")];
      const found = rows.find(
        (item) => item.querySelector(".rd-frow-name > span:last-child")?.textContent === segment,
      );
      if (!found) throw new Error(`No row ${segment}`);
      return found;
    });
    await act(async () => {
      fireEvent.doubleClick(row);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function clickTreeRow(name: string): Promise<void> {
  const tree = activeWorkspace().querySelector<HTMLElement>(".rd-dir")!;
  const row = await within(tree).findByText(name);
  await act(async () => {
    fireEvent.click(row);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function textNodeIn(root: Node, needle: string): Text {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (node.data.includes(needle)) return node;
  }
  throw new Error(`No text node with ${needle}`);
}

function selectText(root: Node, needle: string): void {
  const node = textNodeIn(root, needle);
  const start = node.data.indexOf(needle);
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, start + needle.length);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

class MockResizeObserver {
  static instances: MockResizeObserver[] = [];
  callback: ResizeObserverCallback;
  targets = new Set<Element>();
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    MockResizeObserver.instances.push(this);
  }
  observe(target: Element): void {
    this.targets.add(target);
  }
  unobserve(target: Element): void {
    this.targets.delete(target);
  }
  disconnect(): void {
    this.targets.clear();
  }
  trigger(): void {
    const entries = [...this.targets].map(
      (target) => ({ target }) as unknown as ResizeObserverEntry,
    );
    this.callback(entries, this as unknown as ResizeObserver);
  }
}

function observerFor(selector: string): MockResizeObserver {
  const found = [...MockResizeObserver.instances]
    .reverse()
    .find((observer) => [...observer.targets].some((target) => target.matches(selector)));
  if (!found) throw new Error(`No ResizeObserver watches ${selector}`);
  return found;
}

function manualFrames() {
  let nextId = 0;
  let frames: Array<{ id: number; callback: FrameRequestCallback }> = [];
  const request = vi.fn((callback: FrameRequestCallback) => {
    const id = ++nextId;
    frames.push({ id, callback });
    return id;
  });
  const cancel = vi.fn((id: number) => {
    frames = frames.filter((frame) => frame.id !== id);
  });
  return {
    install(): void {
      globalThis.requestAnimationFrame = request as unknown as typeof requestAnimationFrame;
      globalThis.cancelAnimationFrame = cancel as unknown as typeof cancelAnimationFrame;
    },
    pending(): number {
      return frames.length;
    },
    flush(): void {
      const batch = frames;
      frames = [];
      for (const frame of batch) frame.callback(performance.now());
    },
  };
}

let originalObserver: typeof ResizeObserver;

beforeEach(() => {
  resetPrefsForTests();
  window.localStorage.clear();
  setSettings({ "grapple.lastModel.v1": TEST_LAST_MODEL, "grapple.chatNaming.v1": "off" });
  clearModelCache();
  clearChatFactsCache();
  clearThreadSummaryCache();
  mem = new MemoryLibrary();
  mem.seedFolder("Chats");
  mem.seedFolder("Alpha");
  mem.seedFolder("Beta");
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
  vi.mocked(isFullscreen).mockResolvedValue(false);
  vi.mocked(onResized).mockResolvedValue(() => {});
  vi.mocked(openRouterModels).mockResolvedValue('{"data":[]}');
  vi.mocked(ollamaModels).mockResolvedValue('{"models":[]}');
  vi.mocked(ollamaShow).mockResolvedValue({
    capabilities: [],
    thinkLevels: [],
    thinkDefault: null,
  });
  vi.mocked(openLink).mockResolvedValue(undefined);
  vi.mocked(whisperModels).mockResolvedValue(["base"]);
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
  vi.mocked(profilesRead).mockResolvedValue(
    serializeProfiles(firstProfile("/Users/test/Documents/Grapple")),
  );
  vi.mocked(profilesWrite).mockResolvedValue(undefined);
  vi.mocked(settingsRead).mockImplementation(async () => settingsStore);
  vi.mocked(settingsWrite).mockImplementation(async (contents) => {
    settingsStore = contents;
  });
  vi.mocked(undoPut).mockResolvedValue(undefined);
  vi.mocked(undoGet).mockRejectedValue({ kind: "internal", message: "none" });
});

afterEach(() => {
  cleanup();
  globalThis.ResizeObserver = originalObserver;
  resetPrefsForTests();
  clearChatFactsCache();
  clearThreadSummaryCache();
  clearModelCache();
  vi.clearAllMocks();
});

describe("stage 62: the copied look and layout values", () => {
  it("has section 55 in readout.css and the concept's right-pane width", () => {
    expect(css("src/ui/styles/readout.css")).toContain(
      ".rd-msg--you { display: flex; flex-direction: column; align-items: flex-end; align-self: stretch; max-width: none; margin: 10px 0 24px; }",
    );
    expect(PANE_RIGHT_W).toBe(356);
  });

  it("orders the receipt ledger chat total, today, then sent payload", () => {
    const receipt: Receipt = {
      id: "r1",
      provider: "anthropic",
      model: "claude-haiku-5-5",
      startedAt: NOW,
      finishedAt: NOW,
      request: { url: "https://api.anthropic.com/v1/messages", headers: {}, body: "{}" },
      response: { status: 200, stopReason: "end_turn" },
      usage: { inputTokens: 10, outputTokens: 5 },
    };
    render(<ReceiptPanel receipt={receipt} chatCents={1} todayCents={2} />);
    const labels = [...document.querySelectorAll(".rd-ledger-row > span:first-child")].map(
      (node) => node.textContent,
    );
    expect(labels).toEqual(["chat total", "today", "sent payload"]);
  });
});

describe("stage 62: the chat view markup", () => {
  it("shows the folder chip, short left-list labels, your message and reply actions", async () => {
    mem.seedFile("Alpha/Note.grapple.json", fixtureText(), 5000);
    mem.seedFile("Beta/Other.grapple.json", fixtureText(), 4000);
    renderApp();
    await openHomePath(["Alpha/", "Note"]);

    const workspace = activeWorkspace();
    await waitFor(() => expect(workspace.querySelector(".rd-fchip")?.textContent).toContain("Alpha"));
    expect(workspace.querySelector(".rd-fchip svg")).toBeTruthy();
    expect(workspace.querySelector(".rd-left .rd-sec-name")?.textContent).toBe("Alpha");
    await waitFor(() => {
      const rows = [...workspace.querySelectorAll('[data-testid="recent-chat"]')];
      const other = rows.find((row) => row.getAttribute("data-name") === "Other");
      if (!other) throw new Error("No recent row");
      expect(other.querySelector(".rd-row-tag")?.textContent).toBe("Beta");
    });

    const you = (await screen.findAllByTestId("user-message"))[0]!;
    expect(you.querySelector(".rd-msg-meta .t-sr")?.textContent).toBe("you");

    const reply = (await screen.findAllByTestId("assistant-message"))[0]!;
    const meta = reply.querySelector(".rd-msg-meta") as HTMLElement;
    const acts = meta.querySelector(".rd-msg-acts") as HTMLElement;
    expect(acts).toBeTruthy();
    expect(meta.lastElementChild).toBe(acts);
    expect(acts.querySelector(".rd-msg-act")?.textContent).toMatch(/redo/i);
    expect(acts.querySelector(".rd-msg-branch")?.textContent).toContain("Branch");
  });

  it("shows Chats in the chip for a default-folder chat and the Library label at the root", async () => {
    mem.seedFile("Loose.grapple.json", fixtureText(), 3000);
    renderApp();
    await screen.findByTestId("home-view");
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    await waitFor(() =>
      expect(activeWorkspace().querySelector(".rd-fchip")?.textContent).toContain("Chats"),
    );
    expect(activeWorkspace().querySelector(".rd-left .rd-sec-name")?.textContent).toBe("Chats");

    fireEvent.click(screen.getByRole("tab", { name: "Home" }));
    await openHomePath(["Loose"]);
    await waitFor(() =>
      expect(activeWorkspace().querySelector(".rd-left .rd-sec-name")?.textContent).toBe("Library"),
    );
  });

  it("puts attach and the mic in the composer row, with one hint and the Throw label", async () => {
    renderApp();
    await screen.findByTestId("home-view");
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    const workspace = activeWorkspace();
    const row = workspace.querySelector(".t-composer-row") as HTMLElement;
    expect(row.firstElementChild?.classList.contains("rd-attach-plus")).toBe(true);
    expect(row.children[1]?.classList.contains("rd-mic")).toBe(true);
    const hints = workspace.querySelectorAll(".t-hint");
    expect(hints).toHaveLength(1);
    expect(hints[0]?.textContent).toBe("Return to send");
    const send = screen.getByRole("button", { name: "Throw grapple (send)" });
    expect(send.querySelector(".rd-send-face:not([aria-hidden]) .rd-send-label")?.textContent).toBe(
      "Throw",
    );
  });

  it("keeps the grappling scene in a pill while a reply streams", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const send: ReplyDeps["send"] = async (request, onEvent) => {
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 200, requestId: "req_status" });
      await gate;
      onEvent({ type: "chunk", bytes: encoder.encode(anthropicStream("Done.")) });
      onEvent({ type: "end" });
    };
    renderApp(makeDeps({ send }));
    await screen.findByTestId("home-view");
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    typeInComposer("Hello");
    await act(async () => {
      pressInComposer("Enter");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const status = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(".rd-status");
      if (!found) throw new Error("No status yet");
      return found;
    });
    expect(status.querySelector('[data-testid="grappling-animation"]')).toBeTruthy();
    expect(status.querySelector(".rd-status-word")?.textContent).toBe("Grappling");
    expect(status.querySelector(".t-sr")?.textContent).toBe("Grappling Claude Opus 5.5…");
    await act(async () => {
      release();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(document.querySelector(".rd-status")).toBeNull());
  });

  it("slides one segtabs indicator after click, file tab and pane resize in one rAF", async () => {
    mem.seedFile("Alpha/Note.grapple.json", fixtureText(), 5000);
    mem.seedFile("Alpha/readme.txt", "plain text");
    const frames = manualFrames();
    const originalRequest = globalThis.requestAnimationFrame;
    const originalCancel = globalThis.cancelAnimationFrame;
    originalObserver = globalThis.ResizeObserver;
    MockResizeObserver.instances = [];
    globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;
    frames.install();
    const offsets = new Map([
      ["receipt", { left: 10, width: 80 }],
      ["threads", { left: 92, width: 80 }],
      ["memory", { left: 174, width: 80 }],
      ["readme.txt", { left: 256, width: 100 }],
    ]);
    const left = vi
      .spyOn(HTMLElement.prototype, "offsetLeft", "get")
      .mockImplementation(function (this: HTMLElement) {
        return offsets.get(this.getAttribute("aria-label") ?? "")?.left ?? 0;
      });
    const width = vi
      .spyOn(HTMLElement.prototype, "offsetWidth", "get")
      .mockImplementation(function (this: HTMLElement) {
        return offsets.get(this.getAttribute("aria-label") ?? "")?.width ?? 0;
      });
    try {
      renderApp();
      await openHomePath(["Alpha/", "Note"]);
      const workspace = activeWorkspace();
      const segtabs = workspace.querySelector(".rd-segtabs") as HTMLElement;
      const ind = segtabs.querySelector(".rd-segtabs-ind") as HTMLElement;
      expect(segtabs.querySelectorAll(".rd-segtabs-ind")).toHaveLength(1);
      expect(segtabs.firstElementChild).toBe(ind);
      expect(ind.getAttribute("aria-hidden")).toBe("true");
      frames.flush();
      expect(ind.style.left).toBe("10px");
      expect(ind.style.width).toBe("80px");

      fireEvent.click(within(paneHead()).getByRole("tab", { name: "threads" }));
      frames.flush();
      expect(ind.style.left).toBe("92px");
      expect(ind.style.width).toBe("80px");

      await clickTreeRow("readme.txt");
      await waitFor(() =>
        expect(within(paneHead()).getByRole("tab", { name: "readme.txt" })).toBeTruthy(),
      );
      frames.flush();
      expect(ind.style.left).toBe("256px");
      expect(ind.style.width).toBe("100px");

      const observer = observerFor(".rd-segtabs");
      offsets.set("readme.txt", { left: 300, width: 120 });
      const before = frames.pending();
      act(() => {
        for (let index = 0; index < 20; index += 1) observer.trigger();
      });
      expect(frames.pending() - before).toBe(1);
      frames.flush();
      expect(ind.style.left).toBe("300px");
      expect(ind.style.width).toBe("120px");
    } finally {
      left.mockRestore();
      width.mockRestore();
      globalThis.requestAnimationFrame = originalRequest;
      globalThis.cancelAnimationFrame = originalCancel;
    }
  });

  it("adds has-file to the workspace while a file tab is open, and removes it on close", async () => {
    mem.seedFile("Alpha/Note.grapple.json", fixtureText(), 5000);
    mem.seedFile("Alpha/readme.txt", "plain text");
    renderApp();
    await openHomePath(["Alpha/", "Note"]);
    await clickTreeRow("readme.txt");
    await waitFor(() => expect(activeWorkspace().classList.contains("has-file")).toBe(true));
    expect(activeWorkspace().style.getPropertyValue("--rd-right-w")).toBe("520px");
    fireEvent.click(within(paneHead()).getByRole("button", { name: "Close readme.txt" }));
    await waitFor(() => expect(activeWorkspace().classList.contains("has-file")).toBe(false));
  });
});

describe("stage 62: one-shot loading", () => {
  it("shows the asking pill until an aside's first text arrives", async () => {
    setSettings({
      "grapple.lastModel.v1": TEST_LAST_MODEL,
      "grapple.helpers.v1": JSON.stringify({ on: true, models: [HAIKU] }),
      "grapple.chatNaming.v1": "off",
    });
    mem.seedFile("Chats/Chat.grapple.json", fixtureText(), 5000);
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const send: ReplyDeps["send"] = async (request, onEvent) => {
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 200, requestId: "req_aside" });
      await gate;
      onEvent({ type: "chunk", bytes: encoder.encode(anthropicStream("It survives.")) });
      onEvent({ type: "end" });
    };
    renderApp(makeDeps({ send }));
    await openHomePath(["Chats/", "Chat"]);
    const replies = await screen.findAllByTestId("assistant-message");
    const body = replies[0]!.querySelector('[data-testid="reply-text"]') as HTMLElement;
    selectText(body, "concrete case");
    fireEvent.pointerUp(window);
    const bar = await waitFor(() => {
      const found = document.querySelector(".rd-selbar") as HTMLElement | null;
      if (!found) throw new Error("No selection bar");
      return found;
    });
    fireEvent.click(within(bar).getByRole("button", { name: "Ask" }));
    const input = await waitFor(() => {
      const element = document.querySelector(".rd-ask-input") as HTMLInputElement | null;
      if (!element) throw new Error("No ask input");
      return element;
    });
    fireEvent.change(input, { target: { value: "Does it survive?" } });
    act(() => {
      fireEvent.keyDown(input, { key: "Enter" });
    });
    const wait = await waitFor(() => {
      const found = document.querySelector(".rd-ask-wait") as HTMLElement | null;
      if (!found) throw new Error("No asking pill");
      return found;
    });
    expect(wait.querySelector('svg[data-scene="status"]')).toBeTruthy();
    expect(wait.textContent).toContain("Asking");
    expect(wait.textContent).toContain("Claude Haiku 5.5");
    expect(document.querySelector(".rd-ask-answer.markdown")).toBeNull();
    await act(async () => {
      release();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(document.querySelector(".rd-ask-wait")).toBeNull());
    await waitFor(() =>
      expect(document.querySelector(".rd-ask-answer.markdown")?.textContent).toContain(
        "It survives.",
      ),
    );
  });

  it("has no naming pill while a name is pending, and fades the name in when it lands", async () => {
    setSettings({
      "grapple.lastModel.v1": TEST_LAST_MODEL,
      "grapple.helpers.v1": JSON.stringify({ on: true, models: [HAIKU] }),
      "grapple.chatNaming.v1": "auto",
    });
    let releaseNaming: () => void = () => {};
    const namingGate = new Promise<void>((resolve) => {
      releaseNaming = resolve;
    });
    const requests: SendRequest[] = [];
    const send: ReplyDeps["send"] = async (request, onEvent) => {
      requests.push(request);
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 200, requestId: `req_${requests.length}` });
      const parsed = JSON.parse(request.body) as { system?: string };
      const isNaming = parsed.system === NAMING_SYSTEM_TEXT;
      if (isNaming) await namingGate;
      onEvent({
        type: "chunk",
        bytes: encoder.encode(
          anthropicStream(isNaming ? "Prompt caching costs" : "First reply.", isNaming ? 300 : 1000),
        ),
      });
      onEvent({ type: "end" });
    };
    renderApp(makeDeps({ send }));
    await screen.findByTestId("home-view");
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    typeInComposer("How does prompt caching work?");
    await act(async () => {
      pressInComposer("Enter");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(requests).toHaveLength(2));
    expect(document.querySelector(".rd-naming")).toBeNull();
    await act(async () => {
      releaseNaming();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() =>
      expect(document.querySelector(".t-title")?.textContent).toBe("Prompt caching costs"),
    );
    expect(document.querySelector(".t-title")?.classList.contains("is-named")).toBe(true);
    expect(document.querySelector(".rd-naming")).toBeNull();
  });

  it("keeps the title when the name request fails, with no naming pill", async () => {
    setSettings({
      "grapple.lastModel.v1": TEST_LAST_MODEL,
      "grapple.helpers.v1": JSON.stringify({ on: true, models: [HAIKU] }),
      "grapple.chatNaming.v1": "auto",
    });
    let failNaming: () => void = () => {};
    const namingGate = new Promise<void>((_, reject) => {
      failNaming = () => reject(new Error("Naming failed."));
    });
    const requests: SendRequest[] = [];
    const send: ReplyDeps["send"] = async (request, onEvent) => {
      requests.push(request);
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 200, requestId: `req_${requests.length}` });
      const parsed = JSON.parse(request.body) as { system?: string };
      const isNaming = parsed.system === NAMING_SYSTEM_TEXT;
      if (isNaming) await namingGate;
      onEvent({ type: "chunk", bytes: encoder.encode(anthropicStream("First reply.")) });
      onEvent({ type: "end" });
    };
    renderApp(makeDeps({ send }));
    await screen.findByTestId("home-view");
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    typeInComposer("How does prompt caching work?");
    await act(async () => {
      pressInComposer("Enter");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(requests).toHaveLength(2));
    expect(document.querySelector(".rd-naming")).toBeNull();
    await act(async () => {
      failNaming();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(document.querySelector(".rd-naming")).toBeNull());
    expect(document.querySelector(".t-title")?.textContent).toBe("How does prompt caching work?");
  });
});
