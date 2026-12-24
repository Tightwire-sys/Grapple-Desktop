// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import App from "./App";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import { DRAFT_SAVE_DEBOUNCE_MS, DRAFTS_MAX_BYTES, SYNC_POLL_MS } from "../core/config";
import {
  chatDraftKey,
  folderDraftKey,
  NEW_TAB_DRAFT_KEY,
  parseDrafts,
  serializeDrafts,
} from "../core/drafts";
import { firstProfile, serializeProfiles } from "../core/profiles";
import { getAppInfo } from "../ipc/app";
import { deleteKey, keyStatus } from "../ipc/keys";
import { cancelSend } from "../ipc/send";
import { openRouterModels } from "../ipc/openrouter";
import { ollamaModels, ollamaShow } from "../ipc/ollama";
import { attachmentGet, attachmentPick, attachmentPut } from "../ipc/attachments";
import type { AttachmentPutResult } from "../ipc/attachments";
import type { FileExt } from "../core/types";
import {
  draftsRead,
  draftsWrite,
  libraryCloud,
  libraryCreateFolder,
  libraryDesktopRead,
  libraryDesktopWrite,
  libraryLayoutRead,
  libraryLayoutWrite,
  libraryList,
  libraryPoll,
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
  profilesRead,
  profilesWrite,
  settingsRead,
  settingsWrite,
  toolWrite,
  undoGet,
  undoPut,
} from "../ipc/library";
import {
  linkCloud,
  linkList,
  linkPath,
  linkPickFolder,
  linkPutBytes,
  linkRead,
  linkReadBytes,
  linkSetMode,
  linkShowInFinder,
  linkSize,
  linkTrash,
  linkUnlink,
  linkWrite,
  projectLinks,
} from "../ipc/links";
import { toolSearch } from "../ipc/search";
import { isFullscreen, onResized } from "../ipc/window";
import {
  whisperDownload,
  whisperDownloadCancel,
  whisperModels,
  whisperRemove,
  whisperSetModel,
  whisperTranscribe,
} from "../ipc/voice";
import { clearChatFactsCache } from "./files/chat-facts";
import { clearThreadSummaryCache } from "./files/thread-summary";
import { resetDraftsForTests } from "./files/drafts";
import { MemoryLibrary } from "./test-utils/memory-library";
import { resetPrefsForTests } from "./prefs";
import { streamingAnthropicSend, TEST_LAST_MODEL } from "./test-utils/fake-anthropic";
import { composerRegistry } from "./composer/editor-registry";
import { typeInComposer, typeMoreInComposer } from "./test-utils/composer";

vi.mock("../ipc/app", () => ({ getAppInfo: vi.fn() }));
vi.mock("../ipc/keys", () => ({ keyStatus: vi.fn(), saveKey: vi.fn(), deleteKey: vi.fn() }));
vi.mock("../ipc/send", () => ({ send: vi.fn(), cancelSend: vi.fn() }));
vi.mock("../ipc/voice", () => ({
  whisperModels: vi.fn(),
  whisperDownload: vi.fn(),
  whisperDownloadCancel: vi.fn(),
  whisperRemove: vi.fn(),
  whisperSetModel: vi.fn(),
  whisperTranscribe: vi.fn(),
}));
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
  openOllamaDownload: vi.fn(),
}));
vi.mock("../ipc/attachments", () => ({
  attachmentPick: vi.fn(),
  attachmentPut: vi.fn(),
  attachmentPutPath: vi.fn(),
  attachmentGet: vi.fn(),
}));
vi.mock("../ipc/library", () => ({
  draftsRead: vi.fn(),
  draftsWrite: vi.fn(),
  libraryRoot: vi.fn(),
  libraryList: vi.fn(),
  libraryRead: vi.fn(),
  libraryReadBytes: vi.fn(),
  libraryPutBytes: vi.fn(),
  librarySize: vi.fn(),
  libraryWrite: vi.fn(),
  libraryPoll: vi.fn(),
  libraryCloud: vi.fn(),
  toolWrite: vi.fn(),
  memoryRead: vi.fn(),
  memoryWrite: vi.fn(),
  notesList: vi.fn(),
  notesRead: vi.fn(),
  notesWrite: vi.fn(),
  notesTrash: vi.fn(),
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
  libraryImportScan: vi.fn(),
  libraryImportCopy: vi.fn(),
}));
vi.mock("../ipc/links", () => ({
  projectLinks: vi.fn(),
  linkPath: vi.fn(),
  linkPickFolder: vi.fn(),
  linkRelink: vi.fn(),
  linkUnlink: vi.fn(),
  linkSetMode: vi.fn(),
  linkShowInFinder: vi.fn(),
  linkList: vi.fn(),
  linkCloud: vi.fn(),
  linkRead: vi.fn(),
  linkSize: vi.fn(),
  linkReadBytes: vi.fn(),
  linkWrite: vi.fn(),
  linkPutBytes: vi.fn(),
  linkTrash: vi.fn(),
}));
vi.mock("../ipc/search", () => ({ toolSearch: vi.fn() }));
vi.mock("../ipc/window", () => ({ isFullscreen: vi.fn(), onResized: vi.fn() }));
vi.mock("../ipc/export", () => ({
  openLink: vi.fn(),
  fileExport: vi.fn(),
  fileReveal: vi.fn(),
}));
vi.mock("../ipc/documents", () => ({ pdfBuild: vi.fn() }));
vi.mock("./model-picker/ModelPicker", () => ({
  default: () => <button type="button">model</button>,
}));

class MockResizeObserver {
  static instances: MockResizeObserver[] = [];
  callback: ResizeObserverCallback;
  targets: Element[] = [];
  disconnected = false;
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    MockResizeObserver.instances.push(this);
  }
  observe(target: Element) {
    this.targets.push(target);
  }
  unobserve() {}
  disconnect() {
    this.disconnected = true;
  }
  trigger(height: number) {
    const entries = this.targets.map(
      (target) =>
        ({
          target,
          contentRect: { height } as DOMRectReadOnly,
        }) as unknown as ResizeObserverEntry,
    );
    this.callback(entries, this as unknown as ResizeObserver);
  }
}

