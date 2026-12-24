// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import {
  ollamaModels,
  ollamaShow,
  openOllamaDownload,
  openOllamaKeys,
  resetOllamaModelsForTest,
} from "./ollama";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

beforeEach(() => {
  resetOllamaModelsForTest();
  Object.defineProperty(window, "__TAURI_INTERNALS__", {
    value: {},
    configurable: true,
  });
  vi.mocked(invoke).mockResolvedValue(JSON.stringify({ models: [] }));
});

afterEach(() => {
  resetOllamaModelsForTest();
  delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  vi.clearAllMocks();
});

describe("one shared Ollama model list per launch", () => {
  it("de-duplicates concurrent reads of the same target", async () => {
    const results = await Promise.all([
      ollamaModels("cloud"),
      ollamaModels("cloud"),
      ollamaModels("cloud"),
    ]);
    expect(results).toHaveLength(3);
    expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "ollama_models")).toHaveLength(1);
  });

  it("refreshes only when asked", async () => {
    await ollamaModels("local");
    await ollamaModels("local");
    expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "ollama_models")).toHaveLength(1);
    await ollamaModels("local", { fresh: true });
    expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "ollama_models")).toHaveLength(2);
  });

  it("opens the fixed Ollama pages through their two commands", async () => {
    await openOllamaKeys();
    await openOllamaDownload();
    expect(vi.mocked(invoke).mock.calls.map(([cmd]) => cmd)).toContain("open_ollama_keys");
    expect(vi.mocked(invoke).mock.calls.map(([cmd]) => cmd)).toContain("open_ollama_download");
  });

  it("caches each model's capabilities and thinking info for the session", async () => {
    const info = { capabilities: ["completion", "vision"], thinkLevels: [], thinkDefault: null };
    vi.mocked(invoke).mockResolvedValue(info);
    const first = await ollamaShow("llava:latest");
    const second = await ollamaShow("llava:latest");
    expect(first).toEqual(info);
    expect(second).toEqual(first);
    expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "ollama_show")).toHaveLength(1);
    await ollamaShow("other:latest");
    expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "ollama_show")).toHaveLength(2);
  });
});
