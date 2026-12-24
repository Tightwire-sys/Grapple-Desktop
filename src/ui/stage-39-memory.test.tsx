// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import App from "./App";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import type { SendEvent, SendRequest } from "../core/providers/send-events";
import { parseChat } from "../core/chat-file";
import { aboutPrompt, systemText } from "../core/about";
import { toolsGuide } from "../core/tools/guide";
import { estimateTokens, memoryPrompt } from "../core/memory";
import { MEMORY_TOKEN_BUDGET } from "../core/config";
import { getAppInfo } from "../ipc/app";
import { deleteKey, keyStatus, saveKey } from "../ipc/keys";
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
import { clearChatFactsCache } from "./files/chat-facts";
import { clearThreadSummaryCache } from "./files/thread-summary";
import { resetPrefsForTests } from "./prefs";
import { MemoryLibrary } from "./test-utils/memory-library";
import { pressInComposer, typeInComposer } from "./test-utils/composer";

vi.mock("../ipc/app", () => ({ getAppInfo: vi.fn() }));
vi.mock("../ipc/keys", () => ({ keyStatus: vi.fn(), saveKey: vi.fn(), deleteKey: vi.fn() }));
vi.mock("../ipc/send", () => ({ send: vi.fn(), cancelSend: vi.fn() }));
vi.mock("../ipc/openrouter", () => ({
  openRouterModels: vi.fn(),
  openRouterSignIn: vi.fn(),
  cancelOpenRouterSignIn: vi.fn(),
  openOpenRouterKeys: vi.fn(),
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
  profilePickFolder: vi.fn(),
  settingsRead: vi.fn(),
  settingsWrite: vi.fn(),
  undoPut: vi.fn(),
  undoGet: vi.fn(),
}));

const NOW = "2026-12-16T10:00:00.000Z";
const CHAT_PATH = "Chats/Chat.grapple.json";
const encoder = new TextEncoder();

let mem: MemoryLibrary;
let settingsStore = "";
const undoStore = new Map<string, string>();

function makeChat(memory?: "off"): string {
  return JSON.stringify(
    {
      grapple: 2,
      id: "chat-memory",
      title: "Chat",
      createdAt: NOW,
      updatedAt: NOW,
      ...(memory === undefined ? {} : { memory }),
      filesDir: "Chats/Chat",
      threads: [
        {
          id: "main",
          name: "main",
          head: null,
          forkedFrom: null,
          model: { provider: "anthropic", id: "claude-opus-5-5" },
          createdAt: NOW,
          updatedAt: NOW,
        },
      ],
      messages: [],
      receipts: {},
    },
    null,
    2,
  );
}

function makeDeps(send?: ReplyDeps["send"]): ReplyDeps {
  let next = 0;
  let tick = 0;
  const base = Date.parse(NOW);
  return {
    now: () => new Date(base + tick++ * 1000).toISOString(),
    sleep: async () => {},
    newId: () => `id-${++next}`,
    send: send ?? (async () => {}),
  };
}

function renderApp(deps: ReplyDeps = makeDeps()) {
  return render(
    <ReplyDepsProvider deps={deps}>
      <App />
    </ReplyDepsProvider>,
  );
}

