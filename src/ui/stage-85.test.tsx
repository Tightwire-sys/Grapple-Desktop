// @vitest-environment jsdom
import { useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import PromptComposer from "./composer/PromptComposer";
import SkillsPage from "./settings/SkillsPage";
import { enableSavedSkill } from "./skills-live";
import { hydratePrefs, loadSkillsOff, resetPrefsForTests, saveSkillsOff } from "./prefs";
import { getDraft, hydrateDrafts, putDraft, resetDraftsForTests } from "./files/drafts";
import { chatDraftKey } from "../core/drafts";
import type { ModelRef } from "../core/types";
import type { RawSkillEntry } from "../core/skills";
import {
  composerInput,
  pressInComposer,
  settleComposer,
  typeInComposer,
  typeMoreInComposer,
} from "./test-utils/composer";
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
import { attachmentPick, attachmentPut, attachmentPutPath } from "../ipc/attachments";
import { ollamaShow } from "../ipc/ollama";
import {
  whisperDownload,
  whisperDownloadCancel,
  whisperModels,
  whisperRemove,
  whisperSetModel,
  whisperTranscribe,
} from "../ipc/voice";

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
vi.mock("../ipc/attachments", () => ({
  attachmentPick: vi.fn(),
  attachmentPut: vi.fn(),
  attachmentPutPath: vi.fn(),
  attachmentGet: vi.fn(),
}));
vi.mock("../ipc/ollama", () => ({
  ollamaShow: vi.fn(),
  ollamaModels: vi.fn(),
  invalidateOllamaModels: vi.fn(),
  openOllamaKeys: vi.fn(),
  openOllamaDownload: vi.fn(),
}));
vi.mock("../ipc/voice", () => ({
  whisperModels: vi.fn(),
  whisperDownload: vi.fn(),
  whisperDownloadCancel: vi.fn(),
  whisperRemove: vi.fn(),
  whisperSetModel: vi.fn(),
  whisperTranscribe: vi.fn(),
}));
vi.mock("./model-picker/ModelPicker", () => ({
  default: (props: { openRequest?: { token: number } | null }) => (
    <button
      type="button"
      data-testid="model-picker"
      data-token={props.openRequest?.token ?? 0}
    >
      model
    </button>
  ),
}));

const HAIKU: ModelRef = { provider: "anthropic", id: "claude-haiku-5-5" };
const NO_TOOLS_MODEL: ModelRef = { provider: "openrouter", id: "acme/no-tools" };

function rawSkill(
  folder: string,
  name: string,
  description: string,
  cloud = false,
): RawSkillEntry {
  return {
    folder,
    text: cloud ? "" : `---\nname: ${name}\ndescription: ${description}\n---\nBody`,
    files: [],
    ...(cloud ? { cloud: true } : {}),
  };
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface FakeProcessor {
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  onaudioprocess: ((event: { inputBuffer: { getChannelData: () => Float32Array } }) => void) | null;
}

let processors: FakeProcessor[] = [];
let trackStop = vi.fn();

class FakeAudioContext {
  sampleRate = 16000;
  destination = {};
  state = "running";
  constructor(options?: AudioContextOptions) {
    this.sampleRate = options?.sampleRate ?? 16000;
  }
  createMediaStreamSource() {
    return { connect: vi.fn(), disconnect: vi.fn() };
  }
  createScriptProcessor() {
    const node: FakeProcessor = {
      connect: vi.fn(),
      disconnect: vi.fn(),
      onaudioprocess: null,
    };
    processors.push(node);
    return node;
  }
  resume() {
    return Promise.resolve();
  }
  close() {
    return Promise.resolve();
  }
}

type Slash = NonNullable<Parameters<typeof PromptComposer>[0]["slash"]>;

function Harness(props: {
  initial?: string;
  model?: ModelRef;
  toolsEnabled?: boolean;
  streaming?: boolean;
  slash?: Slash;
  quotes?: readonly string[];
  onChangeSpy?: (value: string) => void;
  onSubmitSpy?: (text: string) => void;
  onOpenSettingsSpy?: () => void;
  draftKey?: string;
}) {
  const [value, setValue] = useState(props.initial ?? "");
  const [quotes] = useState<readonly string[]>(props.quotes ?? []);
  const valueRef = useRef(value);
  valueRef.current = value;
  return (
    <PromptComposer
      value={value}
      onChange={(next) => {
        props.onChangeSpy?.(next);
        if (props.draftKey !== undefined) putDraft(props.draftKey, next, []);
        setValue(next);
      }}
      onSubmit={() => props.onSubmitSpy?.(valueRef.current)}
      placeholder="Message"
      model={props.model ?? HAIKU}
      onModelChange={() => {}}
      onOpenSettings={props.onOpenSettingsSpy ?? (() => {})}
      quotes={quotes}
      slash={props.slash}
      toolsEnabled={props.toolsEnabled ?? true}
      onToolsChange={() => {}}
      streaming={props.streaming}
    />
  );
}

function listbox(): HTMLElement | null {
  return screen.queryByRole("listbox", { name: "Commands and skills" });
}

function optionTexts(): string[] {
  const box = listbox();
  if (box === null) return [];
  return within(box)
    .queryAllByRole("option")
    .map((option) => option.querySelector(".rd-slash-name")?.textContent ?? "");
}

function optionFor(name: string): HTMLElement {
  const box = listbox();
  if (box === null) throw new Error("No slash menu");
  const found = within(box)
    .queryAllByRole("option")
    .find((option) => option.querySelector(".rd-slash-name")?.textContent === name);
  if (!found) throw new Error(`No option ${name}`);
  return found;
}

function activeOption(): string | null {
  const box = listbox();
  if (box === null) return null;
  const found = within(box)
    .queryAllByRole("option")
    .find((option) => option.getAttribute("aria-selected") === "true");
  return found?.querySelector(".rd-slash-name")?.textContent ?? null;
}

beforeEach(() => {
  resetPrefsForTests();
  resetDraftsForTests();
  hydratePrefs({});
  window.localStorage.clear();
  processors = [];
  trackStop = vi.fn();
  vi.mocked(skillsList).mockResolvedValue([]);
  vi.mocked(skillsRead).mockResolvedValue({
    contents: "text",
    fingerprint: { size: 4, modifiedMs: 0, sha256: "a".repeat(64) },
  });
  vi.mocked(skillsWrite).mockResolvedValue(undefined);
  vi.mocked(skillsTrash).mockResolvedValue("skill.1");
  vi.mocked(skillsShowInFinder).mockResolvedValue(undefined);
  vi.mocked(skillsFindClaude).mockResolvedValue({ root: "~/.claude/skills", skills: [] });
  vi.mocked(skillsPickFolder).mockResolvedValue(null);
  vi.mocked(skillsCopy).mockResolvedValue([]);
  vi.mocked(attachmentPick).mockResolvedValue({ files: [], errors: [] });
  vi.mocked(attachmentPut).mockResolvedValue({
    sha256: "a".repeat(64),
    bytes: 1,
    mediaType: "image/png",
    ext: "png",
  });
  vi.mocked(attachmentPutPath).mockRejectedValue(new Error("unavailable"));
  vi.mocked(ollamaShow).mockResolvedValue({
    capabilities: [],
    thinkLevels: [],
    thinkDefault: null,
  });
  vi.mocked(whisperModels).mockResolvedValue(["base"]);
  vi.mocked(whisperDownload).mockResolvedValue(undefined);
  vi.mocked(whisperDownloadCancel).mockResolvedValue(undefined);
  vi.mocked(whisperRemove).mockResolvedValue(undefined);
  vi.mocked(whisperSetModel).mockResolvedValue(undefined);
  vi.mocked(whisperTranscribe).mockResolvedValue("");
  Object.defineProperty(window, "AudioContext", {
    configurable: true,
    value: FakeAudioContext,
  });
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: vi.fn().mockResolvedValue({
        getTracks: () => [{ stop: trackStop }],
      }),
    },
  });
});

