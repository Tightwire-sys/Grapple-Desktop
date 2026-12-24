// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import Settings from "./Settings";
import { COPY_FEEDBACK_MS, FEEDBACK_ADDRESS } from "../core/config";
import { feedbackEmail, openLink } from "../ipc/export";
import { keyStatus, saveKey, deleteKey } from "../ipc/keys";
import { libraryRoot } from "../ipc/library";
import { whisperModels, whisperRemove } from "../ipc/voice";
import { ollamaModels } from "../ipc/ollama";
import { searchKeyStatus } from "../ipc/web";
import { themeExport, themeImport } from "../ipc/themes";
import {
  skillsCopy,
  skillsFindClaude,
  skillsList,
  skillsPickFolder,
  skillsRead,
  skillsShowInFinder,
  skillsTrash,
  skillsWrite,
} from "../ipc/skills";
import { mcpCheckServer, mcpList } from "../ipc/mcp";

vi.mock("../ipc/library", () => ({
  libraryRoot: vi.fn(),
  libraryList: vi.fn(),
  libraryRead: vi.fn(),
  libraryReadBytes: vi.fn(),
  librarySize: vi.fn(),
  libraryWrite: vi.fn(),
  memoryRead: vi.fn(),
  memoryWrite: vi.fn(),
  settingsRead: vi.fn(),
  settingsWrite: vi.fn(),
  profilesRead: vi.fn(),
  profilesWrite: vi.fn(),
  profilePickFolder: vi.fn(),
}));
vi.mock("../ipc/keys", () => ({ keyStatus: vi.fn(), saveKey: vi.fn(), deleteKey: vi.fn() }));
vi.mock("../ipc/export", () => ({
  openLink: vi.fn(),
  feedbackEmail: vi.fn(),
  fileExport: vi.fn(),
  fileReveal: vi.fn(),
}));
vi.mock("../ipc/web", () => ({
  searchKeyStatus: vi.fn(),
  searchKeySet: vi.fn(),
  searchKeyClear: vi.fn(),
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
  openOllamaDownload: vi.fn(),
}));
vi.mock("../ipc/openrouter", () => ({
  openRouterModels: vi.fn(),
  openRouterSignIn: vi.fn(),
  cancelOpenRouterSignIn: vi.fn(),
  openOpenRouterKeys: vi.fn(),
}));
vi.mock("../ipc/themes", () => ({ themeImport: vi.fn(), themeExport: vi.fn() }));
vi.mock("../ipc/skills", () => ({
  skillsList: vi.fn(),
  skillsRead: vi.fn(),
  skillsWrite: vi.fn(),
  skillsTrash: vi.fn(),
  skillsShowInFinder: vi.fn(),
  skillsFindClaude: vi.fn(),
  skillsPickFolder: vi.fn(),
  skillsCopy: vi.fn(),
}));
vi.mock("../ipc/mcp", () => ({
  mcpList: vi.fn(),
  mcpCheckServer: vi.fn(),
  mcpSaveServer: vi.fn(),
  mcpToggleServer: vi.fn(),
  mcpToggleTool: vi.fn(),
  mcpRemoveServer: vi.fn(),
  mcpServerReady: vi.fn(),
  mcpCall: vi.fn(),
  mcpCancelCall: vi.fn(),
  mcpImportCandidates: vi.fn(),
  mcpImportServers: vi.fn(),
  mcpSignIn: vi.fn(),
  mcpCancelSignIn: vi.fn(),
  mcpSignOut: vi.fn(),
}));

const CREDITS = JSON.parse(
  readFileSync(join(process.cwd(), "src/core/credits.json"), "utf8"),
) as {
  parts: Array<{
    name: string;
    versions: string[];
    license: string;
    kind: string;
    source: string;
    texts: number[];
  }>;
  texts: string[];
};

const writeText = vi.fn();

