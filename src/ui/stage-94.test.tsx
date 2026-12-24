// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import Setup from "./Setup";
import App from "./App";
import Settings from "./Settings";
import ReceiptPanel from "./ReceiptPanel";
import CacheReadout from "./CacheReadout";
import PromptComposer from "./composer/PromptComposer";
import NewTabPage from "./NewTabPage";
import AskPopover from "./workspace/AskPopover";
import type { Aside } from "../core/chat-file";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import type { LoadedImage, ModelRef, Receipt } from "../core/types";
import type { McpListResponse, McpServerView } from "../core/mcp";
import { firstProfile, serializeProfiles } from "../core/profiles";
import { parseSettingsFile, serializeSettingsFile } from "../core/settings-file";
import { flushPrefs, resetPrefsForTests } from "./prefs";
import { clearModelCache } from "./model-picker/ModelPicker";
import { MemoryLibrary } from "./test-utils/memory-library";
import { clearChatFactsCache } from "./files/chat-facts";
import { clearThreadSummaryCache } from "./files/thread-summary";
import { composerEditable, composerInput, composerText, pressInComposer, settleComposer, typeInComposer } from "./test-utils/composer";
import { effectiveDeclaration } from "./test-utils/css";
import { getAppInfo } from "../ipc/app";
import { deleteKey, keyStatus, saveKey } from "../ipc/keys";
import { cancelSend } from "../ipc/send";
import { openRouterModels, openRouterSignIn, cancelOpenRouterSignIn } from "../ipc/openrouter";
import { ollamaModels, ollamaShow, openOllamaDownload } from "../ipc/ollama";
import { getSetupStatus, setupCheckFolder, setupPrepareFolder } from "../ipc/setup";
import { whisperModels } from "../ipc/voice";
import {
  mcpList,
  mcpCheckServer,
  mcpToggleServer,
  mcpToggleTool,
  mcpRemoveServer,
  mcpSaveServer,
  mcpImportCandidates,
  mcpImportServers,
  mcpSignIn,
  mcpCancelSignIn,
  mcpSignOut,
} from "../ipc/mcp";
import { searchKeyStatus } from "../ipc/web";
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
  profilePickFolder,
  profilesRead,
  profilesWrite,
  settingsRead,
  settingsWrite,
  toolWrite,
  undoGet,
  undoPut,
} from "../ipc/library";
import { attachmentGet, attachmentPick, attachmentPut } from "../ipc/attachments";
import { toolSearch } from "../ipc/search";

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
  openOllamaDownload: vi.fn(),
}));
vi.mock("../ipc/setup", () => ({
  getSetupStatus: vi.fn(),
  setupCheckFolder: vi.fn(),
  setupPrepareFolder: vi.fn(),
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
vi.mock("../ipc/themes", () => ({ themeImport: vi.fn(), themeExport: vi.fn() }));
vi.mock("../ipc/skills", () => ({
  skillsList: vi.fn(),
  skillsRead: vi.fn(),
  skillsWrite: vi.fn(),
  skillsTrash: vi.fn(),
  skillsShowInFinder: vi.fn(),
  skillsFindClaude: vi.fn(),
  skillsPickFolder: vi.fn(),
  skillsCopy: vi.fn(),
}));
vi.mock("../ipc/web", () => ({
  searchKeyStatus: vi.fn(),
  searchKeySet: vi.fn(),
  searchKeyClear: vi.fn(),
}));
vi.mock("../ipc/mcp", () => ({
  mcpList: vi.fn(),
  mcpSaveServer: vi.fn(),
  mcpToggleServer: vi.fn(),
  mcpToggleTool: vi.fn(),
  mcpRemoveServer: vi.fn(),
  mcpCheckServer: vi.fn(),
  mcpServerReady: vi.fn(),
  mcpCall: vi.fn(),
  mcpCancelCall: vi.fn(),
  mcpSignIn: vi.fn(),
  mcpCancelSignIn: vi.fn(),
  mcpSignOut: vi.fn(),
  mcpImportCandidates: vi.fn(),
  mcpImportServers: vi.fn(),
}));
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

const NOW = "2026-12-23T10:00:00.000Z";
const OPUS: ModelRef = { provider: "anthropic", id: "claude-opus-5-5" };
const SONNET: ModelRef = { provider: "anthropic", id: "claude-sonnet-5-5" };
const ROOT = "/Users/test/Documents/Grapple";

let mem: MemoryLibrary;
let settingsStore = "";
let profilesText = "";
let savedAnthropic = false;
let savedOpenAI = false;
let savedDeepSeek = false;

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

function setupDefaults(): void {
  vi.mocked(libraryRoot).mockResolvedValue(ROOT);
  vi.mocked(setupCheckFolder).mockResolvedValue({ existing: false, chats: 0 });
  vi.mocked(setupPrepareFolder).mockResolvedValue({ existing: false, chats: 0 });
  vi.mocked(profilePickFolder).mockResolvedValue(null);
  vi.mocked(profilesWrite).mockResolvedValue(undefined);
  vi.mocked(keyStatus).mockImplementation(async (provider: string) => {
    if (provider === "anthropic") return savedAnthropic;
    if (provider === "openai") return savedOpenAI;
    if (provider === "deepseek") return savedDeepSeek;
    return false;
  });
  vi.mocked(saveKey).mockImplementation(async (provider: string) => {
    if (provider === "anthropic") savedAnthropic = true;
    if (provider === "openai") savedOpenAI = true;
    if (provider === "deepseek") savedDeepSeek = true;
  });
  vi.mocked(deleteKey).mockResolvedValue(undefined);
  vi.mocked(openRouterSignIn).mockResolvedValue(undefined);
  vi.mocked(cancelOpenRouterSignIn).mockResolvedValue(undefined);
  vi.mocked(openRouterModels).mockResolvedValue('{"data":[]}');
  vi.mocked(ollamaModels).mockRejectedValue({ kind: "ollama_not_running", message: "not running" });
  vi.mocked(openOllamaDownload).mockResolvedValue(undefined);
}

beforeEach(() => {
  resetPrefsForTests();
  window.localStorage.clear();
  window.localStorage.setItem("grapple.chatNaming.v1", "off");
  clearModelCache();
  clearChatFactsCache();
  clearThreadSummaryCache();
  savedAnthropic = false;
  savedOpenAI = false;
  savedDeepSeek = false;
  settingsStore = "";
  profilesText = serializeProfiles(firstProfile(ROOT));
  mem = new MemoryLibrary();
  mem.seedFolder("Chats");
  mem.desktopText = JSON.stringify({ version: 1, pins: [], boxes: [] });
  vi.mocked(getAppInfo).mockResolvedValue({ name: "Grapple", version: "0.1.0" });
  setupDefaults();
  vi.mocked(cancelSend).mockResolvedValue(undefined);
  vi.mocked(getSetupStatus).mockResolvedValue({ needed: false, saveProfiles: true });
  vi.mocked(whisperModels).mockResolvedValue([]);
  vi.mocked(searchKeyStatus).mockResolvedValue(false);
  vi.mocked(libraryList).mockImplementation(async (dir) => mem.listEntries(dir));
  vi.mocked(libraryRead).mockImplementation(async (path) => mem.read(path));
  vi.mocked(libraryReadBytes).mockResolvedValue(new ArrayBuffer(0));
  vi.mocked(librarySize).mockResolvedValue(0);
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
  vi.mocked(libraryPutBytes).mockResolvedValue(undefined);
  vi.mocked(profilesRead).mockImplementation(async () => profilesText);
  vi.mocked(profilesWrite).mockImplementation(async (contents) => {
    profilesText = contents;
  });
  vi.mocked(settingsRead).mockImplementation(async () => settingsStore);
  vi.mocked(settingsWrite).mockImplementation(async (contents) => {
    settingsStore = contents;
  });
  vi.mocked(undoPut).mockResolvedValue(undefined);
  vi.mocked(undoGet).mockRejectedValue({ kind: "internal", message: "No undo copy." });
  vi.mocked(attachmentGet).mockRejectedValue(new Error("missing"));
  vi.mocked(attachmentPut).mockResolvedValue({ sha256: "sha", bytes: 1, mediaType: "image/png", ext: "png" });
  vi.mocked(attachmentPick).mockResolvedValue({ files: [], errors: [] });
  vi.mocked(toolSearch).mockResolvedValue({ hits: [] });
  vi.mocked(ollamaShow).mockResolvedValue({ capabilities: [], thinkLevels: [], thinkDefault: null });
  vi.mocked(mcpList).mockResolvedValue({ servers: [], configError: null });
  vi.mocked(mcpCheckServer).mockResolvedValue({ servers: [], configError: null });
  vi.mocked(mcpToggleServer).mockResolvedValue({ servers: [], configError: null });
  vi.mocked(mcpToggleTool).mockResolvedValue({ servers: [], configError: null });
  vi.mocked(mcpRemoveServer).mockResolvedValue({ servers: [], configError: null });
  vi.mocked(mcpSaveServer).mockResolvedValue({ servers: [], configError: null });
  vi.mocked(mcpImportCandidates).mockResolvedValue({ candidates: [] });
  vi.mocked(mcpImportServers).mockResolvedValue({ list: { servers: [], configError: null } });
  vi.mocked(mcpSignIn).mockResolvedValue({ servers: [], configError: null });
  vi.mocked(mcpCancelSignIn).mockResolvedValue(undefined);
  vi.mocked(mcpSignOut).mockResolvedValue({ servers: [], configError: null });
});

afterEach(() => {
  cleanup();
  resetPrefsForTests();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

function renderApp(deps: ReplyDeps = makeDeps()) {
  return render(
    <ReplyDepsProvider deps={deps}>
      <App />
    </ReplyDepsProvider>,
  );
}

async function toModelStep(): Promise<void> {
  await screen.findByText("~/Documents/Grapple");
  fireEvent.click(screen.getByRole("button", { name: "Use this folder" }));
  await screen.findByRole("heading", { name: "Connect a model" });
}

async function saveSetupKey(providerLabel: "Claude" | "OpenAI" | "DeepSeek"): Promise<void> {
  if (screen.queryByLabelText(`${providerLabel} API key`) === null) {
    fireEvent.click(screen.getByText("Other providers"));
  }
  const input = screen.getByLabelText(`${providerLabel} API key`) as HTMLInputElement;
  const row = input.closest(".rd-keyrow") as HTMLElement;
  fireEvent.change(input, { target: { value: "sk-ant-TEST-0000" } });
  fireEvent.click(within(row).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(within(row).getByText("Saved")).toBeTruthy());
}

describe("stage 94: Setup starts with a model", () => {
  it("gives Claude Sonnet 5.6 for a Claude key", async () => {
    const onComplete = vi.fn();
    render(<Setup onComplete={onComplete} />);
    await toModelStep();
    await saveSetupKey("Claude");
    expect(screen.getByText("You'll start with")).toBeTruthy();
    expect(document.querySelector(".rd-ob-start .t-model")?.textContent).toContain("Claude Sonnet 5.6");
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(onComplete).toHaveBeenCalledWith({ provider: "anthropic", id: "claude-sonnet-5-6" });
  });

  it("gives OpenRouter's default when its loaded list has it, and Pick a model otherwise", async () => {
    const onComplete = vi.fn();
    vi.mocked(openRouterModels).mockResolvedValue(
      JSON.stringify({
        data: [
          {
            id: "deepseek/deepseek-v4.1-flash",
            name: "DeepSeek V4.1 Flash",
            pricing: { prompt: "0.000001", completion: "0.000002" },
          },
        ],
      }),
    );
    render(<Setup onComplete={onComplete} />);
    await toModelStep();
    fireEvent.click(screen.getByRole("button", { name: "Sign in with OpenRouter" }));
    await screen.findByText("Connected");
    await waitFor(() =>
      expect(document.querySelector(".rd-ob-start")?.textContent).toContain("DeepSeek V4.1 Flash"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(onComplete).toHaveBeenCalledWith({
      provider: "openrouter",
      id: "deepseek/deepseek-v4.1-flash",
    });
  });

  it("gives Pick a model and still lets Start work when the default is missing or the list fails", async () => {
    const onComplete = vi.fn();
    vi.mocked(openRouterModels).mockResolvedValue('{"data":[]}');
    render(<Setup onComplete={onComplete} />);
    await toModelStep();
    fireEvent.click(screen.getByRole("button", { name: "Sign in with OpenRouter" }));
    await screen.findByText("Connected");
    await act(async () => {
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(within(document.querySelector(".rd-ob-start") as HTMLElement).getByRole("button", { name: /Pick a model/ })).toBeTruthy(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(onComplete).toHaveBeenCalledWith(null);

    cleanup();
    resetPrefsForTests();
    vi.clearAllMocks();
    setupDefaults();
    vi.mocked(openRouterModels).mockRejectedValue(new Error("offline"));
    const second = vi.fn();
    render(<Setup onComplete={second} />);
    await toModelStep();
    fireEvent.click(screen.getByRole("button", { name: "Sign in with OpenRouter" }));
    await screen.findByText("Connected");
    await act(async () => {
      await Promise.resolve();
    });
    expect(
      within(document.querySelector(".rd-ob-start") as HTMLElement).getByRole("button", { name: /Pick a model/ }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(second).toHaveBeenCalledWith(null);
  });

  it("gives gpt-6.2-sol for OpenAI and deepseek-flash for DeepSeek", async () => {
    const openai = vi.fn();
    render(<Setup onComplete={openai} />);
    await toModelStep();
    await saveSetupKey("OpenAI");
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(openai).toHaveBeenCalledWith({ provider: "openai", id: "gpt-6.2-sol" });

    cleanup();
    resetPrefsForTests();
    vi.clearAllMocks();
    setupDefaults();
    const deepseek = vi.fn();
    render(<Setup onComplete={deepseek} />);
    await toModelStep();
    await saveSetupKey("DeepSeek");
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(deepseek).toHaveBeenCalledWith({ provider: "deepseek", id: "deepseek-flash" });
  });

  it("gives the newest local Ollama model that isn't an embedding model, or Pick a model when there is none", async () => {
    vi.mocked(ollamaModels).mockResolvedValueOnce(
      JSON.stringify({
        models: [
          { name: "embed:latest", modified_at: "2026-12-23T00:00:00Z" },
          { name: "llama3.2:latest", modified_at: "2026-12-22T00:00:00Z" },
          { name: "old:latest", modified_at: "2026-12-01T00:00:00Z" },
        ],
      }),
    );
    const onComplete = vi.fn();
    render(<Setup onComplete={onComplete} />);
    await toModelStep();
    await screen.findByText("Found on this Mac, 3 models");
    fireEvent.click(screen.getByRole("button", { name: "Use Ollama" }));
    expect(document.querySelector(".rd-ob-start .t-model")?.textContent).toContain("llama3.2:latest");
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(onComplete).toHaveBeenCalledWith({ provider: "ollama", id: "llama3.2:latest" });

    cleanup();
    resetPrefsForTests();
    vi.clearAllMocks();
    setupDefaults();
    vi.mocked(ollamaModels).mockResolvedValueOnce(
      JSON.stringify({ models: [{ name: "embed:latest", modified_at: "2026-12-23T00:00:00Z" }] }),
    );
    const second = vi.fn();
    render(<Setup onComplete={second} />);
    await toModelStep();
    await screen.findByText("Found on this Mac, 1 models");
    fireEvent.click(screen.getByRole("button", { name: "Use Ollama" }));
    expect(
      within(document.querySelector(".rd-ob-start") as HTMLElement).getByRole("button", { name: /Pick a model/ }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(second).toHaveBeenCalledWith(null);
  });

  it("keeps the first connected provider's default, and the person's pick wins", async () => {
    const first = vi.fn();
    render(<Setup onComplete={first} />);
    await toModelStep();
    await saveSetupKey("OpenAI");
    await saveSetupKey("Claude");
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(first).toHaveBeenCalledWith({ provider: "anthropic", id: "claude-sonnet-5-6" });

    cleanup();
    resetPrefsForTests();
    vi.clearAllMocks();
    setupDefaults();
    vi.mocked(openRouterModels).mockResolvedValue(
      JSON.stringify({
        data: [
          {
            id: "deepseek/deepseek-v4.1-flash",
            name: "DeepSeek V4.1 Flash",
            pricing: { prompt: "0.000001", completion: "0.000002" },
          },
        ],
      }),
    );
    const picked = vi.fn();
    render(<Setup onComplete={picked} />);
    await toModelStep();
    await saveSetupKey("Claude");
    fireEvent.click(document.querySelector(".rd-ob-start .t-model") as HTMLButtonElement);
    fireEvent.click(await screen.findByRole("option", { name: /Claude Opus 5\.6/ }));
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(picked).toHaveBeenCalledWith({ provider: "anthropic", id: "claude-opus-5-6" });
  });

  it("saves the Setup default after settings load and shows it in the app", async () => {
    profilesText = "";
    vi.mocked(getSetupStatus).mockResolvedValue({ needed: true, saveProfiles: true });
    renderApp();
    await screen.findByRole("heading", { name: "Where should Grapple keep your work?" });
    fireEvent.click(screen.getByRole("button", { name: "Use this folder" }));
    await screen.findByRole("heading", { name: "Connect a model" });
    await saveSetupKey("Claude");
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await screen.findByTestId("new-tab-page");
    await waitFor(() =>
      expect(document.querySelector(".t-model")?.textContent).toContain("Claude Sonnet 5.6"),
    );
    await flushPrefs();
    const values = parseSettingsFile(settingsStore).values;
    expect(values["grapple.lastModel.v1"]).toBe(
      JSON.stringify({ provider: "anthropic", id: "claude-sonnet-5-6" }),
    );
  });
});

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
      toolsEnabled={true}
      onToolsChange={() => {}}
      webEnabled={true}
      onWebChange={() => {}}
      researchEnabled={false}
      onResearchChange={() => {}}
      effort={null}
      onEffortChange={() => {}}
      {...props}
    />,
  );
}

function mockComposerWidths(neededByLevel: number[], available: number): void {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    const row = this.closest(".t-composer-row");
    if (row && this.parentElement === row) {
      const needed = neededByLevel[Number(row.getAttribute("data-fit") ?? "0")] ?? 0;
      return {
        width: needed / Math.max(1, row.children.length),
        height: 0,
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      } as DOMRect;
    }
    return { width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, x: 0, y: 0 } as DOMRect;
  });
  const original = window.getComputedStyle.bind(window);
  vi.spyOn(window, "getComputedStyle").mockImplementation((element: Element) => {
    const style = original(element);
    if ((element as HTMLElement).classList?.contains("t-composer-row")) {
      return new Proxy(style, {
        get(target, prop) {
          if (prop === "columnGap") return "0px";
          const value = Reflect.get(target, prop, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    }
    return style;
  });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return this.classList.contains("t-composer") ? available : 0;
    },
  });
}

describe("stage 94: the six fit levels", () => {
  const widths = [600, 500, 400, 300, 200, 100];
  const availableFor = [650, 550, 450, 350, 250, 150];

  for (let level = 0; level <= 5; level += 1) {
    it(`fits level ${level} and reaches Tools, Web, Research and Effort`, async () => {
      mockComposerWidths(widths, availableFor[level]!);
      const onEffortChange = vi.fn();
      makeComposer(SONNET, { onEffortChange });
      const row = document.querySelector(".t-composer-row") as HTMLElement;
      expect(row.getAttribute("data-fit")).toBe(String(level));
      const more = document.querySelector("button.rd-more") as HTMLButtonElement;
      expect(more.getAttribute("aria-label")).toBe("Tools and web: Tools, Web on");
      if (level <= 2) {
        for (const name of ["Tools", "Web", "Research"]) {
          const button = screen.getByRole("button", { name });
          expect(effectiveDeclaration(button, ["display"])).not.toBe("none");
        }
        expect(effectiveDeclaration(document.querySelector("button.rd-effort")!, ["display"])).not.toBe("none");
      } else {
        expect(effectiveDeclaration(screen.getByRole("button", { name: "Tools" }), ["display"])).toBe("none");
        expect(effectiveDeclaration(more, ["display"])).toBe("inline-flex");
        if (level === 3) {
          expect(effectiveDeclaration(document.querySelector("button.rd-effort")!, ["display"])).not.toBe("none");
        } else {
          expect(effectiveDeclaration(document.querySelector("button.rd-effort")!, ["display"])).toBe("none");
        }
        fireEvent.click(more);
        const menu = await screen.findByRole("menu", { name: "Tools and web" });
        for (const name of ["Tools", "Web", "Research"]) {
          expect(within(menu).getByRole("menuitemcheckbox", { name: new RegExp(`^${name}`) })).toBeTruthy();
        }
        if (level >= 4) {
          const effortGroup = within(menu).getByRole("group", { name: "Effort" });
          expect(effectiveDeclaration(effortGroup, ["display"])).toBe("block");
          expect(within(effortGroup).getByRole("menuitemradio", { name: "Default (high)" })).toBeTruthy();
          fireEvent.click(within(effortGroup).getByRole("menuitemradio", { name: "Low" }));
          expect(onEffortChange).toHaveBeenCalledWith("low");
        } else {
          fireEvent.click(document.querySelector("button.rd-effort") as HTMLButtonElement);
          await screen.findByRole("menu", { name: "Effort" });
          fireEvent.click(screen.getByRole("menuitemradio", { name: /^Low/ }));
          expect(onEffortChange).toHaveBeenCalledWith("low");
        }
      }
      Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
    });
  }

  it("moves the menu by keyboard, switches on Space and Return, and closes on Escape", async () => {
    mockComposerWidths(widths, availableFor[4]!);
    const onWebChange = vi.fn();
    const onToolsChange = vi.fn();
    makeComposer(SONNET, { onWebChange, onToolsChange });
    const more = document.querySelector("button.rd-more") as HTMLButtonElement;
    fireEvent.click(more);
    const menu = await screen.findByRole("menu", { name: "Tools and web" });
    const checkboxes = within(menu).getAllByRole("menuitemcheckbox");
    await waitFor(() => expect(document.activeElement).toBe(checkboxes[0]));
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "ArrowDown" });
    expect(document.activeElement).toBe(checkboxes[1]);
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: " " });
    expect(onWebChange).toHaveBeenCalledWith(false);
    expect(screen.getByRole("menu", { name: "Tools and web" })).toBeTruthy();
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "ArrowUp" });
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Enter" });
    expect(onToolsChange).toHaveBeenCalledWith(false);
    expect(screen.getByRole("menu", { name: "Tools and web" })).toBeTruthy();
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu", { name: "Tools and web" })).toBeNull());
    expect(document.activeElement).toBe(more);
    Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
  });
});

describe("stage 94: the locked prompt bar", () => {
  function Harness(props: {
    initial: string;
    quotes?: string[];
    attachments?: LoadedImage[];
    onStop?: () => void;
    onSubmit?: () => void;
  }) {
    const [value, setValue] = useState(props.initial);
    const [locked, setLocked] = useState(false);
    return (
      <>
        <button type="button" onClick={() => setLocked(true)}>
          Start run
        </button>
        <button type="button" onClick={() => setLocked(false)}>
          End run
        </button>
        <PromptComposer
          value={value}
          onChange={setValue}
          onSubmit={() => props.onSubmit?.()}
          placeholder="Message"
          model={OPUS}
          onModelChange={() => {}}
          onOpenSettings={() => {}}
          streaming={locked}
          onStop={() => {
            props.onStop?.();
            setLocked(false);
          }}
          quotes={props.quotes ?? []}
          attachments={props.attachments ?? []}
          toolsEnabled
          onToolsChange={() => {}}
          webEnabled
          onWebChange={() => {}}
          researchEnabled
          onResearchChange={() => {}}
          effort={null}
          onEffortChange={() => {}}
        />
      </>
    );
  }

  it("locks everything but Stop, keeps the draft, quotes and attachments, and unlocks on Stop", async () => {
    const onStop = vi.fn();
    const onSubmit = vi.fn();
    const image: LoadedImage = {
      sha256: "abc",
      ext: "png",
      mediaType: "image/png",
      bytes: 1,
      name: "pic.png",
      width: 1,
      height: 1,
      base64: "AA==",
    };
    render(<Harness initial="waiting draft" quotes={["a passage"]} attachments={[image]} onStop={onStop} onSubmit={onSubmit} />);
    act(() => composerInput().focus());
    expect(composerEditable()).toBe(true);
    expect(document.activeElement).toBe(composerInput());
    fireEvent.click(screen.getByRole("button", { name: "Start run" }));
    const composer = document.querySelector(".t-composer") as HTMLElement;
    expect(composer.getAttribute("data-run")).toBe("locked");
    expect(composer.hasAttribute("data-empty")).toBe(false);
    expect(composerEditable()).toBe(false);
    expect(composerText()).toBe("waiting draft");
    expect(document.activeElement).not.toBe(document.body);
    expect(screen.getByText("a passage")).toBeTruthy();
    expect(screen.getByAltText("pic.png")).toBeTruthy();

    expect(pressInComposer("x")).toBe(false);
    expect(pressInComposer("Enter")).toBe(false);
    expect(pressInComposer("b", { metaKey: true })).toBe(false);
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", {
      value: { getData: () => "pasted", files: [] },
    });
    fireEvent(composerInput(), paste);
    await settleComposer();
    expect(composerText()).toBe("waiting draft");
    expect(onSubmit).not.toHaveBeenCalled();
    expect((screen.getByRole("button", { name: "Bold" }) as HTMLButtonElement).disabled).toBe(true);

    const stop = screen.getByRole("button", { name: "Stop" });
    expect((stop as HTMLButtonElement).disabled).toBe(false);
    expect(fireEvent.keyDown(stop, { key: "Enter" })).toBe(true);
    fireEvent.click(stop);
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(composer.hasAttribute("data-run")).toBe(false);
    expect(composerEditable()).toBe(true);
    expect(document.activeElement).toBe(composerInput());
    typeInComposer(" again");
    await settleComposer();
    expect(composerText()).toContain("again");
    expect(screen.getByText("a passage")).toBeTruthy();
  });

  it("does not steal focus back after the person moved on", async () => {
    render(<Harness initial="draft" />);
    act(() => composerInput().focus());
    fireEvent.click(screen.getByRole("button", { name: "Start run" }));
    const other = document.createElement("input");
    document.body.append(other);
    other.focus();
    expect(document.activeElement).toBe(other);
    fireEvent.click(screen.getByRole("button", { name: "End run" }));
    expect(document.activeElement).toBe(other);
    other.remove();
  });

  it("hides an empty field while locked and does not open the / menu", () => {
    makeComposer(OPUS, { value: "/", streaming: true, onStop: () => {} });
    const composer = document.querySelector(".t-composer") as HTMLElement;
    expect(composer.getAttribute("data-run")).toBe("locked");
    expect(screen.queryByRole("listbox", { name: "Commands and skills" })).toBeNull();
  });

  it("says why a switched-off Throw is off, and looks disabled", () => {
    render(
      <PromptComposer
        value=""
        onChange={() => {}}
        onSubmit={() => {}}
        placeholder="Message"
        model={null}
        noProviderConnected
        onModelChange={() => {}}
        onOpenSettings={() => {}}
      />,
    );
    expect(screen.getByText("Connect a model first")).toBeTruthy();
    const send = screen.getByRole("button", { name: "Throw grapple (send)" }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    expect(send.title).toBe("Connect a model first");
    expect(effectiveDeclaration(send, ["background"])).toBe("var(--press)");
    cleanup();
    render(
      <PromptComposer
        value=""
        onChange={() => {}}
        onSubmit={() => {}}
        placeholder="Message"
        model={null}
        onModelChange={() => {}}
        onOpenSettings={() => {}}
      />,
    );
    expect(screen.getByText("Pick a model first")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Throw grapple (send)" }).title).toBe("Pick a model first");
  });

  it("locks the real prompt bar during a run and unlocks after Stop and after an error", async () => {
    savedAnthropic = true;
    settingsStore = serializeSettingsFile({
      version: 1,
      values: { "grapple.lastModel.v1": JSON.stringify(OPUS) },
    });
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let fail = false;
    const encoder = new TextEncoder();
    renderApp(
      makeDeps({
        send: async (request, onEvent) => {
          onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
          if (fail) throw { kind: "overloaded_error", message: "Overloaded" };
          onEvent({ type: "head", status: 200, requestId: "req_1" });
          onEvent({
            type: "chunk",
            bytes: encoder.encode(
              'event: message_start\ndata: {"type":"message_start","message":{"id":"m1","usage":{"input_tokens":2}}}\n\n' +
                'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hi"}}\n\n',
            ),
          });
          await gate;
          onEvent({ type: "end" });
        },
      }),
    );
    await screen.findByTestId("home-view");
    await waitFor(() => expect(keyStatus).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    await waitFor(() => expect(screen.getByRole("button", { name: /Claude Opus 5\.5/ })).toBeTruthy());
    typeInComposer("Hello");
    await act(async () => {
      pressInComposer("Enter");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() =>
      expect(document.querySelector(".t-composer")?.getAttribute("data-run")).toBe("locked"),
    );
    expect(screen.getByText("Claude Opus 5.5 is replying. You can type when it's done.")).toBeTruthy();
    expect(composerEditable()).toBe(false);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Stop" }));
      release();
      await gate;
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(composerEditable()).toBe(true));
    expect(document.querySelector(".t-composer")?.hasAttribute("data-run")).toBe(false);

    fail = true;
    typeInComposer("Again");
    await act(async () => {
      pressInComposer("Enter");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(composerEditable()).toBe(true));
    expect(document.querySelector(".t-composer")?.hasAttribute("data-run")).toBe(false);
  });
});

describe("stage 95: shortcuts while a model replies", () => {
  function lockedComposer(onSubmit = vi.fn()) {
    const seen = vi.fn();
    const onKey = (event: KeyboardEvent): void => {
      seen(event.key, event.defaultPrevented);
    };
    window.addEventListener("keydown", onKey);
    const view = makeComposer(OPUS, { value: "waiting draft", streaming: true, onStop: () => {}, onSubmit });
    return { seen, onSubmit, view, stop: () => window.removeEventListener("keydown", onKey) };
  }

  it("lets every key that does not act on the bar reach the window", () => {
    const { seen, stop } = lockedComposer();
    const passes: Array<[string, KeyboardEventInit]> = [
      ...["t", "w", "k", "n", ",", "1", "9", "c", "f"].map(
        (key): [string, KeyboardEventInit] => [key, { metaKey: true }],
      ),
      ["t", { ctrlKey: true }],
      ["]", { metaKey: true, shiftKey: true }],
      ["Escape", {}],
      ["Tab", {}],
      ["PageUp", {}],
      ["ArrowUp", {}],
    ];
    for (const [key, init] of passes) {
      seen.mockClear();
      expect(pressInComposer(key, init), key).toBe(true);
      expect(seen, key).toHaveBeenCalledWith(key, false);
    }
    stop();
  });

  it("still stops the keys that would act on the bar", async () => {
    const { seen, onSubmit, stop } = lockedComposer();
    const stopped: Array<[string, KeyboardEventInit]> = [
      ["Enter", {}],
      ["Enter", { shiftKey: true }],
      ["Enter", { metaKey: true }],
      ["b", { metaKey: true }],
      ["i", { ctrlKey: true }],
      ["A", { metaKey: true, shiftKey: true }],
      ["x", {}],
      ["X", { shiftKey: true }],
      ["å", { altKey: true }],
      [" ", {}],
      ["Backspace", {}],
      ["Delete", {}],
    ];
    for (const [key, init] of stopped) {
      expect(pressInComposer(key, init), key).toBe(false);
    }
    await settleComposer();
    expect(seen).not.toHaveBeenCalled();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(attachmentPick).not.toHaveBeenCalled();
    expect(composerText()).toBe("waiting draft");
    stop();
  });

  it("opens search and a tab from the field during a real reply, and leaves the draft alone", async () => {
    savedAnthropic = true;
    settingsStore = serializeSettingsFile({
      version: 1,
      values: { "grapple.lastModel.v1": JSON.stringify(OPUS) },
    });
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const send = vi.fn<ReplyDeps["send"]>(async (request, onEvent) => {
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 200, requestId: "req_1" });
      await gate;
      onEvent({ type: "end" });
    });
    renderApp(makeDeps({ send }));
    await screen.findByTestId("home-view");
    await waitFor(() => expect(keyStatus).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    await waitFor(() => expect(screen.getByRole("button", { name: /Claude Opus 5\.5/ })).toBeTruthy());
    typeInComposer("Hello");
    await act(async () => {
      pressInComposer("Enter");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() =>
      expect(document.querySelector(".t-composer")?.getAttribute("data-run")).toBe("locked"),
    );
    const field = composerInput();
    expect(document.activeElement).toBe(field);
    const reached = vi.fn();
    const onKey = (event: KeyboardEvent): void => {
      reached(event.key);
    };
    window.addEventListener("keydown", onKey);
    expect(fireEvent.keyDown(field, { key: "c", metaKey: true })).toBe(true);
    expect(fireEvent.keyDown(field, { key: "Escape" })).toBe(true);
    expect(reached.mock.calls).toEqual([["c"], ["Escape"]]);
    window.removeEventListener("keydown", onKey);

    expect(fireEvent.keyDown(field, { key: "x" })).toBe(false);
    expect(fireEvent.keyDown(field, { key: "Enter" })).toBe(false);
    expect(fireEvent.keyDown(field, { key: "b", metaKey: true })).toBe(false);
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", {
      value: { getData: () => "pasted", files: [] },
    });
    fireEvent(field, paste);
    await settleComposer();
    expect(field.textContent).toBe("");
    expect(send).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(field, { key: "k", metaKey: true });
    await waitFor(() => expect(document.querySelector(".rd-find")).not.toBeNull());
    fireEvent.keyDown(field, { key: "k", metaKey: true });
    await waitFor(() => expect(document.querySelector(".rd-find")).toBeNull());

    const tabs = document.querySelectorAll("[role='tab']").length;
    fireEvent.keyDown(field, { key: "t", metaKey: true });
    await waitFor(() => expect(document.querySelectorAll("[role='tab']").length).toBe(tabs + 1));
    await act(async () => {
      release();
      await gate;
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  });
});

describe("stage 94: Quick Ask limit text", () => {
  function asideFor(model: ModelRef, answer: string): Aside {
    return {
      id: "a1",
      messageId: "m1",
      passage: "Passage",
      occurrence: 0,
      question: "Why?",
      answer,
      model,
      receiptId: "r1",
      createdAt: NOW,
    };
  }

  function show(model: ModelRef, answer: string, receiptOverrides: Partial<Receipt> = {}) {
    const anchor = document.createElement("button");
    document.body.append(anchor);
    const view = render(
      <AskPopover
        target={{ kind: "aside", asideId: "a1", anchor }}
        aside={asideFor(model, answer)}
        receipt={receipt({
          provider: model.provider,
          model: model.id,
          response: { status: 200, stopReason: "max_tokens" },
          ...receiptOverrides,
        })}
        usableHelpers={[OPUS]}
        chatModel={OPUS}
        onAsk={() => {}}
        onClose={() => {}}
        onOpenReceipt={() => {}}
        onContinue={() => {}}
      />,
    );
    return {
      view,
      cleanupAnchor: () => anchor.remove(),
    };
  }

  it("names 1024 tokens on OpenAI and 150 on other providers, in both sentences", () => {
    const openai = show({ provider: "openai", id: "gpt-6.2-sol" }, "");
    expect(
      screen.getByText(/used its 1024-token limit before answering/),
    ).toBeTruthy();
    openai.view.unmount();
    openai.cleanupAnchor();
    const openaiCut = show({ provider: "openai", id: "gpt-6.2-sol" }, "cut");
    expect(screen.getByText(/Cut short at 1024 tokens/)).toBeTruthy();
    openaiCut.view.unmount();
    openaiCut.cleanupAnchor();
    const claude = show(OPUS, "");
    expect(screen.getByText(/used its 150-token limit before answering/)).toBeTruthy();
    claude.view.unmount();
    claude.cleanupAnchor();
  });
});

describe("stage 94: Settings pages, empty Home, Recent chats and MCP rows", () => {
  it("opens Settings at Models and keys from the chat, and at General from the menu, with focus on the sheet", async () => {
    renderApp();
    await screen.findByTestId("home-view");
    await waitFor(() => expect(keyStatus).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    fireEvent.click(await screen.findByRole("button", { name: "Connect a model" }));
    const dialog = await screen.findByRole("dialog", { name: "Settings" });
    expect(within(dialog).getByRole("button", { name: "Models and keys" }).getAttribute("aria-current")).toBe("page");
    expect(within(dialog).getByRole("heading", { name: "Models and keys" })).toBeTruthy();
    await waitFor(() => expect(document.activeElement?.classList.contains("rd-sheet")).toBe(true));
    expect(document.activeElement?.textContent).not.toBe("General");
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull());

    fireEvent.click(screen.getByRole("button", { name: "Profile: Personal" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /Settings/ }));
    const second = await screen.findByRole("dialog", { name: "Settings" });
    expect(within(second).getByRole("button", { name: "General" }).getAttribute("aria-current")).toBe("page");
    expect(within(second).getByRole("heading", { name: "General" })).toBeTruthy();
  });

  it("shows the centered empty Home hint with both lines", async () => {
    renderApp();
    await screen.findByTestId("home-view");
    expect(await screen.findByText("Pin a folder or chat to the desktop.")).toBeTruthy();
    expect(
      await screen.findByText("Right-click one in the library, then choose Pin to desktop."),
    ).toBeTruthy();
  });

  it("hides Recent chats on the New tab when there are none", () => {
    const noop = (): void => {};
    render(
      <ReplyDepsProvider deps={makeDeps()}>
        <NewTabPage
          active
          opener={{ openChat: noop, openFile: noop, newChat: noop }}
          onClose={noop}
          onOpenSettings={noop}
          onRevealInHome={noop}
          initialModel={null}
          onModelChange={noop}
          recent={[]}
          layout={{ version: 1, folders: {} }}
          libraryRev={0}
          onRenameRecent={async () => null}
          onTrashRecent={async () => null}
        />
      </ReplyDepsProvider>,
    );
    expect(screen.queryByRole("region", { name: "Recent chats" })).toBeNull();
    expect(screen.queryByLabelText("Recent chats")).toBeNull();
  });

  it("shows one button and the hollow switch for failed and signed-out MCP servers", async () => {
    const failed: McpServerView = {
      id: "s1",
      name: "failed",
      program: "uvx",
      args: ["failed"],
      on: true,
      values: [],
      tools: [],
      running: false,
      error: "Couldn't start: there's no program called failed on this Mac.",
    };
    const signedOut: McpServerView = {
      id: "o1",
      name: "linear",
      program: "",
      args: [],
      address: "https://mcp.linear.app/mcp",
      displayAddress: "https://mcp.linear.app/mcp",
      online: true,
      on: true,
      values: [],
      tools: [],
      running: true,
      authState: "sign_in",
      authSite: "mcp.linear.app",
    };
    vi.mocked(mcpList).mockResolvedValue({ servers: [failed, signedOut], configError: null } as McpListResponse);
    render(<Settings version="0.1.0" />);
    fireEvent.click(screen.getByRole("button", { name: "MCP servers" }));
    await screen.findByText("failed", { selector: "b" });
    const failedRow = screen.getByText("failed", { selector: "b" }).closest(".rd-set") as HTMLElement;
    expect(within(failedRow).getByRole("button", { name: "Try again" })).toBeTruthy();
    const failedToggle = within(failedRow).getByRole("switch", { name: "Use failed" });
    expect(failedToggle.getAttribute("aria-checked")).toBe("true");
    expect(failedToggle.hasAttribute("data-idle")).toBe(true);
    expect(effectiveDeclaration(failedToggle, ["background"])).toBe("none");

    const signedRow = screen.getByText("linear", { selector: "b" }).closest(".rd-set") as HTMLElement;
    expect(within(signedRow).getByRole("button", { name: "Sign in" })).toBeTruthy();
    expect(within(signedRow).getByText("Not signed in. Its tools aren't available.")).toBeTruthy();
    const signedToggle = within(signedRow).getByRole("switch", { name: "Use linear" });
    expect(signedToggle.hasAttribute("data-idle")).toBe(true);
  });
});

function receipt(overrides: Partial<Receipt> = {}): Receipt {
  return {
    id: "r1",
    provider: "openai",
    model: "gpt-6.2-sol",
    startedAt: NOW,
    finishedAt: NOW,
    request: { url: "https://api.openai.com/v1/responses", headers: {}, body: "{}" },
    response: { status: 200, stopReason: "completed" },
    usage: { inputTokens: 10, outputTokens: 2 },
    ...overrides,
  };
}

describe("stage 94: receipt outcomes and cache thinking copy", () => {
  it("shows plain outcomes and puts the raw code under Provider's code", () => {
    render(
      <ReceiptPanel
        receipt={receipt({
          response: { status: 429, error: { kind: "openai_quota", message: "No credit" } },
        })}
      />,
    );
    expect(screen.getByTestId("receipt-outcome").textContent).toBe("Out of credits");
    expect(screen.getByTestId("response-error-kind").textContent).toBe("openai_quota");
    expect(screen.getAllByText("Provider's code").length).toBeGreaterThan(0);
    expect(screen.queryByText("Error")).toBeNull();
    cleanup();
    render(<ReceiptPanel receipt={receipt()} />);
    expect(screen.getByTestId("receipt-outcome").textContent).toBe("Finished");
    expect(screen.getByTestId("response-stop-reason").textContent).toBe("completed");
  });

  it("shows the thinking cause with the same icon as an edited message", () => {
    const thinking = receipt({
      cache: {
        promptTokens: 10_000,
        cachedTokens: 0,
        readAgainTokens: 10_000,
        state: "explained",
        causes: ["thinking"],
      },
    });
    const history = receipt({
      cache: {
        promptTokens: 10_000,
        cachedTokens: 0,
        readAgainTokens: 10_000,
        state: "explained",
        causes: ["history"],
      },
    });
    const first = render(<CacheReadout receipt={thinking} onShowReceipt={() => {}} />);
    const thinkingIcon = first.container.querySelector(".rd-cache svg path")?.getAttribute("d");
    fireEvent.click(first.container.querySelector(".rd-cache") as HTMLButtonElement);
    expect(screen.getByText("The model's thinking was left out", { selector: "b" })).toBeTruthy();
    expect(
      screen.getByText(
        "Grapple doesn't keep a model's private thinking after a reply, so that reply's tool steps were read again.",
      ),
    ).toBeTruthy();
    first.unmount();

    const second = render(<CacheReadout receipt={history} onShowReceipt={() => {}} />);
    const historyIcon = second.container.querySelector(".rd-cache svg path")?.getAttribute("d");
    expect(thinkingIcon).toBe(historyIcon);
    fireEvent.click(second.container.querySelector(".rd-cache") as HTMLButtonElement);
    expect(screen.getByText("An earlier message changed", { selector: "b" })).toBeTruthy();
  });
});