const NOW = "2026-12-22T10:00:00.000Z";
const ALPHA = "Project/Alpha.grapple.json";
const BETA = "Project/Beta.grapple.json";
const V2 = `${process.cwd()}/tests/fixtures/chat-v2-branched.grapple.json`;
let mem: MemoryLibrary;
let profilesText = "";
let settingsByRoot: Map<string, string>;
let draftFiles: Map<string, string>;
let draftWrites: Array<{ profile: string; contents: string }>;
let callOrder: string[];
let pollChanged: Set<string>;
let fakeSend: ReturnType<typeof streamingAnthropicSend>;

function makeChat(id: string, title: string, reply = "The first reply passage."): string {
  return JSON.stringify({
    grapple: 2,
    id,
    title,
    createdAt: NOW,
    updatedAt: NOW,
    threads: [
      {
        id: "main",
        name: "main",
        head: "a1",
        forkedFrom: null,
        model: { provider: "anthropic", id: "claude-opus-5-5" },
        createdAt: NOW,
        updatedAt: NOW,
      },
    ],
    messages: [
      { id: "u1", parentId: null, role: "user", text: "Hello", createdAt: NOW },
      { id: "a1", parentId: "u1", role: "assistant", text: reply, createdAt: NOW, receiptId: "r1" },
    ],
    receipts: {
      r1: {
        id: "r1",
        provider: "anthropic",
        model: "claude-opus-5-5",
        startedAt: NOW,
        finishedAt: NOW,
        request: { url: "https://api.anthropic.com/v1/messages", headers: {}, body: "{}" },
        response: { stopReason: "end_turn" },
        usage: { inputTokens: 10, outputTokens: 5 },
        cost: { actualCents: 0.1, priceFileDate: "2026-11-03" },
      },
    },
  });
}

function seedChat(path: string, id: string, title: string, reply?: string): void {
  const slash = path.lastIndexOf("/");
  const dir = slash === -1 ? "" : path.slice(0, slash);
  if (dir.length > 0 && !mem.has(dir)) {
    let current = "";
    for (const part of dir.split("/")) {
      current = current.length === 0 ? part : `${current}/${part}`;
      if (!mem.has(current)) mem.seedFolder(current);
    }
  }
  mem.seedFile(path, makeChat(id, title, reply));
}

function seedDraft(profile: string, key: string, text: string, quotes: string[] = []): void {
  const entries = parseDrafts(draftFiles.get(profile) ?? "").drafts;
  entries[key] = { text, quotes, at: 1 };
  draftFiles.set(profile, serializeDrafts(entries));
}

function draftEntries(profile = "personal"): Record<string, { text: string; quotes: string[]; at: number }> {
  const parsed = parseDrafts(draftFiles.get(profile) ?? "");
  return parsed.valid ? parsed.drafts : {};
}

function makeDeps(send: ReplyDeps["send"] = fakeSend.send): ReplyDeps {
  let next = 0;
  return {
    now: () => NOW,
    sleep: async () => {},
    newId: () => `id-${++next}`,
    send,
  };
}

function renderApp(send: ReplyDeps["send"] = fakeSend.send) {
  return render(
    <ReplyDepsProvider deps={makeDeps(send)}>
      <App />
    </ReplyDepsProvider>,
  );
}

function renderAppStrict(send: ReplyDeps["send"] = fakeSend.send) {
  return render(
    <StrictMode>
      <ReplyDepsProvider deps={makeDeps(send)}>
        <App />
      </ReplyDepsProvider>
    </StrictMode>,
  );
}

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 12; index += 1) await Promise.resolve();
  });
}

async function flushDraftWrites(): Promise<void> {
  fireEvent.blur(window);
  await flushMicrotasks();
}

function activeWorkspace(): HTMLElement {
  const workspace = [...screen.getAllByTestId("workspace")].find(
    (panel) => panel.closest(".tab-panel")?.hasAttribute("hidden") === false,
  );
  if (!workspace) throw new Error("No active workspace");
  return workspace;
}

function activeInput(): HTMLElement | null {
  return document.querySelector<HTMLElement>(
    ".tab-panel:not([hidden]) .t-composer-input",
  );
}

function activeText(): string {
  return activeInput()?.textContent ?? "";
}

async function goHome(): Promise<void> {
  fireEvent.click(screen.getByRole("tab", { name: "Home" }));
  await waitFor(() =>
    expect(
      document.querySelector('.tab-panel:not([hidden]) [data-testid="home-view"]'),
    ).toBeTruthy(),
  );
}