beforeEach(() => {
  vi.mocked(keyStatus).mockResolvedValue(false);
  vi.mocked(saveKey).mockResolvedValue(undefined);
  vi.mocked(deleteKey).mockResolvedValue(undefined);
  vi.mocked(searchKeyStatus).mockResolvedValue(false);
  vi.mocked(whisperModels).mockResolvedValue([]);
  vi.mocked(whisperRemove).mockResolvedValue(undefined);
  vi.mocked(openLink).mockResolvedValue(undefined);
  vi.mocked(feedbackEmail).mockResolvedValue(undefined);
  vi.mocked(themeImport).mockResolvedValue(null);
  vi.mocked(themeExport).mockResolvedValue(undefined);
  vi.mocked(libraryRoot).mockResolvedValue("/Users/test/Documents/Grapple");
  vi.mocked(ollamaModels).mockResolvedValue("[]");
  vi.mocked(skillsList).mockResolvedValue([]);
  vi.mocked(skillsRead).mockResolvedValue({
    contents: "",
    fingerprint: { size: 0, modifiedMs: 0, sha256: "a".repeat(64) },
  });
  vi.mocked(skillsWrite).mockResolvedValue(undefined);
  vi.mocked(skillsTrash).mockResolvedValue("trash");
  vi.mocked(skillsShowInFinder).mockResolvedValue(undefined);
  vi.mocked(skillsFindClaude).mockResolvedValue({ root: "~/.claude/skills", skills: [] });
  vi.mocked(skillsPickFolder).mockResolvedValue(null);
  vi.mocked(skillsCopy).mockResolvedValue([]);
  vi.mocked(mcpList).mockResolvedValue({ servers: [], configError: null });
  vi.mocked(mcpCheckServer).mockResolvedValue({ servers: [], configError: null });
  writeText.mockReset();
  writeText.mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(navigator, "clipboard");
  vi.useRealTimers();
  vi.clearAllMocks();
});

function openAbout(version = "0.1.0"): void {
  render(<Settings version={version} />);
  fireEvent.click(screen.getByRole("button", { name: "About" }));
  expect(screen.getByRole("heading", { name: "Grapple" })).toBeTruthy();
}

async function openCredits(): Promise<HTMLElement> {
  openAbout();
  fireEvent.click(screen.getByRole("button", { name: "View" }));
  await waitFor(() =>
    expect(screen.getByText(/Grapple is built with \d+ open source packages/)).toBeTruthy(),
  );
  await waitFor(() =>
    expect(document.querySelectorAll(".rd-credit")).toHaveLength(CREDITS.parts.length),
  );
  return document.querySelector<HTMLElement>(".rd-sbody")!;
}

describe("stage 96: Settings > About", () => {
  it("is the last page and shows the approved words", () => {
    render(<Settings version="1.2.3" />);
    const nav = screen.getByRole("navigation", { name: "Settings sections" });
    const labels = within(nav)
      .getAllByRole("button")
      .map((button) => button.textContent?.trim());
    expect(labels).toEqual([
      "General",
      "Models and keys",
      "Skills",
      "MCP servers",
      "Appearance",
      "About",
    ]);

    fireEvent.click(within(nav).getByRole("button", { name: "About" }));
    expect(screen.getByRole("heading", { name: "Grapple" })).toBeTruthy();
    expect(screen.getByText("Version 1.2.3, by Tightwire Systems")).toBeTruthy();

    expect(screen.getByText("Send feedback")).toBeTruthy();
    expect(
      screen.getByText(
        "Opens your mail app with your Grapple and macOS versions filled in. Nothing from your chats is added.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Write email" })).toBeTruthy();

    expect(screen.getByText(FEEDBACK_ADDRESS)).toBeTruthy();
    expect(screen.getByText("If you'd rather write from somewhere else")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy address" })).toBeTruthy();

    expect(screen.getByText("Credits")).toBeTruthy();
    expect(
      screen.getByText("The open source software Grapple is built with, and its licenses"),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "View" })).toBeTruthy();
  });

  it("copies the exact address and shows Copied for a moment, then goes back", async () => {
    vi.useFakeTimers();
    openAbout();
    const button = screen.getByRole("button", { name: "Copy address" });
    await act(async () => {
      fireEvent.click(button);
      await Promise.resolve();
    });
    expect(writeText).toHaveBeenCalledWith("team@tightwiresystems.com");
    expect(button.textContent).toBe("Copied");
    act(() => {
      vi.advanceTimersByTime(COPY_FEEDBACK_MS);
    });
    expect(button.textContent).toBe("Copy address");
  });

  it("calls feedback_email with no arguments and shows the sentence when mail fails", async () => {
    openAbout();
    const button = screen.getByRole("button", { name: "Write email" });
    await act(async () => {
      fireEvent.click(button);
      await Promise.resolve();
    });
    expect(vi.mocked(feedbackEmail)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(feedbackEmail).mock.calls[0]).toEqual([]);

    vi.mocked(feedbackEmail).mockRejectedValueOnce(new Error("no mail"));
    fireEvent.click(button);
    expect(
      await screen.findByText("Your mail app didn't open. Copy the address instead."),
    ).toBeTruthy();
  });
});

