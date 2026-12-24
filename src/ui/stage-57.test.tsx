// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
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
  profilesRead,
  profilesWrite,
  settingsRead,
  settingsWrite,
} from "../ipc/library";
import { clearChatFactsCache } from "./files/chat-facts";
import { MemoryLibrary } from "./test-utils/memory-library";
import { streamingAnthropicSend, TEST_LAST_MODEL } from "./test-utils/fake-anthropic";
import { pressInComposer, typeInComposer } from "./test-utils/composer";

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

function gatedSleep() {
  let pending: Array<() => void> = [];
  let open = false;
  return {
    sleep: (): Promise<void> => {
      if (open) return Promise.resolve();
      return new Promise<void>((resolve) => pending.push(resolve));
    },
    auto(): void {
      open = true;
      const waiting = pending;
      pending = [];
      for (const resolve of waiting) resolve();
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

async function tick(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function topTabs() {
  return within(screen.getByRole("tablist", { name: "Tabs" }));
}

function tabCount(): number {
  return topTabs().getAllByRole("tab").length;
}

function activeWorkspace(): HTMLElement {
  const panels = screen.getAllByTestId("workspace");
  const active = panels.find(
    (panel) => panel.closest(".tab-panel")?.hasAttribute("hidden") === false,
  );
  if (!active) throw new Error("No active workspace.");
  return active;
}

function homeRow(name: string): Promise<HTMLElement> {
  return waitFor(() => {
    const home = screen.getByTestId("home-view");
    const found = [...home.querySelectorAll(".rd-frow")].find(
      (candidate) =>
        candidate.querySelector(".rd-frow-name > span:last-child")?.textContent === name,
    );
    if (!found) throw new Error(`no row ${name}`);
    return found as HTMLElement;
  });
}

async function openProjectChat(name: string): Promise<void> {
  await screen.findByTestId("home-view");
  await act(async () => {
    fireEvent.doubleClick(await homeRow("Project/"));
    await tick();
  });
  const row = await homeRow(name);
  await act(async () => {
    fireEvent.doubleClick(row);
    await tick();
  });
  await waitFor(() => expect(activeWorkspace().querySelector(".rd-dir")).toBeTruthy());
}

function tree(): HTMLElement {
  return activeWorkspace().querySelector(".rd-dir") as HTMLElement;
}

function treeRow(name: string): Promise<HTMLElement> {
  return waitFor(() => {
    const found = [...tree().querySelectorAll<HTMLElement>(".rd-row")].find(
      (row) => row.querySelector(".rd-row-name")?.textContent === name,
    );
    if (!found) throw new Error(`no tree row ${name}`);
    return found;
  });
}

function treeChatRows(): HTMLElement[] {
  return [...tree().querySelectorAll<HTMLElement>(".rd-row")].filter((row) =>
    row.dataset.treePath?.endsWith(".grapple.json"),
  );
}

function pickedRows(): HTMLElement[] {
  return [...tree().querySelectorAll<HTMLElement>(".rd-row[data-picked]")];
}

function giveRect(
  element: HTMLElement,
  top: number,
  bottom = top + 30,
  left = 0,
  right = 200,
): void {
  vi.spyOn(element, "getBoundingClientRect").mockReturnValue({
    x: left,
    y: top,
    left,
    top,
    right,
    bottom,
    width: right - left,
    height: bottom - top,
    toJSON: () => ({}),
  } as DOMRect);
}

async function dragTo(
  source: Element,
  target: Element,
  options: { mid?: () => void; endX?: number; endY?: number } = {},
): Promise<void> {
  await act(async () => {
    fireEvent.pointerDown(source, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
    fireEvent.pointerMove(target, { clientX: 20, clientY: 20, pointerId: 1 });
    await tick();
  });
  options.mid?.();
  await act(async () => {
    fireEvent.pointerUp(target, {
      clientX: options.endX ?? 20,
      clientY: options.endY ?? 20,
      pointerId: 1,
    });
    await tick();
  });
}

beforeEach(() => {
  window.localStorage.clear();
  window.localStorage.setItem("grapple.lastModel.v1", TEST_LAST_MODEL);
  clearChatFactsCache();
  mem = new MemoryLibrary();
  mem.seedFolder("Chats");
  mem.seedFolder("Project");
  mem.seedFolder("Project/Research");
  mem.seedChat("Project/One.grapple.json", "One");
  mem.seedChat("Project/Two.grapple.json", "Two");
  mem.seedChat("Project/Three.grapple.json", "Three");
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
  vi.mocked(settingsRead).mockResolvedValue("");
  vi.mocked(settingsWrite).mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("stage 57: sidebar picking", () => {
  it("picks with Shift and Cmd without opening, and a plain click opens and clears", async () => {
    renderApp();
    await openProjectChat("One");
    await screen.findAllByTestId("assistant-message");
    const one = await treeRow("One");
    const two = await treeRow("Two");
    const three = await treeRow("Three");

    const tabsBefore = tabCount();
    fireEvent.click(one, { shiftKey: true });
    fireEvent.click(three, { metaKey: true });
    expect(tree().querySelectorAll(".rd-row[data-picked]")).toHaveLength(2);
    expect(one.getAttribute("data-picked")).toBe("");
    expect(three.getAttribute("data-picked")).toBe("");
    expect(topTabs().queryByRole("tab", { name: "Two" })).toBeNull();
    expect(topTabs().queryByRole("tab", { name: "Three" })).toBeNull();
    expect(tabCount()).toBe(tabsBefore);
    // One is still the open chat, and picked as well.
    expect(one.getAttribute("aria-selected")).toBe("true");

    await act(async () => {
      fireEvent.click(two);
      await tick();
    });
    await waitFor(() =>
      expect(topTabs().getByRole("tab", { name: "Two" }).getAttribute("aria-selected")).toBe(
        "true",
      ),
    );
    expect(tree().querySelectorAll(".rd-row[data-picked]")).toHaveLength(0);
  });

  it("opens a chat in a new tab on a middle click", async () => {
    renderApp();
    await openProjectChat("One");
    await screen.findAllByTestId("assistant-message");
    const three = await treeRow("Three");

    fireEvent(three, new MouseEvent("auxclick", { bubbles: true, button: 1 }));
    await waitFor(() => expect(topTabs().getByRole("tab", { name: "Three" })).toBeTruthy());
  });

  it("picks every visible row in that list with Cmd-A, and Esc clears them", async () => {
    renderApp();
    await openProjectChat("One");
    await treeRow("One");
    const rows = treeChatRows();
    expect(rows).toHaveLength(3);
    const recent = activeWorkspace().querySelector(".rd-recent-list") as HTMLElement;

    fireEvent.keyDown(rows[0] as HTMLElement, { key: "a", metaKey: true });
    const visible = tree().querySelectorAll(".rd-row[data-tree-path]").length;
    await waitFor(() => expect(pickedRows()).toHaveLength(visible));
    expect(recent.querySelectorAll("[data-picked]")).toHaveLength(0);

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(pickedRows()).toHaveLength(0));
  });

  it("picks recent chat rows with Shift and Cmd, separate from the tree", async () => {
    renderApp();
    await openProjectChat("One");
    await screen.findAllByTestId("assistant-message");
    const recent = await waitFor(() => {
      const list = activeWorkspace().querySelectorAll<HTMLElement>(".rd-recent [data-testid='recent-chat']");
      if (list.length < 2) throw new Error("recent chats not ready");
      return list;
    });
    fireEvent.click(recent[0] as HTMLElement, { shiftKey: true });
    fireEvent.click(recent[1] as HTMLElement, { metaKey: true });
    await waitFor(() =>
      expect(activeWorkspace().querySelectorAll(".rd-recent [data-picked]")).toHaveLength(2),
    );
    expect(pickedRows()).toHaveLength(0);
    const recentList = activeWorkspace().querySelector(".rd-recent-list") as HTMLElement;
    fireEvent.keyDown(recentList, { key: "a", metaKey: true });
    await waitFor(() =>
      expect(
        activeWorkspace().querySelectorAll(".rd-recent [data-picked]").length,
      ).toBeGreaterThanOrEqual(2),
    );
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() =>
      expect(activeWorkspace().querySelectorAll(".rd-recent [data-picked]")).toHaveLength(0),
    );
  });
});

describe("stage 57: the selection box", () => {
  it("picks the three sidebar rows the box touches, adds with Shift, and Esc restores", async () => {
    renderApp();
    await openProjectChat("One");
    const rows = treeChatRows();
    expect(rows).toHaveLength(3);
    giveRect(rows[0] as HTMLElement, 0, 30);
    giveRect(rows[1] as HTMLElement, 30, 60);
    giveRect(rows[2] as HTMLElement, 60, 90);
    const folder = await treeRow("Research/");
    giveRect(folder, 90, 120);
    const dir = tree();

    await act(async () => {
      fireEvent.pointerDown(dir, { button: 0, clientX: 5, clientY: 5, pointerId: 1 });
      fireEvent.pointerMove(dir, { clientX: 120, clientY: 85, pointerId: 1 });
      await tick();
    });
    expect(dir.querySelector(".selection-rect")).toBeTruthy();
    await waitFor(() => expect(pickedRows()).toHaveLength(3));
    await act(async () => {
      fireEvent.pointerUp(dir, { clientX: 120, clientY: 85, pointerId: 1 });
      await tick();
    });
    expect(dir.querySelector(".selection-rect")).toBeNull();

    // Esc restores the picks as they were before the box.
    await act(async () => {
      fireEvent.pointerDown(dir, { button: 0, clientX: 5, clientY: 95, pointerId: 1 });
      fireEvent.pointerMove(dir, { clientX: 120, clientY: 115, pointerId: 1 });
      await tick();
    });
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(pickedRows().length).toBe(3));
    await act(async () => {
      fireEvent.pointerUp(dir, { clientX: 120, clientY: 115, pointerId: 1 });
      await tick();
    });

    // Shift adds to the existing picks.
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(pickedRows()).toHaveLength(0));
    fireEvent.click(folder, { metaKey: true });
    await waitFor(() => expect(pickedRows()).toContain(folder));
    const pickedBefore = pickedRows().length;
    await act(async () => {
      fireEvent.pointerDown(dir, {
        button: 0,
        clientX: 5,
        clientY: 5,
        shiftKey: true,
        pointerId: 1,
      });
      fireEvent.pointerMove(dir, { clientX: 120, clientY: 25, shiftKey: true, pointerId: 1 });
      await tick();
    });
    await act(async () => {
      fireEvent.pointerUp(dir, { clientX: 120, clientY: 25, pointerId: 1 });
      await tick();
    });
    await waitFor(() => expect(pickedRows().length).toBe(pickedBefore + 1));
  });

  it("works on empty space in Home's list", async () => {
    renderApp();
    const rows = await waitFor(() => {
      const list = [...home().querySelectorAll<HTMLElement>(".rd-list .rd-frow")];
      if (list.length < 2) throw new Error("home rows not ready");
      return list;
    });
    giveRect(rows[0] as HTMLElement, 0, 26);
    giveRect(rows[1] as HTMLElement, 26, 52);
    const list = home().querySelector(".rd-list") as HTMLElement;
    await act(async () => {
      fireEvent.pointerDown(list, { button: 0, clientX: 5, clientY: 2, pointerId: 1 });
      fireEvent.pointerMove(list, { clientX: 120, clientY: 50, pointerId: 1 });
      await tick();
    });
    await waitFor(() => {
      expect(rows[0]?.getAttribute("aria-selected")).toBe("true");
      expect(rows[1]?.getAttribute("aria-selected")).toBe("true");
    });
    await act(async () => {
      fireEvent.pointerUp(list, { clientX: 120, clientY: 50, pointerId: 1 });
      await tick();
    });
  });

  function home(): HTMLElement {
    return screen.getByTestId("home-view");
  }
});

describe("stage 57: dragging in the sidebar and Home", () => {
  it("drags 3 picked sidebar chats onto a folder, shows the chip, and Undo moves them back", async () => {
    renderApp();
    await openProjectChat("One");
    await screen.findAllByTestId("assistant-message");
    const rows = treeChatRows();
    expect(rows).toHaveLength(3);
    fireEvent.click(rows[0] as HTMLElement, { shiftKey: true });
    fireEvent.click(rows[2] as HTMLElement, { shiftKey: true });
    await waitFor(() => expect(pickedRows()).toHaveLength(3));
    const research = await treeRow("Research/");

    let sawChip = false;
    await dragTo(rows[1] as HTMLElement, research, {
      mid: () => {
        const chip = document.querySelector(".rd-drag-chip") as HTMLElement | null;
        expect(chip).toBeTruthy();
        if (chip) {
          expect(chip.dataset.to).toBe("folder");
          expect(chip.querySelector(".rd-drag-count")?.textContent).toBe("3");
          expect(chip.querySelector("b")?.textContent).toBe("Research");
          expect(chip.textContent).toContain("Move to");
          sawChip = true;
        }
        expect(research.classList.contains("is-drop")).toBe(true);
        expect(tree().querySelectorAll(".rd-row.is-dragging")).toHaveLength(3);
      },
    });
    expect(sawChip).toBe(true);
    await waitFor(() => expect(mem.renameCalls).toHaveLength(3));
    expect(mem.renameCalls.map((call) => call.to).sort()).toEqual([
      "Project/Research/One.grapple.json",
      "Project/Research/Three.grapple.json",
      "Project/Research/Two.grapple.json",
    ]);
    const bar = await screen.findByText("Moved 3 items to Research.");
    expect(bar.closest(".undo-bar")).toBeTruthy();
    await act(async () => {
      fireEvent.click(within(bar.closest(".undo-bar") as HTMLElement).getByRole("button", { name: "Undo" }));
      await tick();
    });
    await waitFor(() => {
      expect(mem.has("Project/One.grapple.json")).toBe(true);
      expect(mem.has("Project/Two.grapple.json")).toBe(true);
      expect(mem.has("Project/Three.grapple.json")).toBe(true);
    });
  });

  it("refuses a folder dropped onto its own child and shows no drop target", async () => {
    mem.seedFolder("Project/Research/Sub");
    renderApp();
    await openProjectChat("One");
    const research = await treeRow("Research/");
    fireEvent.click(research);
    const sub = await treeRow("Sub/");
    const researchAgain = await treeRow("Research/");
    const before = mem.renameCalls.length;

    await dragTo(researchAgain, sub, {
      mid: () => {
        expect(sub.classList.contains("is-drop")).toBe(false);
        const chip = document.querySelector(".rd-drag-chip") as HTMLElement | null;
        expect(chip?.dataset.to).toBe("none");
      },
    });
    expect(mem.renameCalls.length).toBe(before);
  });

  it("cancels a drag on Esc and moves nothing", async () => {
    renderApp();
    await openProjectChat("One");
    const one = await treeRow("One");
    const research = await treeRow("Research/");
    const before = mem.renameCalls.length;

    await act(async () => {
      fireEvent.pointerDown(one, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
      fireEvent.pointerMove(research, { clientX: 20, clientY: 20, pointerId: 1 });
      await tick();
    });
    expect(research.classList.contains("is-drop")).toBe(true);
    await act(async () => {
      fireEvent.keyDown(window, { key: "Escape" });
      fireEvent.pointerUp(research, { clientX: 20, clientY: 20, pointerId: 1 });
      await tick();
    });
    expect(document.querySelector(".rd-drag-chip")).toBeNull();
    expect(mem.renameCalls.length).toBe(before);
  });

  it("trashes items dropped on the sidebar's Trash", async () => {
    renderApp();
    await openProjectChat("Three");
    await screen.findAllByTestId("assistant-message");
    const chat = await treeRow("One");
    const trash = within(activeWorkspace().querySelector(".rd-toolbar") as HTMLElement).getByRole(
      "button",
      { name: /^Trash/ },
    );

    await dragTo(chat, trash, {
      mid: () => expect(trash.classList.contains("is-trash-drop")).toBe(true),
    });
    await waitFor(() => expect(mem.trashCalls).toContain("Project/One.grapple.json"));
    expect(mem.has("Project/One.grapple.json")).toBe(false);
  });

  it("drops a Home row onto a path segment and moves it there", async () => {
    mem.seedChat("Project/Research/Plan.grapple.json", "Plan");
    mem.desktopText = JSON.stringify({ version: 1, pins: [], boxes: [] });
    renderApp();
    await screen.findByTestId("home-view");
    await act(async () => {
      fireEvent.doubleClick(await homeRow("Project/"));
      await tick();
    });
    await act(async () => {
      fireEvent.doubleClick(await homeRow("Research/"));
      await tick();
    });
    const plan = await homeRow("Plan");
    const pathBar = screen.getByLabelText("Path");
    const projectSeg = within(pathBar).getByRole("button", { name: "Project" });

    await dragTo(plan, projectSeg);
    await waitFor(() =>
      expect(mem.renameCalls).toContainEqual({
        from: "Project/Research/Plan.grapple.json",
        to: "Project/Plan.grapple.json",
      }),
    );
    expect(await screen.findByText("Moved 1 item to Project.")).toBeTruthy();
  });

  it("does not move a streaming chat and shows the notice", async () => {
    const gate = gatedSleep();
    mem.seedChat(
      "Project/One.grapple.json",
      "One",
      undefined,
      undefined,
      { provider: "anthropic", id: "claude-opus-5-5" },
    );
    renderApp(makeDeps({ sleep: gate.sleep }));
    await openProjectChat("One");
    await screen.findAllByTestId("assistant-message");
    typeInComposer("Hello");
    await act(async () => {
      pressInComposer("Enter");
      await tick();
    });
    expect(await screen.findByText("Grappling Claude Opus 5.5…")).toBeTruthy();
    const one = await treeRow("One");
    const research = await treeRow("Research/");

    await dragTo(one, research);
    const notice = await waitFor(() => {
      const found = activeWorkspace().querySelector(".rd-notice");
      if (!found) throw new Error("no notice");
      return found as HTMLElement;
    });
    expect(notice.textContent).toContain(
      "Wait for the reply to finish before moving this chat.",
    );
    expect(mem.renameCalls).toHaveLength(0);

    await act(async () => {
      gate.auto();
      await tick();
    });
  });
});

describe("stage 57: empty-space menus", () => {
  it("offers New chat here, New folder and Select all in the sidebar, and each works", async () => {
    renderApp();
    await openProjectChat("One");
    await treeRow("One");
    const dir = tree();

    fireEvent.contextMenu(dir, { clientX: 30, clientY: 300 });
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "New chat here",
      "New folder",
      "Link a folder…",
      "Select all",
    ]);
    fireEvent.click(screen.getByRole("menuitem", { name: "New folder" }));
    const input = await screen.findByRole("textbox", { name: "Folder name" });
    fireEvent.change(input, { target: { value: "Added" } });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
      await tick();
    });
    await waitFor(() => expect(mem.has("Project/Added")).toBe(true));

    fireEvent.contextMenu(dir, { clientX: 30, clientY: 300 });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Select all" }));
    await waitFor(() => expect(pickedRows().length).toBeGreaterThanOrEqual(3));

    const before = tabCount();
    fireEvent.contextMenu(dir, { clientX: 30, clientY: 300 });
    fireEvent.click(await screen.findByRole("menuitem", { name: "New chat here" }));
    await waitFor(() => expect(tabCount()).toBeGreaterThan(before));
  });

  it("offers the same menu in Home's list and grid, and each works", async () => {
    renderApp();
    await screen.findByTestId("home-view");
    const list = screen.getByTestId("home-view").querySelector(".rd-list") as HTMLElement;
    await homeRow("Project/");

    fireEvent.contextMenu(list, { clientX: 30, clientY: 300 });
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "New chat here",
      "New folder",
      "Select all",
    ]);
    fireEvent.click(screen.getByRole("menuitem", { name: "New folder" }));
    const input = await screen.findByRole("textbox", { name: "Folder name" });
    fireEvent.change(input, { target: { value: "Fresh" } });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
      await tick();
    });
    await waitFor(() => expect(mem.has("Fresh")).toBe(true));

    const listAgain = screen.getByTestId("home-view").querySelector(".rd-list") as HTMLElement;
    fireEvent.contextMenu(listAgain, { clientX: 30, clientY: 300 });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Select all" }));
    await waitFor(() =>
      expect(
        screen.getByTestId("home-view").querySelectorAll('.rd-frow[aria-selected="true"]').length,
      ).toBeGreaterThanOrEqual(2),
    );

    const before = tabCount();
    const listThird = screen.getByTestId("home-view").querySelector(".rd-list") as HTMLElement;
    fireEvent.contextMenu(listThird, { clientX: 30, clientY: 300 });
    fireEvent.click(await screen.findByRole("menuitem", { name: "New chat here" }));
    await waitFor(() => expect(tabCount()).toBeGreaterThan(before));
  });
});

describe("stage 57: the top fade stylesheet", () => {
  it("has section 50's rule in readout.css exactly", () => {
    const css = readFileSync(`${process.cwd()}/src/ui/styles/readout.css`, "utf8");
    const headRule = /(?:^|\n)\.rd-center \.t-chat-head \{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(headRule).toContain("position: relative");
    expect(css).toContain(
      '.rd-center .t-chat-head::after { content: ""; position: absolute; left: 0; right: 0; top: 100%; z-index: 2; height: 20px; pointer-events: none; background: linear-gradient(to bottom, var(--surface), transparent); }',
    );
    expect(css).not.toContain(".t-thread::before");
  });
});
