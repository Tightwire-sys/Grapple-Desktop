import { afterEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { deleteKey, keyStatus, saveKey } from "./keys";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

afterEach(() => {
  vi.clearAllMocks();
});

describe("key wrappers", () => {
  it("keyStatus invokes key_status with the provider", async () => {
    vi.mocked(invoke).mockResolvedValue(true);
    await expect(keyStatus("anthropic")).resolves.toBe(true);
    expect(vi.mocked(invoke)).toHaveBeenCalledWith("key_status", { provider: "anthropic" });
  });

  it("saveKey invokes save_key with the provider and key", async () => {
    vi.mocked(invoke).mockResolvedValue(undefined);
    await saveKey("anthropic", "grapple-test-key-1234");
    expect(vi.mocked(invoke)).toHaveBeenCalledWith("save_key", {
      provider: "anthropic",
      key: "grapple-test-key-1234",
    });
  });

  it("deleteKey invokes delete_key with the provider", async () => {
    vi.mocked(invoke).mockResolvedValue(undefined);
    await deleteKey("anthropic");
    expect(vi.mocked(invoke)).toHaveBeenCalledWith("delete_key", { provider: "anthropic" });
  });
});
