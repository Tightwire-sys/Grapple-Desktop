// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import App from "./App";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import { getAppInfo } from "../ipc/app";
import { deleteKey, keyStatus } from "../ipc/keys";
import { cancelSend } from "../ipc/send";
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
import { typeInComposer, pressInComposer, composerEditable } from "./test-utils/composer";
import { streamingAnthropicSend, TEST_LAST_MODEL } from "./test-utils/fake-anthropic";
import { clearChatFactsCache } from "./files/chat-facts";
import { MemoryLibrary } from "./test-utils/memory-library";

vi.mock("../ipc/app", () => ({ getAppInfo: vi.fn() }));
vi.mock("../ipc/keys", () => ({ keyStatus: vi.fn(), saveKey: vi.fn(), deleteKey: vi.fn() }));
vi.mock("../ipc/send", () => ({ send: vi.fn(), cancelSend: vi.fn() }));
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

const NOW = "2026-12-01T10:00:00.000Z";
let mem: MemoryLibrary;
let pendingList: Array<() => void>;
let holdNextList: boolean;

function gatedSleep() {
  let pending: Array<() => void> = [];
  let open = false;
  return {
    sleep: (): Promise<void> => {
      if (open) return Promise.resolve();
      return new Promise<void>((resolve) => pending.push(resolve));
    },
    releaseAll(): void {
      const waiting = pending;
      pending = [];
      for (const resolve of waiting) resolve();
    },
    auto(): void {
      open = true;
      this.releaseAll();
    },
  };
}

