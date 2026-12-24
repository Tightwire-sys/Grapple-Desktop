// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import App from "./App";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import { getAppInfo } from "../ipc/app";
import { deleteKey, keyStatus } from "../ipc/keys";
import { cancelSend } from "../ipc/send";
import { openRouterModels } from "../ipc/openrouter";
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
  profilesRead,
  profilesWrite,
  settingsRead,
  settingsWrite,
} from "../ipc/library";
import { parseChat } from "../core/chat-file";
import type { ChatFile } from "../core/chat-file";
import { clearChatFactsCache } from "./files/chat-facts";
import { flushPrefs, resetPrefsForTests } from "./prefs";
import { MemoryLibrary } from "./test-utils/memory-library";

vi.mock("../ipc/app", () => ({ getAppInfo: vi.fn() }));
vi.mock("../ipc/keys", () => ({ keyStatus: vi.fn(), saveKey: vi.fn(), deleteKey: vi.fn() }));
vi.mock("../ipc/send", () => ({ send: vi.fn(), cancelSend: vi.fn() }));
vi.mock("../ipc/openrouter", () => ({
  openRouterModels: vi.fn(),
  openRouterSignIn: vi.fn(),
  cancelOpenRouterSignIn: vi.fn(),
  openOpenRouterKeys: vi.fn(),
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

const V2 = `${process.cwd()}/tests/fixtures/chat-v2-branched.grapple.json`;
const CHAT_PATH = "Chats/Chat.grapple.json";
const HINT = "Branch from any reply to try another direction. The main thread stays as it is.";
let mem: MemoryLibrary;
let settingsStore = "";

function makeDeps(): ReplyDeps {
  let next = 0;
  let tick = 0;
  const base = Date.parse("2026-12-02T10:00:00.000Z");
  return {
    now: () => new Date(base + tick++ * 1000).toISOString(),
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

async function fileRow(name: string): Promise<HTMLElement> {
  return waitFor(() => {
    const home = screen.getByTestId("home-view");
    const found = [...home.querySelectorAll(".rd-frow")].find((row) =>
      ["", "/"].some(
        (suffix) =>
          row.querySelector(".rd-frow-name > span:last-child")?.textContent === `${name}${suffix}`,
      ),
    );
    if (!found) throw new Error(`No file row ${name}`);
    return found as HTMLElement;
  });
}

async function openChatFromHome(folder: string, name: string): Promise<void> {
  fireEvent.doubleClick(await fileRow(folder));
  const row = await fileRow(name);
  await act(async () => {
    fireEvent.doubleClick(row);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function activeWorkspace(): HTMLElement {
  const panels = screen.getAllByTestId("workspace");
  const active = panels.find(
    (panel) => panel.closest(".tab-panel")?.hasAttribute("hidden") === false,
  );
  if (!active) throw new Error("No active workspace.");
  return active;
}

function rightPane(): HTMLElement {
  return activeWorkspace().querySelector(".rd-right") as HTMLElement;
}

function paneTab(name: RegExp): HTMLElement {
  const tabs = within(rightPane()).getByRole("tablist", { name: "Right pane" });
  const tab = within(tabs)
    .getAllByRole("tab")
    .find((item) => name.test(item.textContent ?? ""));
  if (!tab) throw new Error(`No right pane tab ${name}`);
  return tab;
}

function ring(label: string): HTMLElement {
  const node = [...activeWorkspace().querySelectorAll<HTMLElement>(".rd-tmap-node")].find(
    (item) => item.getAttribute("aria-label") === label,
  );
  if (!node) throw new Error(`No ring ${label}`);
  return node;
}

function rings(): HTMLElement[] {
  return [...activeWorkspace().querySelectorAll<HTMLElement>(".rd-tmap-node")];
}

function foot(): HTMLElement {
  return activeWorkspace().querySelector(".rd-tmap-foot") as HTMLElement;
}

function openName(): string {
  return foot().querySelector(".rd-tmap-open-name")?.textContent ?? "";
}

async function openThreads(): Promise<void> {
  await waitFor(() => expect(screen.getAllByTestId("assistant-message").length).toBeGreaterThan(0));
  fireEvent.click(paneTab(/threads/i));
}

function savedChat(path = CHAT_PATH): ChatFile {
  const parsed = parseChat(mem.read(path));
  if (!parsed.ok) throw new Error(parsed.error.message);
  return parsed.chat;
}

beforeEach(() => {
  resetPrefsForTests();
  window.localStorage.clear();
  clearChatFactsCache();
  settingsStore = "";
  mem = new MemoryLibrary();
  mem.seedFolder("Chats");
  mem.desktopText = JSON.stringify({
    version: 1,
    pins: [{ path: "Chats", x: 0, y: 0 }],
    boxes: [],
  });
  vi.mocked(getAppInfo).mockResolvedValue({ name: "Grapple", version: "0.1.0" });
  vi.mocked(keyStatus).mockResolvedValue(false);
  vi.mocked(deleteKey).mockResolvedValue(undefined);
  vi.mocked(cancelSend).mockResolvedValue(undefined);
  vi.mocked(openRouterModels).mockResolvedValue('{"data":[]}');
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
  vi.mocked(profilesRead).mockResolvedValue("");
  vi.mocked(profilesWrite).mockResolvedValue(undefined);
  vi.mocked(settingsRead).mockImplementation(async () => settingsStore);
  vi.mocked(settingsWrite).mockImplementation(async (contents) => {
    settingsStore = contents;
  });
});

afterEach(() => {
  cleanup();
  resetPrefsForTests();
  vi.clearAllMocks();
});

describe("stage 31 Part B: the thread map in the Threads tab", () => {
  it("draws the map in an svg with crisp edges, rings, the lit path and the foot", async () => {
    mem.seedFile(CHAT_PATH, readFileSync(V2, "utf8"));
    renderApp();
    await openChatFromHome("Chats", "Chat");
    await openThreads();

    const wrap = activeWorkspace().querySelector(".rd-tmap-wrap") as HTMLElement;
    const map = wrap.querySelector(".rd-tmap") as HTMLElement;
    const svg = map.querySelector("svg") as SVGSVGElement;
    expect(svg).toBeTruthy();
    expect(svg.getAttribute("shape-rendering")).toBe("crispEdges");
    expect(activeWorkspace().querySelector(".rd-threads")).toBeNull();
    expect(activeWorkspace().querySelector(".rd-trow")).toBeNull();
    expect(wrap.querySelector(".rd-threads-hint")).toBeNull();

    const nodes = rings();
    expect(nodes).toHaveLength(2);
    expect(nodes.map((node) => node.getAttribute("role"))).toEqual(["button", "button"]);
    expect(nodes.map((node) => node.getAttribute("tabindex"))).toEqual(["0", "0"]);
    expect(ring("main (main)").getAttribute("aria-current")).toBe("true");
    expect(ring("Make it shorter").getAttribute("aria-current")).toBeNull();
    expect(svg.querySelectorAll(".rd-tmap-main").length).toBeGreaterThan(0);
    expect(svg.querySelectorAll(".rd-tmap-line").length).toBeGreaterThan(0);
    expect(svg.querySelectorAll(".rd-tmap-line--on").length).toBeGreaterThan(0);
    expect(svg.querySelectorAll(".rd-tmap-joint").length).toBe(1);
    expect(svg.querySelectorAll(".rd-tmap-node .rd-tmap-ring rect")).toHaveLength(2 * 16);
    expect(svg.querySelectorAll(".rd-tmap-node .rd-tmap-core")).toHaveLength(2);
    expect(svg.querySelectorAll(".rd-tmap-node .rd-tmap-hit")).toHaveLength(2);

    expect(foot().querySelector(".rd-tmap-open-key")?.textContent).toBe("open");
    expect(openName()).toBe("main (main)");
    const promote = within(foot()).getByRole("button", { name: "Promote to main" });
    const remove = within(foot()).getByRole("button", { name: "Delete thread" });
    expect((promote as HTMLButtonElement).disabled).toBe(true);
    expect((remove as HTMLButtonElement).disabled).toBe(true);
    expect((remove as HTMLButtonElement).title).toBe(
      "The main thread can't be deleted. Promote another thread first.",
    );
  });

  it("shows tips on hover and focus, opens with click, Enter and Space, and moves with arrows", async () => {
    mem.seedFile(CHAT_PATH, readFileSync(V2, "utf8"));
    renderApp();
    await openChatFromHome("Chats", "Chat");
    await openThreads();

    const main = ring("main (main)");
    const side = ring("Make it shorter");
    expect(activeWorkspace().querySelector(".rd-tmap-tip")).toBeNull();

    fireEvent.mouseEnter(side);
    await waitFor(() =>
      expect(activeWorkspace().querySelector(".rd-tmap-tip")?.textContent).toBe(
        "Make it shorter",
      ),
    );
    fireEvent.mouseLeave(side);
    await waitFor(() => expect(activeWorkspace().querySelector(".rd-tmap-tip")).toBeNull());

    fireEvent.focus(side);
    await waitFor(() =>
      expect(activeWorkspace().querySelector(".rd-tmap-tip")?.textContent).toBe(
        "Make it shorter",
      ),
    );
    fireEvent.blur(side);
    await waitFor(() => expect(activeWorkspace().querySelector(".rd-tmap-tip")).toBeNull());

    fireEvent.focus(main);
    await waitFor(() =>
      expect(activeWorkspace().querySelector(".rd-tmap-tip")?.textContent).toBe("main"),
    );
    fireEvent.blur(main);

    fireEvent.click(side);
    await waitFor(() => expect(openName()).toBe("Make it shorter"));
    expect(ring("Make it shorter").getAttribute("aria-current")).toBe("true");
    expect(ring("main (main)").getAttribute("aria-current")).toBeNull();
    expect(
      (within(foot()).getByRole("button", { name: "Promote to main" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
    expect(
      (within(foot()).getByRole("button", { name: "Delete thread" }) as HTMLButtonElement).disabled,
    ).toBe(false);

    fireEvent.keyDown(ring("Make it shorter"), { key: "Enter" });
    await waitFor(() => expect(openName()).toBe("Make it shorter"));

    fireEvent.keyDown(ring("main (main)"), { key: " " });
    await waitFor(() => expect(openName()).toBe("main (main)"));

    ring("main (main)").focus();
    fireEvent.keyDown(ring("main (main)"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(ring("Make it shorter"));
    fireEvent.keyDown(ring("Make it shorter"), { key: "ArrowUp" });
    expect(document.activeElement).toBe(ring("main (main)"));
    fireEvent.keyDown(ring("main (main)"), { key: "ArrowUp" });
    expect(document.activeElement).toBe(ring("main (main)"));
  });

  it("offers a ring menu with Open in new tab, Promote to main and Delete thread, omitting the last two on main", async () => {
    mem.seedFile(CHAT_PATH, readFileSync(V2, "utf8"));
    renderApp();
    await openChatFromHome("Chats", "Chat");
    await openThreads();

    fireEvent.contextMenu(ring("main (main)"));
    expect(await screen.findByRole("menuitem", { name: "Open in new tab" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Promote to main" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Delete thread" })).toBeNull();
    fireEvent.keyDown(document, { key: "Escape" });

    fireEvent.contextMenu(ring("Make it shorter"));
    await screen.findByRole("menuitem", { name: "Open in new tab" });
    expect(screen.getByRole("menuitem", { name: "Promote to main" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Delete thread" })).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: "Open in new tab" }));
    await waitFor(() =>
      expect(within(screen.getByRole("tablist", { name: "Tabs" })).getAllByRole("tab")).toHaveLength(
        3,
      ),
    );
    expect(screen.getByText("Doors open at nine. That is the launch.")).toBeTruthy();
  });

  it("promotes the open thread, saves the chat file, keeps it open and redraws it on the left edge", async () => {
    mem.seedFile(CHAT_PATH, readFileSync(V2, "utf8"));
    renderApp();
    await openChatFromHome("Chats", "Chat");
    await openThreads();

    fireEvent.click(ring("Make it shorter"));
    await waitFor(() => expect(openName()).toBe("Make it shorter"));
    expect(screen.getByText("Doors open at nine. That is the launch.")).toBeTruthy();

    fireEvent.click(within(foot()).getByRole("button", { name: "Promote to main" }));
    await waitFor(() => expect(mem.writes.some((write) => write.path === CHAT_PATH)).toBe(true));

    const saved = savedChat();
    expect(saved.threads[0]).toMatchObject({
      id: "thread-make-it-shorter",
      name: "main",
      forkedFrom: null,
    });
    expect(saved.threads[1]).toMatchObject({
      id: "main",
      name: "former main",
      forkedFrom: "m2",
    });
    expect(saved.messages.map((message) => message.id)).toEqual([
      "m1",
      "m2",
      "m3",
      "m4",
      "m5",
      "m6",
    ]);
    expect(screen.getByText("Doors open at nine. That is the launch.")).toBeTruthy();
    expect(screen.queryByText("Add a budget line of $500.")).toBeNull();
    await waitFor(() => expect(openName()).toBe("main (main)"));
    expect(ring("main (main)").getAttribute("aria-current")).toBe("true");
    const hit = ring("main (main)").querySelector(".rd-tmap-hit");
    expect(hit?.getAttribute("x")).toBe("4");
    expect(
      (within(foot()).getByRole("button", { name: "Promote to main" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      (within(foot()).getByRole("button", { name: "Delete thread" }) as HTMLButtonElement).disabled,
    ).toBe(true);

    await flushPrefs();
    const savedTabs = JSON.parse(window.localStorage.getItem("grapple.tabs.v1") ?? "{}") as {
      tabs?: Array<{ kind?: string; thread?: string }>;
    };
    const activeChat = savedTabs.tabs?.find((tab) => tab.kind === "chat");
    expect(activeChat?.thread).toBeUndefined();
  });

  it("asks before deleting, writes the trashed copy first, moves it to Trash and then saves the chat", async () => {
    mem.seedFile(CHAT_PATH, readFileSync(V2, "utf8"));
    mem.seedFile("Chats/Friday launch plan, Make it shorter.grapple.json", "{}");
    const events: string[] = [];
    vi.mocked(libraryWrite).mockImplementation(async (path, contents) => {
      events.push(`write:${path}`);
      mem.write(path, contents);
    });
    vi.mocked(libraryTrash).mockImplementation(async (path) => {
      events.push(`trash:${path}`);
      return mem.trash(path);
    });
    renderApp();
    await openChatFromHome("Chats", "Chat");
    await openThreads();

    fireEvent.click(ring("Make it shorter"));
    await waitFor(() => expect(openName()).toBe("Make it shorter"));
    fireEvent.click(within(foot()).getByRole("button", { name: "Delete thread" }));
    let dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain(
      'Delete "Make it shorter"? Its own messages go to Trash as a chat you can restore.',
    );
    expect(dialog.textContent).not.toContain("This can't be undone.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(events).toEqual([]);

    fireEvent.click(within(foot()).getByRole("button", { name: "Delete thread" }));
    dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete thread" }));

    const removedPath = "Chats/Friday launch plan, Make it shorter 2.grapple.json";
    await waitFor(() => expect(mem.writes.some((write) => write.path === CHAT_PATH)).toBe(true));
    expect(events.slice(0, 3)).toEqual([
      `write:${removedPath}`,
      `trash:${removedPath}`,
      `write:${CHAT_PATH}`,
    ]);
    expect(mem.trashCalls).toContain(removedPath);

    const removedWrite = mem.writes.find((write) => write.path === removedPath);
    expect(removedWrite).toBeTruthy();
    const removedParsed = parseChat(removedWrite!.contents);
    expect(removedParsed.ok, removedParsed.ok ? "" : removedParsed.error.message).toBe(true);
    if (removedParsed.ok) {
      const removed = removedParsed.chat;
      expect(removed.title).toBe("Friday launch plan, Make it shorter");
      expect(removed.threads).toHaveLength(1);
      expect(removed.threads[0]).toMatchObject({ id: "main", name: "main", head: "m6" });
      expect(removed.messages.map((message) => message.id)).toEqual(["m1", "m2", "m5", "m6"]);
      expect(Object.keys(removed.receipts).sort()).toEqual(["r1", "r3"]);
    }

    const remaining = savedChat();
    expect(remaining.threads.map((thread) => thread.id)).toEqual(["main"]);
    expect(remaining.messages.map((message) => message.id)).toEqual(["m1", "m2", "m3", "m4"]);
    expect(Object.keys(remaining.receipts).sort()).toEqual(["r1", "r2"]);

    await waitFor(() => expect(openName()).toBe("main (main)"));
    expect(rings()).toHaveLength(1);
    expect(activeWorkspace().querySelector(".rd-threads-hint")?.textContent).toBe(HINT);
    expect(
      (within(foot()).getByRole("button", { name: "Delete thread" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("shows an inline foot error when writing, trashing or saving fails", async () => {
    mem.seedFile(CHAT_PATH, readFileSync(V2, "utf8"));
    renderApp();
    await openChatFromHome("Chats", "Chat");
    await openThreads();
    fireEvent.click(ring("Make it shorter"));
    await waitFor(() => expect(openName()).toBe("Make it shorter"));

    async function deleteAgain(): Promise<void> {
      fireEvent.click(within(foot()).getByRole("button", { name: "Delete thread" }));
      const dialog = await screen.findByRole("alertdialog");
      fireEvent.click(within(dialog).getByRole("button", { name: "Delete thread" }));
    }

    // Step 1: the trashed copy cannot be written.
    vi.mocked(libraryWrite).mockRejectedValueOnce(new Error("disk full"));
    await deleteAgain();
    await waitFor(() =>
      expect(within(foot()).getByRole("alert").textContent).toBe(
        "Couldn't write the deleted thread.",
      ),
    );
    expect(vi.mocked(libraryTrash)).not.toHaveBeenCalled();
    expect(rings()).toHaveLength(2);
    expect(openName()).toBe("Make it shorter");

    // Step 2: the trashed copy is written, but moving it to Trash fails.
    vi.mocked(libraryWrite).mockImplementation(async (path, contents) => mem.write(path, contents));
    vi.mocked(libraryTrash).mockRejectedValueOnce(new Error("trash locked"));
    await deleteAgain();
    await waitFor(() =>
      expect(within(foot()).getByRole("alert").textContent).toBe(
        "Couldn't move the deleted thread to Trash.",
      ),
    );
    expect(mem.writes.some((write) => write.path === CHAT_PATH)).toBe(false);
    expect(rings()).toHaveLength(2);

    // Step 3: the copy is in Trash, but saving the chat fails.
    vi.mocked(libraryTrash).mockImplementation(async (path) => mem.trash(path));
    vi.mocked(libraryWrite).mockImplementation(async (path, contents) => {
      if (path === CHAT_PATH) throw new Error("disk full");
      mem.write(path, contents);
    });
    await deleteAgain();
    await waitFor(() =>
      expect(within(foot()).getByRole("alert").textContent).toBe("Couldn't save this chat."),
    );
    expect(mem.trashCalls.some((path) => path.includes("Friday launch plan"))).toBe(true);
    expect(mem.writes.some((write) => write.path === CHAT_PATH)).toBe(false);
    expect(rings()).toHaveLength(2);
  });

  it("shows a single ring and the stage 30 hint in a chat with one thread", async () => {
    mem.seedFile(CHAT_PATH, readFileSync(V2, "utf8"));
    renderApp();
    await openChatFromHome("Chats", "Chat");
    await openThreads();
    // Removing the only side thread leaves a one-thread chat through the real remove path.
    fireEvent.click(ring("Make it shorter"));
    await waitFor(() => expect(openName()).toBe("Make it shorter"));
    fireEvent.click(within(foot()).getByRole("button", { name: "Delete thread" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete thread" }));
    await waitFor(() => expect(rings()).toHaveLength(1));
    expect(ring("main (main)")).toBeTruthy();
    expect(activeWorkspace().querySelector(".rd-threads-hint")?.textContent).toBe(HINT);
    expect(activeWorkspace().querySelector(".rd-tmap-wrap .rd-tmap svg")).toBeTruthy();
  });

  it("does not grow a hovered ring under reduced motion", () => {
    const css = readFileSync(`${process.cwd()}/src/ui/styles/readout.css`, "utf8");
    expect(css).toContain(
      "@media (prefers-reduced-motion: reduce) { .rd-tmap-node:hover .rd-tmap-ring { transform: none; } }",
    );
    expect(css).toContain(
      "@media (prefers-reduced-motion: reduce) { .rd-tmap-node:focus-visible .rd-tmap-ring { transform: none; } }",
    );
  });
});