afterEach(() => {
  cleanup();
  resetPrefsForTests();
  resetDraftsForTests();
  Reflect.deleteProperty(window, "AudioContext");
  Reflect.deleteProperty(navigator, "mediaDevices");
  vi.clearAllMocks();
});

describe("stage 85 fixes", () => {
  it("enables a saved skill, follows in an open Settings > Skills page, and does not write the old list back", async () => {
    vi.mocked(skillsList).mockResolvedValue([
      rawSkill("meeting-notes", "meeting-notes", "Notes."),
      rawSkill("budget-review", "budget-review", "Budget."),
    ]);
    saveSkillsOff(["meeting-notes"]);
    render(<SkillsPage />);
    await waitFor(() => expect(screen.getByRole("button", { name: /meeting-notes/ })).toBeTruthy());
    const meeting = () =>
      document.querySelector<HTMLButtonElement>('.rd-tog[aria-label="Use meeting-notes"]')!;
    expect(meeting().getAttribute("aria-checked")).toBe("false");

    act(() => enableSavedSkill("meeting-notes"));
    await waitFor(() => expect(meeting().getAttribute("aria-checked")).toBe("true"));

    fireEvent.click(
      document.querySelector<HTMLButtonElement>('.rd-tog[aria-label="Use budget-review"]')!,
    );
    expect(loadSkillsOff()).toEqual(["budget-review"]);
  });

  it("gives added skills a free folder name and replaces only a skill with the same name", async () => {
    vi.mocked(skillsList).mockResolvedValue([
      rawSkill("trip-packing", "something-else", "Another skill owns the folder."),
      rawSkill("my-folder", "Replace Me", "Old replacement."),
    ]);
    vi.mocked(skillsFindClaude).mockResolvedValue({
      root: "~/.claude/skills",
      skills: [
        rawSkill("src-trip", "trip-packing", "Makes a packing list."),
        rawSkill("src-replace", "Replace Me", "New replacement."),
        rawSkill("src-a", "Notes One", "First notes."),
        rawSkill("src-b", "notes-one", "Second notes."),
      ],
    });
    vi.mocked(skillsCopy).mockImplementation(async (items) =>
      items.map((item) => ({ folder: item.source, dest: item.dest, ok: true })),
    );
    render(<SkillsPage />);
    await waitFor(() => expect(screen.getByRole("button", { name: /something-else/ })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Add skills" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "From Claude Code…" }));
    await waitFor(() =>
      expect(document.querySelectorAll<HTMLInputElement>("input.rd-skill-pick")).toHaveLength(4),
    );
    const checks = [...document.querySelectorAll<HTMLInputElement>("input.rd-skill-pick")];
    fireEvent.click(checks[1]!);
    fireEvent.click(screen.getByRole("button", { name: /Add 4 skills/ }));
    await waitFor(() =>
      expect(skillsCopy).toHaveBeenCalledWith([
        { source: "src-trip", dest: "trip-packing-2" },
        { source: "src-replace", dest: "my-folder" },
        { source: "src-a", dest: "notes-one" },
        { source: "src-b", dest: "notes-one-2" },
      ]),
    );
  });
});

describe("stage 85: slash menu opening and matching", () => {
  it("lists the seven commands in table order with their key hints and leaves out /thread without a handler", async () => {
    render(
      <Harness
        slash={{
          newChat: () => {},
          newTab: () => {},
          search: () => {},
        }}
      />,
    );
    typeInComposer("/");
    await waitFor(() => expect(listbox()).not.toBeNull());
    expect(optionTexts()).toEqual([
      "/new",
      "/tab",
      "/model",
      "/files",
      "/search",
      "/settings",
    ]);
    expect(optionFor("/new").textContent).toContain("New chat");
    expect(optionFor("/new").textContent).toContain("⌘N");
    expect(optionFor("/files").textContent).toContain("⇧⌘A");
    expect(optionFor("/search").textContent).toContain("⌘K");
    expect(optionFor("/settings").textContent).toContain("⌘,");
    expect(optionFor("/model").textContent).toContain("Choose a model");
    expect(within(listbox()!).queryByText("/thread")).toBeNull();
    expect(within(listbox()!).queryByText("Skills")).toBeNull();
  });

  it("includes /thread when the last reply can branch", async () => {
    render(<Harness slash={{ newThread: () => {} }} />);
    typeInComposer("/th");
    await waitFor(() => expect(listbox()).not.toBeNull());
    expect(optionTexts()).toEqual(["/thread"]);
    expect(optionFor("/thread").textContent).toContain("New thread from the last reply");
  });

  it("matches commands and skills, ignores case, and keeps rank and group order", async () => {
    vi.mocked(skillsList).mockResolvedValue([
      rawSkill("meeting-notes", "meeting-notes", "Turns a transcript into notes."),
      rawSkill("new", "new", "A skill named like a command."),
      rawSkill("plain-english", "plain-english", "Chat helper wording."),
    ]);
    render(<Harness slash={{ newChat: () => {}, search: () => {} }} />);

    typeInComposer("/chat");
    await waitFor(() => expect(listbox()).not.toBeNull());
    expect(optionTexts()).toEqual(["/new", "/search"]);

    typeInComposer("/CHAT");
    await waitFor(() => expect(listbox()).not.toBeNull());
    expect(optionTexts()).toEqual(["/new", "/search"]);

    typeInComposer("/me");
    await waitFor(() => expect(optionTexts()).toEqual(["/meeting-notes"]));

    typeInComposer("/new");
    await waitFor(() => expect(optionTexts()).toContain("/new"));
    expect(optionTexts()).toContain("/new");
    const box = listbox()!;
    expect(
      within(box)
        .getAllByRole("option")
        .filter((option) => option.querySelector(".rd-slash-name")?.textContent === "/new"),
    ).toHaveLength(2);
  });

  it("closes on no match, a space, a deleted /, Escape, click outside, and a space keeps Escape closed until / is gone", async () => {
    const onSubmit = vi.fn();
    render(<Harness slash={{ newChat: () => {}, search: () => {} }} onSubmitSpy={onSubmit} />);

    typeInComposer("/usr/bin");
    await settleComposer();
    expect(listbox()).toBeNull();
    pressInComposer("Enter");
    expect(onSubmit).toHaveBeenCalledWith("/usr/bin");

    typeInComposer("/mo x");
    await settleComposer();
    expect(listbox()).toBeNull();

    typeInComposer("/mo");
    await waitFor(() => expect(listbox()).not.toBeNull());
    typeInComposer("m");
    await settleComposer();
    expect(listbox()).toBeNull();

    typeInComposer("/");
    await waitFor(() => expect(listbox()).not.toBeNull());
    pressInComposer("Escape");
    expect(listbox()).toBeNull();
    typeMoreInComposer("mo");
    await settleComposer();
    expect(listbox()).toBeNull();
    typeMoreInComposer(" ");
    await settleComposer();
    expect(listbox()).toBeNull();
    typeInComposer("text");
    typeInComposer("/");
    await waitFor(() => expect(listbox()).not.toBeNull());

    fireEvent.mouseDown(document.body);
    expect(listbox()).toBeNull();
    typeMoreInComposer("o");
    await settleComposer();
    expect(listbox()).toBeNull();
    typeInComposer("");
    typeInComposer("/");
    await waitFor(() => expect(listbox()).not.toBeNull());

    fireEvent.mouseDown(composerInput());
    expect(listbox()).not.toBeNull();
  });

  it("opens for pasted text and ignores quotes and attachments", async () => {
    render(<Harness quotes={["A quoted passage"]} />);
    typeInComposer("");
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: { files: [], getData: (type: string) => (type === "text/plain" ? "/mo" : "") },
    });
    fireEvent(composerInput(), event);
    await settleComposer();
    await waitFor(() => expect(listbox()).not.toBeNull());
    expect(optionTexts()).toEqual(["/model"]);
  });

  it("never opens while streaming or while an input method is composing", async () => {
    const streaming = render(<Harness streaming />);
    typeInComposer("/");
    await settleComposer();
    expect(listbox()).toBeNull();
    streaming.unmount();

    render(<Harness />);
    fireEvent.compositionStart(composerInput());
    typeInComposer("/");
    await settleComposer();
    expect(listbox()).toBeNull();
    fireEvent.compositionEnd(composerInput());
    await waitFor(() => expect(listbox()).not.toBeNull());
  });

  it("never opens during dictation", async () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Record voice memo" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Stop recording" })).toBeTruthy());
    typeInComposer("/");
    await settleComposer();
    expect(listbox()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Stop recording" }));
    await settleComposer();
  });
});