async function openHomeRow(path: string): Promise<void> {
  const slash = path.lastIndexOf("/");
  if (slash > 0) {
    const parent = path.slice(0, slash);
    if (document.querySelector(`[data-path="${parent}"]`) === null) {
      await openHomeRow(parent);
    }
  }
  await waitFor(() => {
    expect(document.querySelector(`[data-path="${path}"]`)).toBeTruthy();
  });
  const row = document.querySelector<HTMLElement>(`[data-path="${path}"]`)!;
  await act(async () => {
    fireEvent.doubleClick(row);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function openChat(path: string, title: string): Promise<void> {
  if (document.querySelector('.tab-panel:not([hidden]) [data-testid="home-view"]') === null) {
    await goHome();
  }
  await openHomeRow(path);
  await waitFor(() => {
    expect(activeInput()).toBeTruthy();
    expect(activeWorkspace().querySelector(".t-title")?.textContent).toBe(title);
  });
  await flushMicrotasks();
}

async function typeActive(text: string): Promise<void> {
  let input = activeInput();
  if (!input) {
    input = await waitFor(() => {
      const found = activeInput();
      if (!found) throw new Error("No active composer");
      return found;
    });
  }
  await flushMicrotasks();
  fireEvent.focus(input);
  await act(async () => {
    await Promise.resolve();
  });
  if (composerRegistry().handle.element() !== activeInput()) {
    input = activeInput();
    if (input) fireEvent.focus(input);
  }
  expect(composerRegistry().handle.element()).toBe(activeInput());
  typeInComposer(text);
}

function tabList(): HTMLElement {
  return screen.getByRole("tablist", { name: "Tabs" });
}

function tabByName(name: string): HTMLElement {
  const found = within(tabList()).getAllByRole("tab", { name }).find((tab) =>
    tab.classList.contains("rd-tab"),
  );
  if (!found) throw new Error(`No tab ${name}`);
  return found;
}

function tabsByName(name: string): HTMLElement[] {
  return within(tabList())
    .queryAllByRole("tab", { name })
    .filter((tab) => tab.classList.contains("rd-tab"));
}

function clickTab(name: string): void {
  fireEvent.click(tabByName(name));
}

function closeTabElement(tab: HTMLElement): void {
  const close = tab.querySelector<HTMLElement>(".rd-tab-close");
  if (!close) throw new Error("No tab close");
  fireEvent.click(close);
}

async function sendInActive(): Promise<void> {
  const input = await waitFor(() => {
    const found = activeInput();
    if (!found) throw new Error("No active composer");
    return found;
  });
  fireEvent.focus(input);
  await act(async () => {
    fireEvent.keyDown(input, { key: "Enter" });
    for (let index = 0; index < 20; index += 1) {
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  });
}

function activeReplyText(needle: string): HTMLElement {
  const replies = within(activeWorkspace()).getAllByTestId("assistant-message");
  for (const reply of replies) {
    const body = reply.querySelector<HTMLElement>('[data-testid="reply-text"]');
    if (body && (body.textContent ?? "").includes(needle)) return body;
  }
  throw new Error(`No reply containing ${needle}`);
}

function textNodeIn(root: Node, needle: string): Text {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (node.data.includes(needle)) return node;
  }
  throw new Error(`No text node with ${needle}`);
}

async function addQuote(needle: string): Promise<void> {
  const body = activeReplyText(needle);
  const node = textNodeIn(body, needle);
  const start = node.data.indexOf(needle);
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, start + needle.length);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  fireEvent.pointerUp(window);
  const bar = await waitFor(() => {
    const found = document.querySelector<HTMLElement>(".rd-selbar");
    if (!found) throw new Error("No selection bar");
    return found;
  });
  fireEvent.click(within(bar).getByRole("button", { name: "Quote" }));
  await waitFor(() => expect(document.querySelector(".rd-quote-chip")).toBeTruthy());
}

function paneTab(name: RegExp): HTMLElement {
  const right = activeWorkspace().querySelector<HTMLElement>(".rd-right")!;
  const tabs = within(right).getByRole("tablist", { name: "Right pane" });
  const tab = within(tabs)
    .getAllByRole("tab")
    .find((item) => name.test(item.textContent ?? ""));
  if (!tab) throw new Error(`No right pane tab ${name}`);
  return tab;
}

function threadRing(name: string): HTMLElement {
  const node = [...activeWorkspace().querySelectorAll<HTMLElement>(".rd-tmap-node")].find(
    (item) => item.getAttribute("aria-label") === name,
  );
  if (!node) throw new Error(`No thread ring ${name}`);
  return node;
}

beforeEach(() => {
  resetPrefsForTests();
  resetDraftsForTests();
  window.localStorage.clear();
  window.localStorage.setItem("grapple.lastModel.v1", TEST_LAST_MODEL);
  window.localStorage.setItem("grapple.chatNaming.v1", "off");
  clearChatFactsCache();
  clearThreadSummaryCache();
  profilesText = "";
  settingsByRoot = new Map();
  draftFiles = new Map();
  draftWrites = [];
  callOrder = [];
  pollChanged = new Set();
  fakeSend = streamingAnthropicSend();
  mem = new MemoryLibrary();
  mem.seedFolder("Chats");
  mem.seedFolder("Project");
  mem.seedFolder("Project/Sub");
  mem.seedFile("Project/about.md", "# About Project");
  seedChat(ALPHA, "chat-alpha", "Alpha");
  seedChat(BETA, "chat-beta", "Beta");
  mem.desktopText = JSON.stringify({
    version: 1,
    pins: [{ path: "Project", x: 0, y: 0 }],
    boxes: [],
  });
  vi.mocked(getAppInfo).mockResolvedValue({ name: "Grapple", version: "0.1.0" });
  vi.mocked(keyStatus).mockImplementation(async (provider: string) => provider === "anthropic");
  vi.mocked(deleteKey).mockResolvedValue(undefined);
  vi.mocked(cancelSend).mockResolvedValue(undefined);
  vi.mocked(openRouterModels).mockResolvedValue('{"data":[]}');
  vi.mocked(ollamaModels).mockResolvedValue('{"models":[]}');
  vi.mocked(ollamaShow).mockResolvedValue({ capabilities: [], thinkLevels: [], thinkDefault: null });
  vi.mocked(attachmentPick).mockResolvedValue({ files: [], errors: [] });
  vi.mocked(attachmentPut).mockImplementation(
    async (base64: string, ext?: FileExt): Promise<AttachmentPutResult> => {
      const resolvedExt: AttachmentPutResult["ext"] = ext ?? "png";
      return {
        sha256: "11".repeat(32),
        bytes: base64.length,
        mediaType: resolvedExt === "txt" ? "text/plain" : "image/png",
        ext: resolvedExt,
      };
    },
  );
  vi.mocked(attachmentGet).mockResolvedValue("");
  vi.mocked(libraryRoot).mockResolvedValue("/Users/test/Documents/Grapple");
  vi.mocked(libraryList).mockImplementation(async (dir) => mem.listEntries(dir));
  vi.mocked(libraryRead).mockImplementation(async (path, options) => {
    const optionValue = options as { download?: boolean } | undefined;
    if (optionValue?.download === false && mem.cloud.has(path)) {
      throw { kind: "not_downloaded", message: "This file is in iCloud and not on this Mac." };
    }
    return mem.read(path);
  });
  vi.mocked(libraryReadBytes).mockResolvedValue(new ArrayBuffer(0));
  vi.mocked(libraryPutBytes).mockResolvedValue(undefined);
  vi.mocked(librarySize).mockImplementation(async (path) => {
    try {
      return new TextEncoder().encode(mem.read(path)).length;
    } catch {
      return 0;
    }
  });
  vi.mocked(libraryWrite).mockImplementation(async (path, contents) => {
    mem.write(path, contents);
    return {};
  });
  vi.mocked(libraryPoll).mockImplementation(async (paths: string[]) =>
    paths
      .filter((path) => pollChanged.has(path))
      .map((path) => ({ path, changed: true, missing: false })),
  );
  vi.mocked(libraryCloud).mockImplementation(async (path) => mem.cloud.has(path));
  vi.mocked(toolWrite).mockResolvedValue(undefined);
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
    return {};
  });
  vi.mocked(libraryDesktopRead).mockImplementation(async () => mem.desktopRead());
  vi.mocked(libraryDesktopWrite).mockImplementation(async (contents) => {
    mem.desktopWrite(contents);
    return {};
  });
  vi.mocked(memoryRead).mockResolvedValue("");
  vi.mocked(memoryWrite).mockResolvedValue(undefined);
  vi.mocked(notesList).mockResolvedValue([]);
  vi.mocked(notesRead).mockResolvedValue("");
  vi.mocked(notesWrite).mockResolvedValue(undefined);
  vi.mocked(notesTrash).mockResolvedValue("");
  vi.mocked(profilesRead).mockImplementation(async () => profilesText);
  vi.mocked(profilesWrite).mockImplementation(async (contents) => {
    callOrder.push("profilesWrite");
    profilesText = contents;
  });
  vi.mocked(settingsRead).mockImplementation(async () => {
    const parsed = JSON.parse(profilesText || "null") as
      | { active?: string; profiles?: Array<{ id: string; root: string }> }
      | null;
    const activeId = parsed?.active;
    const root =
      parsed?.profiles?.find((profile) => profile.id === activeId)?.root ??
      "/Users/test/Documents/Grapple";
    return settingsByRoot.get(root) ?? "";
  });
  vi.mocked(settingsWrite).mockImplementation(async (contents) => {
    const parsed = JSON.parse(profilesText || "null") as
      | { active?: string; profiles?: Array<{ id: string; root: string }> }
      | null;
    const activeId = parsed?.active;
    const root =
      parsed?.profiles?.find((profile) => profile.id === activeId)?.root ??
      "/Users/test/Documents/Grapple";
    settingsByRoot.set(root, contents);
  });
  vi.mocked(draftsRead).mockImplementation(async (profile) => draftFiles.get(profile) ?? "");
  vi.mocked(draftsWrite).mockImplementation(async (profile, contents) => {
    callOrder.push(`draftsWrite:${profile}`);
    draftWrites.push({ profile, contents });
    draftFiles.set(profile, contents);
  });
  vi.mocked(undoPut).mockResolvedValue(undefined);
  vi.mocked(undoGet).mockResolvedValue("");
  vi.mocked(projectLinks).mockResolvedValue([]);
  vi.mocked(linkPath).mockResolvedValue("/Users/test/Survey data");
  vi.mocked(linkList).mockResolvedValue([]);
  vi.mocked(linkCloud).mockResolvedValue(false);
  vi.mocked(linkRead).mockResolvedValue("");
  vi.mocked(linkSize).mockResolvedValue(0);
  vi.mocked(linkReadBytes).mockResolvedValue(new ArrayBuffer(0));
  vi.mocked(linkWrite).mockResolvedValue(undefined);
  vi.mocked(linkPutBytes).mockResolvedValue(undefined);
  vi.mocked(linkTrash).mockResolvedValue("");
  vi.mocked(linkPickFolder).mockResolvedValue(null);
  vi.mocked(linkSetMode).mockResolvedValue(undefined);
  vi.mocked(linkShowInFinder).mockResolvedValue(undefined);
  vi.mocked(linkUnlink).mockResolvedValue(undefined);
  vi.mocked(toolSearch).mockResolvedValue({ hits: [], stopped: false });
  vi.mocked(isFullscreen).mockResolvedValue(false);
  vi.mocked(onResized).mockResolvedValue(() => {});
  vi.mocked(whisperModels).mockResolvedValue(["base"]);
  vi.mocked(whisperDownload).mockResolvedValue(undefined);
  vi.mocked(whisperDownloadCancel).mockResolvedValue(undefined);
  vi.mocked(whisperRemove).mockResolvedValue(undefined);
  vi.mocked(whisperSetModel).mockResolvedValue(undefined);
  vi.mocked(whisperTranscribe).mockResolvedValue("");
});

