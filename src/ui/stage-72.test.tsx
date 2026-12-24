// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import App from "./App";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import type { LinkedFolder } from "../core/links";
import { getAppInfo } from "../ipc/app";
import { deleteKey, keyStatus } from "../ipc/keys";
import { cancelSend } from "../ipc/send";
import { attachmentPick } from "../ipc/attachments";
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
  memoryRead,
  memoryWrite,
  profilesRead,
  profilesWrite,
  settingsRead,
  settingsWrite,
  undoGet,
  undoPut,
} from "../ipc/library";
import {
  linkList,
  linkPath,
  linkPickFolder,
  linkRead,
  linkReadBytes,
  linkRelink,
  linkSetMode,
  linkShowInFinder,
  linkSize,
  linkUnlink,
  projectLinks,
} from "../ipc/links";
import { toolSearch } from "../ipc/search";
import { clearChatFactsCache } from "./files/chat-facts";
import { MemoryLibrary, makeChatText } from "./test-utils/memory-library";
import { resetPrefsForTests } from "./prefs";
import { TEST_LAST_MODEL } from "./test-utils/fake-anthropic";

vi.mock("../ipc/app", () => ({ getAppInfo: vi.fn() }));
vi.mock("../ipc/keys", () => ({ keyStatus: vi.fn(), saveKey: vi.fn(), deleteKey: vi.fn() }));
vi.mock("../ipc/send", () => ({ send: vi.fn(), cancelSend: vi.fn() }));
vi.mock("../ipc/attachments", () => ({
  attachmentPick: vi.fn(),
  attachmentPut: vi.fn(),
  attachmentPutPath: vi.fn(),
  attachmentGet: vi.fn(),
}));
vi.mock("../ipc/ollama", () => ({
  ollamaShow: vi.fn().mockResolvedValue({ capabilities: [], thinkLevels: [], thinkDefault: null }),
  ollamaModels: vi.fn().mockResolvedValue([]),
  invalidateOllamaModels: vi.fn(),
  openOllamaKeys: vi.fn(),
}));
vi.mock("./model-picker/ModelPicker", () => ({
  default: () => <button type="button">model</button>,
}));
vi.mock("../ipc/library", () => ({
  libraryRoot: vi.fn(),
  libraryList: vi.fn(),
  libraryRead: vi.fn(),
  libraryReadBytes: vi.fn(),
  librarySize: vi.fn(),
  libraryWrite: vi.fn(),
  libraryPutBytes: vi.fn(),
  toolWrite: vi.fn(),
  libraryCreateFolder: vi.fn(),
  libraryImportScan: vi.fn(),
  libraryImportCopy: vi.fn(),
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
  memoryRead: vi.fn(),
  memoryWrite: vi.fn(),
  undoPut: vi.fn(),
  undoGet: vi.fn(),
}));
vi.mock("../ipc/links", () => ({
  projectLinks: vi.fn(),
  linkPath: vi.fn(),
  linkPickFolder: vi.fn(),
  linkRelink: vi.fn(),
  linkUnlink: vi.fn(),
  linkSetMode: vi.fn(),
  linkShowInFinder: vi.fn(),
  linkList: vi.fn(),
  linkRead: vi.fn(),
  linkSize: vi.fn(),
  linkReadBytes: vi.fn(),
  linkWrite: vi.fn(),
  linkPutBytes: vi.fn(),
  linkTrash: vi.fn(),
}));
vi.mock("../ipc/search", () => ({ toolSearch: vi.fn() }));

const NOW = "2026-12-21T10:00:00.000Z";
let mem: MemoryLibrary;
let links: LinkedFolder[];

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

