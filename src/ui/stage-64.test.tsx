// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync, readdirSync } from "node:fs";
import App from "./App";
import NewTabPage from "./NewTabPage";
import ReceiptPanel from "./ReceiptPanel";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import type { SendRequest } from "../core/providers/send-events";
import type { ModelRef, Receipt, ReceiptStep } from "../core/types";
import { NAMING_SYSTEM_TEXT } from "../core/chat-naming";
import { CAST_FRAME_MS, castFrameCount } from "../core/cast";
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

function renderNewTabPage(recent: Parameters<typeof NewTabPage>[0]["recent"] = []) {
  const noop = (): void => {};
  const opener = { openChat: noop, openFile: noop, newChat: noop };
  return render(
    <ReplyDepsProvider deps={makeDeps()}>
      <NewTabPage
        active
        opener={opener}
        onClose={noop}
        onOpenSettings={noop}
        onRevealInHome={noop}
        initialModel={null}
        onModelChange={noop}
        recent={recent}
        layout={{ version: 1, folders: {} }}
        libraryRev={0}
        onRenameRecent={async () => null}
        onTrashRecent={async () => null}
      />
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

function rowNamed(name: string): HTMLElement {
  const rows = [...screen.getByTestId("home-view").querySelectorAll<HTMLElement>(".rd-frow")];
  const found = rows.find(
    (row) => row.querySelector(".rd-frow-name > span:last-child")?.textContent === name,
  );
  if (!found) throw new Error(`No row named ${name}`);
  return found;
}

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
  vi.useRealTimers();
  resetPrefsForTests();
  clearChatFactsCache();
  clearThreadSummaryCache();
  clearModelCache();
  vi.clearAllMocks();
});

function chatWithSideThread(title: string): string {
  const now = "2026-12-01T10:00:00.000Z";
  const model = { provider: "anthropic", id: "claude-haiku-5-5" };
  return JSON.stringify({
    grapple: 2,
    id: "chat-depth",
    title,
    createdAt: now,
    updatedAt: now,
    threads: [
      { id: "main", name: "main", head: "m2", forkedFrom: null, model, createdAt: now, updatedAt: now },
      { id: "side", name: "Side question", head: "m4", forkedFrom: "m2", model, createdAt: now, updatedAt: now },
    ],
    messages: [
      { id: "m1", parentId: null, role: "user", text: "Hello", createdAt: now },
      { id: "m2", parentId: "m1", role: "assistant", text: "Hi", createdAt: now },
      { id: "m3", parentId: "m2", role: "user", text: "Side?", createdAt: now },
      { id: "m4", parentId: "m3", role: "assistant", text: "Yes", createdAt: now },
    ],
    receipts: {},
  });
}

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) out.push(...sourceFiles(path));
    else if (!entry.name.includes(".test.") && /\.(tsx?|css)$/.test(entry.name)) out.push(path);
  }
  return out;
}

describe("stage 64: the copied look", () => {
  it("has the folded rules from section 57 in readout.css", () => {
    const readout = css("src/ui/styles/readout.css");
    expect(readout).toContain(".rd-tile > span { min-width: 0; flex: 1; }");
    expect(readout).toContain(".rd-desk .t-icon .name { padding: 0; font: 500 13px/1.35 var(--font-ui); color: var(--text); background: none; clip-path: none; text-align: center; display: -webkit-box; max-width: 96px; overflow: hidden; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow-wrap: anywhere; }");
  });
});

describe("stage 64: the New tab", () => {
  it("plays the greeting cast with the real editor: frame 1 renders and the last frame shows it all", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    renderNewTabPage();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const greet = screen.getByTestId("new-tab-page").querySelector(".rd-greet") as HTMLElement;
    const greeting = greet.getAttribute("aria-label") ?? "";
    expect(greeting.length).toBeGreaterThan(0);
    const hook = greet.querySelector(".rd-greet-hook svg") as SVGElement;
    expect(hook.style.transform).toContain("translateX(-96px)");
    const visibleLetters = [...greet.querySelectorAll<HTMLElement>(".rd-cast-letter")].filter(
      (letter) => letter.style.visibility === "visible",
    );
    expect(visibleLetters.length).toBeLessThan(greeting.length);
    expect(greet.querySelector(".rd-cast-text")).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(CAST_FRAME_MS * castFrameCount(greeting));
    });
    expect(greet.querySelector(".rd-cast-text")).toBeNull();
    expect(greet.textContent).toBe(greeting);
  });

  it("finishes the cast at once when a letter is typed", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    renderNewTabPage();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const greet = screen.getByTestId("new-tab-page").querySelector(".rd-greet") as HTMLElement;
    const greeting = greet.getAttribute("aria-label") ?? "";
    expect(greet.querySelector(".rd-cast-text")).toBeTruthy();

    typeInComposer("a");
    expect(greet.querySelector(".rd-cast-text")).toBeNull();
    expect(greet.textContent).toBe(greeting);
  });

  it("gives each folder tile its full name in the title attribute", async () => {
    const longName = "A Very Long Folder Name That Needs A Tooltip";
    mem.seedFolder(longName);
    renderNewTabPage([
      {
        path: `${longName}/One.grapple.json`,
        title: "One",
        folder: longName,
        lastActivity: 5000,
        cents: 0,
      },
    ]);
    const tile = await within(screen.getByTestId("new-tab-page")).findByRole("button", {
      name: new RegExp(longName),
    });
    expect(tile.getAttribute("title")).toBe(longName);
  });
});

