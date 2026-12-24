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
import { hydratePrefs, loadLastModel } from "./prefs";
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
const FIXTURE = `${process.cwd()}/tests/fixtures/chat-v1.grapple.json`;
const fixtureText = () => readFileSync(FIXTURE, "utf8");
let mem: MemoryLibrary;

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

function fileRow(name: string): Promise<HTMLElement> {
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

async function openChatFromHome(folder: string | null, name: string): Promise<void> {
  if (folder !== null) {
    fireEvent.doubleClick(await fileRow(folder));
  }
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

function topTabs() {
  return within(screen.getByRole("tablist", { name: "Tabs" }));
}

beforeEach(() => {
  window.localStorage.clear();
  window.localStorage.setItem("grapple.lastModel.v1", TEST_LAST_MODEL);
  clearChatFactsCache();
  mem = new MemoryLibrary();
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

describe("stage 25: recent chats in the left column", () => {
  it("shows under the tree, tags rows outside the active folder, and drops a trashed chat", async () => {
    mem.seedFolder("Alpha");
    mem.seedFolder("Alpha/Sub");
    mem.seedFolder("Beta");
    mem.seedChat("Alpha/One.grapple.json", "One", undefined, 5000);
    mem.seedChat("Alpha/Sub/Deep.grapple.json", "Deep", undefined, 4000);
    mem.seedChat("Beta/Two.grapple.json", "Two", undefined, 3000);
    renderApp();
    await openChatFromHome("Alpha", "One");

    const workspace = activeWorkspace();
    const split = workspace.querySelector(".rd-left-split") as HTMLElement;
    expect(split).toBeTruthy();
    expect(split.querySelector(".rd-recent")).toBeTruthy();
    expect(split.querySelector(".rd-dir")?.closest("section")).toBeTruthy();

    const recent = split.querySelector(".rd-recent") as HTMLElement;
    const rows = await waitFor(() => {
      const found = [...recent.querySelectorAll('[data-testid="recent-chat"]')];
      if (found.length < 3) throw new Error("Recent rows are not ready");
      return found;
    });
    const byName = (name: string): HTMLElement =>
      rows.find((row) => row.getAttribute("data-name") === name) as HTMLElement;
    expect(byName("One").querySelector(".rd-row-tag")).toBeNull();
    expect(byName("Deep").querySelector(".rd-row-tag")).toBeNull();
    expect(byName("Two").querySelector(".rd-row-tag")?.textContent).toBe("Beta");

    fireEvent.contextMenu(byName("Two"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Move to Trash" }));
    await waitFor(() => expect(mem.has("Beta/Two.grapple.json")).toBe(false));
    await waitFor(() =>
      expect(
        [...recent.querySelectorAll('[data-testid="recent-chat"]')].some(
          (row) => row.getAttribute("data-name") === "Two",
        ),
      ).toBe(false),
    );
  });
});

describe("stage 25: the Readout chat", () => {
  it("draws meta lines with no dots, and marks the receipt's reply with aria-current", async () => {
    mem.seedFolder("Alpha");
    mem.seedFile("Alpha/Note.grapple.json", fixtureText(), 5000);
    renderApp();
    await openChatFromHome("Alpha", "Note");
    const replies = await screen.findAllByTestId("assistant-message");

    const metas = [...activeWorkspace().querySelectorAll(".rd-msg-meta")];
    expect(metas.length).toBeGreaterThan(0);
    for (const meta of metas) {
      expect(meta.textContent).not.toContain(" · ");
      expect(meta.textContent).not.toContain("•");
    }
    expect(metas.some((meta) => (meta.textContent ?? "").includes("you"))).toBe(true);
    const replyMeta = replies[1]?.querySelector(".rd-msg-meta") as HTMLElement;
    expect(replyMeta.textContent).toContain("Claude Haiku 5.5");
    expect(replyMeta.textContent).toContain("0.0035¢");
    expect(replies[1]?.getAttribute("aria-current")).toBe("true");
    expect(replies[0]?.getAttribute("aria-current")).toBeNull();

    fireEvent.click(replies[0]!.querySelector(".rd-receipt-link") as HTMLElement);
    await waitFor(() => expect(replies[0]?.getAttribute("aria-current")).toBe("true"));
    expect(replies[1]?.getAttribute("aria-current")).toBeNull();
  });

  it("shows the cursor on the Grappling line", async () => {
    const gate = gatedSleep();
    renderApp(makeDeps({ sleep: gate.sleep }));
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    typeInComposer("Hello");
    await act(async () => {
      pressInComposer("Enter");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(await screen.findByText("Grappling Claude Opus 5.5…")).toBeTruthy();
    const status = document.querySelector(".rd-status") as HTMLElement;
    expect(status).toBeTruthy();
    expect(status.querySelector(".rd-cursor")).toBeTruthy();
    expect(status.querySelector(".t-sr")?.textContent).toBe("Grappling Claude Opus 5.5…");

    await act(async () => {
      gate.auto();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  });

  it("picking a model in one chat makes the next New tab start on it", async () => {
    vi.mocked(keyStatus).mockImplementation(async (provider: string) => provider === "anthropic");
    renderApp();
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));

    fireEvent.click(document.querySelector(".t-model") as HTMLButtonElement);
    fireEvent.click(await screen.findByRole("option", { name: /Claude Opus 5\.5/ }));
    expect(screen.getByRole("button", { name: /Claude Opus 5\.5/ })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    const page = await screen.findByTestId("new-tab-page");
    await waitFor(() =>
      expect(within(page).getByRole("button", { name: /Claude Opus 5\.5/ })).toBeTruthy(),
    );
    expect(loadLastModel()).toEqual({ provider: "anthropic", id: "claude-opus-5-5" });
  });

  it("opens an existing chat on the model saved in its file", async () => {
    mem.seedFolder("Alpha");
    mem.seedFile("Alpha/Note.grapple.json", fixtureText(), 5000);
    hydratePrefs({
      "grapple.lastModel.v1": JSON.stringify({ provider: "anthropic", id: "claude-opus-5-5" }),
    });
    vi.mocked(keyStatus).mockImplementation(async (provider: string) => provider === "anthropic");
    renderApp();
    await openChatFromHome("Alpha", "Note");

    await waitFor(() =>
      expect(
        document.querySelector(".tab-panel:not([hidden]) .t-composer .t-model")?.textContent,
      ).toContain("Claude Haiku 5.5"),
    );
  });

  it("falls back to the default model when the stored value is broken", async () => {
    hydratePrefs({ "grapple.lastModel.v1": "{not json" });
    renderApp();
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    const page = await screen.findByTestId("new-tab-page");

    expect(within(page).getByRole("button", { name: /Pick a model/ })).toBeTruthy();
  });

  it("falls back to the default model when the provider has no key", async () => {
    hydratePrefs({
      "grapple.lastModel.v1": JSON.stringify({ provider: "anthropic", id: "claude-opus-5-5" }),
    });
    vi.mocked(keyStatus).mockResolvedValue(false);
    renderApp();
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    const page = await screen.findByTestId("new-tab-page");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(within(page).getByRole("button", { name: /Pick a model/ })).toBeTruthy();
  });

  it("titles the slip Receipt #2 for the second reply and keeps the receipt's payload", async () => {
    mem.seedFolder("Alpha");
    mem.seedFile("Alpha/Note.grapple.json", fixtureText(), 5000);
    renderApp();
    await openChatFromHome("Alpha", "Note");
    await screen.findAllByTestId("assistant-message");

    const title = await waitFor(() => {
      const found = document.querySelector(".rd-slip-title");
      if (!found) throw new Error("No slip title");
      return found as HTMLElement;
    });
    expect(title.textContent).toContain("Receipt #2");
    expect(title.querySelector("span")?.textContent).toBe("Receipt #2");
    const stored = JSON.parse(fixtureText()) as {
      receipts: Record<string, { request: { body: string } }>;
    };
    expect(screen.getByTestId("request-body").textContent).toBe(
      stored.receipts["receipt-claude"]?.request.body,
    );
    expect(screen.getByText("key guard on")).toBeTruthy();
    expect(screen.queryByText("cache hit")).toBeNull();
    expect(topTabs().getByRole("tab", { name: "Friday launch intro" })).toBeTruthy();
  });
});