afterEach(() => {
  cleanup();
  resetPrefsForTests();
  resetDraftsForTests();
  vi.useRealTimers();
  vi.clearAllMocks();
  window.getSelection()?.removeAllRanges();
});

describe("stage 82: chats", () => {
  it("keeps a draft when opening another chat, closing the tab and reopening it", async () => {
    renderApp();
    await openChat(ALPHA, "Alpha");
    await typeActive("Alpha draft");
    await flushDraftWrites();

    await openChat(BETA, "Beta");
    expect(activeText()).toBe("");
    await typeActive("Beta draft");
    await flushDraftWrites();

    clickTab("Alpha");
    await waitFor(() => expect(activeText()).toBe("Alpha draft"));

    const alphaTab = tabByName("Alpha");
    closeTabElement(alphaTab);
    await waitFor(() => expect(tabsByName("Alpha")).toHaveLength(0));
    await openChat(ALPHA, "Alpha");
    await waitFor(() => expect(activeText()).toBe("Alpha draft"));
  });

  it("keeps a draft and its quotes across remount, rename and move", async () => {
    const view = renderApp();
    await openChat(ALPHA, "Alpha");
    await addQuote("first reply passage");
    await typeActive("with quoted draft");
    await flushDraftWrites();
    expect(draftEntries()[chatDraftKey("chat-alpha", "main")]).toMatchObject({
      text: "with quoted draft",
      quotes: ["first reply passage"],
    });

    view.unmount();
    act(() => {
      window.getSelection()?.removeAllRanges();
    });
    mem.rename(ALPHA, "Project/Sub/Moved.grapple.json");
    renderApp();
    await openChat("Project/Sub/Moved.grapple.json", "Alpha");
    await waitFor(() => expect(activeText()).toBe("with quoted draft"));
    await waitFor(() =>
      expect(document.querySelector(".rd-quote-chip > span")?.textContent).toBe(
        "first reply passage",
      ),
    );
  });
});

