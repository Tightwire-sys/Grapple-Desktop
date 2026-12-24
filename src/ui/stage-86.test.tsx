// @vitest-environment jsdom
import { useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import Settings from "./Settings";
import SettingsSheet from "./SettingsSheet";
import PromptComposer from "./composer/PromptComposer";
import ReceiptPanel from "./ReceiptPanel";
import { AssistantMessage } from "./workspace/ChatPanel";
import type { Message, Receipt, ToolCallView } from "../core/types";
import type { McpImportCandidate, McpListResponse, McpServerView } from "../core/mcp";
import { MCP_GUIDE_LINE } from "../core/mcp";
import { hydratePrefs } from "./prefs";
import { putDraft, resetDraftsForTests } from "./files/drafts";
import { keyStatus, saveKey, deleteKey } from "../ipc/keys";
import { libraryRoot } from "../ipc/library";
import { whisperModels } from "../ipc/voice";
import { ollamaModels } from "../ipc/ollama";
import { searchKeyStatus } from "../ipc/web";
import { openRouterModels, openRouterSignIn, cancelOpenRouterSignIn, openOpenRouterKeys } from "../ipc/openrouter";
import {
  skillsCopy,
  skillsFindClaude,
  skillsList,
  skillsPickFolder,
} from "../ipc/skills";
import {
  mcpCall,
  mcpCancelCall,
  mcpCheckServer,
  mcpImportCandidates,
  mcpImportServers,
  mcpList,
  mcpRemoveServer,
  mcpSaveServer,
  mcpServerReady,
  mcpToggleServer,
  mcpToggleTool,
} from "../ipc/mcp";

vi.mock("../ipc/library", () => ({
  libraryRoot: vi.fn(),
  libraryList: vi.fn(),
  libraryRead: vi.fn(),
  libraryReadBytes: vi.fn(),
  librarySize: vi.fn(),
  libraryWrite: vi.fn(),
  memoryRead: vi.fn(),
  memoryWrite: vi.fn(),
  settingsRead: vi.fn(),
  settingsWrite: vi.fn(),
}));
vi.mock("../ipc/skills", () => ({
  skillsList: vi.fn(),
  skillsRead: vi.fn(),
  skillsWrite: vi.fn(),
  skillsTrash: vi.fn(),
  skillsShowInFinder: vi.fn(),
  skillsFindClaude: vi.fn(),
  skillsPickFolder: vi.fn(),
  skillsCopy: vi.fn(),
}));
vi.mock("../ipc/mcp", () => ({
  mcpList: vi.fn(),
  mcpSaveServer: vi.fn(),
  mcpToggleServer: vi.fn(),
  mcpToggleTool: vi.fn(),
  mcpRemoveServer: vi.fn(),
  mcpCheckServer: vi.fn(),
  mcpServerReady: vi.fn(),
  mcpCall: vi.fn(),
  mcpCancelCall: vi.fn(),
  mcpImportCandidates: vi.fn(),
  mcpImportServers: vi.fn(),
}));
vi.mock("../ipc/web", () => ({
  searchKeyStatus: vi.fn(),
  searchKeySet: vi.fn(),
  searchKeyClear: vi.fn(),
}));
vi.mock("../ipc/keys", () => ({ keyStatus: vi.fn(), saveKey: vi.fn(), deleteKey: vi.fn() }));
vi.mock("../ipc/export", () => ({
  openLink: vi.fn(),
  fileExport: vi.fn(),
  fileReveal: vi.fn(),
}));
vi.mock("../ipc/voice", () => ({
  whisperModels: vi.fn(),
  whisperRemove: vi.fn(),
}));
vi.mock("../ipc/ollama", () => ({
  ollamaModels: vi.fn(),
  ollamaShow: vi.fn(),
  invalidateOllamaModels: vi.fn(),
  openOllamaKeys: vi.fn(),
  openOllamaDownload: vi.fn(),
}));
vi.mock("../ipc/openrouter", () => ({
  openRouterModels: vi.fn(),
  openRouterSignIn: vi.fn(),
  cancelOpenRouterSignIn: vi.fn(),
  openOpenRouterKeys: vi.fn(),
}));
vi.mock("../ipc/themes", () => ({ themeImport: vi.fn(), themeExport: vi.fn() }));

const NOW = "2026-12-22T10:00:00.000Z";

function server(overrides: Partial<McpServerView> = {}): McpServerView {
  const base: McpServerView = {
    id: "s1",
    name: "issues",
    program: "uvx",
    args: ["issue-tracker-mcp", "--project", "website"],
    on: true,
    values: ["TRACKER_TOKEN"],
    running: true,
    tools: [
      {
        name: "search_issues",
        description: "Finds issues by text, label or person.",
        inputSchema: { type: "object" },
        on: true,
      },
      {
        name: "create_issue",
        description: "Opens a new issue in the project.",
        inputSchema: { type: "object" },
        on: true,
      },
      {
        name: "bulk_update",
        description: "Changes many issues at once.",
        inputSchema: { type: "object" },
        on: false,
      },
    ],
  };
  return { ...base, ...overrides } as McpServerView;
}

function list(servers: McpServerView[], configError: string | null = null): McpListResponse {
  return { servers, configError };
}

async function openMcp(): Promise<void> {
  fireEvent.click(screen.getByRole("button", { name: "MCP servers" }));
  await waitFor(() => expect(screen.getByText("MCP servers", { selector: "h2" })).toBeTruthy());
  await waitFor(() => expect(mcpList).toHaveBeenCalled());
}

beforeEach(() => {
  window.localStorage.clear();
  hydratePrefs({});
  resetDraftsForTests();
  vi.mocked(libraryRoot).mockResolvedValue("/Users/test/Documents/Grapple");
  vi.mocked(keyStatus).mockResolvedValue(false);
  vi.mocked(saveKey).mockResolvedValue(undefined);
  vi.mocked(deleteKey).mockResolvedValue(undefined);
  vi.mocked(whisperModels).mockResolvedValue([]);
  vi.mocked(ollamaModels).mockResolvedValue("[]");
  vi.mocked(searchKeyStatus).mockResolvedValue(false);
  vi.mocked(openRouterModels).mockResolvedValue("[]");
  vi.mocked(openRouterSignIn).mockResolvedValue(undefined);
  vi.mocked(cancelOpenRouterSignIn).mockResolvedValue(undefined);
  vi.mocked(openOpenRouterKeys).mockResolvedValue(undefined);
  vi.mocked(skillsList).mockResolvedValue([]);
  vi.mocked(skillsFindClaude).mockResolvedValue({ root: "~/.claude/skills", skills: [] });
  vi.mocked(skillsPickFolder).mockResolvedValue(null);
  vi.mocked(skillsCopy).mockResolvedValue([]);
  vi.mocked(mcpList).mockResolvedValue(list([]));
  vi.mocked(mcpSaveServer).mockResolvedValue(list([]));
  vi.mocked(mcpToggleServer).mockResolvedValue(list([]));
  vi.mocked(mcpToggleTool).mockResolvedValue(list([]));
  vi.mocked(mcpRemoveServer).mockResolvedValue(list([]));
  vi.mocked(mcpCheckServer).mockResolvedValue(list([]));
  vi.mocked(mcpServerReady).mockResolvedValue({ ok: true, signature: "sig-1" });
  vi.mocked(mcpCall).mockResolvedValue({
    ok: true,
    reply: { content: [{ type: "text", text: "ok" }], isError: false },
  });
  vi.mocked(mcpCancelCall).mockResolvedValue(undefined);
  vi.mocked(mcpImportCandidates).mockResolvedValue({ candidates: [] });
  vi.mocked(mcpImportServers).mockResolvedValue({ list: list([]) });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("stage 86: stage 85 composer fixes", () => {
  function Harness(props: {
    initial?: string;
    onButton?: () => void;
    onSlash?: Partial<NonNullable<Parameters<typeof PromptComposer>[0]["slash"]>>;
  }) {
    const [value, setValue] = useState(props.initial ?? "");
    const valueRef = useRef(value);
    valueRef.current = value;
    return (
      <PromptComposer
        value={value}
        onChange={(next) => {
          if (props.initial === undefined) putDraft("new-tab", next, []);
          setValue(next);
        }}
        onSubmit={() => {}}
        placeholder="Message"
        model={{ provider: "anthropic", id: "claude-haiku-5-5" }}
        onModelChange={() => {}}
        onOpenSettings={() => {}}
        quotes={[]}
        slash={{
          newChat: () => {},
          newTab: () => {},
          search: () => {},
          ...props.onSlash,
        }}
        toolsEnabled
      />
    );
  }

  it("closes the / menu on a prompt-bar button click but keeps it open on a click in the text", async () => {
    const { container } = render(<Harness initial="/" />);
    await waitFor(() => expect(container.querySelector(".rd-slash")).toBeTruthy());
    const editor = container.querySelector<HTMLElement>('[contenteditable="true"]')!;
    fireEvent.pointerDown(editor);
    fireEvent.mouseDown(editor);
    expect(container.querySelector(".rd-slash")).toBeTruthy();

    const plus = container.querySelector<HTMLButtonElement>(".rd-attach-plus");
    if (plus !== null) {
      fireEvent.pointerDown(plus);
      fireEvent.mouseDown(plus);
    } else {
      const button = container.querySelector<HTMLButtonElement>("button");
      fireEvent.pointerDown(button!);
      fireEvent.mouseDown(button!);
    }
    await waitFor(() => expect(container.querySelector(".rd-slash")).toBeNull());
  });

  it("scrolls the highlighted / row into view instead of moving the page", async () => {
    const { container } = render(<Harness initial="/" />);
    await waitFor(() => expect(container.querySelector(".rd-slash")).toBeTruthy());
    const menu = container.querySelector<HTMLElement>(".rd-slash")!;
    let scrollTop = 0;
    Object.defineProperty(menu, "clientHeight", { configurable: true, value: 40 });
    Object.defineProperty(menu, "scrollTop", {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = value;
      },
    });
    const rows = [...menu.querySelectorAll<HTMLElement>(".rd-slash-row")];
    rows.forEach((row, index) => {
      Object.defineProperty(row, "offsetTop", { configurable: true, value: index * 20 });
      Object.defineProperty(row, "offsetHeight", { configurable: true, value: 20 });
    });
    const editor = container.querySelector<HTMLElement>('[contenteditable="true"]')!;
    for (let index = 0; index < 4; index += 1) {
      fireEvent.keyDown(editor, { key: "ArrowDown" });
    }
    await waitFor(() => expect(menu.scrollTop).toBeGreaterThan(0));
    expect(window.scrollY).toBe(0);
  });
});

describe("stage 86: Settings > MCP servers", () => {
  it("adds the nav item between Skills and Appearance and shows the empty state", async () => {
    render(<Settings version="0.1.0" />);
    const nav = [...document.querySelectorAll<HTMLButtonElement>(".rd-snav-row")].map(
      (button) => button.textContent?.trim(),
    );
    expect(nav).toEqual(["General", "Models and keys", "Skills", "MCP servers", "Appearance", "About"]);
    await openMcp();
    const page = document.querySelector<HTMLElement>(".rd-sbody[data-page='mcp']")!;
    expect(page.textContent).toContain(
      "Tools from programs on this Mac and from online servers. A program has the same access you have, and an online server gets everything its tools are sent. Add only ones you trust.",
    );
    expect(
      page.textContent?.includes(
        "Servers made for Claude Desktop, Claude Code and other apps work here too, on this Mac or online. Grapple asks you before each tool runs.",
      ),
    ).toBe(true);
    expect(screen.getByRole("button", { name: "Add a server" })).toBeTruthy();
  });

  it("shows the list count, rows, errors and switches, and toggles a server", async () => {
    const running = server();
    const broken = server({
      id: "s2",
      name: "weather",
      program: "weather-mcp",
      args: [],
      values: [],
      tools: [],
      running: false,
      error: "Couldn't start: there's no program called weather-mcp on this Mac.",
    });
    vi.mocked(mcpList).mockResolvedValue(list([running, broken]));
    vi.mocked(mcpToggleServer).mockResolvedValue(
      list([{ ...running, on: false }, broken]),
    );
    render(<Settings version="0.1.0" />);
    await openMcp();
    const page = document.querySelector<HTMLElement>(".rd-sbody[data-page='mcp']")!;
    expect(page.textContent).toContain("2 tools on.");
    expect(page.textContent).toContain("They add about");
    expect(page.textContent).toContain("2 of 3 tools on");
    expect(page.textContent).toContain("Couldn't start: there's no program called weather-mcp on this Mac.");
    const toggle = page.querySelector<HTMLButtonElement>('.rd-tog[aria-label="Use issues"]')!;
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(toggle);
    await waitFor(() => expect(mcpToggleServer).toHaveBeenCalledWith("s1", false));
  });

  it("opens a server with tools, reasons, values, log, Check again and Remove confirm", async () => {
    const detail = server({
      description: "unused",
      tools: [
        ...server().tools,
        {
          name: "bad_schema",
          description: "Bad definition.",
          inputSchema: { type: "string" },
          on: true,
        },
      ],
      log: "issue-tracker-mcp 2.1 ready\nusing token [hidden]",
    } as Partial<McpServerView>);
    vi.mocked(mcpList).mockResolvedValue(list([detail]));
    vi.mocked(mcpToggleTool).mockResolvedValue(list([detail]));
    vi.mocked(mcpCheckServer).mockResolvedValue(list([{ ...detail, error: "Couldn't start." }]));
    vi.mocked(mcpRemoveServer).mockResolvedValue(list([]));
    render(<Settings version="0.1.0" />);
    await openMcp();
    fireEvent.click(screen.getByRole("button", { name: /issues/ }));
    expect(screen.getByText("uvx issue-tracker-mcp --project website")).toBeTruthy();
    expect(screen.getByText("search_issues")).toBeTruthy();
    expect(screen.getByText("Models can't read its definition.")).toBeTruthy();
    expect(screen.getByText("TRACKER_TOKEN")).toBeTruthy();
    expect(screen.getByText("In your Keychain. Only this server gets it.")).toBeTruthy();
    expect(document.querySelector(".rd-mcp-log")?.textContent).toBe(
      "issue-tracker-mcp 2.1 ready\nusing token [hidden]",
    );
    const badSwitch = document.querySelector<HTMLButtonElement>(
      '.rd-tog[aria-label="Use bad_schema"]',
    )!;
    expect(badSwitch.disabled).toBe(true);
    const goodSwitch = document.querySelector<HTMLButtonElement>(
      '.rd-tog[aria-label="Use create_issue"]',
    )!;
    fireEvent.click(goodSwitch);
    await waitFor(() => expect(mcpToggleTool).toHaveBeenCalledWith("s1", "create_issue", false));

    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(mcpCheckServer).toHaveBeenCalledWith("s1"));
    expect(await screen.findByText("Couldn't start.")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(screen.getByText("Remove issues?")).toBeTruthy();
    expect(screen.getByText("Its saved values are deleted from your Keychain.")).toBeTruthy();
    const confirmButtons = [...document.querySelectorAll<HTMLButtonElement>("button")].filter(
      (button) => button.textContent?.trim() === "Remove",
    );
    fireEvent.click(confirmButtons[confirmButtons.length - 1]!);
    await waitFor(() => expect(mcpRemoveServer).toHaveBeenCalledWith("s1"));
  });

  it("adds a server from a pasted JSON block, validates names and commands, and keeps saved value placeholders", async () => {
    vi.mocked(mcpList).mockResolvedValue(list([server()]));
    vi.mocked(mcpSaveServer).mockResolvedValue(list([server()]));
    render(<Settings version="0.1.0" />);
    await openMcp();
    fireEvent.click(screen.getByRole("button", { name: "Add a server" }));
    await screen.findByRole("menu", { name: "Add a server" });
    expect(screen.queryByRole("menuitem", { name: "From other apps…" })).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "With a command or address…" }));
    expect(screen.getByText("Add a server", { selector: "h2" })).toBeTruthy();
    const nameInput = screen.getByPlaceholderText("files");
    const commandInput = screen.getByPlaceholderText(
      "npx -y @modelcontextprotocol/server-filesystem ~/Desktop",
    );
    fireEvent.change(nameInput, { target: { value: "issues" } });
    fireEvent.change(commandInput, { target: { value: "uvx issues" } });
    fireEvent.click(screen.getByRole("button", { name: "Add server" }));
    expect(await screen.findByText("There's already a server named issues.")).toBeTruthy();

    fireEvent.change(nameInput, { target: { value: "files" } });
    fireEvent.change(commandInput, { target: { value: `npx "unclosed` } });
    fireEvent.click(screen.getByRole("button", { name: "Add server" }));
    expect(await screen.findByText("There's an unclosed quote in the command.")).toBeTruthy();

    fireEvent.change(commandInput, {
      target: {
        value: JSON.stringify({
          mcpServers: {
            files: {
              command: "npx",
              args: ["-y", "server-filesystem", "~/Desktop"],
              env: { API_KEY: "sk-ant-TEST-0000" },
            },
            second: { command: "other" },
          },
        }),
      },
    });
    await waitFor(() => expect(screen.getByText("That had 2 servers. Grapple filled in the first.")).toBeTruthy());
    expect((nameInput as HTMLInputElement).value).toBe("files");
    expect((commandInput as HTMLTextAreaElement).value).toBe(
      "npx -y server-filesystem ~/Desktop",
    );
    expect((screen.getByLabelText("Value name") as HTMLInputElement).value).toBe("API_KEY");
    expect((screen.getByPlaceholderText("Value") as HTMLInputElement).value).toBe(
      "sk-ant-TEST-0000",
    );

    fireEvent.click(screen.getByRole("button", { name: "Add server" }));
    await waitFor(() => expect(mcpSaveServer).toHaveBeenCalled());
    expect(vi.mocked(mcpSaveServer).mock.calls[0]![0]).toEqual({
      name: "files",
      program: "npx",
      args: ["-y", "server-filesystem", "~/Desktop"],
      values: [{ name: "API_KEY", value: "sk-ant-TEST-0000" }],
    });
  });

  it("edits a server without sending a saved value back, and shows its placeholder", async () => {
    vi.mocked(mcpList).mockResolvedValue(list([server()]));
    vi.mocked(mcpSaveServer).mockResolvedValue(list([server()]));
    render(<Settings version="0.1.0" />);
    await openMcp();
    fireEvent.click(screen.getByRole("button", { name: /issues/ }));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByText("Edit issues", { selector: "h2" })).toBeTruthy();
    expect(screen.getByPlaceholderText("Saved. Type to replace it")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mcpSaveServer).toHaveBeenCalledWith({
      id: "s1",
      name: "issues",
      program: "uvx",
      args: ["issue-tracker-mcp", "--project", "website"],
      values: [{ name: "TRACKER_TOKEN" }],
    }));
  });

  it("imports from other apps with disabled online and variable rows, existing rows unchecked and replaced", async () => {
    const candidates: McpImportCandidate[] = [
      {
        importId: "import-1",
        name: "calendar",
        program: "npx",
        args: ["-y", "calendar-mcp"],
        valueNames: ["CALENDAR_KEY"],
        from: "Claude Desktop",
      },
      {
        importId: "import-2",
        name: "issues",
        program: "uvx",
        args: ["issue-tracker-mcp"],
        valueNames: [],
        from: "Claude Desktop",
      },
      {
        importId: "import-3",
        name: "design",
        program: "",
        args: [],
        valueNames: [],
        from: "Claude Code",
        problem: "Online servers can't be added yet",
      },
      {
        importId: "import-4",
        name: "secretive",
        program: "srv",
        args: [],
        valueNames: [],
        from: "Claude Code",
        problem: "Uses a variable Grapple can't fill in",
      },
    ];
    vi.mocked(mcpList).mockResolvedValue(list([server()]));
    vi.mocked(mcpImportCandidates).mockResolvedValue({ candidates });
    vi.mocked(mcpImportServers).mockResolvedValue({ list: list([server()]) });
    render(<Settings version="0.1.0" />);
    await openMcp();
    fireEvent.click(screen.getByRole("button", { name: "Add a server" }));
    const menu = await screen.findByRole("menu", { name: "Add a server" });
    await waitFor(() =>
      expect(within(menu).getByRole("menuitem", { name: "From other apps…" })).toBeTruthy(),
    );
    fireEvent.click(within(menu).getByRole("menuitem", { name: "From other apps…" }));
    expect(screen.getByText("Add from other apps", { selector: "h2" })).toBeTruthy();
    expect(
      screen.getByText(
        "Found 4 in Claude Desktop and Claude Code. Grapple copies the ones you pick. Their keys go straight to your Keychain and are never shown.",
      ),
    ).toBeTruthy();
    expect(screen.getByText("Online servers can't be added yet")).toBeTruthy();
    expect(screen.getByText("Uses a variable Grapple can't fill in")).toBeTruthy();
    expect(screen.getByText("Replaces the one you have")).toBeTruthy();
    const boxes = [...document.querySelectorAll<HTMLInputElement>(".rd-skill-pick")];
    expect(boxes[0]!.checked).toBe(true);
    expect(boxes[1]!.checked).toBe(false);
    expect(boxes[2]!.disabled).toBe(true);
    expect(boxes[3]!.disabled).toBe(true);
    expect(screen.getByText("npx -y calendar-mcp")).toBeTruthy();
    expect(screen.queryByText("CALENDAR_KEY")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add 1 server" }));
    await waitFor(() => expect(mcpImportServers).toHaveBeenCalledWith(["import-1"]));
  });

  it("shows a config read error and says starting while checking", async () => {
    vi.mocked(mcpList).mockResolvedValue(
      list([server()], "mcp.json couldn't be read. Fix it or remove it before adding a server."),
    );
    let finishCheck!: (value: McpListResponse) => void;
    vi.mocked(mcpCheckServer).mockReturnValue(
      new Promise<McpListResponse>((resolve) => {
        finishCheck = resolve;
      }),
    );
    render(<Settings version="0.1.0" />);
    await openMcp();
    expect(
      screen.getByText("mcp.json couldn't be read. Fix it or remove it before adding a server."),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /issues/ }));
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(await screen.findByText("Starting…")).toBeTruthy();
    await act(async () => {
      finishCheck(list([server()]));
    });
    await waitFor(() => expect(screen.queryByText("Starting…")).toBeNull());
  });

  it("closes only the remove confirm on Escape and Cancel, leaving Settings open", async () => {
    vi.mocked(mcpList).mockResolvedValue(list([server()]));
    const onClose = vi.fn();
    render(
      <SettingsSheet
        open
        version="0.1.0"
        wallpaper="dot"
        onWallpaperChange={() => {}}
        onClose={onClose}
      />,
    );
    await openMcp();
    fireEvent.click(screen.getByRole("button", { name: /issues/ }));
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    let confirm = await screen.findByRole("alertdialog");
    fireEvent.keyDown(confirm, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(screen.getByRole("dialog", { name: "Settings" })).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    confirm = await screen.findByRole("alertdialog");
    fireEvent.click(within(confirm).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(screen.getByRole("dialog", { name: "Settings" })).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });
});

