// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import Settings from "./Settings";
import ReceiptPanel from "./ReceiptPanel";
import { AssistantMessage } from "./workspace/ChatPanel";
import type { McpImportCandidate, McpListResponse, McpServerView } from "../core/mcp";
import type { Message, Receipt, ToolCallView } from "../core/types";
import { hydratePrefs } from "./prefs";
import { resetDraftsForTests } from "./files/drafts";
import { keyStatus, saveKey, deleteKey } from "../ipc/keys";
import { libraryRoot } from "../ipc/library";
import { whisperModels } from "../ipc/voice";
import { ollamaModels } from "../ipc/ollama";
import { searchKeyStatus } from "../ipc/web";
import {
  openRouterModels,
  openRouterSignIn,
  cancelOpenRouterSignIn,
  openOpenRouterKeys,
} from "../ipc/openrouter";
import {
  skillsCopy,
  skillsFindClaude,
  skillsList,
  skillsPickFolder,
} from "../ipc/skills";
import {
  mcpCall,
  mcpCancelCall,
  mcpCancelSignIn,
  mcpCheckServer,
  mcpImportCandidates,
  mcpImportServers,
  mcpList,
  mcpRemoveServer,
  mcpSaveServer,
  mcpServerReady,
  mcpSignIn,
  mcpSignOut,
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
  mcpSignIn: vi.fn(),
  mcpCancelSignIn: vi.fn(),
  mcpSignOut: vi.fn(),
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
  return {
    id: "s1",
    name: "issues",
    program: "uvx",
    args: ["issues"],
    on: true,
    values: ["TRACKER_TOKEN"],
    running: true,
    tools: [
      {
        name: "search_issues",
        description: "Finds issues.",
        inputSchema: { type: "object" },
        on: true,
      },
    ],
    ...overrides,
  };
}

function online(overrides: Partial<McpServerView> = {}): McpServerView {
  return server({
    id: "o1",
    name: "linear",
    program: "",
    args: [],
    address: "https://mcp.linear.app/mcp",
    displayAddress: "https://mcp.linear.app/mcp",
    online: true,
    values: [],
    tools: [],
    authState: "signed_in",
    authSite: "mcp.linear.app",
    ...overrides,
  });
}

function list(servers: McpServerView[], configError: string | null = null): McpListResponse {
  return { servers, configError };
}

async function openMcp(): Promise<void> {
  fireEvent.click(screen.getByRole("button", { name: "MCP servers" }));
  await waitFor(() => expect(screen.getByText("MCP servers", { selector: "h2" })).toBeTruthy());
  await waitFor(() => expect(mcpList).toHaveBeenCalled());
}

