// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import Setup from "./Setup";
import { parseMemory } from "../core/memory";
import { keyStatus, saveKey } from "../ipc/keys";
import {
  libraryRoot,
  memoryRead,
  memoryWrite,
  profilePickFolder,
  profilesWrite,
} from "../ipc/library";
import { cancelOpenRouterSignIn, openRouterSignIn } from "../ipc/openrouter";
import { ollamaModels, openOllamaDownload } from "../ipc/ollama";
import { setupCheckFolder, setupPrepareFolder } from "../ipc/setup";

vi.mock("../ipc/keys", () => ({
  keyStatus: vi.fn(),
  saveKey: vi.fn(),
  deleteKey: vi.fn(),
}));
vi.mock("../ipc/library", () => ({
  libraryRoot: vi.fn(),
  libraryReadBytes: vi.fn(),
  profilesWrite: vi.fn(),
  profilePickFolder: vi.fn(),
  memoryRead: vi.fn(),
  memoryWrite: vi.fn(),
}));
vi.mock("../ipc/openrouter", () => ({
  openRouterSignIn: vi.fn(),
  cancelOpenRouterSignIn: vi.fn(),
  openOpenRouterKeys: vi.fn(),
  openRouterModels: vi.fn(),
}));
vi.mock("../ipc/ollama", () => ({
  ollamaModels: vi.fn(),
  ollamaShow: vi.fn(),
  invalidateOllamaModels: vi.fn(),
  openOllamaKeys: vi.fn(),
  openOllamaDownload: vi.fn(),
}));
vi.mock("../ipc/setup", () => ({
  getSetupStatus: vi.fn(),
  setupCheckFolder: vi.fn(),
  setupPrepareFolder: vi.fn(),
}));

const ROOT = "/Users/test/Documents/Grapple";
const NAME_LABEL = "What should models call you?";
const FAILED_NOTE = "Grapple couldn't save your name. Add it in the Memory tab.";

let memoryText = "";
let memoryWrites: string[] = [];