function pendingMcpCall(input: Record<string, unknown> = { title: "Contact form", labels: ["bug"] }): ToolCallView {
  return {
    id: "call-mcp",
    name: "mcp__issues__create_issue",
    input,
    result: { content: "", isError: false },
    state: "pending",
    mcp: {
      serverId: "s1",
      server: "issues",
      tool: "create_issue",
      signature: "sig-1",
    },
  };
}

function renderCall(call: ToolCallView, onDecideWrite = vi.fn()) {
  const message: Message = {
    id: "m1",
    role: "assistant",
    text: "",
    createdAt: NOW,
    rounds: [{ text: "", calls: [call] }] as Message["rounds"],
  };
  render(
    <AssistantMessage
      message={message}
      receipt={undefined}
      streaming
      project="Thesis"
      onSelect={() => {}}
      onOpenSettings={() => {}}
      onDecideWrite={onDecideWrite}
      onUndo={() => {}}
    />,
  );
  return onDecideWrite;
}

describe("stage 86: the Run this tool? card and server steps", () => {
  afterEach(cleanup);

  it("shows every input field, the server note, buttons and the exact footer", () => {
    const onDecide = renderCall(
      pendingMcpCall({
        title: "Contact form drops attachments",
        body: "Files over 5 MB disappear without a message.\nSeen in Safari and Chrome.",
        labels: ["bug", "website"],
      }),
    );
    const card = document.querySelector<HTMLElement>(".rd-write")!;
    expect(card.querySelector(".rd-write-title")?.textContent).toBe("Run this tool?");
    expect(card.querySelector(".rd-write-path")?.textContent).toBe("create_issue from issues");
    const dts = [...card.querySelectorAll("dt")].map((node) => node.textContent);
    const dds = [...card.querySelectorAll("dd")].map((node) => node.textContent);
    expect(dts).toEqual(["title", "body", "labels"]);
    expect(dds[1]).toBe("Files over 5 MB disappear without a message.\nSeen in Safari and Chrome.");
    expect(dds[2]).toBe('["bug","website"]');
    expect(
      card.querySelector(".rd-write-move")?.textContent,
    ).toBe("This goes to the issues server, a program you added. Grapple can't undo what it does.");
    expect(card.querySelector(".rd-write-why")?.textContent).toBe(
      "This is everything the tool is sent.",
    );
    expect(within(card).getByRole("button", { name: "Allow" })).toBeTruthy();
    expect(within(card).getByRole("button", { name: "Allow this tool in this chat" })).toBeTruthy();
    expect(within(card).getByRole("button", { name: "Deny" })).toBeTruthy();
    expect(within(card).queryByRole("button", { name: "Allow writes in this chat" })).toBeNull();

    fireEvent.click(within(card).getByRole("button", { name: "Allow" }));
    fireEvent.click(within(card).getByRole("button", { name: "Allow this tool in this chat" }));
    fireEvent.click(within(card).getByRole("button", { name: "Deny" }));
    expect(onDecide.mock.calls.map((call) => call[1])).toEqual([
      "allow",
      "allow-chat",
      "deny",
    ]);
  });

  it("says No input, never cuts a long value and renders hostile text as text", () => {
    renderCall(pendingMcpCall({}));
    expect(screen.getByText("No input.")).toBeTruthy();
    cleanup();
    const long = "line\n".repeat(400);
    renderCall(pendingMcpCall({ body: long, title: "<img src=x onerror=alert(1)>" }));
    const dds = [...document.querySelectorAll("dd")].map((node) => node.textContent);
    expect(dds[0]).toBe(long);
    expect(dds[1]).toBe("<img src=x onerror=alert(1)>");
    expect(document.querySelector("img")).toBeNull();
  });

  it("shows a server step group with run, done, denied and error, and no Undo", () => {
    const calls: ToolCallView[] = [
      {
        id: "c1",
        name: "mcp__issues__create_issue",
        input: {},
        result: { content: "status: ok\n---\nok", isError: false },
        state: "done",
        mcp: { serverId: "s1", server: "issues", tool: "create_issue" },
      },
      {
        id: "c2",
        name: "mcp__issues__search_issues",
        input: {},
        result: { content: "status: ok\n---\nok", isError: false },
        state: "denied",
        mcp: { serverId: "s1", server: "issues", tool: "search_issues" },
      },
      {
        id: "c3",
        name: "mcp__issues__bulk_update",
        input: {},
        result: { content: "status: error\ncode: MCP_ERROR\nreason: Bad input", isError: true },
        state: "error",
        mcp: { serverId: "s1", server: "issues", tool: "bulk_update" },
      },
    ];
    const message: Message = {
      id: "m1",
      role: "assistant",
      text: "Done.",
      createdAt: NOW,
      rounds: [{ text: "", calls }] as Message["rounds"],
    };
    const { container } = render(
      <AssistantMessage
        message={message}
        receipt={undefined}
        streaming
        onSelect={() => {}}
        onOpenSettings={() => {}}
        onUndo={() => {}}
      />,
    );
    expect(container.querySelector(".rd-steps-head")?.textContent).toContain("Used a server");
    expect(container.querySelector(".rd-steps-head")?.textContent).toContain("3 steps");
    expect(container.querySelector(".rd-steps-flag")?.textContent).toBe("1 denied, 1 failed");
    const rows = [...container.querySelectorAll<HTMLElement>(".rd-step")];
    expect(rows).toHaveLength(3);
    expect(rows[0]?.querySelector(".rd-step-verb")?.textContent).toBe("run");
    expect(rows[0]?.querySelector(".rd-step-name")?.textContent).toBe("create_issue from issues");
    expect(rows[0]?.querySelector(".rd-step-state")?.textContent).toBe("done");
    expect(rows[1]?.querySelector(".rd-step-state")?.textContent).toBe("denied");
    expect(rows[2]?.querySelector(".rd-step-state")?.textContent).toBe("Bad input");
    expect(container.querySelector(".rd-step-undo")).toBeNull();
  });
});

