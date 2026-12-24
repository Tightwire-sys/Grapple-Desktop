// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import Settings from "./Settings";
import {
  applyChatText,
  flushPrefs,
  hydratePrefs,
  loadChatText,
  prefsSnapshot,
  resetPrefsForTests,
  saveChatText,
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

describe("stage 76: the Settings row", () => {
  it("shows five buttons with the stored size pressed", () => {
    hydratePrefs({ "grapple.chatText.v1": "large" });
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
    expect(buttons.map((button) => button.getAttribute("aria-pressed"))).toEqual([
      "false",
      "false",
      "false",
      "true",
      "false",
    ]);
    expect(screen.getByText("Chat text size")).toBeTruthy();
    expect(screen.getByText("In every chat")).toBeTruthy();
  });

  it("sets data-chat-text on click, removes it for Default, and survives a prefs reload", async () => {
    render(<Settings version="0.1.0" />);
    const group = screen.getByRole("group", { name: "Chat text size" });
    fireEvent.click(within(group).getByRole("button", { name: "Larger" }));
    expect(document.documentElement.getAttribute("data-chat-text")).toBe("larger");
    expect(within(group).getByRole("button", { name: "Larger" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    await flushPrefs();
    const saved = prefsSnapshot();
    expect(saved["grapple.chatText.v1"]).toBe("larger");

    resetPrefsForTests();
    hydratePrefs(saved);
    expect(loadChatText()).toBe("larger");

    fireEvent.click(within(group).getByRole("button", { name: "Default" }));
    expect(document.documentElement.hasAttribute("data-chat-text")).toBe(false);
    await flushPrefs();
    expect(prefsSnapshot()["grapple.chatText.v1"]).toBe("default");
  });

  it("loads a bad stored value as Default", () => {
    hydratePrefs({ "grapple.chatText.v1": "giant" });
    expect(loadChatText()).toBe("default");
    applyChatText(loadChatText());
    expect(document.documentElement.hasAttribute("data-chat-text")).toBe(false);

    hydratePrefs({});
    saveChatText("small");
    expect(loadChatText()).toBe("small");
    expect(document.documentElement.getAttribute("data-chat-text")).toBe("small");
  });
});

describe("stage 76: readout.css", () => {
  it("contains the chat text size rules", () => {
    const css = readFileSync(join(process.cwd(), "src/ui/styles/readout.css"), "utf8");
    for (const rule of [
      ":root { --chat-text: 13.5px; }",
      ':root[data-chat-text="smaller"] { --chat-text: 12px; }',
      ':root[data-chat-text="small"] { --chat-text: 13px; }',
      ':root[data-chat-text="large"] { --chat-text: 17px; }',
      ':root[data-chat-text="larger"] { --chat-text: 19px; }',
      ".rd-msg-body .markdown { font-size: var(--chat-text); }",
      ".rd-msg-body .markdown h1 { font-size: calc(var(--chat-text) * 17 / 15); }",
      ".rd-msg-body .markdown h2 { font-size: calc(var(--chat-text) * 16 / 15); }",
      ".rd-msg-body .markdown :is(h3, h4, h5, h6) { font-size: var(--chat-text); }",
      ".rd-msg-body .markdown table { font-size: calc(var(--chat-text) * 13.5 / 15); }",
      ".rd-msg-body .markdown th { overflow-wrap: normal; word-break: normal; min-width: 6ch; font-size: calc(var(--chat-text) * 12 / 15); }",
      ".rd-msg-body .markdown td { overflow-wrap: normal; word-break: normal; min-width: 6ch; font-size: calc(var(--chat-text) * 12.5 / 15); }",
      ".rd-msg-body .md-pre { font-size: calc(var(--chat-text) * 12.5 / 15); }",
    ]) {
      expect(css).toContain(rule);
    }
  });
});
