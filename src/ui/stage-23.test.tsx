// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import App from "./App";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import { firstProfile, serializeProfiles } from "../core/profiles";
import { getAppInfo } from "../ipc/app";
import { deleteKey, keyStatus } from "../ipc/keys";
import { cancelSend } from "../ipc/send";
import {
  libraryCreateFolder,
  libraryList,
  libraryRead,
  libraryRename,
  libraryRoot,
  libraryTrash,
  libraryTrashList,
  libraryUntrash,
  libraryWrite,
  libraryDesktopRead,
  libraryDesktopWrite,
  profilesRead,
  settingsRead,
  settingsWrite,
} from "../ipc/library";
import type { Entry } from "../ipc/library";
import { flushPrefs, resetPrefsForTests } from "./prefs";
import { typeInComposer, pressInComposer } from "./test-utils/composer";
import { parseCssRules } from "./test-utils/css";
import { streamingAnthropicSend, TEST_LAST_MODEL, TEST_REPLY } from "./test-utils/fake-anthropic";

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
  libraryTrashList: vi.fn().mockResolvedValue([]),
  libraryTrashRestore: vi.fn(),
  libraryTrashDelete: vi.fn(),
  libraryTrashEmpty: vi.fn(),
  libraryTrashPurge: vi.fn().mockResolvedValue(0),
  libraryLayoutRead: vi.fn().mockResolvedValue(""),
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

interface MemoryNode {
  kind: "folder" | "file";
  text: string;
  modified: number;
}

let nodes: Map<string, MemoryNode>;
let settingsStore = "";

function fixtureWithTitle(title: string): string {
  const chat = JSON.parse(readFileSync(FIXTURE, "utf8")) as { title: string };
  chat.title = title;
  return JSON.stringify(chat);
}

function seedFolder(path: string): void {
  nodes.set(path, { kind: "folder", text: "", modified: 1000 });
}

function seedChat(path: string, title: string, modified = 2000): void {
  nodes.set(path, { kind: "file", text: fixtureWithTitle(title), modified });
}

function seedEmptyChat(path: string, title: string, modified = 2000): void {
  const chat = JSON.parse(fixtureWithTitle(title)) as {
    head: string | null;
    messages: unknown[];
    receipts: Record<string, unknown>;
  };
  chat.head = null;
  chat.messages = [];
  chat.receipts = {};
  nodes.set(path, { kind: "file", text: JSON.stringify(chat), modified });
}

function parentOf(path: string): string {
  const index = path.lastIndexOf("/");
  return index === -1 ? "" : path.slice(0, index);
}

function listEntries(dir: string): Entry[] {
  const node = nodes.get(dir);
  if (!node || node.kind !== "folder") throw { kind: "internal", message: "No such folder." };
  const prefix = dir.length > 0 ? `${dir}/` : "";
  const out: Entry[] = [];
  for (const [path, item] of nodes) {
    if (path === "" || !path.startsWith(prefix)) continue;
    const rest = path.slice(prefix.length);
    if (rest.length === 0 || rest.includes("/")) continue;
    const kind =
      item.kind === "folder"
        ? "folder"
        : rest === "about.md"
          ? "about"
          : rest.endsWith(".grapple.json")
            ? "chat"
            : "other";
    out.push({ name: rest, kind, modified: item.modified });
  }
  return out.sort((left, right) => left.name.localeCompare(right.name));
}

function writeNode(path: string, contents: string): void {
  const parent = nodes.get(parentOf(path));
  if (!parent || parent.kind !== "folder") throw { kind: "internal", message: "No such folder." };
  nodes.set(path, { kind: "file", text: contents, modified: 9000 });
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
  const active = panels.find((panel) => panel.closest(".tab-panel")?.hasAttribute("hidden") === false);
  if (!active) throw new Error("No active workspace.");
  return active;
}

function tabNames(): string[] {
  return topTabs()
    .getAllByRole("tab")
    .map((tab) => tab.getAttribute("aria-label") ?? "");
}

async function openFromHome(name: string): Promise<void> {
  fireEvent.click(screen.getByRole("tab", { name: "Home" }));
  const home = screen.getByTestId("home-view");
  const row = await waitFor(() => {
    const found = [...home.querySelectorAll(".rd-frow")].find((candidate) => {
      const label = candidate.querySelector(".rd-frow-name > span:last-child")?.textContent;
      return label === name || label === `${name}/`;
    });
    if (!found) throw new Error(`No file row ${name}`);
    return found;
  });
  fireEvent.doubleClick(row);
}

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

