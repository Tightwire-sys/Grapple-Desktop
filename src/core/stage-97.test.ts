import { describe, expect, it } from "vitest";
import {
  UPDATE_CHECK_INTERVAL_MS,
  UPDATE_CHECK_TICK_MS,
  UPDATE_LAUNCH_DELAY_MS,
} from "./config";
import {
  checkedAtText,
  downloadPageUrl,
  updateCardRow,
  whatsNewUrl,
} from "./updates";
import type { UpdateState } from "./updates";

const NOW = new Date(2026, 11, 23, 10, 30, 0).getTime();

function row(
  state: UpdateState,
  options: { auto?: boolean; lastCheckedAt?: number | null; justChecked?: boolean } = {},
) {
  return updateCardRow({
    state,
    version: "0.1.0",
    auto: options.auto ?? true,
    lastCheckedAt: options.lastCheckedAt ?? null,
    justChecked: options.justChecked ?? false,
    now: NOW,
  });
}

describe("stage 97: update card rows", () => {
  it("puts the update timings in config", () => {
    expect(UPDATE_LAUNCH_DELAY_MS).toBe(10_000);
    expect(UPDATE_CHECK_TICK_MS).toBe(60 * 60 * 1000);
    expect(UPDATE_CHECK_INTERVAL_MS).toBe(24 * 60 * 60 * 1000);
  });

  it("covers every state in the table with its exact words and buttons", () => {
    expect(row({ state: "idle" }, { lastCheckedAt: NOW - 60_000 })).toEqual({
      title: "Up to date",
      line: "Checked today at 9:14 AM".replace("9:14 AM", checkedTime(NOW - 60_000)),
      buttons: [{ id: "check", label: "Check now", primary: false }],
    });
    expect(row({ state: "idle" })).toEqual({
      title: "Version 0.1.0",
      line: "Not checked yet",
      buttons: [{ id: "check", label: "Check now", primary: false }],
    });
    expect(row({ state: "idle" }, { auto: false })).toEqual({
      title: "Version 0.1.0",
      line: "Automatic updates are off",
      buttons: [{ id: "check", label: "Check now", primary: false }],
    });
    expect(
      row({ state: "idle" }, { auto: false, lastCheckedAt: NOW - 60_000, justChecked: true }),
    ).toEqual({
      title: "Up to date",
      line: `Checked today at ${checkedTime(NOW - 60_000)}`,
      buttons: [{ id: "check", label: "Check now", primary: false }],
    });
    expect(row({ state: "checking" })).toEqual({
      title: "Checking for updates",
      line: "Version 0.1.0",
      buttons: [],
    });
    expect(row({ state: "downloading", version: "0.1.1" })).toEqual({
      title: "Downloading Grapple 0.1.1",
      line: "You can keep working",
      buttons: [],
    });
    expect(row({ state: "ready", version: "0.1.1" })).toEqual({
      title: "Grapple 0.1.1 is ready",
      line: "It opens the next time you start Grapple",
      buttons: [
        { id: "whats_new", label: "What's new", primary: false },
        { id: "restart", label: "Restart to update", primary: true },
      ],
    });
    expect(row({ state: "failed" })).toEqual({
      title: "Couldn't check for updates",
      line: "Grapple will try again later",
      buttons: [{ id: "check", label: "Check now", primary: false }],
    });
    expect(row({ state: "failed" }, { auto: false })).toEqual({
      title: "Couldn't check for updates",
      line: "Check your connection and try again",
      buttons: [{ id: "check", label: "Check now", primary: false }],
    });
    expect(row({ state: "cant_install", version: "0.1.1" })).toEqual({
      title: "Grapple 0.1.1 is available",
      line: "Move Grapple to your Applications folder, or download it again",
      buttons: [{ id: "download", label: "Open download page", primary: false }],
    });
    expect(row({ state: "dev" })).toEqual({
      title: "Version 0.1.0",
      line: "Updates work only in the released app",
      buttons: [],
    });
  });

  it("formats the last check as today with a time, or as a date before today", () => {
    const nineFourteen = new Date(2026, 11, 23, 9, 14, 0).getTime();
    expect(checkedAtText(nineFourteen, NOW)).toBe("Checked today at 9:14 AM");
    const yesterday = new Date(2026, 11, 22, 21, 5, 0).getTime();
    expect(checkedAtText(yesterday, NOW)).toBe("Checked Dec 22");
    const lastYear = new Date(2025, 11, 22, 21, 5, 0).getTime();
    expect(checkedAtText(lastYear, NOW)).toBe("Checked Dec 22, 2025");
  });

  it("builds the two release links", () => {
    expect(whatsNewUrl("0.1.1")).toBe(
      "https://github.com/Tightwire-sys/Grapple-Desktop/releases/tag/v0.1.1",
    );
    expect(downloadPageUrl()).toBe(
      "https://github.com/Tightwire-sys/Grapple-Desktop/releases/latest",
    );
  });
});

function checkedTime(ms: number): string {
  const date = new Date(ms);
  const hours = date.getHours();
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${hours % 12 || 12}:${minutes} ${hours >= 12 ? "PM" : "AM"}`;
}