describe("stage 85: commands", () => {
  it("runs /new once, clears the prompt and saved draft, keeps quotes, and never sends", async () => {
    const newChat = vi.fn();
    const onChange = vi.fn();
    const onSubmit = vi.fn();
    hydrateDrafts("personal", JSON.stringify({ version: 1, drafts: {} }));
    const key = chatDraftKey("chat-1", "main");
    render(
      <Harness
        slash={{ newChat }}
        onChangeSpy={onChange}
        onSubmitSpy={onSubmit}
        quotes={["Keep this quote"]}
        draftKey={key}
      />,
    );
    typeInComposer("/new");
    await waitFor(() => expect(listbox()).not.toBeNull());
    expect(getDraft(key)?.text).toBe("/new");
    pressInComposer("Enter");
    await settleComposer();
    expect(newChat).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith("");
    expect(getDraft(key)).toBeNull();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(listbox()).toBeNull();
    expect(screen.getByText("Keep this quote")).toBeTruthy();
  });

  it.each([
    ["tab", "New tab", "newTab"],
    ["thread", "New thread from the last reply", "newThread"],
    ["search", "Search chats", "search"],
  ] as const)("runs /%s once and clears the prompt", async (name, about, key) => {
    const handler = vi.fn();
    const onChange = vi.fn();
    const onSubmit = vi.fn();
    render(
      <Harness
        slash={{ [key]: handler } as Slash}
        onChangeSpy={onChange}
        onSubmitSpy={onSubmit}
      />,
    );
    typeInComposer(`/${name}`);
    await waitFor(() => expect(listbox()).not.toBeNull());
    expect(optionFor(`/${name}`).textContent).toContain(about);
    pressInComposer("Enter");
    await settleComposer();
    expect(handler).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith("");
    expect(onSubmit).not.toHaveBeenCalled();
    expect(listbox()).toBeNull();
  });

  it("opens this prompt bar's model picker with /model", async () => {
    render(<Harness />);
    expect(screen.getByTestId("model-picker").getAttribute("data-token")).toBe("0");
    typeInComposer("/model");
    await waitFor(() => expect(listbox()).not.toBeNull());
    pressInComposer("Enter");
    await waitFor(() =>
      expect(screen.getByTestId("model-picker").getAttribute("data-token")).toBe("1"),
    );
  });

  it("opens the file picker with /files once", async () => {
    render(<Harness />);
    typeInComposer("/files");
    await waitFor(() => expect(listbox()).not.toBeNull());
    pressInComposer("Enter");
    await waitFor(() => expect(attachmentPick).toHaveBeenCalledTimes(1));
  });

  it("opens Settings with /settings once", async () => {
    const openSettings = vi.fn();
    render(<Harness onOpenSettingsSpy={openSettings} />);
    typeInComposer("/settings");
    await waitFor(() => expect(listbox()).not.toBeNull());
    pressInComposer("Enter");
    expect(openSettings).toHaveBeenCalledTimes(1);
  });
});