describe("stage 82: branches", () => {
  it("keeps a draft per branch, keeps it on a new branch and Escape, and sending leaves the other", async () => {
    mem.seedFile("Chats/Branched.grapple.json", readFileSync(V2, "utf8"));
    renderApp();
    await openChat("Chats/Branched.grapple.json", "Friday launch plan");

    await typeActive("main draft");
    await flushDraftWrites();
    fireEvent.click(paneTab(/threads/i));
    fireEvent.click(threadRing("Make it shorter"));
    await waitFor(() => expect(activeText()).toBe(""));
    await typeActive("side draft");
    await flushDraftWrites();
    fireEvent.click(threadRing("main (main)"));
    await waitFor(() => expect(activeText()).toBe("main draft"));

    const reply = within(activeWorkspace()).getAllByTestId("assistant-message")[0]!;
    fireEvent.click(reply.querySelector(".rd-msg-branch") as HTMLElement);
    await waitFor(() =>
      expect(activeWorkspace().querySelector(".rd-branch-mark")).toBeTruthy(),
    );
    await waitFor(() => expect(activeText()).toBe("main draft"));
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(activeWorkspace().querySelector(".rd-branch-mark")).toBeNull());
    await waitFor(() => expect(activeText()).toBe("main draft"));

    fireEvent.click(
      within(activeWorkspace()).getAllByTestId("assistant-message")[0]!.querySelector(
        ".rd-msg-branch",
      ) as HTMLElement,
    );
    await waitFor(() =>
      expect(activeWorkspace().querySelector(".rd-branch-mark")).toBeTruthy(),
    );
    await sendInActive();
    await waitFor(() => expect(activeText()).toBe(""));
    await flushDraftWrites();

    fireEvent.click(paneTab(/threads/i));
    fireEvent.click(threadRing("Make it shorter"));
    await waitFor(() => expect(activeText()).toBe("side draft"));
    fireEvent.click(threadRing("main (main)"));
    await waitFor(() => expect(activeText()).toBe(""));
  });
});

describe("stage 82: never sent", () => {
  it("keeps draft of a new chat in a folder, and only the first mounted one gets it", async () => {
    seedDraft("personal", folderDraftKey("Project"), "folder saved");
    renderApp();
    await openChat(ALPHA, "Alpha");
    fireEvent.click(within(activeWorkspace()).getByRole("button", { name: "New chat" }));
    await waitFor(() => expect(tabsByName("New chat")).toHaveLength(1));
    await waitFor(() => expect(activeText()).toBe("folder saved"));

    fireEvent.click(within(activeWorkspace()).getByRole("button", { name: "New chat" }));
    await waitFor(() => expect(tabsByName("New chat")).toHaveLength(2));
    expect(activeText()).toBe("");
    await typeActive("from second");
    await flushDraftWrites();
    expect(draftEntries()[folderDraftKey("Project")]?.text).toBe("folder saved");

    const newTabs = tabsByName("New chat");
    closeTabElement(newTabs[0]!);
    await waitFor(() => expect(tabsByName("New chat")).toHaveLength(1));
    await flushDraftWrites();
    expect(draftEntries()[folderDraftKey("Project")]?.text).toBe("from second");
  });

  it("loads a saved draft without moving focus, with the caret at the end on the next focus", async () => {
    seedDraft("personal", NEW_TAB_DRAFT_KEY, "saved new page");
    renderApp();
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    await screen.findByTestId("new-tab-page");
    await waitFor(() => expect(activeText()).toBe("saved new page"));
    expect(document.activeElement).not.toBe(activeInput());
    const input = activeInput()!;
    fireEvent.focus(input);
    await act(async () => {
      await Promise.resolve();
    });
    typeMoreInComposer("!");
    await waitFor(() => expect(activeText()).toBe("saved new page!"));
  });

  it("keeps the New tab page draft across closing and reopening it", async () => {
    renderApp();
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    await screen.findByTestId("new-tab-page");
    await typeActive("new page draft");
    await flushDraftWrites();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("new-tab-page")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    await screen.findByTestId("new-tab-page");
    await waitFor(() => expect(activeText()).toBe("new page draft"));
  });

  it("gives two New tab pages at once only the first the saved draft, and saves the second after the first closes", async () => {
    seedDraft("personal", NEW_TAB_DRAFT_KEY, "saved new page");
    renderApp();
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    await waitFor(() => expect(screen.getAllByTestId("new-tab-page")).toHaveLength(1));
    await waitFor(() => expect(activeText()).toBe("saved new page"));

    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    await waitFor(() => expect(screen.getAllByTestId("new-tab-page")).toHaveLength(2));
    expect(activeText()).toBe("");
    await typeActive("second page");
    await flushDraftWrites();
    expect(draftEntries()[NEW_TAB_DRAFT_KEY]?.text).toBe("saved new page");

    const pages = tabsByName("New tab");
    closeTabElement(pages[0]!);
    await waitFor(() => expect(tabsByName("New tab")).toHaveLength(1));
    await flushDraftWrites();
    expect(draftEntries()[NEW_TAB_DRAFT_KEY]?.text).toBe("second page");
  });

  it("never loads a folder draft in a chat started from the New tab page and clears the page's draft", async () => {
    seedDraft("personal", folderDraftKey("Chats"), "leftover folder draft");
    seedDraft("personal", NEW_TAB_DRAFT_KEY, "start from new tab");
    renderApp();
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    await waitFor(() => expect(activeText()).toBe("start from new tab"));
    await sendInActive();
    await waitFor(() => expect(tabsByName("New tab")).toHaveLength(0));
    await waitFor(() => expect(activeInput()).toBeTruthy());
    expect(activeText()).toBe("");
    await flushDraftWrites();
    expect(draftEntries()[NEW_TAB_DRAFT_KEY]).toBeUndefined();
    expect(draftEntries()[folderDraftKey("Chats")]?.text).toBe("leftover folder draft");
  });
});

describe("stage 82: sending", () => {
  it("clears the draft on send, and after a restart the box is empty", async () => {
    const view = renderApp();
    await openChat(ALPHA, "Alpha");
    await typeActive("send this");
    await sendInActive();
    await waitFor(() => expect(activeText()).toBe(""));
    await flushDraftWrites();
    expect(draftEntries()[chatDraftKey("chat-alpha", "main")]).toBeUndefined();
    expect(mem.read(ALPHA)).toContain("send this");

    view.unmount();
    renderApp();
    await openChat(ALPHA, "Alpha");
    await waitFor(() => expect(activeText()).toBe(""));
  });

  it("keeps the text and the draft when about.md stops the send", async () => {
    renderApp();
    await openChat(ALPHA, "Alpha");
    await typeActive("Keep this text");
    await flushDraftWrites();
    vi.mocked(libraryRead).mockImplementation(async (path, options) => {
      const optionValue = options as { download?: boolean } | undefined;
      if (path === "Project/about.md" && optionValue?.download !== false) {
        throw { kind: "download_failed", message: "nope" };
      }
      return mem.read(path);
    });
    const before = fakeSend.bodies.length;
    await sendInActive();
    await waitFor(() =>
      expect(
        screen.getByText(
          "Couldn’t download this folder’s about.md from iCloud. Nothing was sent.",
        ),
      ).toBeTruthy(),
    );
    expect(fakeSend.bodies.length).toBe(before);
    expect(activeText()).toBe("Keep this text");
    await flushDraftWrites();
    expect(draftEntries()[chatDraftKey("chat-alpha", "main")]?.text).toBe("Keep this text");
  });
});