describe("stage 64: Home", () => {
  it("renders a desktop toast inside .rd-desk and a files toast inside .rd-files", async () => {
    mem.seedChat("Chats/Plan.grapple.json", "Plan");
    mem.desktopText = JSON.stringify({
      version: 1,
      pins: [
        { path: "Chats", x: 0, y: 0 },
        { path: "Chats/Plan.grapple.json", x: 112, y: 0 },
      ],
      boxes: [],
    });
    renderApp();
    await screen.findByTestId("home-view");
    const desktop = screen.getByTestId("files-home");
    const pin = await within(desktop).findByRole("button", { name: "Plan" });
    fireEvent.contextMenu(pin, { clientX: 40, clientY: 40 });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Move to Trash…" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Move to Trash" }));
    await waitFor(() =>
      expect(document.querySelector(".rd-desk > .undo-bar")?.textContent).toContain(
        "Moved 1 item to Trash.",
      ),
    );
  });

  it("renders a files toast inside .rd-files", async () => {
    mem.seedFile("Loose.txt", "hello");
    renderApp();
    await screen.findByTestId("home-view");
    const row = await waitFor(() => rowNamed("Loose.txt"));
    fireEvent.contextMenu(row, { clientX: 40, clientY: 40 });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Move to Trash" }));
    await waitFor(() =>
      expect(document.querySelector(".rd-files > .undo-bar")?.textContent).toContain(
        "Moved 1 item to Trash.",
      ),
    );
  });

  it("clears a selection of three pins on a click on empty desktop", async () => {
    mem.seedFolder("Beta");
    mem.desktopText = JSON.stringify({
      version: 1,
      pins: [
        { path: "Chats", x: 0, y: 0 },
        { path: "Alpha", x: 120, y: 0 },
        { path: "Beta", x: 240, y: 0 },
      ],
      boxes: [],
    });
    renderApp();
    await screen.findByTestId("home-view");
    const desktop = screen.getByTestId("files-home");
    fireEvent.click(await within(desktop).findByRole("button", { name: "Chats" }));
    fireEvent.click(await within(desktop).findByRole("button", { name: "Alpha" }), {
      shiftKey: true,
    });
    fireEvent.click(await within(desktop).findByRole("button", { name: "Beta" }), {
      shiftKey: true,
    });
    expect(desktop.querySelectorAll(".t-icon.is-sel")).toHaveLength(3);

    fireEvent.pointerDown(desktop, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
    expect(desktop.querySelectorAll(".t-icon.is-sel")).toHaveLength(0);
  });

  it("commits a rename on a click on empty space in the files card", async () => {
    mem.seedChat("Alpha/Note.grapple.json", "Note");
    renderApp();
    await screen.findByTestId("home-view");
    await openHomePath(["Alpha/"]);
    const row = await waitFor(() => rowNamed("Note"));
    fireEvent.contextMenu(row, { clientX: 40, clientY: 40 });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));
    const input = await screen.findByRole("textbox", { name: "Name" });
    fireEvent.change(input, { target: { value: "Renamed" } });
    const list = document.querySelector(".rd-list") as HTMLElement;
    fireEvent.pointerDown(list, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
    await waitFor(() => expect(mem.has("Alpha/Renamed.grapple.json")).toBe(true));
  });

  it("commits a new folder name on empty-space click and cancels an empty one", async () => {
    renderApp();
    await screen.findByTestId("home-view");
    fireEvent.click(screen.getByRole("button", { name: "New folder" }));
    const input = await screen.findByRole("textbox", { name: "Folder name" });
    fireEvent.change(input, { target: { value: "Notes" } });
    const list = document.querySelector(".rd-list") as HTMLElement;
    fireEvent.pointerDown(list, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
    await waitFor(() => expect(mem.has("Notes")).toBe(true));
    expect(screen.queryByRole("textbox", { name: "Folder name" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "New folder" }));
    await screen.findByRole("textbox", { name: "Folder name" });
    fireEvent.pointerDown(list, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Folder name" })).toBeNull());
  });

  it("clamps pins saved outside the smaller canvas on load, without writing them back", async () => {
    mem.desktopText = JSON.stringify({
      version: 1,
      pins: [{ path: "Chats", x: 1400, y: 1400 }],
      boxes: [],
      viewport: { x: 0, y: 0, zoom: 1 },
    });
    renderApp();
    await screen.findByTestId("home-view");
    const desktop = screen.getByTestId("files-home");
    await within(desktop).findByRole("button", { name: "Chats" });
    const tile = desktop.querySelector('.t-icon[data-path="Chats"]') as HTMLElement;
    expect(parseFloat(tile.style.left)).toBeLessThanOrEqual(800 - 104);
    expect(parseFloat(tile.style.top)).toBeLessThanOrEqual(1200 - 112);
    expect(vi.mocked(libraryDesktopWrite)).not.toHaveBeenCalled();
  });
});