beforeEach(() => {
  memoryText = "";
  memoryWrites = [];
  vi.mocked(libraryRoot).mockResolvedValue(ROOT);
  vi.mocked(setupCheckFolder).mockResolvedValue({ existing: false, chats: 0 });
  vi.mocked(setupPrepareFolder).mockResolvedValue({ existing: false, chats: 0 });
  vi.mocked(profilePickFolder).mockResolvedValue(null);
  vi.mocked(profilesWrite).mockResolvedValue(undefined);
  vi.mocked(memoryRead).mockImplementation(async () => memoryText);
  vi.mocked(memoryWrite).mockImplementation(async (contents: string) => {
    memoryWrites.push(contents);
    memoryText = contents;
  });
  vi.mocked(keyStatus).mockResolvedValue(false);
  vi.mocked(saveKey).mockResolvedValue(undefined);
  vi.mocked(openRouterSignIn).mockResolvedValue(undefined);
  vi.mocked(cancelOpenRouterSignIn).mockResolvedValue(undefined);
  vi.mocked(openOllamaDownload).mockResolvedValue(undefined);
  vi.mocked(ollamaModels).mockRejectedValue({ kind: "ollama_not_running", message: "not running" });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

async function chooseFolderWithName(name: string): Promise<void> {
  await screen.findByText("~/Documents/Grapple");
  const field = screen.getByLabelText(NAME_LABEL) as HTMLInputElement;
  fireEvent.change(field, { target: { value: name } });
  fireEvent.click(screen.getByRole("button", { name: "Use this folder" }));
}

describe("stage 44: your name as the first memory", () => {
  it("shows the optional name field under the folder note, above the actions", async () => {
    render(<Setup onComplete={() => {}} />);
    await screen.findByText("~/Documents/Grapple");
    const field = screen.getByLabelText(NAME_LABEL) as HTMLInputElement;
    expect(field.id).toBe("ob-name");
    expect(field.className).toBe("t-field");
    expect(field.type).toBe("text");
    expect(field.getAttribute("autocomplete")).toBe("given-name");
    expect(field.getAttribute("spellcheck")).toBe("false");
    expect(field.getAttribute("autocorrect")).toBe("off");
    expect(field.placeholder).toBe("Your name");
    expect(
      screen.getByText(
        "Saved as your first memory and sent to every model. Change or remove it in the Memory tab.",
      ).className,
    ).toBe("rd-ob-note");
    const wrapper = field.closest(".rd-ob-name");
    expect(wrapper?.querySelector("label")?.textContent).toBe(NAME_LABEL);
    const note = screen.getByText("You can move it later in Settings.");
    const acts = screen.getByRole("button", { name: "Use this folder" }).closest(".rd-ob-acts");
    expect(
      note.compareDocumentPosition(wrapper!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      wrapper!.compareDocumentPosition(acts!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("saves the name as the first fact in memory.md", async () => {
    render(<Setup onComplete={() => {}} />);
    await chooseFolderWithName("Robin");
    await screen.findByRole("heading", { name: "Connect a model" });

    expect(memoryWrites).toEqual(["# Memory\n\n- My name is Robin.\n"]);
    expect(parseMemory(memoryText).facts.map((fact) => fact.text)).toEqual([
      "My name is Robin.",
    ]);
    expect(screen.queryByText(FAILED_NOTE)).toBeNull();
  });

  it("writes nothing when the name field is left empty", async () => {
    render(<Setup onComplete={() => {}} />);
    await screen.findByText("~/Documents/Grapple");
    fireEvent.click(screen.getByRole("button", { name: "Use this folder" }));
    await screen.findByRole("heading", { name: "Connect a model" });

    expect(memoryWrite).not.toHaveBeenCalled();
    expect(memoryText).toBe("");
  });

  it("cleans surrounding and doubled spaces and keeps the case", async () => {
    render(<Setup onComplete={() => {}} />);
    await chooseFolderWithName("  rObIn   Field  ");
    await screen.findByRole("heading", { name: "Connect a model" });

    expect(parseMemory(memoryText).facts.map((fact) => fact.text)).toEqual([
      "My name is rObIn Field.",
    ]);
  });

  it("keeps existing facts in order and appends the name at the end", async () => {
    memoryText = "# Memory\n\n- I prefer metric units.\n- I use Zotero.\n";
    render(<Setup onComplete={() => {}} />);
    expect(await screen.findByLabelText(NAME_LABEL)).toBeTruthy();
    await chooseFolderWithName("Robin");
    await screen.findByRole("heading", { name: "Connect a model" });

    expect(parseMemory(memoryText).facts.map((fact) => fact.text)).toEqual([
      "I prefer metric units.",
      "I use Zotero.",
      "My name is Robin.",
    ]);
    expect(memoryText.startsWith("# Memory\n\n- I prefer metric units.\n- I use Zotero.\n")).toBe(true);
  });

  it("does not add the name twice when it is already saved", async () => {
    memoryText = "# Memory\n\n- I prefer metric units.\n- My name is Robin.\n";
    render(<Setup onComplete={() => {}} />);
    await chooseFolderWithName("Robin");
    await screen.findByRole("heading", { name: "Connect a model" });

    expect(memoryWrite).not.toHaveBeenCalled();
    expect(parseMemory(memoryText).facts.map((fact) => fact.text)).toEqual([
      "I prefer metric units.",
      "My name is Robin.",
    ]);
  });

  it("still reaches step 2 and shows the note when the memory write fails", async () => {
    vi.mocked(memoryWrite).mockRejectedValue({ kind: "internal", message: "denied" });
    render(<Setup onComplete={() => {}} />);
    await chooseFolderWithName("Robin");
    await screen.findByRole("heading", { name: "Connect a model" });

    const note = screen.getByText(FAILED_NOTE);
    expect(note.className).toBe("rd-ob-note");
    expect(profilesWrite).toHaveBeenCalledTimes(1);
  });

  it("writes no memory when preparing the folder fails", async () => {
    vi.mocked(setupPrepareFolder).mockRejectedValue({ kind: "internal", message: "denied" });
    render(<Setup onComplete={() => {}} />);
    await chooseFolderWithName("Robin");

    expect(
      await screen.findByText("Grapple can't write to this folder. Choose another."),
    ).toBeTruthy();
    expect(memoryWrite).not.toHaveBeenCalled();
    expect(screen.queryByRole("heading", { name: "Connect a model" })).toBeNull();
  });

  it("has section 35 in readout.css", () => {
    const css = readFileSync(`${process.cwd()}/src/ui/styles/readout.css`, "utf8");
    expect(css).toContain(".rd-ob-name { display: grid; gap: 8px; margin-top: 28px; }");
    expect(css).toContain(".rd-ob-name .rd-ob-note { margin: 0; }");
  });
});
