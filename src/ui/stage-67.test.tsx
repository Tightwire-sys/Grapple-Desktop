// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import App from "./App";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import { AssistantMessage } from "./workspace/ChatPanel";
import type { Message, ModelRef, Receipt, ToolCall } from "../core/types";
import { openLink } from "../ipc/export";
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
  libraryReadBytes,
  libraryRename,
  libraryRoot,
  librarySize,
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
  profilePickFolder,
  settingsRead,
  settingsWrite,
} from "../ipc/library";
import { clearChatFactsCache } from "./files/chat-facts";
import { MemoryLibrary } from "./test-utils/memory-library";

vi.mock("../ipc/app", () => ({ getAppInfo: vi.fn() }));
vi.mock("../ipc/keys", () => ({ keyStatus: vi.fn(), saveKey: vi.fn(), deleteKey: vi.fn() }));
vi.mock("../ipc/send", () => ({ send: vi.fn(), cancelSend: vi.fn() }));
vi.mock("../ipc/export", () => ({
  openLink: vi.fn(),
  fileExport: vi.fn(),
  fileReveal: vi.fn(),
}));
vi.mock("../ipc/library", () => ({
  libraryRoot: vi.fn(),
  libraryList: vi.fn(),
  libraryRead: vi.fn(),
  libraryReadBytes: vi.fn(),
  librarySize: vi.fn(),
  libraryWrite: vi.fn(),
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

const NOW = "2026-12-20T10:00:00.000Z";
let mem: MemoryLibrary;
let writeText: ReturnType<typeof vi.fn>;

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

function makeReceipt(
  kind: string,
  provider: Receipt["provider"] = "anthropic",
  model = "claude-opus-5-5",
): Receipt {
  return {
    id: "r1",
    provider,
    model,
    startedAt: NOW,
    finishedAt: NOW,
    request: {
      url: "https://api.anthropic.com/v1/messages",
      headers: {},
      body: "{}",
    },
    response: { status: 400, error: { kind, message: "raw provider text" } },
  };
}

function renderNotice(
  kind: string,
  provider: Receipt["provider"] = "anthropic",
  model = "claude-opus-5-5",
) {
  const receipt = makeReceipt(kind, provider, model);
  const message: Message = {
    id: "m1",
    role: "assistant",
    text: "",
    createdAt: NOW,
    receiptId: receipt.id,
  };
  const onRedo = vi.fn<(target: ModelRef) => void>();
  const onOpenSettings = vi.fn();
  const onSelect = vi.fn();
  const result = render(
    <AssistantMessage
      message={message}
      receipt={receipt}
      streaming={false}
      canRedo
      onRedo={onRedo}
      onOpenSettings={onOpenSettings}
      onSelect={onSelect}
    />,
  );
  return { ...result, onRedo, onOpenSettings, onSelect };
}

function activeWorkspace(): HTMLElement {
  const panels = screen.getAllByTestId("workspace");
  const active = panels.find(
    (panel) => panel.closest(".tab-panel")?.hasAttribute("hidden") === false,
  );
  if (!active) throw new Error("No active workspace.");
  return active;
}

beforeEach(() => {
  window.localStorage.clear();
  window.localStorage.setItem("grapple.chatNaming.v1", "off");
  clearChatFactsCache();
  mem = new MemoryLibrary();
  mem.seedFolder("Chats");
  mem.desktopText = JSON.stringify({
    version: 1,
    pins: [{ path: "Chats", x: 0, y: 0 }],
    boxes: [],
  });
  writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
  vi.mocked(getAppInfo).mockResolvedValue({ name: "Grapple", version: "0.1.0" });
  vi.mocked(keyStatus).mockResolvedValue(false);
  vi.mocked(saveKey).mockResolvedValue(undefined);
  vi.mocked(deleteKey).mockResolvedValue(undefined);
  vi.mocked(cancelSend).mockResolvedValue(undefined);
  vi.mocked(openLink).mockResolvedValue(undefined);
  vi.mocked(libraryRoot).mockResolvedValue("/Users/test/Documents/Grapple");
  vi.mocked(libraryList).mockImplementation(async (dir) => mem.listEntries(dir));
  vi.mocked(libraryRead).mockImplementation(async (path) => mem.read(path));
  vi.mocked(libraryReadBytes).mockImplementation(
    async (path) => new TextEncoder().encode(mem.read(path)).buffer as ArrayBuffer,
  );
  vi.mocked(librarySize).mockImplementation(async (path) => mem.read(path).length);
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
  vi.mocked(profilePickFolder).mockResolvedValue(null);
  vi.mocked(settingsRead).mockResolvedValue("");
  vi.mocked(settingsWrite).mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(navigator, "clipboard");
  vi.clearAllMocks();
});

describe("stage 67: failed replies, empty panes, the Trash count and Copy", () => {
  it("keeps readout.css byte-identical to the prototype and contains the folded failure card rules", () => {
    const root = process.cwd();
    const actual = readFileSync(join(root, "src/ui/styles/readout.css"), "utf8");
    const prototype = readFileSync(join(root, "docs/prototypes/readout/readout.css"), "utf8");
    expect(actual).toBe(prototype);
    expect(actual).toContain(".reply-notes[data-tone] { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 12px; margin-top: 10px; padding: 12px 12px 12px 14px; border-radius: 14px; font: 14px/1.5 var(--font-ui); }");
    const emptyRule = /(?:^|\n)\.t-empty-chat \{([^}]*)\}/.exec(actual)?.[1] ?? "";
    expect(emptyRule).toContain("flex: 1 1 auto");
    expect(emptyRule).toContain("justify-content: center");
    expect(emptyRule).toContain("min-height: 60%");
  });

  it("shows the out-of-credits card with Add credits (primary) then Try again", async () => {
    const { container, onRedo } = renderNotice("openrouter_402", "openrouter", "acme/model");
    const card = container.querySelector<HTMLElement>('.reply-notes[data-tone="error"]');
    expect(card).toBeTruthy();
    expect(card!.querySelector(".reply-note")?.textContent).toBe(
      "Your OpenRouter account is out of credits.",
    );
    expect(card!.querySelector(".error-text")).toBeNull();
    const buttons = within(card!).getAllByRole("button");
    expect(buttons.map((button) => button.textContent)).toEqual(["Add credits", "Try again"]);
    expect(buttons[0]!.classList.contains("t-btn--primary")).toBe(true);
    expect(buttons[1]!.classList.contains("t-btn--primary")).toBe(false);

    fireEvent.click(buttons[0]!);
    await waitFor(() =>
      expect(openLink).toHaveBeenCalledWith("https://openrouter.ai/settings/credits"),
    );
    fireEvent.click(buttons[1]!);
    expect(onRedo).toHaveBeenCalledWith({ provider: "openrouter", id: "acme/model" });
  });

  it("shows the cut-off card in amber with a plain Try again", () => {
    const { container, onRedo } = renderNotice("incomplete");
    const card = container.querySelector<HTMLElement>('.reply-notes[data-tone="warn"]');
    expect(card).toBeTruthy();
    expect(card!.querySelector(".reply-note")?.textContent).toBe(
      "The reply was cut off before it finished.",
    );
    const button = within(card!).getByRole("button", { name: "Try again" });
    expect(button.classList.contains("t-btn--primary")).toBe(false);
    fireEvent.click(button);
    expect(onRedo).toHaveBeenCalledWith({
      provider: "anthropic",
      id: "claude-opus-5-5",
    });
  });

  it("shows one primary Open Settings for a bad key, with no second button", () => {
    const { container, onOpenSettings } = renderNotice("authentication_error");
    const card = container.querySelector<HTMLElement>('.reply-notes[data-tone="error"]');
    expect(card).toBeTruthy();
    const buttons = screen.getAllByRole("button", { name: "Open Settings" });
    expect(buttons).toHaveLength(1);
    expect(buttons[0]!.classList.contains("t-btn--primary")).toBe(true);
    fireEvent.click(buttons[0]!);
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it("keeps a cancelled reply as a quiet Stopped line with no tone", () => {
    const { container } = renderNotice("cancelled");
    expect(container.querySelector(".reply-notes[data-tone]")).toBeNull();
    expect(screen.getByText("Stopped.", { selector: ".reply-note" })).toBeTruthy();
  });

  it("puts the Home Trash count inside the Trash button", async () => {
    mem.seedFile("Old notes.md", "old");
    mem.trash("Old notes.md");
    renderApp();
    const home = await screen.findByTestId("home-view");
    const trash = await waitFor(() =>
      within(home).getByRole("button", { name: "Trash, 1 item" }),
    );
    expect(trash.querySelector(".rd-tool-count")?.textContent).toBe("1");
  });

  it("puts the Workspace Trash count inside its button and labels it singular", async () => {
    mem.seedChat("One.grapple.json", "One");
    mem.seedFile("Old notes.md", "old");
    mem.trash("Old notes.md");
    renderApp();
    const home = await screen.findByTestId("home-view");
    const row = await waitFor(() => {
      const found = [...home.querySelectorAll(".rd-frow")].find(
        (candidate) =>
          candidate.querySelector(".rd-frow-name > span:last-child")?.textContent === "One",
      );
      if (!found) throw new Error("No file row for One");
      return found;
    });
    await act(async () => {
      fireEvent.doubleClick(row);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const workspace = activeWorkspace();
    const trash = await waitFor(() =>
      within(workspace).getByRole("button", { name: "Trash, 1 item" }),
    );
    expect(trash.querySelector(".rd-tool-count")?.textContent).toBe("1");
  });

  it("copies the reply's words, shows Copied, and leaves the selected receipt alone", async () => {
    const receipt: Receipt = {
      ...makeReceipt("network"),
      response: { status: 200, stopReason: "end_turn" },
    };
    const toolCall: ToolCall = {
      id: "t1",
      name: "read_file",
      input: { path: "notes.md" },
      result: { content: "status: ok\n---\n", isError: false },
      state: "done",
    };
    const message: Message = {
      id: "m1",
      role: "assistant",
      text: "Final words.",
      createdAt: NOW,
      receiptId: receipt.id,
      rounds: [{ text: "Let me look first.", calls: [toolCall] }],
    };
    const onSelect = vi.fn();
    const onCloseReceipt = vi.fn();
    render(
      <AssistantMessage
        message={message}
        receipt={receipt}
        streaming={false}
        selected
        receiptShown
        onSelect={onSelect}
        onCloseReceipt={onCloseReceipt}
        onOpenSettings={() => {}}
      />,
    );
    const button = screen.getByRole("button", { name: "Copy reply" });
    expect(button.textContent).toBe("Copy");
    fireEvent.click(button);
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith("Let me look first.\n\nFinal words."),
    );
    expect(button.textContent).toBe("Copied");
    expect(onSelect).not.toHaveBeenCalled();
    expect(onCloseReceipt).not.toHaveBeenCalled();
    expect(screen.getByTestId("assistant-message").getAttribute("aria-current")).toBe("true");
    expect(screen.getByRole("button", { name: "Receipt shown" })).toBeTruthy();
  });
});