async function openChatFromHome(folder: string, name: string): Promise<void> {
  const home = await screen.findByTestId("home-view");
  const folderRow = await waitFor(() => {
    const rows = [...home.querySelectorAll<HTMLElement>(".rd-frow")];
    const found =
      rows.find(
        (row) =>
          row.querySelector(".rd-frow-name > span:last-child")?.textContent === `${folder}/`,
      ) ??
      rows.find(
        (item) =>
          item.querySelector(".rd-frow-name > span:last-child")?.textContent === name,
      );
    if (!found) throw new Error(`No folder ${folder} or file ${name}`);
    return found;
  });
  if (folderRow.querySelector(".rd-frow-name > span:last-child")?.textContent === `${folder}/`) {
    fireEvent.doubleClick(folderRow);
  }
  const row = await waitFor(() => {
    const found = [...home.querySelectorAll<HTMLElement>(".rd-frow")].find(
      (item) => item.querySelector(".rd-frow-name > span:last-child")?.textContent === name,
    );
    if (!found) throw new Error(`No file ${name}`);
    return found;
  });
  await act(async () => {
    fireEvent.doubleClick(row);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function activeWorkspace(): HTMLElement {
  const panel = [...document.querySelectorAll<HTMLElement>(".tab-panel")].find(
    (el) => !el.hasAttribute("hidden"),
  );
  const workspace = panel?.querySelector<HTMLElement>(".rd-work");
  if (!workspace) throw new Error("No active workspace");
  return workspace;
}

function openMemoryTab(): void {
  openPaneTab(/memory/i);
}

function openPaneTab(name: RegExp): void {
  const head = activeWorkspace().querySelector<HTMLElement>(".rd-pane-head")!;
  fireEvent.click(within(head).getByRole("tab", { name }));
}

function memoryPane(): HTMLElement {
  const pane = activeWorkspace().querySelector<HTMLElement>(".rd-right .rd-mem");
  if (!pane) throw new Error("No memory pane");
  return pane;
}

function savedChat(): ReturnType<typeof parseChat> {
  const raw = [...mem.writes].reverse().find((write) => write.path === CHAT_PATH);
  const text = raw?.contents ?? mem.read(CHAT_PATH);
  return parseChat(text);
}

function memoryTextFixture(facts: string[]): string {
  return `# Memory\n\n${facts.map((fact) => `- ${fact}`).join("\n")}\n`;
}

beforeEach(() => {
  resetPrefsForTests();
  window.localStorage.clear();
  window.localStorage.setItem("grapple.chatNaming.v1", "off");
  clearChatFactsCache();
  clearThreadSummaryCache();
  settingsStore = "";
  undoStore.clear();
  mem = new MemoryLibrary();
  mem.seedFolder("Chats");
  mem.seedFolder("Chats/Chat");
  mem.seedFile("Chats/Chat/about.md", "# About\nA small project.\n");
  mem.desktopText = JSON.stringify({
    version: 1,
    pins: [{ path: "Chats", x: 0, y: 0 }],
    boxes: [],
  });
  vi.mocked(getAppInfo).mockResolvedValue({ name: "Grapple", version: "0.1.0" });
  vi.mocked(keyStatus).mockImplementation(async (provider: string) => provider === "anthropic");
  vi.mocked(saveKey).mockResolvedValue(undefined);
  vi.mocked(deleteKey).mockResolvedValue(undefined);
  vi.mocked(cancelSend).mockResolvedValue(undefined);
  vi.mocked(openRouterModels).mockResolvedValue('{"data":[]}');
  vi.mocked(libraryRoot).mockResolvedValue("/Users/test/Documents/Grapple");
  vi.mocked(libraryList).mockImplementation(async (dir) => mem.listEntries(dir));
  vi.mocked(libraryRead).mockImplementation(async (path) => mem.read(path));
  vi.mocked(libraryWrite).mockImplementation(async (path, contents) => mem.write(path, contents));
  vi.mocked(toolWrite).mockImplementation(async (path, contents) => mem.write(path, contents));
  vi.mocked(memoryRead).mockImplementation(async () => mem.memoryRead());
  vi.mocked(memoryWrite).mockImplementation(async (contents: string) => mem.memoryWrite(contents));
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
  vi.mocked(settingsRead).mockImplementation(async () => settingsStore);
  vi.mocked(settingsWrite).mockImplementation(async (contents) => {
    settingsStore = contents;
  });
  vi.mocked(undoPut).mockImplementation(async (id, text) => {
    undoStore.set(id, text);
  });
  vi.mocked(undoGet).mockImplementation(async (id) => {
    const value = undoStore.get(id);
    if (value === undefined) throw { kind: "internal", message: "No undo copy." };
    return value;
  });
});

afterEach(() => {
  cleanup();
  resetPrefsForTests();
  vi.clearAllMocks();
});

describe("stage 39: the Memory tab", () => {
  it("shows the lead, fact count and a 20-cell meter for the budget", async () => {
    const facts = [
      "I write in American English.",
      "My thesis is on sleep and naps in college students.",
      "Keep answers short unless I ask for detail.",
      "My advisor is Dr. Okafor; she prefers APA 7.",
    ];
    mem.memoryText = memoryTextFixture(facts);
    mem.seedFile(CHAT_PATH, makeChat());
    renderApp();
    await openChatFromHome("Chats", "Chat");
    openMemoryTab();
    const pane = await waitFor(() => memoryPane());
    await waitFor(() =>
      expect(pane.querySelector(".rd-mem-lead")?.textContent).toBe(
        "Grapple sends these to every model you chat with.",
      ),
    );
    const prompt = memoryPrompt(facts)!;
    const tokens = estimateTokens(prompt);
    const cells = pane.querySelectorAll(".rd-mem-bar .rd-splash-cell");
    expect(cells).toHaveLength(20);
    expect(
      pane.querySelectorAll(".rd-mem-bar .rd-splash-cell[data-on='true']"),
    ).toHaveLength(Math.ceil((tokens / MEMORY_TOKEN_BUDGET) * 20));
    expect(pane.querySelector(".rd-mem-size")?.textContent).toContain(
      `4 facts, about ${tokens} of 1,000 tokens`,
    );
    expect(pane.querySelector(".rd-mem-size")?.getAttribute("data-over")).toBeNull();
  });

  it("uses singular for one fact", async () => {
    mem.memoryText = "# Memory\n\n- One fact.\n";
    mem.seedFile(CHAT_PATH, makeChat());
    renderApp();
    await openChatFromHome("Chats", "Chat");
    openMemoryTab();
    await waitFor(() =>
      expect(memoryPane().querySelector(".rd-mem-size")?.textContent).toMatch(
        /^1 fact, about \d+ of 1,000 tokens$/,
      ),
    );
  });

  it("marks the line over budget while sending all of it", async () => {
    const longFacts = Array.from(
      { length: 16 },
      (_, index) => `${index} ${"x".repeat(270)}`,
    );
    mem.memoryText = memoryTextFixture(longFacts);
    mem.seedFile(CHAT_PATH, makeChat());
    renderApp();
    await openChatFromHome("Chats", "Chat");
    openMemoryTab();
    const pane = await waitFor(() => memoryPane());
    await waitFor(() =>
      expect(pane.querySelector(".rd-mem-size")?.getAttribute("data-over")).toBe("true"),
    );
    const text = pane.querySelector(".rd-mem-size")?.textContent ?? "";
    expect(text).toContain("16 facts, about ");
    expect(text).toContain("over the 1,000 budget. All of it is still sent.");
    expect(pane.querySelectorAll(".rd-mem-bar .rd-splash-cell[data-on='true']")).toHaveLength(20);
  });

  it("shows the empty state", async () => {
    mem.seedFile(CHAT_PATH, makeChat());
    renderApp();
    await openChatFromHome("Chats", "Chat");
    openMemoryTab();
    await waitFor(() =>
      expect(memoryPane().querySelector(".rd-mem-empty")?.textContent).toBe(
        "Nothing yet. Add a fact below, or ask a model to remember something.",
      ),
    );
  });

  it("adds, edits and forgets facts, with Undo", async () => {
    mem.memoryText = memoryTextFixture(["First fact."]);
    mem.seedFile(CHAT_PATH, makeChat());
    renderApp();
    await openChatFromHome("Chats", "Chat");
    openMemoryTab();
    const pane = await waitFor(() => memoryPane());
    await waitFor(() => expect(pane.querySelectorAll(".rd-mem-row")).toHaveLength(1));

    const input = (await within(pane).findByPlaceholderText(
      "Add something to remember",
    )) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "I prefer metric units." } });
    fireEvent.click(within(pane).getByRole("button", { name: "Add" }));
    await waitFor(() => expect(mem.memoryText).toContain("- I prefer metric units."));
    await waitFor(() => expect(pane.querySelectorAll(".rd-mem-row")).toHaveLength(2));
    expect(input.value).toBe("");

    // Return also adds.
    fireEvent.change(input, { target: { value: "I use Firefox." } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(mem.memoryText).toContain("- I use Firefox."));
    await waitFor(() => expect(pane.querySelectorAll(".rd-mem-row")).toHaveLength(3));

    // Edit in place with Return saves, Escape cancels.
    const rows = [...pane.querySelectorAll<HTMLElement>(".rd-mem-row")];
    fireEvent.click(within(rows[0]!).getByRole("button", { name: "Edit" }));
    const editingRow = pane.querySelector<HTMLElement>(".rd-mem-row[data-editing]")!;
    expect(editingRow).toBeTruthy();
    const editable = editingRow.querySelector<HTMLElement>(".rd-mem-tx")!;
    expect(editable.getAttribute("contenteditable")).toBe("true");
    editable.textContent = "Cancelled edit";
    fireEvent.keyDown(editable, { key: "Escape" });
    await waitFor(() => expect(mem.memoryText).toContain("- First fact."));
    expect(mem.memoryText).not.toContain("Cancelled edit");

    fireEvent.click(within(rows[0]!).getByRole("button", { name: "Edit" }));
    const editingAgain = pane.querySelector<HTMLElement>(".rd-mem-row[data-editing]")!;
    const editableAgain = editingAgain.querySelector<HTMLElement>(".rd-mem-tx")!;
    editableAgain.textContent = "Updated fact.";
    fireEvent.keyDown(editableAgain, { key: "Enter" });
    await waitFor(() => expect(mem.memoryText).toContain("- Updated fact."));
    expect(mem.memoryText).not.toContain("- First fact.");

    // Forget shows Undo in its place; Undo restores it.
    const updatedRows = [...pane.querySelectorAll<HTMLElement>(".rd-mem-row")];
    fireEvent.click(within(updatedRows[0]!).getByRole("button", { name: "Forget" }));
    await waitFor(() => expect(mem.memoryText).not.toContain("- Updated fact."));
    const undo = await waitFor(() => within(pane).getByRole("button", { name: "Undo" }));
    fireEvent.click(undo);
    await waitFor(() => expect(mem.memoryText).toContain("- Updated fact."));
    expect(pane.querySelectorAll(".rd-mem-row")).toHaveLength(3);
  });

  it("saves and cancels memory edits with buttons, Return, Escape and blur", async () => {
    mem.memoryText = memoryTextFixture(["First fact."]);
    mem.seedFile(CHAT_PATH, makeChat());
    renderApp();
    await openChatFromHome("Chats", "Chat");
    openMemoryTab();
    const pane = await waitFor(() => memoryPane());
    await waitFor(() =>
      expect(pane.querySelector(".rd-mem-row .rd-mem-tx")?.textContent).toBe("First fact."),
    );
    const startEdit = (): HTMLElement => {
      const row = pane.querySelector<HTMLElement>(".rd-mem-row")!;
      fireEvent.click(within(row).getByRole("button", { name: "Edit" }));
      return pane.querySelector<HTMLElement>(".rd-mem-row[data-editing] .rd-mem-tx")!;
    };
    const editingRow = (): HTMLElement | null =>
      pane.querySelector<HTMLElement>(".rd-mem-row[data-editing]");

    // Cancel by button drops the change.
    let editable = startEdit();
    const actions = within(editingRow()!);
    expect(actions.getByRole("button", { name: "Save" })).toBeTruthy();
    expect(actions.getByRole("button", { name: "Cancel" })).toBeTruthy();
    editable.textContent = "Cancelled by button";
    fireEvent.click(actions.getByRole("button", { name: "Cancel" }));
    expect(editingRow()).toBeNull();
    expect(mem.memoryText).toContain("- First fact.");
    expect(mem.memoryText).not.toContain("Cancelled by button");

    // Save by button.
    editable = startEdit();
    editable.textContent = "Saved by button.";
    fireEvent.click(within(editingRow()!).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mem.memoryText).toContain("- Saved by button."));
    await waitFor(() => expect(editingRow()).toBeNull());

    // Escape cancels.
    editable = startEdit();
    editable.textContent = "Cancelled by Escape";
    fireEvent.keyDown(editable, { key: "Escape" });
    expect(editingRow()).toBeNull();
    expect(mem.memoryText).toContain("- Saved by button.");

    // Return saves.
    editable = startEdit();
    editable.textContent = "Saved by Return.";
    fireEvent.keyDown(editable, { key: "Enter" });
    await waitFor(() => expect(mem.memoryText).toContain("- Saved by Return."));
    await waitFor(() => expect(editingRow()).toBeNull());

    // Blur saves a changed fact.
    editable = startEdit();
    editable.textContent = "Saved on blur.";
    fireEvent.blur(editable);
    await waitFor(() => expect(mem.memoryText).toContain("- Saved on blur."));
    await waitFor(() => expect(editingRow()).toBeNull());

    // An unchanged blur leaves edit mode without writing.
    const writesBefore = mem.memoryWrites.length;
    startEdit();
    fireEvent.blur(pane.querySelector<HTMLElement>(".rd-mem-row[data-editing] .rd-mem-tx")!);
    await waitFor(() => expect(editingRow()).toBeNull());
    expect(mem.memoryWrites.length).toBe(writesBefore);
    expect(mem.memoryText).toContain("- Saved on blur.");
  });

  it("refuses an overlong fact with the exact sentence", async () => {
    mem.memoryText = memoryTextFixture(["One."]);
    mem.seedFile(CHAT_PATH, makeChat());
    renderApp();
    await openChatFromHome("Chats", "Chat");
    openMemoryTab();
    const pane = await waitFor(() => memoryPane());
    const input = (await within(pane).findByPlaceholderText(
      "Add something to remember",
    )) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "x".repeat(281) } });
    fireEvent.click(within(pane).getByRole("button", { name: "Add" }));
    expect(await within(pane).findByText("Keep it under 280 characters.")).toBeTruthy();
    expect(mem.memoryText).toBe(memoryTextFixture(["One."]));
  });

  it("says memory.md changed on disk and reloads without writing", async () => {
    mem.memoryText = memoryTextFixture(["First fact.", "Second fact."]);
    mem.seedFile(CHAT_PATH, makeChat());
    renderApp();
    await openChatFromHome("Chats", "Chat");
    openMemoryTab();
    const pane = await waitFor(() => memoryPane());
    await waitFor(() => expect(pane.querySelectorAll(".rd-mem-row")).toHaveLength(2));
    const writesBefore = mem.memoryWrites.length;

    // The file changes in a text editor elsewhere.
    mem.memoryText = memoryTextFixture(["First fact edited outside."]);
    const rows = [...pane.querySelectorAll<HTMLElement>(".rd-mem-row")];
    fireEvent.click(within(rows[0]!).getByRole("button", { name: "Edit" }));
    const editable = pane.querySelector<HTMLElement>(".rd-mem-row[data-editing] .rd-mem-tx")!;
    editable.textContent = "My edit.";
    fireEvent.keyDown(editable, { key: "Enter" });

    expect(
      await within(pane).findByText("memory.md changed on disk. Try again."),
    ).toBeTruthy();
    expect(mem.memoryWrites.length).toBe(writesBefore);
    await waitFor(() =>
      expect(pane.querySelector(".rd-mem-row .rd-mem-tx")?.textContent).toBe(
        "First fact edited outside.",
      ),
    );
  });

  it("re-reads the file whenever the tab is shown again", async () => {
    mem.memoryText = memoryTextFixture(["First fact."]);
    mem.seedFile(CHAT_PATH, makeChat());
    renderApp();
    await openChatFromHome("Chats", "Chat");
    openMemoryTab();
    const pane = await waitFor(() => memoryPane());
    await waitFor(() =>
      expect(pane.querySelector(".rd-mem-row .rd-mem-tx")?.textContent).toBe("First fact."),
    );
    mem.memoryText = memoryTextFixture(["Changed on disk."]);
    openPaneTab(/receipt/i);
    openMemoryTab();
    await waitFor(() =>
      expect(memoryPane().querySelector(".rd-mem-row .rd-mem-tx")?.textContent).toBe(
        "Changed on disk.",
      ),
    );
  });

  it("writes the pill's setting to the chat file and saves the file path in the footer", async () => {
    mem.memoryText = memoryTextFixture(["One."]);
    mem.seedFile(CHAT_PATH, makeChat());
    renderApp();
    await openChatFromHome("Chats", "Chat");
    openMemoryTab();
    const pane = await waitFor(() => memoryPane());
    const pill = await within(pane).findByRole("switch", { name: "Use memory in this chat" });
    expect(pill.getAttribute("aria-checked")).toBe("true");
    expect(pill.getAttribute("title")).toBe("When off, this chat sends no memory.");
    expect(pill.querySelector(".rd-mem-box")?.getAttribute("data-on")).toBe("true");
    fireEvent.click(pill);
    await waitFor(() => expect(pill.getAttribute("aria-checked")).toBe("false"));
    expect(pill.querySelector(".rd-mem-box")?.getAttribute("data-on")).toBe("false");
    await waitFor(() => {
      const parsed = savedChat();
      expect(parsed.ok && parsed.chat.memory).toBe("off");
    });
    fireEvent.click(pill);
    await waitFor(() => expect(pill.getAttribute("aria-checked")).toBe("true"));
    await waitFor(() => {
      const parsed = savedChat();
      expect(parsed.ok && parsed.chat.memory).toBeUndefined();
    });
    expect(pane.querySelector(".rd-mem-foot")?.textContent).toContain(
      "Saved as plain text in .grapple/memory.md.",
    );
    expect(within(pane).getByRole("button", { name: "Open file" })).toBeTruthy();
  });
});

