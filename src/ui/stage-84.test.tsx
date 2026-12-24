// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import Settings from "./Settings";
import ReceiptPanel from "./ReceiptPanel";
import { AssistantMessage } from "./workspace/ChatPanel";
import type { Message, Receipt, ToolCallView } from "../core/types";
import { hydratePrefs, loadSkillsOff, saveSkillsOff } from "./prefs";
import { bumpSkills } from "./skills-live";
import { estimateTokens } from "../core/memory";
import { keyStatus, saveKey, deleteKey } from "../ipc/keys";
import { libraryRoot } from "../ipc/library";
import { whisperModels, whisperRemove } from "../ipc/voice";
import { ollamaModels } from "../ipc/ollama";
import { searchKeyStatus } from "../ipc/web";
import { openLink } from "../ipc/export";
import { themeExport, themeImport } from "../ipc/themes";
import {
  skillsCopy,
  skillsFindClaude,
  skillsList,
  skillsPickFolder,
  skillsRead,
  skillsShowInFinder,
  skillsTrash,
  skillsWrite,
} from "../ipc/skills";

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
}));
vi.mock("../ipc/openrouter", () => ({
  openRouterModels: vi.fn(),
  openRouterSignIn: vi.fn(),
  cancelOpenRouterSignIn: vi.fn(),
  openOpenRouterKeys: vi.fn(),
}));
vi.mock("../ipc/themes", () => ({ themeImport: vi.fn(), themeExport: vi.fn() }));

const NOW = "2026-12-22T10:00:00.000Z";

function renderSettings(props: ComponentProps<typeof Settings> = {}) {
  return render(<Settings version="0.1.0" {...props} />);
}

function skillEntry(
  folder: string,
  _name: string,
  _description: string,
  text: string,
  files: string[] = [],
  cloud = false,
) {
  return { folder, text, files, cloud };
}

const RAW_SKILLS = [
  skillEntry(
    "meeting-notes",
    "meeting-notes",
    "Turns a transcript into notes.",
    "---\nname: meeting-notes\ndescription: Turns a transcript into notes.\n---\n# Meeting notes\n\nRead the transcript.",
    ["references/template.md", "scripts/totals.py"],
  ),
  skillEntry(
    "budget-review",
    "budget-review",
    "Checks a budget.",
    "---\nname: budget-review\ndescription: Checks a budget.\n---\n# Budget\n\nRun scripts/totals.py.",
    ["scripts/totals.py"],
  ),
  skillEntry(
    "cloud-skill",
    "cloud-skill",
    "",
    "",
    [],
    true,
  ),
  skillEntry(
    "dupe-a",
    "dupe",
    "First wins.",
    "---\nname: dupe\ndescription: First wins.\n---\nA",
  ),
  skillEntry(
    "dupe-b",
    "dupe",
    "Second loses.",
    "---\nname: dupe\ndescription: Second loses.\n---\nB",
  ),
  skillEntry(
    "no-desc",
    "no-desc",
    "",
    "---\nname: no-desc\n---\nBody",
  ),
];

