// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import App from "./App";
import Markdown from "./Markdown";
import { AssistantMessage } from "./Workspace";
import { ReplyDepsProvider } from "./reply-deps";
import { composerInput } from "./test-utils/composer";
import type { ReplyDeps } from "../core/run-reply";
import { getAppInfo } from "../ipc/app";
import { deleteKey, keyStatus } from "../ipc/keys";
import { cancelSend } from "../ipc/send";
import {
  libraryLayoutRead,
  libraryLayoutWrite,
  libraryList,
  libraryRead,
  libraryRoot,
  libraryWrite,
  libraryDesktopRead,
  libraryDesktopWrite,
} from "../ipc/library";
import type { Entry } from "../ipc/library";

vi.mock("../ipc/app", () => ({ getAppInfo: vi.fn() }));
vi.mock("../ipc/keys", () => ({
  keyStatus: vi.fn(),
  saveKey: vi.fn(),
  deleteKey: vi.fn(),
}));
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

const FIXTURE = `${process.cwd()}/tests/fixtures/chat-v1.grapple.json`;
const fixtureText = () => readFileSync(FIXTURE, "utf8");
const fixture = () => JSON.parse(fixtureText()) as {
  messages: Array<{ role: string; text: string }>;
};

const writeText = vi.fn();

function deps(): ReplyDeps {
  let next = 0;
  return {
    now: () => "2026-12-01T10:00:00.000Z",
    sleep: async () => {},
    newId: () => `id-${++next}`,
    send: async () => {},
  };
}

function renderApp() {
  return render(
    <ReplyDepsProvider deps={deps()}>
      <App />
    </ReplyDepsProvider>,
  );
}

function labels(): string[] {
  return screen.queryAllByRole("menuitem").map((item) => item.textContent ?? "");
}

function seedFolder(name: string): void {
  folders.add(name);
}

function setPins(pins: Array<{ path: string; x: number; y: number }>): void {
  vi.mocked(libraryDesktopRead).mockResolvedValue(
    JSON.stringify({ version: 1, pins, boxes: [] }),
  );
}

async function fileRow(name: string): Promise<HTMLElement> {
  const home = await screen.findByTestId("home-view");
  return waitFor(() => {
    const found = [...home.querySelectorAll(".rd-frow")].find(
      (row) => row.querySelector(".rd-frow-name > span:last-child")?.textContent === name,
    );
    if (!found) throw new Error(`No file row ${name}`);
    return found as HTMLElement;
  });
}

const folders = new Set<string>();