describe("stage 85: skills in the menu", () => {
  it("chooses a skill, puts /name with a trailing space, and sends exactly what is shown", async () => {
    vi.mocked(skillsList).mockResolvedValue([
      rawSkill("meeting-notes", "meeting-notes", "Turns a transcript into notes."),
      rawSkill("my_skill", "my_skill", "Uses an underscore."),
    ]);
    const onSubmit = vi.fn();
    render(<Harness onSubmitSpy={onSubmit} />);

    typeInComposer("/meeting");
    await waitFor(() => expect(optionTexts()).toEqual(["/meeting-notes"]));
    pressInComposer("Enter");
    await waitFor(() => expect(composerInput().textContent).toContain("/meeting-notes "));
    expect(onSubmit).not.toHaveBeenCalled();
    typeMoreInComposer("take these notes");
    pressInComposer("Enter");
    await settleComposer();
    expect(onSubmit).toHaveBeenCalledWith("/meeting-notes take these notes");

    cleanup();
    render(<Harness onSubmitSpy={onSubmit} />);
    typeInComposer("/my");
    await waitFor(() => expect(optionTexts()).toEqual(["/my_skill"]));
    pressInComposer("Enter");
    await waitFor(() => expect(composerInput().textContent).toContain("/my_skill "));
    typeMoreInComposer("hello");
    pressInComposer("Enter");
    await settleComposer();
    expect(onSubmit).toHaveBeenLastCalledWith("/my_skill hello");
  });

  it("hides off skills and skills with problems", async () => {
    saveSkillsOff(["off-one"]);
    vi.mocked(skillsList).mockResolvedValue([
      rawSkill("off-one", "off-one", "Off skill."),
      rawSkill("cloudy", "cloudy", "Cloud skill.", true),
      rawSkill("no-desc", "no-desc", ""),
      rawSkill("ok", "ok", "Good skill."),
    ]);
    render(<Harness />);
    typeInComposer("/");
    await waitFor(() => expect(optionTexts()).toContain("/ok"));
    const names = optionTexts();
    expect(names).not.toContain("/off-one");
    expect(names).not.toContain("/cloudy");
    expect(names).not.toContain("/no-desc");
  });

  it("shows Turn on Tools when Tools is off without keeping the menu open by itself", async () => {
    vi.mocked(skillsList).mockResolvedValue([
      rawSkill("meeting-notes", "meeting-notes", "Turns a transcript into notes."),
    ]);
    render(<Harness toolsEnabled={false} />);
    typeInComposer("/meet");
    await waitFor(() => expect(skillsList).toHaveBeenCalled());
    await settleComposer();
    expect(listbox()).toBeNull();

    typeInComposer("/");
    await waitFor(() =>
      expect(screen.getByText("Turn on Tools to use your skills.")).toBeTruthy(),
    );
    expect(optionTexts()).not.toContain("/meeting-notes");
    expect(within(listbox()!).queryByText("/meeting-notes")).toBeNull();
  });

  it("shows This model can't use skills for a model without tools", async () => {
    vi.mocked(skillsList).mockResolvedValue([
      rawSkill("meeting-notes", "meeting-notes", "Turns a transcript into notes."),
    ]);
    render(<Harness model={NO_TOOLS_MODEL} />);
    typeInComposer("/meet");
    await waitFor(() => expect(skillsList).toHaveBeenCalled());
    await settleComposer();
    expect(listbox()).toBeNull();

    typeInComposer("/");
    await waitFor(() => expect(screen.getByText("This model can't use skills.")).toBeTruthy());
    expect(within(listbox()!).queryByText("/meeting-notes")).toBeNull();
  });

  it("shows only commands when reading skills fails", async () => {
    vi.mocked(skillsList).mockRejectedValue(new Error("boom"));
    render(<Harness slash={{ newChat: () => {}, search: () => {} }} />);
    typeInComposer("/");
    await waitFor(() => expect(listbox()).not.toBeNull());
    await settleComposer();
    expect(optionTexts()).toEqual([
      "/new",
      "/model",
      "/files",
      "/search",
      "/settings",
    ]);
    expect(within(listbox()!).queryByText("Skills")).toBeNull();
  });

  it("shows commands at once and adds a late skill without moving the highlighted row", async () => {
    const gate = deferred<RawSkillEntry[]>();
    vi.mocked(skillsList).mockReturnValue(gate.promise);
    render(<Harness slash={{ newChat: () => {}, search: () => {} }} />);
    typeInComposer("/");
    await waitFor(() => expect(listbox()).not.toBeNull());
    expect(optionTexts()).not.toContain("/meeting-notes");
    pressInComposer("ArrowDown");
    expect(activeOption()).toBe("/model");

    await act(async () => {
      gate.resolve([rawSkill("meeting-notes", "meeting-notes", "Notes.")]);
      await Promise.resolve();
    });
    await waitFor(() => expect(optionTexts()).toContain("/meeting-notes"));
    expect(activeOption()).toBe("/model");
    expect(within(listbox()!).getByText("Skills")).toBeTruthy();
  });

  it("reads skills each time the menu opens and gives long skills a full title", async () => {
    const longName = "very-long-skill-name-that-keeps-going-and-going-and-going";
    const description = "Checks a long document for missing costs and odd numbers.";
    vi.mocked(skillsList).mockResolvedValue([
      rawSkill("long", longName, description),
    ]);
    render(<Harness />);
    typeInComposer("/");
    await waitFor(() => expect(skillsList).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(optionTexts()).toContain(`/${longName}`));
    const row = optionFor(`/${longName}`);
    expect(row.getAttribute("title")).toContain(longName);
    expect(row.getAttribute("title")).toContain(description);
    expect(row.querySelector(".rd-slash-name")?.textContent).toBe(`/${longName}`);
    typeInComposer("");
    typeInComposer("/");
    await waitFor(() => expect(skillsList).toHaveBeenCalledTimes(2));
  });
});