describe("stage 84: Settings > Skills", () => {
  beforeEach(() => {
    hydratePrefs({});
    vi.mocked(keyStatus).mockResolvedValue(false);
    vi.mocked(saveKey).mockResolvedValue(undefined);
    vi.mocked(deleteKey).mockResolvedValue(undefined);
    vi.mocked(searchKeyStatus).mockResolvedValue(false);
    vi.mocked(whisperModels).mockResolvedValue([]);
    vi.mocked(whisperRemove).mockResolvedValue(undefined);
    vi.mocked(openLink).mockResolvedValue(undefined);
    vi.mocked(themeImport).mockResolvedValue(null);
    vi.mocked(themeExport).mockResolvedValue(undefined);
    vi.mocked(libraryRoot).mockResolvedValue("/Users/test/Documents/Grapple");
    vi.mocked(ollamaModels).mockResolvedValue("[]");
    vi.mocked(skillsList).mockResolvedValue(RAW_SKILLS);
    vi.mocked(skillsRead).mockResolvedValue({
      contents: "text",
      fingerprint: { size: 4, modifiedMs: 0, sha256: "a".repeat(64) },
    });
    vi.mocked(skillsWrite).mockResolvedValue(undefined);
    vi.mocked(skillsTrash).mockResolvedValue("meeting-notes.1");
    vi.mocked(skillsShowInFinder).mockResolvedValue(undefined);
    vi.mocked(skillsFindClaude).mockResolvedValue({ root: "~/.claude/skills", skills: [] });
    vi.mocked(skillsPickFolder).mockResolvedValue(null);
    vi.mocked(skillsCopy).mockResolvedValue([]);
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  async function openSkills(): Promise<void> {
    renderSettings();
    fireEvent.click(screen.getByRole("button", { name: "Skills" }));
    await waitFor(() => expect(screen.getByText("Skills", { selector: "h2" })).toBeTruthy());
    await waitFor(() => expect(skillsList).toHaveBeenCalled());
  }

  it("sits between Models and keys and Appearance and lists each state", async () => {
    await openSkills();
    const nav = [...document.querySelectorAll<HTMLButtonElement>(".rd-snav-row")].map(
      (button) => button.textContent?.trim(),
    );
    expect(nav).toEqual(["General", "Models and keys", "Skills", "MCP servers", "Appearance", "About"]);
    const page = document.querySelector<HTMLElement>(".rd-sbody[data-page='skills']")!;
    expect(page.textContent).toContain("Instructions the model reads when a request fits.");
    expect(page.textContent).toContain("In iCloud, not on this Mac yet");
    expect(page.textContent).toContain("Same name as another skill");
    expect(page.textContent).toContain("SKILL.md has no description");
    expect(page.textContent).toContain("Or ask for one in a chat with Tools on");
    expect(page.querySelector(".rd-skill-tip")).toBeTruthy();

    const switches = [...page.querySelectorAll<HTMLButtonElement>('.rd-tog')];
    const cloud = page.querySelector<HTMLButtonElement>(
      '.rd-tog[aria-label="Use cloud-skill"]',
    )!;
    expect(cloud.disabled).toBe(true);
    expect(cloud.getAttribute("aria-checked")).toBe("false");
    const noDesc = page.querySelector<HTMLButtonElement>(
      '.rd-tog[aria-label="Use no-desc"]',
    )!;
    expect(noDesc.disabled).toBe(true);
    const dupes = [...page.querySelectorAll<HTMLButtonElement>(
      '.rd-tog[aria-label="Use dupe"]',
    )];
    expect(switches.length).toBeGreaterThan(0);
    expect(dupes.map((button) => button.getAttribute("aria-checked"))).toEqual([
      "true",
      "false",
    ]);
    expect(page.textContent).toMatch(/\d+ on\. Their names and descriptions add about \d+ tokens to each message in chats with Tools on\./);

    fireEvent.click(page.querySelector<HTMLButtonElement>('.rd-tog[aria-label="Use meeting-notes"]')!);
    expect(loadSkillsOff()).toContain("meeting-notes");
    expect(
      page.querySelector<HTMLButtonElement>('.rd-tog[aria-label="Use meeting-notes"]')!.getAttribute(
        "aria-checked",
      ),
    ).toBe("false");

    saveSkillsOff(["meeting-notes", "budget-review", "dupe-a"]);
    const empty = renderSettings();
    fireEvent.click(within(empty.container).getByRole("button", { name: "Skills" }));
    await waitFor(() =>
      expect(within(empty.container).getByText("All off, so nothing is added to your messages.")).toBeTruthy(),
    );
  });

  it("shows the empty state and opens one skill as plain text with files, scripts note, Finder and Remove", async () => {
    vi.mocked(skillsList).mockResolvedValue([]);
    await openSkills();
    const page = document.querySelector<HTMLElement>(".rd-sbody[data-page='skills']")!;
    expect(page.textContent).toContain("A skill is a folder with a SKILL.md file.");
    expect(page.textContent).not.toContain("Or ask for one");
    cleanup();

    vi.mocked(skillsList).mockResolvedValue(RAW_SKILLS);
    await openSkills();
    fireEvent.click(screen.getByRole("button", { name: /meeting-notes/ }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "‹ Skills" })).toBeTruthy(),
    );
    const detail = document.querySelector<HTMLElement>(".rd-sbody[data-page='skills']")!;
    expect(detail.querySelector("pre.rd-skill-text")?.textContent).toBe(
      "# Meeting notes\n\nRead the transcript.",
    );
    expect(detail.querySelector("pre.rd-skill-text")?.textContent).not.toContain("---");
    expect(detail.textContent).toContain("references/template.md");
    expect(detail.textContent).toContain("This skill has scripts");
    expect(detail.textContent).not.toContain("This skill has scripts. The model can read them, but Grapple can't run them. This skill");

    fireEvent.click(screen.getByRole("button", { name: "Show in Finder" }));
    await waitFor(() =>
      expect(skillsShowInFinder).toHaveBeenCalledWith("meeting-notes"),
    );

    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(screen.getByText("Remove meeting-notes?")).toBeTruthy());
    expect(screen.getByText("It moves to Grapple's Trash.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(skillsTrash).toHaveBeenCalledWith("meeting-notes"));
  });

  it("adds skills from Claude Code and folders with checkboxes, notes, counts and failures", async () => {
    vi.mocked(skillsFindClaude).mockResolvedValue({
      root: "~/.claude/skills",
      skills: [
        {
          ...skillEntry(
            "chart-notes",
            "chart-notes",
            "Describes a chart.",
            "---\nname: chart-notes\ndescription: Describes a chart.\n---\nStart with the trend.",
          ),
        },
        {
          ...skillEntry(
            "meeting-notes",
            "meeting-notes",
            "Replacement notes.",
            "---\nname: meeting-notes\ndescription: Replacement notes.\n---\nNew body.",
          ),
        },
        {
          ...skillEntry(
            "invoice-check",
            "invoice-check",
            "Checks an invoice.",
            "---\nname: invoice-check\ndescription: Checks an invoice.\n---\nRun scripts/compare.py.",
            ["scripts/compare.py"],
          ),
        },
        {
          ...skillEntry(
            "no-desc2",
            "no-desc2",
            "",
            "---\nname: no-desc2\n---\nBody",
          ),
        },
      ],
    });
    await openSkills();
    fireEvent.click(screen.getByRole("button", { name: "Add skills" }));
    const menu = await screen.findByRole("menu", { name: "Add skills" });
    expect(within(menu).getByRole("menuitem", { name: "From Claude Code…" })).toBeTruthy();
    expect(within(menu).getByRole("menuitem", { name: "Choose a folder…" })).toBeTruthy();
    fireEvent.click(within(menu).getByRole("menuitem", { name: "From Claude Code…" }));
    await waitFor(() => expect(screen.getByText("Add skills", { selector: "h2" })).toBeTruthy());
    expect(screen.getByText(/Found 4 in ~\/\.claude\/skills\./)).toBeTruthy();
    const checks = [...document.querySelectorAll<HTMLInputElement>("input.rd-skill-pick")];
    expect(checks).toHaveLength(4);
    expect(checks[0]!.checked).toBe(true);
    expect(checks[1]!.checked).toBe(false);
    expect(checks[1]!.disabled).toBe(false);
    expect(checks[3]!.disabled).toBe(true);
    expect(document.body.textContent).toContain("Replaces the one you have");
    expect(document.body.textContent).toContain("Has scripts, which Grapple can't run");
    expect(document.body.textContent).toContain("SKILL.md has no description");
    expect(screen.getByRole("button", { name: "Add 2 skills" })).toBeTruthy();

    expect(saveSkillsOff([])).toBeUndefined();
    vi.mocked(skillsCopy).mockResolvedValue([
      { folder: "chart-notes", dest: "chart-notes", ok: true },
      { folder: "invoice-check", dest: "invoice-check", ok: true },
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Add 2 skills" }));
    await waitFor(() =>
      expect(skillsCopy).toHaveBeenCalledWith([
        { source: "chart-notes", dest: "chart-notes" },
        { source: "invoice-check", dest: "invoice-check" },
      ]),
    );

  });

  it("shows no skills found and reports failed copies", async () => {
    vi.mocked(skillsPickFolder).mockResolvedValueOnce({
      root: "~/Empty",
      skills: [],
    });
    await openSkills();
    fireEvent.click(screen.getByRole("button", { name: "Add skills" }));
    const menu = await screen.findByRole("menu", { name: "Add skills" });
    expect(within(menu).queryByRole("menuitem", { name: "From Claude Code…" })).toBeNull();
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Choose a folder…" }));
    await waitFor(() =>
      expect(screen.getByText("No skills there. A skill is a folder with a SKILL.md file.")).toBeTruthy(),
    );
    fireEvent.click(screen.getByRole("button", { name: "‹ Skills" }));

    vi.mocked(skillsFindClaude).mockResolvedValue({
      root: "~/.claude/skills",
      skills: [
        {
          ...skillEntry(
            "chart-notes",
            "chart-notes",
            "Describes a chart.",
            "---\nname: chart-notes\ndescription: Describes a chart.\n---\nBody",
          ),
        },
        {
          ...skillEntry(
            "deep-skill",
            "deep-skill",
            "Deep.",
            "---\nname: deep-skill\ndescription: Deep.\nThis is fine.\n---\nBody",
          ),
        },
      ],
    });
    await act(async () => bumpSkills());
    await waitFor(() => expect(screen.getByRole("button", { name: "Add skills" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Add skills" }));
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "From Claude Code…" }),
    );
    await waitFor(() => expect(screen.getByRole("button", { name: "Add 2 skills" })).toBeTruthy());
    vi.mocked(skillsCopy).mockResolvedValue([
      { folder: "chart-notes", dest: "chart-notes", ok: true },
      { folder: "deep-skill", dest: "deep-skill", ok: false, error: "This skill is over 10 MB." },
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Add 2 skills" }));
    await waitFor(() => expect(document.body.textContent).toContain("deep-skill"));
    expect(document.body.textContent).toContain("This skill is over 10 MB.");
  });

  it("an open Settings page reloads when a skill is saved in a chat", async () => {
    await openSkills();
    expect(screen.getByRole("button", { name: /meeting-notes/ })).toBeTruthy();
    vi.mocked(skillsList).mockResolvedValue([
      ...RAW_SKILLS,
      skillEntry(
        "trip-packing",
        "trip-packing",
        "Makes a packing list.",
        "---\nname: trip-packing\ndescription: Makes a packing list.\n---\nPack.",
      ),
    ]);
    await act(async () => bumpSkills());
    await waitFor(() => expect(screen.getByRole("button", { name: /trip-packing/ })).toBeTruthy());
  });
});

function pendingSkillCall(options: {
  replace?: boolean;
  long?: boolean;
} = {}): ToolCallView {
  const lines = options.long
    ? Array.from({ length: 450 }, (_, index) => `line ${index + 1} ${"x".repeat(120)}`)
    : ["# Trip packing", "", "Pack light."];
  const full = [
    "---",
    "name: trip-packing",
    'description: "Makes a list"',
    "---",
    ...lines,
  ].join("\n");
  const diffLines = full.split("\n").map((text) => ({ kind: "add" as const, text }));
  return {
    id: "call-skill",
    name: "save_skill",
    input: {
      name: "trip-packing",
      description: "Makes a list",
      instructions: lines.join("\n"),
    },
    result: { content: "", isError: false },
    state: "pending",
    diff: { lines: diffLines, additions: diffLines.length, deletions: 0 },
    skill: {
      name: "trip-packing",
      description: "Makes a list",
      fullText: full,
      replacing: options.replace === true,
    },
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
  return render(
    <AssistantMessage
      message={message}
      receipt={undefined}
      streaming
      project="Chats"
      onSelect={() => {}}
      onOpenSettings={() => {}}
      onDecideWrite={() => {}}
      onUndo={() => {}}
    />,
  );
}

describe("stage 84: save_skill card and row", () => {
  afterEach(cleanup);

  it("shows Add this skill? with the name, description, full wrapped diff, note and only Allow and Deny", () => {
    const call = pendingSkillCall();
    renderCall(call);
    expect(screen.getByText("Add this skill?")).toBeTruthy();
    expect(screen.getByText("trip-packing")).toBeTruthy();
    expect(screen.getByText("Makes a list")).toBeTruthy();
    expect(
      screen.getByText(
        "Every chat with Tools on can use it from your next message. It's kept in Settings > Skills.",
      ),
    ).toBeTruthy();
    const diff = document.querySelector<HTMLPreElement>("pre.rd-diff.rd-diff--wrap")!;
    expect(diff).toBeTruthy();
    expect(diff.querySelectorAll(".rd-diff-line")).toHaveLength(call.diff!.lines.length);
    expect(screen.getByRole("button", { name: "Allow" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Deny" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Allow writes in this chat" })).toBeNull();
  });

  it("shows Change this skill? and every line of a long skill without a more-lines line", () => {
    renderCall(pendingSkillCall({ replace: true, long: true }));
    expect(screen.getByText("Change this skill?")).toBeTruthy();
    const diff = document.querySelector<HTMLPreElement>("pre.rd-diff.rd-diff--wrap")!;
    expect(diff.querySelectorAll(".rd-diff-line")).toHaveLength(454);
    expect(diff.textContent).not.toContain("more lines");
  });

  it("shows the made row with Undo", () => {
    const call: ToolCallView = {
      id: "call-skill",
      name: "save_skill",
      input: { name: "trip-packing" },
      result: { content: "status: ok\n---\nSaved skill: trip-packing", isError: false },
      state: "done",
      undoId: "u1",
    };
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
        onSelect={() => {}}
        onOpenSettings={() => {}}
        onUndo={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Made changes/ }));
    expect(screen.getByText("make")).toBeTruthy();
    expect(screen.getByText("trip-packing")).toBeTruthy();
    expect(screen.getByText("Saved")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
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

describe("stage 84: receipt lines", () => {
  afterEach(cleanup);

  it("shows Skills and Skills sent with the exact text, and counts iCloud", () => {
    const text =
      "Skills the person has added. When a request fits one, load it with load_skill before you start, then follow it. If a message starts with / and a skill's name, the person is asking for that skill.\n- a: A\n- b: B";
    const { container } = render(
      <ReceiptPanel
        receipt={receiptWith({ skills: { listed: 2, cloud: 1, text } })}
      />,
    );
    const lines = [...container.querySelectorAll<HTMLElement>(".t-slip .t-line")];
    const line = lines.find((item) => item.querySelector(".k")?.textContent === "Skills")!;
    expect(line.querySelector(".v")?.textContent).toBe(`2 listed, 1 still in iCloud, ≈${estimateTokens(text)} tok`);
    const sent = container.querySelector('[data-testid="skills-sent"]') as HTMLDetailsElement;
    expect(sent.querySelector("summary")?.textContent).toBe("Skills sent");
    expect(sent.querySelector("pre")?.textContent).toBe(text);
    const details = [...container.querySelectorAll<HTMLDetailsElement>("details.t-sent")];
    const sentIndex = details.indexOf(sent);
    const whatIndex = details.findIndex(
      (item) => item.querySelector("summary")?.textContent === "What was sent",
    );
    expect(sentIndex).toBeGreaterThanOrEqual(0);
    expect(sentIndex).toBeLessThan(whatIndex);
  });

  it("shows just listed and tokens without iCloud, and old receipts have no skills line", () => {
    const { container, rerender } = render(
      <ReceiptPanel
        receipt={receiptWith({
          skills: { listed: 1, cloud: 0, text: "Skills text" },
        })}
      />,
    );
    expect(container.querySelector('[data-testid="receipt-skills"]')?.textContent).toContain(
      "1 listed",
    );
    expect(container.querySelector('[data-testid="receipt-skills"]')?.textContent).not.toContain(
      "iCloud",
    );
    rerender(<ReceiptPanel receipt={receiptWith()} />);
    expect(container.querySelector('[data-testid="receipt-skills"]')).toBeNull();
    expect(container.querySelector('[data-testid="skills-sent"]')).toBeNull();
  });

  it("shows skills changed on the Prefix line", () => {
    const { container } = render(
      <ReceiptPanel receipt={receiptWith()} prefixReasons={["skills changed"]} />,
    );
    expect(container.querySelector('[data-testid="receipt-prefix"]')?.textContent).toContain(
      "skills changed",
    );
  });
});

describe("stage 84: prefs", () => {
  it("stores the off list as folder names", () => {
    hydratePrefs({});
    expect(loadSkillsOff()).toEqual([]);
    saveSkillsOff(["b", "a"]);
    expect(loadSkillsOff()).toEqual(["b", "a"]);
  });
});
