// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
  settingsWrite,
} from "../ipc/library";
import { parseSettingsFile } from "../core/settings-file";
import { clearChatFactsCache } from "./files/chat-facts";
import { flushPrefs, hydratePrefs } from "./prefs";
import { MemoryLibrary } from "./test-utils/memory-library";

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

function topTabs() {
  return within(screen.getByRole("tablist", { name: "Tabs" }));
}

function home(): HTMLElement {
  return screen.getByTestId("home-view");
}

function desktopEl(): HTMLElement {
  return screen.getByTestId("files-home");
}

function setPins(pins: Array<{ path: string; x: number; y: number }>): void {
  mem.desktopText = JSON.stringify({ version: 1, pins, boxes: [] });
}

function rowNamed(name: string, root: ParentNode = home()): HTMLElement {
  const rows = [...root.querySelectorAll(".rd-frow")];
  const row = rows.find((candidate) => {
    const label = candidate.querySelector(".rd-frow-name > span:last-child")?.textContent;
    return label === name;
  });
  if (!(row instanceof HTMLElement)) throw new Error(`No file row named ${name}`);
  return row;
}

function findRowNamed(name: string, root: ParentNode = home()): Promise<HTMLElement> {
  return waitFor(() => rowNamed(name, root));
}

function rowNames(): string[] {
  return [...home().querySelectorAll(".rd-frow-name > span:last-child")].map(
    (node) => node.textContent ?? "",
  );
}