describe("stage 82: saving", () => {
  it("writes once after a burst of typing", async () => {
    renderApp();
    await openChat(ALPHA, "Alpha");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const before = draftWrites.length;
    await typeActive("burst text");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DRAFT_SAVE_DEBOUNCE_MS - 1);
    });
    expect(draftWrites.length).toBe(before);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(draftWrites.length).toBe(before + 1);
    expect(draftWrites[draftWrites.length - 1]?.contents).toContain("burst text");
  });

  it("writes at once on blur and on unmount", async () => {
    const view = renderApp();
    await openChat(ALPHA, "Alpha");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const before = draftWrites.length;
    await typeActive("blur text");
    expect(draftWrites.length).toBe(before);
    fireEvent.blur(window);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(draftWrites.length).toBe(before + 1);
    expect(draftWrites[draftWrites.length - 1]?.contents).toContain("blur text");

    await typeActive("unmount text");
    await act(async () => {
      view.unmount();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(draftWrites.length).toBe(before + 2);
    expect(draftWrites[draftWrites.length - 1]?.contents).toContain("unmount text");
  });

  it("saves the old profile's drafts first under the old profile's id when switching profiles", async () => {
    const first = firstProfile("/Users/test/Documents/Grapple", "p1");
    profilesText = serializeProfiles({
      ...first,
      active: "p1",
      profiles: [
        ...first.profiles,
        {
          id: "p2",
          name: "Work",
          avatar: "grapple_hypervolt",
          root: "/Users/test/Documents/Grapple-Work",
        },
      ],
    });
    settingsByRoot.set(
      "/Users/test/Documents/Grapple",
      JSON.stringify({ version: 1, values: { "grapple.appearance": "light" } }),
    );
    renderApp();
    await waitFor(() =>
      expect(document.documentElement.getAttribute("data-theme")).toBe("light"),
    );
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    await screen.findByTestId("new-tab-page");
    await typeActive("p1 draft");
    fireEvent.click(screen.getByRole("button", { name: "Profile: Personal" }));
    fireEvent.click(
      within(await screen.findByRole("menu", { name: "Profile menu" })).getByRole(
        "menuitemradio",
        { name: /Work/ },
      ),
    );
    await waitFor(() => expect(screen.getByRole("button", { name: "Profile: Work" })).toBeTruthy());
    const firstWrite = draftWrites.find((item) => item.profile === "p1");
    expect(firstWrite).toBeTruthy();
    expect(firstWrite?.contents).toContain("p1 draft");
    expect(callOrder.indexOf("draftsWrite:p1")).toBeLessThan(
      callOrder.lastIndexOf("profilesWrite"),
    );

    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    await screen.findByTestId("new-tab-page");
    expect(activeText()).toBe("");
    await typeActive("p2 draft");
    fireEvent.click(screen.getByRole("button", { name: "Profile: Work" }));
    fireEvent.click(
      within(await screen.findByRole("menu", { name: "Profile menu" })).getByRole(
        "menuitemradio",
        { name: /Personal/ },
      ),
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Profile: Personal" })).toBeTruthy(),
    );
    await waitFor(() => expect(activeText()).toBe("p1 draft"));
    expect(draftEntries("p2")[NEW_TAB_DRAFT_KEY]?.text).toBe("p2 draft");
    expect(callOrder.indexOf("draftsWrite:p2")).toBeLessThan(
      callOrder.lastIndexOf("profilesWrite"),
    );
  });

  it("writes nothing after a failed read, and keeps drafts in memory for this run", async () => {
    vi.mocked(draftsRead).mockRejectedValue({ kind: "internal", message: "blocked" });
    renderApp();
    await openChat(ALPHA, "Alpha");
    await typeActive("in memory");
    await flushDraftWrites();
    expect(draftWrites).toHaveLength(0);
    closeTabElement(tabByName("Alpha"));
    await waitFor(() => expect(tabsByName("Alpha")).toHaveLength(0));
    await openChat(ALPHA, "Alpha");
    await waitFor(() => expect(activeText()).toBe("in memory"));
  });

  it("does not save a draft over 4 MB on its own, and keeps it in memory", async () => {
    const { hydrateDrafts, putDraft, getDraft, flushDrafts } = await import("./files/drafts");
    hydrateDrafts("personal", "");
    const huge = "x".repeat(DRAFTS_MAX_BYTES + 100);
    putDraft("chat:huge:main", huge, []);
    await flushDrafts();
    expect(draftWrites).toHaveLength(1);
    expect(new TextEncoder().encode(draftWrites[0]!.contents).length).toBeLessThanOrEqual(
      DRAFTS_MAX_BYTES,
    );
    expect(draftWrites[0]!.contents).not.toContain("xxxx");
    expect(getDraft("chat:huge:main")?.text).toBe(huge);
  });

  it("removes an entry when the box is empty and has no quotes", async () => {
    const { putDraft, getDraft, flushDrafts } = await import("./files/drafts");
    await import("./files/drafts").then((drafts) => drafts.hydrateDrafts("personal", ""));
    putDraft("chat:x:main", "text", []);
    expect(getDraft("chat:x:main")?.text).toBe("text");
    putDraft("chat:x:main", "", []);
    expect(getDraft("chat:x:main")).toBeNull();
    await flushDrafts();
    expect(draftEntries("personal")["chat:x:main"]).toBeUndefined();
  });
});

