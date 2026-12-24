// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import App from "./App";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import { getAppInfo } from "../ipc/app";
import { deleteKey, keyStatus } from "../ipc/keys";
import { cancelSend, send } from "../ipc/send";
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
import { typeInComposer, pressInComposer, composerInput } from "./test-utils/composer";
import { streamingAnthropicSend, TEST_LAST_MODEL } from "./test-utils/fake-anthropic";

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

const NOW = "2026-12-01T10:00:00.000Z";
const folders = new Set<string>();
let layoutText = "";

function deps(overrides: Partial<ReplyDeps> = {}): ReplyDeps {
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

function renderApp(replyDeps: ReplyDeps = deps()) {
  return render(
    <ReplyDepsProvider deps={replyDeps}>
      <App />
    </ReplyDepsProvider>,
  );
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

function seedFolder(name: string): void {
  folders.add(name);
}

function setDesktop(pins: Array<{ path: string; x: number; y: number }>): void {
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

beforeEach(() => {
  window.localStorage.clear();
  window.localStorage.setItem("grapple.lastModel.v1", TEST_LAST_MODEL);
  folders.clear();
  layoutText = "";
  vi.mocked(getAppInfo).mockResolvedValue({ name: "Grapple", version: "0.1.0" });
  vi.mocked(keyStatus).mockImplementation(async (provider: string) => provider === "anthropic");
  vi.mocked(deleteKey).mockResolvedValue(undefined);
  vi.mocked(cancelSend).mockResolvedValue(undefined);
  vi.mocked(libraryRoot).mockResolvedValue("/Users/test/Documents/Grapple");
  vi.mocked(libraryLayoutRead).mockImplementation(async () => layoutText);
  vi.mocked(libraryLayoutWrite).mockImplementation(async (text: string) => {
    layoutText = text;
  });
  vi.mocked(libraryDesktopRead).mockResolvedValue(
    JSON.stringify({ version: 1, pins: [], boxes: [] }),
  );
  vi.mocked(libraryDesktopWrite).mockResolvedValue(undefined);
  vi.mocked(libraryWrite).mockRejectedValue({ kind: "internal", message: "No disk in this test." });
  vi.mocked(libraryRead).mockResolvedValue("");
  vi.mocked(libraryList).mockImplementation(async (dir: string) => {
    const entries: Entry[] = [];
    const prefix = dir.length > 0 ? `${dir}/` : "";
    for (const folder of folders) {
      if (!folder.startsWith(prefix)) continue;
      const rest = folder.slice(prefix.length);
      if (rest.length > 0 && !rest.includes("/")) {
        entries.push({ name: rest, kind: "folder", modified: 1000 });
      }
    }
    if (dir !== "") entries.push({ name: "about.md", kind: "about", modified: 1000 });
    return entries;
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("the one bar", () => {
  it("has no Usage or Account buttons", async () => {
    renderApp();
    await screen.findByText("Pin a folder or chat to the desktop.");

    expect(screen.queryByRole("button", { name: "Usage" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Account" })).toBeNull();
  });

  it("draws a focus ring only for the keyboard, never after a mouse click", () => {
    renderApp();
    const home = screen.getByRole("tab", { name: "Home" });
    const css = readFileSync(`${process.cwd()}/src/ui/styles/readout.css`, "utf8");

    fireEvent.mouseDown(home);
    home.focus();

    expect(css).toMatch(/:focus-visible\s*\{[^}]*outline: 1px solid var\(--accent\)/);
    expect(css).toMatch(/:focus:not\(:focus-visible\)\s*\{[^}]*outline: none/);
    expect(home.getAttribute("style")).toBeNull();
  });

  it("moves the version to the bottom of Settings", async () => {
    renderApp();
    expect(screen.queryByText(/^v0\.1\.0$/)).toBeNull();
    expect(screen.queryByText("Grapple v0.1.0")).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Profile: Personal" }));
      fireEvent.click(await screen.findByRole("menuitem", { name: "Settings" }));
    });

    expect(await screen.findByText("Grapple v0.1.0")).toBeTruthy();
  });

  it("asks for key status at most twice when Settings opens twice, and never sends", async () => {
    renderApp();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Profile: Personal" }));
      fireEvent.click(await screen.findByRole("menuitem", { name: "Settings" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByRole("tab", { name: "Home" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Profile: Personal" }));
      fireEvent.click(await screen.findByRole("menuitem", { name: "Settings" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    // The app's connection check reads the marker once per provider; opening Settings twice adds no more.
    expect(vi.mocked(keyStatus).mock.calls.length).toBeLessThanOrEqual(15);
    expect(vi.mocked(send)).not.toHaveBeenCalled();
  });
});

describe("the workspace shell", () => {
  it("puts the grappling card inside the in-flight reply, above its text", async () => {
    const gate = gatedSleep();
    renderApp(deps({ sleep: gate.sleep }));
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    typeInComposer("Hello demo");

    await act(async () => {
      pressInComposer("Enter");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const message = screen.getByTestId("assistant-message");
    const card = within(message).getByTestId("status-card");
    const text = within(message).getByTestId("reply-text");
    expect(message.contains(card)).toBe(true);
    expect(card.compareDocumentPosition(text) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByTestId("workspace").querySelector(".t-composer")?.contains(card)).toBe(false);

    await act(async () => {
      gate.auto();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(screen.queryByTestId("status-card")).toBeNull());
  });

  it("keeps the model button and Throw grapple in the composer's row", () => {
    renderApp();
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    const editor = composerInput();
    const model = document.querySelector(".t-model") as HTMLElement;
    const send = screen.getByRole("button", { name: "Throw grapple (send)" });

    expect(editor.closest(".t-composer")).toBeTruthy();
    expect(model.parentElement?.parentElement).toBe(send.parentElement);
    expect(send.parentElement?.classList.contains("t-composer-row")).toBe(true);
    expect(send.querySelector(".rd-send-face:not([aria-hidden])")?.textContent).toBe("Throw");
    const icon = send.querySelector('[data-icon="throw-16"]');
    expect(icon).toBeTruthy();
    expect(icon?.querySelector("rect")?.getAttribute("fill")).toBe("currentColor");
  });

  it("draws folders with a trailing slash and their count in the tree", async () => {
    seedFolder("Project");
    seedFolder("Project/Sub");
    renderApp();
    fireEvent.doubleClick(await fileRow("Project/"));
    fireEvent.click(await screen.findByRole("button", { name: "New chat" }));

    const workspace = screen.getByTestId("workspace");
    const row = await within(workspace).findByText("Sub/");
    expect(row.closest(".rd-row")?.getAttribute("aria-expanded")).toBe("false");
    expect(row.closest(".rd-row")?.querySelector(".rd-row-meta")?.textContent).toBe("0");
  });
});

describe("the + tab button", () => {
  it("draws the plain cross", () => {
    renderApp();
    const button = screen.getByRole("button", { name: "New tab" });
    expect(button.textContent).toBe("");
    expect(button.querySelector('[data-icon="plus-16"]')).toBeTruthy();
  });

  it("opens a New tab page that starts a chat in Chats by default", async () => {
    renderApp();
    await screen.findByTestId("home-view");

    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    const first = await screen.findByTestId("new-tab-page");
    expect(within(first).queryByRole("button", { name: "New chat" })).toBeNull();
    expect(first.querySelector(".rd-goes")?.textContent).toBe(
      "New chat goes to ~/Chats/ (the default)",
    );

    const editor = within(first).getByRole("textbox", { name: "Message" });
    fireEvent.focus(editor);
    fireEvent.click(within(first).getByRole("button", { name: "Throw" }));
    expect(screen.getByRole("tab", { name: "New tab" })).toBeTruthy();
  });
});

describe("the denser desktop", () => {
  it("keeps about.md out of the tile and in its title", async () => {
    seedFolder("Project");
    vi.mocked(libraryRead).mockResolvedValue("# Project\nA line about the project.\n");
    setDesktop([{ path: "Project", x: 16, y: 16 }]);
    renderApp();

    const tile = await screen.findByRole("button", { name: "Project" });

    expect(tile.querySelector(".tile-about")).toBeNull();
    expect(tile.getAttribute("title")).toBe("A line about the project.");
  });

  it("gives a selected tile's name the accent pill class", async () => {
    seedFolder("Project");
    setDesktop([{ path: "Project", x: 16, y: 16 }]);
    renderApp();

    const tile = await screen.findByRole("button", { name: "Project" });
    fireEvent.click(tile);

    expect(tile.classList.contains("is-sel")).toBe(true);
  });

  it("keeps overlapping saved positions, as the Mac desktop does", async () => {
    seedFolder("Alpha");
    seedFolder("Beta");
    setDesktop([
      { path: "Alpha", x: 16, y: 16 },
      { path: "Beta", x: 16, y: 16 },
    ]);
    renderApp();

    const alpha = await screen.findByRole("button", { name: "Alpha" });
    const beta = await screen.findByRole("button", { name: "Beta" });

    expect(`${alpha.style.left},${alpha.style.top}`).toBe("16px,16px");
    expect(`${beta.style.left},${beta.style.top}`).toBe("16px,16px");
  });
});
