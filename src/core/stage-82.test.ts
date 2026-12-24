import { describe, expect, it } from "vitest";
import { DRAFT_SAVE_DEBOUNCE_MS, DRAFTS_MAX_BYTES, DRAFTS_MAX_COUNT } from "./config";
import {
  chatDraftKey,
  fitDraftsForSave,
  folderDraftKey,
  NEW_TAB_DRAFT_KEY,
  parseDrafts,
  serializeDrafts,
} from "./drafts";
import type { DraftEntry, DraftsMap } from "./drafts";

function entry(text: string, at: number, quotes: string[] = []): DraftEntry {
  return { text, quotes, at };
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

describe("stage 82: draft file format", () => {
  it("round trips a file of drafts", () => {
    const drafts: DraftsMap = {
      [chatDraftKey("chat-a", "main")]: entry("hello", 10, ["a quote"]),
      [folderDraftKey("Thesis")]: entry("unsent", 11),
      [NEW_TAB_DRAFT_KEY]: entry("new page", 12, ["one", "two"]),
    };
    const text = serializeDrafts(drafts);
    const parsed = parseDrafts(text);
    expect(parsed.valid).toBe(true);
    expect(parsed.drafts).toEqual(drafts);
  });

  it("skips entries that don't fit the shape and keeps good ones", () => {
    const text = JSON.stringify({
      version: 1,
      drafts: {
        good: { text: "ok", quotes: ["q"], at: 5 },
        noText: { quotes: [], at: 5 },
        badText: { text: 4, quotes: [], at: 5 },
        noQuotes: { text: "x", at: 5 },
        badQuotes: { text: "x", quotes: ["a", 2], at: 5 },
        badAt: { text: "x", quotes: [], at: "now" },
        nullEntry: null,
      },
    });
    const parsed = parseDrafts(text);
    expect(parsed.valid).toBe(true);
    expect(parsed.drafts).toEqual({ good: entry("ok", 5, ["q"]) });
  });

  it("treats an empty file as empty and a broken top level as invalid", () => {
    expect(parseDrafts("")).toEqual({ valid: true, drafts: {} });
    for (const bad of [
      "{nope",
      "[]",
      JSON.stringify({ version: 2, drafts: {} }),
      JSON.stringify({ version: 1, drafts: [] }),
      JSON.stringify({ version: 1 }),
    ]) {
      expect(parseDrafts(bad), bad).toEqual({ valid: false, drafts: {} });
    }
  });

  it("keeps the newest 200 drafts and never drops the one being typed", () => {
    expect(DRAFTS_MAX_COUNT).toBe(200);
    const drafts: DraftsMap = {};
    for (let index = 0; index < 205; index += 1) {
      drafts[`d${index}`] = entry(`text ${index}`, index);
    }
    // d0 is the oldest, and it is the one being typed.
    const fitted = fitDraftsForSave(drafts, "d0");
    expect(Object.keys(fitted)).toHaveLength(200);
    expect(fitted.d0).toBeDefined();
    expect(fitted.d1).toBeUndefined();
    expect(fitted.d2).toBeUndefined();
    expect(fitted.d3).toBeUndefined();
    expect(fitted.d4).toBeUndefined();
    expect(fitted.d5).toBeUndefined();
    expect(fitted.d6).toBeDefined();
    expect(fitted.d204).toBeDefined();
  });

  it("stays under 4 MB as saved, dropping oldest first and keeping the one being typed", () => {
    expect(DRAFTS_MAX_BYTES).toBe(4 * 1024 * 1024);
    const chunk = "x".repeat(900_000);
    const drafts: DraftsMap = {
      active: entry("typed now", 1),
      oldest: entry(chunk, 2),
      middle: entry(chunk, 3),
      newest: entry(chunk, 4),
    };
    const fitted = fitDraftsForSave(drafts, "active");
    expect(byteLength(serializeDrafts(fitted))).toBeLessThanOrEqual(DRAFTS_MAX_BYTES);
    expect(fitted.active).toEqual(drafts.active);
    expect(fitted.oldest).toBeDefined();
    expect(fitted.middle).toBeDefined();
    expect(fitted.newest).toBeDefined();

    const bigger: DraftsMap = {
      ...drafts,
      older: entry(chunk, 0),
      oldest2: entry(chunk, 1),
    };
    const trimmed = fitDraftsForSave(bigger, "active");
    expect(byteLength(serializeDrafts(trimmed))).toBeLessThanOrEqual(DRAFTS_MAX_BYTES);
    expect(trimmed.active).toBeDefined();
    expect(trimmed.older).toBeUndefined();
  });

  it("has the 300 ms debounce and stable keys", () => {
    expect(DRAFT_SAVE_DEBOUNCE_MS).toBe(300);
    expect(chatDraftKey("chat-1", "thread-2")).not.toBe(chatDraftKey("chat-2", "thread-1"));
    expect(folderDraftKey("Chats")).not.toBe(NEW_TAB_DRAFT_KEY);
  });
});
