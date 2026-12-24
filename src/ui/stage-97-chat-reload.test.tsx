// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import { serializeChat } from "../core/chat-file";
import type { ChatFile } from "../core/chat-file";
import {
  libraryList,
  libraryRead,
  libraryReadForReload,
  libraryRememberFingerprint,
  libraryWrite,
} from "../ipc/library";
import {
  loadChatEntry,
  reloadChatEntry,
  resetChatStore,
  saveChatEntry,
  setChatEntry,
  useChatEntry,
} from "./files/chat-store";

vi.mock("../ipc/library", () => ({
  libraryList: vi.fn(),
  libraryRead: vi.fn(),
  libraryReadForReload: vi.fn(),
  libraryRememberFingerprint: vi.fn(),
  libraryTrash: vi.fn(),
  libraryWrite: vi.fn(),
}));

const PATH = "Chats/Chat.grapple.json";
const NOW = "2026-12-23T10:00:00.000Z";
const OLD_FP = { size: 10, modifiedMs: 100, sha256: "a".repeat(64) };
const NEW_FP = { size: 12, modifiedMs: 200, sha256: "b".repeat(64) };

function chat(title: string, text = "Hello"): ChatFile {
  return {
    grapple: 2,
    id: "chat-1",
    title,
    createdAt: NOW,
    updatedAt: NOW,
    threads: [
      {
        id: "main",
        name: "main",
        head: "m1",
        forkedFrom: null,
        model: { provider: "anthropic", id: "claude-opus-5-5" },
        createdAt: NOW,
        updatedAt: NOW,
      },
    ],
    messages: [
      { id: "m1", parentId: null, role: "user", text, createdAt: NOW },
    ],
    receipts: {},
  };
}

function textOf(file: ChatFile): string {
  const serialized = serializeChat(file);
  if (!serialized.ok) throw new Error("bad chat fixture");
  return serialized.text;
}

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
} {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function openEntry(initial: ChatFile) {
  const { result } = renderHook(() => useChatEntry(PATH, () => initial));
  await loadChatEntry(result.current, PATH);
  return result.current;
}

afterEach(() => {
  cleanup();
  resetChatStore();
  vi.clearAllMocks();
});

describe("stage 97 fix: reloading a chat keeps newer work", () => {
  it("keeps the chat in memory when it changes while the reload is reading", async () => {
    const oldChat = chat("Old", "Old text");
    const other = chat("Other", "From another Mac");
    const mine = chat("Mine", "My change");
    vi.mocked(libraryList).mockResolvedValue([]);
    vi.mocked(libraryRead).mockResolvedValue(textOf(oldChat));
    vi.mocked(libraryReadForReload).mockResolvedValue({
      contents: textOf(other),
      fingerprint: NEW_FP,
    });
    const entry = await openEntry(oldChat);
    const read = deferred<{ contents: string; fingerprint: typeof NEW_FP }>();
    vi.mocked(libraryReadForReload).mockReturnValueOnce(read.promise);
    vi.mocked(libraryWrite).mockResolvedValue({ fingerprint: OLD_FP });

    const reload = reloadChatEntry(entry, PATH);
    setChatEntry(entry, mine);
    read.resolve({ contents: textOf(other), fingerprint: NEW_FP });
    await reload;

    expect(entry.chat.title).toBe("Mine");
    expect(vi.mocked(libraryRememberFingerprint)).not.toHaveBeenCalled();

    const saved = await saveChatEntry(entry, { dir: "Chats" });
    expect(saved.ok).toBe(true);
    expect(vi.mocked(libraryWrite)).toHaveBeenCalledWith(PATH, textOf(mine));
  });

  it("keeps the other version in the original and puts this one in the conflict copy", async () => {
    const oldChat = chat("Old", "Old text");
    const other = chat("Other", "From another Mac");
    const mine = chat("Mine", "My change");
    const copyName = "Chat (conflict 2026-12-23 10.00).grapple.json";
    let original = textOf(oldChat);
    const copies = new Map<string, string>();
    vi.mocked(libraryList).mockResolvedValue([]);
    vi.mocked(libraryRead).mockImplementation(async () => original);
    vi.mocked(libraryReadForReload).mockResolvedValue({
      contents: textOf(other),
      fingerprint: NEW_FP,
    });
    vi.mocked(libraryWrite).mockImplementation(async (path, contents) => {
      if (path !== PATH) return {};
      if (contents === textOf(mine) && original === textOf(other)) {
        copies.set(copyName, contents);
        return { conflict: copyName };
      }
      original = contents;
      return { fingerprint: OLD_FP };
    });
    const entry = await openEntry(oldChat);
    const read = deferred<{ contents: string; fingerprint: typeof NEW_FP }>();
    vi.mocked(libraryReadForReload).mockReturnValueOnce(read.promise);

    const reload = reloadChatEntry(entry, PATH);
    setChatEntry(entry, mine);
    original = textOf(other);
    read.resolve({ contents: textOf(other), fingerprint: NEW_FP });
    await reload;

    expect(entry.chat.title).toBe("Mine");
    const saved = await saveChatEntry(entry, { dir: "Chats" });
    expect(saved.ok).toBe(true);
    expect(saved.conflict).toBe(copyName);
    expect(original).toBe(textOf(other));
    expect(copies.get(copyName)).toBe(textOf(mine));
    expect(entry.chat.title).toBe("Other");
  });
});
