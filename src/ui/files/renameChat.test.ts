// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renameChat } from "./renameChat";
import { libraryRead, libraryRename, libraryWrite } from "../../ipc/library";

vi.mock("../../ipc/library", () => ({
  libraryRead: vi.fn(),
  libraryWrite: vi.fn(),
  libraryRename: vi.fn(),
}));

const CHAT = JSON.stringify({
  grapple: 1,
  id: "c1",
  title: "Old",
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
  model: { provider: "demo", id: "grapple-demo" },
  head: "m1",
  messages: [
    { id: "m1", parentId: null, role: "user", text: "Hi", createdAt: "2026-12-01T10:00:00.000Z" },
  ],
  receipts: {},
});

beforeEach(() => {
  vi.mocked(libraryRead).mockResolvedValue(CHAT);
  vi.mocked(libraryWrite).mockResolvedValue(undefined);
  vi.mocked(libraryRename).mockResolvedValue(undefined);
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("renameChat", () => {
  it("writes the new title into the file, then renames the file", async () => {
    const result = await renameChat("Plan.grapple.json", "Launched.grapple.json", "Launched");

    expect(result).toEqual({ ok: true });
    expect(vi.mocked(libraryWrite)).toHaveBeenCalledWith(
      "Plan.grapple.json",
      expect.stringContaining('"title": "Launched"'),
    );
    expect(vi.mocked(libraryRename)).toHaveBeenCalledWith(
      "Plan.grapple.json",
      "Launched.grapple.json",
    );
  });

  it("does not rename the file when only the title changed", async () => {
    await renameChat("Plan.grapple.json", "Plan.grapple.json", "Better name");

    expect(vi.mocked(libraryWrite)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(libraryRename)).not.toHaveBeenCalled();
  });

  it("changes nothing when the file will not parse", async () => {
    vi.mocked(libraryRead).mockResolvedValue("{ not json");

    const result = await renameChat("Plan.grapple.json", "Launched.grapple.json", "Launched");

    expect(result.ok).toBe(false);
    expect(vi.mocked(libraryWrite)).not.toHaveBeenCalled();
    expect(vi.mocked(libraryRename)).not.toHaveBeenCalled();
  });
});
