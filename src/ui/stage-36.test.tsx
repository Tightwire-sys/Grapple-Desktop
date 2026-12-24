// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import PromptComposer from "./composer/PromptComposer";
import { ollamaShow } from "../ipc/ollama";

vi.mock("../ipc/ollama", () => ({
  ollamaShow: vi.fn(),
  ollamaModels: vi.fn(),
  openOllamaKeys: vi.fn(),
}));
vi.mock("../ipc/attachments", () => ({
  attachmentPick: vi.fn(),
  attachmentPut: vi.fn(),
  attachmentGet: vi.fn(),
}));
vi.mock("./model-picker/ModelPicker", () => ({
  default: () => <button type="button">model</button>,
}));

function renderComposer(onToolsChange = vi.fn()) {
  render(
    <PromptComposer
      value=""
      onChange={() => {}}
      onSubmit={() => {}}
      placeholder="Message qwen3:8b…"
      model={{ provider: "ollama", id: "qwen3:8b" }}
      onModelChange={() => {}}
      onOpenSettings={() => {}}
      toolsEnabled={true}
      onToolsChange={onToolsChange}
    />,
  );
  return onToolsChange;
}

beforeEach(() => {
  window.localStorage.clear();
  vi.mocked(ollamaShow).mockReset();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("stage 36: the Tools toggle on Ollama models", () => {
  it("enables the toggle when capabilities include tools", async () => {
    vi.mocked(ollamaShow).mockResolvedValue({
      capabilities: ["completion", "tools"],
      thinkLevels: [],
      thinkDefault: null,
    });
    renderComposer();
    const toggle = screen.getByRole("button", { name: "Tools" }) as HTMLButtonElement;
    await waitFor(() => expect(toggle.disabled).toBe(false));
    expect(toggle.title).toBe(
      "Let the model read, search and edit files in this folder, read PDF and Word text, and save memory. You approve every change.",
    );
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
  });

  it("disables it with the right reason when capabilities lack tools", async () => {
    vi.mocked(ollamaShow).mockResolvedValue({
      capabilities: ["completion"],
      thinkLevels: [],
      thinkDefault: null,
    });
    renderComposer();
    const toggle = screen.getByRole("button", { name: "Tools" }) as HTMLButtonElement;
    await waitFor(() => expect(toggle.disabled).toBe(true));
    expect(toggle.title).toBe("This model can't use tools.");
  });

  it("disables it with the unknown reason when /api/show failed", async () => {
    vi.mocked(ollamaShow).mockRejectedValue({ kind: "network", message: "down" });
    renderComposer();
    const toggle = screen.getByRole("button", { name: "Tools" }) as HTMLButtonElement;
    await waitFor(() => expect(toggle.disabled).toBe(true));
    expect(toggle.title).toBe("Grapple can't tell if this model uses tools.");
  });

  it("flips aria-pressed and calls onToolsChange", async () => {
    vi.mocked(ollamaShow).mockResolvedValue({
      capabilities: ["tools"],
      thinkLevels: [],
      thinkDefault: null,
    });
    const onToolsChange = renderComposer();
    const toggle = screen.getByRole("button", { name: "Tools" }) as HTMLButtonElement;
    await waitFor(() => expect(toggle.disabled).toBe(false));
    fireEvent.click(toggle);
    expect(onToolsChange).toHaveBeenCalledWith(false);
  });
});