beforeEach(() => {
  window.localStorage.clear();
  window.localStorage.setItem("grapple.lastModel.v1", TEST_LAST_MODEL);
  document.documentElement.removeAttribute("data-theme");
  nodes = new Map([["", { kind: "folder", text: "", modified: 0 }]]);
  vi.mocked(getAppInfo).mockResolvedValue({ name: "Grapple", version: "0.1.0" });
  vi.mocked(keyStatus).mockImplementation(async (provider: string) => provider === "anthropic");
  vi.mocked(deleteKey).mockResolvedValue(undefined);
  vi.mocked(cancelSend).mockResolvedValue(undefined);
  vi.mocked(libraryRoot).mockResolvedValue("/Users/test/Documents/Grapple");
  vi.mocked(libraryRead).mockImplementation(async (path) => {
    const node = nodes.get(path);
    if (!node || node.kind !== "file") throw { kind: "internal", message: "No such file." };
    return node.text;
  });
  vi.mocked(libraryWrite).mockImplementation(async (path, contents) => writeNode(path, contents));
  vi.mocked(libraryCreateFolder).mockImplementation(async (path) => seedFolder(path));
  vi.mocked(libraryRename).mockImplementation(async (from, to) => {
    const node = nodes.get(from);
    if (!node) throw { kind: "internal", message: "No such item." };
    nodes.delete(from);
    nodes.set(to, { ...node, modified: 5000 });
  });
  vi.mocked(libraryTrash).mockResolvedValue("trashed");
  vi.mocked(libraryUntrash).mockResolvedValue(undefined);
  vi.mocked(libraryTrashList).mockResolvedValue([]);
  vi.mocked(libraryList).mockImplementation(async (dir) => listEntries(dir));
  vi.mocked(libraryDesktopRead).mockResolvedValue(
    JSON.stringify({ version: 1, pins: [], boxes: [] }),
  );
  vi.mocked(libraryDesktopWrite).mockResolvedValue(undefined);
  settingsStore = "";
  vi.mocked(profilesRead).mockResolvedValue("");
  vi.mocked(settingsRead).mockImplementation(async () => settingsStore);
  vi.mocked(settingsWrite).mockImplementation(async (contents) => {
    settingsStore = contents;
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("the top row", () => {
  it("is a tab named Home, and the active tab says so", () => {
    renderApp();
    const home = topTabs().getByRole("tab", { name: "Home" });
    expect(home.getAttribute("aria-selected")).toBe("true");
    expect(home.querySelector(".rd-home-art svg")?.getAttribute("viewBox")).toBe("0 3 16 12");
  });

  it("shows a chat's title and its project label", async () => {
    seedFolder("Alpha");
    seedChat("Alpha/One.grapple.json", "One");
    renderApp();
    await openFromHome("Alpha");

    const home = screen.getByTestId("home-view");
    const oneRow = await waitFor(() => {
      const found = [...home.querySelectorAll(".rd-frow")].find(
        (candidate) =>
          candidate.querySelector(".rd-frow-name > span:last-child")?.textContent === "One",
      );
      if (!found) throw new Error("No One row");
      return found;
    });
    fireEvent.doubleClick(oneRow);

    const tab = await topTabs().findByRole("tab", { name: "One" });
    expect(within(tab).getByText("Alpha")).toBeTruthy();
    expect(tab.getAttribute("aria-selected")).toBe("true");
  });

  it("moves with Cmd+1, Cmd+2, Cmd+W and Cmd+Shift+]", async () => {
    seedFileChats();
    renderApp();
    await openFromHome("One");
    await openFromHome("Two");

    expect(tabNames()).toEqual(["Home", "Two", "One"]);

    fireEvent.keyDown(window, { key: "1", metaKey: true });
    expect(topTabs().getByRole("tab", { name: "Home" }).getAttribute("aria-selected")).toBe(
      "true",
    );

    fireEvent.keyDown(window, { key: "2", metaKey: true });
    expect(topTabs().getByRole("tab", { name: "Two" }).getAttribute("aria-selected")).toBe("true");

    fireEvent.keyDown(window, { key: "}", metaKey: true, shiftKey: true });
    expect(topTabs().getByRole("tab", { name: "One" }).getAttribute("aria-selected")).toBe("true");

    fireEvent.keyDown(window, { key: "w", metaKey: true });
    expect(topTabs().queryByRole("tab", { name: "One" })).toBeNull();
    expect(topTabs().getByRole("tab", { name: "Two" }).getAttribute("aria-selected")).toBe("true");
  });

  it("reorders a dragged tab past its neighbor", async () => {
    seedFileChats();
    renderApp();
    await openFromHome("One");
    await openFromHome("Two");
    const one = topTabs().getByRole("tab", { name: "One" });

    fireEvent.pointerDown(one, { button: 0, clientX: 10, pointerId: 1 });
    fireEvent.pointerMove(one, { clientX: 110, pointerId: 1 });
    fireEvent.pointerUp(one, { clientX: 110, pointerId: 1 });

    expect(tabNames()).toEqual(["Home", "Two", "One"]);
  });

  it("gives a chat tab the five close and reveal items plus a separator", async () => {
    seedChat("One.grapple.json", "One");
    renderApp();
    await openFromHome("One");
    fireEvent.contextMenu(topTabs().getByRole("tab", { name: "One" }));

    const labels = screen.queryAllByRole("menuitem").map((item) => item.textContent ?? "");
    expect(labels).toEqual([
      "Close",
      "Close others",
      "Close tabs to the right",
      "Reveal in Home",
      "Rename",
      "Export…⇧⌘E",
    ]);
    expect(document.querySelectorAll(".context-menu hr")).toHaveLength(1);
  });
});

function seedFileChats(): void {
  seedChat("One.grapple.json", "One");
  seedChat("Two.grapple.json", "Two");
}

describe("opening chats", () => {
  it("opens from Home in a new tab, then replaces the active chat", async () => {
    seedFileChats();
    renderApp();

    await openFromHome("One");
    expect(tabNames()).toEqual(["Home", "One"]);

    fireEvent.click(await within(activeWorkspace().querySelector(".rd-dir") as HTMLElement).findByText("Two"));
    expect(tabNames()).toEqual(["Home", "Two"]);
  });

  it("picks on a Cmd-click without opening, and a middle click opens in a new tab", async () => {
    seedFileChats();
    renderApp();
    await openFromHome("One");
    const twoRow = (await within(activeWorkspace().querySelector(".rd-dir") as HTMLElement)
      .findByText("Two")).closest(".rd-row") as HTMLElement;

    fireEvent.click(twoRow, { metaKey: true });
    expect(tabNames()).toEqual(["Home", "One"]);
    await waitFor(() => expect(twoRow.getAttribute("data-picked")).toBe(""));

    fireEvent(twoRow, new MouseEvent("auxclick", { bubbles: true, button: 1 }));
    await waitFor(() => expect(tabNames()).toEqual(["Home", "One", "Two"]));
  });

  it("switches to a chat that is already open", async () => {
    seedFileChats();
    renderApp();
    await openFromHome("One");
    await openFromHome("Two");

    fireEvent.click(await within(activeWorkspace().querySelector(".rd-dir") as HTMLElement).findByText("One"));

    expect(tabNames()).toEqual(["Home", "Two", "One"]);
    expect(topTabs().getByRole("tab", { name: "One" }).getAttribute("aria-selected")).toBe("true");
  });

  it("opens a new tab while the active reply streams, and keeps it streaming", async () => {
    const gate = gatedSleep();
    seedFileChats();
    seedFolder("Chats");
    seedChat("Chats/Two.grapple.json", "Two");
    renderApp(makeDeps({ sleep: gate.sleep }));
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    typeInComposer("Hello demo");
    await act(async () => {
      pressInComposer("Enter");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(await screen.findByText("Grappling Claude Opus 5.5…")).toBeTruthy();

    fireEvent.click(await within(activeWorkspace().querySelector(".rd-dir") as HTMLElement).findByText("Two"));
    expect(tabNames()).toEqual(["Home", "Hello demo", "Two"]);

    await act(async () => {
      gate.auto();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(await screen.findByText(TEST_REPLY)).toBeTruthy();
  });
});

describe("the receipt pane", () => {
  it("shows the active chat's own receipt and empty state", async () => {
    seedChat("One.grapple.json", "One");
    seedEmptyChat("Empty.grapple.json", "Empty");
    renderApp();
    await openFromHome("One");
    await openFromHome("Empty");

    expect(
      within(activeWorkspace()).getByText("Select a reply to see exactly what was sent."),
    ).toBeTruthy();

    fireEvent.click(topTabs().getByRole("tab", { name: "One" }));
    expect(within(within(activeWorkspace()).getByTestId("receipt-panel")).getByText("claude-haiku-5-5")).toBeTruthy();
  });
});

describe("restoring tabs", () => {
  function restartAsPersonal(): void {
    resetPrefsForTests();
    vi.mocked(profilesRead).mockResolvedValue(
      serializeProfiles(firstProfile("/Users/test/Documents/Grapple")),
    );
  }

  it("brings back the tabs, their order and the active one", async () => {
    seedFileChats();
    const first = renderApp();
    await openFromHome("One");
    await openFromHome("Two");
    await flushPrefs();
    expect(settingsStore).toContain("Two.grapple.json");
    first.unmount();
    restartAsPersonal();

    renderApp();

    await screen.findByRole("tab", { name: "Two" });
    expect(tabNames()).toEqual(["Home", "Two", "One"]);
    expect(topTabs().getByRole("tab", { name: "Two" }).getAttribute("aria-selected")).toBe("true");
  });

  it("drops a tab whose chat file is gone", async () => {
    seedFileChats();
    const first = renderApp();
    await openFromHome("One");
    await openFromHome("Two");
    await flushPrefs();
    expect(settingsStore).toContain("Two.grapple.json");
    first.unmount();
    nodes.delete("Two.grapple.json");
    restartAsPersonal();

    renderApp();

    await screen.findByRole("tab", { name: "One" });
    await waitFor(() => expect(screen.queryByRole("tab", { name: "Two" })).toBeNull());
  });
});

describe("the right pane", () => {
  it("collapses to the rail with the » button and reopens from it", async () => {
    seedChat("One.grapple.json", "One");
    renderApp();
    await openFromHome("One");

    fireEvent.click(screen.getByRole("button", { name: "Hide receipt" }));
    expect(screen.queryByRole("button", { name: "Hide receipt" })).toBeNull();
    expect(screen.getByRole("button", { name: "Show receipt" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Show receipt" }));
    expect(screen.getByRole("button", { name: "Hide receipt" })).toBeTruthy();
  });

  it("collapses with Option+Cmd+R and keeps the rail after a remount", async () => {
    seedChat("One.grapple.json", "One");
    const first = renderApp();
    await openFromHome("One");
    fireEvent.keyDown(window, { key: "r", metaKey: true, altKey: true });
    await flushPrefs();
    const saved = JSON.parse(settingsStore) as { values: Record<string, string> };
    expect(saved.values["grapple.panes.v1"]).toContain('"open":false');
    first.unmount();
    resetPrefsForTests();
    vi.mocked(profilesRead).mockResolvedValue(
      serializeProfiles(firstProfile("/Users/test/Documents/Grapple")),
    );

    renderApp();

    expect(await screen.findByRole("button", { name: "Show receipt" })).toBeTruthy();
  });
});

describe("the profile button", () => {
  it("opens Settings from the profile menu and returns focus to the avatar when it closes", async () => {
    renderApp();
    const profile = screen.getByRole("button", { name: "Profile: Personal" });
    fireEvent.click(profile);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Settings" }));

    expect(await screen.findByRole("dialog", { name: "Settings" })).toBeTruthy();
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull());
    expect(document.activeElement).toBe(profile);
  });

  it("opens Settings with Cmd+,", async () => {
    renderApp();
    fireEvent.keyDown(window, { key: ",", metaKey: true });
    expect(await screen.findByRole("dialog", { name: "Settings" })).toBeTruthy();
  });
});

describe("appearance", () => {
  it("starts in dark when nothing is stored", () => {
    renderApp();
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  });
});

describe("the Readout CSS", () => {
  it("keeps readout.css byte-identical and uses the softer shape tokens", () => {
    expect(readFileSync(`${process.cwd()}/src/ui/styles/readout.css`, "utf8")).toBe(
      readFileSync(`${process.cwd()}/docs/prototypes/readout/readout.css`, "utf8"),
    );
    const tokens = readFileSync(`${process.cwd()}/src/ui/styles/tokens.css`, "utf8");
    expect(tokens).toContain("--notch: 2px");
    expect(tokens).toMatch(/--radius-sm\s*:\s*10px\s*;/);
    expect(tokens).toMatch(/--radius-xl\s*:\s*20px\s*;/);
    expect(tokens).toMatch(/--px-corner\s*:\s*none\s*;/);
  });

  it("locks the window so scrollIntoView never moves it", () => {
    const rules = parseCssRules(
      readFileSync(`${process.cwd()}/src/ui/styles/readout.css`, "utf8"),
    );
    for (const selector of ["html", "body", "#root"]) {
      const rule = rules.find((item) => item.selector.trim() === selector);
      expect(rule, selector).toBeTruthy();
      const props = Object.fromEntries(
        (rule?.declarations ?? []).map((declaration) => [
          declaration.property,
          declaration.value,
        ]),
      );
      expect(props.overflow, selector).toBe("hidden");
      expect(props["overscroll-behavior"], selector).toBe("none");
    }

    const target = document.createElement("div");
    document.body.appendChild(target);
    target.scrollIntoView({ block: "nearest" });
    expect((document.scrollingElement ?? document.documentElement).scrollTop).toBe(0);
    target.remove();
  });
});
