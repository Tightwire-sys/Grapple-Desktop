import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  commitBranch,
  conversationFromChat,
  parseChat,
  promoteThread,
  removeThread,
  renameThread,
  serializeChat,
  startBranch,
  threadName,
  threadPath,
  threadSummary,
  threadsForList,
  type ChatFile,
  type ChatMessage,
} from "./chat-file";
import { buildAnthropicRequest } from "./providers/anthropic";
import type { Message } from "./types";

const V1 = `${process.cwd()}/tests/fixtures/chat-v1.grapple.json`;
const V2 = `${process.cwd()}/tests/fixtures/chat-v2-branched.grapple.json`;

function mustParse(text: string): ChatFile {
  const result = parseChat(text);
  if (!result.ok) throw new Error(result.error.message);
  return result.chat;
}

function messages(chat: ChatFile, threadId: string): Message[] {
  return threadPath(chat, threadId).map((message) => ({
    id: message.id,
    role: message.role,
    text: message.text,
    createdAt: message.createdAt,
    ...(message.receiptId === undefined ? {} : { receiptId: message.receiptId }),
  }));
}

function appendMessage(
  chat: ChatFile,
  threadId: string,
  message: ChatMessage,
): ChatFile {
  const thread = chat.threads.find((item) => item.id === threadId);
  if (!thread) throw new Error("No such thread.");
  const previousHead = thread.head;
  const parentId = previousHead;
  const stored: ChatMessage = { ...message, parentId };
  return {
    ...chat,
    updatedAt: message.createdAt,
    messages: [...chat.messages, stored],
    threads: chat.threads.map((item) =>
      item.id === threadId
        ? { ...item, head: stored.id, updatedAt: message.createdAt }
        : item,
    ),
  };
}

