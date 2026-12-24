import { afterEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { getAppInfo } from "./app";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

afterEach(() => {
  vi.clearAllMocks();
});

describe("getAppInfo", () => {
  it("invokes app_info and returns its result", async () => {
    const info = { name: "Grapple", version: "0.1.0" };
    vi.mocked(invoke).mockResolvedValue(info);

    await expect(getAppInfo()).resolves.toEqual(info);
    expect(vi.mocked(invoke)).toHaveBeenCalledWith("app_info");
  });
});
