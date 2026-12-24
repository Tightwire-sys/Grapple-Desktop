// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import App from "./App";
import { firstProfile, parseProfiles, serializeProfiles } from "../core/profiles";
import { writeNote } from "../core/notes";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import type { ChatFile } from "../core/chat-file";
import type { ModelRef } from "../core/types";
import { getAppInfo } from "../ipc/app";
import { deleteKey, keyStatus, saveKey } from "../ipc/keys";
import { cancelSend } from "../ipc/send";
import { openRouterModels } from "../ipc/openrouter";
import { ollamaModels, ollamaShow } from "../ipc/ollama";
import { openLink } from "../ipc/export";
import { whisperModels, whisperRemove } from "../ipc/voice";
import { updateCheck, updateRestart, updateState } from "../ipc/updates";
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
  notesList,
  notesRead,
  notesTrash,
  notesWrite,
  toolWrite,
  profilesRead,
  profilesWrite,
  settingsRead,
  settingsWrite,
  undoGet,
  undoPut,
  draftsRead,
  draftsWrite,
} from "../ipc/library";
import { attachmentGet, attachmentPick, attachmentPut } from "../ipc/attachments";
import { toolSearch } from "../ipc/search";
import { clearChatFactsCache } from "./files/chat-facts";
import { clearThreadSummaryCache } from "./files/thread-summary";
import { clearModelCache } from "./model-picker/ModelPicker";
import { MemoryLibrary } from "./test-utils/memory-library";
import { resetPrefsForTests } from "./prefs";
import { pressInComposer, typeInComposer } from "./test-utils/composer";
import { resetUpdatesForTests } from "./updates";
import { resetDraftsForTests } from "./files/drafts";
import { resetStartupForTest } from "./pixels/StartupOverlay";

vi.mock("../ipc/platform", () => ({ isTauri: () => true }));
vi.mock("../ipc/updates", () => ({
  updateState: vi.fn(),
  updateCheck: vi.fn(),
  updateRestart: vi.fn(),
}));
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
  notesList: vi.fn(),
  notesRead: vi.fn(),
  notesTrash: vi.fn(),
  notesWrite: vi.fn(),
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
  draftsRead: vi.fn(),
  draftsWrite: vi.fn(),
}));

const NOW = "2026-12-17T10:00:00.000Z";
const CHAT_PATH = "Chats/Chat.grapple.json";
const OPUS: ModelRef = { provider: "anthropic", id: "claude-opus-5-5" };
const encoder = new TextEncoder();

let mem: MemoryLibrary;
let settingsStore = "";
let profilesText = "";
let noteStore = new Map<string, string>();
const undoStore = new Map<string, string>();
let callOrder: string[] = [];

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

