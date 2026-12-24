// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import Setup from "./Setup";
import StartupOverlay, { resetStartupForTest } from "./pixels/StartupOverlay";
import type { SceneClock } from "./brand/ScenePlayer";
import { keyStatus, saveKey, deleteKey } from "../ipc/keys";
import {
  libraryRoot,
  profilePickFolder,
  profilesWrite,
  memoryRead,
  memoryWrite,
} from "../ipc/library";
import { cancelOpenRouterSignIn, openRouterSignIn } from "../ipc/openrouter";
import { ollamaModels, openOllamaDownload } from "../ipc/ollama";
import { setupCheckFolder, setupPrepareFolder } from "../ipc/setup";

vi.mock("../ipc/keys", () => ({
  keyStatus: vi.fn(),
  saveKey: vi.fn(),
  deleteKey: vi.fn(),
}));
vi.mock("../ipc/library", () => ({
  libraryRoot: vi.fn(),
  memoryRead: vi.fn(),
  memoryWrite: vi.fn(),
  profilePickFolder: vi.fn(),
  profilesWrite: vi.fn(),
}));
vi.mock("../ipc/openrouter", () => ({
  openRouterSignIn: vi.fn(),
  cancelOpenRouterSignIn: vi.fn(),
  openOpenRouterKeys: vi.fn(),
  openRouterModels: vi.fn(),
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

const ROOT = process.cwd();

function css(path: string): string {
  return readFileSync(`${ROOT}/${path}`, "utf8");
}

function section59(): string {
  return css("src/ui/styles/readout.css");
}

function fakeClock() {
  let time = 0;
  let nextId = 1;
  const due = new Map<number, (time: number) => void>();
  const clock: SceneClock = {
    now: () => time,
    raf: (callback) => {
      const id = nextId++;
      due.set(id, callback);
      return id;
    },
    cancel: (id) => {
      due.delete(id);
    },
  };
  return {
    clock,
    advance(ms: number): void {
      time = ms;
      const callbacks = [...due.values()];
      due.clear();
      for (const callback of callbacks) callback(time);
    },
  };
}

const originalMatchMedia = window.matchMedia;

beforeEach(() => {
  resetStartupForTest();
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
  vi.mocked(libraryRoot).mockResolvedValue("/Users/test/Documents/Grapple");
  vi.mocked(setupCheckFolder).mockResolvedValue({ existing: false, chats: 0 });
  vi.mocked(setupPrepareFolder).mockResolvedValue({ existing: false, chats: 0 });
  vi.mocked(profilePickFolder).mockResolvedValue(null);
  vi.mocked(profilesWrite).mockResolvedValue(undefined);
  vi.mocked(memoryRead).mockResolvedValue("");
  vi.mocked(memoryWrite).mockResolvedValue(undefined);
  vi.mocked(keyStatus).mockResolvedValue(false);
  vi.mocked(saveKey).mockResolvedValue(undefined);
  vi.mocked(deleteKey).mockResolvedValue(undefined);
  vi.mocked(openRouterSignIn).mockResolvedValue(undefined);
  vi.mocked(cancelOpenRouterSignIn).mockResolvedValue(undefined);
  vi.mocked(openOllamaDownload).mockResolvedValue(undefined);
  vi.mocked(ollamaModels).mockRejectedValue({
    kind: "ollama_not_running",
    message: "not running",
  });
});

afterEach(() => {
  cleanup();
  window.matchMedia = originalMatchMedia;
  resetStartupForTest();
  vi.clearAllMocks();
});

describe("stage 65: the splash and onboarding in the new look", () => {
  it("keeps readout.css byte-identical to the prototype and has the onboarding counter rules", () => {
    expect(css("src/ui/styles/readout.css")).toBe(css("docs/prototypes/readout/readout.css"));
    expect(css("src/ui/styles/readout.css")).toContain(".rd-ob-steps { display: flex; margin-left: auto; counter-reset: ob-step;");
  });

  it("places the splash card at top: var(--top-h) with an 8px edge, hidden while covering", () => {
    const section = section59();
    const rule = section.match(/\.startup-overlay::before\s*\{([^}]*)\}/)?.[1];
    expect(rule).toBeTruthy();
    const body = rule!.replace(/\s+/g, " ");
    expect(body).toMatch(/top:\s*var\(--top-h\)/);
    expect(body).toMatch(/right:\s*8px/);
    expect(body).toMatch(/bottom:\s*8px/);
    expect(body).toMatch(/left:\s*8px/);
    expect(section).toMatch(
      /\.startup-overlay\[data-cover="true"\]::before\s*\{\s*display:\s*none;\s*\}/,
    );
  });

  it("paints the on splash cells with var(--accent), with 20 cells following progress", () => {
    expect(section59()).toContain(
      '.rd-splash-cell[data-on="true"] { background: var(--accent); }',
    );
    const fake = fakeClock();
    render(<StartupOverlay clock={fake.clock} random={() => 0} />);
    const cells = document.querySelectorAll(".rd-splash-cell");
    expect(cells).toHaveLength(20);
    const onCount = () =>
      document.querySelectorAll('.rd-splash-cell[data-on="true"]').length;
    expect(onCount()).toBe(0);
    act(() => fake.advance(1000));
    expect(onCount()).toBe(10);
    act(() => fake.advance(1600));
    expect(onCount()).toBe(16);
    act(() => fake.advance(2000));
    expect(screen.queryByTestId("startup-overlay")).toBeNull();
  });

  it("puts Get Ollama and Check again in one .rd-ob-opt-acts when Ollama is missing", async () => {
    render(<Setup onComplete={() => {}} />);
    await screen.findByText("~/Documents/Grapple");
    fireEvent.click(screen.getByRole("button", { name: "Use this folder" }));
    await screen.findByRole("heading", { name: "Connect a model" });
    await screen.findByText("Not running on this Mac");

    const get = screen.getByRole("button", { name: "Get Ollama" });
    const check = screen.getByRole("button", { name: "Check again" });
    const wrapper = get.closest(".rd-ob-opt-acts");
    expect(wrapper).toBeTruthy();
    expect(check.closest(".rd-ob-opt-acts")).toBe(wrapper);
    expect(wrapper?.querySelectorAll(":scope > .t-btn")).toHaveLength(2);
  });

  it("numbers .rd-ob-steps with a CSS counter and keeps aria-current=step on the current step", async () => {
    const section = section59();
    expect(section).toMatch(/\.rd-ob-steps\s*\{[^}]*counter-reset:\s*ob-step/);
    expect(section).toMatch(/\.rd-ob-step\s*\{[^}]*counter-increment:\s*ob-step/);
    expect(section).toMatch(/\.rd-ob-step::before\s*\{[^}]*content:\s*counter\(ob-step\)/);

    render(<Setup onComplete={() => {}} />);
    await screen.findByText("~/Documents/Grapple");
    expect(screen.getByText("Folder").getAttribute("aria-current")).toBe("step");
    expect(screen.getByText("Model").getAttribute("aria-current")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Use this folder" }));
    await screen.findByRole("heading", { name: "Connect a model" });
    await waitFor(() => expect(screen.getByText("Model").getAttribute("aria-current")).toBe("step"));
    expect(screen.getByText("Folder").getAttribute("data-done")).toBe("true");
  });
});
