// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseSettingsFile } from "../core/settings-file";
import type { Receipt } from "../core/types";
import { settingsWrite } from "../ipc/library";
import {
  applyAppearance,
  flushPrefs,
  hydratePrefs,
  loadAppearance,
  loadModelUsage,
  loadWallpaper,
  recordModelUse,
  saveAppearance,
  saveWallpaper,
} from "./prefs";

vi.mock("../ipc/library", () => ({ settingsWrite: vi.fn() }));

function storedValues(): Record<string, string> {
  const calls = vi.mocked(settingsWrite).mock.calls;
  const last = calls[calls.length - 1]?.[0] ?? "";
  return parseSettingsFile(last).values;
}

beforeEach(() => {
  window.localStorage.clear();
  document.documentElement.removeAttribute("data-theme");
  hydratePrefs({});
  vi.mocked(settingsWrite).mockResolvedValue(undefined);
});

afterEach(() => {
  window.localStorage.clear();
  document.documentElement.removeAttribute("data-theme");
  vi.clearAllMocks();
});

describe("the appearance setting", () => {
  it("defaults to Dark", () => {
    expect(loadAppearance()).toBe("dark");
    applyAppearance(loadAppearance());
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  });

  it("sets data-theme and persists the choice in settings", async () => {
    saveAppearance("dark");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    await flushPrefs();
    expect(storedValues()["grapple.appearance"]).toBe("dark");
    expect(loadAppearance()).toBe("dark");

    saveAppearance("light");
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    await flushPrefs();
    expect(storedValues()["grapple.appearance"]).toBe("light");
  });

  it("System removes data-theme, so the OS decides", async () => {
    saveAppearance("dark");
    saveAppearance("system");
    expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
    await flushPrefs();
    expect(storedValues()["grapple.appearance"]).toBe("system");
  });

  it("ignores a stored value that is not a mode", () => {
    hydratePrefs({ "grapple.appearance": "sepia" });
    expect(loadAppearance()).toBe("dark");
  });
});

describe("settings writes", () => {
  it("debounces writes and flushes them immediately when asked", async () => {
    vi.useFakeTimers();
    try {
      hydratePrefs({});
      saveWallpaper("topo");
      expect(settingsWrite).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(299);
      expect(settingsWrite).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(settingsWrite).toHaveBeenCalledTimes(1);
      saveWallpaper("rope");
      await flushPrefs();
      expect(settingsWrite).toHaveBeenCalledTimes(2);
      expect(settingsWrite).toHaveBeenLastCalledWith(expect.stringContaining("rope"));
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the wallpaper setting", () => {
  it("defaults to the dot grid and persists each choice", async () => {
    expect(loadWallpaper()).toBe("dot");
    saveWallpaper("topo");
    expect(loadWallpaper()).toBe("topo");
    await flushPrefs();
    expect(storedValues()["grapple.wallpaper"]).toBe("topo");
    saveWallpaper("rope");
    expect(loadWallpaper()).toBe("rope");
  });

  it("ignores a stored value that is not a wallpaper", () => {
    hydratePrefs({ "grapple.wallpaper": "lava" });
    expect(loadWallpaper()).toBe("dot");
  });
});

function receipt(overrides: Partial<Receipt> = {}): Receipt {
  return {
    id: "r1",
    provider: "openrouter",
    model: "deepseek/deepseek-v4",
    startedAt: "2026-12-03T09:59:00.000Z",
    finishedAt: "2026-12-03T10:00:00.000Z",
    request: { url: "", headers: {}, body: "" },
    response: {},
    ...overrides,
  };
}

const MODEL = { provider: "openrouter" as const, id: "deepseek/deepseek-v4" };

describe("the model usage store", () => {
  it("records one entry for a successful send", () => {
    recordModelUse(MODEL, receipt());
    expect(loadModelUsage()).toEqual([
      { provider: "openrouter", id: "deepseek/deepseek-v4", at: "2026-12-03T10:00:00.000Z" },
    ]);
  });

  it("records nothing for a failed send", () => {
    recordModelUse(MODEL, receipt({ response: { error: { kind: "openrouter_429", message: "Slow down." } } }));
    expect(loadModelUsage()).toEqual([]);
  });

  it("records nothing for a cancelled send", () => {
    recordModelUse(MODEL, receipt({ response: { error: { kind: "cancelled", message: "Stopped." } } }));
    expect(loadModelUsage()).toEqual([]);
  });

  it("keeps at most the last 200 sends", () => {
    for (let index = 0; index < 205; index += 1) {
      recordModelUse({ provider: "demo", id: `m${index}` }, receipt({ finishedAt: `2026-12-03T10:00:00.${index}Z` }));
    }
    const usage = loadModelUsage();
    expect(usage).toHaveLength(200);
    expect(usage[0]?.id).toBe("m5");
    expect(usage[199]?.id).toBe("m204");
  });

  it("ignores a stored value that is not a list of sends", () => {
    hydratePrefs({ "grapple.model-usage": "{not json" });
    expect(loadModelUsage()).toEqual([]);
  });
});
