// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import App from "./App";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import { getAppInfo } from "../ipc/app";
import { deleteKey, keyStatus } from "../ipc/keys";
import { cancelSend } from "../ipc/send";
import { isFullscreen, onResized } from "../ipc/window";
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
} from "../ipc/library";
import { clearChatFactsCache } from "./files/chat-facts";
import { MemoryLibrary } from "./test-utils/memory-library";

vi.mock("../ipc/app", () => ({ getAppInfo: vi.fn() }));
vi.mock("../ipc/keys", () => ({ keyStatus: vi.fn(), saveKey: vi.fn(), deleteKey: vi.fn() }));
vi.mock("../ipc/send", () => ({ send: vi.fn(), cancelSend: vi.fn() }));
vi.mock("../ipc/window", () => ({ isFullscreen: vi.fn(), onResized: vi.fn() }));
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

let mem: MemoryLibrary;

function makeDeps(): ReplyDeps {
  let next = 0;
  return {
    now: () => "2026-12-01T10:00:00.000Z",
    sleep: async () => {},
    newId: () => `id-${++next}`,
    send: async () => {},
  };
}

function renderApp() {
  return render(
    <ReplyDepsProvider deps={makeDeps()}>
      <App />
    </ReplyDepsProvider>,
  );
}

function topTabs() {
  return within(screen.getByRole("tablist", { name: "Tabs" }));
}

beforeEach(() => {
  window.localStorage.clear();
  clearChatFactsCache();
  mem = new MemoryLibrary();
  mem.desktopText = JSON.stringify({ version: 1, pins: [], boxes: [] });
  vi.mocked(getAppInfo).mockResolvedValue({ name: "Grapple", version: "0.1.0" });
  vi.mocked(keyStatus).mockResolvedValue(false);
  vi.mocked(deleteKey).mockResolvedValue(undefined);
  vi.mocked(cancelSend).mockResolvedValue(undefined);
  vi.mocked(isFullscreen).mockResolvedValue(false);
  vi.mocked(onResized).mockResolvedValue(() => {});
  vi.mocked(libraryRoot).mockResolvedValue("/Users/test/Documents/Grapple");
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
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("stage 25: the top row", () => {
  it("draws + as the plain cross named New tab", () => {
    renderApp();
    const button = screen.getByRole("button", { name: "New tab" });
    expect(button.getAttribute("title")).toBe("New tab ⌘T");
    const path = button.querySelector("svg path");
    expect(path?.getAttribute("d")).toBe("M7 3h2v10H7zM3 7h10v2H3z");
    expect(path?.getAttribute("fill")).toBe("currentColor");
    expect(button.querySelector('[data-icon="new-tab-16"]')).toBeNull();
  });

  it("opens the profile menu, then Settings, and returns focus on close", async () => {
    renderApp();
    const profile = screen.getByRole("button", { name: "Profile: Personal" });
    expect(profile.getAttribute("aria-haspopup")).toBe("menu");
    expect(profile.getAttribute("title")).toBe("Personal");

    fireEvent.click(profile);
    const menu = await screen.findByRole("menu", { name: "Profile menu" });
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Settings" }));

    expect(await screen.findByRole("dialog", { name: "Settings" })).toBeTruthy();

    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull());
    expect(document.activeElement).toBe(profile);
  });

  it("with Home showing, + adds a tab at the far right", () => {
    renderApp();
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    fireEvent.click(topTabs().getByRole("tab", { name: "Home" }));

    fireEvent.click(screen.getByRole("button", { name: "New tab" }));

    expect(
      topTabs()
        .getAllByRole("tab")
        .map((tab) => tab.getAttribute("aria-label")),
    ).toEqual(["Home", "New chat", "New tab"]);
  });

  it("follows a mocked full-screen change with is-fullscreen", async () => {
    let notify: (() => void) | null = null;
    vi.mocked(onResized).mockImplementation(async (listener) => {
      notify = listener;
      return () => {};
    });
    renderApp();
    await waitFor(() => expect(onResized).toHaveBeenCalled());
    const top = document.querySelector(".rd-top") as HTMLElement;
    expect(top.classList.contains("is-fullscreen")).toBe(false);

    vi.mocked(isFullscreen).mockResolvedValue(true);
    await act(async () => {
      notify?.();
      await Promise.resolve();
    });
    await waitFor(() => expect(top.classList.contains("is-fullscreen")).toBe(true));

    vi.mocked(isFullscreen).mockResolvedValue(false);
    await act(async () => {
      notify?.();
      await Promise.resolve();
    });
    await waitFor(() => expect(top.classList.contains("is-fullscreen")).toBe(false));
  });

  it("draws the Home hook once, still, with no hover scene", () => {
    renderApp();
    const home = screen.getByRole("tab", { name: "Home" });
    fireEvent.mouseEnter(home);
    expect(home.querySelector(".rd-home-throw")).toBeNull();
    expect(home.querySelector('[data-scene="logoHover"]')).toBeNull();
  });
});
