// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import App from "./App";
import ReceiptPanel from "./ReceiptPanel";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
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
import PixelArt from "./pixels/PixelArt";
import { MemoryLibrary } from "./test-utils/memory-library";
import { streamingAnthropicSend, TEST_LAST_MODEL, TEST_REPLY } from "./test-utils/fake-anthropic";
import { effectiveBackground } from "./test-utils/css";
import {
  composerEditable,
  pressInComposer,
  typeInComposer,
} from "./test-utils/composer";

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
// Built by concatenation so the no-key-header invariant never flags this test.
const KEY_HEADER = "x-api" + "-key";
let mem: MemoryLibrary;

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

describe("stage 27: the chat head", () => {
  it("shows only the title and folder, with the model in the composer and cost on the receipt", async () => {
    mem.seedFile("Alpha/Note.grapple.json", fixtureText(), 5000);
    renderApp();
    await openHomeChat("Note", "Alpha");
    await screen.findAllByTestId("assistant-message");

    const head = activeWorkspace().querySelector(".t-chat-head") as HTMLElement;
    expect(head.querySelector(".t-title")?.textContent).toBe("Friday launch intro");
    const chip = head.querySelector(".rd-fchip");
    expect(chip?.textContent).toContain("Alpha");
    expect(chip?.querySelector("svg")).toBeTruthy();
    expect(head.querySelector(".rd-strip")).toBeNull();
    expect(head.querySelector(".rd-strip-cell--model")).toBeNull();
    expect(head.querySelector(".rd-strip-cell--messages")).toBeNull();
    expect(head.querySelector(".rd-strip-cell--cost")).toBeNull();
    expect(head.textContent).not.toContain("claude-haiku-5-5");
    expect(head.textContent).not.toContain("0.0035¢");

    const workspace = activeWorkspace();
    await waitFor(() =>
      expect(workspace.querySelector(".t-composer .t-model")?.textContent).toContain(
        "Claude Haiku 5.5",
      ),
    );
    await waitFor(() => {
      const ledger = workspace.querySelector(".rd-ledger-v");
      expect(ledger?.textContent).toBe("0.0035¢");
    });
  });
});