describe("stage 39: memory reaches the next call and the receipt", () => {
  it("sends facts added in the tab to Claude and hides them (and the slip line) when off", async () => {
    mem.seedFile(CHAT_PATH, makeChat());
    const sse = [
      'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","usage":{"input_tokens":10}}}\n\n',
      'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"}}\n\n',
      'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
      'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":2}}\n\n',
      'event: message_stop\ndata: {"type":"message_stop"}\n\n',
    ].join("");
    const bodies: string[] = [];
    const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
      bodies.push(request.body);
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 200, requestId: "req_1" });
      onEvent({ type: "chunk", bytes: encoder.encode(sse) });
      onEvent({ type: "end" });
    };
    renderApp(makeDeps(send));
    await openChatFromHome("Chats", "Chat");
    openMemoryTab();
    const pane = await waitFor(() => memoryPane());
    const input = (await within(pane).findByPlaceholderText(
      "Add something to remember",
    )) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "I write in American English." } });
    fireEvent.click(within(pane).getByRole("button", { name: "Add" }));
    await waitFor(() => expect(mem.memoryText).toContain("- I write in American English."));

    // Send with memory on.
    fireEvent.focus(document.querySelector<HTMLElement>(".t-composer-input")!);
    typeInComposer("Hello");
    await act(async () => {
      pressInComposer("Enter");
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(screen.getByText("ok")).toBeTruthy());
    const memoryText = memoryPrompt(["I write in American English."])!;
    const aboutText = aboutPrompt("# About\nA small project.\n")!;
    expect(JSON.parse(bodies[0]!).system).toBe(
      systemText(toolsGuide("Chats", true, true), memoryText, aboutText),
    );
    openPaneTab(/receipt/i);
    await waitFor(() => {
      const receiptStrip = document.querySelector<HTMLElement>(".t-slip");
      expect(receiptStrip?.textContent).toContain("Memory");
      expect(receiptStrip?.textContent).toContain("1 fact, ≈");
    });
    expect(document.querySelector("[data-testid='memory-sent']")?.textContent).toContain(
      memoryText,
    );

    // Turn memory off and send again: no system, no memory line on the new receipt.
    openPaneTab(/memory/i);
    const paneAgain = await waitFor(() => memoryPane());
    fireEvent.click(
      await within(paneAgain).findByRole("switch", { name: "Use memory in this chat" }),
    );
    await waitFor(() =>
      expect(
        within(paneAgain)
          .getByRole("switch", { name: "Use memory in this chat" })
          .getAttribute("aria-checked"),
      ).toBe("false"),
    );
    fireEvent.focus(document.querySelector<HTMLElement>(".t-composer-input")!);
    typeInComposer("Again");
    await act(async () => {
      pressInComposer("Enter");
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(JSON.parse(bodies[1]!).system).toBe(
      systemText(toolsGuide("Chats", true, true), undefined, aboutText),
    );
    expect(bodies[1]).not.toContain("About the person you are helping");
    openPaneTab(/receipt/i);
    await waitFor(() =>
      expect(document.querySelector<HTMLElement>(".t-slip")?.textContent).not.toContain(
        "Memory",
      ),
    );
    expect(document.querySelector("[data-testid='memory-sent']")).toBeNull();
  });
});