describe("stage 82: updates and privacy", () => {
  it("loads an outside change into a chat with text in the box and keeps the box, quotes and caret", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    renderApp();
    await openChat(ALPHA, "Alpha");
    await addQuote("first reply passage");
    await typeActive("my unsent text");
    const input = activeInput()!;
    fireEvent.focus(input);
    expect(document.activeElement).toBe(input);
    mem.seedFile(ALPHA, makeChat("chat-alpha", "Alpha outside", "A new outside reply."));
    pollChanged.add(ALPHA);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SYNC_POLL_MS);
      await Promise.resolve();
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(activeWorkspace().querySelector(".t-title")?.textContent).toBe("Alpha outside"),
    );
    expect(activeText()).toBe("my unsent text");
    expect(document.querySelector(".rd-quote-chip > span")?.textContent).toBe(
      "first reply passage",
    );
    expect(document.activeElement).toBe(input);
  });

  it("never puts a draft in the saved chat file or sends it until the person sends it", async () => {
    seedDraft("personal", chatDraftKey("chat-alpha", "main"), "secret saved draft");
    const view = renderApp();
    await openChat(ALPHA, "Alpha");
    await waitFor(() => expect(activeText()).toBe("secret saved draft"));
    expect(fakeSend.bodies).toHaveLength(0);
    expect(mem.read(ALPHA)).not.toContain("secret saved draft");
    view.unmount();
  });
});

describe("stage 82 fix round: saved drafts under StrictMode", () => {
  it("keeps the New tab page's saved draft when it loads inside React.StrictMode", async () => {
    seedDraft("personal", NEW_TAB_DRAFT_KEY, "saved new page");
    renderAppStrict();
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    await screen.findByTestId("new-tab-page");
    await waitFor(() => expect(activeText()).toBe("saved new page"));
    await flushDraftWrites();
    expect(draftEntries()[NEW_TAB_DRAFT_KEY]?.text).toBe("saved new page");
  });

  it("keeps a chat's draft when its box mounts again inside React.StrictMode", async () => {
    renderAppStrict();
    await openChat(ALPHA, "Alpha");
    await typeActive("kept in strict mode");
    await flushDraftWrites();
    closeTabElement(tabByName("Alpha"));
    await waitFor(() => expect(tabsByName("Alpha")).toHaveLength(0));
    await openChat(ALPHA, "Alpha");
    await waitFor(() => expect(activeText()).toBe("kept in strict mode"));
    await flushDraftWrites();
    expect(draftEntries()[chatDraftKey("chat-alpha", "main")]?.text).toBe(
      "kept in strict mode",
    );
  });
});

describe("stage 82 fix round: a New tab page message that stops", () => {
  it("puts the text and its file attachment in the new chat's box and saves the draft", async () => {
    renderApp();
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    await screen.findByTestId("new-tab-page");
    await typeActive("Keep this from new tab");
    vi.mocked(attachmentPick).mockResolvedValueOnce({
      files: [{ name: "notes.txt", base64: btoa("hello") }],
      errors: [],
    });
    fireEvent.click(
      within(screen.getByTestId("new-tab-page")).getByRole("button", { name: "Add files" }),
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: /From your Mac/ }));
    await waitFor(() =>
      expect(document.querySelector(".rd-attach--file")).toBeTruthy(),
    );
    vi.mocked(libraryRead).mockImplementation(async (path, options) => {
      const optionValue = options as { download?: boolean } | undefined;
      if (path.endsWith("/about.md") && optionValue?.download !== false) {
        throw { kind: "download_failed", message: "nope" };
      }
      return mem.read(path);
    });
    await sendInActive();
    await waitFor(() =>
      expect(
        screen.getByText(
          "Couldn’t download this folder’s about.md from iCloud. Nothing was sent.",
        ),
      ).toBeTruthy(),
    );
    await waitFor(() => expect(activeText()).toBe("Keep this from new tab"));
    expect(document.querySelector(".rd-attach--file")).toBeTruthy();
    await flushDraftWrites();
    expect(draftEntries()[folderDraftKey("Chats")]?.text).toBe("Keep this from new tab");
  });

  it("puts the text and its image attachment in the new chat's box when the image is missing", async () => {
    renderApp();
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    await screen.findByTestId("new-tab-page");
    await typeActive("Keep this image message");
    vi.mocked(attachmentPick).mockResolvedValueOnce({
      files: [
        {
          name: "whiteboard.png",
          base64:
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        },
      ],
      errors: [],
    });
    fireEvent.click(
      within(screen.getByTestId("new-tab-page")).getByRole("button", { name: "Add files" }),
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: /From your Mac/ }));
    await waitFor(() =>
      expect(document.querySelector(".rd-attach img")).toBeTruthy(),
    );
    vi.mocked(attachmentGet).mockRejectedValue({
      kind: "bad_attachment",
      message: "That attachment is missing.",
    });
    await sendInActive();
    await waitFor(() => expect(screen.getByText("Missing image")).toBeTruthy());
    await waitFor(() => expect(activeText()).toBe("Keep this image message"));
    expect(activeWorkspace().querySelector(".rd-attach img")).toBeTruthy();
  });
});

describe("stage 82 fix round: a failed draft write retries", () => {
  it("marks the drafts unsaved again when a write fails, so the next blur retries", async () => {
    renderApp();
    await openChat(ALPHA, "Alpha");
    await typeActive("retry this draft");
    vi.mocked(draftsWrite).mockRejectedValueOnce({
      kind: "internal",
      message: "disk",
    });
    await flushDraftWrites();
    expect(vi.mocked(draftsWrite)).toHaveBeenCalledTimes(1);
    expect(draftWrites).toHaveLength(0);
    await flushDraftWrites();
    expect(vi.mocked(draftsWrite)).toHaveBeenCalledTimes(2);
    expect(draftWrites[draftWrites.length - 1]?.contents).toContain("retry this draft");
  });
});

function footObserver(): MockResizeObserver {
  const active = MockResizeObserver.instances.filter(
    (observer) =>
      !observer.disconnected &&
      observer.targets.some((target) => target.classList.contains("rd-chat-foot")),
  );
  const observer = active[active.length - 1];
  if (!observer) throw new Error("No ResizeObserver is watching .rd-chat-foot.");
  return observer;
}

