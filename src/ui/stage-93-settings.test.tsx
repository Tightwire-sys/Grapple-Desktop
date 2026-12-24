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

const HELP =
  "Get a key at platform.openai.com/api-keys. It's billed separately from a ChatGPT plan.";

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

describe("stage 93: OpenAI in the picker", () => {
  it("hides the OpenAI group without a key", async () => {
    render(
      <ModelPicker value={null} onChoose={vi.fn()} onOpenSettings={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Pick a model/ }));
    await screen.findByRole("group", { name: "DeepSeek" });
    expect(screen.queryByRole("group", { name: "OpenAI" })).toBeNull();
    expect(screen.queryByRole("option", { name: /GPT-6/ })).toBeNull();
  });

  it("shows OpenAI after Claude, direct with prices and picks a model when a key is saved", async () => {
    vi.mocked(keyStatus).mockImplementation(async (provider: string) =>
      provider === "openai" || provider === "anthropic" || provider === "deepseek",
    );
    const onChoose = vi.fn();
    render(
      <ModelPicker
        value={{ provider: "openai", id: "gpt-6.2-sol" }}
        onChoose={onChoose}
        onOpenSettings={vi.fn()}
      />,
    );
    const button = await screen.findByRole("button", { name: /GPT-6.2 Sol/ });
    expect(button.querySelector('[data-maker-icon="openai"]')).toBeTruthy();
    fireEvent.click(button);
    const group = await screen.findByRole("group", { name: "OpenAI" });
    expect(within(group).getByText("per 1M tokens, in / out")).toBeTruthy();
    const sol = await within(group).findByRole("option", { name: /GPT-6.2 Sol/ });
    expect(within(sol).getByText("$2.00 / $10.00")).toBeTruthy();
    const astra = within(group).getByRole("option", { name: /GPT-6.3 Astra/ });
    expect(within(astra).getByText("$8.00 / $40.00")).toBeTruthy();
    const terra = within(group).getByRole("option", { name: /GPT-6.1 Terra/ });
    expect(within(terra).getByText("$1.00 / $5.00")).toBeTruthy();
    const luna = within(group).getByRole("option", { name: /GPT-6 Luna/ });
    expect(within(luna).getByText("$0.10 / $0.50")).toBeTruthy();
    const groups = screen.getAllByRole("group").map((item) => item.getAttribute("aria-label"));
    expect(groups.indexOf("Claude, direct")).toBeLessThan(groups.indexOf("OpenAI"));
    expect(groups.indexOf("OpenAI")).toBeLessThan(groups.indexOf("DeepSeek"));
    fireEvent.click(sol);
    expect(onChoose).toHaveBeenCalledWith({ provider: "openai", id: "gpt-6.2-sol" });
  });
});

describe("stage 93: OpenAI key row in Settings", () => {
  it("sits between Anthropic and DeepSeek, saves and removes the key with its help text", async () => {
    const saving = deferred();
    vi.mocked(saveKey).mockReturnValue(saving.promise);
    render(<Settings version="0.1.0" />);
    fireEvent.click(screen.getByRole("button", { name: "Models and keys" }));
    await screen.findByRole("button", { name: "Sign in with OpenRouter" });
    fireEvent.click(screen.getByRole("button", { name: /Use your own API keys/ }));

    const input = screen.getByLabelText("OpenAI API key") as HTMLInputElement;
    expect(input.type).toBe("password");
    expect(input.placeholder).toBe("Paste a key");
    expect(screen.getByText(HELP)).toBeTruthy();
    expect(document.querySelector("a")).toBeNull();
    const order = screen
      .getAllByLabelText(/API key$/)
      .map((input) => input.getAttribute("aria-label"));
    expect(order).toEqual([
      "Claude API key",
      "OpenAI API key",
      "DeepSeek API key",
      "OpenRouter API key",
    ]);

    const row = input.closest(".rd-set") as HTMLElement;
    fireEvent.change(input, { target: { value: "sk-TEST-0000" } });
    fireEvent.click(within(row).getByRole("button", { name: "Save" }));
    expect(saveKey).toHaveBeenCalledWith("openai", "sk-TEST-0000");
    expect(input.value).toBe("");
    expect(document.body.textContent).not.toContain("sk-TEST-0000");
    await act(async () => {
      saving.resolve();
      await saving.promise;
    });
    expect(await within(row).findByText("Saved")).toBeTruthy();
    fireEvent.click(within(row).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(deleteKey).toHaveBeenCalledWith("openai"));
    expect(await within(row).findByRole("button", { name: "Save" })).toBeTruthy();
  });

  it("opens the advanced keys when an OpenAI key is already saved", async () => {
    vi.mocked(keyStatus).mockImplementation(async (provider: string) => provider === "openai");
    render(<Settings version="0.1.0" />);
    fireEvent.click(screen.getByRole("button", { name: "Models and keys" }));
    const row = await waitFor(() => {
      const found = [...document.querySelectorAll<HTMLElement>(".rd-set")].find(
        (item) => item.querySelector(".rd-tx b")?.textContent === "OpenAI",
      );
      if (!found) throw new Error("No OpenAI row");
      return found;
    });
    expect(within(row).getByText("Saved")).toBeTruthy();
  });
});

describe("stage 93: OpenAI key row in first launch", () => {
  it("sits between Claude and DeepSeek, saves the key and counts it as connected", async () => {
    const saving = deferred();
    vi.mocked(saveKey).mockReturnValue(saving.promise);
    await toModelStep();
    fireEvent.click(screen.getByText("Other providers"));

    const labels = [...document.querySelectorAll(".rd-ob-key .label")].map(
      (item) => item.textContent,
    );
    expect(labels).toEqual(["Claude", "OpenAI", "DeepSeek"]);
    const input = screen.getByLabelText("OpenAI API key") as HTMLInputElement;
    expect(input.type).toBe("password");
    expect(screen.getByText(HELP)).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
    const row = input.closest(".rd-ob-key") as HTMLElement;
    fireEvent.change(input, { target: { value: "sk-TEST-0000" } });
    fireEvent.click(within(row).getByRole("button", { name: "Save" }));
    expect(saveKey).toHaveBeenCalledWith("openai", "sk-TEST-0000");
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
