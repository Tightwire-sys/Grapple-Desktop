// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import App from "./App";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import type { SendEvent, SendRequest } from "../core/providers/send-events";
import { notesIndexPrompt, parseNote, writeNote } from "../core/notes";
import OverflowText from "./primitives/OverflowText";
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
  notesList,
  notesRead,
  notesTrash,
  notesWrite,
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
import { hydratePrefs, resetPrefsForTests } from "./prefs";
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
  notesList: vi.fn(),
  notesRead: vi.fn(),
  notesWrite: vi.fn(),
  notesTrash: vi.fn(),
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
let noteStore: Map<string, string>;
let noteTrashed: string[];
let settingsStore = "";
const undoStore = new Map<string, string>();

function makeChat(memory?: "off"): string {
  return JSON.stringify(
    {
      grapple: 2,
      id: "chat-notes",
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

function seedNote(title: string, keywords: string[], body: string, updated = "2026-12-21"): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  noteStore.set(slug, writeNote({ title, keywords, updated, body }));
  return slug;
}

function simpleChat(title: string): string {
  return JSON.stringify(
    {
      grapple: 2,
      id: `chat-${title}`,
      title,
      createdAt: NOW,
      updatedAt: NOW,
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

function seedTabChats(count: number, active = 0): string[] {
  const tabs: Array<Record<string, unknown>> = [];
  const paths: string[] = [];
  for (let index = 1; index <= count; index += 1) {
    const path = `Chats/Chat ${index}.grapple.json`;
    mem.seedFile(path, simpleChat(`Chat ${index}`));
    paths.push(path);
    tabs.push({ kind: "chat", path });
  }
  window.localStorage.setItem(
    "grapple.tabs.v1",
    JSON.stringify({ version: 1, active, tabs }),
  );
  return paths;
}

function topTab(name: string): HTMLElement {
  const tabs = within(screen.getByRole("tablist", { name: "Tabs" })).getAllByRole("tab");
  const found = tabs.find((tab) => tab.getAttribute("aria-label") === name);
  if (!found) throw new Error(`No tab ${name}`);
  return found;
}

function topTabNames(): string[] {
  return within(screen.getByRole("tablist", { name: "Tabs" }))
    .getAllByRole("tab")
    .filter((tab) => tab.classList.contains("rd-tab"))
    .map((tab) => tab.getAttribute("aria-label") ?? "");
}

function lengthStream(): string {
  return [
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_len","usage":{"input_tokens":10}}}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"length"},"usage":{"output_tokens":64}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ].join("");
}

function makeDeps(overrides: Partial<ReplyDeps> = {}): ReplyDeps {
  let next = 0;
  let tick = 0;
  const base = Date.parse(NOW);
  return {
    now: () => new Date(base + tick++ * 1000).toISOString(),
    sleep: async () => {},
    newId: () => `id-${++next}`,
    send: async () => {},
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

function openPaneTab(name: RegExp): void {
  const head = activeWorkspace().querySelector<HTMLElement>(".rd-pane-head")!;
  fireEvent.click(within(head).getByRole("tab", { name }));
}

function memoryPane(): HTMLElement {
  const pane = activeWorkspace().querySelector<HTMLElement>(".rd-right .rd-mem");
  if (!pane) throw new Error("No memory pane");
  return pane;
}

function openMemoryTab(): void {
  openPaneTab(/memory/i);
}

async function sendNow(text = "Go"): Promise<void> {
  if (screen.queryByRole("button", { name: "Formatting" }) === null) {
    fireEvent.focus(document.querySelector<HTMLElement>(".t-composer-input")!);
  }
  typeInComposer(text);
  await act(async () => {
    pressInComposer("Enter");
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function typeInActiveComposer(text: string): Promise<void> {
  const input = await waitFor(() => {
    const found = document.querySelector<HTMLElement>(
      ".tab-panel:not([hidden]) .t-composer-input",
    );
    if (!found) throw new Error("No active composer");
    return found;
  });
  fireEvent.focus(input);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  typeInComposer(text);
}

function toolStream(calls: Array<{ id: string; name: string; input: unknown }>): string {
  const parts: string[] = [
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","usage":{"input_tokens":10}}}\n\n',
  ];
  let index = 0;
  for (const call of calls) {
    parts.push(
      `event: content_block_start\ndata: {"type":"content_block_start","index":${index},"content_block":{"type":"tool_use","id":${JSON.stringify(call.id)},"name":${JSON.stringify(call.name)},"input":{}}}\n\n`,
      `event: content_block_delta\ndata: {"type":"content_block_delta","index":${index},"delta":{"type":"input_json_delta","partial_json":${JSON.stringify(JSON.stringify(call.input))}}}\n\n`,
      `event: content_block_stop\ndata: {"type":"content_block_stop","index":${index}}\n\n`,
    );
    index += 1;
  }
  parts.push(
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":4}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  );
  return parts.join("");
}

function textStream(text: string): string {
  return [
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_2","usage":{"input_tokens":10}}}\n\n',
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
    `event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":${JSON.stringify(text)}}}\n\n`,
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":3}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ].join("");
}

function scriptedSend(streams: string[]) {
  const bodies: string[] = [];
  const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
    const index = bodies.length;
    bodies.push(request.body);
    onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
    onEvent({ type: "head", status: 200, requestId: `req_${index + 1}` });
    onEvent({ type: "chunk", bytes: encoder.encode(streams[index] ?? textStream("Done.")) });
    onEvent({ type: "end" });
  };
  return { bodies, send };
}

async function waitCard(): Promise<HTMLElement> {
  return waitFor(() => {
    const found = document.querySelector<HTMLElement>(".rd-write");
    if (!found) throw new Error("No card");
    return found;
  });
}

beforeEach(() => {
  resetPrefsForTests();
  window.localStorage.clear();
  window.localStorage.setItem("grapple.chatNaming.v1", "off");
  clearChatFactsCache();
  clearThreadSummaryCache();
  settingsStore = "";
  noteStore = new Map();
  noteTrashed = [];
  undoStore.clear();
  mem = new MemoryLibrary();
  mem.seedFolder("Chats");
  mem.seedFolder("Chats/Chat");
  mem.seedFile("Chats/Chat/about.md", "# About\nA small project.\n");
  mem.memoryText = "- I write in American English.\n- My thesis is on sleep.\n";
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
  vi.mocked(notesList).mockImplementation(async () =>
    [...noteStore.entries()].map(([slug, text]) => ({ slug, text })),
  );
  vi.mocked(notesRead).mockImplementation(async (slug) => {
    const text = noteStore.get(slug);
    if (text === undefined) throw { kind: "internal", message: "No such note." };
    return text;
  });
  vi.mocked(notesWrite).mockImplementation(async (slug, contents) => {
    noteStore.set(slug, contents);
  });
  vi.mocked(notesTrash).mockImplementation(async (slug) => {
    noteStore.delete(slug);
    noteTrashed.push(slug);
    return `${slug}.md.1`;
  });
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
  vi.unstubAllGlobals();
});

describe("stage 73: the Memory pane notes section", () => {
  it("renders both sections from the fakes", async () => {
    seedNote("Survey methodology decisions", ["survey", "sampling", "IRB"], "Use a stratified sample.");
    seedNote("Lisbon trip, March", ["travel", "Lisbon"], "Book the museum.");
    mem.seedFile(CHAT_PATH, makeChat());
    renderApp();
    await openChatFromHome("Chats", "Chat");
    openMemoryTab();
    const pane = await waitFor(() => memoryPane());
    await waitFor(() => expect(pane.querySelectorAll(".rd-note-row")).toHaveLength(2));

    const headings = [...pane.querySelectorAll<HTMLElement>(".rd-mem-h")].map((node) => ({
      title: node.firstElementChild?.textContent,
      note: node.querySelector(".rd-mem-h-note")?.textContent,
    }));
    expect(headings).toEqual([
      { title: "Always sent", note: "Short facts, sent with every chat" },
      { title: "Notes", note: "Looked up when relevant" },
    ]);
    const rows = [...pane.querySelectorAll<HTMLElement>(".rd-note-row")];
    expect(rows[0]?.querySelector(".rd-note-title")?.textContent).toBe(
      "Survey methodology decisions",
    );
    expect(rows[0]?.querySelector(".rd-note-title")?.classList.contains("rd-ovf")).toBe(true);
    expect(rows[0]?.querySelector(".rd-note-size")?.textContent).toBe("~6 tokens");
    expect([...rows[0]!.querySelectorAll(".rd-note-key")].map((node) => node.textContent)).toEqual([
      "survey",
      "sampling",
      "IRB",
    ]);
    expect(pane.querySelector(".rd-mem-size")?.textContent).toMatch(
      /^2 facts and 2 notes, about \d+ of 2,500 tokens$/,
    );
    expect(within(pane).getByRole("button", { name: "+ New note" })).toBeTruthy();
  });

  it("opens a note, edits its title, keywords and body, and saves it", async () => {
    const slug = seedNote("Survey methodology", ["survey"], "Old body.\n");
    mem.seedFile(CHAT_PATH, makeChat());
    renderApp();
    await openChatFromHome("Chats", "Chat");
    openMemoryTab();
    const pane = await waitFor(() => memoryPane());
    const row = await waitFor(() => {
      const found = pane.querySelector<HTMLElement>(".rd-note-row");
      if (!found) throw new Error("No note row");
      return found;
    });
    fireEvent.click(row);
    await waitFor(() => expect(pane.querySelector(".rd-note-editor")).toBeTruthy());
    expect(within(pane).getByRole("button", { name: "Back to notes" })).toBeTruthy();
    expect(pane.textContent).toContain("Survey methodology");
    expect([...pane.querySelectorAll(".rd-note-editor .rd-note-key")].map((n) => n.textContent)).toEqual([
      "survey",
    ]);

    fireEvent.click(within(pane).getByRole("button", { name: "Edit" }));
    const titleInput = (await within(pane).findByLabelText("Note title")) as HTMLInputElement;
    const keywordsInput = (await within(pane).findByLabelText("Keywords")) as HTMLInputElement;
    fireEvent.change(titleInput, { target: { value: "Survey methodology decisions" } });
    fireEvent.change(keywordsInput, { target: { value: "survey, sampling, IRB" } });
    await waitFor(() => expect(pane.querySelector(".rd-doc-cm .cm-editor")).toBeTruthy());
    const view = EditorView.findFromDOM(pane.querySelector(".rd-doc-cm .cm-editor") as HTMLElement)!;
    act(() => {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "New body.\n" } });
    });
    fireEvent.click(within(pane).getByRole("button", { name: "Read" }));
    await waitFor(() => expect(notesWrite).toHaveBeenCalled());
    expect(vi.mocked(notesWrite).mock.calls[0]?.[0]).toBe(slug);
    const saved = parseNote(noteStore.get(slug)!, slug);
    expect(saved.title).toBe("Survey methodology decisions");
    expect(saved.keywords).toEqual(["survey", "sampling", "IRB"]);
    expect(saved.body).toBe("New body.\n");

    fireEvent.click(within(pane).getByRole("button", { name: "Back to notes" }));
    await waitFor(() =>
      expect(pane.querySelector(".rd-note-title")?.textContent).toBe(
        "Survey methodology decisions",
      ),
    );
  });

  it("moves a deleted note to the Trash", async () => {
    const slug = seedNote("Lisbon trip, March", ["travel"], "Book the museum.");
    mem.seedFile(CHAT_PATH, makeChat());
    renderApp();
    await openChatFromHome("Chats", "Chat");
    openMemoryTab();
    const pane = await waitFor(() => memoryPane());
    const row = await waitFor(() => {
      const found = pane.querySelector<HTMLElement>(".rd-note-row");
      if (!found) throw new Error("No note row");
      return found;
    });
    fireEvent.click(row);
    await waitFor(() => expect(pane.querySelector(".rd-note-editor")).toBeTruthy());
    fireEvent.click(within(pane).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(notesTrash).toHaveBeenCalledWith(slug));
    expect(noteTrashed).toEqual([slug]);
    await waitFor(() => expect(pane.querySelector(".rd-note-row")).toBeNull());
    expect(pane.querySelector(".rd-note-editor")).toBeNull();
  });

  it("shows the recall step text, bold titles, and no Allow card", async () => {
    seedNote("Survey methodology decisions", ["survey", "sampling"], "Use a stratified sample.");
    mem.seedFile(CHAT_PATH, makeChat());
    const fake = scriptedSend([
      toolStream([
        { id: "toolu_1", name: "recall", input: { query: "sampling" } },
        { id: "toolu_2", name: "recall", input: { query: "zzzz" } },
      ]),
      textStream("Here is the answer."),
    ]);
    renderApp(makeDeps({ send: fake.send }));
    await openChatFromHome("Chats", "Chat");
    await sendNow("When is my committee meeting?");
    await waitFor(() => expect(document.querySelector(".rd-steps-head")).toBeTruthy());
    for (const head of document.querySelectorAll<HTMLElement>(
      ".rd-steps-head[aria-expanded='false']",
    )) {
      fireEvent.click(head);
    }
    await waitFor(() => expect(document.querySelectorAll(".rd-recall-step")).toHaveLength(2));
    const steps = [...document.querySelectorAll<HTMLElement>(".rd-recall-step")];
    expect(steps[0]?.textContent).toBe("Looked up Survey methodology decisions");
    expect(steps[0]?.querySelector("b")?.textContent).toBe("Survey methodology decisions");
    expect(steps[1]?.textContent).toBe("Looked in notes: no match");
    expect(document.querySelector(".rd-write")).toBeNull();
    await waitFor(() => expect(screen.getByText("Here is the answer.")).toBeTruthy());
  });
});

describe("stage 73: save_note Allow card and Undo", () => {
  it("shows the card with title, keywords and diff, and Undo moves a new note to the Trash", async () => {
    mem.seedFile(CHAT_PATH, makeChat());
    const fake = scriptedSend([
      toolStream([
        {
          id: "toolu_1",
          name: "save_note",
          input: {
            title: "Survey methodology decisions",
            keywords: "survey, sampling",
            body: "Use a stratified sample.\n",
          },
        },
      ]),
      textStream("Saved the note."),
    ]);
    renderApp(makeDeps({ send: fake.send }));
    await openChatFromHome("Chats", "Chat");
    await sendNow("Save a note about survey methodology");
    const card = await waitCard();
    expect(card.textContent).toContain("Survey methodology decisions");
    expect(card.textContent).toContain("survey, sampling");
    expect(card.textContent).toContain("Use a stratified sample.");
    expect(card.querySelector(".rd-diff")).toBeTruthy();
    expect(noteStore.size).toBe(0);
    fireEvent.click(within(card).getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(noteStore.size).toBe(1));
    const text = noteStore.get("survey-methodology-decisions")!;
    expect(parseNote(text, "survey-methodology-decisions").body).toBe("Use a stratified sample.\n");
    await waitFor(() => expect(screen.getByText("Saved the note.")).toBeTruthy());
    const undo = await waitFor(() => {
      for (const head of document.querySelectorAll<HTMLButtonElement>(
        ".rd-steps-head[aria-expanded='false']",
      )) {
        fireEvent.click(head);
      }
      const found = document.querySelector<HTMLButtonElement>(".rd-step-undo");
      if (!found) throw new Error("No undo button");
      return found;
    });
    fireEvent.click(undo);
    await waitFor(() => expect(notesTrash).toHaveBeenCalledWith("survey-methodology-decisions"));
    expect(noteStore.size).toBe(0);
  });

  it("removes both tools and the index when memory is off", async () => {
    seedNote("Survey methodology decisions", ["survey"], "Use a stratified sample.");
    mem.seedFile(CHAT_PATH, makeChat("off"));
    const fake = scriptedSend([textStream("ok")]);
    renderApp(makeDeps({ send: fake.send }));
    await openChatFromHome("Chats", "Chat");
    await sendNow("Hello");
    await waitFor(() => expect(fake.bodies.length).toBeGreaterThan(0));
    const body = JSON.parse(fake.bodies[0]!) as {
      system?: string;
      tools?: Array<{ name?: string; function?: { name?: string } }>;
    };
    expect(body.system ?? "").not.toContain("Notes you can look up with recall");
    expect(body.system ?? "").not.toContain("About the person you are helping");
    const toolNames = (body.tools ?? []).map((tool) => tool.name ?? tool.function?.name);
    expect(toolNames).not.toContain("recall");
    expect(toolNames).not.toContain("save_note");
    expect(notesIndexPrompt([])).toBeNull();
  });
});

describe("stage 73: OverflowText", () => {
  it("sets data-ovf, --ovf-shift and --ovf-dur from fake sizes", () => {
    let callback: ResizeObserverCallback | null = null;
    class FakeObserver {
      constructor(cb: ResizeObserverCallback) {
        callback = cb;
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    vi.stubGlobal("ResizeObserver", FakeObserver);
    const { container } = render(<OverflowText text="A very long name" />);
    const outer = container.querySelector<HTMLElement>(".rd-ovf")!;
    expect(outer.querySelector(".rd-ovf-in")?.textContent).toBe("A very long name");
    expect(outer.getAttribute("title")).toBeNull();
    expect(outer.dataset.ovf).toBeUndefined();

    Object.defineProperty(outer, "scrollWidth", { value: 260, configurable: true });
    Object.defineProperty(outer, "clientWidth", { value: 100, configurable: true });
    act(() => {
      callback?.([] as unknown as ResizeObserverEntry[], {} as ResizeObserver);
    });
    expect(outer.dataset.ovf).toBe("true");
    expect(outer.style.getPropertyValue("--ovf-shift")).toBe("160px");
    expect(outer.style.getPropertyValue("--ovf-dur")).toBe(
      `${Math.max(3, 160 / (0.35 * 40))}s`,
    );
    expect(outer.getAttribute("title")).toBe("A very long name");

    Object.defineProperty(outer, "scrollWidth", { value: 120, configurable: true });
    act(() => {
      callback?.([] as unknown as ResizeObserverEntry[], {} as ResizeObserver);
    });
    expect(outer.style.getPropertyValue("--ovf-shift")).toBe("20px");
    expect(outer.style.getPropertyValue("--ovf-dur")).toBe("3s");
  });
});

describe("stage 73 fix round 2: styles", () => {
  it("keeps every .rd-ovf rule in the folded readout stylesheet", () => {
    const readout = readFileSync(`${process.cwd()}/src/ui/styles/readout.css`, "utf8");
    expect(readout).toContain(".rd-ovf { display: block;");
    expect(readout).toContain(".rd-ovf > .rd-ovf-in { display: inline-block; }");
  });
});

describe("stage 73 fix round: the tab limit", () => {
  it("opening a 13th tab closes the least recently used idle tab and offers Reopen", async () => {
    seedTabChats(12);
    renderApp();
    await waitFor(() => expect(topTabNames()).toHaveLength(12));
    for (let index = 1; index <= 12; index += 1) {
      await act(async () => {
        fireEvent.click(topTab(`Chat ${index}`));
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    }
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    await waitFor(() => expect(topTabNames()).toHaveLength(12));
    expect(topTabNames()).not.toContain("Chat 1");
    expect(topTabNames()).toContain("New tab");
    const notice = document.querySelector<HTMLElement>(".rd-notice");
    expect(notice?.textContent).toContain("Closed “Chat 1” to stay at 12 tabs.");
    const reopen = within(notice!).getByRole("button", { name: "Reopen" });
    fireEvent.click(reopen);
    await waitFor(() => expect(topTabNames()).toContain("Chat 1"));
    expect(topTabNames()).toHaveLength(12);
  });

  it("keeps a tab with unsent text and closes the next least recently used idle tab", async () => {
    seedTabChats(12);
    renderApp();
    await waitFor(() => expect(topTabNames()).toHaveLength(12));
    await typeInActiveComposer("draft");
    for (let index = 2; index <= 12; index += 1) {
      await act(async () => {
        fireEvent.click(topTab(`Chat ${index}`));
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    }
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    await waitFor(() => expect(topTabNames()).toHaveLength(12));
    expect(topTabNames()).toContain("Chat 1");
    expect(topTabNames()).not.toContain("Chat 2");
  });

  it("opens nothing and says to close a tab when every tab has unsent text", async () => {
    seedTabChats(12);
    renderApp();
    await waitFor(() => expect(topTabNames()).toHaveLength(12));
    for (let index = 1; index <= 12; index += 1) {
      await act(async () => {
        fireEvent.click(topTab(`Chat ${index}`));
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      await typeInActiveComposer("draft");
    }
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    const notice = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(".rd-notice");
      if (!found) throw new Error("No tab notice");
      return found;
    });
    expect(notice.textContent).toContain("Close a tab to open another.");
    expect(within(notice).queryByRole("button", { name: "Reopen" })).toBeNull();
    expect(topTabNames()).toHaveLength(12);
    expect(topTabNames()).not.toContain("New tab");
  });
});

describe("stage 73 fix round: a chat inside a subfolder of Chats", () => {
  it("lists the subfolder's files as the tool root", async () => {
    mem.seedFolder("Chats/Trip notes");
    mem.seedFile("Chats/Trip notes/photo.png", "image bytes");
    mem.seedFile("Chats/Trip notes/plan.grapple.json", simpleChat("plan"));
    window.localStorage.setItem(
      "grapple.tabs.v1",
      JSON.stringify({
        version: 1,
        active: 0,
        tabs: [{ kind: "chat", path: "Chats/Trip notes/plan.grapple.json" }],
      }),
    );
    const fake = scriptedSend([
      toolStream([{ id: "t1", name: "list_files", input: {} }]),
      textStream("Listed."),
    ]);
    renderApp(makeDeps({ send: fake.send }));
    await waitFor(() =>
      expect(
        document.querySelector(".tab-panel:not([hidden]) .rd-center .t-title")?.textContent,
      ).toBe("plan"),
    );
    await sendNow("List the files");
    await waitFor(() => expect(fake.bodies).toHaveLength(2));
    expect(fake.bodies[1]).toContain("photo.png");
    expect(fake.bodies[1]).not.toContain("isn't in a project folder yet");
  });

  it("keeps the loose-chat line for a chat sitting directly in Chats", async () => {
    mem.seedFile("Chats/Loose.grapple.json", simpleChat("Loose"));
    window.localStorage.setItem(
      "grapple.tabs.v1",
      JSON.stringify({
        version: 1,
        active: 0,
        tabs: [{ kind: "chat", path: "Chats/Loose.grapple.json" }],
      }),
    );
    const fake = scriptedSend([
      toolStream([{ id: "t1", name: "list_files", input: {} }]),
      textStream("Listed."),
    ]);
    renderApp(makeDeps({ send: fake.send }));
    await waitFor(() =>
      expect(
        document.querySelector(".tab-panel:not([hidden]) .rd-center .t-title")?.textContent,
      ).toBe("Loose"),
    );
    await sendNow("List the files");
    await waitFor(() => expect(fake.bodies).toHaveLength(2));
    expect(fake.bodies[1]).toContain("this chat isn't in a project folder yet");
  });
});

describe("stage 73 fix round: naming with reasoning", () => {
  it("leaves the title alone when naming ends with length and no text", async () => {
    hydratePrefs({
      "grapple.helpers.v1": JSON.stringify({
        on: true,
        models: [{ provider: "anthropic", id: "claude-haiku-5-5" }],
      }),
      "grapple.chatNaming.v1": "auto",
    });
    mem.seedFile(CHAT_PATH, makeChat());
    const requests: SendRequest[] = [];
    const send: ReplyDeps["send"] = async (request, onEvent) => {
      requests.push(request);
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 200, requestId: `req_${requests.length}` });
      const parsed = JSON.parse(request.body) as { system?: string };
      const isNaming =
        typeof parsed.system === "string" && parsed.system.includes("You name chats.");
      onEvent({
        type: "chunk",
        bytes: encoder.encode(isNaming ? lengthStream() : textStream("First reply.")),
      });
      onEvent({ type: "end" });
    };
    renderApp(makeDeps({ send }));
    await openChatFromHome("Chats", "Chat");
    await sendNow("Hello");
    await waitFor(() => expect(requests).toHaveLength(2));
    await waitFor(() => expect(screen.getByText("First reply.")).toBeTruthy());
    expect(document.querySelector(".t-title")?.textContent).toBe("Hello");
    await waitFor(() => {
      const saved = JSON.parse(mem.read(CHAT_PATH)) as {
        messages: Array<{ role: string; namingReceiptId?: string }>;
        receipts: Record<string, { naming?: boolean }>;
      };
      const reply = saved.messages.find((message) => message.role === "assistant");
      expect(reply?.namingReceiptId).toBeTruthy();
      expect(saved.receipts[reply!.namingReceiptId!]?.naming).toBe(true);
    });
  });
});
