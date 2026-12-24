// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import Settings from "./Settings";
import Setup from "./Setup";
import ModelPicker, { clearModelCache } from "./model-picker/ModelPicker";
import { deleteKey, keyStatus, saveKey } from "../ipc/keys";
import { libraryRoot, profilePickFolder, profilesWrite } from "../ipc/library";
import { cancelOpenRouterSignIn, openOpenRouterKeys, openRouterModels, openRouterSignIn } from "../ipc/openrouter";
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

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => {};
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

beforeEach(() => {
  window.localStorage.clear();
  clearModelCache();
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

async function toModelStep(): Promise<void> {
  render(<Setup onComplete={() => {}} />);
  await screen.findByText("~/Documents/Grapple");
  fireEvent.click(screen.getByRole("button", { name: "Use this folder" }));
  await screen.findByRole("heading", { name: "Connect a model" });
}

describe("stage 40: the DeepSeek picker group", () => {
  it("shows the DeepSeek group with Add a key in Settings when no key is saved", async () => {
    const onOpenSettings = vi.fn();
    render(
      <ModelPicker
        value={null}
        onChoose={vi.fn()}
        onOpenSettings={onOpenSettings}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Pick a model/ }));
    const group = await screen.findByRole("group", { name: "DeepSeek" });
    await waitFor(() => expect(within(group).getByText("Add a key in Settings")).toBeTruthy());
    expect(within(group).queryByRole("option")).toBeNull();
    fireEvent.click(within(group).getByRole("button", { name: "Open Settings" }));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it("shows the two labels and prices with a key and picks one", async () => {
    vi.mocked(keyStatus).mockImplementation(async (provider: string) => provider === "deepseek");
    const onChoose = vi.fn();
    render(
      <ModelPicker
        value={{ provider: "deepseek", id: "deepseek-flash" }}
        onChoose={onChoose}
        onOpenSettings={vi.fn()}
      />,
    );
    const button = screen.getByRole("button", { name: /DeepSeek Flash/ });
    expect(button).toBeTruthy();
    fireEvent.click(button);
    const group = await screen.findByRole("group", { name: "DeepSeek" });
    const flash = await within(group).findByRole("option", { name: /DeepSeek Flash/ });
    const pro = within(group).getByRole("option", { name: /DeepSeek V4 Pro/ });
    expect(within(flash).getByText("$0.30 / $1.20")).toBeTruthy();
    expect(within(pro).getByText("$1.32 / $3.96")).toBeTruthy();
    fireEvent.click(pro);
    expect(onChoose).toHaveBeenCalledWith({ provider: "deepseek", id: "deepseek-v4-pro" });
  });
});

describe("stage 40: the DeepSeek key row in Settings", () => {
  it("saves and removes the key without keeping it in the DOM or React state", async () => {
    const saving = deferred();
    vi.mocked(saveKey).mockReturnValue(saving.promise);
    render(<Settings version="0.1.0" />);
    fireEvent.click(screen.getByRole("button", { name: "Models and keys" }));
    await screen.findByRole("button", { name: "Sign in with OpenRouter" });
    fireEvent.click(screen.getByRole("button", { name: /Use your own API keys/ }));

    const input = screen.getByLabelText("DeepSeek API key") as HTMLInputElement;
    expect(input.type).toBe("password");
    expect(input.placeholder).toBe("Paste a key");
    expect(screen.getByText("Get a key at platform.deepseek.com/api_keys")).toBeTruthy();
    expect(document.querySelector("a")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();

    const row = input.closest(".rd-set") as HTMLElement;
    fireEvent.change(input, { target: { value: "sk-TEST-0000" } });
    fireEvent.click(within(row).getByRole("button", { name: "Save" }));

    expect(saveKey).toHaveBeenCalledWith("deepseek", "sk-TEST-0000");
    expect(input.value).toBe("");
    expect(document.body.textContent).not.toContain("sk-TEST-0000");

    await act(async () => {
      saving.resolve();
      await saving.promise;
    });
    expect(await within(row).findByText("Saved")).toBeTruthy();
    fireEvent.click(within(row).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(deleteKey).toHaveBeenCalledWith("deepseek"));
    expect(await within(row).findByRole("button", { name: "Save" })).toBeTruthy();
  });

  it("opens the advanced keys when a DeepSeek key is already saved", async () => {
    vi.mocked(keyStatus).mockImplementation(async (provider: string) => provider === "deepseek");
    render(<Settings version="0.1.0" />);
    fireEvent.click(screen.getByRole("button", { name: "Models and keys" }));
    const row = await waitFor(() => {
      const found = [...document.querySelectorAll<HTMLElement>(".rd-set")].find(
        (item) => item.querySelector(".rd-tx b")?.textContent === "DeepSeek",
      );
      if (!found) throw new Error("No DeepSeek row");
      return found;
    });
    expect(within(row).getByText("Saved")).toBeTruthy();
    expect(row.querySelector("input")).toBeNull();
    expect(within(row).getByRole("button", { name: "Remove" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /Use your own API keys/ }).getAttribute("aria-expanded"),
    ).toBe("true");
  });
});

describe("stage 40: the DeepSeek key row in first launch", () => {
  it("shows the row with its help text, saves the key and counts it as connected", async () => {
    const saving = deferred();
    vi.mocked(saveKey).mockReturnValue(saving.promise);
    await toModelStep();
    fireEvent.click(screen.getByText("Other providers"));

    const input = screen.getByLabelText("DeepSeek API key") as HTMLInputElement;
    expect(input.type).toBe("password");
    expect(screen.getByText("Get a key at platform.deepseek.com/api_keys")).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();

    const row = input.closest(".rd-ob-key") as HTMLElement;
    fireEvent.change(input, { target: { value: "sk-TEST-0000" } });
    fireEvent.click(within(row).getByRole("button", { name: "Save" }));

    expect(saveKey).toHaveBeenCalledWith("deepseek", "sk-TEST-0000");
    expect(input.value).toBe("");
    expect(document.body.textContent).not.toContain("sk-TEST-0000");
    expect(screen.getByRole("button", { name: "Skip for now" })).toBeTruthy();

    await act(async () => {
      saving.resolve();
      await saving.promise;
    });
    expect(await within(row).findByText("Saved")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Start" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Skip for now" })).toBeNull();
  });
});

describe("stage 40 fix: aligned key rows", () => {
  function gridChildren(row: HTMLElement): void {
    expect(row.querySelector(":scope > .label")).toBeTruthy();
    expect(row.querySelector(":scope > .t-field")).toBeTruthy();
    expect(row.querySelector(":scope > .rd-keyrow-acts")).toBeTruthy();
  }

  it("gives every Settings key row a label, field and Save, and keeps the DeepSeek help in its row", async () => {
    render(<Settings version="0.1.0" />);
    fireEvent.click(screen.getByRole("button", { name: "Models and keys" }));
    await screen.findByRole("button", { name: "Sign in with OpenRouter" });
    fireEvent.click(screen.getByRole("button", { name: /Use your own API keys/ }));

    for (const [label, name] of [
      ["Claude API key", "Claude"],
      ["DeepSeek API key", "DeepSeek"],
      ["OpenRouter API key", "OpenRouter"],
    ] as const) {
      const input = screen.getByLabelText(label);
      const row = input.closest(".rd-set") as HTMLElement;
      expect(row).toBeTruthy();
      expect(row.querySelector(".rd-tx b")?.textContent).toBe(name);
      expect(row.querySelector(":scope > .rd-field")).toBe(input);
      expect(within(row).getByRole("button", { name: "Save" })).toBeTruthy();
    }
    const ollama = screen.getByText("Ollama Cloud").closest(".rd-set") as HTMLElement;
    expect(ollama).toBeTruthy();
    expect(ollama.querySelector(".rd-plogo [data-maker-icon='provider-cloud-16']")).toBeTruthy();

    const deepseekRow = screen
      .getByLabelText("DeepSeek API key")
      .closest(".rd-set") as HTMLElement;
    expect(within(deepseekRow).getByText("Get a key at platform.deepseek.com/api_keys")).toBeTruthy();
  });

  it("uses the same key-row markup in first launch", async () => {
    await toModelStep();
    fireEvent.click(screen.getByText("Other providers"));

    for (const label of ["Claude API key", "DeepSeek API key"]) {
      const row = screen.getByLabelText(label).closest(".rd-keyrow") as HTMLElement;
      expect(row).toBeTruthy();
      gridChildren(row);
    }
    const deepseekRow = screen
      .getByLabelText("DeepSeek API key")
      .closest(".rd-keyrow") as HTMLElement;
    const help = screen.getByText("Get a key at platform.deepseek.com/api_keys");
    expect(help.classList.contains("rd-keyrow-note")).toBe(true);
    expect(deepseekRow.contains(help)).toBe(true);
  });
});
