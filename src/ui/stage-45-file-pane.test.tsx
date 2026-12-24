// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import App from "./App";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import type { ChatFile } from "../core/chat-file";
import { serializeChat } from "../core/chat-file";
import { FILE_SAVE_DEBOUNCE_MS, FILE_VIEW_MAX_BYTES, SYNC_POLL_MS } from "../core/config";
import { MEMORY_FILE_PATH } from "../core/memory";
import { firstProfile, serializeProfiles } from "../core/profiles";
import { serializeSettingsFile } from "../core/settings-file";
import { getAppInfo } from "../ipc/app";
import { deleteKey, keyStatus } from "../ipc/keys";
import { cancelSend } from "../ipc/send";
import { openRouterModels } from "../ipc/openrouter";
import { toolSearch } from "../ipc/search";
import {
  libraryCreateFolder,
  libraryDesktopRead,
  libraryDesktopWrite,
  libraryLayoutRead,
  libraryLayoutWrite,
  libraryList,
  libraryRead,
  libraryPoll,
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
import { flushPrefs, resetPrefsForTests } from "./prefs";
import { MemoryLibrary } from "./test-utils/memory-library";
import { TEST_LAST_MODEL } from "./test-utils/fake-anthropic";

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
vi.mock("../ipc/search", () => ({ toolSearch: vi.fn() }));
vi.mock("../ipc/library", () => ({
  libraryRoot: vi.fn(),
  libraryList: vi.fn(),
  libraryRead: vi.fn(),
  libraryWrite: vi.fn(),
  libraryPoll: vi.fn(),
  libraryReadBytes: vi.fn(),
  librarySize: vi.fn(),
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
let mem: MemoryLibrary;
let settingsStore = "";
const undoStore = new Map<string, string>();

function makeChat(
  title: string,
  options: {
    filesDir?: string;
    text?: string;
    rounds?: ChatFile["messages"][number]["rounds"];
  } = {},
): ChatFile {
  const messages: ChatFile["messages"] = [];
  if (options.rounds !== undefined) {
    messages.push(
      { id: "u1", parentId: null, role: "user", text: "Make files", createdAt: NOW },
      {
        id: "a1",
        parentId: "u1",
        role: "assistant",
        text: options.text ?? "Done.",
        createdAt: NOW,
        rounds: options.rounds,
      },
    );
  }
  return {
    grapple: 2,
    id: `chat-${title.toLowerCase()}`,
    title,
    createdAt: NOW,
    updatedAt: NOW,
    tools: { files: true },
    ...(options.filesDir === undefined ? {} : { filesDir: options.filesDir }),
    threads: [
      {
        id: "main",
        name: "main",
        head: messages[messages.length - 1]?.id ?? null,
        forkedFrom: null,
        model: { provider: "anthropic", id: "claude-opus-5-5" },
        createdAt: NOW,
        updatedAt: NOW,
      },
    ],
    messages,
    receipts: {},
  };
}

function seedChat(path: string, chat: ChatFile): void {
  const slash = path.lastIndexOf("/");
  const dir = slash === -1 ? "" : path.slice(0, slash);
  if (dir.length > 0 && !mem.has(dir)) {
    let current = "";
    for (const part of dir.split("/")) {
      current = current.length === 0 ? part : `${current}/${part}`;
      if (!mem.has(current)) mem.seedFolder(current);
    }
  }
  const serialized = serializeChat(chat);
  if (!serialized.ok) throw new Error("Could not serialize the test chat.");
  mem.seedFile(path, serialized.text);
}

function makeDeps(overrides: Partial<ReplyDeps> = {}): ReplyDeps {
  let next = 0;
  return {
    now: () => NOW,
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

function activeWorkspace(): HTMLElement {
  const panel = [...document.querySelectorAll<HTMLElement>(".tab-panel")].find(
    (el) => !el.hasAttribute("hidden"),
  );
  const workspace = panel?.querySelector<HTMLElement>(".rd-work");
  if (!workspace) throw new Error("No active workspace");
  return workspace;
}

function activeTopTab(): HTMLElement {
  const top = within(screen.getByRole("tablist", { name: "Tabs" }));
  const selected = top.getAllByRole("tab").find((tab) => tab.getAttribute("aria-selected") === "true");
  if (!selected) throw new Error("No selected top tab");
  return selected;
}

function setSettings(values: Record<string, string>): void {
  settingsStore = serializeSettingsFile({ version: 1, values });
}

function paneHead(): HTMLElement {
  return activeWorkspace().querySelector<HTMLElement>(".rd-pane-head")!;
}

function openPaneTab(name: RegExp): void {
  fireEvent.click(within(paneHead()).getByRole("tab", { name }));
}

function filePane(): HTMLElement | null {
  return activeWorkspace().querySelector<HTMLElement>(".rd-right .rd-doc");
}

async function openHomePath(segments: string[]): Promise<void> {
  await screen.findByTestId("home-view");
  for (const segment of segments) {
    const row = await waitFor(() => {
      const home = screen.getByTestId("home-view");
      const rows = [...home.querySelectorAll<HTMLElement>(".rd-frow")];
      const found = rows.find(
        (item) => item.querySelector(".rd-frow-name > span:last-child")?.textContent === segment,
      );
      if (!found) throw new Error(`No row ${segment}`);
      return found;
    });
    await act(async () => {
      fireEvent.doubleClick(row);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function openChatFromFolder(folder: string, file: string): Promise<void> {
  await openHomePath([`${folder}/`, file]);
}

async function clickTreeRow(name: string): Promise<void> {
  const tree = activeWorkspace().querySelector<HTMLElement>(".rd-dir")!;
  const row = await within(tree).findByText(name);
  await act(async () => {
    fireEvent.click(row);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function editorView(): EditorView {
  const dom = document.querySelector<HTMLElement>(".rd-doc-cm .cm-editor");
  if (!dom) throw new Error("No CodeMirror editor");
  const view = EditorView.findFromDOM(dom);
  if (!view) throw new Error("No editor view");
  return view;
}

function replaceDoc(text: string): void {
  const view = editorView();
  act(() => {
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
  });
}

beforeEach(() => {
  resetPrefsForTests();
  window.localStorage.clear();
  window.localStorage.setItem("grapple.lastModel.v1", TEST_LAST_MODEL);
  settingsStore = "";
  undoStore.clear();
  mem = new MemoryLibrary();
  mem.seedFolder("Chats");
  mem.seedFolder("Project");
  mem.seedFile("Project/about.md", "# Project\n\nUse **metric** units.\n");
  mem.seedFile("Project/notes.md", "# Notes\n\nFirst paragraph.\n");
  mem.seedFile("Project/readme.txt", "plain text\nsecond line");
  mem.seedFile("Project/data.json", '{"a":1}\n');
  mem.seedFile("Project/old.doc", "old word file");
  seedChat("Project/Chat.grapple.json", makeChat("Chat"));
  mem.desktopText = JSON.stringify({
    version: 1,
    pins: [
      { path: "Project", x: 0, y: 0 },
      { path: "Chats", x: 112, y: 0 },
    ],
    boxes: [],
  });
  vi.mocked(getAppInfo).mockResolvedValue({ name: "Grapple", version: "0.1.0" });
  vi.mocked(keyStatus).mockImplementation(async (provider: string) => provider === "anthropic");
  vi.mocked(deleteKey).mockResolvedValue(undefined);
  vi.mocked(cancelSend).mockResolvedValue(undefined);
  vi.mocked(openRouterModels).mockResolvedValue('{"data":[]}');
  vi.mocked(toolSearch).mockResolvedValue({ hits: [], stopped: false });
  vi.mocked(libraryRoot).mockResolvedValue("/Users/test/Documents/Grapple");
  vi.mocked(libraryList).mockImplementation(async (dir) => mem.listEntries(dir));
  vi.mocked(libraryRead).mockImplementation(async (path) => mem.read(path));
  vi.mocked(librarySize).mockImplementation(async (path: string) => {
    const node = mem.nodes.get(path);
    if (!node || node.kind !== "file") throw { kind: "internal", message: "No such file." };
    return new TextEncoder().encode(node.text).length;
  });
  vi.mocked(libraryWrite).mockImplementation(async (path, contents) => {
    mem.write(path, contents);
    return {};
  });
  vi.mocked(libraryPoll).mockResolvedValue([]);
  vi.mocked(toolWrite).mockImplementation(async (path, contents) => mem.write(path, contents));
  vi.mocked(memoryRead).mockImplementation(async () => mem.memoryRead());
  vi.mocked(memoryWrite).mockImplementation(async (contents) => mem.memoryWrite(contents));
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
  vi.mocked(profilesRead).mockImplementation(async () =>
    serializeProfiles(firstProfile("/Users/test/Documents/Grapple")),
  );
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
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("stage 45 Part A: the file pane", () => {
  it("opens a file as a fourth tab and closes back to the earlier tab", async () => {
    renderApp();
    await openChatFromFolder("Project", "Chat");
    openPaneTab(/threads/i);
    expect(within(paneHead()).getByRole("tab", { name: /threads/i }).getAttribute("aria-selected")).toBe("true");

    await clickTreeRow("about.md");
    expect(await within(paneHead()).findByRole("tab", { name: /about\.md/i })).toBeTruthy();
    expect(within(paneHead()).getByRole("tab", { name: /about\.md/i }).getAttribute("aria-selected")).toBe("true");
    expect(filePane()).toBeTruthy();
    const close = within(paneHead()).getByRole("button", { name: "Close about.md" });
    fireEvent.click(close);

    await waitFor(() =>
      expect(within(paneHead()).queryByRole("tab", { name: /about\.md/i })).toBeNull(),
    );
    expect(within(paneHead()).getByRole("tab", { name: /threads/i }).getAttribute("aria-selected")).toBe("true");
  });

  it("widens to 520px, uses a file width apart from the receipt's, and opens a collapsed pane", async () => {
    setSettings({
      "grapple.panes.v1": JSON.stringify({ left: 260, right: 380, open: false }),
    });
    renderApp();
    await openChatFromFolder("Project", "Chat");
    expect(activeWorkspace().classList.contains("is-collapsed")).toBe(true);

    await clickTreeRow("notes.md");
    await waitFor(() => expect(filePane()).toBeTruthy());
    expect(activeWorkspace().style.getPropertyValue("--rd-right-w")).toBe("520px");
    expect(activeWorkspace().classList.contains("is-collapsed")).toBe(false);

    const pane = await import("./prefs");
    await flushPrefs();
    const saved = JSON.parse(settingsStore).values["grapple.panes.v1"] as string;
    const sizes = JSON.parse(saved) as { right: number; tab: string };
    expect(sizes.right).toBe(380);
    expect(sizes.tab).toBe("file");
    expect(pane.loadPaneSizes().fileRight).toBe(520);
  });
});

describe("stage 45 Part B: what opens where", () => {
  it("opens about.md from the sidebar in the pane with the folder-instructions line", async () => {
    renderApp();
    await openChatFromFolder("Project", "Chat");
    await clickTreeRow("about.md");
    const pane = await waitFor(() => filePane()!);
    expect(pane.querySelector(".rd-doc-path")?.textContent).toBe(
      "Sent to every chat in this folder",
    );
    expect(pane.querySelector(".rd-doc-read")?.textContent).toContain("Use metric units.");
    expect(pane.querySelector(".rd-doc-read strong")?.textContent).toBe("metric");
  });

  it("opens a text file from the sidebar straight in CodeMirror", async () => {
    renderApp();
    await openChatFromFolder("Project", "Chat");
    await clickTreeRow("readme.txt");
    await waitFor(() => expect(document.querySelector(".rd-doc-cm .cm-editor")).toBeTruthy());
    expect(editorView().state.doc.toString()).toBe("plain text\nsecond line");
    expect(activeWorkspace().querySelector(".rd-doc-path")?.textContent).toBe("~/Project/");
  });

  it("opens a file made by a chat from the made line without a new tab", async () => {
    seedChat(
      "Project/Maker.grapple.json",
      makeChat("Maker", {
        rounds: [
          {
            text: "Made it.",
            calls: [
              {
                id: "c1",
                name: "create_file",
                input: { path: "made.md", content: "# Made\n\nHello." },
                result: { content: "Created.", isError: false },
                state: "done",
              },
            ],
          },
        ],
      }),
    );
    mem.seedFile("Project/made.md", "# Made\n\nHello.");
    renderApp();
    await openChatFromFolder("Project", "Maker");
    const made = await waitFor(() => {
      const line = document.querySelector<HTMLElement>(".rd-made");
      if (!line) throw new Error("No made line");
      return line;
    });
    expect(made.querySelector(".rd-made-sub")?.textContent).toContain("created, 3 lines");
    const button = within(made).getByRole("button", { name: /made\.md/ });
    const tabsBefore = within(screen.getByRole("tablist", { name: "Tabs" })).getAllByRole("tab").length;
    fireEvent.click(button);
    await waitFor(() => expect(filePane()).toBeTruthy());
    expect(
      within(screen.getByRole("tablist", { name: "Tabs" })).getAllByRole("tab").length,
    ).toBe(tabsBefore);
    expect(await within(filePane()!).findByText("Hello.")).toBeTruthy();
  });

  it("opens memory.md from Memory's Open file and saves through memoryWrite", async () => {
    mem.memoryText = "# Memory\n\n- One fact.\n";
    renderApp();
    await openChatFromFolder("Project", "Chat");
    openPaneTab(/memory/i);
    const pane = activeWorkspace().querySelector<HTMLElement>(".rd-right .rd-mem")!;
    fireEvent.click(await within(pane).findByRole("button", { name: "Open file" }));
    await waitFor(() => expect(filePane()).toBeTruthy());
    expect(within(filePane()!).getByText("One fact.")).toBeTruthy();
    fireEvent.click(within(filePane()!).getByRole("button", { name: "Edit" }));
    await waitFor(() => expect(document.querySelector(".rd-doc-cm .cm-editor")).toBeTruthy());
    replaceDoc("# Memory\n\n- Edited by hand.\n");
    fireEvent.blur(window);
    await waitFor(() => expect(mem.memoryText).toBe("# Memory\n\n- Edited by hand.\n"));
    expect(mem.memoryWrites).toContain("# Memory\n\n- Edited by hand.\n");
    expect(mem.writes.some((write) => write.path === MEMORY_FILE_PATH)).toBe(false);
  });

  it("hides Export for memory.md opened from Memory's Open file", async () => {
    mem.memoryText = "# Memory\n\n- One fact.\n";
    renderApp();
    await openChatFromFolder("Project", "Chat");
    openPaneTab(/memory/i);
    const pane = activeWorkspace().querySelector<HTMLElement>(".rd-right .rd-mem")!;
    fireEvent.click(await within(pane).findByRole("button", { name: "Open file" }));
    const file = await waitFor(() => {
      const found = filePane();
      if (!found) throw new Error("No file pane");
      return found;
    });
    await waitFor(() => expect(file.querySelector(".rd-doc-state")?.textContent).toBe("Saved"));
    expect(file.querySelector(".rd-export-btn")).toBeNull();
  });

  it("from Home opens a file in the most recently used chat tab in that folder", async () => {
    seedChat("Project/Second.grapple.json", makeChat("Second"));
    renderApp();
    await openChatFromFolder("Project", "Chat");
    fireEvent.click(screen.getByRole("tab", { name: "Home" }));
    await openHomePath(["Second"]);
    fireEvent.click(screen.getByRole("tab", { name: "Home" }));
    // Switch back to the earlier chat, then to Second so Second is the most recently used.
    fireEvent.click(screen.getByRole("tab", { name: "Chat" }));
    fireEvent.click(screen.getByRole("tab", { name: "Second" }));
    fireEvent.click(screen.getByRole("tab", { name: "Home" }));
    await openHomePath(["notes.md"]);
    await waitFor(() => expect(filePane()).toBeTruthy());
    expect(activeTopTab().textContent).toContain("Second");
    expect(
      within(screen.getByRole("tablist", { name: "Tabs" })).getAllByRole("tab", {
        name: "Second",
      }),
    ).toHaveLength(1);
  });

  it("from Home without an open chat tab opens an unsaved draft in that folder with the file", async () => {
    renderApp();
    await openHomePath(["Project/", "notes.md"]);
    await waitFor(() => expect(filePane()).toBeTruthy());
    expect(activeTopTab().textContent).toContain("New chat");
    expect(activeTopTab().textContent).toContain("Project");
    expect(mem.writes.some((write) => write.path.endsWith(".grapple.json"))).toBe(false);
  });

  it("drops a saved note tab when reading saved tabs", async () => {
    setSettings({
      "grapple.tabs.v1": JSON.stringify({
        version: 1,
        active: 0,
        tabs: [{ kind: "note", path: "Project/about.md" }],
      }),
    });
    renderApp();
    await screen.findByTestId("home-view");
    expect(screen.getByRole("tab", { name: "Home" }).getAttribute("aria-selected")).toBe("true");
  });
});

describe("stage 45 Part C: reading, editing and saving", () => {
  it("reads Markdown rendered, then edits it in CodeMirror, remembering the mode per file", async () => {
    renderApp();
    await openChatFromFolder("Project", "Chat");
    await clickTreeRow("notes.md");
    const pane = await waitFor(() => filePane()!);
    expect(pane.querySelector(".rd-doc-read h1")?.textContent).toBe("Notes");
    const seg = within(pane).getByRole("group", { name: "View" });
    fireEvent.click(within(seg).getByRole("button", { name: "Edit" }));
    await waitFor(() => expect(document.querySelector(".rd-doc-cm .cm-editor")).toBeTruthy());
    expect(editorView().state.doc.toString()).toBe("# Notes\n\nFirst paragraph.\n");

    // Close and reopen the same file: the session remembers Edit.
    fireEvent.click(within(paneHead()).getByRole("button", { name: "Close notes.md" }));
    await clickTreeRow("notes.md");
    await waitFor(() => expect(document.querySelector(".rd-doc-cm .cm-editor")).toBeTruthy());
  });

  it("debounces saves for 600 ms and writes the text byte for byte", async () => {
    mem.seedFile("Project/readme.txt", "  two  spaces\r\nend  ");
    renderApp();
    await openChatFromFolder("Project", "Chat");
    await clickTreeRow("readme.txt");
    await waitFor(() => expect(document.querySelector(".rd-doc-cm .cm-editor")).toBeTruthy());
    expect(editorView().state.doc.toString()).toBe("  two  spaces\nend  ");
    vi.useFakeTimers();
    replaceDoc("  two  spaces\nend  \n");
    expect(vi.mocked(libraryWrite)).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(FILE_SAVE_DEBOUNCE_MS - 1);
    });
    expect(vi.mocked(libraryWrite)).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(vi.mocked(libraryWrite)).toHaveBeenCalledWith(
      "Project/readme.txt",
      "  two  spaces\r\nend  \r\n",
    );
    expect(mem.read("Project/readme.txt")).toBe("  two  spaces\r\nend  \r\n");
  });

  it("shows the receipt when the saved file tab has no file open, leaving the saved value alone", async () => {
    setSettings({
      "grapple.panes.v1": JSON.stringify({ left: 260, right: 300, open: true, tab: "file" }),
    });
    renderApp();
    await openChatFromFolder("Project", "Chat");
    expect(document.querySelector(".rd-right .t-receipt-col")).toBeTruthy();
    expect(document.querySelector(".rd-right .rd-doc")).toBeNull();
    const saved = JSON.parse(settingsStore).values["grapple.panes.v1"] as string;
    expect(JSON.parse(saved).tab).toBe("file");
  });

  it("saves when the file closes and when another file replaces it", async () => {
    renderApp();
    await openChatFromFolder("Project", "Chat");
    await clickTreeRow("readme.txt");
    await waitFor(() => expect(document.querySelector(".rd-doc-cm .cm-editor")).toBeTruthy());
    replaceDoc("before close");
    fireEvent.click(within(paneHead()).getByRole("button", { name: "Close readme.txt" }));
    await waitFor(() => expect(mem.read("Project/readme.txt")).toBe("before close"));

    await clickTreeRow("readme.txt");
    await waitFor(() => expect(document.querySelector(".rd-doc-cm .cm-editor")).toBeTruthy());
    replaceDoc("before replace");
    await clickTreeRow("notes.md");
    await waitFor(() => expect(mem.read("Project/readme.txt")).toBe("before replace"));
    expect(within(paneHead()).getByRole("tab", { name: /notes\.md/i })).toBeTruthy();
  });

  it("saves right away when the pane switches tabs", async () => {
    renderApp();
    await openChatFromFolder("Project", "Chat");
    await clickTreeRow("readme.txt");
    await waitFor(() => expect(document.querySelector(".rd-doc-cm .cm-editor")).toBeTruthy());
    replaceDoc("changed before switch");
    openPaneTab(/receipt/i);
    await waitFor(() =>
      expect(vi.mocked(libraryWrite)).toHaveBeenCalledWith(
        "Project/readme.txt",
        "changed before switch",
      ),
    );
  });

  it("reloads an outside change when there are no unsaved edits", async () => {
    renderApp();
    await openChatFromFolder("Project", "Chat");
    await clickTreeRow("readme.txt");
    await waitFor(() => expect(document.querySelector(".rd-doc-cm .cm-editor")).toBeTruthy());
    mem.seedFile("Project/readme.txt", "changed outside");
    fireEvent.blur(window);
    // A library signal arrives (the same one a tool write sends).
    const bump = activeWorkspace().querySelector<HTMLElement>(".rd-tool[aria-label='New folder']")!;
    fireEvent.click(bump);
    const input = await screen.findByRole("textbox", { name: "Folder name" });
    fireEvent.change(input, { target: { value: "Bump" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(editorView().state.doc.toString()).toBe("changed outside"));
    expect(vi.mocked(libraryWrite)).not.toHaveBeenCalledWith(
      "Project/readme.txt",
      expect.anything(),
    );
  });

  it("writes a conflict copy, leaves the outside change in the original and shows the notice with Open copy", async () => {
    renderApp();
    await openChatFromFolder("Project", "Chat");
    await clickTreeRow("readme.txt");
    await waitFor(() => expect(document.querySelector(".rd-doc-cm .cm-editor")).toBeTruthy());
    vi.useFakeTimers();
    replaceDoc("my unsaved edit");
    mem.seedFile("Project/readme.txt", "outside edit");
    const copyName = "readme (conflict 2026-12-21 14.03).txt";
    vi.mocked(libraryWrite).mockImplementationOnce(async (path, contents) => {
      expect(path).toBe("Project/readme.txt");
      mem.seedFile(`Project/${copyName}`, contents);
      return { conflict: copyName };
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(FILE_SAVE_DEBOUNCE_MS);
      await Promise.resolve();
      await Promise.resolve();
    });
    vi.useRealTimers();
    const notice = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(".rd-right .rd-notice");
      if (!found) throw new Error("No conflict notice");
      return found;
    });
    expect(notice.textContent).toContain(
      "This file changed on another device. Your version is saved as “readme (conflict 2026-12-21 14.03).txt”.",
    );
    expect(editorView().state.doc.toString()).toBe("outside edit");
    expect(mem.read("Project/readme.txt")).toBe("outside edit");
    expect(mem.read(`Project/${copyName}`)).toBe("my unsaved edit");
    fireEvent.click(within(notice).getByRole("button", { name: "Open copy" }));
    await waitFor(() => expect(editorView().state.doc.toString()).toBe("my unsaved edit"));
  });

  it("reloads an idle open file in place through the poll with no notice", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    renderApp();
    await openChatFromFolder("Project", "Chat");
    await clickTreeRow("readme.txt");
    await waitFor(() => expect(document.querySelector(".rd-doc-cm .cm-editor")).toBeTruthy());
    mem.seedFile("Project/readme.txt", "changed while open");
    let pendingHit = true;
    vi.mocked(libraryPoll).mockImplementation(async (paths: string[]) => {
      if (!pendingHit || !paths.includes("Project/readme.txt")) return [];
      pendingHit = false;
      return [{ path: "Project/readme.txt", changed: true, missing: false }];
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SYNC_POLL_MS);
      for (let i = 0; i < 6; i += 1) await Promise.resolve();
    });
    vi.useRealTimers();
    expect(vi.mocked(libraryPoll)).toHaveBeenCalledWith(["Project/readme.txt"]);
    await waitFor(() => expect(editorView().state.doc.toString()).toBe("changed while open"));
    expect(document.querySelector(".rd-right .rd-notice")).toBeNull();
  });

  it("shows the too-large panel without reading the file", async () => {
    mem.seedFile("Project/big.md", "not really read");
    renderApp();
    await openChatFromFolder("Project", "Chat");
    vi.mocked(librarySize).mockImplementation(async (path: string) => {
      if (path === "Project/big.md") return FILE_VIEW_MAX_BYTES + 1;
      const node = mem.nodes.get(path);
      if (!node || node.kind !== "file") throw { kind: "internal", message: "No such file." };
      return new TextEncoder().encode(node.text).length;
    });
    vi.mocked(libraryRead).mockClear();
    // Refresh Home so the new file appears, then open it from the sidebar tree.
    await new Promise((resolve) => setTimeout(resolve, 0));
    // The tree lists Project's files; use Home to open a file in the open folder.
    fireEvent.click(screen.getByRole("tab", { name: "Home" }));
    await openHomePath(["big.md"]);
    await waitFor(() => expect(filePane()).toBeTruthy());
    expect(within(filePane()!).getByText("This file is too large to show here.")).toBeTruthy();
    expect(vi.mocked(libraryRead)).not.toHaveBeenCalledWith("Project/big.md");
  });

  it("shows the can't-show panel for an old Word file and for a read failure", async () => {
    mem.seedFile("Project/broken.txt", "binary");
    renderApp();
    await openChatFromFolder("Project", "Chat");
    fireEvent.click(screen.getByRole("tab", { name: "Home" }));
    await openHomePath(["old.doc"]);
    await waitFor(() => expect(filePane()).toBeTruthy());
    expect(
      within(filePane()!).getByText("Grapple can't show this kind of file yet."),
    ).toBeTruthy();

    vi.mocked(libraryRead).mockImplementation(async (path) => {
      if (path === "Project/broken.txt") throw { kind: "internal", message: "not UTF-8" };
      return mem.read(path);
    });
    fireEvent.click(screen.getByRole("tab", { name: "Home" }));
    await openHomePath(["broken.txt"]);
    await waitFor(() =>
      expect(
        within(filePane()!).getByText("Grapple can't show this kind of file yet."),
      ).toBeTruthy(),
    );
  });

  it("shows the missing panel with Close when the size check fails", async () => {
    renderApp();
    await openChatFromFolder("Project", "Chat");
    vi.mocked(librarySize).mockRejectedValue({ kind: "internal", message: "No such file." });
    await clickTreeRow("readme.txt");
    const pane = await waitFor(() => filePane()!);
    expect(within(pane).getByText("This file was moved or deleted.")).toBeTruthy();
    fireEvent.click(within(pane).getByRole("button", { name: "Close" }));
    await waitFor(() =>
      expect(within(paneHead()).queryByRole("tab", { name: /readme\.txt/i })).toBeNull(),
    );
  });

  it("shows the three save states and Retry after a failed write", async () => {
    renderApp();
    await openChatFromFolder("Project", "Chat");
    await clickTreeRow("readme.txt");
    await waitFor(() => expect(document.querySelector(".rd-doc-cm .cm-editor")).toBeTruthy());
    const state = () => filePane()!.querySelector<HTMLElement>(".rd-doc-state")!;
    expect(state().textContent).toBe("Saved");
    vi.mocked(libraryWrite).mockRejectedValueOnce({ kind: "internal", message: "disk full" });
    replaceDoc("edited");
    expect(state().textContent).toContain("Edited, saving…");
    fireEvent.blur(window);
    await waitFor(() => {
      expect(state().getAttribute("data-state")).toBe("error");
      expect(state().textContent).toContain("Couldn't save.");
      expect(within(state()).getByRole("button", { name: "Retry" })).toBeTruthy();
    });
    fireEvent.click(within(state()).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(mem.read("Project/readme.txt")).toBe("edited"));
    expect(state().textContent).toBe("Saved");
  });

  it("restores an open file after a restart and drops a missing one", async () => {
    const first = renderApp();
    await openChatFromFolder("Project", "Chat");
    await clickTreeRow("readme.txt");
    await waitFor(() => expect(document.querySelector(".rd-doc-cm .cm-editor")).toBeTruthy());
    await flushPrefs();
    first.unmount();

    const second = renderApp();
    await waitFor(() => expect(document.querySelector(".rd-doc-cm .cm-editor")).toBeTruthy());
    expect(editorView().state.doc.toString()).toBe("plain text\nsecond line");
    await flushPrefs();
    second.unmount();

    mem.nodes.delete("Project/readme.txt");
    renderApp();
    await waitFor(() => expect(activeWorkspace()).toBeTruthy());
    await waitFor(() => expect(within(paneHead()).queryByRole("tab", { name: /readme\.txt/i })).toBeNull());
  });

  it("keeps focus in the file editor when a focus request fires", async () => {
    seedChat(
      "Project/Focus.grapple.json",
      makeChat("Focus", {
        rounds: [
          {
            text: "Done.",
            calls: [],
          },
        ],
      }),
    );
    renderApp();
    await openChatFromFolder("Project", "Focus");
    await clickTreeRow("readme.txt");
    await waitFor(() => expect(document.querySelector(".cm-content")).toBeTruthy());
    const content = document.querySelector<HTMLElement>(".cm-content")!;
    content.focus();
    expect(document.activeElement).toBe(content);
    // Branching is the workspace's focus request path.
    const branch = await screen.findByRole("button", { name: "branch" });
    act(() => {
      fireEvent.click(branch);
    });
    expect(document.activeElement).toBe(content);
  });
});

describe("stage 45 Part D: the made line", () => {
  function created(calls: Array<{ name: string; path: string }>) {
    return [
      {
        text: "Done.",
        calls: calls.map((call, index) => ({
          id: `c${index}`,
          name: call.name,
          input: { path: call.path },
          result: { content: "ok", isError: false },
          state: "done" as const,
        })),
      },
    ];
  }

  it("lists created files in order and ignores edited-only files", async () => {
    mem.seedFile("Project/first.md", "# First");
    mem.seedFile("Project/second.txt", "second");
    seedChat(
      "Project/Multi.grapple.json",
      makeChat("Multi", {
        rounds: created([
          { name: "create_file", path: "first.md" },
          { name: "edit_file", path: "readme.txt" },
          { name: "create_file", path: "second.txt" },
        ]),
      }),
    );
    renderApp();
    await openChatFromFolder("Project", "Multi");
    const made = await waitFor(() => {
      const line = document.querySelector<HTMLElement>(".rd-made");
      if (!line) throw new Error("No made line");
      return line;
    });
    const names = [...made.querySelectorAll(".rd-made-name")].map(
      (button) => button.textContent?.trim() ?? "",
    );
    expect(names).toEqual(["first.md", "second.txt"]);
    expect(made.querySelector(".rd-made-file [data-icon]")).toBeTruthy();
  });

  it("clicking a made file opens it in this tab's pane", async () => {
    mem.seedFile("Project/first.md", "# First\n\nBody.");
    seedChat(
      "Project/Maker.grapple.json",
      makeChat("Maker", {
        rounds: created([{ name: "create_file", path: "first.md" }]),
      }),
    );
    renderApp();
    await openChatFromFolder("Project", "Maker");
    const button = await waitFor(() => {
      const found = document.querySelector<HTMLButtonElement>(".rd-made-file .rd-made-name");
      if (!found) throw new Error("No made file");
      return found;
    });
    fireEvent.click(button);
    await waitFor(() => expect(filePane()).toBeTruthy());
    expect(await within(filePane()!).findByText("Body.")).toBeTruthy();
  });

  it("shows no made line when a reply created nothing", async () => {
    seedChat(
      "Project/Plain.grapple.json",
      makeChat("Plain", { rounds: [{ text: "Hi.", calls: [] }] }),
    );
    renderApp();
    await openChatFromFolder("Project", "Plain");
    await waitFor(() => expect(document.querySelector('[data-testid="assistant-message"]')).toBeTruthy());
    expect(document.querySelector(".rd-made")).toBeNull();
  });
});

describe("stage 45 fix round: the composer row and reply meta", () => {
  it("puts the Throw label in .rd-send-label and keeps the button's accessible name", async () => {
    renderApp();
    await openChatFromFolder("Project", "Chat");
    const send = screen.getByRole("button", { name: "Throw grapple (send)" });
    const face = send.querySelector(".rd-send-face:not([aria-hidden])");
    expect(face?.querySelector(".rd-send-label")?.textContent).toBe("Throw");
  });

  it("puts the reply's model name in .rd-msg-model", async () => {
    seedChat(
      "Project/Model.grapple.json",
      makeChat("Model", { rounds: [{ text: "Hi.", calls: [] }] }),
    );
    renderApp();
    await openChatFromFolder("Project", "Model");
    const meta = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-testid="reply-meta"]');
      if (!found) throw new Error("No reply meta");
      return found;
    });
    expect(meta.querySelector(".rd-msg-model")?.textContent).toBe("Claude Opus 5.5");
  });
});