describe("stage 30 Part A: chat file version 2", () => {
  it("reads the v1 fixture as one main thread with the same messages in order", () => {
    const chat = mustParse(readFileSync(V1, "utf8"));
    expect(chat.grapple).toBe(2);
    expect(chat.threads).toEqual([
      {
        id: "main",
        name: "main",
        head: "msg-4",
        forkedFrom: null,
        model: { provider: "anthropic", id: "claude-haiku-5-5" },
        createdAt: "2026-12-01T21:52:38.281Z",
        updatedAt: "2026-12-01T21:53:03.220Z",
        tips: [],
      },
    ]);
    expect(chat.messages.map((message) => message.id)).toEqual([
      "msg-1",
      "msg-2",
      "msg-3",
      "msg-4",
    ]);
    expect(threadPath(chat, "main").map((message) => message.id)).toEqual([
      "msg-1",
      "msg-2",
      "msg-3",
      "msg-4",
    ]);
  });

  it("round-trips a v1 file through version 2 without losing a message or receipt", () => {
    const original = mustParse(readFileSync(V1, "utf8"));
    const serialized = serializeChat(original);
    if (!serialized.ok) throw new Error(serialized.error.message);
    const parsed = JSON.parse(serialized.text) as Record<string, unknown>;
    expect(parsed.grapple).toBe(2);
    expect(parsed).not.toHaveProperty("head");
    expect(parsed).not.toHaveProperty("model");
    expect(Array.isArray(parsed.threads)).toBe(true);

    const again = mustParse(serialized.text);
    expect(again.messages).toEqual(original.messages);
    expect(again.receipts).toEqual(original.receipts);
    expect(threadPath(again, "main")).toEqual(threadPath(original, "main"));
  });

  it("reads a newer version as newer_version", () => {
    const newer = { ...JSON.parse(readFileSync(V2, "utf8")), grapple: 3 };
    const result = parseChat(JSON.stringify(newer));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("newer_version");
  });

  it("rejects unknown thread ids, cycles and a forkedFrom that is not an assistant reply", () => {
    const base = JSON.parse(readFileSync(V2, "utf8")) as {
      threads: Array<{ head: string; forkedFrom: string | null }>;
      messages: Array<{ id: string; parentId: string | null }>;
      receipts: Record<string, { threadId?: string }>;
    };

    const unknownHead = structuredClone(base);
    unknownHead.threads[1]!.head = "missing-message";
    expect(parseChat(JSON.stringify(unknownHead)).ok).toBe(false);

    const unknownThread = structuredClone(base);
    unknownThread.receipts.r1!.threadId = "missing-thread";
    expect(parseChat(JSON.stringify(unknownThread)).ok).toBe(false);

    const cycle = structuredClone(base);
    cycle.messages.find((message) => message.id === "m5")!.parentId = "m6";
    expect(parseChat(JSON.stringify(cycle)).ok).toBe(false);

    const notReply = structuredClone(base);
    notReply.threads[1]!.forkedFrom = "m1";
    expect(parseChat(JSON.stringify(notReply)).ok).toBe(false);
  });

  it("shares exactly the messages up to forkedFrom between a branched chat's paths", () => {
    const chat = mustParse(readFileSync(V2, "utf8"));
    const main = threadPath(chat, "main").map((message) => message.id);
    const side = threadPath(chat, chat.threads[1]!.id).map((message) => message.id);
    expect(main).toEqual(["m1", "m2", "m3", "m4"]);
    expect(side).toEqual(["m1", "m2", "m5", "m6"]);
    let shared = 0;
    while (main[shared] !== undefined && main[shared] === side[shared]) shared += 1;
    expect(main.slice(0, shared)).toEqual(["m1", "m2"]);
    expect(main[shared - 1]).toBe(chat.threads[1]!.forkedFrom);
    expect(side).not.toContain("m3");
    expect(side).not.toContain("m4");
    expect(main).not.toContain("m5");
    expect(main).not.toContain("m6");
  });

  it("startBranch refuses a user message and takes the reply receipt's model", () => {
    const chat = mustParse(readFileSync(V2, "utf8"));
    expect(() => startBranch(chat, "m1", "2026-12-02T10:00:00.000Z")).toThrow();
    const draft = startBranch(chat, "m2", "2026-12-02T10:00:00.000Z");
    expect(draft.forkedFrom).toBe("m2");
    expect(draft.createdAt).toBe("2026-12-02T10:00:00.000Z");
    expect(draft.model).toEqual({ provider: "anthropic", id: "claude-haiku-5-5" });
  });

  it("startBranch falls back to the thread's model when the reply has no receipt", () => {
    const chat = mustParse(readFileSync(V2, "utf8"));
    const withoutReceipt: ChatFile = {
      ...chat,
      messages: chat.messages.map((message) =>
        message.id === "m2" ? { ...message, receiptId: undefined } : message,
      ),
      threads: chat.threads.map((thread) =>
        thread.id === "main"
          ? { ...thread, model: { provider: "anthropic", id: "claude-sonnet-5-5" } }
          : thread,
      ),
    };
    const draft = startBranch(withoutReceipt, "m2", "2026-12-02T10:00:00.000Z");
    expect(draft.model).toEqual({ provider: "anthropic", id: "claude-sonnet-5-5" });
  });

  it("commitBranch adds the thread and its first message without mutating the old chat", () => {
    const chat = mustParse(readFileSync(V2, "utf8"));
    const before = structuredClone(chat);
    const draft = startBranch(chat, "m2", "2026-12-02T10:00:00.000Z");
    const first: Message = {
      id: "u-new",
      role: "user",
      text: "A different direction",
      createdAt: "2026-12-02T10:00:01.000Z",
    };
    const next = commitBranch(chat, draft, first, threadName(first.text));
    expect(chat).toEqual(before);
    const oldIds = new Set(before.threads.map((item) => item.id));
    const thread = next.threads.find((item) => !oldIds.has(item.id));
    expect(thread).toMatchObject({
      name: "A different direction",
      head: "u-new",
      forkedFrom: "m2",
      model: draft.model,
      createdAt: "2026-12-02T10:00:00.000Z",
      updatedAt: "2026-12-02T10:00:01.000Z",
    });
    const stored = next.messages.find((message) => message.id === "u-new");
    expect(stored?.parentId).toBe("m2");
    expect(threadPath(next, thread!.id).map((message) => message.id)).toEqual([
      "m1",
      "m2",
      "u-new",
    ]);
  });

  it("names a thread from its first words at a word boundary, up to 40 characters", () => {
    expect(threadName("Budget in euros")).toBe("Budget in euros");
    const name = threadName(
      "Plan a much shorter launch introduction that runs well past the limit today",
    );
    expect(Array.from(name).length).toBeLessThanOrEqual(40);
    expect(name.endsWith(" ")).toBe(false);
    expect(
      "Plan a much shorter launch introduction that runs well past the limit today".startsWith(name),
    ).toBe(true);
    expect(threadName("   ")).toBe("branch");
    expect(threadName("# ")).toBe("branch");
    expect(threadName("a".repeat(60))).toBe("branch");
  });

  it("lists main first, then side threads newest updatedAt first", () => {
    const chat = mustParse(readFileSync(V2, "utf8"));
    const older = {
      ...chat.threads[1]!,
      id: "older",
      name: "Older",
      updatedAt: "2026-12-01T21:54:00.000Z",
    };
    const newer = {
      ...chat.threads[1]!,
      id: "newer",
      name: "Newer",
      updatedAt: "2026-12-01T21:56:00.000Z",
    };
    const listed = threadsForList({
      ...chat,
      threads: [chat.threads[0]!, older, chat.threads[1]!, newer],
    });
    expect(listed.map((thread) => thread.id)).toEqual([
      "main",
      "newer",
      "thread-make-it-shorter",
      "older",
    ]);
  });

  it("serializes the v2 branched fixture in a stable shape", () => {
    const text = readFileSync(V2, "utf8");
    const chat = mustParse(text);
    const serialized = serializeChat(chat);
    if (!serialized.ok) throw new Error(serialized.error.message);
    expect(mustParse(serialized.text)).toEqual(chat);
  });
});