describe("stage 96: Credits", () => {
  it("shows the count from the data, searches by name and license in any case, and handles no match", async () => {
    await openCredits();
    expect(
      screen.getByText(
        `Grapple is built with ${CREDITS.parts.length} open source packages. Thank you to everyone who made them.`,
      ).classList.contains("rd-lede"),
    ).toBe(true);
    const find = screen.getByPlaceholderText("Find a package or license");
    expect(find.getAttribute("aria-label")).toBe("Find a package or license");

    fireEvent.change(find, { target: { value: "PDFJS-DIST" } });
    expect(
      [...document.querySelectorAll<HTMLButtonElement>(".rd-credit")].map(
        (button) => button.querySelector("b")?.textContent,
      ),
    ).toEqual(["pdfjs-dist"]);

    fireEvent.change(find, { target: { value: "mpl-2.0" } });
    const byLicense = [...document.querySelectorAll<HTMLButtonElement>(".rd-credit")];
    expect(byLicense.length).toBeGreaterThan(0);
    expect(
      byLicense.every((button) =>
        (button.querySelector("span")?.textContent ?? "").toLowerCase().includes("mpl-2.0"),
      ),
    ).toBe(true);
    expect(byLicense.some((button) => button.querySelector("b")?.textContent === "cssparser")).toBe(
      true,
    );

    fireEvent.change(find, { target: { value: "zzzz-no-package" } });
    expect(document.querySelectorAll(".rd-credit")).toHaveLength(0);
    expect(screen.getByText("No package matches that.")).toBeTruthy();
  });

  it("shows a part with two versions and its texts, opens its source, and going back keeps search, scroll and focus", async () => {
    const scroller = await openCredits();
    const find = screen.getByPlaceholderText("Find a package or license") as HTMLInputElement;
    fireEvent.change(find, { target: { value: "@types/unist" } });
    const row = document.querySelector<HTMLButtonElement>('.rd-credit[data-part="@types/unist"]')!;
    scroller.scrollTop = 250;
    fireEvent.click(row);

    const heading = await screen.findByRole("heading", { name: "@types/unist" });
    expect(heading.tagName).toBe("H2");
    await waitFor(() => expect(document.activeElement).toBe(heading));

    const part = CREDITS.parts.find((item) => item.name === "@types/unist")!;
    expect(screen.getByText("Versions 2.0.11, 3.0.3, MIT")).toBeTruthy();
    const texts = [...document.querySelectorAll<HTMLElement>(".rd-skill-text")];
    expect(texts).toHaveLength(part.texts.length);
    expect(texts[0]?.tagName).toBe("PRE");
    expect(texts[0]?.children).toHaveLength(0);
    expect(texts[0]?.textContent).toBe(CREDITS.texts[part.texts[0]!]);

    fireEvent.click(screen.getByRole("button", { name: "Source" }));
    expect(openLink).toHaveBeenCalledWith("https://github.com/DefinitelyTyped/DefinitelyTyped");

    fireEvent.click(screen.getByRole("button", { name: "‹ Credits" }));
    await screen.findByRole("heading", { name: "Credits" });
    expect((screen.getByPlaceholderText("Find a package or license") as HTMLInputElement).value).toBe(
      "@types/unist",
    );
    const backRow = document.querySelector<HTMLButtonElement>('.rd-credit[data-part="@types/unist"]')!;
    await waitFor(() => expect(document.activeElement).toBe(backRow));
    expect(scroller.scrollTop).toBe(250);
  });

  it("leaves the Source button out when there is none and shows only the license when there is no version", async () => {
    await openCredits();
    const find = screen.getByPlaceholderText("Find a package or license");
    fireEvent.change(find, { target: { value: "quick-error" } });
    fireEvent.click(document.querySelector('.rd-credit[data-part="quick-error"]')!);
    await screen.findByRole("heading", { name: "quick-error" });
    expect(screen.getByText("Version 2.0.1, MIT or Apache-2.0")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Source" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "‹ Credits" }));
    fireEvent.change(screen.getByPlaceholderText("Find a package or license"), {
      target: { value: "whisper.cpp" },
    });
    fireEvent.click(document.querySelector('.rd-credit[data-part="whisper.cpp"]')!);
    await screen.findByRole("heading", { name: "whisper.cpp" });
    expect(screen.getByText("MIT")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Source" })).toBeTruthy();
  });
});