function setupThreadScroll(thread: HTMLElement): void {
  let desired = 0;
  const foot = (): number =>
    Number.parseFloat(thread.style.getPropertyValue("--rd-foot-h")) || 0;
  const max = (): number => Math.max(0, 500 + foot() - 200);
  Object.defineProperty(thread, "clientHeight", { configurable: true, get: () => 200 });
  Object.defineProperty(thread, "scrollHeight", { configurable: true, get: () => 500 + foot() });
  Object.defineProperty(thread, "scrollTop", {
    configurable: true,
    get: () => Math.min(desired, max()),
    set: (value: number) => {
      desired = Math.min(Math.max(0, value), max());
    },
  });
}

let manualFrames: Array<{ id: number; callback: FrameRequestCallback }> = [];
let nextManualFrame = 0;

function flushManualFrames(): void {
  const batch = manualFrames;
  manualFrames = [];
  for (const frame of batch) frame.callback(performance.now());
}

async function triggerFoot(observer: MockResizeObserver, height: number): Promise<void> {
  await act(async () => {
    observer.trigger(height);
    flushManualFrames();
    for (let index = 0; index < 4; index += 1) await Promise.resolve();
  });
}

describe("stage 82 fix round: the chat never moves under a press", () => {
  let originalObserver: typeof ResizeObserver;
  let originalRaf: typeof requestAnimationFrame;
  let originalCancelRaf: typeof cancelAnimationFrame;
  beforeEach(() => {
    originalObserver = globalThis.ResizeObserver;
    originalRaf = globalThis.requestAnimationFrame;
    originalCancelRaf = globalThis.cancelAnimationFrame;
    MockResizeObserver.instances = [];
    globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;
    manualFrames = [];
    nextManualFrame = 0;
    globalThis.requestAnimationFrame = ((callback: FrameRequestCallback) => {
      const id = ++nextManualFrame;
      manualFrames.push({ id, callback });
      return id;
    }) as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = ((id: number) => {
      manualFrames = manualFrames.filter((frame) => frame.id !== id);
    }) as typeof cancelAnimationFrame;
  });
  afterEach(() => {
    globalThis.ResizeObserver = originalObserver;
    globalThis.requestAnimationFrame = originalRaf;
    globalThis.cancelAnimationFrame = originalCancelRaf;
    manualFrames = [];
  });

  it("holds the footer height while the pointer is down, and keeps the old padding after release until scrolling up makes it safe", async () => {
    renderApp();
    await openChat(ALPHA, "Alpha");
    const thread = activeWorkspace().querySelector<HTMLElement>(".t-thread")!;
    const observer = footObserver();
    setupThreadScroll(thread);
    await triggerFoot(observer, 112);
    thread.scrollTop = thread.scrollHeight - thread.clientHeight;
    expect(thread.scrollTop).toBe(412);

    const body = activeReplyText("The first reply passage.");
    fireEvent.pointerDown(body, { button: 0 });
    await triggerFoot(observer, 84);
    expect(thread.style.getPropertyValue("--rd-foot-h")).toBe("112px");
    expect(thread.scrollTop).toBe(412);

    fireEvent.pointerUp(window);
    await flushMicrotasks();
    expect(thread.style.getPropertyValue("--rd-foot-h")).toBe("112px");
    expect(thread.scrollTop).toBe(412);

    thread.scrollTop = 300;
    fireEvent.scroll(thread);
    await flushMicrotasks();
    expect(thread.style.getPropertyValue("--rd-foot-h")).toBe("84px");
    expect(thread.scrollTop).toBe(300);
  });

  it("does not move when the box grows back to the old height, and takes a taller footer after release", async () => {
    renderApp();
    await openChat(ALPHA, "Alpha");
    const thread = activeWorkspace().querySelector<HTMLElement>(".t-thread")!;
    const observer = footObserver();
    setupThreadScroll(thread);
    await triggerFoot(observer, 112);
    thread.scrollTop = 412;
    const body = activeReplyText("The first reply passage.");

    fireEvent.pointerDown(body, { button: 0 });
    await triggerFoot(observer, 84);
    fireEvent.pointerUp(window);
    await flushMicrotasks();
    await triggerFoot(observer, 112);
    expect(thread.style.getPropertyValue("--rd-foot-h")).toBe("112px");
    expect(thread.scrollTop).toBe(412);

    fireEvent.pointerDown(body, { button: 0 });
    await triggerFoot(observer, 84);
    fireEvent.pointerUp(window);
    await flushMicrotasks();
    expect(thread.style.getPropertyValue("--rd-foot-h")).toBe("112px");
    await triggerFoot(observer, 120);
    expect(thread.style.getPropertyValue("--rd-foot-h")).toBe("120px");
    expect(thread.scrollTop).toBe(420);
  });

  it("takes the smaller footer when a message is sent", async () => {
    renderApp();
    await openChat(ALPHA, "Alpha");
    const thread = activeWorkspace().querySelector<HTMLElement>(".t-thread")!;
    const observer = footObserver();
    setupThreadScroll(thread);
    await triggerFoot(observer, 112);
    thread.scrollTop = 412;
    const body = activeReplyText("The first reply passage.");

    fireEvent.pointerDown(body, { button: 0 });
    await triggerFoot(observer, 84);
    fireEvent.pointerUp(window);
    await flushMicrotasks();
    expect(thread.style.getPropertyValue("--rd-foot-h")).toBe("112px");

    await typeActive("another message");
    await sendInActive();
    await waitFor(() =>
      expect(thread.style.getPropertyValue("--rd-foot-h")).toBe("84px"),
    );
  });

  it("keeps the selection bar when selecting text near the bottom while the pointer is down", async () => {
    renderApp();
    await openChat(ALPHA, "Alpha");
    const thread = activeWorkspace().querySelector<HTMLElement>(".t-thread")!;
    const observer = footObserver();
    setupThreadScroll(thread);
    await triggerFoot(observer, 112);
    thread.scrollTop = 412;
    const body = activeReplyText("The first reply passage.");
    const node = textNodeIn(body, "The first reply passage.");
    const range = document.createRange();
    range.setStart(node, 0);
    range.setEnd(node, 5);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);

    fireEvent.pointerDown(body, { button: 0 });
    await triggerFoot(observer, 84);
    fireEvent.pointerUp(window);
    await flushMicrotasks();
    if (thread.scrollTop < 412) fireEvent.scroll(thread);
    await flushMicrotasks();
    expect(document.querySelector(".rd-selbar")).toBeTruthy();
  });
});