describe("stage 30 Part B and rule 69: one thread per send", () => {
  it("builds three payloads from a chat with two branches off one reply", () => {
    let chat = mustParse(readFileSync(V2, "utf8"));
    chat = commitBranch(
      chat,
      startBranch(chat, "m2", "2026-12-02T10:00:00.000Z"),
      {
        id: "u-branch-a",
        role: "user",
        text: "Branch A question",
        createdAt: "2026-12-02T10:00:01.000Z",
      },
      "Branch A question",
    );
    const branchA = chat.threads[chat.threads.length - 1]!.id;
    chat = commitBranch(
      chat,
      startBranch(chat, "m2", "2026-12-02T10:00:02.000Z"),
      {
        id: "u-branch-b",
        role: "user",
        text: "Branch B question",
        createdAt: "2026-12-02T10:00:03.000Z",
      },
      "Branch B question",
    );
    const branchB = chat.threads[chat.threads.length - 1]!.id;
    const side = "thread-make-it-shorter";

    chat = appendMessage(chat, "main", {
      id: "u-main-2",
      parentId: null,
      role: "user",
      text: "Main follow-up",
      createdAt: "2026-12-02T10:01:00.000Z",
    });
    chat = appendMessage(chat, side, {
      id: "u-side-2",
      parentId: null,
      role: "user",
      text: "Side follow-up",
      createdAt: "2026-12-02T10:01:01.000Z",
    });
    chat = appendMessage(chat, branchA, {
      id: "u-a-2",
      parentId: null,
      role: "user",
      text: "Branch A follow-up",
      createdAt: "2026-12-02T10:01:02.000Z",
    });
    chat = appendMessage(chat, branchB, {
      id: "u-b-2",
      parentId: null,
      role: "user",
      text: "Branch B follow-up",
      createdAt: "2026-12-02T10:01:03.000Z",
    });

    function payload(threadId: string): Array<{ role: string; content: string }> {
      const conversation = conversationFromChat(chat, threadId);
      const built = buildAnthropicRequest({
        model: "claude-haiku-5-5",
        messages: conversation.messages,
      });
      if (!built.ok) throw new Error(built.error.message);
      return (JSON.parse(built.request.body) as {
        messages: Array<{ role: string; content: string }>;
      }).messages;
    }

    expect(payload("main").map((message) => message.content)).toEqual([
      "Plan the Friday launch.",
      "Here is a short launch plan.",
      "Add a budget line.",
      "Add a budget line of $500.",
      "Main follow-up",
    ]);
    expect(payload(side).map((message) => message.content)).toEqual([
      "Plan the Friday launch.",
      "Here is a short launch plan.",
      "Make it shorter.",
      "Doors open at nine. That is the launch.",
      "Side follow-up",
    ]);
    expect(payload(branchA).map((message) => message.content)).toEqual([
      "Plan the Friday launch.",
      "Here is a short launch plan.",
      "Branch A question",
      "Branch A follow-up",
    ]);
    expect(payload(branchB).map((message) => message.content)).toEqual([
      "Plan the Friday launch.",
      "Here is a short launch plan.",
      "Branch B question",
      "Branch B follow-up",
    ]);

    for (const [threadId, forbidden] of [
      ["main", ["Make it shorter.", "Branch A question", "Branch B question"]],
      [side, ["Add a budget line.", "Branch A question", "Branch B question"]],
      [branchA, ["Add a budget line.", "Make it shorter.", "Branch B question"]],
      [branchB, ["Add a budget line.", "Make it shorter.", "Branch A question"]],
    ] as const) {
      const contents = payload(threadId).map((message) => message.content);
      for (const text of forbidden) expect(contents).not.toContain(text);
    }
    expect(messages(chat, side).map((message) => message.id)).toEqual([
      "m1",
      "m2",
      "m5",
      "m6",
      "u-side-2",
    ]);
  });
});

