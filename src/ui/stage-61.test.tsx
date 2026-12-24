// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import App from "./App";
import PromptComposer from "./composer/PromptComposer";
import Settings from "./Settings";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import { getAppInfo } from "../ipc/app";
import { deleteKey, keyStatus, saveKey } from "../ipc/keys";
import { cancelSend } from "../ipc/send";
import { isFullscreen, onResized } from "../ipc/window";
import { ollamaModels, ollamaShow } from "../ipc/ollama";
import { openRouterSignIn, cancelOpenRouterSignIn, openOpenRouterKeys } from "../ipc/openrouter";
import { whisperModels, whisperRemove } from "../ipc/voice";
import * as library from "../ipc/library";
import {
  applyAccent,
  flushPrefs,
  hydratePrefs,
  loadAccent,
  prefsSnapshot,
  resetPrefsForTests,
  saveAccent,
} from "./prefs";
import { effectiveDeclaration } from "./test-utils/css";
import { MemoryLibrary } from "./test-utils/memory-library";

vi.mock("./pixels/StartupOverlay", () => ({
  default: () => null,
  resetStartupForTest: () => {},
}));
vi.mock("../ipc/app", () => ({ getAppInfo: vi.fn() }));
vi.mock("../ipc/keys", () => ({ keyStatus: vi.fn(), saveKey: vi.fn(), deleteKey: vi.fn() }));
vi.mock("../ipc/send", () => ({ send: vi.fn(), cancelSend: vi.fn() }));
vi.mock("../ipc/window", () => ({ isFullscreen: vi.fn(), onResized: vi.fn() }));
vi.mock("../ipc/ollama", () => ({
  ollamaModels: vi.fn(),
  ollamaShow: vi.fn(),
  invalidateOllamaModels: vi.fn(),
  openOllamaKeys: vi.fn(),
  openOllamaDownload: vi.fn(),
}));
vi.mock("../ipc/openrouter", () => ({
  openRouterSignIn: vi.fn(),
  cancelOpenRouterSignIn: vi.fn(),
  openOpenRouterKeys: vi.fn(),
  openRouterModels: vi.fn(),
}));
vi.mock("../ipc/voice", () => ({
  whisperModels: vi.fn(),
  whisperRemove: vi.fn(),
  whisperDownload: vi.fn(),
  whisperDownloadCancel: vi.fn(),
  whisperSetModel: vi.fn(),
  whisperTranscribe: vi.fn(),
}));
vi.mock("../ipc/attachments", () => ({
  attachmentPick: vi.fn(),
  attachmentPut: vi.fn(),
  attachmentGet: vi.fn(),
}));
vi.mock("../ipc/library", () => ({
  libraryRoot: vi.fn(),
  libraryList: vi.fn(),
  libraryRead: vi.fn(),
  libraryReadBytes: vi.fn(),
  libraryWrite: vi.fn(),
  librarySize: vi.fn(),
  toolWrite: vi.fn(),
  memoryRead: vi.fn(),
  memoryWrite: vi.fn(),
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
  undoPut: vi.fn(),
  undoGet: vi.fn(),
}));

const ROOT = process.cwd();

function css(path: string): string {
  return readFileSync(`${ROOT}/${path}`, "utf8");
}

function makeDeps(): ReplyDeps {
  let next = 0;
  return {
    now: () => "2026-12-01T10:00:00.000Z",
    sleep: async () => {},
    newId: () => `id-${++next}`,
    send: async () => {},
  };
}

const OPUS = { provider: "anthropic" as const, id: "claude-opus-5-5" };

class MockResizeObserver {
  static instances: MockResizeObserver[] = [];
  callback: ResizeObserverCallback;
  targets = new Set<Element>();
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    MockResizeObserver.instances.push(this);
  }
  observe(target: Element): void {
    this.targets.add(target);
  }
  unobserve(target: Element): void {
    this.targets.delete(target);
  }
  disconnect(): void {
    this.targets.clear();
  }
  trigger(): void {
    const entries = [...this.targets].map(
      (target) => ({ target }) as unknown as ResizeObserverEntry,
    );
    this.callback(entries, this as unknown as ResizeObserver);
  }
}

