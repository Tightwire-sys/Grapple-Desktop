// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import App from "./App";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import { getAppInfo } from "../ipc/app";
import { deleteKey, keyStatus } from "../ipc/keys";
import { cancelSend } from "../ipc/send";
import { openRouterModels } from "../ipc/openrouter";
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
  memoryRead,
  memoryWrite,
  profilesRead,
  profilesWrite,
  settingsRead,
  settingsWrite,
  toolWrite,
  undoGet,
  undoPut,
} from "../ipc/library";
import { skillsList } from "../ipc/skills";
import { mcpList } from "../ipc/mcp";
import { clearChatFactsCache } from "./files/chat-facts";
import { clearThreadSummaryCache } from "./files/thread-summary";
import { MemoryLibrary } from "./test-utils/memory-library";
import { TEST_LAST_MODEL } from "./test-utils/fake-anthropic";
import { resetStartupForTest } from "./pixels/StartupOverlay";
import { resetPrefsForTests } from "./prefs";
import { typeInComposer } from "./test-utils/composer";

vi.mock("./Markdown", () => ({
  default: ({ text }: { text: string }) => <div className="md-test">{text}</div>,
}));
vi.mock("../ipc/app", () => ({ getAppInfo: vi.fn() }));
vi.mock("../ipc/keys", () => ({ keyStatus: vi.fn(), saveKey: vi.fn(), deleteKey: vi.fn() }));
vi.mock("../ipc/send", () => ({ send: vi.fn(), cancelSend: vi.fn() }));
vi.mock("../ipc/openrouter", () => ({
  openRouterModels: vi.fn(),
  openRouterSignIn: vi.fn(),
  cancelOpenRouterSignIn: vi.fn(),
  openOpenRouterKeys: vi.fn(),
}));
vi.mock("../ipc/skills", () => ({
  skillsList: vi.fn(),
  skillsRead: vi.fn(),
  skillsWrite: vi.fn(),
  skillsTrash: vi.fn(),
}));
vi.mock("../ipc/mcp", () => ({
  mcpList: vi.fn(),
  mcpServerReady: vi.fn(),
  mcpCall: vi.fn(),
  mcpCancelCall: vi.fn(),
}));
vi.mock("../ipc/attachments", () => ({
  attachmentPut: vi.fn(),
  attachmentGet: vi.fn(),
  attachmentPick: vi.fn(),
}));
vi.mock("../ipc/library", () => ({
  libraryRoot: vi.fn(),
  libraryList: vi.fn(),
  libraryRead: vi.fn(),
  libraryWrite: vi.fn(),
  libraryReadBytes: vi.fn(),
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
  settingsRead: vi.fn(),
  settingsWrite: vi.fn(),
  undoPut: vi.fn(),
  undoGet: vi.fn(),
}));

const NOW = "2026-12-23T10:00:00.000Z";
const CHAT_PATH = "Chats/Test.grapple.json";
const encoder = new TextEncoder();

let mem: MemoryLibrary;

function makeDeps(send: ReplyDeps["send"]): ReplyDeps {
  let next = 0;
  return {
    now: () => NOW,
    sleep: async () => {},
    newId: () => `id-${++next}`,
    send,
  };
}

function seedThreeExchanges(): void {
  mem.seedChat(
    CHAT_PATH,
    "Test",
    [
      { cents: 0.5, input: 100, output: 20, provider: "anthropic" },
      { cents: 0.5, input: 100, output: 20, provider: "anthropic" },
      { cents: 0.5, input: 100, output: 20, provider: "anthropic" },
    ],
    undefined,
    { provider: "anthropic", id: "claude-haiku-5-5" },
    true,
  );
}