describe("stage 85: keys and layout", () => {
  it("highlights the first row on text changes, moves with arrows wrapping and mouse, and chooses with Return or Tab", async () => {
    const newChat = vi.fn();
    const newTab = vi.fn();
    render(
      <Harness slash={{ newChat, newTab, search: () => {} }} />,
    );
    typeInComposer("/");
    await waitFor(() => expect(listbox()).not.toBeNull());
    expect(activeOption()).toBe("/new");
    pressInComposer("ArrowUp");
    expect(activeOption()).toBe("/settings");
    pressInComposer("ArrowDown");
    expect(activeOption()).toBe("/new");
    pressInComposer("ArrowDown");
    expect(activeOption()).toBe("/tab");
    fireEvent.mouseMove(optionFor("/search"));
    expect(activeOption()).toBe("/search");
    pressInComposer("Enter");
    await settleComposer();
    expect(newTab).not.toHaveBeenCalled();
    expect(newChat).not.toHaveBeenCalled();

    typeInComposer("/t");
    await waitFor(() => expect(listbox()).not.toBeNull());
    expect(activeOption()).toBe("/tab");
    pressInComposer("Tab");
    await settleComposer();
    expect(newTab).toHaveBeenCalledTimes(1);
  });

  it("never sends on Return while open, lets Shift+Return edit, and lets Cmd keys work as today", async () => {
    const newChat = vi.fn();
    const onSubmit = vi.fn();
    render(<Harness slash={{ newChat }} onSubmitSpy={onSubmit} />);
    typeInComposer("/");
    await waitFor(() => expect(listbox()).not.toBeNull());
    pressInComposer("Enter");
    await settleComposer();
    expect(newChat).toHaveBeenCalledTimes(1);
    expect(onSubmit).not.toHaveBeenCalled();

    cleanup();
    newChat.mockClear();
    render(<Harness slash={{ newChat }} onSubmitSpy={onSubmit} />);
    typeInComposer("/mo");
    await waitFor(() => expect(listbox()).not.toBeNull());
    pressInComposer("Enter", { shiftKey: true });
    await settleComposer();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(newChat).not.toHaveBeenCalled();
    expect(listbox()).toBeNull();

    cleanup();
    newChat.mockClear();
    render(<Harness slash={{ newChat }} />);
    typeInComposer("/mo");
    await waitFor(() => expect(listbox()).not.toBeNull());
    pressInComposer("b", { metaKey: true });
    await settleComposer();
    expect(newChat).not.toHaveBeenCalled();
    expect(listbox()).not.toBeNull();
  });

  it("handles Escape only when open and stops it from reaching the page", async () => {
    render(<Harness />);
    const onWindowKey = vi.fn();
    window.addEventListener("keydown", onWindowKey);
    typeInComposer("/");
    await waitFor(() => expect(listbox()).not.toBeNull());
    onWindowKey.mockClear();
    pressInComposer("Escape");
    expect(listbox()).toBeNull();
    expect(onWindowKey).not.toHaveBeenCalled();

    pressInComposer("Escape");
    await settleComposer();
    expect(onWindowKey).toHaveBeenCalledTimes(1);
    window.removeEventListener("keydown", onWindowKey);
  });

  it("sets aria attributes on the prompt, keeps focus in it, and puts the menu below when above room is tight", async () => {
    vi.mocked(skillsList).mockResolvedValue([
      rawSkill("meeting-notes", "meeting-notes", "Turns a transcript into notes."),
    ]);
    render(<Harness slash={{ newChat: () => {} }} />);
    typeInComposer("/");
    await waitFor(() => expect(listbox()).not.toBeNull());
    const input = composerInput();
    const box = listbox()!;
    expect(input.getAttribute("aria-expanded")).toBe("true");
    expect(input.getAttribute("aria-controls")).toBe(box.id);
    expect(input.getAttribute("aria-activedescendant")).toBe(optionFor("/new").id);
    expect(box.getAttribute("role")).toBe("listbox");
    expect(box.getAttribute("aria-label")).toBe("Commands and skills");
    expect(document.activeElement).toBe(input);

    const root = input.closest(".t-composer") as HTMLElement;
    const rect = (top: number, bottom: number) =>
      ({
        top,
        bottom,
        left: 100,
        right: 500,
        width: 400,
        height: bottom - top,
        x: 100,
        y: top,
        toJSON: () => ({}),
      }) as DOMRect;
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 640 });
    Object.defineProperty(root, "getBoundingClientRect", {
      configurable: true,
      value: () => rect(100, 200),
    });
    fireEvent(window, new Event("resize"));
    await waitFor(() => expect(box.getAttribute("data-side")).toBe("below"));
    expect(box.style.getPropertyValue("--slash-room")).toBe("432px");

    Object.defineProperty(root, "getBoundingClientRect", {
      configurable: true,
      value: () => rect(400, 500),
    });
    fireEvent(window, new Event("resize"));
    await waitFor(() => expect(box.getAttribute("data-side")).toBeNull());
    expect(box.style.getPropertyValue("--slash-room")).toBe("392px");
  });
});