function receiptWith(overrides: Partial<Receipt> = {}): Receipt {
  return {
    id: "r1",
    provider: "anthropic",
    model: "claude-haiku-5-5",
    startedAt: NOW,
    finishedAt: "2026-12-22T10:00:01.000Z",
    request: {
      url: "https://api.anthropic.com/v1/messages",
      headers: {},
      body: "{}",
    },
    response: { status: 200, stopReason: "end_turn" },
    ...overrides,
  };
}

describe("stage 86: receipt MCP lines", () => {
  afterEach(cleanup);

  it("shows the MCP tools line and the sent definitions, and old receipts have neither", () => {
    const mcp = {
      count: 4,
      servers: 2,
      tokens: 700,
      sent: [
        { name: "files", tools: ["list_directory", "read_text_file"] },
        { name: "issues", tools: ["search_issues", "create_issue"] },
      ],
    };
    const { container, rerender } = render(<ReceiptPanel receipt={receiptWith({ mcp })} />);
    const line = container.querySelector('[data-testid="receipt-mcp"]')!;
    expect(line.textContent).toContain("MCP tools");
    expect(line.textContent).toContain("4 from 2 servers, ≈700 tok");
    const sent = container.querySelector('[data-testid="mcp-sent"]') as HTMLDetailsElement;
    expect(sent.querySelector("summary")?.textContent).toBe("MCP tools sent");
    expect(sent.querySelector("pre")?.textContent).toBe(
      "files: list_directory, read_text_file\nissues: search_issues, create_issue",
    );
    rerender(<ReceiptPanel receipt={receiptWith()} />);
    expect(container.querySelector('[data-testid="receipt-mcp"]')).toBeNull();
    expect(container.querySelector('[data-testid="mcp-sent"]')).toBeNull();
  });

  it("shows tools changed on the Prefix line and the MCP guide in the request bytes", () => {
    const { container } = render(
      <ReceiptPanel
        receipt={receiptWith()}
        prefixReasons={["tools changed"]}
      />,
    );
    expect(container.querySelector('[data-testid="receipt-prefix"]')?.textContent).toContain(
      "tools changed",
    );
    expect(MCP_GUIDE_LINE).toContain("mcp__");
  });
});