function observerFor(selector: string): MockResizeObserver {
  const found = [...MockResizeObserver.instances]
    .reverse()
    .find((observer) => [...observer.targets].some((target) => target.matches(selector)));
  if (!found) throw new Error(`No ResizeObserver watches ${selector}`);
  return found;
}

interface Frame {
  id: number;
  callback: FrameRequestCallback;
}

function manualFrames() {
  let nextId = 0;
  let frames: Frame[] = [];
  const request = vi.fn((callback: FrameRequestCallback) => {
    const id = ++nextId;
    frames.push({ id, callback });
    return id;
  });
  const cancel = vi.fn((id: number) => {
    frames = frames.filter((frame) => frame.id !== id);
  });
  return {
    request,
    cancel,
    install(): void {
      globalThis.requestAnimationFrame =
        request as unknown as typeof requestAnimationFrame;
      globalThis.cancelAnimationFrame = cancel as unknown as typeof cancelAnimationFrame;
    },
    pending(): number {
      return frames.length;
    },
    flush(): void {
      const batch = frames;
      frames = [];
      for (const frame of batch) frame.callback(performance.now());
    },
  };
}

let mem: MemoryLibrary;
let originalObserver: typeof ResizeObserver;

async function setupAppMocks(): Promise<void> {
  mem = new MemoryLibrary();
  mem.seedFolder("Chats");
  mem.seedFolder("Alpha");
  mem.desktopText = JSON.stringify({
    version: 1,
    pins: [{ path: "Chats", x: 0, y: 0 }],
    boxes: [],
  });
  vi.mocked(getAppInfo).mockResolvedValue({ name: "Grapple", version: "0.1.0" });
  vi.mocked(keyStatus).mockResolvedValue(false);
  vi.mocked(saveKey).mockResolvedValue(undefined);
  vi.mocked(deleteKey).mockResolvedValue(undefined);
  vi.mocked(cancelSend).mockResolvedValue(undefined);
  vi.mocked(isFullscreen).mockResolvedValue(false);
  vi.mocked(onResized).mockResolvedValue(() => {});
  vi.mocked(ollamaModels).mockRejectedValue({ kind: "ollama_not_running" });
  vi.mocked(ollamaShow).mockResolvedValue({ capabilities: [], thinkLevels: [], thinkDefault: null });
  vi.mocked(whisperModels).mockResolvedValue([]);
  vi.mocked(whisperRemove).mockResolvedValue(undefined);
  vi.mocked(openRouterSignIn).mockResolvedValue(undefined);
  vi.mocked(cancelOpenRouterSignIn).mockResolvedValue(undefined);
  vi.mocked(openOpenRouterKeys).mockResolvedValue(undefined);
  vi.mocked(library.libraryRoot).mockResolvedValue("/Users/test/Documents/Grapple");
  vi.mocked(library.libraryList).mockImplementation(async (dir) => mem.listEntries(dir));
  vi.mocked(library.libraryRead).mockImplementation(async (path) => mem.read(path));
  vi.mocked(library.libraryReadBytes).mockResolvedValue(new ArrayBuffer(0));
  vi.mocked(library.libraryWrite).mockImplementation(async (path, contents) => mem.write(path, contents));
  vi.mocked(library.librarySize).mockResolvedValue(0);
  vi.mocked(library.toolWrite).mockResolvedValue(undefined);
  vi.mocked(library.memoryRead).mockResolvedValue("");
  vi.mocked(library.memoryWrite).mockResolvedValue(undefined);
  vi.mocked(library.libraryCreateFolder).mockImplementation(async (path) => mem.createFolder(path));
  vi.mocked(library.libraryRename).mockImplementation(async (from, to) => mem.rename(from, to));
  vi.mocked(library.libraryTrash).mockImplementation(async (path) => mem.trash(path));
  vi.mocked(library.libraryUntrash).mockImplementation(async (name, to) => mem.untrash(name, to));
  vi.mocked(library.libraryTrashList).mockImplementation(async () => mem.trashList());
  vi.mocked(library.libraryTrashRestore).mockImplementation(async (name) => mem.restoreTrash(name));
  vi.mocked(library.libraryTrashDelete).mockImplementation(async (name) => mem.deleteTrash(name));
  vi.mocked(library.libraryTrashEmpty).mockImplementation(async () => mem.emptyTrash());
  vi.mocked(library.libraryTrashPurge).mockResolvedValue(0);
  vi.mocked(library.libraryLayoutRead).mockImplementation(async () => mem.layoutText);
  vi.mocked(library.libraryLayoutWrite).mockImplementation(async (contents) => {
    mem.layoutText = contents;
  });
  vi.mocked(library.libraryDesktopRead).mockImplementation(async () => mem.desktopRead());
  vi.mocked(library.libraryDesktopWrite).mockImplementation(async (contents) => mem.desktopWrite(contents));
  vi.mocked(library.profilesRead).mockResolvedValue("");
  vi.mocked(library.profilesWrite).mockResolvedValue(undefined);
  vi.mocked(library.profilePickFolder).mockResolvedValue(null);
  vi.mocked(library.settingsRead).mockResolvedValue("");
  vi.mocked(library.settingsWrite).mockResolvedValue(undefined);
  vi.mocked(library.undoPut).mockResolvedValue(undefined);
  vi.mocked(library.undoGet).mockRejectedValue({ kind: "internal", message: "none" });
}

