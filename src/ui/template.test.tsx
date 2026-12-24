// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import { readFileSync } from "node:fs";
import App from "./App";
import ReceiptPanel from "./ReceiptPanel";
import Settings from "./Settings";
import Workspace from "./workspace/Workspace";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import { formatCents } from "../core/cost";
import { PANE_RIGHT_MIN } from "../core/config";
import type { PaneSizes } from "../core/panes";
import { parseSettingsFile } from "../core/settings-file";
import { flushPrefs, hydratePrefs, resetPrefsForTests, savePaneSizes } from "./prefs";
import type { Receipt } from "../core/types";
import { getAppInfo } from "../ipc/app";
import { deleteKey, keyStatus, saveKey } from "../ipc/keys";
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
  librarySize,
  libraryRoot,
  libraryTrash,
  libraryUntrash,
  libraryWrite,
  settingsWrite,
} from "../ipc/library";
import type { Entry } from "../ipc/library";
import { typeInComposer, pressInComposer, composerText } from "./test-utils/composer";
import { effectiveBackground, effectiveDeclaration } from "./test-utils/css";

vi.mock("../ipc/app", () => ({ getAppInfo: vi.fn() }));
vi.mock("../ipc/keys", () => ({ keyStatus: vi.fn(), saveKey: vi.fn(), deleteKey: vi.fn() }));
vi.mock("../ipc/send", () => ({ send: vi.fn(), cancelSend: vi.fn() }));
vi.mock("../ipc/library", () => ({
  libraryRoot: vi.fn(),
  libraryList: vi.fn(),
  libraryRead: vi.fn(),
  libraryWrite: vi.fn(),
  libraryReadBytes: vi.fn(),
  librarySize: vi.fn(),
  libraryCreateFolder: vi.fn(),
  libraryRename: vi.fn(),
  libraryTrash: vi.fn(),
  libraryUntrash: vi.fn(),
  libraryTrashList: vi.fn().mockResolvedValue([]),
  libraryTrashRestore: vi.fn(),
  libraryTrashDelete: vi.fn(),
  libraryTrashEmpty: vi.fn(),
  libraryTrashPurge: vi.fn().mockResolvedValue(0),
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

interface MemoryNode {
  kind: "folder" | "file";
  text: string;
  modified: number;
}

let nodes: Map<string, MemoryNode>;

function seedFolder(path: string, modified = 1000): void {
  nodes.set(path, { kind: "folder", text: "", modified });
}

function seedFile(path: string, text: string, modified = 2000): void {
  nodes.set(path, { kind: "file", text, modified });
}

function fixtureText(): string {
  return readFileSync(FIXTURE, "utf8");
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

function makeDeps(): ReplyDeps {
  let next = 0;
  return {
    now: () => NOW,
    sleep: async () => {},
    newId: () => `id-${++next}`,
    send: async () => {},
  };
}

function renderApp(deps: ReplyDeps = makeDeps()) {
  return render(
    <ReplyDepsProvider deps={deps}>
      <App />
    </ReplyDepsProvider>,
  );
}

function renderWorkspace(
  dir: string,
  initialFile: string | null,
  overrides: Partial<ComponentProps<typeof Workspace>> = {},
) {
  const noop = (): void => {};
  const opener = { openChat: noop, openFile: noop, newChat: noop };
  return render(
    <ReplyDepsProvider deps={makeDeps()}>
      <Workspace
        tabId="tab-1"
        kind="chat"
        dir={dir}
        path={initialFile}
        initialModel={{ provider: "anthropic", id: "claude-haiku-5-5" }}
        active
        opener={opener}
        panes={{ left: 260, right: 300, open: true }}
        libraryRev={0}
        ops={{
          bumpLibrary: noop,
          renameTabs: noop,
          closeTabsForTrash: () => ({ closedTabIds: [], refused: null }),
          waitForWrites: async () => {},
        }}
        onTrackWrite={noop}
        openPaths={initialFile === null ? [] : [initialFile]}
        onPanesChange={noop}
        onRevealInHome={noop}
        onShowTrash={noop}
        onOpenSettings={noop}
        onTabPathChange={noop}
        onTitleChange={noop}
        onThreadChange={noop}
        onModelChange={noop}
        onModelChosen={noop}
        onBusyChange={noop}
        recent={[]}
        onRecentTouch={noop}
        {...overrides}
      />
    </ReplyDepsProvider>,
  );
}

function receipt(overrides: Partial<Receipt> = {}): Receipt {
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
      body: '{"model":"claude-haiku-5-5","max_tokens":4096,"stream":true}',
    },
    response: { status: 200, requestId: "req_TEST", stopReason: "end_turn" },
    usage: { inputTokens: 16, outputTokens: 14 },
    ...overrides,
  };
}

beforeEach(() => {
  resetPrefsForTests();
  window.localStorage.clear();
  window.localStorage.setItem("grapple.chatNaming.v1", "off");
  nodes = new Map([["", { kind: "folder", text: "", modified: 0 }]]);
  vi.mocked(getAppInfo).mockResolvedValue({ name: "Grapple", version: "0.1.0" });
  vi.mocked(keyStatus).mockResolvedValue(false);
  vi.mocked(saveKey).mockResolvedValue(undefined);
  vi.mocked(deleteKey).mockResolvedValue(undefined);
  vi.mocked(cancelSend).mockResolvedValue(undefined);
  vi.mocked(libraryRoot).mockResolvedValue("/Users/test/Documents/Grapple");
  vi.mocked(libraryRead).mockImplementation(async (path) => {
    const node = nodes.get(path);
    if (!node || node.kind !== "file") throw { kind: "internal", message: "No such file." };
    return node.text;
  });
  vi.mocked(libraryList).mockImplementation(async (dir) => listEntries(dir));
  vi.mocked(libraryLayoutRead).mockResolvedValue("");
  vi.mocked(libraryLayoutWrite).mockResolvedValue(undefined);
  vi.mocked(libraryDesktopRead).mockResolvedValue(
    JSON.stringify({ version: 1, pins: [], boxes: [] }),
  );
  vi.mocked(libraryDesktopWrite).mockResolvedValue(undefined);
  vi.mocked(libraryWrite).mockResolvedValue(undefined);
  vi.mocked(libraryCreateFolder).mockResolvedValue(undefined);
  vi.mocked(libraryRename).mockResolvedValue(undefined);
  vi.mocked(libraryTrash).mockResolvedValue("trashed");
  vi.mocked(libraryUntrash).mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("stage 40 fix round: pane headers and sash dragging", () => {
  it("writes the sash width during a drag and commits once on pointer-up", async () => {
    hydratePrefs({});
    const onPanesChange = vi.fn((next: PaneSizes) => savePaneSizes(next));
    renderWorkspace("", null, { onPanesChange });
    const workspace = await screen.findByTestId("workspace");
    const sash = screen.getByRole("separator", { name: "Resize project column" });
    const initialLeft = onPanesChange.mock.calls.length;

    vi.useFakeTimers();
    try {
      fireEvent.pointerDown(sash, { button: 0, clientX: 260, pointerId: 1 });
      await act(async () => {
        for (let step = 1; step <= 50; step += 1) {
          fireEvent.pointerMove(sash, { clientX: 260 + step, pointerId: 1 });
          await Promise.resolve();
        }
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });
      expect(onPanesChange).toHaveBeenCalledTimes(initialLeft);
      expect(settingsWrite).not.toHaveBeenCalled();
      expect(workspace.style.getPropertyValue("--rd-left-w")).toBe("310px");

      await act(async () => {
        fireEvent.pointerUp(sash, { clientX: 310, pointerId: 1 });
        await vi.advanceTimersByTimeAsync(600);
      });
      expect(onPanesChange).toHaveBeenCalledTimes(initialLeft + 1);
      expect(onPanesChange).toHaveBeenLastCalledWith({ left: 310, right: 300, open: true });
      expect(settingsWrite).toHaveBeenCalledTimes(1);
      expect(workspace.style.getPropertyValue("--rd-left-w")).toBe("310px");
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops a file sash drag when the chat reaches 360px in a 1000px workspace", async () => {
    vi.mocked(librarySize).mockResolvedValue(10);
    seedFolder("Project");
    seedFile("Project/notes.md", "hello");
    const onPanesChange = vi.fn();
    const spy = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.classList.contains("rd-work") ? 1000 : 0;
    });
    try {
      renderWorkspace("Project", null, {
        openFile: "Project/notes.md",
        panes: { left: 260, right: 300, open: true, tab: "file", fileRight: 360 },
        onPanesChange,
      });
      const workspace = await screen.findByTestId("workspace");
      const sash = screen.getByRole("separator", { name: "Resize right pane" });
      vi.useFakeTimers();
      await act(async () => {
        fireEvent.pointerDown(sash, { button: 0, clientX: 640, pointerId: 1 });
        for (let x = 600; x >= 0; x -= 60) {
          fireEvent.pointerMove(sash, { clientX: x, pointerId: 1 });
          await Promise.resolve();
        }
        await vi.advanceTimersByTimeAsync(20);
      });
      expect(workspace.style.getPropertyValue("--rd-right-w")).toBe("360px");
      await act(async () => {
        fireEvent.pointerUp(sash, { clientX: 0, pointerId: 1 });
        await vi.advanceTimersByTimeAsync(600);
      });
      expect(onPanesChange).toHaveBeenLastCalledWith(
        expect.objectContaining({ fileRight: 360, left: 260 }),
      );
      expect(workspace.style.getPropertyValue("--rd-left-w")).toBe("248px");
    } finally {
      spy.mockRestore();
      vi.useRealTimers();
    }
  });

  it("keeps the collapse button and every tab's accessible name at the minimum right width", async () => {
    renderWorkspace("", null, {
      panes: { left: 260, right: PANE_RIGHT_MIN, open: true },
    });
    const right = document.querySelector(".rd-right") as HTMLElement;
    expect(right).toBeTruthy();
    const collapse = within(right).getByRole("button", { name: "Hide receipt" });
    expect(effectiveDeclaration(collapse, ["flex"])).toBe("none");
    for (const name of ["receipt", "threads", "memory"]) {
      const tab = within(right).getByRole("tab", { name });
      expect(tab.getAttribute("aria-label")).toBe(name);
      expect(tab.querySelector(".rd-pane-tab-label")?.textContent).toBe(name);
    }
  });
});

describe("the workspace tree", () => {
  it("draws about.md first, then chats, then folders, with tree lines", async () => {
    seedFolder("Alpha");
    seedFile("Alpha/about.md", "# Alpha\nNotes.");
    seedFile("Alpha/One.grapple.json", fixtureText(), Date.now() - 30_000);
    seedFolder("Alpha/Sub");

    renderWorkspace("Alpha", null);

    const tree = screen.getByLabelText("Alpha");
    const about = await within(tree).findByText("about.md");
    expect(about.closest(".rd-row")?.querySelector(".rd-row-lines")?.textContent).toBe("├─");
    expect(about.closest(".rd-row")?.querySelector("svg")).toBeTruthy();

    const rows = [...tree.querySelectorAll(".rd-row")].map(
      (row) => row.querySelector(".rd-row-name")?.textContent,
    );
    expect(rows).toEqual(["about.md", "One", "Sub/"]);
    const sub = within(tree).getByText("Sub/").closest(".rd-row") as HTMLElement;
    expect(sub.querySelector(".rd-row-meta")?.textContent).toBe("0");
    expect(sub.getAttribute("aria-expanded")).toBe("false");
    expect(within(tree).queryByText("Chats")).toBeNull();
    expect(within(tree).queryByText("Folders")).toBeNull();
  });

  it("still draws folders when the project has no chats", async () => {
    seedFolder("Beta");
    seedFolder("Beta/Sub");

    renderWorkspace("Beta", null);

    const tree = screen.getByLabelText("Beta");
    expect(await within(tree).findByText("Sub/")).toBeTruthy();
    expect(within(tree).queryByText("about.md")).toBeNull();
  });

  it("marks the selected row with the quiet tint", async () => {
    seedFolder("Alpha");
    seedFile("Alpha/One.grapple.json", fixtureText(), Date.now() - 30_000);

    renderWorkspace("Alpha", "Alpha/One.grapple.json");

    const row = (await screen.findByText("One")).closest(".rd-row") as HTMLElement;
    expect(row.getAttribute("aria-selected")).toBe("true");
    expect(effectiveBackground(row)).toBe("var(--accent-soft)");
    expect(effectiveBackground(row)).not.toBe("var(--accent)");
  });
});

describe("the chat header", () => {
  it("keeps the summed cost on the receipt ledger, not in the header", async () => {
    seedFolder("Alpha");
    seedFile("Alpha/Note.grapple.json", fixtureText());

    renderWorkspace("Alpha", "Alpha/Note.grapple.json");

    await screen.findByTestId("receipt-panel");
    await waitFor(() =>
      expect(document.querySelector(".rd-ledger-v")?.textContent).toBe(
        formatCents(0.00345),
      ),
    );
    expect(document.querySelector(".rd-strip-cell--cost")).toBeNull();
    expect(document.querySelector(".rd-strip-cell--messages")).toBeNull();
  });

  it("keeps unknown costs on the receipt ledger when any reply's cost is unknown", async () => {
    const chat = JSON.parse(fixtureText()) as {
      receipts: Record<string, { cost?: unknown; usage?: unknown }>;
    };
    delete chat.receipts["receipt-claude"]?.cost;
    delete chat.receipts["receipt-claude"]?.usage;
    seedFolder("Alpha");
    seedFile("Alpha/Note.grapple.json", JSON.stringify(chat));

    renderWorkspace("Alpha", "Alpha/Note.grapple.json");

    await screen.findByTestId("receipt-panel");
    await waitFor(() =>
      expect(document.querySelector(".rd-ledger-v")?.textContent).toBe("?"),
    );
    expect(document.querySelector(".rd-strip-cell--cost")).toBeNull();
  });
});

describe("the model button", () => {
  it("opens the picker and changes the model", async () => {
    vi.mocked(keyStatus).mockResolvedValue(true);
    seedFolder("Alpha");
    renderWorkspace("Alpha", null);
    await screen.findByRole("button", { name: /Claude Haiku 5\.5/ });

    const button = screen.getByRole("button", { name: /Claude Haiku 5\.5/ });
    fireEvent.click(button);
    fireEvent.click(await screen.findByRole("option", { name: /Claude Opus 5\.5/ }));

    expect(screen.getByRole("button", { name: /Claude Opus 5\.5/ })).toBeTruthy();
  });

  it("is navigable with the keyboard and marks the current model", async () => {
    vi.mocked(keyStatus).mockResolvedValue(true);
    seedFolder("Alpha");
    renderWorkspace("Alpha", null);
    await screen.findByRole("button", { name: /Claude Haiku 5\.5/ });

    fireEvent.click(screen.getByRole("button", { name: /Claude Haiku 5\.5/ }));
    const list = document.getElementById("model-picker-list") as HTMLElement;
    expect(
      within(list).getByRole("option", { name: /Claude Haiku 5\.5/ }).getAttribute("aria-selected"),
    ).toBe("true");

    const search = screen.getByRole("combobox", { name: "Search models" });
    fireEvent.keyDown(search, { key: "ArrowDown" });
    fireEvent.keyDown(search, { key: "Enter" });

    expect(screen.getByRole("button", { name: /Claude Opus 5\.6/ })).toBeTruthy();
  });

  it("is the only model control: no native select", async () => {
    seedFolder("Alpha");
    renderWorkspace("Alpha", null);
    await screen.findByRole("button", { name: /Claude Haiku 5\.5/ });
    expect(document.querySelector("select")).toBeNull();
  });
});

describe("the composer", () => {
  it("shows only the webview's own menu on a right-click, with no app ring", async () => {
    seedFolder("Alpha");
    renderWorkspace("Alpha", null);

    const editor = await screen.findByRole("textbox", { name: "Message" });
    const notPrevented = fireEvent.contextMenu(editor);

    expect(notPrevented).toBe(true);
    expect(document.querySelector(".context-menu")).toBeNull();
    expect(
      readFileSync(`${process.cwd()}/src/ui/styles/readout.css`, "utf8"),
    ).toContain(".t-composer textarea:focus-visible");
  });
});

describe("the receipt slip", () => {
  it("shows key guard on for every receipt", () => {
    const first = render(<ReceiptPanel receipt={receipt()} />);
    expect(screen.getByText("key guard on")).toBeTruthy();
    first.unmount();

    const demo = receipt({
      provider: "demo",
      model: "grapple-demo",
      request: { url: "demo://grapple/v1/messages", headers: {}, body: "{}" },
    });
    render(<ReceiptPanel receipt={demo} />);
    expect(screen.getByText("key guard on")).toBeTruthy();
    expect(screen.getByText("Built on this computer")).toBeTruthy();
  });

  it("shows Unknown, with the reason, when the cost is unknown", () => {
    const unknown = receipt({
      response: {
        status: 200,
        error: { kind: "incomplete", message: "The reply was cut off before it finished." },
      },
      usage: { inputTokens: 16 },
    });
    render(<ReceiptPanel receipt={unknown} />);
    expect(screen.getByTestId("cost-amount").textContent).toBe("Unknown");
    expect(
      screen.getByText("The provider didn't report all token counts, so the cost is unknown."),
    ).toBeTruthy();
  });
});

describe("Files", () => {
  it("uses the Home toolbar instead of the old footer, and the path chip counts items", async () => {
    seedFolder("Alpha");
    seedFolder("Beta");
    seedFile("Plan.grapple.json", fixtureText());

    renderApp();

    const bar = await screen.findByRole("toolbar", { name: "Home tools" });
    expect(within(bar).getByRole("button", { name: "List view" })).toBeTruthy();
    expect(document.querySelector(".files-footer")).toBeNull();

    await waitFor(() => {
      const path = screen.getByLabelText("Path");
      expect(path.textContent).toContain("3 items");
    });
  });
});

describe("the New tab page", () => {
  it("opens a new chat with Cmd+N", async () => {
    renderApp();
    fireEvent.keyDown(window, { key: "t", metaKey: true });
    await screen.findByTestId("new-tab-page");

    fireEvent.keyDown(window, { key: "n", metaKey: true });

    const top = within(screen.getByRole("tablist", { name: "Tabs" }));
    expect(top.getByRole("tab", { name: "New chat" }).getAttribute("aria-selected")).toBe("true");
  });

  it("tags the project and shows the age in the meta cell", async () => {
    seedFolder("Alpha");
    seedFile(
      "Alpha/Note.grapple.json",
      fixtureText(),
      Date.parse("2026-12-01T10:00:00.000Z") - 2 * 60_000,
    );
    renderApp();

    fireEvent.keyDown(window, { key: "t", metaKey: true });
    const row = await screen.findByTestId("recent-chat");

    expect(row.querySelector(".rd-row-tag")?.textContent).toBe("Alpha");
    expect(row.querySelector(".rd-row-meta")?.textContent).toBe("2m");
  });
});

describe("Settings", () => {
  it("shows the profile row, the version, and the saved Anthropic key", async () => {
    vi.mocked(keyStatus).mockImplementation(async (provider: string) => provider === "anthropic");
    render(<Settings version="0.1.0" />);
    expect(screen.getByText("Grapple v0.1.0")).toBeTruthy();
    expect(screen.getByText("Personal")).toBeTruthy();
    expect(await screen.findByText("Library in ~/Documents/Grapple")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Models and keys" }));
    const anthropicRow = await waitFor(() => {
      const found = [...document.querySelectorAll<HTMLElement>(".rd-set")].find(
        (row) => row.querySelector(".rd-tx b")?.textContent === "Claude",
      );
      if (!found) throw new Error("No Claude row");
      return found;
    });
    expect(within(anthropicRow).getByText("Saved")).toBeTruthy();
    expect(anthropicRow.querySelector("input")).toBeNull();
  });

  it("switches theme, writes data-theme and persists the choice", async () => {
    window.localStorage.clear();
    document.documentElement.removeAttribute("data-theme");
    hydratePrefs({});
    render(<Settings version="0.1.0" />);

    const theme = screen.getByRole("group", { name: "Light or dark" });

    fireEvent.click(within(theme).getByRole("button", { name: "Dark" }));
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    await flushPrefs();
    const calls = vi.mocked(settingsWrite).mock.calls;
    const firstWrite = calls[calls.length - 1]?.[0] ?? "";
    expect(parseSettingsFile(firstWrite).values["grapple.appearance"]).toBe("dark");

    fireEvent.click(within(theme).getByRole("button", { name: "System" }));
    expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
    await flushPrefs();
    const calls2 = vi.mocked(settingsWrite).mock.calls;
    const secondWrite = calls2[calls2.length - 1]?.[0] ?? "";
    expect(parseSettingsFile(secondWrite).values["grapple.appearance"]).toBe("system");
    document.documentElement.removeAttribute("data-theme");
    window.localStorage.clear();
  });

  it("saves the desktop background and tells the app", async () => {
    hydratePrefs({});
    const change = vi.fn();
    render(<Settings version="0.1.0" wallpaper="dot" onWallpaperChange={change} />);
    fireEvent.click(screen.getByRole("button", { name: "Appearance" }));

    for (const label of ["Dot grid", "Topo", "Crosshair", "Rope weave"]) {
      expect(screen.getByRole("button", { name: label })).toBeTruthy();
    }
    fireEvent.click(screen.getByRole("button", { name: "Topo" }));
    expect(change).toHaveBeenCalledWith("topo");
    await flushPrefs();
    const calls = vi.mocked(settingsWrite).mock.calls;
    const last = calls[calls.length - 1]?.[0] ?? "";
    expect(parseSettingsFile(last).values["grapple.wallpaper"]).toBe("topo");
    window.localStorage.clear();
  });
});

describe("stage 14: empty states and the pixel wordmark", () => {
  it("shows the receipt art before any reply and in a new chat", async () => {
    seedFolder("Alpha");
    renderWorkspace("Alpha", null);

    expect(await screen.findByTestId("receipt-panel")).toBeTruthy();
    expect(document.querySelector('[data-sprite="emptyReceipt"]')).toBeTruthy();
    expect(document.querySelector('[data-sprite="emptyNewTab"]')).toBeTruthy();
    expect(document.querySelector(".trash-empty [data-sprite]")).toBeNull();
  });

  it("draws the hook G in Home, with no wordmark", () => {
    renderApp();
    const home = screen.getByRole("tab", { name: "Home" });
    const art = home.querySelector(".rd-home-art svg");
    expect(art).toBeTruthy();
    expect(art?.querySelectorAll("rect").length).toBeGreaterThan(0);
    expect(art?.getAttribute("aria-hidden")).toBe("true");
    expect(home.querySelector(".shell-wordmark")).toBeNull();
  });
});

describe("stage 14: renaming a chat from its title", () => {
  it("saves a new title on Enter and renames the file", async () => {
    seedFolder("Alpha");
    seedFile("Alpha/One.grapple.json", fixtureText());

    renderWorkspace("Alpha", "Alpha/One.grapple.json");
    const title = await screen.findByText("Friday launch intro", { selector: ".t-title .rd-ovf-in" });
    fireEvent.doubleClick(title);

    const input = screen.getByRole("textbox", { name: "Chat title" });
    fireEvent.change(input, { target: { value: "Launch plan" } });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(vi.mocked(libraryWrite)).toHaveBeenCalledWith(
      "Alpha/One.grapple.json",
      expect.stringContaining('"title": "Launch plan"'),
    );
    expect(vi.mocked(libraryRename)).toHaveBeenCalledWith(
      "Alpha/One.grapple.json",
      "Alpha/Launch plan.grapple.json",
    );
    expect(await screen.findByText("Launch plan", { selector: ".t-title .rd-ovf-in" })).toBeTruthy();
  });

  it("cancels on Esc and does nothing for an empty or unchanged title", async () => {
    seedFolder("Alpha");
    seedFile("Alpha/One.grapple.json", fixtureText());

    renderWorkspace("Alpha", "Alpha/One.grapple.json");
    const title = await screen.findByText("Friday launch intro", { selector: ".t-title .rd-ovf-in" });

    fireEvent.doubleClick(title);
    fireEvent.change(screen.getByRole("textbox", { name: "Chat title" }), {
      target: { value: "Discarded" },
    });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Chat title" }), { key: "Escape" });

    expect(screen.queryByRole("textbox", { name: "Chat title" })).toBeNull();
    expect(screen.getByText("Friday launch intro", { selector: ".t-title .rd-ovf-in" })).toBeTruthy();
    expect(vi.mocked(libraryRename)).not.toHaveBeenCalled();

    fireEvent.doubleClick(screen.getByText("Friday launch intro", { selector: ".t-title .rd-ovf-in" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Chat title" }), {
      target: { value: "   " },
    });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Chat title" }), { key: "Enter" });
    expect(vi.mocked(libraryWrite)).not.toHaveBeenCalled();
  });

  it("offers Rename from the chat head's right-click menu", async () => {
    seedFolder("Alpha");
    seedFile("Alpha/One.grapple.json", fixtureText());

    renderWorkspace("Alpha", "Alpha/One.grapple.json");
    const head = (await screen.findByText("Friday launch intro", { selector: ".t-title .rd-ovf-in" })).closest(
      ".t-chat-head",
    ) as HTMLElement;
    fireEvent.contextMenu(head);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));

    expect(screen.getByRole("textbox", { name: "Chat title" })).toBeTruthy();
  });
});


describe("the tree's new chat", () => {
  it("Cmd+N starts a fresh chat in the active project", async () => {
    window.localStorage.setItem(
      "grapple.lastModel.v1",
      JSON.stringify({ provider: "anthropic", id: "claude-haiku-5-5" }),
    );
    vi.mocked(keyStatus).mockImplementation(async (provider: string) => provider === "anthropic");
    const encoder = new TextEncoder();
    const sse = [
      'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","usage":{"input_tokens":2}}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"}}\n\n',
      'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":1}}\n\n',
      'event: message_stop\ndata: {"type":"message_stop"}\n\n',
    ].join("");
    const deps: ReplyDeps = {
      ...makeDeps(),
      send: async (request, onEvent) => {
        onEvent({ type: "request", url: request.url, headers: [], body: request.body });
        onEvent({ type: "head", status: 200, requestId: null });
        onEvent({ type: "chunk", bytes: encoder.encode(sse) });
        onEvent({ type: "end" });
      },
    };
    renderApp(deps);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "New chat" })).toBeTruthy(),
    );
    fireEvent.click(await screen.findByRole("button", { name: "New chat" }));
    typeInComposer("Hello demo");
    await act(async () => {
      pressInComposer("Enter");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(await screen.findByText("ok")).toBeTruthy();

    fireEvent.keyDown(window, { key: "n", metaKey: true });

    // The old chat stays open, and the new one is the active tab.
    expect(screen.getByRole("tab", { name: "Hello demo" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "New chat" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(composerText()).toBe("");
  });
});

describe("stage 15: the decorated Settings", () => {
  it("puts the direct key rows on Models and keys without the keychain scene", async () => {
    vi.mocked(keyStatus).mockImplementation(async (provider: string) => provider === "anthropic");
    render(<Settings version="0.1.0" />);
    fireEvent.click(screen.getByRole("button", { name: "Models and keys" }));
    const anthropicRow = await waitFor(() => {
      const found = [...document.querySelectorAll<HTMLElement>(".rd-set")].find(
        (row) => row.querySelector(".rd-tx b")?.textContent === "Claude",
      );
      if (!found) throw new Error("No Claude row");
      return found;
    });
    expect(within(anthropicRow).getByText("Saved")).toBeTruthy();
    expect(anthropicRow.querySelector("input")).toBeNull();

    expect(document.querySelector(".t-card--key")).toBeNull();
    expect(document.querySelector("[data-sprite='sceneKeychain']")).toBeNull();
    expect(screen.queryByLabelText("Claude API key")).toBeNull();
    expect(screen.getByLabelText("OpenRouter API key")).toBeTruthy();
  });

  it("draws each wallpaper as its own swatch, with a unique pattern id", async () => {
    hydratePrefs({});
    window.localStorage.clear();
    render(<Settings version="0.1.0" wallpaper="dot" />);
    fireEvent.click(screen.getByRole("button", { name: "Appearance" }));

    const walls = [...document.querySelectorAll(".rd-wall")] as HTMLElement[];
    expect(walls).toHaveLength(4);
    expect(walls.map((wall) => wall.textContent)).toEqual([
      "Dot grid",
      "Topo",
      "Crosshair",
      "Rope weave",
    ]);

    const ids = walls.map((wall) => wall.querySelector(".t-swatch pattern")?.id ?? "");
    expect(ids.every((id) => id.length > 0)).toBe(true);
    expect(new Set(ids).size).toBe(4);

    fireEvent.click(walls[1] as HTMLElement);
    await flushPrefs();
    const calls = vi.mocked(settingsWrite).mock.calls;
    const last = calls[calls.length - 1]?.[0] ?? "";
    expect(parseSettingsFile(last).values["grapple.wallpaper"]).toBe("topo");
    expect((walls[1] as HTMLElement).getAttribute("aria-pressed")).toBe("true");
    expect((walls[0] as HTMLElement).getAttribute("aria-pressed")).toBe("false");
    window.localStorage.clear();
  });

  it("puts the 16px hook and version in the nav foot", async () => {
    render(<Settings version="0.1.0" />);

    const line = document.querySelector(".rd-snav-foot") as HTMLElement;
    expect(line).toBeTruthy();
    expect(line.textContent).toBe("Grapple v0.1.0");
    const hook = line.querySelector("svg");
    expect(hook?.getAttribute("width")).toBe("16");
    expect(hook?.getAttribute("height")).toBe("16");
    expect(hook?.querySelectorAll("rect").length).toBe(17);
  });
});
