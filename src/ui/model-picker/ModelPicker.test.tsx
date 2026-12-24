// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import ModelPicker, { clearModelCache } from "./ModelPicker";
import { keyStatus } from "../../ipc/keys";
import { openRouterModels } from "../../ipc/openrouter";

vi.mock("../../ipc/keys", () => ({
  keyStatus: vi.fn(),
  saveKey: vi.fn(),
  deleteKey: vi.fn(),
}));
vi.mock("../../ipc/openrouter", () => ({
  openRouterModels: vi.fn(),
  openRouterSignIn: vi.fn(),
  cancelOpenRouterSignIn: vi.fn(),
  openOpenRouterKeys: vi.fn(),
}));

const MODELS = readFileSync(
  `${process.cwd()}/tests/fixtures/openrouter/models.json`,
  "utf8",
);

function renderPicker(onChoose = vi.fn()) {
  render(
    <ModelPicker
      value={{ provider: "demo", id: "grapple-demo" }}
      onChoose={onChoose}
      onOpenSettings={vi.fn()}
    />,
  );
  return onChoose;
}

async function openPicker() {
  fireEvent.click(screen.getByRole("button", { name: /Demo/ }));
  return screen.getByRole("combobox", { name: "Search models" });
}

beforeEach(() => {
  clearModelCache();
  vi.mocked(keyStatus).mockImplementation(async (provider: string) => provider === "openrouter");
  vi.mocked(openRouterModels).mockResolvedValue(MODELS);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("the model picker", () => {
  it("opens with focus in the search field", async () => {
    renderPicker();
    const search = await openPicker();
    await waitFor(() => expect(document.activeElement).toBe(search));
  });

  it("typing deep shows only DeepSeek models", async () => {
    renderPicker();
    const search = await openPicker();
    // The picker shows five rows per group, so narrow the list first.
    fireEvent.change(search, { target: { value: "deep" } });

    await screen.findAllByRole("option", { name: /DeepSeek V4/ });

    const options = screen.getAllByRole("option");
    expect(options.length).toBeGreaterThan(0);
    for (const option of options) expect(option.textContent).toContain("DeepSeek");
  });

  it("picks the second row with two arrows and Enter", async () => {
    // OpenRouter is signed out here, so the Claude rows are the only ones.
    vi.mocked(keyStatus).mockImplementation(async (provider: string) => provider === "anthropic");
    const onChoose = renderPicker();
    const search = await openPicker();
    await waitFor(() => expect(document.getElementById("model-option-1")).toBeTruthy());

    fireEvent.keyDown(search, { key: "ArrowDown" });
    fireEvent.keyDown(search, { key: "ArrowDown" });
    expect(search.getAttribute("aria-activedescendant")).toBe("model-option-1");
    fireEvent.keyDown(search, { key: "Enter" });

    expect(onChoose).toHaveBeenCalledWith({ provider: "anthropic", id: "claude-sonnet-5-6" });
    expect(screen.queryByRole("dialog", { name: "Choose a model" })).toBeNull();
  });

  it("Escape closes and returns focus to the model button", async () => {
    renderPicker();
    const search = await openPicker();

    fireEvent.keyDown(search, { key: "Escape" });

    expect(screen.queryByRole("dialog", { name: "Choose a model" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /Demo/ }));
  });

  it("shows the signed-out note without an OpenRouter key", async () => {
    vi.mocked(keyStatus).mockResolvedValue(false);
    renderPicker();
    await openPicker();

    expect(screen.getByText(/Sign in to OpenRouter to use hundreds of models/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sign in with OpenRouter" })).toBeTruthy();
    expect(screen.queryByRole("option", { name: /DeepSeek V4/ })).toBeNull();
  });

  it("hides the Claude group without an Anthropic key", async () => {
    vi.mocked(keyStatus).mockResolvedValue(false);
    renderPicker();
    await openPicker();

    expect(screen.queryByRole("group", { name: "Claude, direct" })).toBeNull();
    expect(screen.queryByRole("option", { name: /Claude Opus/ })).toBeNull();
  });

  it("shows loading, then the failure state with Try again", async () => {
    let reject: (error: unknown) => void = () => {};
    vi.mocked(openRouterModels).mockReturnValue(
      new Promise<string>((_resolve, rejectPromise) => {
        reject = rejectPromise;
      }),
    );
    renderPicker();
    await openPicker();
    expect(await screen.findByText("Loading models…")).toBeTruthy();

    reject({ kind: "network", message: "down" });

    expect(await screen.findByText("Couldn't load OpenRouter's models.")).toBeTruthy();
    expect(
      screen.getAllByRole("button", { name: "Try loading OpenRouter models again" }).length,
    ).toBeGreaterThan(0);
  });

  it("closes when a click lands outside", async () => {
    renderPicker();
    await openPicker();

    fireEvent.pointerDown(document.body);

    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Choose a model" })).toBeNull(),
    );
  });

  it("opens downward when the anchor is near the top of the window", async () => {
    const rect = (partial: Partial<DOMRect>): DOMRect =>
      ({
        x: 0,
        y: 0,
        width: 0,
        height: 0,
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        toJSON: () => ({}),
        ...partial,
      }) as DOMRect;
    const original = HTMLElement.prototype.getBoundingClientRect;
    const spy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (this.classList.contains("t-model")) {
          return rect({ top: 10, bottom: 36, left: 100, right: 200, width: 100, height: 26 });
        }
        if (this.classList.contains("t-picker")) {
          return rect({ top: 0, bottom: 300, left: 0, right: 360, width: 360, height: 300 });
        }
        return original.call(this);
      });
    const widthSpy = vi
      .spyOn(document.documentElement, "clientWidth", "get")
      .mockReturnValue(1024);
    const heightSpy = vi
      .spyOn(document.documentElement, "clientHeight", "get")
      .mockReturnValue(768);
    try {
      renderPicker();
      const search = await openPicker();
      await waitFor(() => expect(screen.getAllByRole("option").length).toBeGreaterThan(0));
      expect(search).toBeTruthy();
      const dialog = screen.getByRole("dialog", { name: "Choose a model" });
      await waitFor(() => expect(dialog.getAttribute("data-side")).toBe("bottom"));
    } finally {
      widthSpy.mockRestore();
      heightSpy.mockRestore();
      spy.mockRestore();
    }
  });
});