describe("stage 31: promote and remove threads", () => {
  it("promotes a side thread to threads[0] without moving any message", () => {
    const chat = mustParse(readFileSync(V2, "utf8"));
    const beforePaths = Object.fromEntries(
      chat.threads.map((thread) => [thread.id, threadPath(chat, thread.id).map((m) => m.id)]),
    );
    const beforeMessages = structuredClone(chat.messages);

    const promoted = promoteThread(chat, "thread-make-it-shorter");

    expect(promoted.threads[0]).toMatchObject({
      id: "thread-make-it-shorter",
      name: "main",
      forkedFrom: null,
    });
    expect(promoted.threads[1]).toMatchObject({
      id: "main",
      name: "former main",
      forkedFrom: "m2",
    });
    expect(promoted.messages).toEqual(beforeMessages);
    for (const message of beforeMessages) {
      expect(promoted.messages.find((item) => item.id === message.id)).toMatchObject({
        id: message.id,
        parentId: message.parentId,
        text: message.text,
      });
    }
    for (const thread of promoted.threads) {
      expect(threadPath(promoted, thread.id).map((m) => m.id)).toEqual(beforePaths[thread.id]);
    }
    expect(threadsForList(promoted).map((thread) => thread.id)).toEqual([
      "thread-make-it-shorter",
      "main",
    ]);

    const roundTrip = parseChat((serializeChat(promoted) as { ok: true; text: string }).text);
    expect(roundTrip.ok).toBe(true);
    expect(conversationFromChat(promoted).threadId).toBe("thread-make-it-shorter");
    expect(conversationFromChat(promoted).messages.map((message) => message.id)).toEqual([
      "m1",
      "m2",
      "m5",
      "m6",
    ]);
  });

  it("promoting main changes nothing, and promoting a contained side keeps the old main as former main", () => {
    const chat = mustParse(readFileSync(V2, "utf8"));
    expect(promoteThread(chat, "main")).toEqual(chat);

    const made = [{ path: "Chats/plan.md", threadId: "main", messageId: "m4" }];
    const shortMain: ChatFile = {
      ...chat,
      threads: [{ ...chat.threads[0]!, head: "m2" }, chat.threads[1]!],
      messages: chat.messages.filter((message) => message.id !== "m3" && message.id !== "m4"),
      receipts: { r1: chat.receipts.r1!, r3: chat.receipts.r3! },
      made,
    };
    const promoted = promoteThread(shortMain, "thread-make-it-shorter");
    expect(promoted.threads).toHaveLength(2);
    expect(promoted.threads[0]).toMatchObject({
      id: "thread-make-it-shorter",
      name: "main",
      forkedFrom: null,
    });
    expect(promoted.threads[1]).toMatchObject({
      id: "main",
      name: "former main",
      head: "m2",
      forkedFrom: "m2",
    });
    expect(promoted.messages).toEqual(shortMain.messages);
    expect(promoted.receipts).toEqual(shortMain.receipts);
    expect(promoted.made).toEqual(made);
    expect(threadPath(promoted, "thread-make-it-shorter").map((m) => m.id)).toEqual([
      ...threadPath(shortMain, "thread-make-it-shorter").map((m) => m.id),
    ]);
    expect(threadPath(promoted, "main").map((m) => m.id)).toEqual(
      threadPath(shortMain, "main").map((m) => m.id),
    );
    const roundTrip = parseChat((serializeChat(promoted) as { ok: true; text: string }).text);
    expect(roundTrip.ok).toBe(true);
  });

  it("promoting a branch of main's last reply keeps two threads and every message", () => {
    const fixture = mustParse(readFileSync(V2, "utf8"));
    const chat: ChatFile = {
      ...fixture,
      threads: [fixture.threads[0]!],
      messages: fixture.messages.filter((message) =>
        ["m1", "m2", "m3", "m4"].includes(message.id),
      ),
      receipts: { r1: fixture.receipts.r1!, r2: fixture.receipts.r2! },
    };
    const branched = commitBranch(
      chat,
      startBranch(chat, "m4", "2026-12-02T10:00:00.000Z"),
      {
        id: "u-last",
        role: "user",
        text: "One more step.",
        createdAt: "2026-12-02T10:00:01.000Z",
      },
      "One more step",
    );
    const sideId = branched.threads[branched.threads.length - 1]!.id;
    const pathBefore = threadPath(branched, sideId).map((message) => message.id);
    const messagesBefore = structuredClone(branched.messages);

    const promoted = promoteThread(branched, sideId);

    expect(promoted.threads).toHaveLength(2);
    expect(promoted.threads[0]).toMatchObject({ id: sideId, name: "main", forkedFrom: null });
    expect(promoted.threads[1]).toMatchObject({
      id: "main",
      name: "former main",
      head: "m4",
      forkedFrom: "m4",
    });
    expect(promoted.messages).toEqual(messagesBefore);
    expect(threadPath(promoted, sideId).map((message) => message.id)).toEqual(pathBefore);
    for (const message of messagesBefore) {
      expect(promoted.messages.find((item) => item.id === message.id)).toMatchObject({
        id: message.id,
        parentId: message.parentId,
        text: message.text,
      });
    }
    expect(promoted.receipts.r1?.threadId).toBe("main");
    expect(promoted.receipts.r2?.threadId).toBe("main");
    const roundTrip = parseChat((serializeChat(promoted) as { ok: true; text: string }).text);
    expect(roundTrip.ok, roundTrip.ok ? "" : roundTrip.error.message).toBe(true);
  });

  it("numbers a colliding former main name, and promoting it back restores the layout", () => {
    const chat = mustParse(readFileSync(V2, "utf8"));
    const originalPaths = Object.fromEntries(
      chat.threads.map((thread) => [thread.id, threadPath(chat, thread.id).map((m) => m.id)]),
    );
    const withName: ChatFile = {
      ...chat,
      threads: [
        ...chat.threads,
        {
          ...chat.threads[1]!,
          id: "thread-other",
          name: "former main",
        },
      ],
    };
    const first = promoteThread(withName, "thread-make-it-shorter");
    expect(first.threads.find((thread) => thread.id === "main")?.name).toBe("former main 2");

    const promoted = promoteThread(chat, "thread-make-it-shorter");
    const back = promoteThread(promoted, "main");
    expect(back.threads[0]).toMatchObject({ id: "main", name: "main", forkedFrom: null });
    expect(back.threads[1]).toMatchObject({
      id: "thread-make-it-shorter",
      name: "former main",
    });
    for (const thread of back.threads) {
      expect(threadPath(back, thread.id).map((m) => m.id)).toEqual(originalPaths[thread.id]);
    }
  });

  it("removes a side thread into a standalone v2 chat and drops only unreachable data", () => {
    const chat = mustParse(readFileSync(V2, "utf8"));
    const { chat: remaining, removed } = removeThread(chat, "thread-make-it-shorter");

    expect(remaining.threads.map((thread) => thread.id)).toEqual(["main"]);
    expect(remaining.messages.map((message) => message.id)).toEqual(["m1", "m2", "m3", "m4"]);
    expect(remaining.messages.map((message) => message.parentId)).toEqual([
      null,
      "m1",
      "m2",
      "m3",
    ]);
    expect(Object.keys(remaining.receipts).sort()).toEqual(["r1", "r2"]);
    for (const message of remaining.messages) {
      if (message.receiptId) expect(remaining.receipts[message.receiptId]).toBeTruthy();
    }
    expect(threadPath(remaining, "main").map((message) => message.id)).toEqual([
      "m1",
      "m2",
      "m3",
      "m4",
    ]);

    expect(removed.grapple).toBe(2);
    expect(removed.title).toBe("Friday launch plan, Make it shorter");
    expect(removed.threads).toHaveLength(1);
    expect(removed.threads[0]).toMatchObject({
      id: "main",
      name: "main",
      head: "m6",
      forkedFrom: null,
    });
    expect(removed.messages.map((message) => message.id)).toEqual(["m1", "m2", "m5", "m6"]);
    expect(removed.messages.map((message) => message.parentId)).toEqual([null, "m1", "m2", "m5"]);
    expect(Object.keys(removed.receipts).sort()).toEqual(["r1", "r3"]);
    for (const message of removed.messages) {
      if (message.receiptId) expect(removed.receipts[message.receiptId]).toBeTruthy();
    }
    const serialized = serializeChat(removed);
    expect(serialized.ok).toBe(true);
    if (serialized.ok) {
      const parsed = parseChat(serialized.text);
      expect(parsed.ok, parsed.ok ? "" : parsed.error.message).toBe(true);
      if (parsed.ok) expect(parsed.chat).toEqual(removed);
    }
    expect(() => removeThread(chat, "main")).toThrow();
  });

  it("keeps shared history and shared receipts reached by another side thread", () => {
    const chat = mustParse(readFileSync(V2, "utf8"));
    const shared = commitBranch(
      chat,
      startBranch(chat, "m2", "2026-12-02T10:00:00.000Z"),
      {
        id: "u-other",
        role: "user",
        text: "Another side",
        createdAt: "2026-12-02T10:00:01.000Z",
      },
      "Another side",
    );
    const other = shared.threads[shared.threads.length - 1]!.id;
    const { chat: remaining, removed } = removeThread(shared, other);
    expect(remaining.messages.map((message) => message.id)).toEqual([
      "m1",
      "m2",
      "m3",
      "m4",
      "m5",
      "m6",
    ]);
    expect(threadPath(remaining, "main").map((message) => message.id)).toEqual([
      "m1",
      "m2",
      "m3",
      "m4",
    ]);
    expect(remaining.receipts.r3).toBeTruthy();
    expect(removed.messages.map((message) => message.id)).toEqual(["m1", "m2", "u-other"]);
    expect(Object.keys(removed.receipts)).toEqual(["r1"]);
  });
});

