// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import App from "./App";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import { formatCents } from "../core/cost";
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

function openSettingsFromMenu(): void {
  fireEvent.click(screen.getByRole("button", { name: "Profile: Personal" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Settings" }));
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

async function openHomeChat(name: string, folder?: string): Promise<void> {
  await screen.findByTestId("home-view");
  if (folder) {
    await act(async () => {
      fireEvent.doubleClick(await homeRow(`${folder}/`));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
  const row = await homeRow(name);
  await act(async () => {
    fireEvent.doubleClick(row);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  window.localStorage.clear();
  window.localStorage.setItem("grapple.lastModel.v1", TEST_LAST_MODEL);
  clearChatFactsCache();
  mem = new MemoryLibrary();
  mem.seedFolder("Chats");
  mem.seedFolder("Alpha");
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

describe("stage 26 Part A: the prompt caret", () => {
  it("focuses the chat field when its tab becomes active", async () => {
    renderApp();
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    await waitFor(() => {
      const panel = document.querySelector(".tab-panel:not([hidden])");
      expect(panel?.querySelector(".t-composer-input")).toBe(document.activeElement);
    });
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    await screen.findByTestId("new-tab-page");
    fireEvent.click(screen.getByRole("tab", { name: "New chat" }));
    await waitFor(() => {
      const panel = document.querySelector(".tab-panel:not([hidden])");
      expect(panel?.querySelector(".t-composer-input")).toBe(document.activeElement);
    });
  });

  it("does not remount the editor when focus reveals the formatting row", () => {
    renderApp();
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    const panel = document.querySelector(".tab-panel:not([hidden])") as HTMLElement;
    const input = panel.querySelector(".t-composer-input") as HTMLElement;
    fireEvent.blur(input);
    expect(within(panel).queryByRole("button", { name: "Bold" })).toBeNull();
    fireEvent.focus(input);
    expect(within(panel).getByRole("button", { name: "Bold" })).toBeTruthy();
    expect(panel.querySelector(".t-composer-input")).toBe(input);
  });
});

describe("stage 26 Part A: free replies and the totals", () => {
  it("shows the paid amount after a free model and a paid one", async () => {
    const file = {
      grapple: 1,
      id: "chat-free-paid",
      title: "Free paid",
      createdAt: "2026-12-01T09:00:00.000Z",
      updatedAt: "2026-12-01T10:00:00.000Z",
      model: { provider: "demo", id: "grapple-demo" },
      head: "m4",
      messages: [
        { id: "m1", parentId: null, role: "user", text: "hi", createdAt: "2026-12-01T09:00:00.000Z" },
        {
          id: "m2",
          parentId: "m1",
          role: "assistant",
          text: "hello",
          createdAt: "2026-12-01T09:00:01.000Z",
          receiptId: "r-free",
        },
        { id: "m3", parentId: "m2", role: "user", text: "again", createdAt: "2026-12-01T09:00:02.000Z" },
        {
          id: "m4",
          parentId: "m3",
          role: "assistant",
          text: "paid",
          createdAt: "2026-12-01T09:00:03.000Z",
          receiptId: "r-paid",
        },
      ],
      receipts: {
        "r-free": {
          id: "r-free",
          provider: "demo",
          model: "grapple-demo",
          startedAt: "2026-12-01T09:00:00.500Z",
          finishedAt: "2026-12-01T09:00:01.000Z",
          request: { url: "demo://grapple/v1/messages", headers: {}, body: "{}" },
          response: {},
        },
        "r-paid": {
          id: "r-paid",
          provider: "openrouter",
          model: "acme/paid",
          startedAt: "2026-12-01T09:00:02.500Z",
          finishedAt: "2026-12-01T09:00:03.000Z",
          request: { url: "https://openrouter.ai/api/v1/chat/completions", headers: {}, body: "{}" },
          response: {},
          cost: { actualCents: 0.42, priceFileDate: "openrouter" },
        },
      },
    };
    mem.seedFile("Free paid.grapple.json", JSON.stringify(file));
    renderApp();
    await openHomeChat("Free paid");
    await screen.findByTestId("receipt-panel");
    await waitFor(() =>
      expect(screen.getByTestId("cost-amount").textContent).toBe(formatCents(0.42)),
    );
    expect(document.querySelector(".rd-strip-cell--cost")).toBeNull();
  });

  it("keeps the unknown marker when a reply's cost is unknown", async () => {
    const file = {
      grapple: 1,
      id: "chat-unknown",
      title: "Unknown",
      createdAt: "2026-12-01T09:00:00.000Z",
      updatedAt: "2026-12-01T10:00:00.000Z",
      model: { provider: "openrouter", id: "acme/paid" },
      head: "m2",
      messages: [
        { id: "m1", parentId: null, role: "user", text: "hi", createdAt: "2026-12-01T09:00:00.000Z" },
        {
          id: "m2",
          parentId: "m1",
          role: "assistant",
          text: "hello",
          createdAt: "2026-12-01T09:00:01.000Z",
          receiptId: "r-unknown",
        },
      ],
      receipts: {
        "r-unknown": {
          id: "r-unknown",
          provider: "openrouter",
          model: "acme/paid",
          startedAt: "2026-12-01T09:00:00.500Z",
          finishedAt: "2026-12-01T09:00:01.000Z",
          request: { url: "https://openrouter.ai/api/v1/chat/completions", headers: {}, body: "{}" },
          response: {},
        },
      },
    };
    mem.seedFile("Unknown.grapple.json", JSON.stringify(file));
    renderApp();
    await openHomeChat("Unknown");
    await screen.findByTestId("receipt-panel");
    await waitFor(() =>
      expect(document.querySelector(".rd-ledger-v")?.textContent).toBe("?"),
    );
    expect(screen.getByTestId("cost-amount").textContent).toBe("Unknown");
    expect(document.querySelector(".rd-strip-cell--cost")).toBeNull();
  });
});

describe("stage 26 Part A: the Readout details", () => {
  it("always shows the tab close control in the copied CSS", () => {
    const css = readFileSync(`${process.cwd()}/src/ui/styles/readout.css`, "utf8");
    const closeRule = /\.rd-tab-close\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(closeRule).not.toContain("visibility: hidden");
    expect(css).toContain('.rd-tab[aria-selected="true"] .rd-tab-close { color: var(--text-faint); }');
    expect(css).toContain(".rd-tab:hover .rd-tab-close { color: var(--text-faint); }");
  });

  it("puts your messages on the right and keeps copying and selecting", async () => {
    const css = readFileSync(`${process.cwd()}/src/ui/styles/readout.css`, "utf8");
    expect(css).toContain(".rd-msg--you { display: flex; flex-direction: column; align-items: flex-end; align-self: stretch; max-width: none; margin: 10px 0 24px; }");
    const bodyRule = /(?:^|\n)\.rd-msg--you \.rd-msg-body \{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(bodyRule).toContain("max-width: 78%");
    expect(bodyRule).toContain("border: 0");
    expect(bodyRule).toContain("background: var(--user)");
    mem.seedChat("One.grapple.json", "One");
    renderApp();
    await openHomeChat("One");
    const you = await screen.findByTestId("user-message");
    expect(you.classList.contains("rd-msg--you")).toBe(true);
    expect(you.querySelector(".rd-msg-body")?.textContent).toContain("Question 1");
    const reply = await screen.findByTestId("assistant-message");
    fireEvent.contextMenu(you);
    expect(await screen.findByRole("menuitem", { name: "Copy text" })).toBeTruthy();
    fireEvent.click(reply);
    await waitFor(() => expect(reply.getAttribute("aria-current")).toBe("true"));
  });

  it("paints the chosen wallpaper behind the New tab page", async () => {
    renderApp();
    await screen.findByTestId("home-view");
    expect(document.querySelector(".rd-newtab .t-wallpaper")).toBeNull();
    openSettingsFromMenu();
    const dialog = await screen.findByRole("dialog", { name: "Settings" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Appearance" }));
    fireEvent.click(screen.getByRole("button", { name: "Topo" }));
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    const page = await screen.findByTestId("new-tab-page");
    await waitFor(() => expect(page.querySelector(".t-wallpaper")).toBeTruthy());
    expect(page.style.backgroundImage).toBe("none");
    expect(page.querySelectorAll(".t-wallpaper")).toHaveLength(1);
  });
});

describe("stage 26 Part A: navigation facts", () => {
  it("shows working, then done on a hidden chat's rows, and clears it when opened", async () => {
    const gate = gatedSleep();
    mem.seedChat("Alpha/One.grapple.json", "One", undefined, 6000, { provider: "anthropic", id: "claude-opus-5-5" });
    mem.seedChat("Alpha/Two.grapple.json", "Two", undefined, 5000, { provider: "anthropic", id: "claude-opus-5-5" });
    renderApp(makeDeps({ sleep: gate.sleep }));
    await openHomeChat("One", "Alpha");
    await screen.findByRole("button", { name: /Claude Opus 5\.5/ });
    typeInComposer("Long reply");
    await act(async () => {
      pressInComposer("Enter");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    // Open Two while One is streaming (the busy tab gets a new tab).
    const twoRow = [...screen.getByTestId("workspace").querySelectorAll(".rd-dir .rd-row")].find(
      (row) => row.querySelector(".rd-row-name")?.textContent === "Two",
    ) as HTMLElement;
    await act(async () => {
      fireEvent.click(twoRow);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const activeTree = () =>
      screen
        .getAllByTestId("workspace")
        .find((panel) => panel.closest(".tab-panel")?.hasAttribute("hidden") === false) as HTMLElement;
    const rowIn = (panel: HTMLElement, name: string): HTMLElement => {
      const found = [...panel.querySelectorAll(".rd-dir .rd-row")].find(
        (row) => row.querySelector(".rd-row-name")?.textContent === name,
      );
      if (!found) throw new Error(`tree row ${name}`);
      return found as HTMLElement;
    };
    await waitFor(() => {
      const row = rowIn(activeTree(), "One");
      expect(row.querySelector(".rd-row-state--working")?.getAttribute("aria-label")).toBe(
        "Replying",
      );
    });
    expect(rowIn(activeTree(), "One").querySelector(".rd-row-meta")).toBeNull();

    const recent = activeTree().querySelector(".rd-recent") as HTMLElement;
    await waitFor(() => {
      const row = [...recent.querySelectorAll('[data-testid="recent-chat"]')].find(
        (item) => item.getAttribute("data-name") === "One",
      );
      expect(row?.querySelector(".rd-row-state--working")).toBeTruthy();
    });

    await act(async () => {
      gate.auto();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => {
      const row = rowIn(activeTree(), "One");
      expect(row.querySelector(".rd-row-state--done")?.getAttribute("aria-label")).toBe(
        "New reply",
      );
    });
    expect(rowIn(activeTree(), "One").querySelector(".rd-row-state--working")).toBeNull();

    await act(async () => {
      fireEvent.click(rowIn(activeTree(), "One"));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => {
      const active = activeTree();
      expect(rowIn(active, "One").querySelector(".rd-row-state--done")).toBeNull();
    });
    // Opening it switched to the One tab and cleared its mark.
    expect(screen.getAllByRole("tab").some((tab) => tab.getAttribute("aria-selected") === "true")).toBe(
      true,
    );
  });

  it("shows the file viewer's three columns, modified, and tokens with — for folders", async () => {
    mem.seedChat(
      "Alpha/One.grapple.json",
      "One",
      [{ cents: 0, input: 8, output: 45, provider: "demo" }],
      5000,
    );
    renderApp();
    await screen.findByTestId("home-view");
    fireEvent.click(screen.getByRole("button", { name: "List view" }));
    await waitFor(() =>
      expect(
        screen.getAllByRole("columnheader").map((head) => head.textContent),
      ).toEqual(["name ↑", "modified", "tokens"]),
    );
    const folder = await homeRow("Alpha/");
    expect(
      [...(folder as HTMLElement).querySelectorAll(".rd-frow-num")].map((node) => node.textContent),
    ).toEqual([expect.any(String), "—"]);
    const folderUsed = (folder as HTMLElement).querySelector(".rd-frow-num")?.textContent;
    expect(folderUsed).not.toBe("—");

    await act(async () => {
      fireEvent.doubleClick(folder as HTMLElement);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() =>
      expect(
        [...screen.getByTestId("home-view").querySelectorAll(".rd-frow-name")].some(
          (node) => node.textContent === "One",
        ),
      ).toBe(true),
    );
    const chatRow = [...screen.getByTestId("home-view").querySelectorAll(".rd-frow")].find(
      (row) => row.querySelector(".rd-frow-name")?.textContent === "One",
    ) as HTMLElement;
    const cells = [...chatRow.querySelectorAll(".rd-frow-num")].map((node) => node.textContent ?? "");
    expect(cells[1]).toBe("53");
    expect(chatRow.querySelector(".rd-frow-tok")?.textContent).toBe("53");
  });
});

describe("stage 27 fix round: the chat scroll", () => {
  function activeThread(): HTMLElement {
    const panel = document.querySelector(".tab-panel:not([hidden])") as HTMLElement;
    const thread = panel.querySelector(".t-thread") as HTMLElement;
    if (!thread) throw new Error("No active thread");
    return thread;
  }

  function fakeScroll(thread: HTMLElement, initialHeight = 1000) {
    let height = initialHeight;
    const spacer = (): number => {
      const element = thread.querySelector('[data-testid="thread-spacer"]') as HTMLElement | null;
      return element ? Number.parseFloat(element.style.height || "0") || 0 : 0;
    };
    Object.defineProperty(thread, "scrollHeight", {
      configurable: true,
      get: () => height + spacer(),
    });
    Object.defineProperty(thread, "clientHeight", {
      configurable: true,
      get: () => 200,
    });
    return {
      grow(next: number): void {
        height = next;
      },
    };
  }

  function rect(top: number): DOMRect {
    return {
      x: 0,
      y: top,
      width: 0,
      height: 0,
      top,
      left: 0,
      right: 0,
      bottom: top,
      toJSON: () => ({}),
    } as DOMRect;
  }

  function stubRects(thread: HTMLElement, messageTop: number) {
    return vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (this.classList.contains("t-thread")) return rect(100);
        if (this.matches('[data-testid="user-message"]')) {
          return rect(messageTop - thread.scrollTop);
        }
        return rect(0);
      });
  }

  function manualSleep() {
    let pending: Array<() => void> = [];
    return {
      sleep: (): Promise<void> =>
        new Promise<void>((resolve) => {
          pending.push(resolve);
        }),
      async releaseOne(): Promise<boolean> {
        const next = pending.shift();
        if (!next) return false;
        await act(async () => {
          next();
          await new Promise((resolve) => setTimeout(resolve, 0));
        });
        return true;
      },
      async finish(): Promise<void> {
        for (let i = 0; i < 200 && screen.queryByText("Grappling Claude Opus 5.5…"); i += 1) {
          if (pending.length === 0) {
            await act(async () => {
              await new Promise((resolve) => setTimeout(resolve, 0));
            });
            if (pending.length === 0) break;
          }
          await this.releaseOne();
        }
        await waitFor(() => expect(screen.queryByText("Grappling Claude Opus 5.5…")).toBeNull());
      },
    };
  }

  it("scrolls a sent message 16px below the top of the thread", async () => {
    renderApp();
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    const thread = activeThread();
    fakeScroll(thread, 1200);
    const spy = stubRects(thread, 500);
    try {
      typeInComposer("Start here");
      await act(async () => {
        pressInComposer("Enter");
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      const message = await screen.findByTestId("user-message");
      expect(thread.scrollTop).toBe(400 - 16);
      expect(
        message.getBoundingClientRect().top - thread.getBoundingClientRect().top,
      ).toBe(16);
    } finally {
      spy.mockRestore();
    }
  });

  it("uses a bottom spacer to bring the latest message to the top in a short thread", async () => {
    renderApp(makeDeps({ sleep: () => new Promise<void>(() => {}) }));
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    const thread = activeThread();
    fakeScroll(thread, 100);
    const spy = stubRects(thread, 500);
    try {
      typeInComposer("Short thread");
      await act(async () => {
        pressInComposer("Enter");
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      const message = await screen.findByTestId("user-message");
      await waitFor(() => expect(thread.scrollTop).toBe(384));
      expect(message.getBoundingClientRect().top - thread.getBoundingClientRect().top).toBe(16);
    } finally {
      spy.mockRestore();
    }
  });

  it("never moves the scroll position while a reply streams", async () => {
    const sleeper = manualSleep();
    renderApp(makeDeps({ sleep: sleeper.sleep }));
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    const thread = activeThread();
    fakeScroll(thread, 1200);
    typeInComposer("Stream me");
    await act(async () => {
      pressInComposer("Enter");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() =>
      expect(document.querySelector('[data-testid="reply-text"]')?.textContent).toBeTruthy(),
    );
    thread.scrollTop = 100;
    fireEvent.scroll(thread);
    const before = document.querySelector('[data-testid="reply-text"]')?.textContent ?? "";
    expect(await sleeper.releaseOne()).toBe(true);
    await waitFor(() =>
      expect(
        (document.querySelector('[data-testid="reply-text"]')?.textContent ?? "").length,
      ).toBeGreaterThan(before.length),
    );
    expect(thread.scrollTop).toBe(100);
    await sleeper.finish();
    expect(thread.scrollTop).toBe(100);
  });

  it("shows ↓ latest when content is below the view, scrolls to bottom once, and does not follow", async () => {
    const sleeper = manualSleep();
    renderApp(makeDeps({ sleep: sleeper.sleep }));
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    const thread = activeThread();
    const metrics = fakeScroll(thread, 1200);
    typeInComposer("Read from here");
    await act(async () => {
      pressInComposer("Enter");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() =>
      expect(document.querySelector('[data-testid="reply-text"]')?.textContent).toBeTruthy(),
    );

    metrics.grow(1500);
    thread.scrollTop = 100;
    fireEvent.scroll(thread);
    const jump = await screen.findByRole("button", { name: "Latest" });
    fireEvent.click(jump);
    expect(thread.scrollTop).toBe(1300);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Latest" })).toBeNull());

    metrics.grow(1800);
    expect(await sleeper.releaseOne()).toBe(true);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Latest" })).toBeTruthy(),
    );
    expect(thread.scrollTop).toBe(1300);
    fireEvent.click(screen.getByRole("button", { name: "Latest" }));
    expect(thread.scrollTop).toBe(1600);
    await sleeper.finish();
    expect(thread.scrollTop).toBe(1600);
  });

  it("keeps each tab's scroll position", async () => {
    mem.seedChat("One.grapple.json", "One");
    mem.seedChat("Two.grapple.json", "Two");
    renderApp();
    await openHomeChat("One");
    const oneThread = activeThread();
    fakeScroll(oneThread);
    oneThread.scrollTop = 120;
    fireEvent.scroll(oneThread);

    fireEvent.click(screen.getByRole("tab", { name: "Home" }));
    await openHomeChat("Two");
    const twoThread = activeThread();
    fakeScroll(twoThread);
    twoThread.scrollTop = 40;
    fireEvent.scroll(twoThread);

    fireEvent.click(screen.getByRole("tab", { name: "One" }));
    await waitFor(() =>
      expect(oneThread.closest(".tab-panel")?.hasAttribute("hidden")).toBe(false),
    );
    expect(oneThread.scrollTop).toBe(120);

    fireEvent.click(screen.getByRole("tab", { name: "Two" }));
    await waitFor(() =>
      expect(twoThread.closest(".tab-panel")?.hasAttribute("hidden")).toBe(false),
    );
    expect(twoThread.scrollTop).toBe(40);
  });

  it("restores a tab's scroll offset when the hidden WebView resets scrollTop", async () => {
    mem.seedChat("One.grapple.json", "One");
    mem.seedChat("Two.grapple.json", "Two");
    renderApp();
    await openHomeChat("One");
    const oneThread = activeThread();
    fakeScroll(oneThread);
    oneThread.scrollTop = 120;
    fireEvent.scroll(oneThread);

    fireEvent.click(screen.getByRole("tab", { name: "Home" }));
    await openHomeChat("Two");
    const twoThread = activeThread();
    fakeScroll(twoThread);
    twoThread.scrollTop = 40;
    fireEvent.scroll(twoThread);

    // Hiding a panel in WebKit can reset its scrollTop and fire a scroll event.
    oneThread.scrollTop = 0;
    fireEvent.scroll(oneThread);
    fireEvent.click(screen.getByRole("tab", { name: "One" }));
    await waitFor(() =>
      expect(oneThread.closest(".tab-panel")?.hasAttribute("hidden")).toBe(false),
    );
    expect(oneThread.scrollTop).toBe(120);
  });

  it("keeps a tab at the bottom when it was at the bottom, following new content", async () => {
    mem.seedChat("One.grapple.json", "One");
    mem.seedChat("Two.grapple.json", "Two");
    renderApp();
    await openHomeChat("One");
    const oneThread = activeThread();
    const metrics = fakeScroll(oneThread, 1200);
    oneThread.scrollTop = 1000;
    fireEvent.scroll(oneThread);

    fireEvent.click(screen.getByRole("tab", { name: "Home" }));
    await openHomeChat("Two");
    const twoThread = activeThread();
    fakeScroll(twoThread);
    twoThread.scrollTop = 40;
    fireEvent.scroll(twoThread);

    oneThread.scrollTop = 0;
    metrics.grow(1500);
    fireEvent.click(screen.getByRole("tab", { name: "One" }));
    await waitFor(() =>
      expect(oneThread.closest(".tab-panel")?.hasAttribute("hidden")).toBe(false),
    );
    expect(oneThread.scrollTop).toBe(1300);
  });
});

describe("stage 26 fix round: the receipt slip and the file viewer", () => {
  it("keeps the slip's background the same in both themes", () => {
    const tokens = readFileSync(`${process.cwd()}/src/ui/styles/tokens.css`, "utf8");
    const template = readFileSync(`${process.cwd()}/src/ui/styles/readout.css`, "utf8");
    const expected: Record<string, string> = {
      "slip-paper": "ffffff",
      "slip-ink": "15171c",
      "slip-ink-muted": "4f5561",
      "slip-ink-faint": "666c78",
      "slip-rule": "dfe2e7",
      "slip-rule-strong": "b9bec7",
      "slip-accent": "3d5afe",
      "slip-ok": "14a44d",
      "slip-ok-ink": "0d7a38",
    };
    for (const [name, value] of Object.entries(expected)) {
      const pattern = new RegExp(`--${name}\\s*:\\s*#${value}\\s*;`, "i");
      expect(tokens).toMatch(pattern);
      expect(tokens.match(new RegExp(`--${name}\\s*:`, "g"))).toHaveLength(1);
    }
    const slipRule = /\.t-slip\s*\{([\s\S]*?)\}/.exec(template)?.[1] ?? "";
    expect(slipRule).toContain("--surface: var(--slip-paper)");
    expect(slipRule).toContain("background: var(--surface)");
    expect(slipRule).toContain("--accent: var(--slip-accent)");
    expect(slipRule).toContain("--ok: var(--slip-ok)");
    const slipPaper = /--slip-paper:\s*#([^;]+);/.exec(tokens)?.[1]?.trim();
    expect(slipPaper).toBe("ffffff");
  });

  it("shows known plus unknown totals on the receipt rows with a title", async () => {
    const chat = {
      grapple: 1,
      id: "chat-partial",
      title: "Partial",
      createdAt: NOW,
      updatedAt: NOW,
      model: { provider: "openrouter", id: "acme/paid" },
      head: "m4",
      messages: [
        { id: "m1", parentId: null, role: "user", text: "one", createdAt: NOW },
        {
          id: "m2",
          parentId: "m1",
          role: "assistant",
          text: "known",
          createdAt: NOW,
          receiptId: "r-known",
        },
        { id: "m3", parentId: "m2", role: "user", text: "two", createdAt: NOW },
        {
          id: "m4",
          parentId: "m3",
          role: "assistant",
          text: "unknown",
          createdAt: NOW,
          receiptId: "r-unknown",
        },
      ],
      receipts: {
        "r-known": {
          id: "r-known",
          provider: "openrouter",
          model: "acme/paid",
          startedAt: NOW,
          finishedAt: NOW,
          request: { url: "https://openrouter.ai/api/v1/chat/completions", headers: {}, body: "{}" },
          response: {},
          cost: { actualCents: 0.0034, priceFileDate: "openrouter" },
        },
        "r-unknown": {
          id: "r-unknown",
          provider: "ollama-cloud",
          model: "mystery:7b",
          startedAt: NOW,
          finishedAt: NOW,
          request: { url: "https://ollama.com/api/chat", headers: {}, body: "{}" },
          response: {},
        },
      },
    };
    mem.seedFile(
      "Partial.grapple.json",
      JSON.stringify(chat),
      Date.parse("2026-12-02T12:00:00.000Z"),
    );
    renderApp();
    await openHomeChat("Partial");
    expect(document.querySelector(".rd-strip-cell--cost")).toBeNull();
    await screen.findByTestId("receipt-panel");
    await waitFor(() => {
      const values = [...document.querySelectorAll(".rd-ledger-v")];
      expect(values.map((node) => node.textContent)).toEqual(["0.0034¢ + ?", "0.0034¢ + ?"]);
      for (const node of values) {
        expect(node.getAttribute("title")).toBe(
          "1 reply has no known cost (Ollama Cloud mystery:7b isn't on the price list)",
        );
      }
    });
  });

  it("shows the file viewer's column headers in list view only", async () => {
    mem.seedFolder("Alpha");
    renderApp();
    await screen.findByTestId("home-view");
    await waitFor(() =>
      expect(screen.getAllByRole("columnheader").length).toBeGreaterThan(0),
    );
    fireEvent.click(screen.getByRole("button", { name: "Icon view" }));
    await waitFor(() => expect(screen.queryAllByRole("columnheader")).toHaveLength(0));
    fireEvent.click(screen.getByRole("button", { name: "List view" }));
    await waitFor(() =>
      expect(screen.getAllByRole("columnheader").map((head) => head.textContent)).toEqual([
        "name ↑",
        "modified",
        "tokens",
      ]),
    );
  });
});
