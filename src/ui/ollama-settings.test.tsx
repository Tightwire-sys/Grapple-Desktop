// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import Settings from "./Settings";
import { deleteKey, keyStatus, saveKey } from "../ipc/keys";
import { libraryRoot } from "../ipc/library";
import { ollamaModels, openOllamaKeys } from "../ipc/ollama";
import {
  cancelOpenRouterSignIn,
  openOpenRouterKeys,
} from "../ipc/openrouter";

vi.mock("../ipc/keys", () => ({
  keyStatus: vi.fn(),
  saveKey: vi.fn(),
  deleteKey: vi.fn(),
}));
vi.mock("../ipc/library", () => ({ libraryRoot: vi.fn() }));
vi.mock("../ipc/ollama", () => ({
  ollamaModels: vi.fn(),
  ollamaShow: vi.fn().mockResolvedValue({ capabilities: [], thinkLevels: [], thinkDefault: null }),
  invalidateOllamaModels: vi.fn(),
  openOllamaKeys: vi.fn(),
  profilesRead: vi.fn(),
  profilesWrite: vi.fn(),
  profilePickFolder: vi.fn(),
  settingsRead: vi.fn(),
  settingsWrite: vi.fn(),
}));
vi.mock("../ipc/openrouter", () => ({
  openRouterSignIn: vi.fn(),
  cancelOpenRouterSignIn: vi.fn(),
  openOpenRouterKeys: vi.fn(),
  openRouterModels: vi.fn(),
}));

const TAGS = JSON.stringify({
  models: [{ name: "a" }, { name: "b" }, { name: "c" }],
});

beforeEach(() => {
  window.localStorage.clear();
  vi.mocked(libraryRoot).mockResolvedValue("/Users/test/Documents/Grapple");
  vi.mocked(keyStatus).mockResolvedValue(false);
  vi.mocked(saveKey).mockResolvedValue(undefined);
  vi.mocked(deleteKey).mockResolvedValue(undefined);
  vi.mocked(cancelOpenRouterSignIn).mockResolvedValue(undefined);
  vi.mocked(openOpenRouterKeys).mockResolvedValue(undefined);
  vi.mocked(openOllamaKeys).mockResolvedValue(undefined);
  vi.mocked(ollamaModels).mockResolvedValue(TAGS);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function openModels(): void {
  fireEvent.click(screen.getByRole("button", { name: "Models and keys" }));
}

describe("the Ollama on this Mac row", () => {
  it("shows Not running, then Running with a count after Check again", async () => {
    vi.mocked(ollamaModels).mockRejectedValueOnce({ kind: "ollama_not_running" });
    render(<Settings version="0.1.0" />);
    openModels();

    expect(await screen.findByText("Not running")).toBeTruthy();
    vi.mocked(ollamaModels).mockResolvedValue(TAGS);
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));

    expect(await screen.findByText("Running, 3 models")).toBeTruthy();
  });
});

describe("the Ollama Cloud key row", () => {
  it("offers Get a key and Add key with no key saved", async () => {
    render(<Settings version="0.1.0" />);
    openModels();
    await screen.findByRole("button", { name: "Get a key" });

    fireEvent.click(screen.getByRole("button", { name: "Get a key" }));
    expect(openOllamaKeys).toHaveBeenCalled();
  });

  it("saves a key from the field, clears it, and never leaves it in the page", async () => {
    const KEY = "ollama-TEST-0000";
    render(<Settings version="0.1.0" />);
    openModels();
    fireEvent.click(await screen.findByRole("button", { name: "Add key" }));
    const input = (await screen.findByLabelText("Ollama Cloud key")) as HTMLInputElement;
    fireEvent.change(input, { target: { value: KEY } });

    await act(async () => {
      const row = input.closest(".rd-set") as HTMLElement;
      fireEvent.click(within(row).getByRole("button", { name: "Save key" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(saveKey).toHaveBeenCalledWith("ollama-cloud", KEY);
    expect(input.value).toBe("");
    expect(new XMLSerializer().serializeToString(document.body)).not.toContain(KEY);
    expect(await screen.findByText("Key saved")).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Remove" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(deleteKey).toHaveBeenCalledWith("ollama-cloud");
    expect(await screen.findByRole("button", { name: "Add key" })).toBeTruthy();
  });

  it("saves on Enter and cancels on Escape", async () => {
    render(<Settings version="0.1.0" />);
    openModels();
    fireEvent.click(await screen.findByRole("button", { name: "Add key" }));
    const first = (await screen.findByLabelText("Ollama Cloud key")) as HTMLInputElement;
    fireEvent.change(first, { target: { value: "ollama-TEST-1111" } });
    await act(async () => {
      fireEvent.keyDown(first, { key: "Enter" });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(saveKey).toHaveBeenCalledWith("ollama-cloud", "ollama-TEST-1111");

    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    await screen.findByRole("button", { name: "Add key" });
    fireEvent.click(screen.getByRole("button", { name: "Add key" }));
    const second = (await screen.findByLabelText("Ollama Cloud key")) as HTMLInputElement;
    fireEvent.keyDown(second, { key: "Escape" });
    await waitFor(() => expect(screen.queryByLabelText("Ollama Cloud key")).toBeNull());
    expect(saveKey).toHaveBeenCalledTimes(1);
  });

  it("Cancel closes the field without saving", async () => {
    render(<Settings version="0.1.0" />);
    openModels();
    fireEvent.click(await screen.findByRole("button", { name: "Add key" }));
    const field = await screen.findByLabelText("Ollama Cloud key");
    const row = field.closest(".rd-set") as HTMLElement;
    fireEvent.click(within(row).getByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(screen.queryByLabelText("Ollama Cloud key")).toBeNull());
    expect(saveKey).not.toHaveBeenCalled();
  });
});