function makeDeps(overrides: Partial<ReplyDeps> = {}): ReplyDeps {
  let next = 0;
  const sleep = overrides.sleep ?? (async () => {});
  return {
    now: () => NOW,
    sleep,
    newId: () => `id-${++next}`,
    send: streamingAnthropicSend({ sleep }).send,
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

function topTabs() {
  return within(screen.getByRole("tablist", { name: "Tabs" }));
}

function activeWorkspace(): HTMLElement {
  const panels = screen.getAllByTestId("workspace");
  const active = panels.find(
    (panel) => panel.closest(".tab-panel")?.hasAttribute("hidden") === false,
  );
  if (!active) throw new Error("No active workspace.");
  return active;
}

function treeRow(name: string, root: ParentNode = document): HTMLElement {
  const label = [...root.querySelectorAll(".rd-dir .rd-row-name")].find(
    (node) => node.textContent === name,
  );
  if (!label) throw new Error(`No tree row named ${name}`);
  const row = label.closest(".rd-row");
  if (!(row instanceof HTMLElement)) throw new Error(`No row for ${name}`);
  return row;
}

async function openRootChat(title: string): Promise<void> {
  const home = screen.getByTestId("home-view");
  const row = await waitFor(() => {
    const found = [...home.querySelectorAll(".rd-frow")].find(
      (candidate) =>
        candidate.querySelector(".rd-frow-name > span:last-child")?.textContent === title,
    );
    if (!found) throw new Error(`No file row for ${title}`);
    return found;
  });
  await act(async () => {
    fireEvent.doubleClick(row);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function trashFromTree(name: string): Promise<void> {
  const workspace = activeWorkspace();
  fireEvent.contextMenu(treeRow(name, workspace), { clientX: 40, clientY: 40 });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Move to Trash" }));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  window.localStorage.clear();
  window.localStorage.setItem("grapple.lastModel.v1", TEST_LAST_MODEL);
  clearChatFactsCache();
  pendingList = [];
  holdNextList = false;
  mem = new MemoryLibrary();
  // A desktop file means the migration already ran.
  mem.seedFolder("Chats");
  mem.desktopText = JSON.stringify({
    version: 1,
    pins: [{ path: "Chats", x: 0, y: 0 }],
    boxes: [],
  });
  vi.mocked(getAppInfo).mockResolvedValue({ name: "Grapple", version: "0.1.0" });
  vi.mocked(keyStatus).mockImplementation(async (provider: string) => provider === "anthropic");
  vi.mocked(deleteKey).mockResolvedValue(undefined);
  vi.mocked(cancelSend).mockResolvedValue(undefined);
  vi.mocked(libraryRoot).mockResolvedValue("/Users/test/Documents/Grapple");
  vi.mocked(libraryList).mockImplementation(async (dir) => {
    if (dir === "" && holdNextList) {
      holdNextList = false;
      await new Promise<void>((resolve) => pendingList.push(resolve));
    }
    return mem.listEntries(dir);
  });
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

describe("stage 24 Part A: deleting from the left column", () => {
  it("re-lists every tab's tree after a trash in one tab", async () => {
    mem.seedChat("One.grapple.json", "One");
    mem.seedChat("Two.grapple.json", "Two");
    mem.seedChat("Three.grapple.json", "Three");
    renderApp();

    await openRootChat("One");
    fireEvent.click(topTabs().getByRole("tab", { name: "Home" }));
    await openRootChat("Two");
    fireEvent.click(topTabs().getByRole("tab", { name: "One" }));
    await waitFor(() => expect(within(activeWorkspace().querySelector(".rd-dir") as HTMLElement).getByText("Three")).toBeTruthy());

    await trashFromTree("Three");
    await waitFor(() => expect(mem.has("Three.grapple.json")).toBe(false));

    fireEvent.click(topTabs().getByRole("tab", { name: "Two" }));
    const workspace = activeWorkspace();
    await waitFor(() => expect(within(workspace.querySelector(".rd-dir") as HTMLElement).getByText("One")).toBeTruthy());
    expect(within(workspace.querySelector(".rd-dir") as HTMLElement).queryByText("Three")).toBeNull();
  });

  it("closes an idle open chat's hidden tab, moves it, and never writes the old path after", async () => {
    mem.seedChat("One.grapple.json", "One");
    mem.seedChat("Two.grapple.json", "Two");
    renderApp();

    await openRootChat("One");
    fireEvent.click(topTabs().getByRole("tab", { name: "Home" }));
    await openRootChat("Two");

    const writesBefore = mem.writes.length;
    await trashFromTree("One");

    await waitFor(() => expect(mem.has("One.grapple.json")).toBe(false));
    expect(topTabs().queryByRole("tab", { name: "One" })).toBeNull();
    expect(mem.trashCalls).toContain("One.grapple.json");
    expect(mem.writes.slice(writesBefore).filter((entry) => entry.path === "One.grapple.json")).toEqual([]);
  });

  it("refuses to trash a chat while its reply streams, with the notice under the toolbar", async () => {
    const gate = gatedSleep();
    mem.seedChat("One.grapple.json", "One", [], undefined, { provider: "anthropic", id: "claude-opus-5-5" });
    renderApp(makeDeps({ sleep: gate.sleep }));

    await openRootChat("One");
    typeInComposer("Hello");
    await act(async () => {
      pressInComposer("Enter");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(await screen.findByText("Grappling Claude Opus 5.5…")).toBeTruthy();
    await waitFor(() => expect(treeRow("One", activeWorkspace())).toBeTruthy());

    await trashFromTree("One");

    const left = activeWorkspace().querySelector(".rd-left") as HTMLElement;
    const toolbar = left.querySelector(".rd-toolbar");
    const notice = left.querySelector(".rd-notice");
    expect(notice).toBeTruthy();
    expect(toolbar?.nextElementSibling).toBe(notice);
    expect(notice?.textContent).toContain(
      '"Hello" is still replying. Move it when the reply is done.',
    );
    expect(mem.trashCalls).toEqual([]);

    await act(async () => {
      gate.auto();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  });

  it("shows the same refusal in Home when a streaming chat is trashed there", async () => {
    const gate = gatedSleep();
    mem.seedChat("One.grapple.json", "One", [], undefined, { provider: "anthropic", id: "claude-opus-5-5" });
    renderApp(makeDeps({ sleep: gate.sleep }));

    await openRootChat("One");
    typeInComposer("Hello");
    await act(async () => {
      pressInComposer("Enter");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(await screen.findByText("Grappling Claude Opus 5.5…")).toBeTruthy();
    await waitFor(() => expect(treeRow("One", activeWorkspace())).toBeTruthy());

    fireEvent.click(topTabs().getByRole("tab", { name: "Home" }));
    const home = screen.getByTestId("home-view");
    const row = (await waitFor(() => {
      const found = [...home.querySelectorAll(".rd-frow")].find(
        (candidate) =>
          candidate.querySelector(".rd-frow-name > span:last-child")?.textContent === "One",
      );
      if (!found) throw new Error("No One row");
      return found;
    })) as HTMLElement;
    fireEvent.contextMenu(row, { clientX: 40, clientY: 40 });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Move to Trash" }));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const toolbar = home.querySelector(".rd-toolbar");
    const notice = home.querySelector(".rd-notice");
    expect(notice).toBeTruthy();
    expect(toolbar?.nextElementSibling).toBe(notice);
    expect(notice?.textContent).toContain(
      '"Hello" is still replying. Move it when the reply is done.',
    );
    expect(mem.trashCalls).toEqual([]);

    await act(async () => {
      gate.auto();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  });

  it("waits for an in-flight save before moving an idle open chat", async () => {
    mem.seedChat("One.grapple.json", "One", [], undefined, { provider: "anthropic", id: "claude-opus-5-5" });
    renderApp();

    await openRootChat("One");
    await waitFor(() => expect(composerEditable()).toBe(true));

    let hold = true;
    const held: Array<() => void> = [];
    vi.mocked(libraryWrite).mockImplementation(async (path, contents) => {
      if (hold && path === "One.grapple.json") {
        await new Promise<void>((resolve) => held.push(resolve));
      }
      mem.write(path, contents);
    });

    typeInComposer("Hello");
    await act(async () => {
      pressInComposer("Enter");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(held.length).toBeGreaterThan(0));
    await waitFor(() => expect(screen.queryByText(/Grappling/)).toBeNull());

    const workspace = activeWorkspace();
    fireEvent.contextMenu(treeRow("One", workspace), { clientX: 40, clientY: 40 });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Move to Trash" }));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(vi.mocked(libraryTrash)).not.toHaveBeenCalled();

    hold = false;
    for (const resolve of held) resolve();
    await waitFor(() =>
      expect(vi.mocked(libraryTrash)).toHaveBeenCalledWith("One.grapple.json"),
    );
    expect(mem.has("One.grapple.json")).toBe(false);
    expect(topTabs().getAllByRole("tab").map((tab) => tab.getAttribute("aria-label"))).toEqual([
      "Home",
    ]);
  });

  it("removes the trashed row before the re-list resolves", async () => {
    mem.seedChat("One.grapple.json", "One");
    mem.seedChat("Two.grapple.json", "Two");
    mem.seedChat("Three.grapple.json", "Three");
    renderApp();

    await openRootChat("One");
    await waitFor(() => expect(within(activeWorkspace().querySelector(".rd-dir") as HTMLElement).getByText("Three")).toBeTruthy());

    holdNextList = true;
    await trashFromTree("Three");

    const workspace = activeWorkspace();
    await waitFor(() => expect(within(workspace.querySelector(".rd-dir") as HTMLElement).queryByText("Three")).toBeNull());
    expect(pendingList.length).toBeGreaterThan(0);
    for (const release of pendingList) release();
    pendingList = [];
  });

  it("keeps a tree menu open while the chat streams and scrolls, and closes it on a tree scroll", async () => {
    const gate = gatedSleep();
    mem.seedChat("One.grapple.json", "One", [], undefined, { provider: "anthropic", id: "claude-opus-5-5" });
    mem.seedChat("Two.grapple.json", "Two", [], undefined, { provider: "anthropic", id: "claude-opus-5-5" });
    renderApp(makeDeps({ sleep: gate.sleep }));

    await openRootChat("One");
    typeInComposer("Hello");
    await act(async () => {
      pressInComposer("Enter");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(await screen.findByText("Grappling Claude Opus 5.5…")).toBeTruthy();

    const workspace = activeWorkspace();
    fireEvent.contextMenu(treeRow("Two", workspace), { clientX: 40, clientY: 40 });
    expect(screen.getByRole("menu")).toBeTruthy();

    await act(async () => {
      gate.releaseAll();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const thread = workspace.querySelector(".t-thread") as HTMLElement;
    fireEvent.scroll(thread);
    expect(screen.getByRole("menu")).toBeTruthy();

    const tree = workspace.querySelector(".rd-dir") as HTMLElement;
    fireEvent.scroll(tree);
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

    await act(async () => {
      gate.auto();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  });
});