async function tick(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function homeRow(name: string): Promise<HTMLElement> {
  return waitFor(() => {
    const home = screen.getByTestId("home-view");
    const found = [...home.querySelectorAll<HTMLElement>(".rd-frow")].find((row) =>
      ["", "/"].some(
        (suffix) =>
          row.querySelector(".rd-frow-name > span:last-child")?.textContent === `${name}${suffix}`,
      ),
    );
    if (!found) throw new Error(`No row ${name}`);
    return found;
  });
}

async function openProjectChat(): Promise<HTMLElement> {
  renderApp();
  await screen.findByTestId("home-view");
  await act(async () => {
    fireEvent.doubleClick(await homeRow("Project"));
    await tick();
  });
  await act(async () => {
    fireEvent.doubleClick(await homeRow("Chat"));
    await tick();
  });
  return waitFor(() => {
    const workspace = [...screen.getAllByTestId("workspace")].find(
      (panel) => panel.closest(".tab-panel")?.hasAttribute("hidden") === false,
    );
    if (!workspace) throw new Error("No active workspace");
    return workspace;
  });
}

function workspaceRow(name: string): HTMLElement {
  const row = document.querySelector<HTMLElement>(
    `.tab-panel:not([hidden]) .rd-linked [data-link="${name}"]`,
  );
  if (!row) throw new Error(`Missing linked row ${name}`);
  return row;
}

beforeEach(() => {
  resetPrefsForTests();
  window.localStorage.clear();
  window.localStorage.setItem("grapple.chatNaming.v1", "off");
  window.localStorage.setItem("grapple.lastModel.v1", TEST_LAST_MODEL);
  clearChatFactsCache();
  mem = new MemoryLibrary();
  mem.seedFolder("Chats");
  mem.seedFolder("Project");
  mem.seedFile("Project/Chat.grapple.json", makeChatText("Chat"));
  mem.desktopText = JSON.stringify({
    version: 1,
    pins: [{ path: "Project", x: 60, y: 60 }],
    boxes: [],
  });
  links = [
    { name: "Survey data", mode: "read", exists: true },
    { name: "Notes", mode: "edit", exists: true },
  ];
  vi.mocked(getAppInfo).mockResolvedValue({ name: "Grapple", version: "0.1.0" });
  vi.mocked(keyStatus).mockResolvedValue(true);
  vi.mocked(deleteKey).mockResolvedValue(undefined);
  vi.mocked(cancelSend).mockResolvedValue(undefined);
  vi.mocked(attachmentPick).mockResolvedValue({ files: [], errors: [] });
  vi.mocked(libraryRoot).mockResolvedValue("/Users/test/Documents/Grapple");
  vi.mocked(libraryList).mockImplementation(async (dir) => mem.listEntries(dir));
  vi.mocked(libraryRead).mockImplementation(async (path) => mem.read(path));
  vi.mocked(libraryReadBytes).mockResolvedValue(new ArrayBuffer(0));
  vi.mocked(librarySize).mockResolvedValue(0);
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
  vi.mocked(memoryRead).mockResolvedValue("");
  vi.mocked(memoryWrite).mockResolvedValue(undefined);
  vi.mocked(undoPut).mockResolvedValue(undefined);
  vi.mocked(undoGet).mockResolvedValue("");
  vi.mocked(profilesRead).mockResolvedValue("");
  vi.mocked(profilesWrite).mockResolvedValue(undefined);
  vi.mocked(settingsRead).mockResolvedValue("");
  vi.mocked(settingsWrite).mockResolvedValue(undefined);
  vi.mocked(toolSearch).mockResolvedValue({ hits: [], stopped: false });

  vi.mocked(projectLinks).mockImplementation(async () => links.map((link) => ({ ...link })));
  vi.mocked(linkPath).mockImplementation(async (_project, name) =>
    name === "Survey data" ? "/Users/test/Survey data" : `/Users/test/${name}`,
  );
  vi.mocked(linkSetMode).mockImplementation(async (_project, name, mode) => {
    links = links.map((link) => (link.name === name ? { ...link, mode } : link));
  });
  vi.mocked(linkUnlink).mockImplementation(async (_project, name) => {
    links = links.filter((link) => link.name !== name);
  });
  vi.mocked(linkRelink).mockImplementation(async (_project, name) => {
    links = links.map((link) =>
      link.name === name ? { ...link, exists: true, mode: "read" } : link,
    );
    return links.find((link) => link.name === name) ?? null;
  });
  vi.mocked(linkPickFolder).mockResolvedValue({ name: "Survey data", mode: "read", exists: true });
  vi.mocked(linkShowInFinder).mockResolvedValue(undefined);
  vi.mocked(linkList).mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("stage 72: the Linked section", () => {
  it("renders the section from the project's links", async () => {
    const workspace = await openProjectChat();
    const section = await waitFor(() => {
      const found = workspace.querySelector<HTMLElement>(".rd-linked");
      if (!found) throw new Error("Linked section not shown");
      return found;
    });
    expect(within(section).getByText("Linked")).toBeTruthy();
    const rows = section.querySelectorAll<HTMLElement>(".rd-linked-row");
    expect(rows).toHaveLength(2);
    expect(rows[0]?.querySelector(".rd-row-name")?.textContent).toBe("Survey data");
    expect(rows[0]?.querySelector(".rd-link-note")?.textContent).toBe("Read only");
    expect(rows[0]?.querySelector(".rd-link-note")?.getAttribute("data-mode")).toBe("read");
    expect(rows[1]?.querySelector(".rd-row-name")?.textContent).toBe("Notes");
    expect(rows[1]?.querySelector(".rd-link-note")?.textContent).toBe("Can edit");
    expect(section.querySelector(".rd-link-add")?.textContent).toContain("Link a folder…");
    expect(rows[0]?.querySelector(".rd-link-mark svg")?.getAttribute("viewBox")).toBe("0 0 10 10");
  });

  it("shows the project menu's Link a folder… entry when there are no links", async () => {
    links = [];
    const workspace = await openProjectChat();
    await waitFor(() => expect(workspace.querySelector(".rd-linked")).toBeNull());
    const dir = workspace.querySelector(".rd-dir") as HTMLElement;
    fireEvent.contextMenu(dir, { clientX: 30, clientY: 300 });
    expect(screen.getByRole("menuitem", { name: "Link a folder…" })).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: "Link a folder…" }));
    await waitFor(() => expect(vi.mocked(linkPickFolder)).toHaveBeenCalledWith("Project"));
  });

  it("checks the current mode in the row menu and shows the full path", async () => {
    const workspace = await openProjectChat();
    await waitFor(() => expect(workspace.querySelector(".rd-linked")).toBeTruthy());
    const row = workspaceRow("Survey data");
    fireEvent.contextMenu(row, { clientX: 40, clientY: 40 });
    const menu = await screen.findByRole("menu", { name: "Linked folder menu" });
    expect(menu.querySelector(".rd-menu-note")?.textContent).toBe("/Users/test/Survey data");
    const readOnly = within(menu).getByRole("menuitem", { name: /Read only/ });
    const allowEdits = within(menu).getByRole("menuitem", { name: /Allow edits/ });
    expect(readOnly.querySelector(".rd-menu-check")).toBeTruthy();
    expect(allowEdits.querySelector(".rd-menu-check")).toBeNull();
    expect(within(menu).getByRole("menuitem", { name: "Show in Finder" })).toBeTruthy();
    expect(within(menu).getByRole("menuitem", { name: "Unlink" })).toBeTruthy();
  });

  it("asks once before allowing edits and changes the mode on confirm", async () => {
    const workspace = await openProjectChat();
    await waitFor(() => expect(workspace.querySelector(".rd-linked")).toBeTruthy());
    fireEvent.contextMenu(workspaceRow("Survey data"), { clientX: 40, clientY: 40 });
    fireEvent.click(await screen.findByRole("menuitem", { name: /Allow edits/ }));
    expect(
      await screen.findByText(
        "Let the agent change files in Survey data? Each change still asks you first.",
      ),
    ).toBeTruthy();
    expect(vi.mocked(linkSetMode)).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByText(/Let the agent change files/)).toBeNull());
    expect(vi.mocked(linkSetMode)).not.toHaveBeenCalled();

    fireEvent.contextMenu(workspaceRow("Survey data"), { clientX: 40, clientY: 40 });
    fireEvent.click(await screen.findByRole("menuitem", { name: /Allow edits/ }));
    await screen.findByText(/Let the agent change files in Survey data/);
    fireEvent.click(screen.getByRole("button", { name: "Allow edits" }));
    await waitFor(() =>
      expect(vi.mocked(linkSetMode)).toHaveBeenCalledWith("Project", "Survey data", "edit"),
    );
    await waitFor(() =>
      expect(workspaceRow("Survey data").querySelector(".rd-link-note")?.textContent).toBe(
        "Can edit",
      ),
    );
  });

  it("asks before unlinking and leaves the files alone", async () => {
    links = [{ name: "Survey data", mode: "read", exists: true }];
    const workspace = await openProjectChat();
    await waitFor(() => expect(workspace.querySelector(".rd-linked")).toBeTruthy());
    fireEvent.contextMenu(workspaceRow("Survey data"), { clientX: 40, clientY: 40 });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Unlink" }));
    expect(
      await screen.findByText("Unlink Survey data? The folder and its files stay where they are."),
    ).toBeTruthy();
    expect(vi.mocked(linkUnlink)).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(vi.mocked(linkUnlink)).not.toHaveBeenCalled();

    fireEvent.contextMenu(workspaceRow("Survey data"), { clientX: 40, clientY: 40 });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Unlink" }));
    await screen.findByText(/Unlink Survey data\?/);
    fireEvent.click(screen.getByRole("button", { name: "Unlink" }));
    await waitFor(() => expect(vi.mocked(linkUnlink)).toHaveBeenCalledWith("Project", "Survey data"));
    await waitFor(() => expect(workspace.querySelector(".rd-linked")).toBeNull());
  });

  it("opens a read-only linked file list in the right pane and opens a file in the viewer", async () => {
    links = [{ name: "Survey data", mode: "read", exists: true }];
    vi.mocked(linkList).mockResolvedValue([
      { name: "Notes", kind: "folder", modified: 0 },
      { name: "data.md", kind: "other", modified: 0 },
    ]);
    vi.mocked(linkSize).mockResolvedValue(6);
    vi.mocked(linkRead).mockResolvedValue("# Data");
    vi.mocked(linkReadBytes).mockResolvedValue(new ArrayBuffer(0));
    const workspace = await openProjectChat();
    await waitFor(() => expect(workspace.querySelector(".rd-linked")).toBeTruthy());
    fireEvent.click(workspaceRow("Survey data"));
    const list = await waitFor(() => {
      const found = workspace.querySelector<HTMLElement>(".rd-right .rd-files");
      if (!found) throw new Error("Linked file list not shown");
      return found;
    });
    expect(vi.mocked(linkList)).toHaveBeenCalledWith("Project", "@Survey data");
    expect(within(list).getByText("Notes/")).toBeTruthy();
    fireEvent.click(within(list).getByText("data.md"));
    await waitFor(() =>
      expect(vi.mocked(linkRead)).toHaveBeenCalledWith("Project", "@Survey data/data.md"),
    );
    await waitFor(() =>
      expect(workspace.querySelector(".rd-right .rd-doc-read")?.textContent).toContain("Data"),
    );
  });

  it("shows Not found and Find it… for a missing folder, and relinks it", async () => {
    links = [{ name: "Survey data", mode: "read", exists: false }];
    const workspace = await openProjectChat();
    await waitFor(() => expect(workspace.querySelector(".rd-linked")).toBeTruthy());
    const row = workspaceRow("Survey data");
    expect(row.classList.contains("rd-link-missing")).toBe(true);
    expect(row.querySelector(".rd-link-note")?.textContent).toBe("Not found");
    fireEvent.contextMenu(row, { clientX: 40, clientY: 40 });
    const menu = await screen.findByRole("menu", { name: "Linked folder menu" });
    expect(within(menu).getByRole("menuitem", { name: "Find it…" })).toBeTruthy();
    expect(within(menu).queryByRole("menuitem", { name: "Show in Finder" })).toBeNull();
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Find it…" }));
    await waitFor(() => expect(vi.mocked(linkRelink)).toHaveBeenCalledWith("Project", "Survey data"));
    await waitFor(() =>
      expect(workspaceRow("Survey data").querySelector(".rd-link-note")?.textContent).toBe(
        "Read only",
      ),
    );
  });
});
