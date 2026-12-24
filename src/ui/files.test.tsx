// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Profiler } from "react";
import { readFileSync } from "node:fs";
import App from "./App";
import { ReplyDepsProvider } from "./reply-deps";
import { streamingAnthropicSend, TEST_LAST_MODEL, TEST_REPLY } from "./test-utils/fake-anthropic";
import { typeInComposer, pressInComposer, composerEditable } from "./test-utils/composer";
import type { ReplyDeps } from "../core/run-reply";
import { clearChatFactsCache } from "./files/chat-facts";
import { hydratePrefs, resetPrefsForTests } from "./prefs";
import { makeChatText } from "./test-utils/memory-library";
import { getAppInfo } from "../ipc/app";
import { keyStatus } from "../ipc/keys";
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
  libraryTrashDelete,
  libraryTrashEmpty,
  libraryTrashList,
  libraryTrashPurge,
  libraryTrashRestore,
  libraryUntrash,
  libraryWrite,
} from "../ipc/library";
import type { Entry, TrashItem } from "../ipc/library";

vi.mock("../ipc/app", () => ({ getAppInfo: vi.fn() }));
vi.mock("../ipc/keys", () => ({ keyStatus: vi.fn(), saveKey: vi.fn(), deleteKey: vi.fn() }));
vi.mock("../ipc/library", () => ({
  libraryRoot: vi.fn(),
  libraryList: vi.fn(),
  libraryRead: vi.fn(),
  librarySize: vi.fn(),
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

function topTabs() {
  return within(screen.getByRole("tablist", { name: "Tabs" }));
}

const NOW = "2026-12-01T10:00:00.000Z";
const FIXTURE = `${process.cwd()}/tests/fixtures/chat-v1.grapple.json`;

interface MemoryNode {
  kind: "folder" | "file";
  text: string;
  modified: number;
}

let nodes: Map<string, MemoryNode>;
let clock = 1000;
let failWrites = false;
let layoutText = "";
let desktopPins: Array<{ path: string; x: number; y: number }> = [];
let desktopBoxes: Array<Record<string, unknown>> = [];
let desktopViewport: Record<string, number> | undefined;
let trashIndex: Map<string, { originalPath: string; trashedAt: number }>;
const TRASHED_AT = Date.parse(NOW);

function trashNameWithoutSuffix(name: string): string {
  return name.replace(/\.[^.]*$/, "");
}

function trashItems(): TrashItem[] {
  const out: TrashItem[] = [];
  for (const [path, node] of nodes) {
    if (!path.startsWith(".trash/")) continue;
    const trashName = path.slice(".trash/".length);
    if (trashName === "index.json" || trashName.startsWith(".")) continue;
    const entry = trashIndex.get(trashName);
    const originalPath = entry?.originalPath ?? null;
    const name = originalPath
      ? (originalPath.split("/").pop() ?? originalPath)
      : trashNameWithoutSuffix(trashName);
    const kind =
      node.kind === "folder"
        ? "folder"
        : name === "about.md"
          ? "about"
          : name.endsWith(".grapple.json")
            ? "chat"
            : "other";
    out.push({
      trashName,
      name,
      kind,
      originalPath,
      trashedAt: entry?.trashedAt ?? node.modified,
    });
  }
  return out.sort((left, right) => right.trashedAt - left.trashedAt);
}

function seedTrashed(path: string, trashName: string, trashedAt = TRASHED_AT): void {
  const node = nodes.get(path);
  if (!node) throw new Error(`nothing at ${path}`);
  nodes.delete(path);
  nodes.set(`.trash/${trashName}`, node);
  trashIndex.set(trashName, { originalPath: path, trashedAt });
  desktopPins = desktopPins.filter((pin) => pin.path !== path);
}

function uniqueRestorePath(originalPath: string | null, fallback: string): string {
  let folder = originalPath ? parentOf(originalPath) : "";
  let name = originalPath ? (originalPath.split("/").pop() ?? originalPath) : fallback;
  const parent = nodes.get(folder);
  if (folder.length > 0 && (!parent || parent.kind !== "folder")) {
    folder = "";
    name = fallback;
  }
  const join = (next: string): string => (folder.length > 0 ? `${folder}/${next}` : next);
  let candidate = join(name);
  let index = 2;
  while (nodes.has(candidate)) {
    const dot = name.lastIndexOf(".");
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const extension = dot > 0 ? name.slice(dot) : "";
    candidate = join(`${stem} ${index}${extension}`);
    index += 1;
  }
  return candidate;
}

function addPin(path: string): void {
  if (path.includes("/")) return;
  if (desktopPins.some((pin) => pin.path === path)) return;
  desktopPins.push({ path, x: desktopPins.length * 112, y: 0 });
}

function seedFolder(path: string): void {
  nodes.set(path, { kind: "folder", text: "", modified: clock++ });
  addPin(path);
}

function seedFile(path: string, text: string): void {
  nodes.set(path, { kind: "file", text, modified: clock++ });
  addPin(path);
}

function parentOf(path: string): string {
  const index = path.lastIndexOf("/");
  return index === -1 ? "" : path.slice(0, index);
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

function writeNode(path: string, contents: string): void {
  const parent = nodes.get(parentOf(path));
  if (!parent || parent.kind !== "folder") throw { kind: "internal", message: "No such folder." };
  seedFile(path, contents);
}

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

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function typeAndSend(text: string): Promise<void> {
  typeInComposer(text);
  await act(async () => {
    pressInComposer("Enter");
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function fileRowIn(home: HTMLElement, name: string): HTMLElement | null {
  return (
    [...home.querySelectorAll(".rd-frow")].find(
      (row) => row.querySelector(".rd-frow-name > span:last-child")?.textContent === name,
    ) as HTMLElement | undefined
  ) ?? null;
}

async function findFileRow(name: string, home = screen.getByTestId("home-view")): Promise<HTMLElement> {
  return waitFor(() => {
    const row = fileRowIn(home, name);
    if (!row) throw new Error(`No file row ${name}`);
    return row;
  });
}

async function openFolder(name: string): Promise<void> {
  const home = screen.getByTestId("home-view");
  const row = await findFileRow(`${name}/`, home);
  await act(async () => {
    fireEvent.doubleClick(row);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function openChatFromHome(name: string): Promise<void> {
  fireEvent.click(screen.getByRole("tab", { name: "Home" }));
  const home = screen.getByTestId("home-view");
  await waitFor(() => {
    if (within(home).queryByRole("button", { name }) || home.querySelector(".rd-frow")) return;
    throw new Error("Home is still loading.");
  });
  const pin = within(home).queryByRole("button", { name });
  if (pin) {
    fireEvent.doubleClick(pin);
    await flush();
    return;
  }
  let row = fileRowIn(home, `${name}/`) ?? fileRowIn(home, name);
  if (!row) {
    await openFolder("Chats");
    row = await findFileRow(name, home);
  }
  await act(async () => {
    fireEvent.doubleClick(row as HTMLElement);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  resetPrefsForTests();
  window.localStorage.clear();
  window.localStorage.setItem("grapple.chatNaming.v1", "off");
  window.localStorage.setItem("grapple.lastModel.v1", TEST_LAST_MODEL);
  nodes = new Map([["", { kind: "folder", text: "", modified: 0 }]]);
  nodes.set("Chats", { kind: "folder", text: "", modified: 0 });
  clock = 1000;
  failWrites = false;
  layoutText = "";
  desktopPins = [];
  desktopBoxes = [];
  desktopViewport = undefined;
  clearChatFactsCache();
  trashIndex = new Map();
  vi.mocked(getAppInfo).mockResolvedValue({ name: "Grapple", version: "0.1.0" });
  vi.mocked(keyStatus).mockImplementation(async (provider: string) => provider === "anthropic");
  vi.mocked(libraryRoot).mockResolvedValue("/Users/test/Documents/Grapple");
  vi.mocked(libraryList).mockImplementation(async (dir) => listEntries(dir));
  vi.mocked(libraryRead).mockImplementation(async (path) => {
    const node = nodes.get(path);
    if (!node || node.kind !== "file") throw { kind: "internal", message: "No such file." };
    return node.text;
  });
  vi.mocked(librarySize).mockImplementation(async (path) => {
    const node = nodes.get(path);
    if (!node || node.kind !== "file") throw { kind: "internal", message: "No such file." };
    return new TextEncoder().encode(node.text).length;
  });
  vi.mocked(libraryWrite).mockImplementation(async (path, contents) => {
    if (failWrites) throw { kind: "internal", message: "The disk is full." };
    writeNode(path, contents);
  });
  vi.mocked(libraryCreateFolder).mockImplementation(async (path) => {
    if (nodes.has(path)) throw { kind: "internal", message: "That name is already taken." };
    seedFolder(path);
  });
  vi.mocked(libraryRename).mockImplementation(async (from, to) => {
    const node = nodes.get(from);
    if (!node) throw { kind: "internal", message: "No such item." };
    if (nodes.has(to)) throw { kind: "internal", message: "That name is already taken." };
    nodes.delete(from);
    nodes.set(to, { ...node, modified: clock++ });
  });
  vi.mocked(libraryTrash).mockImplementation(async (path) => {
    const node = nodes.get(path);
    if (!node) throw { kind: "internal", message: "No such item." };
    const name = `${path.split("/").pop() ?? path}.${clock++}`;
    nodes.delete(path);
    nodes.set(`.trash/${name}`, node);
    trashIndex.set(name, { originalPath: path, trashedAt: TRASHED_AT });
    return name;
  });
  vi.mocked(libraryUntrash).mockImplementation(async (trashName, toPath) => {
    const node = nodes.get(`.trash/${trashName}`);
    if (!node) throw { kind: "internal", message: "No such trashed item." };
    if (nodes.has(toPath)) throw { kind: "internal", message: "That name is already taken." };
    nodes.delete(`.trash/${trashName}`);
    trashIndex.delete(trashName);
    nodes.set(toPath, { ...node, modified: clock++ });
  });
  vi.mocked(libraryTrashList).mockImplementation(async () => trashItems());
  vi.mocked(libraryTrashRestore).mockImplementation(async (trashName) => {
    const item = trashItems().find((candidate) => candidate.trashName === trashName);
    if (!item) throw { kind: "internal", message: "No such trashed item." };
    const node = nodes.get(`.trash/${trashName}`);
    if (!node) throw { kind: "internal", message: "No such trashed item." };
    const target = uniqueRestorePath(item.originalPath, item.name);
    nodes.delete(`.trash/${trashName}`);
    trashIndex.delete(trashName);
    nodes.set(target, { ...node, modified: clock++ });
    return target;
  });
  vi.mocked(libraryTrashDelete).mockImplementation(async (trashName) => {
    nodes.delete(`.trash/${trashName}`);
    trashIndex.delete(trashName);
  });
  vi.mocked(libraryTrashEmpty).mockImplementation(async () => {
    for (const path of [...nodes.keys()]) {
      if (path.startsWith(".trash/")) nodes.delete(path);
    }
    trashIndex.clear();
  });
  vi.mocked(libraryTrashPurge).mockResolvedValue(0);
  vi.mocked(libraryLayoutRead).mockImplementation(async () => layoutText);
  vi.mocked(libraryLayoutWrite).mockImplementation(async (contents) => {
    layoutText = contents;
  });
  vi.mocked(libraryDesktopRead).mockImplementation(async () =>
    JSON.stringify({
      version: 1,
      pins: desktopPins,
      boxes: desktopBoxes,
      ...(desktopViewport ? { viewport: desktopViewport } : {}),
    }),
  );
  vi.mocked(libraryDesktopWrite).mockImplementation(async (contents) => {
    const parsed = JSON.parse(contents) as {
      pins?: Array<{ path: string; x: number; y: number }>;
      boxes?: Array<Record<string, unknown>>;
      viewport?: Record<string, number>;
    };
    desktopPins = parsed.pins ?? [];
    desktopBoxes = parsed.boxes ?? [];
    desktopViewport = parsed.viewport;
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("the Files tab as home", () => {
  it("shows the empty library sentence", async () => {
    renderApp();
    expect(
      await screen.findByText("Pin a folder or chat to the desktop."),
    ).toBeTruthy();
  });

  it("creates a folder from the inline tile input", async () => {
    renderApp();
    await screen.findByText("Pin a folder or chat to the desktop.");

    fireEvent.click(screen.getByRole("button", { name: "New folder" }));
    const input = screen.getByRole("textbox", { name: "Folder name" });
    fireEvent.change(input, { target: { value: "Test project" } });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(await screen.findByRole("button", { name: "Test project" })).toBeTruthy();
    expect(vi.mocked(libraryCreateFolder)).toHaveBeenCalledWith("Test project");
    expect(nodes.has("Test project/about.md")).toBe(true);
  });

  it("puts a new folder in the file viewer's current folder", async () => {
    seedFolder("Work");
    renderApp();
    await screen.findByTestId("home-view");
    await openFolder("Work");

    fireEvent.click(screen.getByRole("button", { name: "New folder" }));
    const input = screen.getByRole("textbox", { name: "Folder name" });
    fireEvent.change(input, { target: { value: "Away" } });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    await waitFor(() => expect(nodes.has("Work/Away")).toBe(true));
    expect(await findFileRow("Away/")).toBeTruthy();
    expect(nodes.has("Work/Away/about.md")).toBe(true);
  });

  it("names a new folder in place and creates it on Enter", async () => {
    renderApp();
    await screen.findByText("Pin a folder or chat to the desktop.");

    fireEvent.click(screen.getByRole("button", { name: "New folder" }));
    const input = screen.getByRole("textbox", { name: "Folder name" });
    expect(within(screen.getByTestId("home-view")).getByRole("textbox", { name: "Folder name" })).toBe(
      input,
    );

    fireEvent.change(input, { target: { value: "Here" } });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    await waitFor(() => expect(nodes.has("Here")).toBe(true));
    expect(await findFileRow("Here/")).toBeTruthy();
  });

  it("opens a folder in place and its project tab shows the tree", async () => {
    seedFolder("Project");
    seedFile("Project/about.md", "# Project\nNotes from the PM.");
    seedFile("Project/Plan.grapple.json", fixtureText());

    renderApp();
    await openFolder("Project");

    expect(
      within(screen.getByLabelText("Path")).getByRole("button", { name: "Project" }),
    ).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "New chat" }));

    await screen.findByRole("tab", { name: "New chat" });
    const workspace = screen.getByTestId("workspace");
    const tree = workspace.querySelector(".rd-dir") as HTMLElement;
    expect(within(tree).getByText("Plan")).toBeTruthy();
    expect(within(tree).getByText("about.md")).toBeTruthy();

    fireEvent.click(within(tree).getByText("Plan"));
    expect(
      await screen.findByText(/Plan the Friday launch intro\./, { selector: ".rd-msg--you .rd-msg-body p" }),
    ).toBeTruthy();
  });

  it("saves a new chat into the open folder after the first message", async () => {
    seedFolder("Test project");
    seedFile("Test project/about.md", "A line about the project.");

    renderApp();
    await openFolder("Test project");
    fireEvent.click(await screen.findByRole("button", { name: "New chat" }));
    await typeAndSend("Folder hello");

    await waitFor(() =>
      expect(nodes.has("Test project/Folder hello.grapple.json")).toBe(true),
    );
  });
});

describe("the round trip", () => {
  it("keeps the messages and the receipt body across a restart", async () => {
    const first = renderApp();
    fireEvent.click(await screen.findByRole("button", { name: "New chat" }));
    await typeAndSend("Hello demo");
    expect(await screen.findByText(TEST_REPLY)).toBeTruthy();

    fireEvent.click(screen.getByTestId("assistant-message"));
    const bodyBefore = screen.getByTestId("request-body").textContent;
    expect(bodyBefore).toBeTruthy();
    await waitFor(() => expect(nodes.has("Chats/Hello demo.grapple.json")).toBe(true));

    first.unmount();
    renderApp();
    await openChatFromHome("Hello demo");

    expect(await screen.findByText("Hello demo", { selector: ".rd-msg--you .rd-msg-body p" })).toBeTruthy();
    expect(await screen.findByText(TEST_REPLY)).toBeTruthy();

    fireEvent.click(screen.getByTestId("assistant-message"));
    expect(screen.getByTestId("request-body").textContent).toBe(bodyBefore);
    expect(screen.getByTestId("receipt-outcome").textContent).toBe("Finished");
  });
});

describe("a chat written to disk mid-stream", () => {
  it("keeps the whole reply and shows it again after a restart", async () => {
    let open = false;
    let waiting: Array<() => void> = [];
    const sleep = (): Promise<void> => {
      if (open) return Promise.resolve();
      return new Promise<void>((resolve) => waiting.push(resolve));
    };
    let release: () => void = () => {};
    const written = new Promise<void>((resolve) => {
      release = resolve;
    });
    let firstWrite = true;
    vi.mocked(libraryWrite).mockImplementation(async (path, contents) => {
      if (firstWrite) {
        firstWrite = false;
        await written;
      }
      writeNode(path, contents);
    });

    const first = renderApp(makeDeps({ sleep }));
    fireEvent.click(await screen.findByRole("button", { name: "New chat" }));
    typeInComposer("Mid stream");
    await act(async () => {
      pressInComposer("Enter");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    // The stream is paused after its first chunk, with the chat file not written yet.
    expect(screen.getByTestId("assistant-message").textContent).not.toBe("");

    await act(async () => {
      release();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(nodes.has("Chats/Mid stream.grapple.json")).toBe(true));

    await act(async () => {
      open = true;
      const pending = waiting;
      waiting = [];
      for (const resolve of pending) resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(await screen.findByText(TEST_REPLY)).toBeTruthy();
    await waitFor(() => {
      const text = nodes.get("Chats/Mid stream.grapple.json")?.text ?? "";
      const saved = JSON.parse(text) as { messages: Array<{ role: string; text: string }> };
      expect(saved.messages.find((message) => message.role === "assistant")?.text).toBe(
        TEST_REPLY,
      );
    });

    first.unmount();
    renderApp();
    await openChatFromHome("Mid stream");

    expect(await screen.findByText(TEST_REPLY)).toBeTruthy();
  });
});

describe("a file from a newer Grapple", () => {
  it("refuses to open it and never writes over it", async () => {
    const newer = { ...JSON.parse(fixtureText()), grapple: 3 };
    seedFile("Future.grapple.json", JSON.stringify(newer));

    renderApp();
    await openChatFromHome("Future");

    expect(await screen.findByText("This chat was saved by a newer Grapple.")).toBeTruthy();
    await flush();
    expect(vi.mocked(libraryWrite)).not.toHaveBeenCalled();
  });
});

describe("about.md", () => {
  it("shows the folder-instructions line, reads rendered, and saves an edit", async () => {
    seedFolder("Project");
    seedFile("Project/about.md", "# Project\nA line.");

    renderApp();
    await openFolder("Project");
    const aboutRow = await findFileRow("about.md");
    await act(async () => {
      fireEvent.doubleClick(aboutRow);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const pane = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(".rd-right .rd-doc");
      if (!found) throw new Error("No file pane");
      return found;
    });
    expect(pane.querySelector(".rd-doc-path")?.textContent).toBe(
      "Sent to every chat in this folder",
    );
    expect(pane.querySelector(".rd-doc-read h1")?.textContent).toBe("Project");
    fireEvent.click(within(pane).getByRole("button", { name: "Edit" }));
    const editor = await waitFor(() => {
      const found = pane.querySelector<HTMLElement>(".cm-content");
      if (!found) throw new Error("No editor");
      return found;
    });
    expect(editor.getAttribute("aria-label")).toBe("about.md");
    const { EditorView } = await import("@codemirror/view");
    const view = EditorView.findFromDOM(pane.querySelector<HTMLElement>(".cm-editor")!);
    if (!view) throw new Error("No editor view");
    act(() => {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: "# Project\nEdited." },
      });
    });
    await act(async () => {
      fireEvent.blur(window);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(vi.mocked(libraryWrite)).toHaveBeenCalledWith("Project/about.md", "# Project\nEdited.");
    expect(nodes.get("Project/about.md")?.text).toBe("# Project\nEdited.");
  });
});

describe("a failed save", () => {
  it("says so plainly and keeps the chat usable", async () => {
    renderApp();
    fireEvent.click(await screen.findByRole("button", { name: "New chat" }));
    failWrites = true;
    await typeAndSend("Hello demo");

    expect(await screen.findByText("Couldn't save this chat.")).toBeTruthy();
    expect(screen.getByText(TEST_REPLY)).toBeTruthy();
    expect(composerEditable()).toBe(true);
    expect(screen.getByRole("button", { name: "Throw grapple (send)" })).toBeTruthy();
  });
});

describe("stage 8: navigation inside Files", () => {
  it("opens a folder in place, and the breadcrumb and Cmd+↑ go back", async () => {
    seedFolder("Alpha");
    seedFolder("Alpha/Beta");

    renderApp();
    await openFolder("Alpha");
    let breadcrumb = screen.getByLabelText("Path");
    expect(within(breadcrumb).getByRole("button", { name: "Alpha" })).toBeTruthy();

    await openFolder("Beta");
    breadcrumb = screen.getByLabelText("Path");
    expect(within(breadcrumb).getByRole("button", { name: "Beta" })).toBeTruthy();

    fireEvent.click(within(breadcrumb).getByRole("button", { name: "Alpha" }));
    expect(await findFileRow("Beta/")).toBeTruthy();

    fireEvent.keyDown(screen.getByTestId("files-home"), { key: "ArrowUp", metaKey: true });
    expect(await findFileRow("Alpha/")).toBeTruthy();
    breadcrumb = screen.getByLabelText("Path");
    expect(within(breadcrumb).queryByRole("button", { name: "Alpha" })).toBeNull();
  });

  it("selects the newest reply when a chat is opened", async () => {
    seedFile("Two replies.grapple.json", fixtureText());

    renderApp();
    await openChatFromHome("Two replies");

    const panel = screen.getByTestId("receipt-panel");
    expect(await within(panel).findByText("claude-haiku-5-5")).toBeTruthy();
    expect(within(panel).queryByText("Demo")).toBeNull();
  });

  it("opens one tab per chat for two files in the same project", async () => {
    seedFolder("Project");
    seedFile("Project/One.grapple.json", fixtureText());
    seedFile("Project/Two.grapple.json", fixtureText());

    renderApp();
    await openFolder("Project");
    fireEvent.doubleClick(await findFileRow("One"));
    expect(await screen.findByRole("tab", { name: "Friday launch intro" })).toBeTruthy();

    fireEvent.click(topTabs().getByRole("tab", { name: "Home" }));
    fireEvent.doubleClick(await findFileRow("Two"));

    expect(await topTabs().findByRole("tab", { name: "Friday launch intro" })).toBeTruthy();
    expect(vi.mocked(libraryRead)).toHaveBeenCalledWith("Project/Two.grapple.json");
  });
});

describe("stage 8: desktop actions", () => {
  async function drag(
    source: HTMLElement,
    target: HTMLElement,
    point: { x: number; y: number } = { x: 50, y: 80 },
  ): Promise<void> {
    await act(async () => {
      fireEvent.pointerDown(source, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await act(async () => {
      fireEvent.pointerMove(target, {
        clientX: point.x,
        clientY: point.y,
        pointerId: 1,
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await act(async () => {
      fireEvent.pointerUp(target, {
        clientX: point.x,
        clientY: point.y,
        pointerId: 1,
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  it("drops a chat row into a folder with the rename command", async () => {
    seedFolder("Notes");
    seedFile("Plan.grapple.json", fixtureText());

    renderApp();
    const plan = await findFileRow("Plan");
    const notes = await findFileRow("Notes/");
    await drag(plan, notes);

    await waitFor(() =>
      expect(vi.mocked(libraryRename)).toHaveBeenCalledWith(
        "Plan.grapple.json",
        "Notes/Plan.grapple.json",
      ),
    );
  });

  it("refuses a clashing name and moves nothing for that item", async () => {
    seedFolder("Notes");
    seedFile("Plan.grapple.json", fixtureText());
    seedFile("Notes/Plan.grapple.json", fixtureText());

    renderApp();
    const plan = await findFileRow("Plan");
    const notes = await findFileRow("Notes/");
    await drag(plan, notes);

    expect(
      await screen.findByText('There\'s already an item named "Plan" in Notes.'),
    ).toBeTruthy();
    expect(vi.mocked(libraryRename)).not.toHaveBeenCalled();
  });

  it("moves an open chat and its tab follows", async () => {
    seedFolder("Notes");
    seedFile("Plan.grapple.json", fixtureText());

    renderApp();
    fireEvent.doubleClick(await screen.findByRole("button", { name: "Plan" }));
    await screen.findByRole("tab", { name: "Friday launch intro" });
    fireEvent.click(topTabs().getByRole("tab", { name: "Home" }));

    const plan = await findFileRow("Plan");
    const notes = await findFileRow("Notes/");
    await drag(plan, notes);

    await waitFor(() =>
      expect(vi.mocked(libraryRename)).toHaveBeenCalledWith(
        "Plan.grapple.json",
        "Notes/Plan.grapple.json",
      ),
    );
    expect(nodes.has("Notes/Plan.grapple.json")).toBe(true);
  });

  it("renames a chat on Enter, writes the title into the file and the file name", async () => {
    seedFile("Plan.grapple.json", fixtureText());

    renderApp();
    const files = screen.getByTestId("files-home");
    fireEvent.click(await screen.findByRole("button", { name: "Plan" }));
    fireEvent.keyDown(files, { key: "Enter" });

    const input = screen.getByRole("textbox", { name: "Name" });
    fireEvent.change(input, { target: { value: "Launched" } });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    await waitFor(() => expect(nodes.has("Launched.grapple.json")).toBe(true));
    expect(nodes.has("Plan.grapple.json")).toBe(false);
    const saved = nodes.get("Launched.grapple.json");
    expect(saved && JSON.parse(saved.text).title).toBe("Launched");
    expect(vi.mocked(libraryWrite)).toHaveBeenCalledWith(
      "Plan.grapple.json",
      expect.stringContaining('"title": "Launched"'),
    );
  });

  it("cancels a rename on Esc", async () => {
    seedFile("Plan.grapple.json", fixtureText());

    renderApp();
    const files = screen.getByTestId("files-home");
    fireEvent.click(await screen.findByRole("button", { name: "Plan" }));
    fireEvent.keyDown(files, { key: "Enter" });

    const input = screen.getByRole("textbox", { name: "Name" });
    fireEvent.change(input, { target: { value: "Discarded" } });
    fireEvent.keyDown(input, { key: "Escape" });

    expect(screen.queryByRole("textbox", { name: "Name" })).toBeNull();
    expect(screen.getByRole("button", { name: "Plan" })).toBeTruthy();
    expect(nodes.has("Plan.grapple.json")).toBe(true);
    expect(nodes.has("Discarded.grapple.json")).toBe(false);
  });

  it("trashes the selection and Undo restores it", async () => {
    seedFile("Plan.grapple.json", fixtureText());

    renderApp();
    const row = await findFileRow("Plan");
    fireEvent.contextMenu(row, { clientX: 40, clientY: 40 });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Move to Trash" }));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(await screen.findByText("Moved 1 item to Trash.")).toBeTruthy();
    expect(nodes.has("Plan.grapple.json")).toBe(false);
    expect([...nodes.keys()].some((key) => key.startsWith(".trash/Plan.grapple.json."))).toBe(
      true,
    );

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Undo" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(nodes.has("Plan.grapple.json")).toBe(true);
  });

  it("does not start a drag after 3px of movement", async () => {
    seedFolder("Notes");
    seedFile("Plan.grapple.json", fixtureText());

    renderApp();
    const plan = await findFileRow("Plan");
    const notes = await findFileRow("Notes/");
    await drag(plan, notes, { x: 13, y: 10 });

    expect(vi.mocked(libraryRename)).not.toHaveBeenCalled();
    expect(notes.classList.contains("is-drop")).toBe(false);
  });

  it("cancels a drag on Esc and leaves the item where it was", async () => {
    seedFolder("Notes");
    seedFile("Plan.grapple.json", fixtureText());

    renderApp();
    const plan = await findFileRow("Plan");
    const notes = await findFileRow("Notes/");

    await act(async () => {
      fireEvent.pointerDown(plan, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
      fireEvent.pointerMove(notes, { clientX: 50, clientY: 50, pointerId: 1 });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await act(async () => {
      fireEvent.keyDown(window, { key: "Escape" });
      fireEvent.pointerUp(notes, { clientX: 50, clientY: 50, pointerId: 1 });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(vi.mocked(libraryRename)).not.toHaveBeenCalled();
    expect(nodes.has("Plan.grapple.json")).toBe(true);
  });

  it("keeps a dropped position across a re-render", async () => {
    seedFolder("Project");

    const first = renderApp();
    const tile = await screen.findByRole("button", { name: "Project" });
    const desktop = screen.getByTestId("files-home");
    expect(desktop).toBeTruthy();

    await act(async () => {
      fireEvent.pointerDown(tile, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
      fireEvent.pointerMove(desktop as Element, {
        clientX: 192,
        clientY: 96,
        pointerId: 1,
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await act(async () => {
      fireEvent.pointerUp(desktop as Element, {
        clientX: 192,
        clientY: 96,
        pointerId: 1,
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(desktopPins.find((pin) => pin.path === "Project")).toEqual({
      path: "Project",
      x: 182,
      y: 86,
    });

    first.unmount();
    renderApp();
    const again = (await screen.findByRole("button", { name: "Project" })) as HTMLElement;
    expect(again.style.left).toBe("182px");
    expect(again.style.top).toBe("86px");
  });

  it("restores the original positions on Esc, with no transform left behind", async () => {
    seedFolder("Project");

    renderApp();
    const tile = await screen.findByRole("button", { name: "Project" });
    const desktop = screen.getByTestId("files-home");
    const left = tile.style.left;
    const top = tile.style.top;
    const pinsBefore = JSON.stringify(desktopPins);

    await act(async () => {
      fireEvent.pointerDown(tile, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
      fireEvent.pointerMove(desktop, { clientX: 150, clientY: 120, pointerId: 1 });
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(tile.style.transform).toContain("translate(140px, 110px)");

    await act(async () => {
      fireEvent.keyDown(window, { key: "Escape" });
      fireEvent.pointerUp(desktop, { clientX: 150, clientY: 120, pointerId: 1 });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(tile.style.transform).toBe("");
    expect(tile.style.left).toBe(left);
    expect(tile.style.top).toBe(top);
    expect(JSON.stringify(desktopPins)).toBe(pinsBefore);
  });

  it("does not re-render the desktop while the pointer moves", async () => {
    seedFolder("Project");

    const onRender = vi.fn();
    render(
      <Profiler id="app" onRender={onRender}>
        <ReplyDepsProvider deps={makeDeps()}>
          <App />
        </ReplyDepsProvider>
      </Profiler>,
    );
    const tile = await screen.findByRole("button", { name: "Project" });
    const desktop = screen.getByTestId("files-home");

    await act(async () => {
      fireEvent.pointerDown(tile, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
      fireEvent.pointerMove(desktop, { clientX: 40, clientY: 30, pointerId: 1 });
      await new Promise((resolve) => setTimeout(resolve, 60));
    });

    // The drag has started; from here the moves only touch the tiles' style.
    onRender.mockClear();
    await act(async () => {
      for (let step = 1; step <= 4; step += 1) {
        fireEvent.pointerMove(desktop, {
          clientX: 40 + step * 10,
          clientY: 30 + step * 10,
          pointerId: 1,
        });
      }
      await new Promise((resolve) => setTimeout(resolve, 60));
    });

    expect(onRender).not.toHaveBeenCalled();
    expect(tile.style.transform).toBe("translate(70px, 60px)");
  });

  it("keeps a tile dropped past the canvas edge fully inside the canvas", async () => {
    seedFolder("Project");

    renderApp();
    const tile = await screen.findByRole("button", { name: "Project" });
    const desktop = screen.getByTestId("files-home");

    await act(async () => {
      fireEvent.pointerDown(tile, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
      fireEvent.pointerMove(desktop, { clientX: 99999, clientY: 60, pointerId: 1 });
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    await act(async () => {
      fireEvent.pointerUp(desktop, { clientX: 99999, clientY: 60, pointerId: 1 });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    // The canvas reaches 800; a 104px tile stops with its right edge there.
    expect(tile.style.left).toBe("696px");
  });
});

describe("stage 8: the list view", () => {
  function rowNames(): string[] {
    return [...document.querySelectorAll(".rd-list .rd-frow-name > span:last-child")].map(
      (node) => node.textContent ?? "",
    );
  }

  function listCalls(dir: string): number {
    return vi.mocked(libraryList).mock.calls.filter(([called]) => called === dir).length;
  }

  it("expands a folder in place and loads its children only then", async () => {
    seedFolder("Project");
    seedFile("Project/Inside.grapple.json", fixtureText());

    renderApp();
    await screen.findByRole("button", { name: "Project" });
    fireEvent.click(screen.getByRole("button", { name: "List view" }));

    await waitFor(() => expect(rowNames()).toContain("Project/"));
    expect(rowNames()).not.toContain("Inside");
    const before = listCalls("Project");

    fireEvent.click(screen.getByRole("button", { name: "Expand Project" }));
    await waitFor(() => expect(rowNames()).toContain("Inside"));
    expect(listCalls("Project")).toBe(before + 1);
  });

  it("sorts by last used and reverses on the second click", async () => {
    seedFile("Alpha.grapple.json", fixtureText());
    seedFile("Beta.grapple.json", fixtureText());

    renderApp();
    await screen.findByRole("button", { name: "Alpha" });
    fireEvent.click(screen.getByRole("button", { name: "List view" }));
    await waitFor(() => expect(rowNames()).toEqual(["Chats/", "Alpha", "Beta"]));

    fireEvent.click(screen.getByRole("columnheader", { name: /^modified/ }));
    await waitFor(() => expect(rowNames()).toEqual(["Chats/", "Alpha", "Beta"]));

    fireEvent.click(screen.getByRole("columnheader", { name: /^modified/ }));
    await waitFor(() => expect(rowNames()).toEqual(["Chats/", "Beta", "Alpha"]));
  });
});

describe("stage 8: keyboard only", () => {
  it("selects, opens, renames and trashes without a mouse", async () => {
    seedFile("Note.grapple.json", fixtureText());

    renderApp();
    const row = await findFileRow("Note");
    row.focus();
    await act(async () => {
      fireEvent.keyDown(row, { key: "Enter" });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(await topTabs().findByRole("tab", { name: "Friday launch intro" })).toBeTruthy();

    await act(async () => {
      fireEvent.keyDown(window, { key: "w", metaKey: true });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() =>
      expect(topTabs().queryByRole("tab", { name: "Friday launch intro" })).toBeNull(),
    );

    const rowAgain = await findFileRow("Note");
    rowAgain.focus();
    fireEvent.keyDown(rowAgain, { key: "F10", shiftKey: true });
    const menu = await screen.findByRole("menu");
    fireEvent.keyDown(within(menu).getAllByRole("menuitem")[0] as HTMLElement, { key: "ArrowDown" });
    fireEvent.keyDown(within(menu).getAllByRole("menuitem")[0] as HTMLElement, { key: "ArrowDown" });
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Enter" });
    const input = await screen.findByRole("textbox", { name: "Name" });
    fireEvent.change(input, { target: { value: "Better" } });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(nodes.has("Better.grapple.json")).toBe(true));

    const betterRow = await findFileRow("Better");
    betterRow.focus();
    fireEvent.keyDown(betterRow, { key: "F10", shiftKey: true });
    await screen.findByRole("menu");
    for (let step = 0; step < 4; step += 1) {
      fireEvent.keyDown(document.activeElement as HTMLElement, { key: "ArrowDown" });
    }
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Enter" });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(await screen.findByText("Moved 1 item to Trash.")).toBeTruthy();
    expect(nodes.has("Better.grapple.json")).toBe(false);
  });
});
describe("folder tiles", () => {
  function metaOf(tile: HTMLElement): string | null {
    return tile.querySelector(".sub")?.textContent ?? null;
  }

  it("keeps about.md out of the tile and in its title", async () => {
    seedFolder("Alpha");
    seedFile("Alpha/about.md", "\n## Alpha notes\nmore notes");

    renderApp();
    const tile = await screen.findByRole("button", { name: "Alpha" });

    expect(tile.querySelector(".tile-about")).toBeNull();
    expect(tile.getAttribute("title")).toBe("Alpha notes");
  });

  it("skips a first line that only repeats the folder name", async () => {
    seedFolder("Test project");
    seedFile("Test project/about.md", "# Test project\n\n  Project notes.\nMore.");

    renderApp();
    const tile = await screen.findByRole("button", { name: "Test project" });

    expect(tile.getAttribute("title")).toBe("Project notes.");
  });

  it("has no title when nothing else is there to say", async () => {
    seedFolder("Test project");
    seedFile("Test project/about.md", "## Test project\n");

    renderApp();
    const tile = await screen.findByRole("button", { name: "Test project" });

    expect(tile.hasAttribute("title")).toBe(false);
  });

  it("says 1 chat for one chat", async () => {
    seedFolder("Project");
    seedFile("Project/One.grapple.json", fixtureText());

    renderApp();
    const tile = await screen.findByRole("button", { name: "Project" });

    expect(metaOf(tile)).toBe("1 chat");
  });

  it("says N chats for more than one", async () => {
    seedFolder("Project");
    seedFile("Project/One.grapple.json", fixtureText());
    seedFile("Project/Two.grapple.json", fixtureText());

    renderApp();
    const tile = await screen.findByRole("button", { name: "Project" });

    expect(metaOf(tile)).toBe("2 chats");
  });
});

describe("stage 9 fix round", () => {
  function styles(): string {
    return readFileSync(`${process.cwd()}/src/ui/styles/readout.css`, "utf8");
  }

  it("gives desktop tiles no transition at all", () => {
    const block = /\.files \.tile\s*\{([\s\S]*?)\}/.exec(styles())?.[1] ?? "";
    expect(block).not.toContain("transition");
  });

  it("uses the explorer column widths", () => {
    for (const selector of ["file-head", "file-row"]) {
      const block = new RegExp(`\\.${selector}\\s*\\{([^}]*)\\}`).exec(styles())?.[1] ?? "";
      expect(block, selector).toContain(
        "grid-template-columns: 12px 16px minmax(0, 1fr) 72px 128px 96px",
      );
    }
  });
});

describe("stage 12: the zoomable desktop", () => {
  function desktop(): HTMLElement {
    return screen.getByTestId("files-home");
  }

  function canvas(): HTMLElement {
    return document.querySelector(".t-canvas") as HTMLElement;
  }

  function readout(): string | null {
    return screen.getByTestId("zoom-readout").textContent;
  }

  function box(id: string): HTMLElement | null {
    return document.querySelector(`[data-box="${id}"]`);
  }

  async function wheel(init: WheelEventInit): Promise<WheelEvent> {
    const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, ...init });
    await act(async () => {
      desktop().dispatchEvent(event);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    return event;
  }

  function zoomSteps(times: number): void {
    for (let step = 0; step < times; step += 1) {
      fireEvent.keyDown(desktop(), { key: "=", metaKey: true });
    }
  }

  async function seedLayout(extra: Record<string, unknown>): Promise<void> {
    layoutText = JSON.stringify({
      version: 1,
      folders: { "": { view: "desktop", positions: {}, ...extra } },
    });
    if (Array.isArray(extra.positions) === false && extra.positions && typeof extra.positions === "object") {
      desktopPins = Object.entries(extra.positions as Record<string, [number, number]>).map(
        ([path, [x, y]]) => ({ path, x, y }),
      );
    }
    if (Array.isArray(extra.boxes)) desktopBoxes = extra.boxes as Array<Record<string, unknown>>;
    if (extra.viewport && typeof extra.viewport === "object") {
      desktopViewport = extra.viewport as Record<string, number>;
    }
  }

  it("zooms around the pointer on a pinch, and never lets the webview zoom", async () => {
    renderApp();
    await screen.findByText("Pin a folder or chat to the desktop.");

    const event = await wheel({ ctrlKey: true, deltaY: -120, clientX: 200, clientY: 120 });

    expect(event.defaultPrevented).toBe(true);
    expect(readout()).not.toBe("100%");
    expect(canvas().style.transform).toContain("scale(");
  });

  it("pans with a plain wheel", async () => {
    desktopViewport = { x: -400, y: -300, zoom: 1 };
    renderApp();
    await screen.findByText("Pin a folder or chat to the desktop.");

    const event = await wheel({ deltaY: 120, deltaX: 60 });

    expect(event.defaultPrevented).toBe(true);
    expect(canvas().style.transform).toBe("translate(340px, 180px) scale(1)");
    expect(readout()).toBe("100%");
    await waitFor(() => expect(desktopViewport?.x).toBe(-340));
    expect(desktopViewport?.y).toBe(-180);
  });

  it("steps the zoom with Cmd+=, Cmd+- and Cmd+0", async () => {
    renderApp();
    await screen.findByText("Pin a folder or chat to the desktop.");

    zoomSteps(1);
    expect(readout()).toBe("125%");
    zoomSteps(2);
    expect(readout()).toBe("200%");

    fireEvent.keyDown(desktop(), { key: "-", metaKey: true });
    expect(readout()).toBe("150%");

    fireEvent.keyDown(desktop(), { key: "0", metaKey: true });
    expect(readout()).toBe("100%");
  });

  it("moves an icon half as far in canvas units at 200%", async () => {
    seedFolder("Project");

    renderApp();
    const tile = await screen.findByRole("button", { name: "Project" });
    zoomSteps(3);
    expect(readout()).toBe("200%");

    await act(async () => {
      fireEvent.pointerDown(tile, { button: 0, clientX: 100, clientY: 100, pointerId: 1 });
      fireEvent.pointerMove(desktop(), { clientX: 200, clientY: 100, pointerId: 1 });
      await new Promise((resolve) => setTimeout(resolve, 60));
    });

    // 100 screen pixels at 2x is 50 canvas units inside the scaled layer.
    expect(tile.style.transform).toBe("translate(50px)");
  });

  it("draws a box with Option+drag and focuses its name", async () => {
    renderApp();
    await screen.findByText("Pin a folder or chat to the desktop.");

    await act(async () => {
      fireEvent.pointerDown(desktop(), {
        button: 0,
        altKey: true,
        clientX: 100,
        clientY: 100,
        pointerId: 1,
      });
      fireEvent.pointerMove(desktop(), { clientX: 300, clientY: 250, pointerId: 1 });
      fireEvent.pointerUp(desktop(), { clientX: 300, clientY: 250, pointerId: 1 });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const drawn = document.querySelector(".t-box") as HTMLElement;
    expect(drawn).toBeTruthy();
    expect(drawn.style.width).toBe("200px");
    expect(drawn.style.height).toBe("150px");

    const field = screen.getByRole("textbox", { name: "Box name" }) as HTMLInputElement;
    expect(document.activeElement).toBe(field);
    expect(field.placeholder).toBe("Name");
    expect(desktopBoxes.length).toBe(1);
  });

  it("moves a box by its tab without moving the icon inside it", async () => {
    seedFolder("Project");
    await seedLayout({
      positions: { Project: [40, 40] },
      boxes: [{ id: "a", name: "Group", x: 0, y: 0, w: 320, h: 200 }],
    });

    renderApp();
    const tile = await screen.findByRole("button", { name: "Project" });
    const tileLeft = tile.style.left;
    const drawn = box("a") as HTMLElement;

    await act(async () => {
      fireEvent.pointerDown(drawn, { button: 0, clientX: 150, clientY: 150, pointerId: 1 });
      fireEvent.pointerUp(drawn, { clientX: 150, clientY: 150, pointerId: 1 });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(drawn.classList.contains("is-sel")).toBe(true);

    const tab = screen.getByRole("button", { name: "Move Group" });
    await act(async () => {
      fireEvent.pointerDown(tab, { button: 0, clientX: 20, clientY: 20, pointerId: 1 });
      fireEvent.pointerMove(desktop(), { clientX: 50, clientY: 40, pointerId: 1 });
      fireEvent.pointerUp(desktop(), { clientX: 50, clientY: 40, pointerId: 1 });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(box("a")?.style.left).toBe("30px");
    expect(box("a")?.style.top).toBe("20px");
    expect(tile.style.left).toBe(tileLeft);
    expect(desktopBoxes[0]?.x).toBe(30);
    // Purely visual: no file command ran.
    expect(vi.mocked(libraryRename)).not.toHaveBeenCalled();
    expect(vi.mocked(libraryWrite)).not.toHaveBeenCalled();
  });

  it("removes a box and puts it back on Undo, without touching a file", async () => {
    await seedLayout({
      boxes: [{ id: "a", name: "Group", x: 0, y: 0, w: 320, h: 200 }],
    });

    renderApp();
    await screen.findByText("Pin a folder or chat to the desktop.");
    const renameCalls = vi.mocked(libraryRename).mock.calls.length;
    const trashCalls = vi.mocked(libraryTrash).mock.calls.length;

    fireEvent.pointerDown(screen.getByText("Group"), {
      button: 0,
      clientX: 20,
      clientY: 20,
      pointerId: 1,
    });
    fireEvent.pointerUp(desktop(), { clientX: 20, clientY: 20, pointerId: 1 });
    fireEvent.keyDown(desktop(), { key: "Delete" });

    expect(await screen.findByText("Box removed.")).toBeTruthy();
    expect(box("a")).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Undo" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(box("a")).toBeTruthy();
    expect(vi.mocked(libraryRename).mock.calls.length).toBe(renameCalls);
    expect(vi.mocked(libraryTrash).mock.calls.length).toBe(trashCalls);
  });

  it("clears the box selection when a file icon is clicked", async () => {
    seedFolder("Notes");
    await seedLayout({
      positions: { Notes: [400, 0] },
      boxes: [{ id: "a", name: "Group", x: 0, y: 0, w: 320, h: 200 }],
    });

    renderApp();
    const name = await screen.findByText("Group");
    fireEvent.pointerDown(name, { button: 0, clientX: 20, clientY: 20, pointerId: 1 });
    fireEvent.pointerUp(desktop(), { clientX: 20, clientY: 20, pointerId: 1 });
    expect(box("a")?.classList.contains("is-sel")).toBe(true);

    const tile = await screen.findByRole("button", { name: "Notes" });
    fireEvent.pointerDown(tile, { button: 0, clientX: 400, clientY: 10, pointerId: 1 });
    fireEvent.pointerUp(tile, { clientX: 400, clientY: 10, pointerId: 1 });

    expect(box("a")?.classList.contains("is-sel")).toBe(false);
  });

  it("reopens a folder at its saved view, with its boxes", async () => {
    seedFolder("Project");
    await seedLayout({
      viewport: { x: 100, y: 50, zoom: 1.5 },
      positions: { Project: [200, 100] },
      boxes: [{ id: "a", name: "Group", x: 0, y: 0, w: 320, h: 200 }],
    });

    const first = renderApp();
    const project = await screen.findByRole("button", { name: "Project" });
    await waitFor(() => expect(readout()).toBe("150%"));
    await waitFor(() => expect(box("a")?.style.left).toBe("0px"));
    expect(project.style.left).toBe("200px");

    first.unmount();
    renderApp();
    await screen.findByRole("button", { name: "Project" });
    await waitFor(() => expect(readout()).toBe("150%"));
    await waitFor(() => expect(box("a")).toBeTruthy());
  });

  it("cancels a pending drag frame when the tab goes away", async () => {
    seedFolder("Project");
    const cancel = vi.spyOn(window, "cancelAnimationFrame");

    const first = renderApp();
    const tile = await screen.findByRole("button", { name: "Project" });
    const desktop = screen.getByTestId("files-home");

    fireEvent.pointerDown(tile, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
    fireEvent.pointerMove(desktop, { clientX: 60, clientY: 40, pointerId: 1 });
    first.unmount();

    expect(cancel).toHaveBeenCalled();
    cancel.mockRestore();
  });

  it("shows the zoom in the dock, and the readout resets it to 100%", async () => {
    renderApp();
    await screen.findByText("Pin a folder or chat to the desktop.");

    zoomSteps(3);
    expect(readout()).toBe("200%");

    fireEvent.click(screen.getByTestId("zoom-readout"));
    expect(readout()).toBe("100%");
  });
});

describe("stage 12: error paths", () => {
  it("shows a sentence for a corrupted chat, not a blank screen", async () => {
    seedFile("Broken.grapple.json", "{ not json");

    renderApp();
    await openChatFromHome("Broken");

    expect(await screen.findByText("This file is not valid JSON.")).toBeTruthy();
  });

  it("falls back to a working desktop when layout.json is corrupt", async () => {
    seedFolder("Project");
    layoutText = "{ not json";

    renderApp();

    expect(await screen.findByRole("button", { name: "Project" })).toBeTruthy();
    expect(screen.getByTestId("zoom-readout").textContent).toBe("100%");
  });
});

describe("stage 12 fix round", () => {
  function desktopEl(): HTMLElement {
    return screen.getByTestId("files-home");
  }

  /** The visible surface; FilesHome measures this element, not the canvas layer. */
  function surfaceEl(): HTMLElement {
    return screen.getByTestId("files-surface");
  }

  function canvasEl(): HTMLElement {
    return document.querySelector(".t-canvas") as HTMLElement;
  }

  function boxEl(id = "a"): HTMLElement | null {
    return document.querySelector(`[data-box="${id}"]`);
  }

  function readout(): string | null {
    return screen.getByTestId("zoom-readout").textContent;
  }

  function giveSize(element: HTMLElement, width: number, height: number): void {
    Object.defineProperty(element, "clientWidth", { value: width, configurable: true });
    Object.defineProperty(element, "clientHeight", { value: height, configurable: true });
  }

  async function wheel(init: WheelEventInit): Promise<WheelEvent> {
    const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, ...init });
    await act(async () => {
      desktopEl().dispatchEvent(event);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    return event;
  }

  async function seedLayout(extra: Record<string, unknown>): Promise<void> {
    layoutText = JSON.stringify({
      version: 1,
      folders: { "": { view: "desktop", positions: {}, ...extra } },
    });
    if (Array.isArray(extra.positions) === false && extra.positions && typeof extra.positions === "object") {
      desktopPins = Object.entries(extra.positions as Record<string, [number, number]>).map(
        ([path, [x, y]]) => ({ path, x, y }),
      );
    }
    if (Array.isArray(extra.boxes)) desktopBoxes = extra.boxes as Array<Record<string, unknown>>;
    if (extra.viewport && typeof extra.viewport === "object") {
      desktopViewport = extra.viewport as Record<string, number>;
    }
  }

  function selectBox(element: HTMLElement): void {
    fireEvent.pointerDown(element, { button: 0, clientX: 150, clientY: 150, pointerId: 1 });
    fireEvent.pointerUp(element, { clientX: 150, clientY: 150, pointerId: 1 });
  }

  it("opens a fresh folder centred on its items at 100%", async () => {
    seedFolder("Project");

    renderApp();
    giveSize(surfaceEl(), 800, 600);
    await screen.findByRole("button", { name: "Project" });

    await waitFor(() =>
      // The pin at (0, 0) has its centre (52, 56); centring it in 800x600 gives
      // view (-348, -244), which the layer draws as translate(348px, 244px).
      expect(canvasEl().style.transform).toBe("translate(348px, 244px) scale(1)"),
    );
    expect(desktopViewport).toBeTruthy();
  });

  it("centres an empty folder on the canvas origin", async () => {
    renderApp();
    giveSize(surfaceEl(), 800, 600);
    await screen.findByText("Pin a folder or chat to the desktop.");

    await waitFor(() =>
      expect(canvasEl().style.transform).toBe("translate(400px, 300px) scale(1)"),
    );
  });

  it("pans into the negative half, and the grid follows", async () => {
    renderApp();
    giveSize(surfaceEl(), 800, 600);
    await screen.findByText("Pin a folder or chat to the desktop.");
    await waitFor(() =>
      expect(canvasEl().style.transform).toBe("translate(400px, 300px) scale(1)"),
    );
    const before = desktopEl().style.backgroundPosition;

    const event = await wheel({ deltaX: -20000, deltaY: -20000 });

    expect(event.defaultPrevented).toBe(true);
    expect(canvasEl().style.transform).toBe("translate(800px, 1200px) scale(1)");
    expect(desktopEl().style.backgroundPosition).toBe("808px 1208px");
    expect(desktopEl().style.backgroundPosition).not.toBe(before);
  });

  it("never writes the layout before it has been read", async () => {
    let release: (text: string) => void = () => {};
    vi.mocked(libraryLayoutRead).mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          release = resolve;
        }),
    );

    renderApp();
    giveSize(surfaceEl(), 800, 600);
    await screen.findByTestId("home-view");

    expect(vi.mocked(libraryLayoutWrite)).not.toHaveBeenCalled();
    expect(vi.mocked(libraryDesktopWrite)).not.toHaveBeenCalled();

    await act(async () => {
      release("");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    await waitFor(() => expect(vi.mocked(libraryDesktopWrite)).toHaveBeenCalled());
  });

  it("gives the path chip and the dock a stacking order above the canvas", () => {
    const css = readFileSync(`${process.cwd()}/src/ui/styles/readout.css`, "utf8");
    const rules = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)];

    function zIndex(selector: string): number {
      for (const rule of rules) {
        if (!(rule[1] ?? "").includes(selector)) continue;
        const found = /z-index:\s*(-?\d+)/.exec(rule[2] ?? "");
        if (found) return Number(found[1]);
      }
      return 0;
    }

    expect(zIndex(".t-path")).toBeGreaterThan(zIndex(".t-canvas"));
    expect(zIndex(".t-dock")).toBeGreaterThan(zIndex(".t-canvas"));
    expect(zIndex(".t-path")).toBeGreaterThan(zIndex(".t-desktop"));
    // Boxes are drawn inside the canvas layer, so they sit under the chip too.
    expect(zIndex(".t-canvas")).toBeLessThanOrEqual(zIndex(".t-path"));
  });

  it("selects a box when its inside is clicked", async () => {
    await seedLayout({ boxes: [{ id: "a", name: "Group", x: 0, y: 0, w: 320, h: 200 }] });

    renderApp();
    await screen.findByText("Pin a folder or chat to the desktop.");
    const drawn = boxEl("a") as HTMLElement;

    await act(async () => {
      selectBox(drawn);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(drawn.classList.contains("is-sel")).toBe(true);
    expect(screen.getByRole("button", { name: "Move Group" })).toBeTruthy();
    expect(drawn.querySelectorAll(".t-box-handle")).toHaveLength(8);
  });

  it("draws the selection rectangle when a drag starts inside a box", async () => {
    await seedLayout({ boxes: [{ id: "a", name: "Group", x: 0, y: 0, w: 320, h: 200 }] });

    renderApp();
    await screen.findByText("Pin a folder or chat to the desktop.");
    const drawn = boxEl("a") as HTMLElement;

    await act(async () => {
      fireEvent.pointerDown(drawn, { button: 0, clientX: 40, clientY: 40, pointerId: 1 });
      fireEvent.pointerMove(desktopEl(), { clientX: 120, clientY: 110, pointerId: 1 });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(document.querySelector(".selection-rect")).toBeTruthy();
    expect(drawn.classList.contains("is-sel")).toBe(false);

    await act(async () => {
      fireEvent.pointerUp(desktopEl(), { clientX: 120, clientY: 110, pointerId: 1 });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(document.querySelector(".selection-rect")).toBeNull();
  });

  it("cancels a desktop marquee when the pointer leaves the desktop for an outside element", async () => {
    seedFolder("Project");
    await seedLayout({ boxes: [{ id: "a", name: "Group", x: 0, y: 0, w: 320, h: 200 }] });

    renderApp();
    const desktop = desktopEl();
    const tile = await screen.findByRole("button", { name: "Project" });
    fireEvent.click(tile);
    expect(tile.classList.contains("is-sel")).toBe(true);

    const capture = vi.fn();
    const release = vi.fn();
    Object.defineProperty(desktop, "setPointerCapture", {
      value: capture,
      configurable: true,
    });
    Object.defineProperty(desktop, "releasePointerCapture", {
      value: release,
      configurable: true,
    });
    const overlay = document.createElement("div");
    overlay.className = "mock-window";
    desktop.parentElement?.appendChild(overlay);

    await act(async () => {
      fireEvent.pointerDown(desktop, { button: 0, clientX: 500, clientY: 400, pointerId: 1 });
      fireEvent.pointerMove(desktop, { clientX: 540, clientY: 440, pointerId: 1 });
    });
    expect(document.querySelector(".selection-rect")).toBeTruthy();
    expect(tile.classList.contains("is-sel")).toBe(false);

    const original = document.elementFromPoint;
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: () => overlay,
    });
    try {
      await act(async () => {
        fireEvent.pointerMove(desktop, { clientX: 520, clientY: 420, pointerId: 1 });
      });
    } finally {
      Object.defineProperty(document, "elementFromPoint", {
        configurable: true,
        value: original,
      });
    }
    expect(document.querySelector(".selection-rect")).toBeNull();
    expect(tile.classList.contains("is-sel")).toBe(true);
    expect(capture).toHaveBeenCalledWith(1);
    expect(release).toHaveBeenCalledWith(1);
    overlay.remove();
  });

  it("keeps a desktop marquee while dragging across an icon inside the desktop", async () => {
    seedFolder("Project");
    await seedLayout({ boxes: [] });
    renderApp();
    const desktop = desktopEl();
    const tile = await screen.findByRole("button", { name: "Project" });

    await act(async () => {
      fireEvent.pointerDown(desktop, { button: 0, clientX: 500, clientY: 400, pointerId: 1 });
      fireEvent.pointerMove(desktop, { clientX: 540, clientY: 440, pointerId: 1 });
    });
    expect(document.querySelector(".selection-rect")).toBeTruthy();

    await act(async () => {
      fireEvent.pointerMove(tile, { clientX: 530, clientY: 430, pointerId: 1 });
    });
    expect(document.querySelector(".selection-rect")).toBeTruthy();
    expect(tile.classList.contains("is-sel")).toBe(false);
  });

  it("keeps the box edge band at 8 screen pixels at 50% and at 200%", async () => {
    await seedLayout({ boxes: [{ id: "a", name: "Group", x: 0, y: 0, w: 320, h: 200 }] });

    renderApp();
    await screen.findByText("Group");
    await waitFor(() => expect(document.querySelector(".t-box-edge.is-n")).toBeTruthy());
    const edge = (): HTMLElement => document.querySelector(".t-box-edge.is-n") as HTMLElement;
    const files = desktopEl();

    expect(edge().style.height).toBe("8px");

    fireEvent.keyDown(files, { key: "-", metaKey: true });
    fireEvent.keyDown(files, { key: "-", metaKey: true });
    fireEvent.keyDown(files, { key: "-", metaKey: true });
    expect(readout()).toBe("50%");
    expect(edge().style.height).toBe("16px");

    fireEvent.keyDown(files, { key: "0", metaKey: true });
    fireEvent.keyDown(files, { key: "=", metaKey: true });
    fireEvent.keyDown(files, { key: "=", metaKey: true });
    fireEvent.keyDown(files, { key: "=", metaKey: true });
    expect(readout()).toBe("200%");
    expect(edge().style.height).toBe("4px");
  });

  it("offers Rename, Color and Delete box, then New box", async () => {
    await seedLayout({ boxes: [{ id: "a", name: "Group", x: 0, y: 0, w: 320, h: 200 }] });

    renderApp();
    await screen.findByText("Group");

    fireEvent.contextMenu(boxEl("a") as HTMLElement, { clientX: 40, clientY: 40 });

    const menu = screen.getByRole("menu", { name: "Box menu" });
    const items = [...menu.querySelectorAll("button")].map((button) => button.textContent ?? "");

    expect(items[0]).toBe("Rename");
    expect(items[1]).toContain("Color");
    expect(items[2]).toBe("Delete box");
    expect(items).toContain("New box");
  });

  it("renames a selected box on Enter and removes it with Delete", async () => {
    await seedLayout({ boxes: [{ id: "a", name: "Group", x: 0, y: 0, w: 320, h: 200 }] });

    renderApp();
    await screen.findByText("Pin a folder or chat to the desktop.");
    await act(async () => {
      selectBox(boxEl("a") as HTMLElement);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    fireEvent.keyDown(desktopEl(), { key: "Enter" });
    const field = screen.getByRole("textbox", { name: "Box name" }) as HTMLInputElement;
    expect(document.activeElement).toBe(field);

    fireEvent.change(field, { target: { value: "Plan" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(screen.getByRole("button", { name: "Move Plan" })).toBeTruthy();

    fireEvent.keyDown(desktopEl(), { key: "Delete" });
    expect(boxEl("a")).toBeNull();
    expect(await screen.findByText("Box removed.")).toBeTruthy();
  });

  it("sets a box color from the Color submenu", async () => {
    await seedLayout({ boxes: [{ id: "a", name: "Group", x: 0, y: 0, w: 320, h: 200 }] });

    renderApp();
    await screen.findByText("Pin a folder or chat to the desktop.");

    fireEvent.contextMenu(boxEl("a") as HTMLElement, { clientX: 40, clientY: 40 });
    fireEvent.click(screen.getByRole("menuitem", { name: /Color/ }));

    expect(screen.getByRole("menuitem", { name: /✓ Blue/ })).toBeTruthy();
    const green = screen.getByRole("menuitem", { name: /Green/ });
    expect(green.querySelector(".context-menu-swatch")).toBeTruthy();
    fireEvent.click(green);

    expect(boxEl("a")?.classList.contains("box--green")).toBe(true);
    expect(boxEl("a")?.getAttribute("data-color")).toBe("green");
    expect(desktopBoxes[0]?.color).toBe("green");

    fireEvent.contextMenu(boxEl("a") as HTMLElement, { clientX: 40, clientY: 40 });
    fireEvent.click(screen.getByRole("menuitem", { name: /Color/ }));
    expect(screen.getByRole("menuitem", { name: /✓ Green/ })).toBeTruthy();
  });

  it("draws a box with an unknown colour in blue", async () => {
    await seedLayout({
      boxes: [{ id: "a", name: "Group", x: 0, y: 0, w: 320, h: 200, color: "chartreuse" }],
    });

    renderApp();
    await screen.findByText("Pin a folder or chat to the desktop.");

    expect(boxEl("a")?.classList.contains("box--blue")).toBe(true);
    expect(boxEl("a")?.getAttribute("data-color")).toBe("blue");
    expect(screen.getByText("Group")).toBeTruthy();
  });

  it("gives a new box the injected id", async () => {
    renderApp();
    await screen.findByText("Pin a folder or chat to the desktop.");

    fireEvent.contextMenu(desktopEl(), { clientX: 200, clientY: 120 });
    fireEvent.click(screen.getByRole("menuitem", { name: "New box" }));

    expect(boxEl("id-1")).toBeTruthy();
    expect(boxEl("id-1")?.getAttribute("data-color")).toBe("blue");
  });

  it("refuses to trash a folder that holds a streaming open chat", async () => {
    seedFolder("Project");
    seedFile("Project/Note.grapple.json", makeChatText("Note", [], { provider: "anthropic", id: "claude-opus-5-5" }));
    const gate = () => {
      let pending: Array<() => void> = [];
      let open = false;
      return {
        sleep: (): Promise<void> =>
          open
            ? Promise.resolve()
            : new Promise<void>((resolve) => {
                pending.push(resolve);
              }),
        auto: (): void => {
          open = true;
          for (const resolve of pending) resolve();
          pending = [];
        },
      };
    };
    const sleep = gate();
    renderApp(makeDeps({ sleep: sleep.sleep }));

    await openFolder("Project");
    fireEvent.doubleClick(await findFileRow("Note"));
    await screen.findByRole("tab", { name: "Note" });
    await waitFor(() => expect(composerEditable()).toBe(true));
    typeInComposer("More");
    await act(async () => {
      pressInComposer("Enter");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(await screen.findByText("Grappling Claude Opus 5.5…")).toBeTruthy();
    fireEvent.click(topTabs().getByRole("tab", { name: "Home" }));
    fireEvent.click(within(screen.getByLabelText("Path")).getByRole("button", { name: "Library" }));

    const project = await screen.findByRole("button", { name: "Project" });
    fireEvent.contextMenu(project, { clientX: 40, clientY: 40 });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Move to Trash…" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Move to Trash" }));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const notice = screen.getByTestId("home-view").querySelector(".rd-notice");
    expect(notice?.textContent).toContain("is still replying. Move it when the reply is done.");
    expect(vi.mocked(libraryTrash)).not.toHaveBeenCalled();
    await act(async () => {
      sleep.auto();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  });
});

describe("stage 13: no text selection while dragging", () => {
  function styles(): string {
    return readFileSync(`${process.cwd()}/src/ui/styles/readout.css`, "utf8");
  }

  function rules(): Array<{ selectors: string[]; body: string }> {
    const css = styles().replace(/\/\*[\s\S]*?\*\//g, "");
    return [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].map((match) => ({
      selectors: (match[1] ?? "")
        .split(",")
        .map((selector) => selector.trim())
        .filter((selector) => selector.length > 0),
      body: match[2] ?? "",
    }));
  }

  it("turns off selection on the Files surface, rows and dock", () => {
    for (const selector of [".t-files", ".t-desktop", ".t-icon", ".t-path", ".t-dock", ".file-row"]) {
      const found = rules().some(
        (rule) =>
          rule.selectors.includes(selector) &&
          /user-select:\s*none/.test(rule.body) &&
          /-webkit-user-select:\s*none/.test(rule.body),
      );
      expect(found, `${selector} needs user-select: none and -webkit-user-select: none`).toBe(true);
    }
  });

  it("leaves chat replies, the receipt and the editor selectable", () => {
    for (const selector of [".t-reply", ".t-slip", ".about-input"]) {
      const disabled = rules().some(
        (rule) => rule.selectors.includes(selector) && /user-select:\s*none/.test(rule.body),
      );
      expect(disabled, `${selector} must keep selectable text`).toBe(false);
    }
  });

  it("prevents the default on an icon and on the empty desktop", async () => {
    seedFolder("Project");
    renderApp();
    const tile = await screen.findByRole("button", { name: "Project" });
    const desktop = screen.getByTestId("files-home");

    expect(fireEvent.pointerDown(tile, { button: 0, clientX: 10, clientY: 10, pointerId: 1 })).toBe(
      false,
    );
    expect(
      fireEvent.pointerDown(desktop, { button: 0, clientX: 300, clientY: 300, pointerId: 1 }),
    ).toBe(false);
  });

  it("does not prevent the default in the rename field", async () => {
    seedFile("Plan.grapple.json", fixtureText());
    renderApp();
    fireEvent.click(await screen.findByRole("button", { name: "Plan" }));
    fireEvent.keyDown(screen.getByTestId("files-home"), { key: "Enter" });

    const input = screen.getByRole("textbox", { name: "Name" });
    expect(fireEvent.pointerDown(input, { button: 0, pointerId: 1 })).toBe(true);
  });

  it("clears an existing text selection on pointer-down", async () => {
    seedFolder("Project");
    renderApp();
    const tile = await screen.findByRole("button", { name: "Project" });

    const selection = window.getSelection();
    selection?.removeAllRanges();
    const range = document.createRange();
    range.selectNodeContents(tile);
    selection?.addRange(range);
    expect(selection?.rangeCount).toBeGreaterThan(0);

    fireEvent.pointerDown(tile, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
    expect(window.getSelection()?.rangeCount).toBe(0);
  });
});

describe("stage 13: the Trash view", () => {
  async function openTrash(): Promise<void> {
    fireEvent.click(await screen.findByRole("button", { name: /^Trash/ }));
  }

  it("lists items with Name, From, Deleted and Goes in", async () => {
    seedFolder("Ember & Oak");
    seedFile("Ember & Oak/Plan.grapple.json", fixtureText());
    seedTrashed("Ember & Oak/Plan.grapple.json", "Plan.grapple.json.1-1");

    renderApp();
    await openTrash();

    expect(await screen.findByText("Items in the Trash are deleted forever after 30 days.")).toBeTruthy();
    const headers = [...document.querySelectorAll(".rd-files--trash .rd-cols .rd-col")].map(
      (node) => node.textContent ?? "",
    );
    expect(headers).toEqual(["name", "from", "deleted", "goes in"]);

    const trash = document.querySelector(".rd-files--trash") as HTMLElement;
    expect(within(trash).getByText("Plan")).toBeTruthy();
    expect(within(trash).getByText("Ember & Oak")).toBeTruthy();
    const deleted = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" }).format(
      new Date(TRASHED_AT),
    );
    expect(within(trash).getByText(deleted)).toBeTruthy();
    expect(within(trash).getByText("30 days")).toBeTruthy();
  });

  it("restores an item and says where it went", async () => {
    seedFolder("Ember & Oak");
    seedFile("Ember & Oak/Plan.grapple.json", fixtureText());
    seedTrashed("Ember & Oak/Plan.grapple.json", "Plan.grapple.json.1-1");

    renderApp();
    await openTrash();
    fireEvent.click(await screen.findByRole("button", { name: /Restore Plan/ }));

    expect(await screen.findByText('Restored "Plan" to Ember & Oak.')).toBeTruthy();
    expect(await screen.findByText("The Trash is empty.")).toBeTruthy();
    expect(nodes.has("Ember & Oak/Plan.grapple.json")).toBe(true);
    expect(vi.mocked(libraryTrashRestore)).toHaveBeenCalledWith("Plan.grapple.json.1-1");
  });

  it("asks before deleting forever, then deletes", async () => {
    seedFile("Plan.grapple.json", fixtureText());
    seedTrashed("Plan.grapple.json", "Plan.grapple.json.1-1");

    renderApp();
    await openTrash();
    fireEvent.click(await screen.findByRole("button", { name: /Delete forever Plan/ }));

    const dialog = screen.getByRole("alertdialog");
    expect(within(dialog).getByText('Delete "Plan" forever?')).toBeTruthy();
    expect(within(dialog).getByText("This can't be undone.")).toBeTruthy();

    fireEvent.click(within(dialog).getByRole("button", { name: "Delete forever" }));

    expect(await screen.findByText("The Trash is empty.")).toBeTruthy();
    expect(vi.mocked(libraryTrashDelete)).toHaveBeenCalledWith("Plan.grapple.json.1-1");
  });

  it("deletes nothing on Cancel", async () => {
    seedFile("Plan.grapple.json", fixtureText());
    seedTrashed("Plan.grapple.json", "Plan.grapple.json.1-1");

    renderApp();
    await openTrash();
    fireEvent.click(await screen.findByRole("button", { name: /Delete forever Plan/ }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Cancel" }));

    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(vi.mocked(libraryTrashDelete)).not.toHaveBeenCalled();
    expect(screen.getByText("Plan")).toBeTruthy();
  });

  it("cancels the dialog on Esc", async () => {
    seedFile("Plan.grapple.json", fixtureText());
    seedTrashed("Plan.grapple.json", "Plan.grapple.json.1-1");

    renderApp();
    await openTrash();
    fireEvent.click(await screen.findByRole("button", { name: /Delete forever Plan/ }));
    fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" });

    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(vi.mocked(libraryTrashDelete)).not.toHaveBeenCalled();
  });

  it("asks before emptying the Trash, then empties it", async () => {
    seedFile("One.grapple.json", fixtureText());
    seedFile("Two.grapple.json", fixtureText());
    seedTrashed("One.grapple.json", "One.grapple.json.1-1");
    seedTrashed("Two.grapple.json", "Two.grapple.json.1-2");

    renderApp();
    await openTrash();
    fireEvent.click(await screen.findByRole("button", { name: "Empty Trash…" }));

    const dialog = screen.getByRole("alertdialog");
    expect(within(dialog).getByText("Empty the Trash?")).toBeTruthy();
    expect(within(dialog).getByText("2 items will be deleted forever.")).toBeTruthy();

    fireEvent.click(within(dialog).getByRole("button", { name: "Delete forever" }));

    expect(await screen.findByText("The Trash is empty.")).toBeTruthy();
    expect(vi.mocked(libraryTrashEmpty)).toHaveBeenCalled();
  });

  it("shows the empty state", async () => {
    renderApp();
    await openTrash();
    expect(await screen.findByText("The Trash is empty.")).toBeTruthy();
  });

  it("restores several selected items together", async () => {
    seedFile("One.grapple.json", fixtureText());
    seedFile("Two.grapple.json", fixtureText());
    seedTrashed("One.grapple.json", "One.grapple.json.1-1");
    seedTrashed("Two.grapple.json", "Two.grapple.json.1-2");

    renderApp();
    await openTrash();
    const oneRow = document.querySelector('[data-trash="One.grapple.json.1-1"]') as HTMLElement;
    const twoRow = document.querySelector('[data-trash="Two.grapple.json.1-2"]') as HTMLElement;
    fireEvent.click(within(oneRow).getByText("One"));
    fireEvent.click(within(twoRow).getByText("Two"), { metaKey: true });
    fireEvent.contextMenu(within(twoRow).getByText("Two"), { clientX: 20, clientY: 20 });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Restore" }));

    await waitFor(() => expect(nodes.has("One.grapple.json")).toBe(true));
    expect(nodes.has("Two.grapple.json")).toBe(true);
    expect(vi.mocked(libraryTrashRestore)).toHaveBeenCalledTimes(2);
  });
});

describe("stage 13: the Trash on the dock", () => {
  function desktopEl(): HTMLElement {
    return screen.getByTestId("files-home");
  }

  function giveDockRect(dock: HTMLElement): void {
    vi.spyOn(dock, "getBoundingClientRect").mockReturnValue({
      left: 100,
      top: 500,
      right: 140,
      bottom: 528,
      width: 40,
      height: 28,
      x: 100,
      y: 500,
      toJSON: () => ({}),
    } as DOMRect);
  }

  it("has no Trash tile on the desktop", async () => {
    renderApp();
    await screen.findByText("Pin a folder or chat to the desktop.");
    expect(screen.queryByTestId("trash-tile")).toBeNull();
    expect(document.querySelector('[data-path=".trash"]')).toBeNull();
  });

  it("shows the Trash in the toolbar in every folder and in both views", async () => {
    seedFolder("Project");
    renderApp();
    const toolbar = () => screen.getByRole("toolbar", { name: "Home tools" });
    expect(await within(toolbar()).findByRole("button", { name: /^Trash/ })).toBeTruthy();

    await openFolder("Project");
    expect(within(toolbar()).getByRole("button", { name: /^Trash/ })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "List view" }));
    expect(within(toolbar()).getByRole("button", { name: /^Trash/ })).toBeTruthy();

    fireEvent.click(within(toolbar()).getByRole("button", { name: /^Trash/ }));
    expect(await screen.findByText("The Trash is empty.")).toBeTruthy();
    expect(within(toolbar()).getByRole("button", { name: /^Trash/ })).toBeTruthy();
  });

  it("shows the count on the toolbar Trash", async () => {
    seedFolder("Project");
    renderApp();
    const home = await screen.findByTestId("home-view");
    expect(home.querySelector(".rd-tool-count")).toBeNull();

    const pin = await screen.findByRole("button", { name: "Project" });
    fireEvent.contextMenu(pin, { clientX: 40, clientY: 40 });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Move to Trash…" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Move to Trash" }));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    await waitFor(() => expect(home.querySelector(".rd-tool-count")?.textContent).toBe("1"));
  });

  it("trashes a pin dropped on it, and Undo restores it", async () => {
    seedFile("Plan.grapple.json", fixtureText());
    renderApp();
    const plan = await screen.findByRole("button", { name: "Plan" });
    const dock = await screen.findByRole("button", { name: /^Trash/ });
    giveDockRect(dock);

    await act(async () => {
      fireEvent.pointerDown(plan, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
      fireEvent.pointerMove(desktopEl(), { clientX: 120, clientY: 510, pointerId: 1 });
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(dock.classList.contains("is-trash-drop")).toBe(true);

    await act(async () => {
      fireEvent.pointerUp(desktopEl(), { clientX: 120, clientY: 510, pointerId: 1 });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    await waitFor(() => expect(vi.mocked(libraryTrash)).toHaveBeenCalledWith("Plan.grapple.json"));
    expect(await screen.findByText("Moved 1 item to Trash.")).toBeTruthy();
    expect(nodes.has("Plan.grapple.json")).toBe(false);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Undo" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(nodes.has("Plan.grapple.json")).toBe(true);
  });

  it("offers Open and Empty Trash… from its menu", async () => {
    renderApp();
    const dock = await screen.findByRole("button", { name: /^Trash/ });
    fireEvent.contextMenu(dock, { clientX: 20, clientY: 20 });

    const menu = screen.getByRole("menu", { name: "Trash menu" });
    const labels = [...menu.querySelectorAll("button")].map((button) => button.textContent ?? "");
    expect(labels).toEqual(["Open", "Empty Trash…"]);

    fireEvent.click(screen.getByRole("menuitem", { name: "Open" }));
    expect(await screen.findByText("The Trash is empty.")).toBeTruthy();
  });
});

describe("stage 13: automatic purge", () => {
  it("runs on mount with the 30-day retention", async () => {
    renderApp();
    await flush();
    expect(vi.mocked(libraryTrashPurge)).toHaveBeenCalledWith(30);
  });

  it("clears the interval on unmount", async () => {
    const set = vi.spyOn(window, "setInterval");
    const view = renderApp();
    await flush();
    const id = set.mock.results[0]?.value;
    const clear = vi.spyOn(window, "clearInterval");

    view.unmount();

    expect(clear).toHaveBeenCalledWith(id);
    set.mockRestore();
    clear.mockRestore();
  });

  it("shows one plain line in the Trash when a purge fails", async () => {
    vi.mocked(libraryTrashPurge).mockRejectedValue({ kind: "internal", message: "no disk" });
    renderApp();
    await flush();
    fireEvent.click(await screen.findByRole("button", { name: /^Trash/ }));

    expect(
      await screen.findByText("Couldn't clear old items from the Trash."),
    ).toBeTruthy();
  });
});

describe("stage 13 fix round: the undo bar", () => {
  it("sits above the Files dock, with the gap in one token", () => {
    const css = readFileSync(`${process.cwd()}/src/ui/styles/readout.css`, "utf8");
    const tokens = readFileSync(`${process.cwd()}/src/ui/styles/tokens.css`, "utf8");
    const rule = /\.t-files \.undo-bar\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";

    expect(rule).toContain(
      "calc(var(--dock-bottom) + var(--dock-height) + var(--undo-gap))",
    );

    function px(name: string): number {
      const found = new RegExp(`${name}:\\s*([\\d.]+)px`).exec(tokens)?.[1];
      return Number.parseFloat(found ?? "NaN");
    }

    const dockBottom = px("--dock-bottom");
    expect(Number.isFinite(dockBottom)).toBe(true);
    expect(dockBottom + px("--dock-height") + px("--undo-gap")).toBeGreaterThan(dockBottom);
  });
});

describe("stage 14: Space and middle-button panning", () => {
  function desktop(): HTMLElement {
    return screen.getByTestId("files-home");
  }

  function canvas(): HTMLElement {
    return document.querySelector(".t-canvas") as HTMLElement;
  }

  function zoomSteps(times: number): void {
    for (let step = 0; step < times; step += 1) {
      fireEvent.keyDown(desktop(), { key: "=", metaKey: true });
    }
  }

  async function drag(
    button: number,
    from: { x: number; y: number },
    to: { x: number; y: number },
  ): Promise<void> {
    await act(async () => {
      fireEvent.pointerDown(desktop(), {
        button,
        clientX: from.x,
        clientY: from.y,
        pointerId: 1,
      });
      fireEvent.pointerMove(desktop(), { clientX: to.x, clientY: to.y, pointerId: 1 });
      fireEvent.pointerUp(desktop(), { clientX: to.x, clientY: to.y, pointerId: 1 });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  it("pans with Space+drag by the pointer delta divided by the zoom", async () => {
    renderApp();
    await screen.findByText("Pin a folder or chat to the desktop.");
    zoomSteps(3);
    expect(screen.getByTestId("zoom-readout").textContent).toBe("200%");

    fireEvent.keyDown(window, { code: "Space", key: " " });
    await drag(0, { x: 100, y: 100 }, { x: 300, y: 200 });
    fireEvent.keyUp(window, { code: "Space", key: " " });

    // 200 screen px at 2x is 100 canvas units; the layer draws that at 200 px.
    expect(canvas().style.transform).toBe("translate(-200px, -100px) scale(2)");
    expect(document.querySelector(".selection-rect")).toBeNull();
  });

  it("pans with the middle button and draws no selection rectangle", async () => {
    desktopViewport = { x: -400, y: -300, zoom: 1 };
    renderApp();
    await screen.findByText("Pin a folder or chat to the desktop.");

    await drag(1, { x: 100, y: 100 }, { x: 200, y: 150 });

    expect(canvas().style.transform).toBe("translate(300px, 250px) scale(1)");
    expect(document.querySelector(".selection-rect")).toBeNull();
  });
});

describe("stage 14: the pixel pack on the desktop", () => {
  function layoutWith(colors: Record<string, string>): void {
    layoutText = JSON.stringify({
      version: 1,
      folders: { "": { view: "desktop", positions: {}, colors } },
    });
  }

  function folderTile(name: string): HTMLElement {
    return screen.getByRole("button", { name });
  }

  it("draws a folder, a folder with about.md, a chat and about.md as their sprites", async () => {
    seedFolder("Plain");
    seedFolder("WithNotes");
    seedFile("WithNotes/about.md", "# WithNotes\nNotes.");
    seedFile("Plan.grapple.json", fixtureText());
    seedFile("about.md", "# Root");

    renderApp();
    await screen.findByRole("button", { name: "Plain" });

    expect(folderTile("Plain").querySelector('[data-sprite="deskFolderClosed"]')).toBeTruthy();
    expect(
      folderTile("WithNotes").querySelector('[data-sprite="deskFolderAbout"]'),
    ).toBeTruthy();
    expect(folderTile("Plan").querySelector('[data-sprite="deskChatFile"]')).toBeTruthy();
    expect(folderTile("about.md").querySelector('[data-sprite="deskAboutMd"]')).toBeTruthy();
    expect(folderTile("Plain").querySelector("svg")?.getAttribute("width")).toBe("64");
  });

  it("opens the folder art while it is a drop target", async () => {
    seedFolder("Notes");
    seedFolder("Project");

    renderApp();
    const project = await screen.findByRole("button", { name: "Project" });
    const notes = screen.getByRole("button", { name: "Notes" });

    await act(async () => {
      fireEvent.pointerDown(project, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
      fireEvent.pointerMove(notes, { clientX: 60, clientY: 60, pointerId: 1 });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(notes.querySelector('[data-sprite="deskFolderOpen"]')).toBeTruthy();

    await act(async () => {
      fireEvent.pointerUp(notes, { clientX: 60, clientY: 60, pointerId: 1 });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  });

  it("gives a coloured folder its own accent", async () => {
    seedFolder("Project");
    layoutWith({ Project: "green" });

    renderApp();
    const tile = await screen.findByRole("button", { name: "Project" });

    expect(tile.getAttribute("data-folder-color")).toBe("green");
    expect(tile.style.getPropertyValue("--px-accent")).toBe("var(--px-folder-green)");
  });

  it("keeps the colour through a rename", async () => {
    seedFolder("Project");
    layoutWith({ Project: "green" });

    renderApp();
    const tile = await screen.findByRole("button", { name: "Project" });
    fireEvent.click(tile);
    fireEvent.keyDown(screen.getByTestId("files-home"), { key: "Enter" });
    const input = screen.getByRole("textbox", { name: "Name" });
    fireEvent.change(input, { target: { value: "Renamed" } });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(nodes.has("Renamed")).toBe(true);
    await waitFor(() => expect(layoutText).toContain('"Renamed": "green"'));
    expect((await screen.findByRole("button", { name: "Renamed" })).getAttribute("data-folder-color")).toBe(
      "green",
    );
  });

  it("keeps the colour when the folder moves into another folder", async () => {
    seedFolder("Notes");
    seedFolder("Project");
    layoutWith({ Project: "violet" });

    renderApp();
    const project = await findFileRow("Project/");
    const notes = await findFileRow("Notes/");
    await act(async () => {
      fireEvent.pointerDown(project, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
      fireEvent.pointerMove(notes, { clientX: 60, clientY: 60, pointerId: 1 });
      fireEvent.pointerUp(notes, { clientX: 60, clientY: 60, pointerId: 1 });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    await waitFor(() => expect(nodes.has("Notes/Project")).toBe(true));
    const saved = JSON.parse(layoutText) as {
      folders: Record<string, { colors?: Record<string, string> }>;
    };
    expect(saved.folders[""]?.colors?.Project).toBeUndefined();
    expect(saved.folders.Notes?.colors?.["Notes/Project"]).toBe("violet");
  });

  it("keeps the colour through a trash and a restore, without bringing the pin back", async () => {
    seedFolder("Project");
    layoutWith({ Project: "amber" });

    renderApp();
    fireEvent.contextMenu(await findFileRow("Project/"), { clientX: 40, clientY: 40 });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Move to Trash" }));
    expect(await screen.findByText("Moved 1 item to Trash.")).toBeTruthy();

    fireEvent.click(await screen.findByRole("button", { name: /^Trash/ }));
    fireEvent.click(await screen.findByRole("button", { name: /Restore Project/ }));

    expect(await screen.findByText('Restored "Project" to Grapple.')).toBeTruthy();
    expect(within(screen.getByTestId("home-view")).queryByRole("button", { name: "Project" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Library" }));
    const row = await findFileRow("Project/");
    expect(row.querySelector("[data-folder-color]")?.getAttribute("data-folder-color")).toBe("amber");
    const saved = JSON.parse(layoutText) as {
      folders: Record<string, { colors?: Record<string, string> }>;
    };
    expect(saved.folders[""]?.colors?.Project).toBe("amber");
  });
});

describe("stage 14 review: backgrounds and open projects", () => {
  it("paints one background: the desktop covers the template grid", async () => {
    hydratePrefs({ "grapple.wallpaper": "topo" });
    renderApp();
    const desktop = await screen.findByTestId("files-home");

    const css = readFileSync(`${process.cwd()}/src/ui/styles/readout.css`, "utf8");
    const rule = /\.rd-desk \.t-desktop\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(rule).toContain("background-color: var(--surface)");
    expect(desktop.style.backgroundImage).toBe("none");
    expect(document.querySelector(".t-wallpaper")).toBeTruthy();
    window.localStorage.clear();
  });

  it("shows the open folder art while its folder is in the file viewer, and closes it again", async () => {
    seedFolder("Project");
    renderApp();

    const tile = await screen.findByRole("button", { name: "Project" });
    fireEvent.doubleClick(tile);
    await waitFor(() =>
      expect(tile.querySelector('[data-sprite="deskFolderOpen"]')).toBeTruthy(),
    );

    fireEvent.click(screen.getByRole("button", { name: "Library" }));
    await waitFor(() =>
      expect(tile.querySelector('[data-sprite="deskFolderClosed"]')).toBeTruthy(),
    );
  });
});

describe("stage 43 fix round: a pinned folder stays open while inside it", () => {
  it("shows a pinned folder open at its own folder, in a subfolder and in a sub-subfolder", async () => {
    seedFolder("Thesis");
    seedFolder("Thesis/Chapter");
    seedFolder("Thesis/Chapter/Sub");
    renderApp();

    const tile = await screen.findByRole("button", { name: "Thesis" });
    fireEvent.doubleClick(tile);
    await waitFor(() => expect(tile.querySelector('[data-sprite="deskFolderOpen"]')).toBeTruthy());

    await openFolder("Chapter");
    await waitFor(() => expect(tile.querySelector('[data-sprite="deskFolderOpen"]')).toBeTruthy());

    await openFolder("Sub");
    await waitFor(() => expect(tile.querySelector('[data-sprite="deskFolderOpen"]')).toBeTruthy());
  });

  it("shows a pinned folder closed in a prefix-sharing sibling and in the trash", async () => {
    seedFolder("Thesis");
    seedFolder("Thesis notes");
    renderApp();

    const tile = await screen.findByRole("button", { name: "Thesis" });
    await openFolder("Thesis notes");
    await waitFor(() => expect(tile.querySelector('[data-sprite="deskFolderClosed"]')).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "Library" }));
    fireEvent.doubleClick(tile);
    await waitFor(() => expect(tile.querySelector('[data-sprite="deskFolderOpen"]')).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: /^Trash/ }));
    await waitFor(() => expect(tile.querySelector('[data-sprite="deskFolderClosed"]')).toBeTruthy());
  });
});

describe("stage 14 review: the second icon set in the dock", () => {
  it("uses icon buttons with accessible names and tooltips", async () => {
    renderApp();
    const dock = await screen.findByRole("toolbar", { name: "Home tools" });

    for (const [name, icon, title] of [
      ["New chat", "new-chat-16", "New chat ⌘N"],
      ["New folder", "new-folder-16", "New folder"],
      ["Icon view", "view-desktop-16", "Icon view"],
      ["List view", "view-list-16", "List view"],
      ["Trash", "trash-full-16", "Trash"],
    ] as const) {
      const button = within(dock).getByRole("button", { name });
      expect(button.getAttribute("title")).toBe(title);
      expect(button.querySelector(`[data-icon="${icon}"]`)).toBeTruthy();
    }
  });

  it("draws the v2 trash-full icon, and counts what the Trash holds", async () => {
    seedFile("Plan.grapple.json", fixtureText());
    seedTrashed("Plan.grapple.json", "Plan.grapple.json.1-1");

    renderApp();
    const full = await screen.findByRole("button", { name: /^Trash, 1 item/ });
    const art = full.querySelector('[data-icon="trash-full-16"]') as SVGSVGElement;
    expect(art).toBeTruthy();
    expect([...art.querySelectorAll("rect")].length).toBeGreaterThan(0);
    expect(screen.getByTestId("home-view").querySelector(".rd-tool-count")?.textContent).toBe("1");

    fireEvent.click(full);
    fireEvent.click(await screen.findByRole("button", { name: /Restore Plan/ }));
    fireEvent.click(screen.getByRole("button", { name: "Library" }));

    const empty = await screen.findByRole("button", { name: "Trash" });
    await waitFor(() =>
      expect(screen.getByTestId("home-view").querySelector(".rd-tool-count")).toBeNull(),
    );
    expect(empty.querySelector('[data-icon="trash-full-16"]')).toBeTruthy();
  });
});

describe("stage 15: deeper zoom, calm labels and fit", () => {
  function desktopEl(): HTMLElement {
    return screen.getByTestId("files-home");
  }

  function readout(): string | null {
    return screen.getByTestId("zoom-readout").textContent;
  }

  function giveSize(width: number, height: number): void {
    const surface = screen.getByTestId("files-surface");
    Object.defineProperty(surface, "clientWidth", { value: width, configurable: true });
    Object.defineProperty(surface, "clientHeight", { value: height, configurable: true });
  }

  function seedLayout(extra: Record<string, unknown>): void {
    layoutText = JSON.stringify({
      version: 1,
      folders: { "": { view: "desktop", positions: {}, ...extra } },
    });
    if (Array.isArray(extra.positions) === false && extra.positions && typeof extra.positions === "object") {
      desktopPins = Object.entries(extra.positions as Record<string, [number, number]>).map(
        ([path, [x, y]]) => ({ path, x, y }),
      );
    }
    if (Array.isArray(extra.boxes)) desktopBoxes = extra.boxes as Array<Record<string, unknown>>;
    if (extra.viewport && typeof extra.viewport === "object") {
      desktopViewport = extra.viewport as Record<string, number>;
    }
  }

  it("zooms out to the window's floor from the dock, which reads 100%", async () => {
    renderApp();
    giveSize(800, 600);
    await screen.findByText("Pin a folder or chat to the desktop.");

    for (let step = 0; step < 12; step += 1) {
      fireEvent.click(screen.getByRole("button", { name: "Zoom out" }));
    }

    expect(document.querySelector(".t-canvas")?.getAttribute("style")).toContain("scale(0.5)");
    expect(readout()).toBe("100%");
  });

  it("stops zooming out at the window's floor for a 1600 × 1000 window and cannot pan past its edge", async () => {
    renderApp();
    giveSize(1600, 1000);
    await screen.findByText("Pin a folder or chat to the desktop.");

    for (let step = 0; step < 12; step += 1) {
      fireEvent.click(screen.getByRole("button", { name: "Zoom out" }));
    }
    expect(readout()).toBe("100%");

    const before = desktopEl().style.transform;
    await act(async () => {
      desktopEl().dispatchEvent(
        new WheelEvent("wheel", {
          bubbles: true,
          cancelable: true,
          deltaX: 99999,
          deltaY: 99999,
        }),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(desktopEl().style.transform).toBe(before);
  });

  it("shows tile and box labels at the 40% zoom floor (rule 43)", async () => {
    seedFolder("Project");
    seedLayout({
      positions: { Project: [0, 0] },
      viewport: { x: 0, y: 0, zoom: 0.3 },
      boxes: [{ id: "a", name: "Group", x: 400, y: 400, w: 320, h: 200 }],
    });

    renderApp();
    giveSize(800, 600);
    const tile = await screen.findByRole("button", { name: "Project" });
    await waitFor(() => expect(tile.querySelector(".name")?.textContent).toBe("Project"));
    expect(tile.querySelector(".sub")).toBeTruthy();
    expect(document.querySelector('[data-box="a"] .t-box-name')?.textContent).toBe("Group");
    expect(desktopEl().style.backgroundSize).toBe("12.8px 12.8px");
  });

  it("fits spread-out items to the window's floor, which reads 100%", async () => {
    seedFolder("One");
    seedFolder("Two");
    seedLayout({ positions: { One: [0, 0], Two: [5000, 3000] } });

    renderApp();
    giveSize(800, 600);
    await screen.findByRole("button", { name: "Two" });
    fireEvent.click(screen.getByRole("button", { name: "Zoom to fit" }));

    expect(document.querySelector(".t-canvas")?.getAttribute("style")).toContain("scale(0.5)");
    expect(readout()).toBe("100%");
  });
});