function renderApp() {
  return render(
    <ReplyDepsProvider deps={makeDeps()}>
      <App />
    </ReplyDepsProvider>,
  );
}

beforeEach(async () => {
  resetPrefsForTests();
  window.localStorage.clear();
  document.documentElement.removeAttribute("data-accent");
  document.documentElement.removeAttribute("data-theme");
  MockResizeObserver.instances = [];
  originalObserver = globalThis.ResizeObserver;
  globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;
  await setupAppMocks();
});

afterEach(() => {
  cleanup();
  globalThis.ResizeObserver = originalObserver;
  resetPrefsForTests();
  document.documentElement.removeAttribute("data-accent");
  document.documentElement.removeAttribute("data-theme");
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("stage 61: the softer look CSS", () => {
  it("copies both prototype CSS files byte for byte", () => {
    expect(css("src/ui/styles/tokens.css")).toBe(css("docs/prototypes/soft/tokens.css"));
    expect(css("src/ui/styles/readout.css")).toBe(
      css("docs/prototypes/readout/readout.css"),
    );
  });

  it("has readout section 54 and no universal square-corner reset", () => {
    const readout = css("src/ui/styles/readout.css");
    expect(readout).toContain(".t-slip * { border-radius: 0 !important; }");
    expect(readout).toContain(".rd-tmap * { border-radius: 0 !important; }");
    expect(readout).not.toMatch(
      /\*,\s*\*::before,\s*\*::after\s*\{\s*border-radius:\s*0\s*!important\s*;?\s*\}/,
    );
  });

  it("defines the softer-look tokens, accent blocks and Figtree", () => {
    const tokens = css("src/ui/styles/tokens.css");
    for (const name of [
      "--hover",
      "--press",
      "--raised",
      "--shadow-card",
      "--ease",
      "--spring",
      "--radius-xl",
      "--sheet",
    ]) {
      expect(tokens, `missing ${name}`).toMatch(new RegExp(`${name}\\s*:`));
    }
    for (const accent of ["mint", "ember", "grape", "rose"]) {
      expect(tokens).toContain(`:root[data-accent="${accent}"]`);
    }
    expect(tokens).toMatch(/--px-corner\s*:\s*none\s*;/);
    expect(tokens).toMatch(/--font-ui\s*:\s*"Figtree"/);
  });

  it("keeps the receipt slip square", () => {
    const slip = document.createElement("div");
    slip.className = "t-slip";
    document.body.appendChild(slip);
    try {
      expect(effectiveDeclaration(slip, ["border-radius"])).toBe("0");
    } finally {
      slip.remove();
    }
  });
});

describe("stage 61: the accent setting", () => {
  it("defaults to the theme's own accent with no data-accent, and saves Grape then back to Blue", async () => {
    hydratePrefs({});
    expect(loadAccent()).toBe("theme");
    applyAccent(loadAccent());
    expect(document.documentElement.hasAttribute("data-accent")).toBe(false);

    saveAccent("grape");
    expect(document.documentElement.getAttribute("data-accent")).toBe("grape");
    await flushPrefs();
    expect(prefsSnapshot()["grapple.accent.v1"]).toBe("grape");

    saveAccent("blue");
    expect(document.documentElement.hasAttribute("data-accent")).toBe(false);
    await flushPrefs();
    expect(prefsSnapshot()["grapple.accent.v1"]).toBe("blue");
  });

  it("shows the accent swatches as a radiogroup in Settings", async () => {
    hydratePrefs({});
    render(<Settings version="0.1.0" />);
    const group = screen.getByRole("radiogroup", { name: "Accent" });
    const radios = within(group).getAllByRole("radio");
    expect(radios.map((radio) => radio.getAttribute("aria-label"))).toEqual([
      "Theme's own",
      "Mint",
      "Ember",
      "Grape",
      "Rose",
    ]);
    expect(radios[0]?.getAttribute("aria-checked")).toBe("true");
    expect(radios.slice(1).every((radio) => radio.getAttribute("aria-checked") === "false")).toBe(
      true,
    );

    fireEvent.click(radios[3]!);
    expect(radios[3]?.getAttribute("aria-checked")).toBe("true");
    expect(radios[0]?.getAttribute("aria-checked")).toBe("false");
    expect(document.documentElement.getAttribute("data-accent")).toBe("grape");
    await flushPrefs();
    expect(prefsSnapshot()["grapple.accent.v1"]).toBe("grape");
  });
});

describe("stage 61: the tab pill and folder label", () => {
  it("renders one pill as the first child, and follows the selected tab after click and resize", async () => {
    const frames = manualFrames();
    frames.install();
    const offsets = new Map([
      ["Home", { left: 100, width: 70 }],
      ["New chat", { left: 174, width: 130 }],
      ["New tab", { left: 308, width: 90 }],
    ]);
    const left = vi
      .spyOn(HTMLElement.prototype, "offsetLeft", "get")
      .mockImplementation(function (this: HTMLElement) {
        return offsets.get(this.getAttribute("aria-label") ?? "")?.left ?? 0;
      });
    const width = vi
      .spyOn(HTMLElement.prototype, "offsetWidth", "get")
      .mockImplementation(function (this: HTMLElement) {
        return offsets.get(this.getAttribute("aria-label") ?? "")?.width ?? 0;
      });
    try {
      renderApp();
      await screen.findByTestId("home-view");
      const tablist = screen.getByRole("tablist", { name: "Tabs" });
      const pill = tablist.querySelector(".rd-tab-pill") as HTMLElement;
      expect(tablist.querySelectorAll(".rd-tab-pill")).toHaveLength(1);
      expect(tablist.firstElementChild).toBe(pill);
      expect(pill.getAttribute("aria-hidden")).toBe("true");
      expect(pill.tagName).toBe("SPAN");
      frames.flush();
      expect(pill.style.left).toBe("100px");
      expect(pill.style.width).toBe("70px");

      fireEvent.click(screen.getByRole("button", { name: "New chat" }));
      frames.flush();
      expect(pill.style.left).toBe("174px");
      expect(pill.style.width).toBe("130px");

      const before = frames.pending();
      const observer = observerFor(".rd-tabs");
      offsets.set("New chat", { left: 20, width: 200 });
      act(() => {
        for (let index = 0; index < 20; index += 1) observer.trigger();
      });
      expect(frames.pending() - before).toBe(1);
      frames.flush();
      expect(pill.style.left).toBe("20px");
      expect(pill.style.width).toBe("200px");
    } finally {
      left.mockRestore();
      width.mockRestore();
    }
  });

  it("shows the folder in every chat tab, with Chats for a default-folder chat, and none on a New tab", async () => {
    renderApp();
    await screen.findByTestId("home-view");
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    await screen.findByTestId("new-tab-page");

    const chatTab = screen.getByRole("tab", { name: "New chat" });
    expect(chatTab.querySelector(".rd-tab-proj")?.textContent).toBe("Chats");
    const newTab = screen.getByRole("tab", { name: "New tab" });
    expect(newTab.querySelector(".rd-tab-proj")).toBeNull();
    for (const tab of screen.getAllByRole("tab")) {
      if (tab.getAttribute("aria-label") === "New tab" || tab.getAttribute("aria-label") === "Home") {
        continue;
      }
      expect(tab.querySelector(".rd-tab-proj")).toBeTruthy();
    }
  });
});

describe("stage 61: the Settings sheet", () => {
  it("opens on General with six nav items, and switches pages", async () => {
    render(<Settings version="0.1.0" />);
    const nav = screen.getByRole("navigation", { name: "Settings sections" });
    const rows = within(nav).getAllByRole("button");
    expect(rows.map((row) => row.textContent)).toEqual([
      "General",
      "Models and keys",
      "Skills",
      "MCP servers",
      "Appearance",
      "About",
    ]);
    expect(rows[0]?.getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("heading", { name: "General" })).toBeTruthy();

    fireEvent.click(rows[1]!);
    expect(rows[1]?.getAttribute("aria-current")).toBe("page");
    expect(rows[0]?.getAttribute("aria-current")).toBeNull();
    expect(screen.getByRole("heading", { name: "Models and keys" })).toBeTruthy();

    fireEvent.click(rows[4]!);
    expect(rows[4]?.getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("heading", { name: "Appearance" })).toBeTruthy();
  });

  it("opens Models and keys from each OpenRouter and Ollama Manage button", async () => {
    render(<Settings version="0.1.0" />);
    const openRouterRow = screen.getByText("OpenRouter").closest(".rd-set") as HTMLElement;
    fireEvent.click(within(openRouterRow).getByRole("button", { name: "Manage" }));
    expect(screen.getByRole("heading", { name: "Models and keys" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "General" }));
    const ollamaRow = screen.getByText("Ollama").closest(".rd-set") as HTMLElement;
    fireEvent.click(within(ollamaRow).getByRole("button", { name: "Manage" }));
    expect(screen.getByRole("heading", { name: "Models and keys" })).toBeTruthy();
  });

  it("toggles Name chats for me and Let the model use helpers switches", async () => {
    hydratePrefs({});
    render(<Settings version="0.1.0" />);
    const naming = screen.getByRole("switch", { name: "Name chats for me" });
    expect(naming.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(naming);
    expect(naming.getAttribute("aria-checked")).toBe("false");
    expect(prefsSnapshot()["grapple.chatNaming.v1"]).toBe("off");
    fireEvent.click(naming);
    expect(naming.getAttribute("aria-checked")).toBe("true");
    expect(prefsSnapshot()["grapple.chatNaming.v1"]).toBe("auto");

    const helpers = screen.getByRole("switch", { name: "Let the model use helpers" });
    expect(helpers.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(helpers);
    expect(helpers.getAttribute("aria-checked")).toBe("false");
    expect(JSON.parse(prefsSnapshot()["grapple.helpers.v1"]!)).toEqual({
      on: false,
      models: [],
    });
  });

  it("always opens on General and returns focus to the profile button on Close and Escape", async () => {
    renderApp();
    await screen.findByTestId("home-view");
    const profile = screen.getByRole("button", { name: "Profile: Personal" });

    fireEvent.click(profile);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Settings" }));
    let dialog = await screen.findByRole("dialog", { name: "Settings" });
    expect(dialog.classList.contains("rd-sheet--settings")).toBe(true);
    fireEvent.click(within(dialog).getByRole("button", { name: "Models and keys" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Close settings" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull());
    expect(document.activeElement).toBe(profile);

    fireEvent.click(profile);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Settings" }));
    dialog = await screen.findByRole("dialog", { name: "Settings" });
    expect(within(dialog).getByRole("heading", { name: "General" })).toBeTruthy();
    expect(
      within(dialog).getByRole("button", { name: "General" }).getAttribute("aria-current"),
    ).toBe("page");
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull());
    expect(document.activeElement).toBe(profile);
  });

  it("opens Edit profile from the profile row's Change button", async () => {
    renderApp();
    await screen.findByTestId("home-view");
    fireEvent.click(screen.getByRole("button", { name: "Profile: Personal" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Settings" }));
    const dialog = await screen.findByRole("dialog", { name: "Settings" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Change" }));
    expect(await screen.findByRole("dialog", { name: "Edit profile" })).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull());
  });

  it("shows the profile menu with name over path and the Settings shortcut", async () => {
    renderApp();
    await screen.findByTestId("home-view");
    fireEvent.click(screen.getByRole("button", { name: "Profile: Personal" }));
    const menu = await screen.findByRole("menu", { name: "Profile menu" });
    const row = within(menu).getAllByRole("menuitemradio")[0]!;
    const text = row.querySelector(".rd-prof-text") as HTMLElement;
    expect(text.querySelector(".rd-prof-name")?.textContent).toBe("Personal");
    expect(text.querySelector(".rd-prof-root")?.textContent).toBe("~/Documents/Grapple");
    const settings = within(menu).getByRole("menuitem", { name: /Settings/ });
    expect(settings.querySelector(".rd-menu-k")?.textContent).toBe("⌘,");
  });
});

describe("stage 61: lagless resizing", () => {
  it("batches 20 composer ResizeObserver callbacks into one measure per frame and skips under 1px", () => {
    const frames = manualFrames();
    frames.install();
    let available = 310;
    Object.defineProperty(HTMLElement.prototype, "clientWidth", {
      configurable: true,
      get(this: HTMLElement) {
        return this.classList.contains("t-composer") ? available : 0;
      },
    });
    const widths: Record<string, number> = { "0": 500, "1": 420, "2": 300, "3": 240, "4": 180 };
    let rowMeasures = 0;
    const rowWidth = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        const row = this.parentElement;
        if (row?.classList.contains("t-composer-row")) {
          rowMeasures += 1;
          const needed = widths[row.getAttribute("data-fit") ?? "0"] ?? 0;
          return {
            width: needed / Math.max(1, row.children.length),
            height: 0,
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            x: 0,
            y: 0,
            toJSON: () => ({}),
          } as DOMRect;
        }
        return { width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, x: 0, y: 0 } as DOMRect;
      });
    try {
      const view = render(
        <PromptComposer
          value=""
          onChange={() => {}}
          onSubmit={() => {}}
          placeholder="Message"
          model={OPUS}
          onModelChange={() => {}}
          onOpenSettings={() => {}}
          toolsEnabled={false}
          onToolsChange={() => {}}
          webEnabled={false}
          onWebChange={() => {}}
        />,
      );
      const row = document.querySelector(".t-composer-row") as HTMLElement;
      expect(row.getAttribute("data-fit")).toBe("2");
      const perPass = 6 * row.children.length;
      const observer = observerFor(".t-composer");
      rowMeasures = 0;
      available = 320;

      act(() => {
        for (let index = 0; index < 20; index += 1) observer.trigger();
      });
      expect(rowMeasures).toBe(0);
      frames.flush();
      expect(rowMeasures).toBe(perPass);

      rowMeasures = 0;
      available = 320.4;
      act(() => observer.trigger());
      frames.flush();
      expect(rowMeasures).toBe(0);

      available = 322;
      act(() => observer.trigger());
      frames.flush();
      expect(rowMeasures).toBe(perPass);

      rowMeasures = 0;
      frames.install();
      act(() => observer.trigger());
      expect(frames.pending()).toBe(1);
      view.unmount();
      expect(frames.pending()).toBe(0);
    } finally {
      rowWidth.mockRestore();
      Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
    }
  });
});
