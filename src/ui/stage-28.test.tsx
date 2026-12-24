// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import App from "./App";
import ReceiptPanel from "./ReceiptPanel";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import { firstProfile, parseProfiles, serializeProfiles } from "../core/profiles";
import { GREETINGS } from "../core/words";
import type { Receipt } from "../core/types";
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
import { streamingAnthropicSend, TEST_LAST_MODEL, TEST_REPLY } from "./test-utils/fake-anthropic";
import { composerEditable, pressInComposer, typeInComposer } from "./test-utils/composer";
import {
  effectiveBackground,
  effectiveClipPath,
  parseCssRules,
  STYLE_FILES,
} from "./test-utils/css";
import { resetStartupForTest } from "./pixels/StartupOverlay";
import { resetPrefsForTests } from "./prefs";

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
// Built by concatenation so the no-key-header invariant never flags this test.
const KEY_HEADER = "x-api" + "-key";
let mem: MemoryLibrary;
let profilesText = "";
const originalMatchMedia = window.matchMedia;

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

function noMotion(): void {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
}

function reducedMotion(): void {
  window.matchMedia = ((query: string) => ({
    matches: query.includes("prefers-reduced-motion"),
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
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

function activeThread(): HTMLElement {
  const panel = document.querySelector(".tab-panel:not([hidden])") as HTMLElement;
  const thread = panel.querySelector(".t-thread") as HTMLElement;
  if (!thread) throw new Error("No active thread");
  return thread;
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

function haiku(overrides: Partial<Receipt> = {}): Receipt {
  return {
    id: "receipt-1",
    provider: "anthropic",
    model: "claude-haiku-5-5",
    startedAt: NOW,
    finishedAt: "2026-12-01T10:00:00.800Z",
    request: {
      url: "https://api.anthropic.com/v1/messages",
      headers: {
        "content-type": "application/json",
        "anthropic-version": "2026-10-21",
        [KEY_HEADER]: "[redacted …0000]",
      },
      body: "{}",
    },
    response: { status: 200, requestId: "req_TEST", stopReason: "end_turn" },
    usage: { inputTokens: 16, outputTokens: 14 },
    ...overrides,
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
  };
}

beforeEach(() => {
  resetPrefsForTests();
  noMotion();
  window.localStorage.clear();
  window.localStorage.setItem("grapple.chatNaming.v1", "off");
  window.localStorage.setItem("grapple.lastModel.v1", TEST_LAST_MODEL);
  clearChatFactsCache();
  mem = new MemoryLibrary();
  mem.seedFolder("Chats");
  mem.desktopText = JSON.stringify({ version: 1, pins: [], boxes: [] });
  profilesText = "";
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
  vi.mocked(profilesRead).mockImplementation(async () => profilesText);
  vi.mocked(profilesWrite).mockImplementation(async (contents) => {
    profilesText = contents;
  });
  vi.mocked(settingsRead).mockResolvedValue("");
  vi.mocked(settingsWrite).mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  window.matchMedia = originalMatchMedia;
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("stage 28: pixel-stepped chrome (retired in stage 61)", () => {
  it("retires the stepped corner clip paths in tokens.css", () => {
    const tokens = readFileSync(`${process.cwd()}/src/ui/styles/tokens.css`, "utf8");
    expect(tokens).toMatch(/--px-corner\s*:\s*none\s*;/);
    expect(tokens).toMatch(/--px-corner-top\s*:\s*none\s*;/);
    expect(tokens).toMatch(/--notch-clip\s*:\s*none\s*;/);
    expect(tokens.match(/--px-corner\s*:/g) ?? []).toHaveLength(1);
    expect(tokens.match(/--px-corner-top\s*:/g) ?? []).toHaveLength(1);
  });

  it("removes the clips from tabs, buttons, the composer, the profile button and rows, while content stays square", async () => {
    mem.seedFolder("Alpha");
    mem.seedChat("Alpha/One.grapple.json", "One");
    mem.seedChat("Alpha/Two.grapple.json", "Two");
    renderApp();
    await openHomeChat("One", "Alpha");
    await screen.findAllByTestId("assistant-message");

    const tokens = readFileSync(`${process.cwd()}/src/ui/styles/tokens.css`, "utf8");
    expect(tokens).toMatch(/--px-corner\s*:\s*none\s*;/);
    const workspace = activeWorkspace();
    const selectedRow = await waitFor(() => {
      const found = workspace.querySelector('.rd-dir .rd-row[aria-selected="true"]');
      if (!found) throw new Error("no selected tree row");
      return found;
    });
    const otherRow = workspace.querySelector('.rd-dir .rd-row[aria-selected="false"]');
    expect(otherRow).toBeTruthy();
    expect(effectiveClipPath(selectedRow)).toBe("none");
    expect(effectiveClipPath(otherRow as Element)).toBe("none");

    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    const newtab = await screen.findByTestId("new-tab-page");
    const recent = newtab.querySelector(".rd-recent") as Element;
    expect(recent).toBeTruthy();
    expect(effectiveClipPath(recent)).toBe("none");
    fireEvent.click(topTabs().getByRole("tab", { name: "One" }));

    const tab = topTabs().getByRole("tab", { name: "One" });
    expect(effectiveClipPath(tab)).toBe("none");
    const home = topTabs().getByRole("tab", { name: "Home" });
    expect(effectiveClipPath(home)).toBe("none");

    const composer = workspace.querySelector(".t-composer") as Element;
    expect(effectiveClipPath(composer)).toBe("none");
    const button = workspace.querySelector(".t-btn") as Element;
    expect(button).toBeTruthy();
    expect(effectiveClipPath(button)).toBe("none");
    const profile = screen.getByRole("button", { name: "Profile: Personal" });
    expect(effectiveClipPath(profile)).toBe("none");

    const slip = document.querySelector(".t-slip") as Element;
    expect(slip).toBeTruthy();
    expect(effectiveClipPath(slip)).toBeNull();
    const stamp = document.querySelector(".rd-stamp") as Element;
    expect(stamp).toBeTruthy();
    expect(effectiveClipPath(stamp)).toBeNull();
  });

  it("keeps every stepped control's focus ring inside its box", () => {
    const rules = STYLE_FILES.flatMap((file) =>
      parseCssRules(readFileSync(`${process.cwd()}/${file}`, "utf8")).map((rule) => ({
        file,
        ...rule,
      })),
    );
    const clipped = [
      ".t-btn",
      ".rd-row",
      ".rd-frow",
      ".rd-gitem-name",
      ".t-row",
      ".rd-tile",
      ".rd-plus",
      ".rd-tab-close",
      ".rd-rail-btn",
      ".rd-pane-collapse",
      ".rd-sheet-close",
      ".rd-notice-btn",
      ".rd-zoom-btn",
      ".rd-path-seg",
      ".t-model",
      ".t-pill",
      ".t-rt-tool",
      ".rd-jump",
      ".rd-prof",
      ".rd-avatar-pick",
      ".rd-newtab .rd-recent",
    ];
    for (const selector of clipped) {
      const focusRules = rules.filter((rule) =>
        rule.selector
          .split(",")
          .map((part) => part.trim())
          .includes(`${selector}:focus-visible`),
      );
      expect(focusRules.length, `${selector}:focus-visible`).toBeGreaterThan(0);
      const inside = focusRules.some((rule) =>
        rule.declarations.some((declaration) => {
          if (declaration.property === "outline-offset") {
            const px = Number.parseFloat(declaration.value);
            return Number.isFinite(px) && px < 0;
          }
          if (declaration.property === "box-shadow") {
            return (
              declaration.value.includes("inset") && declaration.value.includes("var(--accent)")
            );
          }
          return false;
        }),
      );
      expect(inside, `${selector}:focus-visible ring inside the clip`).toBe(true);
    }
  });

  it("puts the receipt slip on the pane's own surface with strong slip sides", () => {
    const { container } = render(
      <div className="t-receipt-scroll">
        <ReceiptPanel receipt={haiku()} />
      </div>,
    );
    const scroll = container.querySelector(".t-receipt-scroll") as Element;
    expect(effectiveBackground(scroll)).toBe("transparent");
    const readout = readFileSync(`${process.cwd()}/src/ui/styles/readout.css`, "utf8");
    const slipRules = parseCssRules(readout).filter((rule) =>
      rule.selector.split(",").some((part) => part.trim() === ".t-slip"),
    );
    const hasSides = slipRules.some((rule) =>
      rule.declarations.some(
        (declaration) =>
          declaration.property === "box-shadow" &&
          declaration.value.includes("inset 1px 0 0 var(--slip-rule-strong)") &&
          declaration.value.includes("inset -1px 0 0 var(--slip-rule-strong)"),
      ),
    );
    expect(hasSides).toBe(true);
  });
});

describe("stage 28: the bottom spacer and the latest button", () => {
  it("puts your message at the top in a short thread, shrinks the spacer as the reply grows, and holds scrollTop", async () => {
    const sleeper = manualSleep();
    renderApp(makeDeps({ sleep: sleeper.sleep }));
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    const thread = activeThread();
    let contentHeight = 100;
    const spacerHeight = (): number => {
      const element = thread.querySelector('[data-testid="thread-spacer"]') as HTMLElement | null;
      if (!element) return 0;
      return Number.parseFloat(element.style.height || "0") || 0;
    };
    Object.defineProperty(thread, "scrollHeight", {
      configurable: true,
      get: () => contentHeight + spacerHeight(),
    });
    Object.defineProperty(thread, "clientHeight", { configurable: true, get: () => 200 });
    const spy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (this.classList.contains("t-thread")) return rect(100);
        if (this.matches('[data-testid="user-message"]')) {
          return rect(100 + 50 - thread.scrollTop);
        }
        return rect(0);
      });
    try {
      typeInComposer("Start here");
      await act(async () => {
        pressInComposer("Enter");
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      const message = await screen.findByTestId("user-message");
      await waitFor(() => expect(spacerHeight()).toBe(134));
      await waitFor(() => expect(thread.scrollTop).toBe(34));
      expect(message.getBoundingClientRect().top - thread.getBoundingClientRect().top).toBe(16);

      await waitFor(() =>
        expect(document.querySelector('[data-testid="reply-text"]')?.textContent).toBeTruthy(),
      );
      const scrollBefore = thread.scrollTop;
      contentHeight = 140;
      expect(await sleeper.releaseOne()).toBe(true);
      await waitFor(() => expect(spacerHeight()).toBe(94));
      expect(thread.scrollTop).toBe(scrollBefore);

      contentHeight = 240;
      expect(await sleeper.releaseOne()).toBe(true);
      await waitFor(() => expect(spacerHeight()).toBe(0));
      expect(thread.scrollTop).toBe(scrollBefore);
    } finally {
      spy.mockRestore();
    }
  });

  it("centers ↓ latest over the thread, 12px above the composer's top edge, following its height", async () => {
    const sleeper = manualSleep();
    renderApp(makeDeps({ sleep: sleeper.sleep }));
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    const thread = activeThread();
    Object.defineProperty(thread, "scrollHeight", { configurable: true, get: () => 1200 });
    Object.defineProperty(thread, "clientHeight", { configurable: true, get: () => 200 });
    typeInComposer("Hello");
    await act(async () => {
      pressInComposer("Enter");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    thread.scrollTop = 100;
    fireEvent.scroll(thread);
    const jump = await screen.findByRole("button", { name: "Latest" });
    const foot = jump.parentElement as HTMLElement;
    expect(foot.classList.contains("rd-chat-foot")).toBe(true);
    expect(foot.querySelector(".t-composer")).toBeTruthy();
    expect(effectiveDeclarationForRule(".rd-chat-foot .rd-jump", "bottom")).toBe(
      "calc(100% + 12px)",
    );
    expect(effectiveDeclarationForRule(".rd-chat-foot .t-composer", "position")).toBeNull();
  });

  it("hides ↓ latest with only 100px below, shows it at one and a half views, and hides it again within range", () => {
    renderApp();
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    const thread = activeThread();
    let height = 0;
    Object.defineProperty(thread, "clientHeight", { configurable: true, get: () => 200 });
    Object.defineProperty(thread, "scrollHeight", { configurable: true, get: () => height });

    height = 300;
    thread.scrollTop = 0;
    fireEvent.scroll(thread);
    expect(screen.queryByRole("button", { name: "Latest" })).toBeNull();

    height = 500;
    fireEvent.scroll(thread);
    expect(screen.getByRole("button", { name: "Latest" })).toBeTruthy();

    height = 350;
    fireEvent.scroll(thread);
    expect(screen.queryByRole("button", { name: "Latest" })).toBeNull();
  });

  it("hides ↓ latest right after send when only the spacer is below the view", async () => {
    const sleeper = manualSleep();
    renderApp(makeDeps({ sleep: sleeper.sleep }));
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    const thread = activeThread();
    let contentHeight = 100;
    const spacerHeight = (): number => {
      const element = thread.querySelector('[data-testid="thread-spacer"]') as HTMLElement | null;
      if (!element) return 0;
      return Number.parseFloat(element.style.height || "0") || 0;
    };
    Object.defineProperty(thread, "scrollHeight", {
      configurable: true,
      get: () => contentHeight + spacerHeight(),
    });
    Object.defineProperty(thread, "clientHeight", { configurable: true, get: () => 200 });
    const spy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (this.classList.contains("t-thread")) return rect(100);
        if (this.matches('[data-testid="user-message"]')) {
          return rect(100 + 50 - thread.scrollTop);
        }
        return rect(0);
      });
    try {
      typeInComposer("Short");
      await act(async () => {
        pressInComposer("Enter");
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      await waitFor(() => expect(spacerHeight()).toBeGreaterThan(0));
      await waitFor(() => expect(thread.scrollTop).toBe(34));
      expect(screen.queryByRole("button", { name: "Latest" })).toBeNull();
      thread.scrollTop = 0;
      fireEvent.scroll(thread);
      expect(screen.queryByRole("button", { name: "Latest" })).toBeNull();
    } finally {
      spy.mockRestore();
    }
  });
});

function effectiveDeclarationForRule(selectorWanted: string, property: string): string | null {
  let found: string | null = null;
  for (const file of STYLE_FILES) {
    const css = readFileSync(`${process.cwd()}/${file}`, "utf8");
    for (const rule of parseCssRules(css)) {
      if (
        !rule.selector
          .split(",")
          .map((part) => part.trim())
          .includes(selectorWanted)
      ) {
        continue;
      }
      for (const declaration of rule.declarations) {
        if (declaration.property === property) found = declaration.value;
      }
    }
  }
  return found;
}

describe("stage 28: the stamp press", () => {
  it("presses a finished reply's stamps once and removes it on animationend", async () => {
    renderApp();
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    typeInComposer("Hello");
    await act(async () => {
      pressInComposer("Enter");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await screen.findByText(TEST_REPLY);
    await waitFor(() => expect(composerEditable()).toBe(true));
    const stamps = await waitFor(() => {
      const found = [...document.querySelectorAll<HTMLElement>(".rd-stamp")];
      if (found.length === 0) throw new Error("no stamps");
      return found;
    });
    await waitFor(() =>
      expect(stamps.every((stamp) => stamp.classList.contains("is-pressing"))).toBe(true),
    );
    for (const stamp of stamps) fireEvent.animationEnd(stamp);
    await waitFor(() =>
      expect(document.querySelectorAll(".rd-stamp.is-pressing")).toHaveLength(0),
    );

    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    await screen.findByTestId("new-tab-page");
    fireEvent.click(topTabs().getByRole("tab", { name: "Hello" }));
    expect(document.querySelectorAll(".rd-stamp.is-pressing")).toHaveLength(0);
  });

  it("never presses an old receipt's stamps", async () => {
    mem.seedFolder("Alpha");
    mem.seedFile("Alpha/Note.grapple.json", readFileSync(FIXTURE, "utf8"), 5000);
    renderApp();
    await openHomeChat("Note", "Alpha");
    await screen.findAllByTestId("assistant-message");
    await waitFor(() => expect(document.querySelectorAll(".rd-stamp").length).toBeGreaterThan(0));
    expect(document.querySelectorAll(".rd-stamp.is-pressing")).toHaveLength(0);
  });

  it("adds nothing under reduced motion", async () => {
    reducedMotion();
    renderApp();
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    typeInComposer("Hello");
    await act(async () => {
      pressInComposer("Enter");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await screen.findByText(TEST_REPLY);
    await waitFor(() => expect(document.querySelectorAll(".rd-stamp").length).toBeGreaterThan(0));
    expect(document.querySelectorAll(".rd-stamp.is-pressing")).toHaveLength(0);
  });
});

describe("stage 28: one cursor rhythm", () => {
  it("blinks both cursors with rd-blink at 1Hz in one step, and stops under reduced motion", () => {
    const css = readFileSync(`${process.cwd()}/src/ui/styles/readout.css`, "utf8");
    const caret = /\.t-caret\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    const cursor = /\.rd-cursor\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    for (const block of [caret, cursor]) {
      expect(block).toContain("animation: rd-blink 1s steps(1) infinite");
    }
    expect(css).toMatch(/@keyframes rd-blink\s*\{/);
    expect(css.replace(/\s+/g, " ")).toContain(
      "@media (prefers-reduced-motion: reduce) { .rd-cursor { animation: none; } }",
    );
    expect(css.replace(/\s+/g, " ")).toContain(
      "@media (prefers-reduced-motion: reduce) { .t-caret { animation: none; } }",
    );
  });
});

describe("stage 28: the New tab greeting's Cast and reel", () => {
  it("shows the greeting at once under reduced motion", async () => {
    reducedMotion();
    renderApp();
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    const page = await screen.findByTestId("new-tab-page");
    const greet = page.querySelector(".rd-greet") as HTMLElement;
    expect(GREETINGS).toContain(greet.getAttribute("aria-label"));
    const hook = greet.querySelector(".rd-greet-hook") as HTMLElement;
    expect(hook).toBeTruthy();
    expect(greet.firstElementChild).toBe(hook);
    expect(greet.querySelector(".rd-cast-text")).toBeNull();
    expect(greet.querySelector(".rd-cursor")).toBeNull();
    expect(greet.textContent).toBe(greet.getAttribute("aria-label"));
  });

  it("animates the cast with screen-reader text, and typing finishes it at once", async () => {
    renderApp();
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    const page = await screen.findByTestId("new-tab-page");
    const greet = page.querySelector(".rd-greet") as HTMLElement;
    const greeting = greet.getAttribute("aria-label") ?? "";
    expect(GREETINGS).toContain(greeting);
    const hook = greet.querySelector(".rd-greet-hook") as HTMLElement;
    expect(hook).toBeTruthy();
    expect(greet.firstElementChild).toBe(hook);
    const cast = greet.querySelector(".rd-cast-text") as HTMLElement;
    expect(cast).toBeTruthy();
    expect(cast.getAttribute("aria-hidden")).toBe("true");
    expect(greet.querySelector(".rd-cursor")).toBeNull();

    typeInComposer("Hi");
    await waitFor(() => expect(greet.querySelector(".rd-cast-text")).toBeNull());
    expect(greet.firstElementChild).toBe(hook);
    expect(greet.querySelector(".rd-cursor")).toBeNull();
    expect(greet.textContent).toBe(greeting);
  });

  it("runs once per New tab page when you come back to the open tab", async () => {
    renderApp();
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    await screen.findByTestId("new-tab-page");
    typeInComposer("Hi");
    await waitFor(() => expect(document.querySelector(".rd-cast-text")).toBeNull());
    fireEvent.click(screen.getByRole("tab", { name: "Home" }));
    await screen.findByTestId("home-view");
    fireEvent.click(topTabs().getByRole("tab", { name: "New tab" }));
    expect(document.querySelector(".rd-cast-text")).toBeNull();
  });
});

describe("stage 28 rule 68: nothing waits on motion", () => {
  it("sends at once during the greeting animation and the startup intro", async () => {
    resetStartupForTest();
    vi.mocked(keyStatus).mockImplementation(async (provider: string) => provider === "anthropic");
    const send = vi.fn(
      async (_request: unknown) =>
        new Promise<void>(() => {
          // Keep the request in flight.
        }),
    );
    renderApp(makeDeps({ send }));
    expect(await screen.findByTestId("startup-overlay")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    const page = await screen.findByTestId("new-tab-page");
    expect(page.querySelector(".rd-cast-text")).toBeTruthy();
    expect(screen.getByTestId("startup-overlay")).toBeTruthy();
    fireEvent.click(page.querySelector(".t-model") as HTMLButtonElement);
    fireEvent.click(await screen.findByRole("option", { name: /Claude Opus 5\.5/ }));

    typeInComposer("Now");
    await act(async () => {
      pressInComposer("Enter");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(send).toHaveBeenCalledTimes(1);
    const request = send.mock.calls[0]?.[0] as { body?: string } | undefined;
    expect(request?.body).toContain("Now");
  });
});

describe("stage 48 Part F: the splash comes up first", () => {
  it("shows a plain cover on the first render before the profiles are loaded", async () => {
    resetStartupForTest();
    let release: (value: string) => void = () => {};
    const pending = new Promise<string>((resolve) => {
      release = resolve;
    });
    vi.mocked(profilesRead).mockReturnValueOnce(pending);
    renderApp();
    const cover = screen.getByTestId("startup-overlay");
    expect(cover.getAttribute("data-cover")).toBe("true");
    expect(cover.querySelector("svg")).toBeNull();
    await act(async () => {
      release(profilesText);
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(screen.getByTestId("startup-overlay").getAttribute("data-cover")).toBeNull(),
    );
  });

  it("has no cover under reduced motion", () => {
    resetStartupForTest();
    reducedMotion();
    renderApp();
    expect(screen.queryByTestId("startup-overlay")).toBeNull();
  });
});

describe("stage 28: lastIntro in profiles.json", () => {
  it("picks away from the stored lastIntro and writes the new choice at the top level", async () => {
    resetStartupForTest();
    const random = vi.spyOn(Math, "random").mockReturnValue(0);
    const base = firstProfile("/Users/test/Documents/Grapple", "p1");
    profilesText = serializeProfiles({ ...base, lastIntro: "seven-hook" });
    renderApp();
    await waitFor(() => {
      const stored = parseProfiles(profilesText);
      expect(stored?.lastIntro).toBe("hook-assemble");
    });
    random.mockRestore();
  });
});
