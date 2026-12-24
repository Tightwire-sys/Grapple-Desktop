// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import Sheet from "./primitives/Sheet";
import FilePane from "./workspace/FilePane";
import Workspace from "./workspace/Workspace";
import { WorkspaceContext } from "./workspace/workspace-context";
import type { WorkspaceContextValue } from "./workspace/workspace-context";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import { MemoryLibrary } from "./test-utils/memory-library";
import {
  livePageBounds,
  livePageShow,
  livePageStart,
  livePageStop,
  livePageSurface,
} from "../ipc/live-page";
import type { LivePageEvent } from "../ipc/live-page";
import { fileExport, fileReveal, openLink } from "../ipc/export";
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
  libraryTrashList,
  libraryUntrash,
  libraryWrite,
  memoryRead,
  memoryWrite,
} from "../ipc/library";
import type { Entry } from "../ipc/library";
import { getAppInfo } from "../ipc/app";
import { keyStatus } from "../ipc/keys";
import { cancelSend, send } from "../ipc/send";

vi.mock("./workspace/ChatPanel", async () => {
  const React = await import("react");
  const { useWorkspace } = await import("./workspace/workspace-context");
  const { useContextMenu } = await import("./menu/ContextMenu");
  return {
    default: function FakeChat() {
      const workspace = useWorkspace();
      const [text, setText] = React.useState("");
      const [needs, setNeeds] = React.useState(false);
      const menu = useContextMenu([{ label: "Test item", onSelect: () => {} }], "Test menu");
      return (
        <main className="t-chat">
          <textarea
            aria-label="fake prompt"
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
          <button type="button" data-testid="need-btn" onClick={() => {
            const next = !needs;
            setNeeds(next);
            workspace.onNeedsYou(next);
          }}>
            needs
          </button>
          <button type="button" data-testid="menu-btn" onClick={(event) => menu.openForElement(event.currentTarget)}>
            menu
          </button>
          {menu.menu}
        </main>
      );
    },
  };
});

