// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import App from "./App";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import { firstProfile, serializeProfiles } from "../core/profiles";
import { serializeSettingsFile } from "../core/settings-file";
import { getAppInfo } from "../ipc/app";
import { deleteKey, keyStatus } from "../ipc/keys";
import { cancelSend } from "../ipc/send";
import { openRouterModels } from "../ipc/openrouter";
import { ollamaModels, openOllamaDownload } from "../ipc/ollama";
import { saveKey } from "../ipc/keys";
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
  profilePickFolder,
  profilesRead,
  profilesWrite,
  settingsRead,
  settingsWrite,
} from "../ipc/library";
import { setupCheckFolder, setupPrepareFolder, getSetupStatus } from "../ipc/setup";
import { clearChatFactsCache } from "./files/chat-facts";
import { MemoryLibrary } from "./test-utils/memory-library";
import { typeInComposer } from "./test-utils/composer";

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
  ollamaShow: vi.fn(),
  ollamaModels: vi.fn(),
  openOllamaKeys: vi.fn(),
  openOllamaDownload: vi.fn(),
  invalidateOllamaModels: vi.fn(),
}));
vi.mock("../ipc/setup", () => ({
  getSetupStatus: vi.fn(),
  setupCheckFolder: vi.fn(),
  setupPrepareFolder: vi.fn(),
}));
vi.mock("../ipc/attachments", () => ({
  attachmentPick: vi.fn(),
  attachmentPut: vi.fn(),
  attachmentGet: vi.fn(),
}));
vi.mock("../ipc/library", () => ({
  libraryRoot: vi.fn(),
  libraryList: vi.fn(),
  libraryRead: vi.fn(),
  libraryWrite: vi.fn(),
  libraryReadBytes: vi.fn(),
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
}));

const NOW = "2026-12-15T10:00:00.000Z";
const DEFAULT_ROOT = "/Users/test/Documents/Grapple";

let mem: MemoryLibrary;
let profilesText = "";
let settingsText = "";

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

