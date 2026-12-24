// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import ModelPicker, { clearModelCache } from "./ModelPicker";
import { keyStatus } from "../../ipc/keys";
import { ollamaModels } from "../../ipc/ollama";
import { openRouterModels } from "../../ipc/openrouter";
import type { ModelRef } from "../../core/types";

vi.mock("../../ipc/keys", () => ({
  keyStatus: vi.fn(),
  saveKey: vi.fn(),
  deleteKey: vi.fn(),
}));
vi.mock("../../ipc/ollama", () => ({
  ollamaModels: vi.fn(),
  openOllamaKeys: vi.fn(),
}));
vi.mock("../../ipc/openrouter", () => ({
  openRouterModels: vi.fn(),
  openRouterSignIn: vi.fn(),
  cancelOpenRouterSignIn: vi.fn(),
  openOpenRouterKeys: vi.fn(),
}));

const EIGHT = JSON.stringify({
  data: Array.from({ length: 8 }, (_, index) => ({
    id: `vendor/model-${index}`,
    name: `Model ${index}`,
    pricing: { prompt: "0.000001", completion: "0.000002" },
  })),
});

function renderPicker(value: ModelRef = { provider: "demo", id: "grapple-demo" }) {
  render(
    <ModelPicker value={value} onChoose={vi.fn()} onOpenSettings={vi.fn()} />,
  );
}

async function openPicker() {
  fireEvent.click(screen.getByRole("button", { name: /▾/ }));
  return screen.getByRole("combobox", { name: "Search models" });
}

function group(name: string): HTMLElement {
  return screen.getByRole("group", { name });
}

function names(container: HTMLElement): string[] {
  return within(container)
    .getAllByRole("option")
    .map((option) => option.querySelector(".t-picker-name")?.textContent ?? "");
}

beforeEach(() => {
  clearModelCache();
  window.localStorage.clear();
  vi.mocked(keyStatus).mockImplementation(async (provider: string) => provider === "openrouter");
  vi.mocked(ollamaModels).mockResolvedValue('{"models":[]}');
  vi.mocked(openRouterModels).mockResolvedValue(EIGHT);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  window.localStorage.clear();
});

describe("the ranked model picker", () => {
  it("shows five rows and Show all 8 for a group with 8 models", async () => {
    renderPicker();
    await openPicker();
    await screen.findByRole("option", { name: /Model 0/ });

    const openrouter = group("OpenRouter");
    expect(names(openrouter)).toEqual([
      "Model 0",
      "Model 1",
      "Model 2",
      "Model 3",
      "Model 4",
      "Show all 8",
    ]);
  });

  it("expands the group when Enter lands on Show all", async () => {
    renderPicker();
    const search = await openPicker();
    await screen.findByRole("option", { name: /Model 0/ });

    // Five OpenRouter rows, then Show all 8.
    for (let press = 0; press < 7; press += 1) {
      fireEvent.keyDown(search, { key: "ArrowDown" });
    }
    expect(document.getElementById("model-option-5")?.textContent).toContain("Show all 8");
    fireEvent.keyDown(search, { key: "Enter" });

    const openrouter = group("OpenRouter");
    expect(names(openrouter)).toEqual(Array.from({ length: 8 }, (_, index) => `Model ${index}`));
    expect(within(openrouter).queryByText(/Show all/)).toBeNull();
    expect(document.activeElement).toBe(search);
  });

  it("puts the model you used most first", async () => {
    window.localStorage.setItem(
      "grapple.model-usage",
      JSON.stringify([
        { provider: "openrouter", id: "vendor/model-4", at: new Date().toISOString() },
      ]),
    );
    renderPicker();
    await openPicker();
    await screen.findByRole("option", { name: /Model 4/ });

    expect(names(group("OpenRouter"))[0]).toBe("Model 4");
  });

  it("keeps the current model visible when it is outside the top five", async () => {
    renderPicker({ provider: "openrouter", id: "vendor/model-7" });
    await openPicker();
    await screen.findByRole("option", { name: /Model 0/ });

    expect(names(group("OpenRouter"))).toEqual([
      "Model 0",
      "Model 1",
      "Model 2",
      "Model 3",
      "Model 4",
      "Model 7",
      "Show all 8",
    ]);
  });

  it("keeps the five-row cap while searching", async () => {
    renderPicker();
    const search = await openPicker();
    await screen.findByRole("option", { name: /Model 0/ });

    fireEvent.change(search, { target: { value: "Model" } });

    expect(names(group("OpenRouter"))).toEqual([
      "Model 0",
      "Model 1",
      "Model 2",
      "Model 3",
      "Model 4",
      "Show all 8",
    ]);

    fireEvent.change(search, { target: { value: "Model 7" } });
    expect(names(group("OpenRouter"))).toEqual(["Model 7"]);
  });

  it("gives each Try again button a name that says which group it loads", async () => {
    vi.mocked(keyStatus).mockResolvedValue(true);
    vi.mocked(ollamaModels).mockRejectedValue({ kind: "network", message: "down" });
    vi.mocked(openRouterModels).mockRejectedValue({ kind: "network", message: "down" });
    renderPicker();
    await openPicker();

    const buttons = await screen.findAllByRole("button", { name: /Try loading/ });
    const labels = buttons.map((button) => button.getAttribute("aria-label"));
    expect(labels).toEqual([
      "Try loading Ollama models again",
      "Try loading Ollama Cloud models again",
      "Try loading OpenRouter models again",
    ]);
    expect(new Set(labels).size).toBe(3);
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull(),
    );
  });
});