describe("stage 32: renameThread and threadSummary", () => {
  it("trims, caps at 40 characters, keeps the old name when empty, and leaves messages untouched", () => {
    const chat = mustParse(readFileSync(V2, "utf8"));
    const sideId = chat.threads[1]!.id;
    const renamed = renameThread(chat, sideId, `  ${"a".repeat(50)}  `);
    expect(renamed.threads[1]!.name).toBe("a".repeat(40));
    expect(renamed.messages).toEqual(chat.messages);
    expect(renamed.receipts).toEqual(chat.receipts);
    expect(renamed.threads[0]).toEqual(chat.threads[0]);

    const trimmed = renameThread(chat, sideId, "  Shorter plan  ");
    expect(trimmed.threads[1]!.name).toBe("Shorter plan");

    const empty = renameThread(chat, sideId, "   ");
    expect(empty.threads[1]!.name).toBe("Make it shorter");
    expect(empty.messages).toEqual(chat.messages);
  });

  it("refuses to rename the main thread", () => {
    const chat = mustParse(readFileSync(V2, "utf8"));
    expect(() => renameThread(chat, chat.threads[0]!.id, "Renamed main")).toThrow();
    expect(() => renameThread(chat, "missing-thread", "Nope")).toThrow();
  });

  it("summarizes a chat file's thread ids and names in threadsForList order", () => {
    const chat = mustParse(readFileSync(V2, "utf8"));
    const summary = threadSummary(readFileSync(V2, "utf8"));
    expect(summary).toEqual(threadsForList(chat).map((thread) => ({ id: thread.id, name: thread.name })));
    expect(summary[0]).toEqual({ id: "main", name: "main" });
    expect(summary).toHaveLength(2);

    const v1 = threadSummary(readFileSync(V1, "utf8"));
    expect(v1).toEqual([{ id: "main", name: "main" }]);
    expect(threadSummary("not json")).toEqual([]);
    expect(threadSummary(JSON.stringify({ grapple: 2, threads: "nope" }))).toEqual([]);
  });
});