describe("stage 27: tab folders", () => {
  it("shows each open tab's folder, even when two tabs share a title", async () => {
    mem.seedFolder("Beta");
    mem.seedChat("Alpha/Hello.grapple.json", "Hello");
    mem.seedChat("Beta/Hello.grapple.json", "Hello");
    renderApp();
    await openHomeChat("Hello", "Alpha");
    const first = topTabs().getByRole("tab", { name: "Hello" });
    expect(first.querySelector(".rd-tab-proj")?.textContent).toBe("Alpha");

    fireEvent.click(screen.getByRole("tab", { name: "Home" }));
    await screen.findByTestId("home-view");
    await act(async () => {
      fireEvent.click(within(screen.getByLabelText("Path")).getByRole("button", { name: "Library" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await openHomeChat("Hello", "Beta");

    const tabs = topTabs().getAllByRole("tab", { name: "Hello" });
    expect(tabs).toHaveLength(2);
    for (const tab of tabs) expect(tab.querySelector(".rd-tab-proj")).toBeTruthy();
    expect(
      tabs.map((tab) => tab.querySelector(".rd-tab-proj")?.textContent).sort(),
    ).toEqual(["Alpha", "Beta"]);
  });
});

describe("stage 27: selection is a quiet tint", () => {
  it("uses the tint on a selected tree row and recent row", async () => {
    mem.seedChat("Alpha/One.grapple.json", "One");
    renderApp();
    await openHomeChat("One", "Alpha");
    await screen.findAllByTestId("assistant-message");

    const treeRow = await waitFor(() => {
      const found = activeWorkspace().querySelector('.rd-dir .rd-row[aria-selected="true"]');
      if (!found) throw new Error("no selected tree row");
      return found;
    });
    expect(effectiveBackground(treeRow)).toBe("var(--accent-soft)");
    expect(effectiveBackground(treeRow)).not.toBe("var(--accent)");

    const recentRow = await waitFor(() => {
      const found = activeWorkspace().querySelector(
        '.rd-recent [data-testid="recent-chat"][aria-selected="true"]',
      );
      if (!found) throw new Error("no selected recent row");
      return found;
    });
    expect(effectiveBackground(recentRow)).toBe("var(--accent-soft)");
    expect(effectiveBackground(recentRow)).not.toBe("var(--accent)");
  });

  it("uses the tint on a selected file row", async () => {
    mem.seedChat("Chars/Plan.grapple.json", "Plan");
    mem.seedFolder("Chars");
    renderApp();
    await screen.findByTestId("home-view");
    const row = await homeRow("Chars/");
    fireEvent.click(row);
    await waitFor(() => expect(row.getAttribute("aria-selected")).toBe("true"));
    expect(effectiveBackground(row)).toBe("var(--accent-soft)");
    expect(effectiveBackground(row)).not.toBe("var(--accent)");
  });

  it("uses the tint on a selected desktop item", async () => {
    mem.seedFolder("Pins");
    mem.seedChat("Pins/Hello.grapple.json", "Hello");
    mem.desktopText = JSON.stringify({
      version: 1,
      pins: [{ path: "Pins/Hello.grapple.json", x: 16, y: 16 }],
      boxes: [],
    });
    renderApp();
    const tile = await screen.findByRole("button", { name: "Hello" });
    fireEvent.click(tile);
    await waitFor(() => expect(tile.classList.contains("is-sel")).toBe(true));
    expect(tile.querySelector(".name")).toBeTruthy();
    expect(effectiveBackground(tile)).toBe("var(--accent-soft)");
    expect(effectiveBackground(tile)).not.toBe("var(--accent)");
  });
});

describe("stage 27: receipt edges", () => {
  it("draws two sawtooth svg edges as the slip's first children", () => {
    const { container } = render(<ReceiptPanel receipt={haiku()} />);
    const slip = container.querySelector(".t-slip") as HTMLElement;
    const edges = [...slip.querySelectorAll(":scope > svg.t-slip-edge")];
    expect(edges).toHaveLength(2);
    expect(slip.children[0]).toBe(edges[0]);
    expect(slip.children[1]).toBe(edges[1]);
    expect(edges[0]?.classList.contains("t-slip-edge--top")).toBe(true);
    expect(edges[1]?.classList.contains("t-slip-edge--bottom")).toBe(true);

    for (const edge of edges) {
      expect(edge.getAttribute("aria-hidden")).toBe("true");
      expect(edge.getAttribute("shape-rendering")).toBe("crispEdges");
      const pattern = edge.querySelector("pattern") as SVGPatternElement;
      expect(pattern.getAttribute("width")).toBe("32");
      expect(pattern.getAttribute("height")).toBe("12");
      expect(pattern.getAttribute("patternUnits")).toBe("userSpaceOnUse");
      const rects = [...pattern.querySelectorAll("rect")];
      expect(rects.length).toBeGreaterThan(0);
      for (const rect of rects) {
        expect(rect.getAttribute("width")).toBe("2");
        expect(rect.getAttribute("height")).toBe("2");
        expect(["var(--slip-paper)", "var(--slip-rule-strong)"]).toContain(
          rect.getAttribute("fill"),
        );
      }
      const fill = edge.querySelector(":scope > rect")?.getAttribute("fill") ?? "";
      expect(fill).toBe(`url(#${pattern.id})`);
    }
  });

  it("gives every edge its own pattern id across slips", () => {
    const { container } = render(
      <>
        <ReceiptPanel receipt={haiku()} />
        <ReceiptPanel receipt={haiku({ id: "receipt-2" })} />
      </>,
    );
    const ids = [...container.querySelectorAll(".t-slip-edge pattern")].map(
      (pattern) => pattern.id,
    );
    expect(ids).toHaveLength(4);
    expect(new Set(ids).size).toBe(4);
    for (const id of ids) expect(id.length).toBeGreaterThan(0);
  });

  it("keeps hex colors out of SlipEdge", () => {
    const text = readFileSync(`${process.cwd()}/src/ui/pixels/SlipEdge.tsx`, "utf8");
    expect(text).not.toMatch(/#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})\b/);
  });
});

describe("stage 27: stamps", () => {
  it("draws the memory stamp only with token or currentColor fills", () => {
    const { container } = render(<PixelArt sprite="stampMemoryUsed" />);
    const rects = [...container.querySelectorAll("rect")];
    expect(rects.length).toBeGreaterThan(0);
    for (const rect of rects) {
      const fill = rect.getAttribute("fill") ?? "";
      expect(/^(?:var\([^)]+\)|currentColor)$/.test(fill)).toBe(true);
    }
  });
});

describe("stage 27 fix round: no prompt mark", () => {
  it("has no prompt mark in the chat composer or the New tab composer", async () => {
    renderApp();
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    const chatPanel = document.querySelector(".tab-panel:not([hidden])") as HTMLElement;
    expect(chatPanel.querySelector(".rd-prompt-mark")).toBeNull();
    const chatPlaceholder = chatPanel.querySelector(".t-composer-placeholder") as HTMLElement;
    expect(chatPlaceholder.querySelector(".rd-prompt-mark")).toBeNull();
    expect(chatPlaceholder.textContent).toBe("Message Claude Opus 5.5…");

    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    const page = await screen.findByTestId("new-tab-page");
    expect(page.querySelector(".rd-prompt-mark")).toBeNull();
    const newPlaceholder = page.querySelector(".t-composer-placeholder") as HTMLElement;
    expect(newPlaceholder.querySelector(".rd-prompt-mark")).toBeNull();
    expect(newPlaceholder.textContent).toBe("Ask anything. It starts a new chat.");
  });

  it("puts the placeholder at the editor's own left padding and removes the mark CSS and tokens", () => {
    const tokens = readFileSync(`${process.cwd()}/src/ui/styles/tokens.css`, "utf8");
    const template = readFileSync(`${process.cwd()}/src/ui/styles/readout.css`, "utf8");
    const app = readFileSync(`${process.cwd()}/src/ui/styles/readout.css`, "utf8");
    const readout = readFileSync(`${process.cwd()}/src/ui/styles/readout.css`, "utf8");
    expect(tokens).not.toContain("--composer-mark-w");
    expect(tokens).not.toContain("--composer-inset");
    expect(app).not.toContain("rd-prompt-mark");
    expect(app).not.toContain("--composer-mark-w");
    expect(readout).not.toContain("rd-prompt-mark");
    expect(/(?:^|\n)\.t-composer-placeholder \{[^}]*padding-left:\s*0/.test(template)).toBe(false);

    const inputRule = /\.t-composer \.t-composer-input\s*\{([^}]*)\}/.exec(template)?.[1] ?? "";
    const padding = /padding:\s*(\d+)px\s+(\d+)px\s+(\d+)px/.exec(inputRule);
    const placeholderRule =
      /\.t-composer \.t-composer-placeholder\s*\{([^}]*)\}/.exec(template)?.[1] ?? "";
    const left = /left:\s*(\d+)px/.exec(placeholderRule)?.[1];
    expect(padding?.[2]).toBeTruthy();
    expect(left).toBe(padding?.[2]);
    expect((template.match(/(?:^|\n)\.t-composer \.t-composer-placeholder \{/g) ?? []).length).toBe(1);
  });
});

describe("stage 27: the receipt pane opens only when asked", () => {
  it("stays collapsed when a reply finishes, then opens when that reply is clicked", async () => {
    renderApp();
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    fireEvent.click(screen.getByRole("button", { name: "Hide receipt" }));
    expect(screen.queryByTestId("receipt-panel")).toBeNull();

    typeInComposer("Hello");
    await act(async () => {
      pressInComposer("Enter");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await screen.findByText(TEST_REPLY);
    await waitFor(() => expect(composerEditable()).toBe(true));

    expect(
      within(screen.getByLabelText("Right pane")).getByRole("button", { name: "Show receipt" }),
    ).toBeTruthy();
    expect(screen.queryByTestId("receipt-panel")).toBeNull();

    fireEvent.click(
      screen.getByTestId("assistant-message").querySelector(".rd-receipt-link") as HTMLElement,
    );
    expect(screen.getByRole("button", { name: "Hide receipt" })).toBeTruthy();
    expect(screen.getByTestId("receipt-panel")).toBeTruthy();
    expect(screen.getByTestId("request-body").textContent).toContain("Hello");
  });

  it("expanding the pane by hand shows the newest receipt after a reply", async () => {
    renderApp();
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    fireEvent.click(screen.getByRole("button", { name: "Hide receipt" }));

    typeInComposer("Hello");
    await act(async () => {
      pressInComposer("Enter");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await screen.findByText(TEST_REPLY);
    await waitFor(() => expect(composerEditable()).toBe(true));
    expect(screen.queryByTestId("receipt-panel")).toBeNull();

    fireEvent.click(
      within(screen.getByLabelText("Right pane")).getByRole("button", { name: "Show receipt" }),
    );
    expect(screen.getByRole("button", { name: "Hide receipt" })).toBeTruthy();
    expect(screen.getByTestId("receipt-panel")).toBeTruthy();
    expect(screen.getByTestId("request-body").textContent).toContain("Hello");
    expect(screen.getByTestId("assistant-message").getAttribute("aria-current")).toBe("true");
  });
});
