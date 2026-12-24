// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHAT_FACTS_CONCURRENCY } from "../../core/config";
import { libraryRead } from "../../ipc/library";
import { makeChatText } from "../test-utils/memory-library";
import { clearChatFactsCache, getChatFacts } from "./chat-facts";

vi.mock("../../ipc/library", () => ({ libraryRead: vi.fn() }));

beforeEach(() => {
  clearChatFactsCache();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("the shared chat facts cache", () => {
  it("never reads more than CHAT_FACTS_CONCURRENCY files at once", async () => {
    let active = 0;
    let peak = 0;
    const pending: Array<() => void> = [];
    const text = makeChatText("Counted", [{ cents: 0.2, input: 100, output: 20 }]);
    vi.mocked(libraryRead).mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          active += 1;
          peak = Math.max(peak, active);
          pending.push(() => {
            active -= 1;
            resolve(text);
          });
        }),
    );

    const results = Array.from({ length: 7 }, (_, index) =>
      getChatFacts(`Chat ${index}.grapple.json`, 10),
    );
    await Promise.resolve();
    expect(active).toBe(Math.min(7, CHAT_FACTS_CONCURRENCY));
    expect(peak).toBeLessThanOrEqual(CHAT_FACTS_CONCURRENCY);

    while (pending.length > 0) {
      pending.shift()?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect(await Promise.all(results)).toEqual(
      Array.from({ length: 7 }, () => ({
        tokens: 120,
        total: { knownCents: 0.002, unknownCount: 0 },
        unknownTitle: null,
      })),
    );
  });

  it("reuses a path until its modified time changes", async () => {
    const text = makeChatText("Cached", [{ cents: 0.1, input: 10, output: 5 }]);
    vi.mocked(libraryRead).mockResolvedValue(text);

    const first = await getChatFacts("One.grapple.json", 100);
    const second = await getChatFacts("One.grapple.json", 100);
    expect(second).toBe(first);
    expect(vi.mocked(libraryRead)).toHaveBeenCalledTimes(1);

    await getChatFacts("One.grapple.json", 101);
    expect(vi.mocked(libraryRead)).toHaveBeenCalledTimes(2);
  });

  it("returns unknown facts for a file that will not parse", async () => {
    vi.mocked(libraryRead).mockResolvedValue("{ not json");
    expect(await getChatFacts("Broken.grapple.json", 1)).toEqual({
      tokens: null,
      total: { knownCents: 0, unknownCount: 1 },
      unknownTitle: null,
    });
  });
});
