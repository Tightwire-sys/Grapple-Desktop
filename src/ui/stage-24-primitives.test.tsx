// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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

function makeDeps(): ReplyDeps {
  let next = 0;
  return {
    now: () => NOW,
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
  vi.mocked(getAppInfo).mockResolvedValue({ name: "Grapple", version: "0.1.0" });
  vi.mocked(keyStatus).mockResolvedValue(false);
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
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("stage 24 Part E: Base UI primitives", () => {
  it("opens menus at a point and from ⋯ with role menu and focuses the first item", async () => {
    mem.seedChat("One.grapple.json", "One");
    mem.desktopText = JSON.stringify({
      version: 1,
      pins: [{ path: "Chats", x: 0, y: 0 }, { path: "One.grapple.json", x: 112, y: 0 }],
      boxes: [],
    });
    renderApp();
    await screen.findByTestId("home-view");
    const desktop = screen.getByTestId("files-home");

    fireEvent.contextMenu(desktop, { clientX: 60, clientY: 80 });
    const pointMenu = await screen.findByRole("menu");
    const first = within(pointMenu).getAllByRole("menuitem")[0];
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

    fireEvent.doubleClick(await screen.findByRole("button", { name: "One" }));
    const more = await screen.findByRole("button", { name: /More for One/ });
    fireEvent.click(more);
    const moreMenu = await screen.findByRole("menu");
    expect(document.activeElement).toBe(within(moreMenu).getAllByRole("menuitem")[0]);
  });

  it("opens a submenu with ArrowRight and closes it with ArrowLeft", async () => {
    mem.seedFolder("Project");
    mem.desktopText = JSON.stringify({
      version: 1,
      pins: [
        { path: "Chats", x: 0, y: 0 },
        { path: "Project", x: 112, y: 0 },
      ],
      boxes: [],
    });
    renderApp();
    await screen.findByTestId("home-view");
    const desktop = screen.getByTestId("files-home");
    const pin = await within(desktop).findByRole("button", { name: "Project" });
    fireEvent.contextMenu(pin, { clientX: 40, clientY: 40 });
    const menu = await screen.findByRole("menu");

    const labels = (): string[] =>
      [...menu.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent ?? "");
    expect(labels()[0]).toBe("Open");

    for (let step = 0; step < 3; step += 1) {
      fireEvent.keyDown(document.activeElement as HTMLElement, { key: "ArrowDown" });
    }
    const color = within(menu).getByRole("menuitem", { name: /Color/ });
    color.focus();
    fireEvent.keyDown(color, { key: "ArrowRight" });

    const submenu = await waitFor(() => {
      const menus = screen.getAllByRole("menu");
      const found = menus.find((candidate) => candidate !== menu);
      if (!found) throw new Error("No submenu yet");
      return found;
    });
    expect(within(submenu).getByRole("menuitem", { name: /Blue/ })).toBeTruthy();
    await waitFor(() => expect(submenu.contains(document.activeElement)).toBe(true));
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "ArrowLeft" });
    await waitFor(() => expect(screen.getAllByRole("menu")).toHaveLength(1));
  });

  it("renders the sheet inside the scrim inside the window", async () => {
    renderApp();
    fireEvent.click(screen.getByRole("button", { name: "Profile: Personal" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Settings" }));
    const dialog = await screen.findByRole("dialog", { name: "Settings" });
    const scrim = dialog.closest(".rd-sheet-scrim");
    expect(scrim).toBeTruthy();
    expect(scrim?.closest(".t-window")).toBeTruthy();
    expect(scrim?.querySelector(".rd-sheet")).toBe(dialog);
  });

  it("traps focus in the Settings sheet, closes on Escape, and returns focus to the profile button", async () => {
    renderApp();
    const profile = screen.getByRole("button", { name: "Profile: Personal" });
    fireEvent.click(profile);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Settings" }));
    const dialog = await screen.findByRole("dialog", { name: "Settings" });
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));

    const focusables = [...dialog.querySelectorAll<HTMLElement>("button, input, summary")]
      .filter((element) => !("disabled" in element && (element as HTMLButtonElement).disabled));
    const last = focusables[focusables.length - 1] as HTMLElement;
    last.focus();
    fireEvent.keyDown(last, { key: "Tab" });
    expect(dialog.contains(document.activeElement)).toBe(true);

    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull());
    expect(document.activeElement).toBe(profile);
  });

  it("leaves the pin alone when the confirm dialog is cancelled", async () => {
    mem.seedChat("Plan.grapple.json", "Plan");
    mem.desktopText = JSON.stringify({
      version: 1,
      pins: [
        { path: "Chats", x: 0, y: 0 },
        { path: "Plan.grapple.json", x: 16, y: 16 },
      ],
      boxes: [],
    });
    renderApp();
    await screen.findByTestId("home-view");
    const pin = await within(screen.getByTestId("files-home")).findByRole("button", {
      name: "Plan",
    });
    fireEvent.contextMenu(pin, { clientX: 40, clientY: 40 });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Move to Trash…" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.closest(".t-window")).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Cancel" }).classList.contains("t-btn")).toBe(
      true,
    );
    expect(
      within(dialog).getByRole("button", { name: /Move to Trash/ }).classList.contains("t-btn--primary"),
    ).toBe(true);

    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(mem.has("Plan.grapple.json")).toBe(true);
    expect(within(screen.getByTestId("files-home")).getByRole("button", { name: "Plan" })).toBeTruthy();
  });
});