beforeEach(() => {
  window.localStorage.clear();
  clearChatFactsCache();
  mem = new MemoryLibrary();
  mem.seedFolder("Chats");
  setPins([{ path: "Chats", x: 0, y: 0 }]);
  vi.mocked(getAppInfo).mockResolvedValue({ name: "Grapple", version: "0.1.0" });
  vi.mocked(keyStatus).mockResolvedValue(false);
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

describe("stage 24 Home: toolbar and file viewer", () => {
  it("has its five named buttons and no Search", async () => {
    renderApp();
    await screen.findByTestId("home-view");
    const toolbar = screen.getByRole("toolbar", { name: "Home tools" });
    const buttons = within(toolbar).getAllByRole("button");
    expect(buttons).toHaveLength(5);
    for (const [name, icon] of [
      ["New chat", "new-chat-16"],
      ["New folder", "new-folder-16"],
      ["Icon view", "view-desktop-16"],
      ["List view", "view-list-16"],
      ["Trash", "trash-full-16"],
    ] as const) {
      const button = within(toolbar).getByRole("button", { name });
      expect(button.querySelector(`[data-icon="${icon}"]`)).toBeTruthy();
    }
    expect(within(toolbar).queryByRole("button", { name: /Search/i })).toBeNull();
    expect(toolbar.querySelector(".rd-strip")).toBeNull();
  });

  it("switches between icon and list views and remembers the choice", async () => {
    mem.seedFolder("Project");
    setPins([{ path: "Chats", x: 0, y: 0 }, { path: "Project", x: 112, y: 0 }]);
    const first = renderApp();
    await screen.findByTestId("home-view");
    expect(home().querySelector(".rd-list")).toBeTruthy();
    expect(home().querySelector(".rd-grid")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Icon view" }));
    await waitFor(() => expect(home().querySelector(".rd-grid")).toBeTruthy());
    expect(screen.getByRole("button", { name: "Icon view" }).getAttribute("aria-pressed")).toBe("true");
    await waitFor(() => expect(mem.layoutText).toContain('"view": "icons"'));
    first.unmount();

    renderApp();
    await screen.findByTestId("home-view");
    expect(home().querySelector(".rd-grid")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "List view" }));
    await waitFor(() => expect(home().querySelector(".rd-list")).toBeTruthy());
  });

  it("navigates with the path segments", async () => {
    mem.seedFolder("Project");
    mem.seedFolder("Project/Sub");
    mem.seedChat("Project/Sub/Plan.grapple.json", "Plan");
    setPins([{ path: "Chats", x: 0, y: 0 }, { path: "Project", x: 112, y: 0 }]);
    renderApp();
    await screen.findByTestId("home-view");

    fireEvent.doubleClick(await findRowNamed("Project/"));
    await waitFor(() =>
      expect(screen.getByLabelText("Path").querySelector('[aria-current="page"]')?.textContent).toBe(
        "Project",
      ),
    );
    fireEvent.doubleClick(await findRowNamed("Sub/"));
    await waitFor(() =>
      expect(screen.getByLabelText("Path").querySelector('[aria-current="page"]')?.textContent).toBe(
        "Sub",
      ),
    );
    fireEvent.click(within(screen.getByLabelText("Path")).getByRole("button", { name: "Project" }));
    await waitFor(() =>
      expect(screen.getByLabelText("Path").querySelector('[aria-current="page"]')?.textContent).toBe(
        "Project",
      ),
    );
    fireEvent.click(within(screen.getByLabelText("Path")).getByRole("button", { name: "Library" }));
    await waitFor(() =>
      expect(screen.getByLabelText("Path").querySelector('[aria-current="page"]')?.textContent).toBe(
        "Library",
      ),
    );
  });

  it("sorts by tokens with folders first and Chats on top", async () => {
    mem.seedFolder("Alpha");
    mem.seedChat("Free.grapple.json", "Free", [{ cents: 0, input: 8, output: 45, provider: "demo" }]);
    mem.seedChat("Paid.grapple.json", "Paid", [{ cents: 0.5, input: 120, output: 45, provider: "anthropic" }]);
    setPins([{ path: "Chats", x: 0, y: 0 }, { path: "Alpha", x: 112, y: 0 }]);
    renderApp();
    await screen.findByTestId("home-view");
    await waitFor(() => expect(rowNames()).toEqual(["Chats/", "Alpha/", "Free", "Paid"]));

    fireEvent.click(screen.getByRole("columnheader", { name: /^tokens/ }));
    await waitFor(() => expect(rowNames()).toEqual(["Chats/", "Alpha/", "Free", "Paid"]));
    fireEvent.click(screen.getByRole("columnheader", { name: /^tokens/ }));
    await waitFor(() => expect(rowNames()).toEqual(["Chats/", "Alpha/", "Paid", "Free"]));
  });

  it("shows chat facts in the viewer, with ? for a broken file", async () => {
    mem.seedFolder("Project");
    mem.seedFile("Project/about.md", "# Project");
    mem.seedChat("Free.grapple.json", "Free", [{ cents: 0, input: 8, output: 45, provider: "demo" }]);
    mem.seedChat("Paid.grapple.json", "Paid", [{ cents: 0.5, input: 120, output: 45, provider: "anthropic" }]);
    mem.seedFile("Broken.grapple.json", "{ not json");
    mem.seedFolder("Chats");
    setPins([{ path: "Chats", x: 0, y: 0 }]);
    renderApp();
    await screen.findByTestId("home-view");
    await waitFor(() => expect(rowNames()).toContain("Free"));

    const nums = (name: string): string[] =>
      [...rowNamed(name).querySelectorAll(".rd-frow-num")].map((node) => node.textContent ?? "");
    expect(nums("Free")[1]).toBe("53");
    expect(nums("Paid")[1]).toBe("165");
    expect(nums("Broken")[1]).toBe("?");
    expect(nums("Project/")[1]).toBe("—");
    expect(nums("Chats/")[1]).toBe("—");
  });

  it("opens a chat in a new tab on double-click", async () => {
    mem.seedChat("One.grapple.json", "One");
    setPins([{ path: "Chats", x: 0, y: 0 }]);
    renderApp();
    await screen.findByTestId("home-view");
    fireEvent.doubleClick(await findRowNamed("One"));
    expect(await topTabs().findByRole("tab", { name: "One" })).toBeTruthy();
    expect(topTabs().getByRole("tab", { name: "One" }).getAttribute("aria-selected")).toBe("true");
  });

  it("pins a row dropped on the desktop and keeps it on the 16px grid", async () => {
    mem.seedChat("Plan.grapple.json", "Plan");
    renderApp();
    await screen.findByTestId("home-view");
    const row = await findRowNamed("Plan");
    const desktop = desktopEl();

    await act(async () => {
      fireEvent.pointerDown(row, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
      fireEvent.pointerMove(desktop, { clientX: 137, clientY: 89, pointerId: 1 });
      fireEvent.pointerUp(desktop, { clientX: 137, clientY: 89, pointerId: 1 });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    await waitFor(() => {
      const parsed = JSON.parse(mem.desktopText) as { pins: Array<{ path: string; x: number; y: number }> };
      expect(parsed.pins.some((pin) => pin.path === "Plan.grapple.json")).toBe(true);
    });
    const parsed = JSON.parse(mem.desktopText) as { pins: Array<{ path: string; x: number; y: number }> };
    const pin = parsed.pins.find((candidate) => candidate.path === "Plan.grapple.json");
    expect((pin?.x ?? 1) % 16).toBe(0);
    expect((pin?.y ?? 1) % 16).toBe(0);
    expect(within(desktop).getByRole("button", { name: "Plan" })).toBeTruthy();
  });

  it("trashes a row dropped on the Trash button", async () => {
    mem.seedChat("Plan.grapple.json", "Plan");
    renderApp();
    await screen.findByTestId("home-view");
    const row = await findRowNamed("Plan");
    const trash = screen.getByRole("button", { name: /^Trash/ });
    vi.spyOn(trash, "getBoundingClientRect").mockReturnValue({
      left: 100,
      top: 10,
      right: 140,
      bottom: 38,
      width: 40,
      height: 28,
      x: 100,
      y: 10,
      toJSON: () => ({}),
    } as DOMRect);

    await act(async () => {
      fireEvent.pointerDown(row, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
      fireEvent.pointerMove(trash, { clientX: 120, clientY: 24, pointerId: 1 });
      fireEvent.pointerUp(trash, { clientX: 120, clientY: 24, pointerId: 1 });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    await waitFor(() => expect(mem.trashCalls).toEqual(["Plan.grapple.json"]));
    expect(mem.has("Plan.grapple.json")).toBe(false);
    expect(await screen.findByText("Moved 1 item to Trash.")).toBeTruthy();
  });

  it("removes a pin from the desktop without touching the file", async () => {
    mem.seedChat("Plan.grapple.json", "Plan");
    setPins([{ path: "Plan.grapple.json", x: 16, y: 16 }]);
    renderApp();
    await screen.findByTestId("home-view");
    const pin = await within(desktopEl()).findByRole("button", { name: "Plan" });

    fireEvent.contextMenu(pin, { clientX: 40, clientY: 40 });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Remove from desktop" }));

    await waitFor(() =>
      expect((JSON.parse(mem.desktopText) as { pins: unknown[] }).pins).toEqual([]),
    );
    expect(mem.has("Plan.grapple.json")).toBe(true);
    expect(mem.trashCalls).toEqual([]);
    expect(within(desktopEl()).queryByRole("button", { name: "Plan" })).toBeNull();
  });

  it("asks before moving a pin to the Trash, and Cancel leaves it alone", async () => {
    mem.seedChat("Plan.grapple.json", "Plan");
    setPins([{ path: "Plan.grapple.json", x: 16, y: 16 }]);
    renderApp();
    await screen.findByTestId("home-view");
    const pin = await within(desktopEl()).findByRole("button", { name: "Plan" });

    fireEvent.contextMenu(pin, { clientX: 40, clientY: 40 });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Move to Trash…" }));

    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText('Move "Plan" to the Trash? It will also leave the desktop.')).toBeTruthy();
    expect(mem.has("Plan.grapple.json")).toBe(true);
    expect(mem.trashCalls).toEqual([]);

    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(mem.has("Plan.grapple.json")).toBe(true);
    expect(within(desktopEl()).getByRole("button", { name: "Plan" })).toBeTruthy();
  });

  it("keeps the Chats folder from being renamed or trashed", async () => {
    renderApp();
    await screen.findByTestId("home-view");
    const row = await findRowNamed("Chats/");
    fireEvent.contextMenu(row, { clientX: 40, clientY: 40 });
    const rename = await screen.findByRole("menuitem", { name: "Rename" });
    const trash = screen.getByRole("menuitem", { name: "Move to Trash" });
    expect(rename.getAttribute("aria-disabled") === "true" || (rename as HTMLButtonElement).disabled).toBe(true);
    expect(trash.getAttribute("aria-disabled") === "true" || (trash as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows a missing pin as missing with only Remove from desktop", async () => {
    setPins([{ path: "Gone", x: 16, y: 16 }]);
    renderApp();
    await screen.findByTestId("home-view");
    const pin = await within(desktopEl()).findByRole("button", { name: "Gone" });
    expect(pin.classList.contains("is-missing")).toBe(true);
    expect(pin.querySelector(".sub")?.textContent).toBe("missing");

    fireEvent.contextMenu(pin, { clientX: 40, clientY: 40 });
    const labels = screen.queryAllByRole("menuitem").map((item) => item.textContent ?? "");
    expect(labels).toEqual(["Remove from desktop"]);
  });

  it("restores the divider to 60/40 on double-click", async () => {
    hydratePrefs({ "grapple.home.split.v1": "35" });
    renderApp();
    await screen.findByTestId("home-view");
    const split = home().querySelector(".rd-split") as HTMLElement;
    const divider = screen.getByRole("separator", { name: "Resize desktop and files" });
    expect(split.style.getPropertyValue("--rd-split")).toBe("35%");
    fireEvent.doubleClick(divider);
    expect(split.style.getPropertyValue("--rd-split")).toBe("60%");
    await flushPrefs();
    const calls = vi.mocked(settingsWrite).mock.calls;
    const last = calls[calls.length - 1]?.[0] ?? "";
    expect(parseSettingsFile(last).values["grapple.home.split.v1"]).toBe("60");
  });

  it("renames a folder in the file viewer and its pin follows", async () => {
    mem.seedFolder("Thesis");
    setPins([{ path: "Chats", x: 0, y: 0 }, { path: "Thesis", x: 16, y: 16 }]);
    renderApp();
    await screen.findByTestId("home-view");
    fireEvent.contextMenu(await findRowNamed("Thesis/"), { clientX: 40, clientY: 40 });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));
    const input = screen.getByRole("textbox", { name: "Name" });
    fireEvent.change(input, { target: { value: "Paper" } });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    await waitFor(() => expect(mem.has("Paper")).toBe(true));
    expect(mem.has("Thesis")).toBe(false);
    const parsed = JSON.parse(mem.desktopText) as { pins: Array<{ path: string }> };
    expect(parsed.pins.map((pin) => pin.path)).toContain("Paper");
    await waitFor(() =>
      expect(within(desktopEl()).getByRole("button", { name: "Paper" })).toBeTruthy(),
    );
  });

  it("shows the migration notice once and Show opens Chats", async () => {
    mem = new MemoryLibrary();
    mem.seedFolder("Thesis");
    mem.seedChat("Loose chat.grapple.json", "Loose chat");
    mem.layoutText = JSON.stringify({
      version: 1,
      folders: { "": { view: "desktop", positions: { Thesis: [48, 40] } } },
    });
    const first = renderApp();

    const notice = await waitFor(() => {
      const found = home().querySelector(".rd-notice");
      if (!found) throw new Error("No notice yet");
      return found as HTMLElement;
    });
    expect(notice.textContent).toContain("Loose chats moved to the Chats folder.");
    expect(mem.has("Chats/Loose chat.grapple.json")).toBe(true);
    expect(mem.has("Loose chat.grapple.json")).toBe(false);
    expect(JSON.parse(mem.desktopText).pins.map((pin: { path: string }) => pin.path)).toEqual([
      "Thesis",
      "Chats",
    ]);

    fireEvent.click(within(notice).getByRole("button", { name: "Show" }));
    await waitFor(() =>
      expect(screen.getByLabelText("Path").querySelector('[aria-current="page"]')?.textContent).toBe(
        "Chats",
      ),
    );
    expect(await screen.findByText("Loose chat")).toBeTruthy();
    expect(home().querySelector(".rd-notice")).toBeNull();
    first.unmount();

    renderApp();
    await screen.findByTestId("home-view");
    expect(home().querySelector(".rd-notice")).toBeNull();
  });

  it("sends a new chat without a folder to Chats and labels it Chats", async () => {
    renderApp();
    await screen.findByTestId("home-view");
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    const tab = await topTabs().findByRole("tab", { name: "New chat" });
    expect(within(tab).getByText("Chats")).toBeTruthy();
  });

  it("labels a chat left at the root as ~", async () => {
    mem.seedChat("Loose.grapple.json", "Loose");
    setPins([{ path: "Chats", x: 0, y: 0 }]);
    renderApp();
    await screen.findByTestId("home-view");
    fireEvent.doubleClick(await findRowNamed("Loose"));
    const tab = await topTabs().findByRole("tab", { name: "Loose" });
    expect(within(tab).getByText("~")).toBeTruthy();
  });
});

describe("stage 63: Home shows tokens and Library", () => {
  it("reads Library at the root and Library / Thesis inside a folder with no trailing separator", async () => {
    mem.seedFolder("Thesis");
    setPins([{ path: "Thesis", x: 16, y: 16 }]);
    renderApp();
    await screen.findByTestId("home-view");

    const rootPath = screen.getByLabelText("Path");
    expect([...rootPath.querySelectorAll(".rd-path-seg")].map((node) => node.textContent)).toEqual([
      "Library",
    ]);
    expect(rootPath.querySelector(".rd-path-sep")).toBeNull();

    fireEvent.doubleClick(await findRowNamed("Thesis/"));
    await waitFor(() =>
      expect(screen.getByLabelText("Path").querySelector('[aria-current="page"]')?.textContent).toBe(
        "Thesis",
      ),
    );
    const path = screen.getByLabelText("Path");
    expect([...path.querySelectorAll(".rd-path-seg")].map((node) => node.textContent)).toEqual([
      "Library",
      "Thesis",
    ]);
    expect(path.querySelectorAll(".rd-path-sep")).toHaveLength(1);
    const segments = [...path.querySelectorAll<HTMLElement>(".rd-path-seg")];
    const current = segments[segments.length - 1]!;
    expect(current.previousElementSibling?.textContent).toBe("/");
    expect(current.nextElementSibling).toBeNull();
    expect(path.textContent).not.toContain("Thesis/");
  });

  it("shows a chat row's tokens only, with no cents sign", async () => {
    mem.seedChat(
      "Free.grapple.json",
      "Free",
      [{ cents: 0.5, input: 8, output: 45, provider: "anthropic" }],
    );
    renderApp();
    await screen.findByTestId("home-view");
    const row = await findRowNamed("Free");
    await waitFor(() =>
      expect([...row.querySelectorAll(".rd-frow-num")][1]?.textContent).toBe("53"),
    );
    expect(row.textContent).not.toContain("¢");
  });

  it("reads a saved cost sort as tokens, and clicking Tokens sorts by tokens", async () => {
    mem.seedChat(
      "Low.grapple.json",
      "Low",
      [{ cents: 5, input: 10, output: 10, provider: "anthropic" }],
    );
    mem.seedChat(
      "High.grapple.json",
      "High",
      [{ cents: 0.001, input: 500, output: 500, provider: "anthropic" }],
    );
    mem.layoutText = JSON.stringify({
      version: 1,
      folders: {
        "": { view: "list", positions: {}, sort: { key: "cost", direction: "asc" } },
      },
    });
    renderApp();
    await screen.findByTestId("home-view");
    await waitFor(() => expect(rowNames()).toEqual(["Chats/", "Low", "High"]));
    expect(screen.getAllByRole("columnheader").map((node) => node.textContent)).toEqual([
      "name",
      "modified",
      "tokens ↑",
    ]);

    fireEvent.click(screen.getByRole("columnheader", { name: /^tokens/ }));
    await waitFor(() => expect(rowNames()).toEqual(["Chats/", "High", "Low"]));
  });

  it("shows a chat pin's tokens only, with no cents sign", async () => {
    mem.seedChat(
      "Plan.grapple.json",
      "Plan",
      [{ cents: 0.5, input: 120, output: 45, provider: "anthropic" }],
    );
    setPins([{ path: "Plan.grapple.json", x: 16, y: 16 }]);
    renderApp();
    await screen.findByTestId("home-view");
    const pin = await within(desktopEl()).findByRole("button", { name: "Plan" });
    await waitFor(() => expect(pin.querySelector(".sub")?.textContent).toBe("165 tokens"));
    expect(pin.querySelector(".sub")?.textContent).not.toContain("¢");
  });
});