async function openHomeChat(folder: string, name: string): Promise<void> {
  await screen.findByTestId("home-view");
  const folderRow = await waitFor(() => {
    const home = screen.getByTestId("home-view");
    const found = [...home.querySelectorAll<HTMLElement>(".rd-frow")].find(
      (row) => row.querySelector(".rd-frow-name > span:last-child")?.textContent === `${folder}/`,
    );
    if (!found) throw new Error(`No folder ${folder}`);
    return found;
  });
  await act(async () => {
    fireEvent.doubleClick(folderRow);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  const row = await waitFor(() => {
    const home = screen.getByTestId("home-view");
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
  window.localStorage.clear();
  clearChatFactsCache();
  mem = new MemoryLibrary();
  mem.seedFolder("Chats");
  mem.desktopText = JSON.stringify({
    version: 1,
    pins: [{ path: "Chats", x: 0, y: 0 }],
    boxes: [],
  });
  profilesText = serializeProfiles(firstProfile(DEFAULT_ROOT));
  settingsText = "";
  vi.mocked(getAppInfo).mockResolvedValue({ name: "Grapple", version: "0.1.0" });
  vi.mocked(keyStatus).mockResolvedValue(false);
  vi.mocked(saveKey).mockResolvedValue(undefined);
  vi.mocked(deleteKey).mockResolvedValue(undefined);
  vi.mocked(cancelSend).mockResolvedValue(undefined);
  vi.mocked(openRouterModels).mockResolvedValue('{"data":[]}');
  vi.mocked(ollamaModels).mockRejectedValue({ kind: "ollama_not_running", message: "not running" });
  vi.mocked(openOllamaDownload).mockResolvedValue(undefined);
  vi.mocked(getSetupStatus).mockResolvedValue({ needed: false, saveProfiles: true });
  vi.mocked(setupCheckFolder).mockResolvedValue({ existing: false, chats: 0 });
  vi.mocked(setupPrepareFolder).mockResolvedValue({ existing: false, chats: 0 });
  vi.mocked(libraryRoot).mockResolvedValue(DEFAULT_ROOT);
  vi.mocked(libraryList).mockImplementation(async (dir) => mem.listEntries(dir));
  vi.mocked(libraryRead).mockImplementation(async (path) => mem.read(path));
  vi.mocked(libraryWrite).mockImplementation(async (path, contents) => mem.write(path, contents));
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
  vi.mocked(profilePickFolder).mockResolvedValue(null);
  vi.mocked(settingsRead).mockImplementation(async () => settingsText);
  vi.mocked(settingsWrite).mockImplementation(async (contents) => {
    settingsText = contents;
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("stage 38: setup gating in the app", () => {
  it("shows setup only when there are no profiles, then lands on the New tab", async () => {
    profilesText = "";
    vi.mocked(getSetupStatus).mockResolvedValue({ needed: true, saveProfiles: true });
    renderApp();
    expect(
      await screen.findByRole("heading", { name: "Where should Grapple keep your work?" }),
    ).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "Home" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Use this folder" }));
    await screen.findByRole("heading", { name: "Connect a model" });
    fireEvent.click(screen.getByRole("button", { name: "Skip for now" }));

    expect(await screen.findByTestId("new-tab-page")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "New tab" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("button", { name: "Profile: Personal" })).toBeTruthy();
    expect(profilesText).toContain(DEFAULT_ROOT);
  });

  it("never shows setup to an existing user", async () => {
    renderApp();
    await screen.findByTestId("home-view");
    expect(screen.queryByRole("heading", { name: "Where should Grapple keep your work?" })).toBeNull();
    expect(getSetupStatus).toHaveBeenCalled();
  });

  it("does not overwrite profiles.json in flag mode", async () => {
    vi.mocked(getSetupStatus).mockResolvedValue({ needed: true, saveProfiles: false });
    renderApp();
    await screen.findByRole("heading", { name: "Where should Grapple keep your work?" });
    fireEvent.click(screen.getByRole("button", { name: "Use this folder" }));
    await screen.findByRole("heading", { name: "Connect a model" });
    fireEvent.click(screen.getByRole("button", { name: "Skip for now" }));
    await screen.findByTestId("home-view");
    expect(profilesWrite).not.toHaveBeenCalled();
    expect(profilesText).toBe(serializeProfiles(firstProfile(DEFAULT_ROOT)));
  });
});

describe("stage 38: no model yet", () => {
  it("reads Pick a model, disables Throw, and shows the connect note", async () => {
    renderApp();
    await screen.findByTestId("home-view");
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    const picker = await screen.findByRole("button", { name: /Pick a model/ });
    expect(picker).toBeTruthy();
    const send = screen.getByRole("button", { name: "Throw grapple (send)" });
    expect((send as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Connect a model to start.")).toBeTruthy();
    const note = screen.getByText("Connect a model to start.").closest(".rd-voice-note");
    expect(note).toBeTruthy();
    expect(within(note as HTMLElement).getByRole("button", { name: "Connect a model" })).toBeTruthy();
  });

  it("picks a connected last-used model as the default", async () => {
    settingsText = serializeSettingsFile({
      version: 1,
      values: {
        "grapple.lastModel.v1": JSON.stringify({ provider: "anthropic", id: "claude-haiku-5-5" }),
      },
    });
    vi.mocked(keyStatus).mockImplementation(async (provider: string) => provider === "anthropic");
    renderApp();
    await screen.findByTestId("home-view");
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    expect(await screen.findByRole("button", { name: /Claude Haiku 5\.5/ })).toBeTruthy();
    const send = screen.getByRole("button", { name: "Throw grapple (send)" });
    expect((send as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByText("Connect a model to start.")).toBeNull();
  });

  it("falls back to Pick a model when the last provider isn't connected", async () => {
    settingsText = serializeSettingsFile({
      version: 1,
      values: {
        "grapple.lastModel.v1": JSON.stringify({
          provider: "openrouter",
          id: "deepseek/deepseek-v4",
        }),
      },
    });
    renderApp();
    await screen.findByTestId("home-view");
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Pick a model/ })).toBeTruthy(),
    );
    expect(
      (screen.getByRole("button", { name: "Throw grapple (send)" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("has no Demo in the model picker", async () => {
    renderApp();
    await screen.findByTestId("home-view");
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    fireEvent.click(await screen.findByRole("button", { name: /Pick a model/ }));
    const search = await screen.findByRole("combobox", { name: "Search models" });
    fireEvent.change(search, { target: { value: "Demo" } });
    expect(await screen.findByText("No models match")).toBeTruthy();
    expect(screen.queryByRole("option", { name: /Demo/ })).toBeNull();
  });
});

describe("stage 38: old Demo chats keep opening", () => {
  it("opens an old Demo chat as Demo (removed) and asks for a model on Throw", async () => {
    mem.seedChat("Chats/Old.grapple.json", "Old", [
      { cents: 0, input: 8, output: 45, provider: "demo" },
    ]);
    const send = vi.fn();
    renderApp(makeDeps({ send }));
    await openHomeChat("Chats", "Old");
    await screen.findByTestId("assistant-message");
    expect(screen.getByRole("button", { name: /Demo \(removed\)/ })).toBeTruthy();
    typeInComposer("Hello again");
    fireEvent.click(screen.getByRole("button", { name: "Throw grapple (send)" }));
    expect(await screen.findByText("Demo was removed. Pick a model to continue.")).toBeTruthy();
    expect(send).not.toHaveBeenCalled();
  });
});