async function openAddForm(): Promise<HTMLTextAreaElement> {
  fireEvent.click(screen.getByRole("button", { name: "Add a server" }));
  const menu = await screen.findByRole("menu", { name: "Add a server" });
  fireEvent.click(within(menu).getByRole("menuitem", { name: "With a command or address…" }));
  return screen.getByPlaceholderText(
    "npx -y @modelcontextprotocol/server-filesystem ~/Desktop",
  ) as HTMLTextAreaElement;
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
  vi.mocked(mcpSignIn).mockResolvedValue(list([]));
  vi.mocked(mcpCancelSignIn).mockResolvedValue(undefined);
  vi.mocked(mcpSignOut).mockResolvedValue(list([]));
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("stage 87: four stage 86 fixes", () => {
  it("shows Starting… with the action buttons disabled while checking and saving", async () => {
    vi.mocked(mcpList).mockResolvedValue(list([server()]));
    let finishCheck!: (value: McpListResponse) => void;
    vi.mocked(mcpCheckServer).mockReturnValue(
      new Promise<McpListResponse>((resolve) => {
        finishCheck = resolve;
      }),
    );
    render(<Settings version="0.1.0" />);
    await openMcp();
    fireEvent.click(screen.getByRole("button", { name: /issues/ }));
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(await screen.findByText("Starting…")).toBeTruthy();
    for (const name of ["Check again", "Edit", "Remove"]) {
      expect((screen.getByRole("button", { name }) as HTMLButtonElement).disabled).toBe(true);
    }
    await act(async () => {
      finishCheck(list([server()]));
    });
    await waitFor(() => expect(screen.queryByText("Starting…")).toBeNull());

    cleanup();
    vi.mocked(mcpList).mockResolvedValue(list([]));
    let finishSave!: (value: McpListResponse) => void;
    vi.mocked(mcpSaveServer).mockReturnValue(
      new Promise<McpListResponse>((resolve) => {
        finishSave = resolve;
      }),
    );
    render(<Settings version="0.1.0" />);
    await openMcp();
    await openAddForm();
    fireEvent.change(screen.getByPlaceholderText("files"), { target: { value: "files" } });
    fireEvent.change(
      screen.getByPlaceholderText("npx -y @modelcontextprotocol/server-filesystem ~/Desktop"),
      { target: { value: "uvx files" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "Add server" }));
    expect(await screen.findByRole("button", { name: "Starting…" })).toBeTruthy();
    expect((screen.getByRole("button", { name: "Starting…" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect((screen.getByRole("button", { name: "Cancel" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    await act(async () => {
      finishSave(list([server({ id: "s2", name: "files", program: "uvx", args: ["files"] })]));
    });
    await waitFor(() => expect(mcpSaveServer).toHaveBeenCalled());
  });

  it("opens the new server's page after adding it", async () => {
    const added = server({ id: "s2", name: "files", program: "uvx", args: ["files"], values: [] });
    vi.mocked(mcpList).mockResolvedValue(list([]));
    vi.mocked(mcpSaveServer).mockResolvedValue(list([added]));
    render(<Settings version="0.1.0" />);
    await openMcp();
    await openAddForm();
    fireEvent.change(screen.getByPlaceholderText("files"), { target: { value: "files" } });
    fireEvent.change(
      screen.getByPlaceholderText("npx -y @modelcontextprotocol/server-filesystem ~/Desktop"),
      { target: { value: "uvx files" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "Add server" }));
    expect(await screen.findByText("files", { selector: "h2" })).toBeTruthy();
    expect(screen.getByText("uvx files")).toBeTruthy();
  });

  it("catches a renamed value, a new row without a value and two values with one name", async () => {
    vi.mocked(mcpList).mockResolvedValue(list([server()]));
    vi.mocked(mcpSaveServer).mockResolvedValue(list([server()]));
    render(<Settings version="0.1.0" />);
    await openMcp();
    fireEvent.click(screen.getByRole("button", { name: /issues/ }));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    const nameInput = screen.getByLabelText("Value name") as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: "NEW_TOKEN" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Type a value for NEW_TOKEN.")).toBeTruthy();
    expect(mcpSaveServer).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Value"), { target: { value: "secret" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mcpSaveServer).toHaveBeenCalled());
    expect(vi.mocked(mcpSaveServer).mock.calls[0]![0].values).toEqual([
      { name: "NEW_TOKEN", value: "secret" },
    ]);

    cleanup();
    vi.mocked(mcpSaveServer).mockClear();
    vi.mocked(mcpList).mockResolvedValue(list([server()]));
    render(<Settings version="0.1.0" />);
    await openMcp();
    fireEvent.click(screen.getByRole("button", { name: /issues/ }));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("button", { name: "Add a value" }));
    const names = screen.getAllByLabelText("Value name");
    const values = screen.getAllByLabelText("Value");
    fireEvent.change(names[1]!, { target: { value: "FOO" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Type a value for FOO.")).toBeTruthy();

    fireEvent.change(values[1]!, { target: { value: "1" } });
    fireEvent.click(screen.getByRole("button", { name: "Add a value" }));
    const names2 = screen.getAllByLabelText("Value name");
    const values2 = screen.getAllByLabelText("Value");
    fireEvent.change(names2[1]!, { target: { value: "SAME" } });
    fireEvent.change(values2[1]!, { target: { value: "1" } });
    fireEvent.change(names2[2]!, { target: { value: "SAME" } });
    fireEvent.change(values2[2]!, { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("There are two values named SAME.")).toBeTruthy();
  });
});

describe("stage 87: Settings > MCP servers online states", () => {
  it("uses the new copy and lists sign-in, sign-in-again and client-ID states", async () => {
    const waiting = online({
      id: "o1",
      name: "linear",
      authState: "sign_in",
      address: "https://mcp.linear.app/mcp",
      displayAddress: "https://mcp.linear.app/mcp",
    });
    const again = online({
      id: "o2",
      name: "notion",
      authState: "sign_in_again",
      address: "https://mcp.notion.com/mcp",
      displayAddress: "https://mcp.notion.com/mcp",
    });
    const needsId = online({
      id: "o3",
      name: "crm",
      authState: "needs_client_id",
      address: "https://crm.example.com/mcp",
      displayAddress: "https://crm.example.com/mcp",
    });
    const signedIn = online({
      id: "o4",
      name: "context7",
      authState: "signed_in",
      tools: [
        { name: "query_docs", description: "Reads docs.", inputSchema: { type: "object" }, on: true },
      ],
    });
    vi.mocked(mcpList).mockResolvedValue(list([waiting, again, needsId, signedIn]));
    render(<Settings version="0.1.0" />);
    await openMcp();
    const page = document.querySelector<HTMLElement>(".rd-sbody[data-page='mcp']")!;
    expect(page.textContent).toContain(
      "Tools from programs on this Mac and from online servers. A program has the same access you have, and an online server gets everything its tools are sent. Add only ones you trust.",
    );
    expect(screen.getByText("Not signed in. Its tools aren't available.")).toBeTruthy();
    expect(screen.getByText("Signed out. Its tools aren't available.")).toBeTruthy();
    expect(screen.getByText("Needs a client ID")).toBeTruthy();
    expect(screen.getByText("1 of 1 tool on")).toBeTruthy();
    expect(screen.queryByText(/No tools on/)).toBeNull();

    cleanup();
    vi.mocked(mcpList).mockResolvedValue(list([]));
    render(<Settings version="0.1.0" />);
    await openMcp();
    expect(
      screen.getByText(
        "Servers made for Claude Desktop, Claude Code and other apps work here too, on this Mac or online. Grapple asks you before each tool runs.",
      ),
    ).toBeTruthy();
  });

  it("shows the sign-in state, the waiting state with Cancel, and the Account group with Sign out", async () => {
    const needsAuth = online({
      authState: "sign_in",
      authSite: "login.example.com",
      values: ["Authorization"],
      log: "should not show",
    });
    vi.mocked(mcpList).mockResolvedValue(list([needsAuth]));
    let finishSignIn!: (value: McpListResponse) => void;
    vi.mocked(mcpSignIn).mockReturnValue(
      new Promise<McpListResponse>((resolve) => {
        finishSignIn = resolve;
      }),
    );
    render(<Settings version="0.1.0" />);
    await openMcp();
    fireEvent.click(screen.getByRole("button", { name: /linear/ }));
    expect(
      screen.getByText(
        "This server wants you to sign in. Grapple opens login.example.com in your browser and never sees your password.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("Tools")).toBeNull();
    expect(screen.queryByText("What the server printed")).toBeNull();
    expect(screen.getByText("In your Keychain. Only mcp.linear.app gets it.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(
      await screen.findByText(
        "Finish signing in to login.example.com in your browser. This page changes when you're done.",
      ),
    ).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    });
    expect(mcpCancelSignIn).toHaveBeenCalledWith("o1");
    await waitFor(() => expect(screen.queryByText(/Finish signing in/)).toBeNull());
    await act(async () => {
      finishSignIn(
        list([
          online({
            authState: "signed_in",
            authSite: "login.example.com",
            tools: [
              { name: "list_issues", description: "Lists.", inputSchema: { type: "object" }, on: true },
            ],
          }),
        ]),
      );
    });
    expect(await screen.findByText("Account")).toBeTruthy();
    expect(screen.getByText("Signed in")).toBeTruthy();
    expect(screen.getByText("Through login.example.com. Kept in your Keychain.")).toBeTruthy();
    vi.mocked(mcpSignOut).mockResolvedValue(
      list([online({ authState: "sign_in", authSite: "login.example.com" })]),
    );
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await waitFor(() => expect(mcpSignOut).toHaveBeenCalledWith("o1"));
    expect(await screen.findByText(/This server wants you to sign in/)).toBeTruthy();
  });

  it("shows the client ID form and sends the typed client ID and secret", async () => {
    const needsId = online({
      name: "crm",
      authState: "needs_client_id",
      address: "https://crm.example.com/mcp",
      displayAddress: "https://crm.example.com/mcp",
      authSite: "login.example.com",
    });
    vi.mocked(mcpList).mockResolvedValue(list([needsId]));
    vi.mocked(mcpSignIn).mockResolvedValue(list([needsId]));
    render(<Settings version="0.1.0" />);
    await openMcp();
    fireEvent.click(screen.getByRole("button", { name: /crm/ }));
    expect(
      screen.getByText(/crm\.example\.com doesn't let apps register by themselves/),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Its page may ask for a redirect address. Give it http://127.0.0.1:47615/callback",
      ),
    ).toBeTruthy();
    expect(screen.getByText("Grapple opens login.example.com in your browser.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByText("Type the client ID its page gave you.")).toBeTruthy();
    const idInput = screen.getByLabelText("Client ID") as HTMLInputElement;
    const secretInput = screen.getByLabelText(
      "Client secret, if you were given one",
    ) as HTMLInputElement;
    expect(secretInput.type).toBe("password");
    fireEvent.change(idInput, { target: { value: "my-client" } });
    fireEvent.change(secretInput, { target: { value: "my-secret" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(mcpSignIn).toHaveBeenCalledWith("o1", "my-client", "my-secret"));
  });

  it("changes the form hints for an address, pastes online JSON and refuses the old SSE type", async () => {
    render(<Settings version="0.1.0" />);
    await openMcp();
    const textarea = await openAddForm();
    expect(screen.getByText("Command or address")).toBeTruthy();
    expect(
      screen.getByText("Keys and other values the server asks for. They're kept in your Keychain."),
    ).toBeTruthy();
    expect(
      screen.getByText("Your Mac shows the full command and asks once before Grapple runs it."),
    ).toBeTruthy();
    fireEvent.change(textarea, { target: { value: "https://mcp.linear.app/mcp" } });
    expect(
      screen.getByText(
        "If the server gave you a key, add it here. Name it Authorization unless its page says otherwise, and type just the key. It's kept in your Keychain. If the server uses an account, leave this empty and sign in after adding it.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByText("Grapple connects to this address when you add it, and when you allow a tool."),
    ).toBeTruthy();
    fireEvent.change(textarea, {
      target: {
        value: JSON.stringify({
          mcpServers: {
            linear: {
              type: "streamable-http",
              url: "https://mcp.linear.app/mcp",
              headers: { Authorization: "sk-ant-TEST-0000" },
            },
          },
        }),
      },
    });
    expect((textarea as HTMLTextAreaElement).value).toBe("https://mcp.linear.app/mcp");
    expect((screen.getByLabelText("Value name") as HTMLInputElement).value).toBe("Authorization");
    expect((screen.getByLabelText("Value") as HTMLInputElement).value).toBe("sk-ant-TEST-0000");
    fireEvent.change(textarea, {
      target: { value: JSON.stringify({ url: "https://old.example/sse", type: "sse" }) },
    });
    expect(
      await screen.findByText(
        "This uses an old way of connecting that Grapple doesn't support.",
      ),
    ).toBeTruthy();
  });

  it("saves an online server as an address, blocks changing kind, and clears saved values after an origin change", async () => {
    vi.mocked(mcpList).mockResolvedValue(list([]));
    vi.mocked(mcpSaveServer).mockResolvedValue(
      list([
        online({
          id: "o1",
          name: "linear",
          address: "https://mcp.linear.app/mcp",
          displayAddress: "https://mcp.linear.app/mcp",
        }),
      ]),
    );
    render(<Settings version="0.1.0" />);
    await openMcp();
    const textarea = await openAddForm();
    fireEvent.change(screen.getByPlaceholderText("files"), { target: { value: "linear" } });
    fireEvent.change(textarea, { target: { value: "https://mcp.linear.app/mcp" } });
    fireEvent.click(screen.getByRole("button", { name: "Add a value" }));
    fireEvent.change(screen.getByLabelText("Value name"), { target: { value: "Authorization" } });
    fireEvent.change(screen.getByLabelText("Value"), { target: { value: "sk-ant-TEST-0000" } });
    fireEvent.click(screen.getByRole("button", { name: "Add server" }));
    await waitFor(() => expect(mcpSaveServer).toHaveBeenCalled());
    expect(vi.mocked(mcpSaveServer).mock.calls[0]![0]).toEqual({
      name: "linear",
      address: "https://mcp.linear.app/mcp",
      values: [{ name: "Authorization", value: "sk-ant-TEST-0000" }],
    });

    cleanup();
    const savedOnline = online({
      id: "o1",
      name: "crm",
      address: "https://crm.example.com/mcp",
      displayAddress: "https://crm.example.com/mcp",
      values: ["Authorization"],
    });
    const local = server();
    vi.mocked(mcpList).mockResolvedValue(list([savedOnline, local]));
    vi.mocked(mcpSaveServer).mockClear();
    vi.mocked(mcpSaveServer).mockResolvedValue(list([savedOnline, local]));
    render(<Settings version="0.1.0" />);
    await openMcp();
    fireEvent.click(screen.getByRole("button", { name: /crm/ }));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    const editTextarea = screen.getByPlaceholderText(
      "npx -y @modelcontextprotocol/server-filesystem ~/Desktop",
    );
    expect((editTextarea as HTMLTextAreaElement).value).toBe("https://crm.example.com/mcp");
    fireEvent.change(editTextarea, { target: { value: "https://other.example.com/mcp" } });
    expect(await screen.findByText("Type it again for the new address")).toBeTruthy();
    expect(screen.getByPlaceholderText("Value")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Value"), { target: { value: "new-key" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mcpSaveServer).toHaveBeenCalled());
    expect(vi.mocked(mcpSaveServer).mock.calls[0]![0]).toEqual({
      id: "o1",
      name: "crm",
      address: "https://other.example.com/mcp",
      values: [{ name: "Authorization", value: "new-key" }],
    });

    cleanup();
    vi.mocked(mcpList).mockResolvedValue(list([local]));
    render(<Settings version="0.1.0" />);
    await openMcp();
    fireEvent.click(screen.getByRole("button", { name: /issues/ }));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByPlaceholderText(
      "npx -y @modelcontextprotocol/server-filesystem ~/Desktop",
    ), { target: { value: "https://mcp.example.com/mcp" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Add a new server for that.")).toBeTruthy();
  });

  it("keeps the form as it was when the Mac dialog declines, and checks header names in the form", async () => {
    vi.mocked(mcpList).mockResolvedValue(list([]));
    vi.mocked(mcpSaveServer).mockResolvedValue({ servers: [], declined: true });
    render(<Settings version="0.1.0" />);
    await openMcp();
    const textarea = await openAddForm();
    const nameInput = screen.getByPlaceholderText("files") as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: "files" } });
    fireEvent.change(textarea, { target: { value: "uvx files" } });
    fireEvent.click(screen.getByRole("button", { name: "Add server" }));
    expect(await screen.findByText("Canceled. Nothing was saved.")).toBeTruthy();
    expect(screen.getByText("Add a server", { selector: "h2" })).toBeTruthy();
    expect(nameInput.value).toBe("files");
    expect((textarea as HTMLTextAreaElement).value).toBe("uvx files");

    cleanup();
    vi.mocked(mcpSaveServer).mockClear();
    render(<Settings version="0.1.0" />);
    await openMcp();
    const onlineText = await openAddForm();
    fireEvent.change(screen.getByPlaceholderText("files"), { target: { value: "web" } });
    fireEvent.change(onlineText, { target: { value: "https://mcp.example.com/mcp" } });
    fireEvent.click(screen.getByRole("button", { name: "Add a value" }));
    fireEvent.change(screen.getByLabelText("Value name"), { target: { value: "Accept" } });
    fireEvent.change(screen.getByLabelText("Value"), { target: { value: "application/json" } });
    fireEvent.click(screen.getByRole("button", { name: "Add server" }));
    expect(await screen.findByText("Grapple sets Accept itself.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Value name"), { target: { value: "Mcp-Name" } });
    fireEvent.change(screen.getByLabelText("Value"), { target: { value: "x" } });
    fireEvent.click(screen.getByRole("button", { name: "Add server" }));
    expect(await screen.findByText("Grapple sets names starting with Mcp- itself.")).toBeTruthy();
  });

  it("imports online servers with their header values hidden and without copying sign-ins", async () => {
    const candidates: McpImportCandidate[] = [
      {
        importId: "import-1",
        name: "design",
        program: "",
        args: [],
        address: "https://design.example.com/mcp?key=sk-ant-TEST-0000",
        displayAddress: "https://design.example.com/mcp",
        online: true,
        valueNames: ["Authorization"],
        from: "Claude Code",
      },
      {
        importId: "import-2",
        name: "wiki",
        program: "",
        args: [],
        address: "https://wiki.example.com/sse",
        displayAddress: "https://wiki.example.com/sse",
        online: true,
        valueNames: [],
        from: "Claude Code",
        problem: "Uses an old way of connecting that Grapple doesn't support",
      },
      {
        importId: "import-3",
        name: "with-helper",
        program: "srv",
        args: [],
        valueNames: [],
        from: "Claude Desktop",
        problem: "Uses a variable Grapple can't fill in",
      },
    ];
    vi.mocked(mcpImportCandidates).mockResolvedValue({ candidates });
    vi.mocked(mcpImportServers).mockResolvedValue({ list: list([online()]) });
    render(<Settings version="0.1.0" />);
    await openMcp();
    fireEvent.click(screen.getByRole("button", { name: "Add a server" }));
    const menu = await screen.findByRole("menu", { name: "Add a server" });
    await waitFor(() =>
      expect(within(menu).getByRole("menuitem", { name: "From other apps…" })).toBeTruthy(),
    );
    fireEvent.click(within(menu).getByRole("menuitem", { name: "From other apps…" }));
    expect(await screen.findByText("Add from other apps", { selector: "h2" })).toBeTruthy();
    expect(screen.getByText("https://design.example.com/mcp")).toBeTruthy();
    expect(screen.queryByText(/sk-ant-TEST-0000/)).toBeNull();
    expect(screen.getByText("Uses an old way of connecting that Grapple doesn't support")).toBeTruthy();
    expect(screen.getByText("Uses a variable Grapple can't fill in")).toBeTruthy();
    expect(screen.getByText("Sign-ins aren't copied.", { exact: false })).toBeTruthy();
    const boxes = [...document.querySelectorAll<HTMLInputElement>(".rd-skill-pick")];
    expect(boxes[0]!.disabled).toBe(false);
    expect(boxes[0]!.checked).toBe(true);
    expect(boxes[1]!.disabled).toBe(true);
    expect(boxes[2]!.disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Add 1 server" }));
    await waitFor(() => expect(mcpImportServers).toHaveBeenCalledWith(["import-1"]));
  });
});

function pendingMcpCall(host?: string): ToolCallView {
  return {
    id: "call-mcp",
    name: "mcp__linear__create_issue",
    input: { title: "Contact form" },
    result: { content: "", isError: false },
    state: "pending",
    mcp: { serverId: "o1", server: "linear", tool: "create_issue", signature: "sig-1", ...(host === undefined ? {} : { host }) },
  };
}

function renderCall(call: ToolCallView) {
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
      onDecideWrite={() => {}}
      onUndo={() => {}}
    />,
  );
}

describe("stage 87: online card line and receipt host", () => {
  it("says where an online server is on the card", () => {
    renderCall(pendingMcpCall("mcp.linear.app"));
    expect(document.querySelector(".rd-write-move")?.textContent).toBe(
      "This goes to the linear server, online at mcp.linear.app. Grapple can't undo what it does.",
    );
    cleanup();
    renderCall(pendingMcpCall());
    expect(document.querySelector(".rd-write-move")?.textContent).toBe(
      "This goes to the linear server, a program you added. Grapple can't undo what it does.",
    );
  });

  it("shows the host in MCP tools sent and leaves older receipts as they were", () => {
    const receipt: Receipt = {
      id: "r1",
      provider: "anthropic",
      model: "claude-haiku-5-5",
      startedAt: NOW,
      finishedAt: "2026-12-22T10:00:01.000Z",
      request: { url: "https://api.anthropic.com/v1/messages", headers: {}, body: "{}" },
      response: { status: 200, stopReason: "end_turn" },
      mcp: {
        count: 4,
        servers: 2,
        tokens: 700,
        sent: [
          { name: "files", tools: ["list_directory", "read_text_file"] },
          { name: "linear", tools: ["list_issues", "create_issue"], host: "mcp.linear.app" },
        ],
      },
    };
    const { container } = render(<ReceiptPanel receipt={receipt} />);
    const sent = container.querySelector('[data-testid="mcp-sent"]') as HTMLDetailsElement;
    expect(sent.querySelector("pre")?.textContent).toBe(
      "files: list_directory, read_text_file\nlinear (mcp.linear.app): list_issues, create_issue",
    );
  });
});