async function openChat(): Promise<void> {
  const home = await screen.findByTestId("home-view");
  const folder = await waitFor(() => {
    const found = [...home.querySelectorAll<HTMLElement>(".rd-frow")].find(
      (row) => row.querySelector(".rd-frow-name > span:last-child")?.textContent === "Chats/",
    );
    if (!found) throw new Error("No Chats folder");
    return found;
  });
  fireEvent.doubleClick(folder);
  const row = await waitFor(() => {
    const found = [...home.querySelectorAll<HTMLElement>(".rd-frow")].find(
      (item) => item.querySelector(".rd-frow-name > span:last-child")?.textContent === "Test",
    );
    if (!found) throw new Error("No Test chat");
    return found;
  });
  await act(async () => {
    fireEvent.doubleClick(row);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await waitFor(() => expect(screen.getAllByTestId("assistant-message")).toHaveLength(3));
}

async function runCompact(): Promise<void> {
  typeInComposer("/comp");
  await waitFor(() => expect(document.querySelector(".rd-slash")).not.toBeNull());
  await act(async () => {
    fireEvent.click(document.querySelector(".rd-slash-row")!);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  resetStartupForTest();
  resetPrefsForTests();
  window.localStorage.clear();
  window.localStorage.setItem("grapple.lastModel.v1", TEST_LAST_MODEL);
  window.localStorage.setItem("grapple.chatNaming.v1", "off");
  clearChatFactsCache();
  clearThreadSummaryCache();
  mem = new MemoryLibrary();
  mem.seedFolder("Chats");
  mem.desktopText = JSON.stringify({ version: 1, pins: [], boxes: [] });
  vi.mocked(getAppInfo).mockResolvedValue({ name: "Grapple", version: "0.1.0" });
  vi.mocked(keyStatus).mockImplementation(async (provider: string) => provider === "anthropic");
  vi.mocked(deleteKey).mockResolvedValue(undefined);
  vi.mocked(cancelSend).mockResolvedValue(undefined);
  vi.mocked(openRouterModels).mockResolvedValue('{"data":[]}');
  vi.mocked(skillsList).mockResolvedValue([]);
  vi.mocked(mcpList).mockResolvedValue({ servers: [], configError: null });
  vi.mocked(libraryRoot).mockResolvedValue("/Users/test/Documents/Grapple");
  vi.mocked(libraryList).mockImplementation(async (dir) => mem.listEntries(dir));
  vi.mocked(libraryRead).mockImplementation(async (path) => mem.read(path));
  vi.mocked(libraryWrite).mockImplementation(async (path, contents) => mem.write(path, contents));
  vi.mocked(toolWrite).mockImplementation(async (path, contents) => mem.write(path, contents));
  vi.mocked(memoryRead).mockResolvedValue("");
  vi.mocked(memoryWrite).mockResolvedValue(undefined);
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
  vi.mocked(undoPut).mockResolvedValue(undefined);
  vi.mocked(undoGet).mockResolvedValue("");
});

afterEach(() => {
  cleanup();
  resetPrefsForTests();
  vi.clearAllMocks();
});

describe("stage 96: Escape in the locked bar keeps a pending branch", () => {
  it("keeps the branch on Escape inside the prompt bar and clears it on Escape outside", async () => {
    seedThreeExchanges();
    const gate: { release: (() => void) | null } = { release: null };
    const send: ReplyDeps["send"] = async (request, onEvent) => {
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 200, requestId: "req_hold" });
      onEvent({
        type: "chunk",
        bytes: encoder.encode(
          'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_h","usage":{"input_tokens":10}}}\n\n',
        ),
      });
      await new Promise<void>((resolve) => {
        gate.release = resolve;
      });
      onEvent({ type: "end" });
    };
    render(
      <ReplyDepsProvider deps={makeDeps(send)}>
        <App />
      </ReplyDepsProvider>,
    );
    await openChat();
    await runCompact();
    await waitFor(() =>
      expect(document.querySelector('[data-testid="summary-running"]')).not.toBeNull(),
    );
    expect(document.querySelector(".t-composer")?.getAttribute("data-run")).toBe("locked");

    const reply = screen.getAllByTestId("assistant-message")[0]!;
    fireEvent.click(reply.querySelector(".rd-msg-branch") as HTMLElement);
    await waitFor(() => expect(document.querySelector(".rd-branch-mark")).not.toBeNull());

    const composer = document.querySelector(".t-composer-input");
    if (!(composer instanceof HTMLElement)) throw new Error("No composer input");
    fireEvent.keyDown(composer, { key: "Escape" });
    expect(document.querySelector(".rd-branch-mark")).not.toBeNull();

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(document.querySelector(".rd-branch-mark")).toBeNull());
    gate.release?.();
  });
});
