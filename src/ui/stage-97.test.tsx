// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import Settings from "./Settings";
import { openLink } from "../ipc/export";
import { libraryRoot, profilesRead, profilesWrite } from "../ipc/library";
import { keyStatus, saveKey, deleteKey } from "../ipc/keys";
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
import { updateCheck, updateState } from "../ipc/updates";
import {
  UPDATE_CHECK_INTERVAL_MS,
  UPDATE_CHECK_TICK_MS,
  UPDATE_LAUNCH_DELAY_MS,
} from "../core/config";
import { firstProfile, parseProfiles, serializeProfiles } from "../core/profiles";
import type { ProfileUpdates } from "../core/profiles";
import type { UpdateState } from "../core/updates";
import { hydratePrefs } from "./prefs";
import { checkForUpdates, resetUpdatesForTests, startUpdateLoop } from "./updates";

vi.mock("../ipc/platform", () => ({ isTauri: () => true }));
vi.mock("../ipc/updates", () => ({
  updateState: vi.fn(),
  updateCheck: vi.fn(),
  updateRestart: vi.fn(),
}));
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

const NOW = new Date(2026, 11, 23, 10, 30, 0).getTime();
const CHECKED_AT = new Date(2026, 11, 23, 9, 14, 0).getTime();
let profilesText = "";

function setUpdates(updates: ProfileUpdates): void {
  profilesText = serializeProfiles({
    ...firstProfile("/Users/test/Documents/Grapple"),
    updates,
  });
}

function savedUpdates(): ProfileUpdates {
  return (
    parseProfiles(profilesText)?.updates ?? { auto: true, lastCheckedAt: null }
  );
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  resetUpdatesForTests();
  hydratePrefs({});
  profilesText = serializeProfiles(firstProfile("/Users/test/Documents/Grapple"));
  vi.mocked(profilesRead).mockImplementation(async () => profilesText);
  vi.mocked(profilesWrite).mockImplementation(async (contents) => {
    profilesText = contents;
  });
  vi.mocked(keyStatus).mockResolvedValue(false);
  vi.mocked(saveKey).mockResolvedValue(undefined);
  vi.mocked(deleteKey).mockResolvedValue(undefined);
  vi.mocked(searchKeyStatus).mockResolvedValue(false);
  vi.mocked(whisperModels).mockResolvedValue([]);
  vi.mocked(whisperRemove).mockResolvedValue(undefined);
  vi.mocked(openLink).mockResolvedValue(undefined);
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
  vi.mocked(updateState).mockResolvedValue({ state: "idle" });
  vi.mocked(updateCheck).mockResolvedValue({ state: "idle" });
});

afterEach(() => {
  cleanup();
  resetUpdatesForTests();
  vi.useRealTimers();
  vi.clearAllMocks();
});

async function openAbout(onRestartUpdate?: () => void): Promise<void> {
  render(<Settings version="0.1.0" onRestartUpdate={onRestartUpdate} />);
  fireEvent.click(screen.getByRole("button", { name: "About" }));
  await screen.findByRole("heading", { name: "Grapple" });
}

function updateButtons(title: string): HTMLButtonElement[] {
  const group = screen.getByText(title).closest(".rd-group") as HTMLElement;
  return [...group.querySelectorAll<HTMLButtonElement>("button.rd-btn2")];
}

