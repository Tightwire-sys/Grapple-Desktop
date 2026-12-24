// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import ModelPicker, { clearModelCache } from "../src/ui/model-picker/ModelPicker";
import { resetOllamaModelsForTest } from "../src/ipc/ollama";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const LOCAL = JSON.stringify({
  models: [{ name: "llama3.3:70b", model: "llama3.3:70b" }],
});
const CLOUD = JSON.stringify({
  models: [{ name: "gpt-oss:120b", model: "gpt-oss:120b" }],
});

beforeEach(() => {
  window.localStorage.clear();
  clearModelCache();
  resetOllamaModelsForTest();
  Object.defineProperty(window, "__TAURI_INTERNALS__", {
    value: {},
    configurable: true,
  });
  vi.mocked(invoke).mockImplementation(async (cmd: string, args?: unknown) => {
    const payload = (args ?? {}) as { provider?: string; target?: string };
    if (cmd === "key_status") return payload.provider === "ollama-cloud";
    if (cmd === "ollama_models") return payload.target === "local" ? LOCAL : CLOUD;
    if (cmd === "openrouter_models") return JSON.stringify({ data: [] });
    return "";
  });
});

afterEach(() => {
  cleanup();
  delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  resetOllamaModelsForTest();
  clearModelCache();
  vi.clearAllMocks();
});

describe("stage 28: three pickers mounted at once", () => {
  it("cause one ollama_models call per target", async () => {
    render(
      <>
        <ModelPicker
          value={{ provider: "demo", id: "grapple-demo" }}
          onChoose={vi.fn()}
          onOpenSettings={vi.fn()}
        />
        <ModelPicker
          value={{ provider: "demo", id: "grapple-demo" }}
          onChoose={vi.fn()}
          onOpenSettings={vi.fn()}
        />
        <ModelPicker
          value={{ provider: "demo", id: "grapple-demo" }}
          onChoose={vi.fn()}
          onOpenSettings={vi.fn()}
        />
      </>,
    );

    await waitFor(() => {
      const calls = vi
        .mocked(invoke)
        .mock.calls.filter(([cmd]) => cmd === "ollama_models")
        .map(([, args]) => (args as { target?: string } | undefined)?.target);
      expect(calls.filter((target) => target === "local")).toHaveLength(1);
      expect(calls.filter((target) => target === "cloud")).toHaveLength(1);
    });
  });
});