function chatFile(): ChatFile {
  return {
    grapple: 2,
    id: "chat-1",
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
        text: "A first reply.",
        createdAt: NOW,
        receiptId: "r1",
      },
      { id: "u2", parentId: "a1", role: "user", text: "Second", createdAt: NOW },
      {
        id: "a2",
        parentId: "u2",
        role: "assistant",
        text: "A second reply.",
        createdAt: NOW,
        receiptId: "r2",
      },
    ],
    receipts: {
      r1: {
        id: "r1",
        provider: "anthropic",
        model: "claude-opus-5-5",
        startedAt: NOW,
        finishedAt: NOW,
        request: { url: "https://api.anthropic.com/v1/messages", headers: {}, body: "{}" },
        response: { status: 200, stopReason: "end_turn" },
        usage: { inputTokens: 1000, outputTokens: 20 },
      },
      r2: {
        id: "r2",
        provider: "anthropic",
        model: "claude-opus-5-5",
        startedAt: NOW,
        finishedAt: NOW,
        request: { url: "https://api.anthropic.com/v1/messages", headers: {}, body: "{}" },
        response: { status: 200, stopReason: "end_turn" },
        usage: { inputTokens: 1000, outputTokens: 20 },
      },
    },
  };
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
  resetDraftsForTests();
  resetUpdatesForTests();
  window.localStorage.clear();
  clearModelCache();
  clearChatFactsCache();
  clearThreadSummaryCache();
  settingsStore = "";
  profilesText = "";
  noteStore = new Map();
  undoStore.clear();
  callOrder = [];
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
  vi.mocked(cancelSend).mockImplementation(async () => {
    callOrder.push("stop");
  });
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
  vi.mocked(notesList).mockImplementation(async () =>
    [...noteStore.entries()].map(([slug, text]) => ({ slug, text })),
  );
  vi.mocked(notesRead).mockImplementation(async (slug) => {
    const text = noteStore.get(slug);
    if (text === undefined) throw { kind: "internal", message: "No such note." };
    return text;
  });
  vi.mocked(notesWrite).mockImplementation(async (slug, contents) => {
    noteStore.set(slug, contents);
  });
  vi.mocked(notesTrash).mockImplementation(async (slug) => {
    noteStore.delete(slug);
    return `${slug}.md.1`;
  });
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
  vi.mocked(profilesRead).mockImplementation(async () => profilesText);
  vi.mocked(profilesWrite).mockImplementation(async (contents) => {
    profilesText = contents;
  });
  vi.mocked(settingsRead).mockImplementation(async () => settingsStore);
  vi.mocked(settingsWrite).mockImplementation(async (contents) => {
    callOrder.push("save");
    settingsStore = contents;
  });
  vi.mocked(draftsRead).mockResolvedValue("");
  vi.mocked(draftsWrite).mockResolvedValue(undefined);
  vi.mocked(undoPut).mockImplementation(async (id, text) => {
    undoStore.set(id, text);
  });
  vi.mocked(undoGet).mockImplementation(async (id) => {
    const value = undoStore.get(id);
    if (value === undefined) throw { kind: "internal", message: "No undo copy." };
    return value;
  });
  vi.mocked(updateState).mockResolvedValue({ state: "idle" });
  vi.mocked(updateCheck).mockResolvedValue({ state: "idle" });
  vi.mocked(updateRestart).mockImplementation(async () => {
    callOrder.push("restart");
  });
});