describe("stage 97: Settings > About updates card", () => {
  const cases: Array<{
    name: string;
    state: UpdateState;
    auto: boolean;
    lastCheckedAt: number | null;
    title: string;
    line: string;
    buttons: string[];
    primary?: string;
  }> = [
    {
      name: "idle after a check",
      state: { state: "idle" },
      auto: true,
      lastCheckedAt: CHECKED_AT,
      title: "Up to date",
      line: "Checked today at 9:14 AM",
      buttons: ["Check now"],
    },
    {
      name: "idle never checked",
      state: { state: "idle" },
      auto: true,
      lastCheckedAt: null,
      title: "Version 0.1.0",
      line: "Not checked yet",
      buttons: ["Check now"],
    },
    {
      name: "idle with the switch off",
      state: { state: "idle" },
      auto: false,
      lastCheckedAt: null,
      title: "Version 0.1.0",
      line: "Automatic updates are off",
      buttons: ["Check now"],
    },
    {
      name: "checking",
      state: { state: "checking" },
      auto: true,
      lastCheckedAt: null,
      title: "Checking for updates",
      line: "Version 0.1.0",
      buttons: [],
    },
    {
      name: "downloading",
      state: { state: "downloading", version: "0.1.1" },
      auto: true,
      lastCheckedAt: null,
      title: "Downloading Grapple 0.1.1",
      line: "You can keep working",
      buttons: [],
    },
    {
      name: "ready",
      state: { state: "ready", version: "0.1.1" },
      auto: true,
      lastCheckedAt: null,
      title: "Grapple 0.1.1 is ready",
      line: "It opens the next time you start Grapple",
      buttons: ["What's new", "Restart to update"],
      primary: "Restart to update",
    },
    {
      name: "failed",
      state: { state: "failed" },
      auto: true,
      lastCheckedAt: null,
      title: "Couldn't check for updates",
      line: "Grapple will try again later",
      buttons: ["Check now"],
    },
    {
      name: "failed with the switch off",
      state: { state: "failed" },
      auto: false,
      lastCheckedAt: null,
      title: "Couldn't check for updates",
      line: "Check your connection and try again",
      buttons: ["Check now"],
    },
    {
      name: "cannot install",
      state: { state: "cant_install", version: "0.1.1" },
      auto: true,
      lastCheckedAt: null,
      title: "Grapple 0.1.1 is available",
      line: "Move Grapple to your Applications folder, or download it again",
      buttons: ["Open download page"],
    },
    {
      name: "development run",
      state: { state: "dev" },
      auto: true,
      lastCheckedAt: null,
      title: "Version 0.1.0",
      line: "Updates work only in the released app",
      buttons: [],
    },
  ];

  it.each(cases)("renders the $name row", async (row) => {
    vi.mocked(updateState).mockResolvedValue(row.state);
    setUpdates({ auto: row.auto, lastCheckedAt: row.lastCheckedAt });
    await openAbout();
    await screen.findByText(row.title);
    expect(screen.getByText(row.line)).toBeTruthy();
    const buttons = updateButtons(row.title);
    expect(buttons.map((button) => button.textContent?.trim())).toEqual(row.buttons);
    for (const button of buttons) {
      expect(button.classList.contains("rd-btn2--primary")).toBe(
        row.primary !== undefined && button.textContent?.trim() === row.primary,
      );
    }
  });

  it("shows the Update automatically switch on by default and saves a change", async () => {
    await openAbout();
    await screen.findByText("Version 0.1.0");
    expect(
      screen.getByText("Checks GitHub once a day. It sends nothing about you or your chats."),
    ).toBeTruthy();
    const toggle = screen.getByRole("switch", { name: "Update automatically" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    await waitFor(() => expect(savedUpdates().auto).toBe(false));
    await screen.findByText("Automatic updates are off");
  });

  it("keeps the switch off after a restart", async () => {
    setUpdates({ auto: false, lastCheckedAt: null });
    await openAbout();
    await screen.findByText("Automatic updates are off");
    expect(
      screen.getByRole("switch", { name: "Update automatically" }).getAttribute("aria-checked"),
    ).toBe("false");
    cleanup();
    resetUpdatesForTests();
    await openAbout();
    await screen.findByText("Automatic updates are off");
    expect(
      screen.getByRole("switch", { name: "Update automatically" }).getAttribute("aria-checked"),
    ).toBe("false");
  });

  it("shows Up to date after Check now finds nothing, even with the switch off", async () => {
    setUpdates({ auto: false, lastCheckedAt: null });
    await openAbout();
    await screen.findByText("Automatic updates are off");
    fireEvent.click(screen.getByRole("button", { name: "Check now" }));
    await screen.findByText("Up to date");
    expect(updateCheck).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Checked today at 10:30 AM")).toBeTruthy();
    await waitFor(() => expect(savedUpdates().lastCheckedAt).toBe(NOW));
    expect(savedUpdates().auto).toBe(false);
  });

  it("opens What's new and the download page through openLink", async () => {
    vi.mocked(updateState).mockResolvedValue({ state: "ready", version: "0.1.1" });
    const restart = vi.fn();
    await openAbout(restart);
    await screen.findByText("Grapple 0.1.1 is ready");
    fireEvent.click(screen.getByRole("button", { name: "What's new" }));
    expect(openLink).toHaveBeenCalledWith(
      "https://github.com/Tightwire-sys/Grapple-Desktop/releases/tag/v0.1.1",
    );
    fireEvent.click(screen.getByRole("button", { name: "Restart to update" }));
    expect(restart).toHaveBeenCalledTimes(1);

    cleanup();
    resetUpdatesForTests();
    vi.mocked(updateState).mockResolvedValue({ state: "cant_install", version: "0.1.1" });
    await openAbout();
    await screen.findByText("Grapple 0.1.1 is available");
    fireEvent.click(screen.getByRole("button", { name: "Open download page" }));
    expect(openLink).toHaveBeenCalledWith(
      "https://github.com/Tightwire-sys/Grapple-Desktop/releases/latest",
    );
  });

  it("shows the update card above Send feedback", async () => {
    await openAbout();
    await screen.findByText("Version 0.1.0");
    const card = screen.getByText("Version 0.1.0").closest(".rd-group") as HTMLElement;
    const feedback = screen.getByText("Send feedback").closest(".rd-group") as HTMLElement;
    expect(card.compareDocumentPosition(feedback) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe("stage 97: update timing", () => {
  async function flushTimers(): Promise<void> {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
  }

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    resetUpdatesForTests();
    hydratePrefs({});
    vi.mocked(updateState).mockResolvedValue({ state: "idle" });
    vi.mocked(updateCheck).mockImplementation(async (onState) => {
      const idle: UpdateState = { state: "idle" };
      onState(idle);
      return idle;
    });
  });

  afterEach(() => {
    resetUpdatesForTests();
    vi.useRealTimers();
  });

  it("checks about 10 seconds after launch", async () => {
    const stop = startUpdateLoop();
    await flushTimers();
    expect(updateCheck).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(UPDATE_LAUNCH_DELAY_MS - 1);
    });
    expect(updateCheck).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(updateCheck).toHaveBeenCalledTimes(1);
    stop();
  });

  it("checks again every 24 hours while Grapple is open", async () => {
    const stop = startUpdateLoop();
    await flushTimers();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(UPDATE_LAUNCH_DELAY_MS);
    });
    expect(updateCheck).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(UPDATE_CHECK_INTERVAL_MS);
    });
    expect(updateCheck).toHaveBeenCalledTimes(2);
    stop();
  });

  it("does not check at launch when the last check was under 24 hours ago", async () => {
    setUpdates({ auto: true, lastCheckedAt: NOW - 60 * 60 * 1000 });
    const stop = startUpdateLoop();
    await flushTimers();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(UPDATE_LAUNCH_DELAY_MS);
    });
    expect(updateCheck).not.toHaveBeenCalled();
    stop();
  });

  it("checks nothing automatically with the switch off", async () => {
    setUpdates({ auto: false, lastCheckedAt: null });
    const stop = startUpdateLoop();
    await flushTimers();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(UPDATE_LAUNCH_DELAY_MS + UPDATE_CHECK_INTERVAL_MS);
    });
    expect(updateCheck).not.toHaveBeenCalled();
    stop();
  });

  it("tries a failed launch check again an hour later and after a restart", async () => {
    vi.mocked(updateCheck).mockResolvedValue({ state: "failed" });
    let stop = startUpdateLoop();
    await flushTimers();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(UPDATE_LAUNCH_DELAY_MS);
    });
    expect(updateCheck).toHaveBeenCalledTimes(1);
    expect(savedUpdates().lastCheckedAt).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(UPDATE_CHECK_TICK_MS);
    });
    expect(updateCheck).toHaveBeenCalledTimes(2);
    stop();

    resetUpdatesForTests();
    vi.mocked(updateCheck).mockClear();
    vi.mocked(updateCheck).mockResolvedValue({ state: "failed" });
    stop = startUpdateLoop();
    await flushTimers();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(UPDATE_LAUNCH_DELAY_MS);
    });
    expect(updateCheck).toHaveBeenCalledTimes(1);
    stop();
  });

  it("checks about an hour after launch when the last check was 23 hours ago", async () => {
    setUpdates({ auto: true, lastCheckedAt: NOW - 23 * 60 * 60 * 1000 });
    const stop = startUpdateLoop();
    await flushTimers();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(UPDATE_LAUNCH_DELAY_MS);
    });
    expect(updateCheck).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(UPDATE_CHECK_TICK_MS);
    });
    expect(updateCheck).toHaveBeenCalledTimes(1);
    stop();
  });

  it("does not save the time or check automatically again after cant_install", async () => {
    vi.mocked(updateCheck).mockResolvedValue({ state: "cant_install", version: "0.1.1" });
    const stop = startUpdateLoop();
    await flushTimers();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(UPDATE_LAUNCH_DELAY_MS);
    });
    expect(updateCheck).toHaveBeenCalledTimes(1);
    expect(savedUpdates().lastCheckedAt).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(UPDATE_CHECK_TICK_MS + UPDATE_CHECK_INTERVAL_MS);
    });
    expect(updateCheck).toHaveBeenCalledTimes(1);
    await act(async () => {
      await checkForUpdates();
    });
    expect(updateCheck).toHaveBeenCalledTimes(2);
    stop();
  });
});
