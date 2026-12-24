// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import Settings from "./Settings";
import {
  flushPrefs,
  hydratePrefs,
  prefsSnapshot,
  resetPrefsForTests,
} from "./prefs";
import { keyStatus, saveKey, deleteKey } from "../ipc/keys";
import { libraryRoot } from "../ipc/library";
import { whisperModels, whisperRemove } from "../ipc/voice";
import { ollamaModels } from "../ipc/ollama";
import { searchKeyClear, searchKeySet, searchKeyStatus } from "../ipc/web";
import { openLink } from "../ipc/export";

vi.mock("../ipc/library", () => ({
  libraryRoot: vi.fn(),
  libraryList: vi.fn(),
  libraryRead: vi.fn(),
  settingsRead: vi.fn(),
  settingsWrite: vi.fn(),
}));
vi.mock("../ipc/web", () => ({
  searchKeyStatus: vi.fn(),
  searchKeySet: vi.fn(),
  searchKeyClear: vi.fn(),
}));
vi.mock("../ipc/keys", () => ({ keyStatus: vi.fn(), saveKey: vi.fn(), deleteKey: vi.fn() }));
vi.mock("../ipc/export", () => ({
  openLink: vi.fn(),
  fileExport: vi.fn(),
  fileReveal: vi.fn(),
}));
vi.mock("../ipc/voice", () => ({
  whisperModels: vi.fn(),
  whisperRemove: vi.fn(),
}));
vi.mock("../ipc/ollama", () => ({
  ollamaModels: vi.fn(),
  ollamaShow: vi.fn(),
  invalidateOllamaModels: vi.fn(),
  openOllamaKeys: vi.fn(),
}));
vi.mock("../ipc/openrouter", () => ({
  openRouterModels: vi.fn(),
  openRouterSignIn: vi.fn(),
  cancelOpenRouterSignIn: vi.fn(),
  openOpenRouterKeys: vi.fn(),
}));

beforeEach(() => {
  resetPrefsForTests();
  hydratePrefs({});
  document.documentElement.removeAttribute("data-chat-text");
  vi.mocked(keyStatus).mockResolvedValue(false);
  vi.mocked(saveKey).mockResolvedValue(undefined);
  vi.mocked(deleteKey).mockResolvedValue(undefined);
  vi.mocked(searchKeyStatus).mockResolvedValue(false);
  vi.mocked(searchKeySet).mockResolvedValue(undefined);
  vi.mocked(searchKeyClear).mockResolvedValue(undefined);
  vi.mocked(whisperModels).mockResolvedValue([]);
  vi.mocked(whisperRemove).mockResolvedValue(undefined);
  vi.mocked(openLink).mockResolvedValue(undefined);
  vi.mocked(libraryRoot).mockResolvedValue("/Users/test/Documents/Grapple");
  vi.mocked(ollamaModels).mockResolvedValue("[]");
});

afterEach(() => {
  cleanup();
  resetPrefsForTests();
  document.documentElement.removeAttribute("data-chat-text");
  vi.clearAllMocks();
});

describe("stage 77: the five chat text sizes", () => {
  it("shows the five buttons in order and Smaller sets data-chat-text", async () => {
    render(<Settings version="0.1.0" />);
    const group = screen.getByRole("group", { name: "Chat text size" });
    const buttons = within(group).getAllByRole("button");
    expect(buttons.map((button) => button.textContent)).toEqual([
      "Smaller",
      "Small",
      "Default",
      "Large",
      "Larger",
    ]);
    expect(screen.getByText("In every chat")).toBeTruthy();

    fireEvent.click(within(group).getByRole("button", { name: "Smaller" }));
    expect(document.documentElement.getAttribute("data-chat-text")).toBe("smaller");
    expect(within(group).getByRole("button", { name: "Smaller" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    await flushPrefs();
    expect(prefsSnapshot()["grapple.chatText.v1"]).toBe("smaller");
  });
});

describe("stage 77: readout.css", () => {
  it("contains the five chat text size rules", () => {
    const css = readFileSync(join(process.cwd(), "src/ui/styles/readout.css"), "utf8");
    for (const rule of [
      ":root { --chat-text: 13.5px; }",
      ':root[data-chat-text="smaller"] { --chat-text: 12px; }',
      ':root[data-chat-text="small"] { --chat-text: 13px; }',
      ':root[data-chat-text="large"] { --chat-text: 17px; }',
      ':root[data-chat-text="larger"] { --chat-text: 19px; }',
    ]) {
      expect(css).toContain(rule);
    }
  });

  it("keeps the splash cell flex, height and accent fill", () => {
    const css = readFileSync(join(process.cwd(), "src/ui/styles/readout.css"), "utf8");
    expect(css).toContain(
      ".rd-splash-cell { flex: 1; height: 100%; background: transparent; transition: background-color 0.12s var(--ease); }",
    );
    expect(css).toContain('.rd-splash-cell[data-on="true"] { background: var(--accent); }');
  });
});