describe("stage 64: the chat", () => {
  it("shows no naming pill while a name is pending, then marks the title is-named when it lands", async () => {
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
      onEvent({ type: "request", url: request.url, headers: [], body: request.body });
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
    expect(document.querySelector(".t-title")?.classList.contains("is-named")).toBe(false);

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

  it("puts the trajectory card right after the ledger in the receipt", () => {
    const start = "2026-12-15T10:00:00.000Z";
    const second = "2026-12-15T10:00:01.000Z";
    const finish = "2026-12-15T10:00:04.000Z";
    const steps: ReceiptStep[] = [
      { kind: "input", at: start, chars: 10, images: 0 },
      {
        kind: "call",
        index: 0,
        startedAt: start,
        finishedAt: second,
        inputTokens: 10,
        outputTokens: 4,
        stopReason: "end_turn",
      },
      {
        kind: "tool",
        callId: "toolu_1",
        name: "edit_file",
        path: "notes.md",
        startedAt: second,
        finishedAt: finish,
        state: "done",
      },
    ];
    const receipt: Receipt = {
      id: "r1",
      provider: "anthropic",
      model: "claude-haiku-5-5",
      startedAt: start,
      finishedAt: finish,
      request: {
        url: "https://api.anthropic.com/v1/messages",
        headers: { "content-type": "application/json" },
        body: "{}",
      },
      response: { status: 200, stopReason: "end_turn" },
      usage: { inputTokens: 10, outputTokens: 4 },
      steps,
    };
    const { container } = render(<ReceiptPanel receipt={receipt} chatCents={0.1} todayCents={0.2} />);
    const ledger = container.querySelector(".rd-ledger") as HTMLElement;
    const traj = container.querySelector(".rd-traj-sec") as HTMLElement;
    expect(ledger).toBeTruthy();
    expect(traj).toBeTruthy();
    expect(ledger.nextElementSibling).toBe(traj);
  });

  it("slides the pane tab pill only on a click on a pane tab", async () => {
    mem.seedFile("Alpha/Note.grapple.json", fixtureText(), 5000);
    mem.seedFile("Alpha/readme.txt", "plain text");
    renderApp();
    await openHomePath(["Alpha/", "Note"]);
    const workspace = activeWorkspace();
    await waitFor(() => expect(workspace.querySelector(".rd-segtabs")).toBeTruthy());
    const segtabs = workspace.querySelector(".rd-segtabs") as HTMLElement;
    const ind = segtabs.querySelector(".rd-segtabs-ind") as HTMLElement;
    expect(segtabs.classList.contains("is-sliding")).toBe(false);

    fireEvent.click(within(paneHead()).getByRole("tab", { name: "threads" }));
    expect(segtabs.classList.contains("is-sliding")).toBe(true);
    fireEvent.transitionEnd(ind, { propertyName: "left" });
    expect(segtabs.classList.contains("is-sliding")).toBe(false);

    await clickTreeRow("readme.txt");
    await waitFor(() =>
      expect(within(paneHead()).getByRole("tab", { name: "readme.txt" })).toBeTruthy(),
    );
    expect(segtabs.classList.contains("is-sliding")).toBe(false);

    fireEvent.click(within(paneHead()).getByRole("tab", { name: "receipt" }));
    expect(segtabs.classList.contains("is-sliding")).toBe(true);
    fireEvent.click(screen.getByRole("tab", { name: "Home" }));
    fireEvent.click(screen.getByRole("tab", { name: "Friday launch intro" }));
    expect(segtabs.classList.contains("is-sliding")).toBe(false);
  });
});

describe("stage 64: the window", () => {
  it("sets the minimum window to 960×640", () => {
    const config = JSON.parse(css("src-tauri/tauri.conf.json")) as {
      app: { windows: Array<{ minWidth: number; minHeight: number }> };
    };
    expect(config.app.windows[0]?.minWidth).toBe(960);
    expect(config.app.windows[0]?.minHeight).toBe(640);
  });
});

describe("stage 64 fix round", () => {
  it("steps a nested folder's row and a chat's thread row one level deeper than their parent", async () => {
    mem.seedFolder("Alpha/Sub");
    mem.seedFolder("Alpha/Sub/Inner");
    mem.seedFile("Alpha/Chat.grapple.json", chatWithSideThread("Chat"), 5000);
    renderApp();
    await openHomePath(["Alpha/", "Chat"]);
    const workspace = activeWorkspace();
    const tree = workspace.querySelector<HTMLElement>(".rd-dir")!;
    const subRow = await waitFor(() => {
      const found = [...tree.querySelectorAll<HTMLElement>(".rd-row")].find(
        (row) => row.querySelector(".rd-row-name")?.textContent === "Sub/",
      );
      if (!found) throw new Error("No Sub row");
      return found;
    });
    await act(async () => {
      fireEvent.click(subRow);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const innerRow = await waitFor(() => {
      const found = [...tree.querySelectorAll<HTMLElement>(".rd-row")].find(
        (row) => row.querySelector(".rd-row-name")?.textContent === "Inner/",
      );
      if (!found) throw new Error("No Inner row");
      return found;
    });
    const chatRow = [...tree.querySelectorAll<HTMLElement>(".rd-row")].find(
      (row) => row.querySelector(".rd-row-name")?.textContent === "Chat",
    )!;
    const threadRow = await waitFor(() => {
      const found = tree.querySelector<HTMLElement>(".rd-row--thread");
      if (!found) throw new Error("No thread row");
      return found;
    });
    expect(Number(innerRow.style.getPropertyValue("--depth"))).toBe(
      Number(subRow.style.getPropertyValue("--depth")) + 1,
    );
    expect(Number(threadRow.style.getPropertyValue("--depth"))).toBe(
      Number(chatRow.style.getPropertyValue("--depth")) + 1,
    );
  });

  it("gives the wallpaper swatch a non-empty data-clip-ok reason and never an empty one", () => {
    const settings = css("src/ui/Settings.tsx");
    expect(settings).toContain('data-clip-ok="pattern preview"');
    for (const file of sourceFiles(`${ROOT}/src`)) {
      const text = readFileSync(file, "utf8");
      for (const match of text.matchAll(/data-clip-ok(?:=("[^"]*"|'[^']*'|\{[^}]*\}))?/g)) {
        expect(match[0], file).not.toBe("data-clip-ok");
        expect(match[1], file).toBeTruthy();
      }
    }
  });

  it("sets the traffic lights 14px in, centered on the 46px top row (stage 65)", () => {
    const config = JSON.parse(css("src-tauri/tauri.conf.json")) as {
      app: { windows: Array<{ trafficLightPosition?: { x: number; y: number } }> };
    };
    expect(config.app.windows[0]?.trafficLightPosition).toEqual({ x: 14, y: 25 });
  });

  it("has the folded content and paint-containment overrides, and loads only tokens and readout", () => {
    const readout = css("src/ui/styles/readout.css");
    const prototype = css("docs/prototypes/readout/readout.css");
    expect(readout).toBe(prototype);
    expect(readout).toContain(".content { display: flex; flex: 1 1 auto; min-height: 0; overflow: visible; }");
    expect(readout).toContain(".tab-panel { display: flex; flex: 1 1 auto; flex-direction: column; min-height: 0; contain: layout; }");
    const main = css("src/main.tsx");
    expect(main).toContain('"./ui/styles/tokens.css"');
    const readoutAt = main.indexOf('"./ui/styles/readout.css"');
    const tokensAt = main.indexOf('"./ui/styles/tokens.css"');
    expect(readoutAt).toBeGreaterThan(tokensAt);
    for (const removed of ["app.css", "template.css", "deco.css", "providers.css"]) {
      expect(main).not.toContain(`"./ui/styles/${removed}"`);
    }
    for (const file of ["src/ui/styles/readout.css"]) {
      const text = css(file).replace(/\/\*[\s\S]*?\*\//g, "");
      for (const match of text.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
        const selector = match[1]!.trim();
        const body = match[2]!;
        if (!/(overflow|contain)/.test(body)) continue;
        for (const part of selector.split(",").map((item) => item.trim())) {
          if (!/(^|[\s>+~])(\.content|\.tab-panel)($|[\s>+~.:#\[])/.test(part)) continue;
          expect(part, `${file}: only a single-class selector can tie the fold`).toMatch(
            /^\.(content|tab-panel)$/,
          );
          expect(body, `${file} ${part}`).not.toMatch(/!important/);
        }
      }
    }
  });
});
