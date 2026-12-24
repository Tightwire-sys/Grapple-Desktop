// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import Settings from "./Settings";
import Setup from "./Setup";
import { deleteKey, keyStatus, saveKey } from "../ipc/keys";
import { libraryRoot, profilePickFolder, profilesWrite } from "../ipc/library";
import { cancelOpenRouterSignIn, openOpenRouterKeys, openRouterModels, openRouterSignIn } from "../ipc/openrouter";
import { ollamaModels, openOllamaDownload } from "../ipc/ollama";
import { setupCheckFolder, setupPrepareFolder } from "../ipc/setup";
import { parseCssRules } from "./test-utils/css";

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
}));
vi.mock("../ipc/openrouter", () => ({
  openRouterModels: vi.fn(),
  openRouterSignIn: vi.fn(),
  cancelOpenRouterSignIn: vi.fn(),
  openOpenRouterKeys: vi.fn(),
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

async function toModelStep(): Promise<void> {
  render(<Setup onComplete={() => {}} />);
  await screen.findByText("~/Documents/Grapple");
  fireEvent.click(screen.getByRole("button", { name: "Use this folder" }));
  await screen.findByRole("heading", { name: "Connect a model" });
}

function keyRow(label: string): HTMLElement {
  const row = [...document.querySelectorAll<HTMLElement>(".rd-set")].find((item) => {
    if (item.querySelector(".rd-tx b")?.textContent !== label) return false;
    return (
      item.querySelector(":scope > .rd-field") !== null ||
      [...item.querySelectorAll(":scope > button")].some(
        (button) => button.textContent === "Remove",
      )
    );
  });
  if (!row) throw new Error(`No key row ${label}`);
  return row;
}

function openModelsAndKeys(): void {
  fireEvent.click(screen.getByRole("button", { name: "Models and keys" }));
}

beforeEach(() => {
  window.localStorage.clear();
  vi.mocked(libraryRoot).mockResolvedValue("/Users/test/Documents/Grapple");
  vi.mocked(profilePickFolder).mockResolvedValue(null);
  vi.mocked(profilesWrite).mockResolvedValue(undefined);
  vi.mocked(setupCheckFolder).mockResolvedValue({ existing: false, chats: 0 });
  vi.mocked(setupPrepareFolder).mockResolvedValue({ existing: false, chats: 0 });
  vi.mocked(keyStatus).mockResolvedValue(false);
  vi.mocked(saveKey).mockResolvedValue(undefined);
  vi.mocked(deleteKey).mockResolvedValue(undefined);
  vi.mocked(cancelOpenRouterSignIn).mockResolvedValue(undefined);
  vi.mocked(openRouterSignIn).mockResolvedValue(undefined);
  vi.mocked(openOpenRouterKeys).mockResolvedValue(undefined);
  vi.mocked(openRouterModels).mockResolvedValue('{"data":[]}');
  vi.mocked(ollamaModels).mockRejectedValue({ kind: "ollama_not_running", message: "not running" });
  vi.mocked(openOllamaDownload).mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("stage 43: Settings key rows", () => {
  it("shows no input for a saved row, just Saved and Remove", async () => {
    vi.mocked(keyStatus).mockImplementation(async (provider: string) => provider === "anthropic");
    render(<Settings version="0.1.0" />);
    openModelsAndKeys();
    await screen.findByRole("button", { name: "Sign in with OpenRouter" });

    const row = keyRow("Claude");
    expect(row.querySelector("input")).toBeNull();
    expect(within(row).getByText("Saved")).toBeTruthy();
    expect(within(row).getByRole("button", { name: "Remove" })).toBeTruthy();

    fireEvent.click(within(row).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(deleteKey).toHaveBeenCalledWith("anthropic"));
    const restored = keyRow("Claude");
    const input = restored.querySelector("input") as HTMLInputElement;
    expect(input).toBeTruthy();
    expect(input.placeholder).toBe("Paste a key");
    expect(restored.textContent).not.toContain("Saved");
  });

  it("gives every empty key field the settings placeholder", async () => {
    render(<Settings version="0.1.0" />);
    openModelsAndKeys();
    await screen.findByRole("button", { name: "Sign in with OpenRouter" });
    fireEvent.click(screen.getByRole("button", { name: /Use your own API keys/ }));

    for (const label of ["Claude", "DeepSeek", "OpenRouter"]) {
      const input = keyRow(label).querySelector("input") as HTMLInputElement;
      expect(input.placeholder).toBe("Paste a key");
    }
    expect(screen.queryByPlaceholderText("sk-ant-…")).toBeNull();
    expect(screen.queryByPlaceholderText("sk-…")).toBeNull();
    expect(screen.queryByPlaceholderText("sk-or-…")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Add key" }));
    const ollamaInput = (await screen.findByLabelText("Ollama Cloud key")) as HTMLInputElement;
    expect(ollamaInput.placeholder).toBe("Paste key here");
  });

  it("lays out Ollama Cloud as a provider row with the cloud mark and its sub-line", async () => {
    render(<Settings version="0.1.0" />);
    openModelsAndKeys();
    await screen.findByRole("button", { name: "Sign in with OpenRouter" });

    const label = screen.getByText("Ollama Cloud");
    const row = label.closest(".rd-set") as HTMLElement;
    expect(row).toBeTruthy();
    expect(row.querySelector(".rd-tx b")?.textContent).toBe("Ollama Cloud");
    const mark = row.querySelector(".rd-plogo");
    expect(mark?.querySelector('[data-maker-icon="provider-cloud-16"]')).toBeTruthy();
    const sec = row.querySelector(".rd-tx span");
    expect(sec?.textContent).toBe("Big open models, billed by Ollama.");
  });

  it("reveals the Ollama Cloud field with Add key and hides it with Cancel", async () => {
    render(<Settings version="0.1.0" />);
    openModelsAndKeys();
    fireEvent.click(await screen.findByRole("button", { name: "Add key" }));
    const input = (await screen.findByLabelText("Ollama Cloud key")) as HTMLInputElement;
    expect(input.closest(".rd-set")).not.toBe(
      screen.getByText("Ollama Cloud").closest(".rd-set"),
    );
    const fieldRow = input.closest(".rd-set") as HTMLElement;
    fireEvent.click(within(fieldRow).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByLabelText("Ollama Cloud key")).toBeNull());
    expect(screen.getByRole("button", { name: "Add key" })).toBeTruthy();
  });

  it("shows Remove on OpenRouter's saved row and signs the card out when removed", async () => {
    vi.mocked(keyStatus).mockImplementation(async (provider: string) => provider === "openrouter");
    render(<Settings version="0.1.0" />);
    openModelsAndKeys();
    await screen.findByRole("button", { name: "Sign out" });

    const row = keyRow("OpenRouter");
    expect(row.querySelector("input")).toBeNull();
    expect(within(row).getByText("Saved")).toBeTruthy();
    fireEvent.click(within(row).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(deleteKey).toHaveBeenCalledWith("openrouter"));
    expect(await screen.findByRole("button", { name: "Sign in with OpenRouter" })).toBeTruthy();
  });

  it("keeps the status on one line in these rows", () => {
    const rules = parseCssRules(readFileSync(`${process.cwd()}/src/ui/styles/readout.css`, "utf8"));
    const found = rules.some((rule) => {
      const selectors = rule.selector.split(",").map((part) => part.trim());
      if (!selectors.some((selector) => selector.includes(".t-status"))) return false;
      const props = new Map(rule.declarations.map((item) => [item.property, item.value]));
      return props.get("white-space") === "nowrap";
    });
    expect(found).toBe(true);
  });

  it("applies the same rules in first launch's Other providers", async () => {
    await toModelStep();
    fireEvent.click(screen.getByText("Other providers"));

    const fields = screen.getAllByPlaceholderText("Paste key here") as HTMLInputElement[];
    expect(fields).toHaveLength(3);
    const claude = fields[0]!;
    expect(claude.placeholder).toBe("Paste key here");
    expect(screen.queryByPlaceholderText("Paste an Anthropic API key")).toBeNull();

    const row = claude.closest(".rd-keyrow") as HTMLElement;
    fireEvent.change(claude, { target: { value: "sk-ant-TEST-0000" } });
    await act(async () => {
      fireEvent.click(within(row).getByRole("button", { name: "Save" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(await within(row).findByText("Saved")).toBeTruthy();
    expect(row.querySelector("input")).toBeNull();
    expect(within(row).getByRole("button", { name: "Remove" })).toBeTruthy();
  });
});