vi.mock("../ipc/live-page", () => ({
  livePageStart: vi.fn(),
  livePageBounds: vi.fn(),
  livePageShow: vi.fn(),
  livePageStop: vi.fn(),
  livePageSurface: vi.fn(),
}));
vi.mock("../ipc/export", () => ({
  fileExport: vi.fn(),
  fileReveal: vi.fn(),
  openLink: vi.fn(),
}));
vi.mock("../ipc/app", () => ({ getAppInfo: vi.fn() }));
vi.mock("../ipc/keys", () => ({ keyStatus: vi.fn(), saveKey: vi.fn(), deleteKey: vi.fn() }));
vi.mock("../ipc/send", () => ({ send: vi.fn(), cancelSend: vi.fn() }));
vi.mock("../ipc/library", () => ({
  libraryRoot: vi.fn(),
  libraryList: vi.fn(),
  libraryRead: vi.fn(),
  libraryReadBytes: vi.fn(),
  librarySize: vi.fn(),
  libraryWrite: vi.fn(),
  memoryRead: vi.fn(),
  memoryWrite: vi.fn(),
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

const encoder = new TextEncoder();
const texts = new Map<string, string>();
let mem: MemoryLibrary;
let liveCallbacks: Array<(event: LivePageEvent) => void> = [];
let liveStartResult = true;

function seed(path: string, text: string): void {
  texts.set(path, text);
}

function context(): WorkspaceContextValue {
  return {
    libraryRev: 0,
    projectDir: "Project",
    dir: "Project",
    ops: { bumpLibrary: vi.fn() },
  } as unknown as WorkspaceContextValue;
}

function renderPane(path: string, active = true) {
  const view = render(
    <WorkspaceContext.Provider value={context()}>
      <FilePane path={path} active={active} onClose={() => {}} />
    </WorkspaceContext.Provider>,
  );
  const rerenderActive = (next: boolean) => {
    view.rerender(
      <WorkspaceContext.Provider value={context()}>
        <FilePane path={path} active={next} onClose={() => {}} />
      </WorkspaceContext.Provider>,
    );
  };
  return { ...view, rerenderActive };
}

function makeDeps(): ReplyDeps {
  let next = 0;
  return {
    now: () => "2026-12-22T10:00:00.000Z",
    sleep: async () => {},
    newId: () => `id-${++next}`,
    send: async () => {},
  };
}

function renderWorkspace(
  openFile: string | null,
  overrides: Partial<ComponentProps<typeof Workspace>> = {},
) {
  const noop = (): void => {};
  const opener = { openChat: noop, openFile: noop, newChat: noop };
  return render(
    <ReplyDepsProvider deps={makeDeps()}>
      <Workspace
        tabId="tab-1"
        kind="chat"
        dir="Project"
        path={null}
        initialModel={{ provider: "anthropic", id: "claude-haiku-5-5" }}
        active
        opener={opener}
        panes={{ left: 260, right: 300, open: true, tab: "file", fileRight: 520 }}
        libraryRev={0}
        ops={{
          bumpLibrary: noop,
          renameTabs: noop,
          closeTabsForTrash: () => ({ closedTabIds: [], refused: null }),
          waitForWrites: async () => {},
        }}
        onTrackWrite={noop}
        openFile={openFile}
        onCloseFile={noop}
        openPaths={openFile === null ? [] : [openFile]}
        onPanesChange={noop}
        onRevealInHome={noop}
        onShowTrash={noop}
        onOpenSettings={noop}
        onTabPathChange={noop}
        onTitleChange={noop}
        onThreadChange={noop}
        onModelChange={noop}
        onModelChosen={noop}
        onBusyChange={noop}
        recent={[]}
        onRecentTouch={noop}
        {...overrides}
      />
    </ReplyDepsProvider>,
  );
}

beforeEach(() => {
  texts.clear();
  liveCallbacks = [];
  liveStartResult = true;
  mem = new MemoryLibrary();
  window.localStorage.clear();
  window.localStorage.setItem("grapple.chatNaming.v1", "off");
  vi.mocked(livePageStart).mockImplementation(async (_input, onEvent) => {
    liveCallbacks.push(onEvent);
    return liveStartResult;
  });
  vi.mocked(livePageBounds).mockResolvedValue(undefined);
  vi.mocked(livePageShow).mockResolvedValue(undefined);
  vi.mocked(livePageStop).mockResolvedValue(undefined);
  vi.mocked(livePageSurface).mockResolvedValue(undefined);
  vi.mocked(fileExport).mockResolvedValue(undefined);
  vi.mocked(fileReveal).mockResolvedValue(undefined);
  vi.mocked(openLink).mockResolvedValue(undefined);
  vi.mocked(librarySize).mockImplementation(async (path: string) => {
    const text = texts.get(path);
    if (text === undefined) throw { kind: "internal", message: "No such file." };
    return encoder.encode(text).length;
  });
  vi.mocked(libraryRead).mockImplementation(async (path: string) => {
    const text = texts.get(path);
    if (text === undefined) throw { kind: "internal", message: "No such file." };
    return text;
  });
  vi.mocked(libraryReadBytes).mockRejectedValue(new Error("unused"));
  vi.mocked(libraryWrite).mockResolvedValue(undefined);
  vi.mocked(memoryRead).mockResolvedValue("");
  vi.mocked(memoryWrite).mockResolvedValue(undefined);
  vi.mocked(getAppInfo).mockResolvedValue({ name: "Grapple", version: "0.1.0" });
  vi.mocked(keyStatus).mockResolvedValue(false);
  vi.mocked(cancelSend).mockResolvedValue(undefined);
  vi.mocked(send).mockResolvedValue(undefined);
  vi.mocked(libraryRoot).mockResolvedValue("/Users/test/Documents/Grapple");
  vi.mocked(libraryReadBytes).mockImplementation(async (path: string) => {
    const text = texts.get(path) ?? "";
    return encoder.encode(text).buffer as ArrayBuffer;
  });
  vi.mocked(libraryList).mockImplementation(async (dir: string) => {
    const out: Entry[] = [];
    const prefix = dir.length > 0 ? `${dir}/` : "";
    const names = new Set<string>();
    for (const path of [...texts.keys(), ...mem.nodes.keys()]) {
      if (!path.startsWith(prefix) || path === dir) continue;
      const rest = path.slice(prefix.length);
      if (rest.length === 0) continue;
      const head = rest.split("/")[0] ?? "";
      if (names.has(head)) continue;
      names.add(head);
      out.push({
        name: head,
        kind: rest.includes("/") ? "folder" : head.endsWith(".grapple.json") ? "chat" : "other",
        modified: 1000,
      });
    }
    return out;
  });
  vi.mocked(libraryLayoutRead).mockResolvedValue("");
  vi.mocked(libraryLayoutWrite).mockResolvedValue(undefined);
  vi.mocked(libraryDesktopRead).mockResolvedValue(JSON.stringify({ version: 1, pins: [], boxes: [] }));
  vi.mocked(libraryDesktopWrite).mockResolvedValue(undefined);
  vi.mocked(libraryCreateFolder).mockResolvedValue(undefined);
  vi.mocked(libraryRename).mockResolvedValue(undefined);
  vi.mocked(libraryTrash).mockResolvedValue("trashed");
  vi.mocked(libraryUntrash).mockResolvedValue(undefined);
  vi.mocked(libraryTrashList).mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("stage 88: live page notes and fallback", () => {
  it("shows One note at a time in stuck, link, missing order and opens a link only on press", async () => {
    const html = `<script src="https://unpkg.com/lib.js"></script><h1>Page</h1>`;
    seed("Project/page.html", html);
    renderPane("Project/page.html");
    await waitFor(() => expect(livePageStart).toHaveBeenCalledTimes(1));
    const callback = liveCallbacks[0]!;
    expect(libraryRead).toHaveBeenCalled();
    expect(await screen.findByText(/Parts of this page come from the internet/)).toBeTruthy();
    expect(screen.getByText(/missing: unpkg\.com\./)).toBeTruthy();
    const url = `https://example.com/${"a".repeat(100)}?b=${"c".repeat(60)}`;
    act(() => {
      callback({ type: "link", url });
      callback({ type: "stuck" });
    });
    expect(await screen.findByText("This page isn't responding. The rest of Grapple still works.")).toBeTruthy();
    expect(screen.queryByText(/Open https:\/\/example\.com/)).toBeNull();
    expect(screen.queryByText(/Parts of this page/)).toBeNull();
    act(() => callback({ type: "alive" }));
    expect(await screen.findByText(/Open https:\/\/example\.com\/.*….* in your browser\?/)).toBeTruthy();
    expect(vi.mocked(openLink)).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    await waitFor(() => expect(vi.mocked(openLink)).toHaveBeenCalledWith(url));
    act(() => callback({ type: "link", url: "https://example.com/next" }));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(await screen.findByText(/Parts of this page come from the internet/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText(/Parts of this page/)).toBeNull();
  });

  it("stops a stuck page and restarts it from the stopped note", async () => {
    seed("Project/page.html", "<h1>Page</h1>");
    renderPane("Project/page.html");
    await waitFor(() => expect(livePageStart).toHaveBeenCalledTimes(1));
    act(() => liveCallbacks[0]!({ type: "stuck" }));
    fireEvent.click(await screen.findByRole("button", { name: "Stop page" }));
    await waitFor(() => expect(livePageStop).toHaveBeenCalledTimes(1));
    expect(screen.getByText("This page stopped.")).toBeTruthy();
    expect(document.querySelector(".rd-live-page")).toBeNull();
    const off = document.querySelector(".rd-live-off") as HTMLElement;
    fireEvent.click(off.querySelector("button")!);
    await waitFor(() => expect(livePageStart).toHaveBeenCalledTimes(2));
  });

  it("uses the static page when the live page cannot start", async () => {
    liveStartResult = false;
    seed("Project/page.html", "<h1>Static</h1>");
    renderPane("Project/page.html");
    const frame = await waitFor(() => {
      const found = document.querySelector<HTMLIFrameElement>(".rd-doc-html-frame");
      if (!found) throw new Error("No static frame");
      return found;
    });
    expect(frame.getAttribute("sandbox")).toBe("allow-popups");
  });

  it("keeps Page Export a plain button", async () => {
    seed("Project/page.html", "<h1>Page</h1>");
    renderPane("Project/page.html");
    await waitFor(() => expect(livePageStart).toHaveBeenCalled());
    const button = document.querySelector<HTMLButtonElement>(".rd-doc-bar .rd-export-btn")!;
    expect(button.getAttribute("aria-haspopup")).toBeNull();
    fireEvent.click(button);
    await waitFor(() => expect(fileExport).toHaveBeenCalledWith("Project/page.html"));
  });
});

function SheetStub({ open }: { open: boolean }) {
  return (
    <Sheet
      open={open}
      onClose={() => {}}
      title="Settings"
      ariaLabel="Settings test"
      closeLabel="Close settings"
    >
      <p>Settings test</p>
    </Sheet>
  );
}

describe("stage 88: page visibility", () => {
  it("hides the page while Settings is open and shows it again after closing", async () => {
    seed("Project/page.html", "<h1>Page</h1>");
    const view = render(
      <WorkspaceContext.Provider value={context()}>
        <FilePane path="Project/page.html" active onClose={() => {}} />
        <SheetStub open={false} />
      </WorkspaceContext.Provider>,
    );
    await waitFor(() => expect(livePageStart).toHaveBeenCalled());
    await waitFor(() => expect(livePageShow).toHaveBeenCalledWith(true));
    vi.mocked(livePageShow).mockClear();
    view.rerender(
      <WorkspaceContext.Provider value={context()}>
        <FilePane path="Project/page.html" active onClose={() => {}} />
        <SheetStub open />
      </WorkspaceContext.Provider>,
    );
    await waitFor(() => expect(livePageShow).toHaveBeenCalledWith(false));
    vi.mocked(livePageShow).mockClear();
    view.rerender(
      <WorkspaceContext.Provider value={context()}>
        <FilePane path="Project/page.html" active onClose={() => {}} />
        <SheetStub open={false} />
      </WorkspaceContext.Provider>,
    );
    await waitFor(() => expect(livePageShow).toHaveBeenCalledWith(true));
  });

  it("keeps one live page: hides on another tab, stops on Source and on close", async () => {
    seed("Project/page.html", "<h1>Page</h1>");
    const view = renderPane("Project/page.html");
    await waitFor(() => expect(livePageStart).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(livePageShow).toHaveBeenCalledWith(true));
    vi.mocked(livePageShow).mockClear();
    view.rerenderActive(false);
    await waitFor(() => expect(livePageShow).toHaveBeenCalledWith(false));
    expect(livePageStop).not.toHaveBeenCalled();
    vi.mocked(livePageShow).mockClear();
    view.rerenderActive(true);
    await waitFor(() => expect(livePageShow).toHaveBeenCalledWith(true));
    expect(livePageStart).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Source" }));
    await waitFor(() => expect(livePageStop).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "Page" }));
    await waitFor(() => expect(livePageStart).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(document.querySelector(".rd-live-page")).toBeTruthy());
    view.unmount();
    await waitFor(() => expect(livePageStop).toHaveBeenCalledTimes(2));
  });
});

describe("stage 88: a file over the whole tab", () => {
  async function openWide() {
    seed("Project/page.html", "<h1>Wide</h1>");
    const result = renderWorkspace("Project/page.html");
    await waitFor(() => expect(document.querySelector(".rd-pane-wide")).toBeTruthy());
    const workspace = screen.getByTestId("workspace");
    return { ...result, workspace };
  }

  it("shows the expand button only for a file and keeps the chat mounted with its text", async () => {
    seed("Project/page.html", "<h1>Wide</h1>");
    const view = renderWorkspace(null);
    const workspace = screen.getByTestId("workspace");
    expect(workspace.querySelector(".rd-pane-wide")).toBeNull();
    expect(workspace.classList.contains("is-wide")).toBe(false);
    view.unmount();
    const opened = await openWide();
    const prompt = screen.getByLabelText("fake prompt") as HTMLTextAreaElement;
    fireEvent.change(prompt, { target: { value: "Keep this text" } });
    const node = prompt;
    fireEvent.click(opened.workspace.querySelector(".rd-pane-wide")!);
    expect(opened.workspace.classList.contains("is-wide")).toBe(true);
    expect(opened.workspace.querySelector(".rd-left")?.hasAttribute("inert")).toBe(true);
    expect(opened.workspace.querySelector(".rd-center")?.hasAttribute("inert")).toBe(true);
    for (const sash of opened.workspace.querySelectorAll(".rd-sash")) {
      expect(sash.hasAttribute("inert")).toBe(true);
    }
    expect(screen.getByLabelText("fake prompt")).toBe(node);
    expect((screen.getByLabelText("fake prompt") as HTMLTextAreaElement).value).toBe("Keep this text");
  });

  it("goes back by Show chat, Escape, receipt, close, Option-Command-R, and Escape in a menu closes only the menu", async () => {
    const onPanesChange = vi.fn();
    const onCloseFile = vi.fn();
    seed("Project/page.html", "<h1>Wide</h1>");
    renderWorkspace("Project/page.html", { onPanesChange, onCloseFile });
    await waitFor(() => expect(document.querySelector(".rd-pane-wide")).toBeTruthy());
    const workspace = screen.getByTestId("workspace");
    const clickExpand = () => fireEvent.click(workspace.querySelector(".rd-pane-wide")!);

    clickExpand();
    fireEvent.click(await screen.findByRole("button", { name: "Show chat" }));
    expect(workspace.classList.contains("is-wide")).toBe(false);

    clickExpand();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(workspace.classList.contains("is-wide")).toBe(false);

    clickExpand();
    fireEvent.click(screen.getByRole("tab", { name: "receipt" }));
    expect(workspace.classList.contains("is-wide")).toBe(false);

    clickExpand();
    fireEvent.click(workspace.querySelector(".rd-pane-file-x")!);
    expect(workspace.classList.contains("is-wide")).toBe(false);
    expect(onCloseFile).toHaveBeenCalled();

    clickExpand();
    fireEvent.keyDown(window, { key: "r", metaKey: true, altKey: true });
    expect(workspace.classList.contains("is-wide")).toBe(false);
    expect(onPanesChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ open: true, tab: "receipt" }),
    );

    clickExpand();
    fireEvent.click(screen.getByTestId("menu-btn"));
    await screen.findByRole("menu");
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(workspace.classList.contains("is-wide")).toBe(true);
  });

  it("changes Show chat to Chat needs you while the chat needs the person", async () => {
    const { workspace } = await openWide();
    fireEvent.click(workspace.querySelector(".rd-pane-wide")!);
    expect(screen.getByRole("button", { name: "Show chat" }).hasAttribute("data-needs")).toBe(false);
    fireEvent.click(screen.getByTestId("need-btn"));
    const needs = await screen.findByRole("button", { name: "Chat needs you" });
    expect(needs.hasAttribute("data-needs")).toBe(true);
    fireEvent.click(screen.getByTestId("need-btn"));
    expect(await screen.findByRole("button", { name: "Show chat" })).toBeTruthy();
  });

  it("keeps other tabs unexpanded", async () => {
    seed("Project/page.html", "<h1>Wide</h1>");
    const noop = (): void => {};
    const opener = { openChat: noop, openFile: noop, newChat: noop };
    const props = {
      kind: "chat" as const,
      dir: "Project",
      path: null,
      initialModel: { provider: "anthropic" as const, id: "claude-haiku-5-5" },
      active: true,
      opener,
      panes: { left: 260, right: 300, open: true, tab: "file" as const, fileRight: 520 },
      libraryRev: 0,
      ops: {
        bumpLibrary: noop,
        renameTabs: noop,
        closeTabsForTrash: () => ({ closedTabIds: [], refused: null }),
        waitForWrites: async () => {},
      },
      onTrackWrite: noop,
      openPaths: ["Project/page.html"],
      onPanesChange: noop,
      onRevealInHome: noop,
      onShowTrash: noop,
      onOpenSettings: noop,
      onTabPathChange: noop,
      onTitleChange: noop,
      onThreadChange: noop,
      onModelChange: noop,
      onModelChosen: noop,
      onBusyChange: noop,
      recent: [],
      onRecentTouch: noop,
    };
    render(
      <ReplyDepsProvider deps={makeDeps()}>
        <Workspace tabId="tab-1" {...props} openFile="Project/page.html" onCloseFile={noop} />
        <Workspace tabId="tab-2" {...props} active={false} openFile={null} onCloseFile={noop} />
      </ReplyDepsProvider>,
    );
    const workspaces = await screen.findAllByTestId("workspace");
    await waitFor(() => expect(workspaces[0]!.querySelector(".rd-pane-wide")).toBeTruthy());
    fireEvent.click(workspaces[0]!.querySelector(".rd-pane-wide")!);
    expect(workspaces[0]!.classList.contains("is-wide")).toBe(true);
    expect(workspaces[1]!.classList.contains("is-wide")).toBe(false);
  });
});

describe("stage 88 fix round: the page's surface color", () => {
  function color(red: number, green: number, blue: number): string {
    return `${"r"}gb(${red}, ${green}, ${blue})`;
  }
  it("passes the pane color as three numbers, sends theme changes, and does not restart the page", async () => {
    seed("Project/page.html", "<h1>Page</h1>");
    const first = color(22, 26, 33);
    const second = color(240, 240, 240);
    const view = render(
      <WorkspaceContext.Provider value={context()}>
        <aside className="rd-right" style={{ background: first }}>
          <FilePane path="Project/page.html" active onClose={() => {}} />
        </aside>
      </WorkspaceContext.Provider>,
    );
    await waitFor(() => expect(livePageStart).toHaveBeenCalledTimes(1));
    expect(vi.mocked(livePageStart).mock.calls[0]![0].surface).toEqual({
      r: 22,
      g: 26,
      b: 33,
    });
    const pane = document.querySelector<HTMLElement>(".rd-right")!;
    act(() => {
      pane.style.background = second;
      document.documentElement.setAttribute("data-theme", "light");
    });
    await waitFor(() =>
      expect(livePageSurface).toHaveBeenCalledWith({ r: 240, g: 240, b: 240 }),
    );
    expect(livePageStart).toHaveBeenCalledTimes(1);
    document.documentElement.removeAttribute("data-theme");
    view.unmount();
  });
  it("still starts the page when the pane color is unknown, with a null surface", async () => {
    seed("Project/page.html", "<h1>Page</h1>");
    render(
      <WorkspaceContext.Provider value={context()}>
        <aside className="rd-right" style={{ background: "transparent" }}>
          <FilePane path="Project/page.html" active onClose={() => {}} />
        </aside>
      </WorkspaceContext.Provider>,
    );
    await waitFor(() => expect(livePageStart).toHaveBeenCalledTimes(1));
    expect(vi.mocked(livePageStart).mock.calls[0]![0].surface).toBeNull();
    expect(document.querySelector(".rd-doc-html-frame")).toBeNull();
  });
});