afterEach(() => {
  cleanup();
  resetPrefsForTests();
  resetDraftsForTests();
  resetUpdatesForTests();
  clearChatFactsCache();
  clearThreadSummaryCache();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("stage 97: top bar restart button", () => {
  it("shows Restart to update before Search chats only when an update is ready", async () => {
    vi.mocked(updateState).mockResolvedValue({ state: "ready", version: "0.1.1" });
    renderApp();
    await screen.findByTestId("home-view");
    const update = await screen.findByRole("button", { name: "Restart to update" });
    expect(update.classList.contains("rd-update")).toBe(true);
    expect(update.getAttribute("title")).toBe("Grapple 0.1.1 is ready");
    const search = screen.getByRole("button", { name: "Search chats" });
    expect(update.compareDocumentPosition(search) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("hides the restart button when no update is ready", async () => {
    renderApp();
    await screen.findByTestId("home-view");
    expect(screen.queryByRole("button", { name: "Restart to update" })).toBeNull();
  });

  it("restarts without a confirm when idle, saving first", async () => {
    vi.mocked(updateState).mockResolvedValue({ state: "ready", version: "0.1.1" });
    renderApp();
    await screen.findByTestId("home-view");
    callOrder = [];
    const button = await screen.findByRole("button", { name: "Restart to update" });
    await act(async () => {
      fireEvent.click(button);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(updateRestart).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(callOrder.indexOf("save")).toBeGreaterThanOrEqual(0);
    expect(callOrder.indexOf("save")).toBeLessThan(callOrder.indexOf("restart"));
  });

  it("does not restart when saving fails, and says so", async () => {
    vi.mocked(updateState).mockResolvedValue({ state: "ready", version: "0.1.1" });
    vi.mocked(settingsWrite).mockRejectedValue(new Error("disk full"));
    renderApp();
    await screen.findByTestId("home-view");
    const button = await screen.findByRole("button", { name: "Restart to update" });
    await act(async () => {
      fireEvent.click(button);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(
      await screen.findByText("Grapple couldn't save your work, so it didn't restart."),
    ).toBeTruthy();
    expect(updateRestart).not.toHaveBeenCalled();
  });

  it("asks first while a reply runs; Wait does nothing, and Restart stops, saves and restarts in order", async () => {
    vi.mocked(updateState).mockResolvedValue({ state: "ready", version: "0.1.1" });
    let release: () => void = () => {};
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const send: ReplyDeps["send"] = async (request, onEvent) => {
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 200, requestId: "req_stream" });
      onEvent({ type: "chunk", bytes: encoder.encode(anthropicStream("Still going")) });
      await pending;
      onEvent({ type: "end" });
    };
    mem.seedFile(CHAT_PATH, JSON.stringify(chatFile()));
    renderApp(makeDeps({ send }));
    await openChatFromHome("Chats", "Chat");
    await screen.findAllByTestId("assistant-message");
    typeInComposer("Another");
    await act(async () => {
      pressInComposer("Enter");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await screen.findByText("Grappling Claude Opus 5.5…");
    const restartButton = await screen.findByRole("button", { name: "Restart to update" });
    callOrder = [];

    fireEvent.click(restartButton);
    const confirm = await screen.findByRole("alertdialog");
    expect(within(confirm).getByText("Restart now?")).toBeTruthy();
    expect(
      within(confirm).getByText(
        "A reply is still running and would stop. If you wait, the update opens the next time you start Grapple.",
      ),
    ).toBeTruthy();
    const waitButton = within(confirm).getByRole("button", { name: "Wait" });
    await waitFor(() => expect(document.activeElement).toBe(waitButton));
    fireEvent.click(waitButton);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(updateRestart).not.toHaveBeenCalled();
    expect(cancelSend).not.toHaveBeenCalled();
    expect(screen.getByText("Grappling Claude Opus 5.5…")).toBeTruthy();

    fireEvent.click(restartButton);
    const second = await screen.findByRole("alertdialog");
    await act(async () => {
      fireEvent.click(within(second).getByRole("button", { name: "Restart" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(updateRestart).toHaveBeenCalledTimes(1));
    expect(callOrder.indexOf("stop")).toBeGreaterThanOrEqual(0);
    expect(callOrder.indexOf("stop")).toBeLessThan(callOrder.indexOf("save"));
    expect(callOrder.indexOf("save")).toBeLessThan(callOrder.indexOf("restart"));
    release();
  });
});

function activeWorkspace(): HTMLElement {
  const panel = [...document.querySelectorAll<HTMLElement>(".tab-panel")].find(
    (element) => !element.hasAttribute("hidden"),
  );
  const workspace = panel?.querySelector<HTMLElement>(".rd-work");
  if (!workspace) throw new Error("No active workspace");
  return workspace;
}

function openPaneTab(name: RegExp): void {
  const head = activeWorkspace().querySelector<HTMLElement>(".rd-pane-head")!;
  fireEvent.click(within(head).getByRole("tab", { name }));
}

async function clickTreeRow(name: string): Promise<void> {
  const tree = activeWorkspace().querySelector<HTMLElement>(".rd-dir")!;
  const row = await within(tree).findByText(name);
  await act(async () => {
    fireEvent.click(row);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function editorView(): EditorView {
  const dom = document.querySelector<HTMLElement>(".rd-doc-cm .cm-editor");
  if (!dom) throw new Error("No CodeMirror editor");
  const view = EditorView.findFromDOM(dom);
  if (!view) throw new Error("No editor view");
  return view;
}

function replaceDoc(text: string): void {
  const view = editorView();
  act(() => {
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
  });
}

function seedProfiles(updates?: { auto: boolean; lastCheckedAt: number | null }): void {
  const base = firstProfile("/Users/test/Documents/Grapple", "p1");
  const file = {
    ...base,
    profiles: [
      ...base.profiles,
      {
        id: "p2",
        name: "Work",
        avatar: "grapple_hypervolt",
        root: "/Users/test/Documents/Grapple",
      },
    ],
    ...(updates === undefined ? {} : { updates }),
  };
  profilesText = serializeProfiles(file);
}

async function openSettingsAbout(): Promise<void> {
  fireEvent.click(await screen.findByRole("button", { name: /^Profile:/ }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Settings" }));
  await screen.findByRole("dialog", { name: "Settings" });
  fireEvent.click(screen.getByRole("button", { name: "About" }));
  await screen.findByRole("heading", { name: "Grapple" });
}

describe("stage 97 fix: updates belong to the app", () => {
  it("keeps the switch off after switching profile", async () => {
    seedProfiles({ auto: false, lastCheckedAt: null });
    renderApp();
    await screen.findByTestId("home-view");
    await openSettingsAbout();
    await screen.findByText("Automatic updates are off");
    expect(
      screen.getByRole("switch", { name: "Update automatically" }).getAttribute("aria-checked"),
    ).toBe("false");
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull());

    fireEvent.click(screen.getByRole("button", { name: "Profile: Personal" }));
    fireEvent.click(
      within(await screen.findByRole("menu", { name: "Profile menu" })).getByRole(
        "menuitemradio",
        { name: /Work/ },
      ),
    );
    await screen.findByRole("button", { name: "Profile: Work" });
    await openSettingsAbout();
    await screen.findByText("Automatic updates are off");
    expect(
      screen.getByRole("switch", { name: "Update automatically" }).getAttribute("aria-checked"),
    ).toBe("false");
    expect(parseProfiles(profilesText)?.updates).toEqual({
      auto: false,
      lastCheckedAt: null,
    });
  });

  it("keeps update settings through profile actions and the intro", async () => {
    const updates = { auto: false, lastCheckedAt: 123456 };
    seedProfiles(updates);
    resetStartupForTest();
    renderApp();
    await screen.findByTestId("home-view");
    await waitFor(() => expect(parseProfiles(profilesText)?.lastIntro).not.toBeUndefined());
    expect(parseProfiles(profilesText)?.updates).toEqual(updates);

    fireEvent.click(screen.getByRole("button", { name: "Profile: Personal" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "New profile…" }));
    const createDialog = await screen.findByRole("dialog", { name: "New profile" });
    fireEvent.change(within(createDialog).getByLabelText("Profile name"), {
      target: { value: "Studio" },
    });
    fireEvent.click(within(createDialog).getByRole("button", { name: "Create profile" }));
    await waitFor(() => expect(parseProfiles(profilesText)?.profiles).toHaveLength(3));
    expect(parseProfiles(profilesText)?.updates).toEqual(updates);

    fireEvent.click(screen.getByRole("button", { name: "Profile: Personal" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Edit profile…" }));
    const editDialog = await screen.findByRole("dialog", { name: "Edit profile" });
    fireEvent.click(within(editDialog).getByRole("button", { name: "Work" }));
    await waitFor(() =>
      expect((within(editDialog).getByLabelText("Profile name") as HTMLInputElement).value).toBe(
        "Work",
      ),
    );
    fireEvent.change(within(editDialog).getByLabelText("Profile name"), {
      target: { value: "Studio Work" },
    });
    fireEvent.click(within(editDialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(parseProfiles(profilesText)?.profiles.find((profile) => profile.id === "p2")?.name).toBe(
        "Studio Work",
      ),
    );
    expect(parseProfiles(profilesText)?.updates).toEqual(updates);

    fireEvent.click(screen.getByRole("button", { name: "Profile: Personal" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Edit profile…" }));
    const deleteDialog = await screen.findByRole("dialog", { name: "Edit profile" });
    fireEvent.click(within(deleteDialog).getByRole("button", { name: "Studio Work" }));
    await waitFor(() =>
      expect(
        (within(deleteDialog).getByLabelText("Profile name") as HTMLInputElement).value,
      ).toBe("Studio Work"),
    );
    fireEvent.click(within(deleteDialog).getByRole("button", { name: "Delete profile" }));
    const confirm = await screen.findByRole("alertdialog");
    fireEvent.click(within(confirm).getByRole("button", { name: "Delete profile" }));
    await waitFor(() => expect(parseProfiles(profilesText)?.profiles).toHaveLength(2));
    expect(parseProfiles(profilesText)?.updates).toEqual(updates);
  });
});

describe("stage 97 fix: restart saves open work", () => {
  it("saves a file just typed before restarting", async () => {
    vi.mocked(updateState).mockResolvedValue({ state: "ready", version: "0.1.1" });
    mem.seedFile(CHAT_PATH, JSON.stringify(chatFile()));
    mem.seedFile("Chats/note.txt", "before");
    renderApp();
    await openChatFromHome("Chats", "Chat");
    await screen.findAllByTestId("assistant-message");
    await clickTreeRow("note.txt");
    await waitFor(() => expect(document.querySelector(".rd-doc-cm .cm-editor")).toBeTruthy());
    vi.mocked(libraryWrite).mockImplementation(async (path, contents) => {
      if (path === "Chats/note.txt") callOrder.push("file-save");
      mem.write(path, contents);
    });
    const restartButton = await screen.findByRole("button", { name: "Restart to update" });
    callOrder = [];
    act(() => {
      replaceDoc("after");
      fireEvent.click(restartButton);
    });
    await waitFor(() => expect(updateRestart).toHaveBeenCalledTimes(1));
    expect(callOrder.indexOf("file-save")).toBeGreaterThanOrEqual(0);
    expect(callOrder.indexOf("file-save")).toBeLessThan(callOrder.indexOf("restart"));
    expect(mem.read("Chats/note.txt")).toBe("after");
  });

  it("saves a memory note just typed before restarting", async () => {
    vi.mocked(updateState).mockResolvedValue({ state: "ready", version: "0.1.1" });
    mem.seedFile(CHAT_PATH, JSON.stringify(chatFile()));
    noteStore.set(
      "plan",
      writeNote({ title: "Plan", keywords: [], updated: "2026-12-23", body: "old body" }),
    );
    vi.mocked(notesWrite).mockImplementation(async (slug, contents) => {
      callOrder.push("note-save");
      noteStore.set(slug, contents);
    });
    renderApp();
    await openChatFromHome("Chats", "Chat");
    await screen.findAllByTestId("assistant-message");
    openPaneTab(/memory/i);
    const pane = await waitFor(() => {
      const found = activeWorkspace().querySelector<HTMLElement>(".rd-right .rd-mem");
      if (!found) throw new Error("No memory pane");
      return found;
    });
    const row = await waitFor(() => {
      const found = pane.querySelector<HTMLElement>(".rd-note-row");
      if (!found) throw new Error("No note row");
      return found;
    });
    fireEvent.click(row);
    await waitFor(() => expect(pane.querySelector(".rd-note-editor")).toBeTruthy());
    fireEvent.click(within(pane).getByRole("button", { name: "Edit" }));
    await waitFor(() => expect(pane.querySelector(".rd-doc-cm .cm-editor")).toBeTruthy());
    const restartButton = await screen.findByRole("button", { name: "Restart to update" });
    callOrder = [];
    act(() => {
      replaceDoc("new body");
      fireEvent.click(restartButton);
    });
    await waitFor(() => expect(updateRestart).toHaveBeenCalledTimes(1));
    expect(callOrder.indexOf("note-save")).toBeGreaterThanOrEqual(0);
    expect(callOrder.indexOf("note-save")).toBeLessThan(callOrder.indexOf("restart"));
    expect(noteStore.get("plan")).toContain("new body");
  });

  it("does not restart when saving an open file fails", async () => {
    vi.mocked(updateState).mockResolvedValue({ state: "ready", version: "0.1.1" });
    mem.seedFile(CHAT_PATH, JSON.stringify(chatFile()));
    mem.seedFile("Chats/note.txt", "before");
    renderApp();
    await openChatFromHome("Chats", "Chat");
    await screen.findAllByTestId("assistant-message");
    await clickTreeRow("note.txt");
    await waitFor(() => expect(document.querySelector(".rd-doc-cm .cm-editor")).toBeTruthy());
    vi.mocked(libraryWrite).mockRejectedValue(new Error("disk full"));
    const restartButton = await screen.findByRole("button", { name: "Restart to update" });
    act(() => {
      replaceDoc("after");
      fireEvent.click(restartButton);
    });
    expect(
      await screen.findByText("Grapple couldn't save your work, so it didn't restart."),
    ).toBeTruthy();
    expect(updateRestart).not.toHaveBeenCalled();
  });
});
