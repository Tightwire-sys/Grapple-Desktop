// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import ModelPicker, { clearModelCache } from "./model-picker/ModelPicker";
import { keyStatus } from "../ipc/keys";
import { ollamaModels } from "../ipc/ollama";
import { openRouterModels } from "../ipc/openrouter";

vi.mock("../ipc/keys", () => ({
  keyStatus: vi.fn(),
  saveKey: vi.fn(),
  deleteKey: vi.fn(),
}));
vi.mock("../ipc/ollama", () => ({
  ollamaModels: vi.fn(),
  ollamaShow: vi.fn().mockResolvedValue({ capabilities: [], thinkLevels: [], thinkDefault: null }),
  openOllamaKeys: vi.fn(),
}));
vi.mock("../ipc/openrouter", () => ({
  openRouterModels: vi.fn(),
  openRouterSignIn: vi.fn(),
  cancelOpenRouterSignIn: vi.fn(),
  openOpenRouterKeys: vi.fn(),
}));

const LOCAL = JSON.stringify({
  models: [
    {
      name: "llama3.3:70b",
      model: "llama3.3:70b",
      details: { family: "llama", parameter_size: "70B" },
    },
    {
      name: "gpt-oss:120b-cloud",
      model: "gpt-oss:120b-cloud",
      remote_model: "gpt-oss:120b",
      remote_host: "https://ollama.com",
    },
    { name: "my-notes-tuned:latest", model: "my-notes-tuned:latest" },
  ],
});

const CLOUD = JSON.stringify({
  models: [{ name: "gpt-oss:120b", model: "gpt-oss:120b" }],
});

const OPENROUTER = JSON.stringify({
  data: [
    {
      id: "deepseek/deepseek-v4",
      name: "DeepSeek: DeepSeek V4",
      pricing: { prompt: "0.00000027", completion: "0.0000011" },
    },
  ],
});

function renderPicker() {
  render(
    <ModelPicker
      value={{ provider: "demo", id: "grapple-demo" }}
      onChoose={vi.fn()}
      onOpenSettings={vi.fn()}
    />,
  );
}

async function openPicker() {
  fireEvent.click(screen.getByRole("button", { name: /Demo/ }));
  return screen.getByRole("combobox", { name: "Search models" });
}

beforeEach(() => {
  window.localStorage.clear();
  clearModelCache();
  vi.mocked(keyStatus).mockResolvedValue(true);
  vi.mocked(ollamaModels).mockImplementation(async (target: "local" | "cloud") =>
    target === "local" ? LOCAL : CLOUD,
  );
  vi.mocked(openRouterModels).mockResolvedValue(OPENROUTER);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("the picker's Ollama groups", () => {
  it("orders the groups On this Mac, Ollama Cloud, OpenRouter, Claude direct, OpenAI, DeepSeek", async () => {
    renderPicker();
    await openPicker();
    await screen.findByRole("option", { name: /llama3.3:70b/ });

    expect(screen.getAllByRole("group").map((group) => group.getAttribute("aria-label"))).toEqual([
      "On this Mac",
      "Ollama Cloud",
      "OpenRouter",
      "Claude, direct",
      "OpenAI",
      "DeepSeek",
    ]);
  });

  it("shows Free for a local model and its cloud price for a remote one", async () => {
    renderPicker();
    await openPicker();

    expect((await screen.findByRole("option", { name: /llama3.3:70b/ })).textContent).toContain(
      "Free",
    );
    expect(
      (await screen.findByRole("option", { name: /gpt-oss:120b-cloud/ })).textContent,
    ).toContain("$0.15 / $0.60");
  });

  it("shows the chip for an unknown maker", async () => {
    renderPicker();
    await openPicker();

    const option = await screen.findByRole("option", { name: /my-notes-tuned/ });
    expect(option.querySelector('[data-maker-icon="model-16"]')).toBeTruthy();
  });

  it("says Ollama is not running and Try again then shows the models", async () => {
    vi.mocked(ollamaModels).mockRejectedValue({ kind: "ollama_not_running", message: "down" });
    renderPicker();
    await openPicker();

    expect(
      await screen.findByText(
        "Start Ollama on this Mac to use models that run here, free and private.",
      ),
    ).toBeTruthy();

    vi.mocked(ollamaModels).mockResolvedValue(LOCAL);
    const local = screen.getByRole("group", { name: "On this Mac" });
    fireEvent.click(within(local).getByRole("button", { name: "Try loading Ollama models again" }));

    expect(await screen.findByRole("option", { name: /llama3.3:70b/ })).toBeTruthy();
  });

  it("says Ollama is running with no models", async () => {
    vi.mocked(ollamaModels).mockResolvedValue('{"models":[]}');
    renderPicker();
    await openPicker();

    expect(
      await screen.findByText(/Ollama is running but has no models yet/),
    ).toBeTruthy();
  });

  it("asks for an Ollama Cloud key instead of rows when there is none", async () => {
    vi.mocked(keyStatus).mockImplementation(async (provider: string) => provider !== "ollama-cloud");
    renderPicker();
    await openPicker();

    expect(
      await screen.findByText(
        "Add an Ollama Cloud key in Settings to use Ollama's big open models.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open Settings" })).toBeTruthy();
    await waitFor(() =>
      expect(screen.queryByRole("option", { name: /gpt-oss:120b$/ })).toBeNull(),
    );
  });

  it("shows Not listed for a cloud model missing from the price file", async () => {
    vi.mocked(ollamaModels).mockImplementation(async (target: "local" | "cloud") =>
      target === "local" ? LOCAL : JSON.stringify({ models: [{ name: "totally-new-model" }] }),
    );
    renderPicker();
    await openPicker();

    expect(
      (await screen.findByRole("option", { name: /totally-new-model/ })).textContent,
    ).toContain("Not listed");
  });

  it("shows a load failure for Ollama Cloud with Try again", async () => {
    vi.mocked(ollamaModels).mockImplementation(async (target: "local" | "cloud") => {
      if (target === "cloud") throw { kind: "network", message: "down" };
      return LOCAL;
    });
    renderPicker();
    await openPicker();

    expect(await screen.findByText("Couldn't load Ollama Cloud's models.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try loading Ollama Cloud models again" })).toBeTruthy();
  });
});
