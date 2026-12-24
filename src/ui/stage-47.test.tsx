// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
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
import { TEST_LAST_MODEL } from "./test-utils/fake-anthropic";
import { resetStartupForTest } from "./pixels/StartupOverlay";

vi.mock("../ipc/app", () => ({ getAppInfo: vi.fn() }));
vi.mock("../ipc/keys", () => ({ keyStatus: vi.fn(), saveKey: vi.fn(), deleteKey: vi.fn() }));
vi.mock("../ipc/send", () => ({ send: vi.fn(), cancelSend: vi.fn() }));
vi.mock("../ipc/library", () => ({
  libraryRoot: vi.fn(),
  libraryList: vi.fn(),
  libraryRead: vi.fn(),
  libraryWrite: vi.fn(),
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
  libraryCreateFolder: vi.fn(),
  profilesRead: vi.fn(),
  profilesWrite: vi.fn(),
  settingsRead: vi.fn(),
  settingsWrite: vi.fn(),
}));

class MockResizeObserver {
  static instances: MockResizeObserver[] = [];
  callback: ResizeObserverCallback;
  targets: Element[] = [];
  disconnected = false;
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    MockResizeObserver.instances.push(this);
  }
  observe(target: Element) {
    this.targets.push(target);
  }
  unobserve() {}
  disconnect() {
    this.disconnected = true;
  }
  trigger(height: number) {
    const entries = this.targets.map(
      (target) =>
        ({
          target,
          contentRect: { height } as DOMRectReadOnly,
        }) as unknown as ResizeObserverEntry,
    );
    this.callback(entries, this as unknown as ResizeObserver);
  }
}

let originalObserver: typeof ResizeObserver;
let mem: MemoryLibrary;
let profilesText = "";
const NOW = "2026-12-16T10:00:00.000Z";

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

function activeThread(): HTMLElement {
  return document.querySelector(".t-thread") as HTMLElement;
}

function footObserver(): MockResizeObserver {
  const active = MockResizeObserver.instances.filter(
    (observer) =>
      !observer.disconnected &&
      observer.targets.some((target) => target.classList.contains("rd-chat-foot")),
  );
  const observer = active[active.length - 1];
  if (!observer) throw new Error("No ResizeObserver is watching .rd-chat-foot.");
  return observer;
}

function openNewChat(): HTMLElement {
  fireEvent.click(screen.getByRole("button", { name: "New chat" }));
  return activeThread();
}

beforeEach(() => {
  resetStartupForTest();
  window.localStorage.clear();
  window.localStorage.setItem("grapple.lastModel.v1", TEST_LAST_MODEL);
  clearChatFactsCache();
  originalObserver = globalThis.ResizeObserver;
  MockResizeObserver.instances = [];
  globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;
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
  globalThis.ResizeObserver = originalObserver;
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("stage 47 Part A: section 39", () => {
  it("has section 39, section 40 and section 41 in readout.css", () => {
    const css = readFileSync(`${process.cwd()}/src/ui/styles/readout.css`, "utf8");
    const headRule = /\.t-composer-head \{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(headRule).toContain("align-items: center");
    expect(headRule).toContain("gap: 6px");
    expect(headRule).toContain("min-width: 0");
    expect(headRule).toContain("padding: 4px 8px 4px 10px");
    expect(headRule).toContain("border-bottom: 1px solid var(--border)");
    expect(headRule).toContain("-webkit-user-select: none");
    expect(headRule).toContain("user-select: none");
    expect(css).toContain(".t-composer:focus-within .t-composer-head { display: flex;");
    const threadRule = /(?:^|\n)\.t-thread \{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(threadRule).toContain("padding-bottom: calc(var(--rd-foot-h, 84px) + 36px)");
    expect(threadRule).toContain("scroll-padding-bottom: calc(var(--rd-foot-h, 84px) + 36px)");
    expect(css).toContain(".rd-msg-meta > * { flex: none; }");
    expect(css).toContain('.rd-msg-meta[data-drop~="cost"] .rd-msg-fact--cost { display: none; }');
    expect(css).toContain('.rd-msg-meta[data-drop~="time"] .rd-msg-fact:not(.rd-msg-fact--cost) { display: none; }');
    expect(css).toContain('.rd-msg-meta[data-drop~="model"] .rd-msg-model { display: none; }');
    expect(css).not.toContain(".rd-thread { container-type: inline-size; }");
    const kRule = /(?:^|\n)\.t-line \.k \{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(kRule).toContain("min-width: 0");
    expect(kRule).toContain("white-space: normal");
    expect(css).toContain(".t-line .k small { overflow-wrap: anywhere; }");
  });
});

describe("stage 47 Part C: the thread clears the prompt box", () => {
  function trigger(observer: MockResizeObserver, height: number): void {
    act(() => {
      observer.trigger(height);
    });
  }

  it("writes the foot height in whole pixels to --rd-foot-h on the thread", async () => {
    renderApp();
    const thread = openNewChat();
    const observer = footObserver();
    trigger(observer, 132.6);
    await waitFor(() => expect(thread.style.getPropertyValue("--rd-foot-h")).toBe("133px"));
  });

  it("scrolls down by the foot's growth when the thread is at the bottom", async () => {
    renderApp();
    const thread = openNewChat();
    Object.defineProperty(thread, "scrollHeight", { configurable: true, get: () => 1000 });
    Object.defineProperty(thread, "clientHeight", { configurable: true, get: () => 200 });
    thread.scrollTop = 800;
    const observer = footObserver();
    trigger(observer, 84);
    await waitFor(() => expect(thread.style.getPropertyValue("--rd-foot-h")).toBe("84px"));
    expect(thread.scrollTop).toBe(800);
    trigger(observer, 140);
    await waitFor(() => expect(thread.scrollTop).toBe(856));
    trigger(observer, 100);
    await waitFor(() => expect(thread.style.getPropertyValue("--rd-foot-h")).toBe("100px"));
    expect(thread.scrollTop).toBe(856);
  });

  it("leaves the scroll position alone when the person is scrolled up", async () => {
    renderApp();
    const thread = openNewChat();
    Object.defineProperty(thread, "scrollHeight", { configurable: true, get: () => 1000 });
    Object.defineProperty(thread, "clientHeight", { configurable: true, get: () => 200 });
    thread.scrollTop = 300;
    const observer = footObserver();
    trigger(observer, 84);
    await waitFor(() => expect(thread.style.getPropertyValue("--rd-foot-h")).toBe("84px"));
    trigger(observer, 140);
    await waitFor(() => expect(thread.style.getPropertyValue("--rd-foot-h")).toBe("140px"));
    expect(thread.scrollTop).toBe(300);
  });
});
