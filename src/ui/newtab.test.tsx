// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import App from "./App";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import { GREETINGS } from "../core/words";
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
import { typeInComposer } from "./test-utils/composer";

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
const FIXTURE = `${process.cwd()}/tests/fixtures/chat-v1.grapple.json`;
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

function page(): HTMLElement {
  return screen.getByTestId("new-tab-page");
}

function topTabs() {
  return within(screen.getByRole("tablist", { name: "Tabs" }));
}

function tabCount(): number {
  return topTabs().getAllByRole("tab").length;
}

function openNewTabPage(): void {
  fireEvent.click(screen.getByRole("button", { name: "New tab" }));
}

function day(year: number, month: number, date: number): number {
  return new Date(year, month, date, 12).getTime();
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
  window.localStorage.setItem(
    "grapple.lastModel.v1",
    JSON.stringify({ provider: "anthropic", id: "claude-haiku-5-5" }),
  );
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
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("opening a New tab page", () => {
  it("opens from +", async () => {
    renderApp();

    openNewTabPage();

    expect(topTabs().getByRole("tab", { name: "New tab" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(await screen.findByTestId("new-tab-page")).toBeTruthy();
  });

  it("opens from Cmd+T", async () => {
    renderApp();

    fireEvent.keyDown(window, { key: "t", metaKey: true });

    expect(await screen.findByTestId("new-tab-page")).toBeTruthy();
  });

  it("opens from the tab menu's New tab", async () => {
    renderApp();

    fireEvent.contextMenu(topTabs().getByRole("tab", { name: "Home" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "New tab" }));

    expect(await screen.findByTestId("new-tab-page")).toBeTruthy();
  });

  it("titles the tab exactly New tab, with no glyph", async () => {
    renderApp();

    openNewTabPage();

    const tab = await screen.findByRole("tab", { name: "New tab" });
    expect(tab.querySelector(".rd-tab-title")?.textContent).toBe("New tab");
    expect(tab.querySelector(".tab-new-icon")).toBeNull();
  });

  it("no longer opens a menu from +", async () => {
    renderApp();

    openNewTabPage();

    expect(screen.queryByRole("menu")).toBeNull();
    expect(await screen.findByTestId("new-tab-page")).toBeTruthy();
  });

  it("goes back to the previous tab on Esc", async () => {
    renderApp();
    fireEvent.click(await screen.findByRole("button", { name: "New chat" }));
    const previous = topTabs().getByRole("tab", { name: "New chat" });

    openNewTabPage();
    fireEvent.keyDown(window, { key: "Escape" });

    expect(topTabs().queryByRole("tab", { name: "New tab" })).toBeNull();
    expect(previous.getAttribute("aria-selected")).toBe("true");
  });
});

describe("the New tab page", () => {
  it("shows one of the six greetings with the hook before the text", async () => {
    renderApp();
    openNewTabPage();
    await screen.findByTestId("new-tab-page");

    const greet = page().querySelector(".rd-greet") as HTMLElement;
    expect(GREETINGS).toContain(greet.textContent);
    const hook = greet.querySelector(".rd-greet-hook") as HTMLElement;
    expect(hook).toBeTruthy();
    expect(greet.firstElementChild).toBe(hook);
    expect(greet.querySelector(".rd-cursor, .rd-cast-cursor")).toBeNull();
    expect(page().querySelector(".t-mat")).toBeNull();
    expect(page().querySelector(".t-knot")).toBeNull();
  });

  it("puts Chats first among the tiles", async () => {
    mem.seedFolder("Alpha");
    mem.seedChat("Alpha/One.grapple.json", "One", undefined, 5000);
    renderApp();
    openNewTabPage();

    await within(page()).findByRole("button", { name: /^Chats/ });
    const tiles = [...page().querySelectorAll(".rd-tiles .rd-tile")];
    expect(tiles[0]?.querySelector(".rd-tile-name")?.textContent).toBe("Chats");
    expect(
      [...page().querySelectorAll(".rd-tiles .rd-tile-name")].map((node) => node.textContent)[0],
    ).toBe("Chats");
  });

  it("picking a tile changes the target line, and picking it again clears it", async () => {
    mem.seedFolder("Thesis");
    mem.seedChat("Thesis/One.grapple.json", "One", undefined, 5000);
    renderApp();
    openNewTabPage();
    await screen.findByTestId("new-tab-page");

    expect(page().querySelector(".rd-goes")?.textContent).toBe(
      "New chat goes to ~/Chats/ (the default)",
    );

    const tile = await within(page()).findByRole("button", { name: /Thesis/ });
    fireEvent.click(tile);

    expect(tile.getAttribute("aria-pressed")).toBe("true");
    expect(page().querySelector(".rd-goes")?.textContent).toBe("New chat goes to ~/Thesis/");

    fireEvent.click(tile);

    expect(tile.getAttribute("aria-pressed")).toBe("false");
    expect(page().querySelector(".rd-goes")?.textContent).toBe(
      "New chat goes to ~/Chats/ (the default)",
    );
  });

  it("Throw makes the chat in the picked folder, and the tab becomes it", async () => {
    mem.seedFolder("Thesis");
    mem.seedChat("Thesis/Seed.grapple.json", "Seed", undefined, 5000);
    renderApp();
    openNewTabPage();
    await screen.findByTestId("new-tab-page");
    const before = tabCount();

    fireEvent.click(await within(page()).findByRole("button", { name: /Thesis/ }));
    typeInComposer("Hello");
    await act(async () => {
      fireEvent.click(within(page()).getByRole("button", { name: "Throw" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(topTabs().queryByRole("tab", { name: "New tab" })).toBeNull();
    const tab = await topTabs().findByRole("tab", { name: "Hello" });
    expect(tab.getAttribute("aria-selected")).toBe("true");
    expect(within(tab).getByText("Thesis")).toBeTruthy();
    expect(tabCount()).toBe(before);
    await waitFor(() => expect(mem.has("Thesis/Hello.grapple.json")).toBe(true));
  });

  it("lists recent chats newest first, every row tagged with its folder", async () => {
    mem.seedFolder("Alpha");
    mem.seedFolder("Beta");
    mem.seedFile("Root one.grapple.json", readFileSync(FIXTURE, "utf8"), day(2026, 11, 1));
    mem.seedChat("Alpha/One.grapple.json", "One", undefined, day(2026, 11, 2) + 1000);
    mem.seedChat("Alpha/Two.grapple.json", "Two", undefined, day(2026, 11, 2) + 2000);
    mem.seedChat("Beta/Three.grapple.json", "Three", undefined, day(2026, 11, 2) + 3000);
    renderApp();

    openNewTabPage();
    const rows = await within(page()).findAllByTestId("recent-chat");

    expect(rows.length).toBeGreaterThanOrEqual(4);
    expect(rows[0]?.getAttribute("data-name")).toBe("Three");
    for (const row of rows) {
      const tag = row.querySelector(".rd-row-tag")?.textContent ?? "";
      expect(tag.startsWith("~/")).toBe(false);
    }
  });

  it("opens a recent chat with the switch-if-open rule, and Cmd-click in a new tab", async () => {
    mem.seedFolder("Alpha");
    mem.seedFile("Alpha/Note.grapple.json", readFileSync(FIXTURE, "utf8"), day(2026, 11, 2));
    renderApp();

    openNewTabPage();
    fireEvent.click(await within(page()).findByTestId("recent-chat"));
    expect(await topTabs().findByRole("tab", { name: "Friday launch intro" })).toBeTruthy();

    openNewTabPage();
    const before = tabCount();
    fireEvent.click(await within(page()).findByTestId("recent-chat"));

    expect(topTabs().queryByRole("tab", { name: "New tab" })).toBeNull();
    expect(topTabs().getAllByRole("tab", { name: "Friday launch intro" })).toHaveLength(1);
    expect(tabCount()).toBe(before - 1);

    openNewTabPage();
    fireEvent.click(await within(page()).findByTestId("recent-chat"), { metaKey: true });
    await waitFor(() =>
      expect(topTabs().getAllByRole("tab", { name: "Friday launch intro" })).toHaveLength(1),
    );
  });

  it("suppresses the native menu on empty space and shows none", async () => {
    renderApp();
    openNewTabPage();

    const notPrevented = fireEvent.contextMenu(page());

    expect(notPrevented).toBe(false);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("gives recent rows the shared menu, and Reveal in Home works", async () => {
    mem.seedFolder("Alpha");
    mem.seedChat("Alpha/Note.grapple.json", "Note", undefined, day(2026, 11, 2));
    renderApp();
    openNewTabPage();

    const row = await within(page()).findByTestId("recent-chat");
    fireEvent.contextMenu(row);
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "Open",
      "Open in new tab",
      "Reveal in Home",
      "Rename",
      "Export…⇧⌘E",
      "Move to Trash",
    ]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Reveal in Home" }));

    expect(topTabs().getByRole("tab", { name: "Home" }).getAttribute("aria-selected")).toBe("true");
    expect(
      await within(screen.getByLabelText("Path")).findByRole("button", { name: "Alpha" }),
    ).toBeTruthy();
  });
});

describe("the Readout tabs", () => {
  it("are capped at 250px and the active one uses the sliding pill in the softer look", () => {
    const css = readFileSync(`${process.cwd()}/src/ui/styles/readout.css`, "utf8");
    const tabRule = /(?:^|\n)\.rd-tab \{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(tabRule).toContain("max-width: 220px");
    expect(css).toContain(".rd-tab-pill { position: absolute; top: 0; height: 32px;");
    expect(css).toContain('.rd-home[aria-selected="true"] { margin: 0; color: var(--text); background: none; }');
    expect(css).toContain('.rd-tab[aria-selected="true"] { margin: 0; color: var(--text); background: none; }');
    expect(css).not.toMatch(
      /\*,\s*\*::before,\s*\*::after\s*\{\s*border-radius:\s*0\s*!important/,
    );
  });
});

describe("stage 63: the copied look for Home and the New tab", () => {
  it("has section 56 in readout.css and the chain tokens in both themes", () => {
    const readout = readFileSync(`${process.cwd()}/src/ui/styles/readout.css`, "utf8");
    expect(readout).toContain(".rd-chain { position: absolute; inset: 0;");
    const tokens = readFileSync(`${process.cwd()}/src/ui/styles/tokens.css`, "utf8");
    for (const name of ["chain", "chain-hi", "accent-bright"]) {
      expect(tokens).toContain(`--theme-light-${name}:`);
      expect(tokens).toContain(`--theme-dark-${name}:`);
      expect(tokens).toContain(`--${name}: var(--theme-light-${name})`);
      expect(
        (tokens.match(new RegExp(`--${name}: var\\(--theme-dark-${name}\\)`, "g")) ?? []).length,
      ).toBeGreaterThanOrEqual(2);
    }
  });

  it("keeps the hook before the text during and after the cast, with no cursor and the same name", async () => {
    renderApp();
    openNewTabPage();
    await screen.findByTestId("new-tab-page");
    const greet = page().querySelector(".rd-greet") as HTMLElement;
    const greeting = greet.getAttribute("aria-label") ?? "";
    expect(GREETINGS).toContain(greeting);
    const hook = greet.querySelector(".rd-greet-hook") as HTMLElement;
    expect(hook).toBeTruthy();
    expect(greet.firstElementChild).toBe(hook);
    expect(greet.querySelector(".rd-cast-text")).toBeTruthy();
    expect(greet.querySelector(".rd-cursor")).toBeNull();

    typeInComposer("Hi");
    await waitFor(() => expect(greet.querySelector(".rd-cast-text")).toBeNull());
    expect(greet.firstElementChild).toBe(hook);
    expect(greet.querySelector(".rd-cursor")).toBeNull();
    expect(greet.getAttribute("aria-label")).toBe(greeting);
    expect(greet.textContent).toBe(greeting);
  });

  it("rings the tile a new chat will go to, starting and ending on the Chats tile", async () => {
    mem.seedFolder("Thesis");
    mem.seedChat("Thesis/One.grapple.json", "One", undefined, 5000);
    renderApp();
    openNewTabPage();
    await screen.findByTestId("new-tab-page");

    const chats = await within(page()).findByRole("button", { name: /^Chats/ });
    const thesis = await within(page()).findByRole("button", { name: /^Thesis/ });
    const targets = () => [...page().querySelectorAll('.rd-tile[data-target="true"]')];
    expect(targets()).toEqual([chats]);
    expect(chats.querySelector(".rd-tile-count")?.textContent).toBe("Default");

    fireEvent.click(thesis);
    expect(targets()).toEqual([thesis]);
    fireEvent.click(thesis);
    expect(targets()).toEqual([chats]);
  });

  it("gives New tab recent rows a chat icon, short tags, and leaves the left list without the icon", async () => {
    mem.seedFolder("Alpha");
    mem.seedChat("Alpha/One.grapple.json", "One", undefined, day(2026, 11, 2));
    renderApp();
    openNewTabPage();
    const row = await within(page()).findByTestId("recent-chat");
    expect(row.firstElementChild?.classList.contains("rd-row-ico")).toBe(true);
    expect(row.querySelector(".rd-row-ico svg")).toBeTruthy();
    expect(row.querySelector(".rd-row-tag")?.textContent).toBe("Alpha");

    fireEvent.click(row);
    await waitFor(() => {
      const leftRecent = document.querySelector(".rd-left .rd-recent");
      expect(leftRecent).toBeTruthy();
      expect(leftRecent?.querySelector(".rd-row-ico")).toBeNull();
    });
  });
});