beforeEach(() => {
  window.localStorage.clear();
  folders.clear();
  writeText.mockReset();
  writeText.mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  vi.mocked(getAppInfo).mockResolvedValue({ name: "Grapple", version: "0.1.0" });
  vi.mocked(keyStatus).mockResolvedValue(false);
  vi.mocked(deleteKey).mockResolvedValue(undefined);
  vi.mocked(cancelSend).mockResolvedValue(undefined);
  vi.mocked(libraryRoot).mockResolvedValue("/Users/test/Documents/Grapple");
  vi.mocked(libraryLayoutRead).mockResolvedValue("");
  vi.mocked(libraryLayoutWrite).mockResolvedValue(undefined);

  vi.mocked(libraryDesktopRead).mockResolvedValue(
    JSON.stringify({ version: 1, pins: [], boxes: [] }),
  );
  vi.mocked(libraryDesktopWrite).mockResolvedValue(undefined);
  vi.mocked(libraryWrite).mockRejectedValue({ kind: "internal", message: "No disk in this test." });
  vi.mocked(libraryList).mockImplementation(async (dir: string) => {
    const prefix = dir.length > 0 ? `${dir}/` : "";
    const names = new Set<string>();
    if (dir.length > 0) {
      for (const folder of folders) {
        if (folder.startsWith(prefix)) {
          const rest = folder.slice(prefix.length);
          if (rest.length > 0) names.add(rest.split("/")[0] ?? "");
        }
      }
    } else {
      for (const folder of folders) names.add(folder.split("/")[0] ?? "");
    }
    if (dir === "") names.add("Two replies.grapple.json");
    const entries: Entry[] = [...names].map((name) => ({
      name,
      kind: folders.has(prefix + name) ? "folder" : "chat",
      modified: 1000,
    }));
    if (dir !== "") entries.push({ name: "about.md", kind: "about", modified: 1000 });
    return entries.sort((left, right) => left.name.localeCompare(right.name));
  });
  vi.mocked(libraryRead).mockImplementation(async (path: string) => {
    if (path.endsWith("Two replies.grapple.json")) return fixtureText();
    if (path.endsWith("about.md")) return "";
    throw { kind: "internal", message: "No such file." };
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  Reflect.deleteProperty(navigator, "clipboard");
});

function topTabs() {
  return within(screen.getByRole("tablist", { name: "Tabs" }));
}

async function openFixtureChat(): Promise<void> {
  fireEvent.doubleClick(await fileRow("Two replies"));
  await screen.findAllByTestId("assistant-message");
}

describe("the tab menu", () => {
  it("lists Close · Close others · Close tabs to the right · Reveal in Home · Rename", async () => {
    renderApp();
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    const tab = topTabs().getByRole("tab", { name: "New chat" });

    fireEvent.contextMenu(tab);

    expect(labels()).toEqual([
      "Close",
      "Close others",
      "Close tabs to the right",
      "Reveal in Home",
      "Rename",
      "Export…⇧⌘E",
    ]);
  });

  it("closes the other tabs and keeps Home", () => {
    renderApp();
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));

    fireEvent.contextMenu(topTabs().getByRole("tab", { name: "New chat" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Close others" }));

    expect(topTabs().queryByRole("tab", { name: "New tab" })).toBeNull();
    expect(topTabs().getByRole("tab", { name: "New chat" })).toBeTruthy();
    expect(topTabs().getByRole("tab", { name: "Home" })).toBeTruthy();
  });

  it("shows Reveal in Home for a chat tab", async () => {
    seedFolder("Project");
    renderApp();
    fireEvent.doubleClick(await fileRow("Project/"));
    fireEvent.click(await screen.findByRole("button", { name: "New chat" }));
    await screen.findByRole("tab", { name: "New chat" });

    fireEvent.contextMenu(screen.getByRole("tab", { name: "New chat" }));

    expect(labels()).toContain("Reveal in Home");
  });
});

describe("the Files menus", () => {
  it("a desktop folder pin lists Open · Show in files · Rename · Color · Remove · Move to Trash", async () => {
    seedFolder("Project");
    setPins([{ path: "Project", x: 0, y: 0 }]);
    renderApp();

    fireEvent.contextMenu(await screen.findByRole("button", { name: "Project" }));

    expect(labels()).toEqual([
      "Open",
      "Show in files",
      "Rename",
      "Color›",
      "Remove from desktop",
      "Move to Trash…",
    ]);
  });

  it("empty space lists New box · Wallpaper · Zoom to fit", async () => {
    renderApp();
    await screen.findByTestId("home-view");
    const desktop = screen.getByTestId("files-home");

    fireEvent.contextMenu(desktop);

    expect(labels()).toEqual(["New box", "Wallpaper›", "Zoom to fit"]);
  });

  it("a tree row lists Reveal in Home after Move to Trash", async () => {
    seedFolder("Project");
    renderApp();
    fireEvent.doubleClick(await fileRow("Project/"));
    fireEvent.click(await screen.findByRole("button", { name: "New chat" }));

    const workspace = await screen.findByTestId("workspace");
    const row = await within(workspace).findByText("about.md");

    fireEvent.contextMenu(row);

    expect(labels()).toEqual([
      "Open",
      "Open in new tab",
      "Rename",
      "Move to Trash",
      "Reveal in Home",
    ]);
  });
});

describe("menu anchoring", () => {
  it("opens the sidebar ⋯ menu at the click-time rect even if the button is hidden afterwards", async () => {
    renderApp();
    await openFixtureChat();
    const workspace = await screen.findByTestId("workspace");
    const more = await within(workspace).findByRole("button", { name: /More for Two replies/ });
    const rect = {
      x: 120,
      y: 240,
      left: 120,
      top: 240,
      right: 150,
      bottom: 264,
      width: 30,
      height: 24,
      toJSON: () => ({}),
    } as DOMRect;
    const zero = {
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 0,
      bottom: 0,
      width: 0,
      height: 0,
      toJSON: () => ({}),
    } as DOMRect;
    vi.spyOn(more, "getBoundingClientRect")
      .mockReturnValueOnce(rect)
      .mockReturnValue(zero);

    fireEvent.click(more);
    const menu = await screen.findByRole("menu");

    const positioner = menu.closest(".context-menu-positioner") as HTMLElement;
    expect(positioner).toBeTruthy();
    const place = `${positioner.style.transform} ${positioner.style.left} ${positioner.style.top}`;
    expect(place).toContain("120");
    expect(place).toContain("264");
    expect(place).not.toContain("0px, 0px");
  });
});

describe("the chat menus", () => {
  it("an assistant reply lists Copy text · Copy as Markdown · Show receipt · Branch from this reply", async () => {
    renderApp();
    await openFixtureChat();

    fireEvent.contextMenu(screen.getAllByTestId("assistant-message")[0] as Element);

    expect(labels()).toEqual([
      "Copy text",
      "Copy as Markdown",
      "Show receipt",
      "Redo",
      "Branch from this reply",
    ]);
  });

  it("a user message lists Copy text and Edit", async () => {
    renderApp();
    await openFixtureChat();

    fireEvent.contextMenu(document.querySelector('[data-testid="user-message"]') as Element);

    expect(labels()).toEqual(["Copy text", "Edit"]);
  });

  it("Copy as Markdown copies the reply's exact raw text", async () => {
    renderApp();
    await openFixtureChat();
    const raw = fixture().messages[1]?.text ?? "";
    expect(raw.length).toBeGreaterThan(0);

    fireEvent.contextMenu(screen.getAllByTestId("assistant-message")[0] as Element);
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy as Markdown" }));

    await waitFor(() => expect(writeText).toHaveBeenCalledWith(raw));
  });

  it("Copy text copies the visible text, without Markdown syntax", async () => {
    const { container } = render(
      <AssistantMessage
        message={{
          id: "m1",
          role: "assistant",
          text: "Hello **bold** world",
          createdAt: "2026-12-01T10:00:00.000Z",
        }}
        receipt={undefined}
        onSelect={() => {}}
        onOpenSettings={() => {}}
      />,
    );
    const paragraph = container.querySelector(".markdown p") as Element;

    fireEvent.contextMenu(paragraph);

    expect(labels()).toEqual([
      "Copy text",
      "Copy as Markdown",
      "Show receipt",
      "Branch from this reply",
    ]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy text" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("Hello bold world"));
  });

  it("a link lists Copy link · Copy text", () => {
    const { container } = render(<Markdown text={"[docs](https://example.com/a)"} />);

    fireEvent.contextMenu(container.querySelector("a") as Element);

    expect(labels()).toEqual(["Copy link", "Copy text"]);
  });

  it("a code block lists Copy code", () => {
    const { container } = render(<Markdown text={"```\nlet x = 1;\n```"} />);

    fireEvent.contextMenu(container.querySelector("pre") as Element);

    expect(labels()).toEqual(["Copy code"]);
  });
});

describe("the receipt panel comes back when asked", () => {
  it("opens when a reply is clicked", async () => {
    renderApp();
    await openFixtureChat();
    fireEvent.click(screen.getByRole("button", { name: "Hide receipt" }));
    expect(screen.queryByTestId("request-body")).toBeNull();

    fireEvent.click(
      screen.getAllByTestId("assistant-message")[0]!.querySelector(".rd-receipt-link") as Element,
    );

    expect(screen.getByRole("button", { name: "Hide receipt" })).toBeTruthy();
    expect(screen.getByTestId("request-body")).toBeTruthy();
  });

  it("opens from Show receipt in the reply menu", async () => {
    renderApp();
    await openFixtureChat();
    fireEvent.click(screen.getByRole("button", { name: "Hide receipt" }));

    fireEvent.contextMenu(screen.getAllByTestId("assistant-message")[0] as Element);
    fireEvent.click(screen.getByRole("menuitem", { name: "Show receipt" }));

    expect(screen.getByRole("button", { name: "Hide receipt" })).toBeTruthy();
    expect(screen.getByTestId("request-body")).toBeTruthy();
  });

  it("opens when a user message with a receipt is clicked", async () => {
    const chat = JSON.parse(fixtureText()) as { messages: Array<{ receiptId?: string }> };
    if (chat.messages[0]) chat.messages[0].receiptId = "receipt-claude";
    vi.mocked(libraryRead).mockImplementation(async (path: string) =>
      path.endsWith("Two replies.grapple.json") ? JSON.stringify(chat) : "",
    );
    renderApp();
    await openFixtureChat();
    fireEvent.click(screen.getByRole("button", { name: "Hide receipt" }));
    expect(screen.queryByTestId("request-body")).toBeNull();

    fireEvent.click(document.querySelector('[data-testid="user-message"]') as Element);

    expect(screen.getByRole("button", { name: "Hide receipt" })).toBeTruthy();
    expect(screen.getByTestId("request-body")).toBeTruthy();
  });
});

describe("the receipt menu", () => {
  it("lists Copy body · Copy receipt as JSON · Copy request ID", async () => {
    renderApp();
    await openFixtureChat();

    fireEvent.contextMenu(screen.getByTestId("receipt-panel"));

    expect(labels()).toEqual(["Copy request", "Copy receipt as JSON", "Copy request ID"]);
  });
});

describe("the top bar menu", () => {
  it("lists New tab on Home", () => {
    renderApp();

    fireEvent.contextMenu(topTabs().getByRole("tab", { name: "Home" }));

    expect(labels()).toEqual(["New tab"]);
  });
});

describe("the context menu itself", () => {
  it("opens for the focused item on Shift+F10 and Esc restores focus", async () => {
    renderApp();
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    const tab = topTabs().getByRole("tab", { name: "New chat" });
    tab.focus();

    fireEvent.keyDown(tab, { key: "F10", shiftKey: true });
    expect(screen.getByRole("menu")).toBeTruthy();

    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(tab);
  });

  it("suppresses the webview's own menu outside text fields", async () => {
    renderApp();
    await fileRow("Two replies");

    const notPrevented = fireEvent.contextMenu(screen.getByTestId("files-home"));
    expect(notPrevented).toBe(false);
  });

  it("keeps the native menu inside the composer", async () => {
    renderApp();
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    const editor = composerInput();

    const notPrevented = fireEvent.contextMenu(editor);
    expect(notPrevented).toBe(true);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("walks items with the arrow keys and chooses with Enter", async () => {
    renderApp();
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    const tab = topTabs().getByRole("tab", { name: "New chat" });

    fireEvent.contextMenu(tab);
    const items = screen.getAllByRole("menuitem");
    expect(document.activeElement).toBe(items[0]);

    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "ArrowDown" });
    expect(document.activeElement).toBe(items[1]);
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "ArrowUp" });
    expect(document.activeElement).toBe(items[0]);

    // The first item is Close.
    await act(async () => {
      fireEvent.keyDown(items[0] as Element, { key: "Enter" });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(screen.queryAllByRole("tab", { name: "New chat" })).toHaveLength(0);
  });
});
