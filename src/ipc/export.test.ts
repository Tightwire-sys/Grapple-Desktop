import { afterEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { feedbackEmail, openLink } from "./export";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

afterEach(() => {
  vi.clearAllMocks();
});

describe("feedbackEmail", () => {
  it("invokes feedback_email with no arguments", async () => {
    vi.mocked(invoke).mockResolvedValue(undefined);

    await expect(feedbackEmail()).resolves.toBeUndefined();
    expect(vi.mocked(invoke)).toHaveBeenCalledWith("feedback_email");
  });

  it("still invokes open_link with its url", async () => {
    vi.mocked(invoke).mockResolvedValue(undefined);

    await openLink("https://example.com");
    expect(vi.mocked(invoke)).toHaveBeenCalledWith("open_link", { url: "https://example.com" });
  });
});
