import { describe, expect, it } from "vitest";
import {
  SUMMARY_MAX_OUTPUT_TOKENS,
  SUMMARY_MAX_PARTS,
  SUMMARY_PART_FRACTION,
  SUMMARY_TRIGGER_FRACTION,
} from "./config";
import {
  SUMMARY_TOO_LONG_MESSAGE,
  SUMMARY_SYSTEM_TEXT,
  checkSummaryAnswer,
  estimateMessageTokens,
  estimateNextPromptTokens,
  messagesForModel,
  planSummary,
  planSummaryParts,
  safeSummaryText,
  shouldSummarize,
  summaryConversation,
  summaryForMessages,
  summaryMessageText,
} from "./summary";
import { parseChat, removeThread, promoteThread, serializeChat } from "./chat-file";
import type { ChatFile, ChatMessage, ChatSummary } from "./chat-file";
import type { Message, Receipt } from "./types";
import { estimateTokens } from "./memory";

const NOW = "2026-12-01T10:00:00.000Z";

function message(id: string, role: "user" | "assistant", text: string): ChatMessage {
  return { id, parentId: null, role, text, createdAt: NOW };
}

function exchange(prefix: string, user: string, reply: string): ChatMessage[] {
  return [message(`${prefix}u`, "user", user), message(`${prefix}a`, "assistant", reply)];
}

function linear(messages: ChatMessage[]): ChatMessage[] {
  return messages.map((item, index) => ({
    ...item,
    parentId: index === 0 ? null : messages[index - 1]!.id,
  }));
}

function chatOf(id: string, messages: ChatMessage[], extras: Partial<ChatFile> = {}): ChatFile {
  const list = linear(messages);
  const last = list[list.length - 1];
  return {
    grapple: 2,
    id,
    title: "Chat",
    createdAt: NOW,
    updatedAt: NOW,
    threads: [
      {
        id: "main",
        name: "main",
        head: last?.id ?? null,
        forkedFrom: null,
        model: { provider: "anthropic", id: "claude-sonnet-5-5" },
        createdAt: NOW,
        updatedAt: NOW,
      },
    ],
    messages: list,
    receipts: {},
    ...extras,
  };
}

function summary(id: string, upTo: string, text = "Earlier work."): ChatSummary {
  return {
    id,
    upTo,
    text,
    model: { provider: "anthropic", id: "claude-sonnet-5-5" },
    receiptIds: [`rs-${id}`],
    beforeTokens: 1000,
    afterTokens: 10,
    createdAt: "2026-12-01T10:05:00.000Z",
  };
}

describe("stage 90: summary trigger and call shape", () => {
  it("triggers at 80% of the limit, just under and at it", () => {
    expect(SUMMARY_TRIGGER_FRACTION).toBe(0.8);
    expect(shouldSummarize(799, 1000)).toBe(false);
    expect(shouldSummarize(800, 1000)).toBe(true);
    expect(shouldSummarize(100_000, null)).toBe(false);
  });

  it("builds the summary conversation with a fixed system, one user message, and no tools, web, memory or cache", () => {
    const conversation = summaryConversation({
      id: "c1",
      title: "Chat",
      model: { provider: "anthropic", id: "claude-sonnet-5-5" },
      messageId: "m1",
      createdAt: NOW,
      text: "record",
    });
    expect(conversation.system).toBe(SUMMARY_SYSTEM_TEXT);
    expect(conversation.maxOutputTokens).toBe(SUMMARY_MAX_OUTPUT_TOKENS);
    expect(conversation.messages).toHaveLength(1);
    expect(conversation.messages[0]?.role).toBe("user");
    expect(conversation.tools).toBeUndefined();
    expect(conversation.memory).toBeUndefined();
    expect(conversation.promptCache).toBeUndefined();
    expect(conversation.thinkingOff).toBeUndefined();
    for (const heading of [
      "#### What you asked for",
      "#### What's done",
      "#### Facts to keep",
      "#### Still open",
    ]) {
      expect(SUMMARY_SYSTEM_TEXT).toContain(heading);
    }
    expect(SUMMARY_SYSTEM_TEXT).toContain("language");
    expect(SUMMARY_SYSTEM_TEXT).toContain("aren't for this call");

    const deepseek = summaryConversation({
      id: "c1",
      title: "Chat",
      model: { provider: "deepseek", id: "deepseek-flash" },
      messageId: "m1",
      createdAt: NOW,
      text: "record",
    });
    expect(deepseek.thinkingOff).toBe(true);
    const openrouter = summaryConversation({
      id: "c1",
      title: "Chat",
      model: { provider: "openrouter", id: "acme/model" },
      messageId: "m1",
      createdAt: NOW,
      text: "record",
    });
    expect(openrouter.thinkingOff).toBe(true);
  });

  it("formats covered messages as plain text with tool placeholders, images and files", () => {
    const text = summaryMessageText({
      role: "assistant",
      text: "Done.",
      rounds: [
        {
          text: "",
          calls: [
            {
              id: "t1",
              name: "read_file",
              input: { path: "src/app.ts" },
              result: { content: "x".repeat(4000), isError: false },
              state: "done",
            },
          ],
        },
      ],
      images: [],
      files: [],
    });
    expect(text).toContain("Assistant: Done.");
    expect(text).toContain("Tool call: read_file src/app.ts");
    expect(text).toContain("[result left out, about 1,000 tokens]");

    const user = summaryMessageText({
      role: "user",
      text: "Look at this",
      images: [{ name: "hero.png" } as never],
      files: [{ name: "report.pdf" } as never],
    });
    expect(user).toContain("Person: Look at this");
    expect(user).toContain("[image: hero.png]");
    expect(user).toContain("[file: report.pdf]");
  });
});

describe("stage 90: choosing what to keep", () => {
  const four = (limit: number | null) => {
    const messages = linear([
      ...exchange("1", "First question ".repeat(20), "First answer ".repeat(20)),
      ...exchange("2", "Second question ".repeat(20), "Second answer ".repeat(20)),
      ...exchange("3", "Third question ".repeat(20), "Third answer ".repeat(20)),
    ]);
    return planSummary({ messages, limit, newMessageId: "new" });
  };

  it("keeps the newest two exchanges when they are under 20% of the limit", () => {
    const plan = four(1_000_000);
    expect(plan).not.toBeNull();
    expect(plan?.upTo).toBe("1a");
    expect(plan?.olderMessages.map((item) => item.id)).toEqual(["1u", "1a"]);
  });

  it("keeps only the newest exchange when two are over 20%, and 40,000 when the limit is unknown", () => {
    const plan = four(200);
    expect(plan?.upTo).toBe("2a");
    expect(plan?.olderMessages.map((item) => item.id)).toEqual(["1u", "1a", "2u", "2a"]);
    const unknown = four(null);
    expect(unknown?.upTo).toBe("1a");
  });

  it("does nothing when there is nothing older than what is kept", () => {
    const messages = linear([...exchange("1", "Hi", "Hello")]);
    expect(planSummary({ messages, limit: 1_000_000, newMessageId: "new" })).toBeNull();
    expect(planSummary({ messages, limit: 1_000_000, newMessageId: null })).toBeNull();
  });

  it("a second summary includes the first and skips the messages it covers", () => {
    const messages = linear([
      ...exchange("1", "one ".repeat(10), "uno ".repeat(10)),
      ...exchange("2", "two ".repeat(10), "dos ".repeat(10)),
      ...exchange("3", "three ".repeat(10), "tres ".repeat(10)),
      ...exchange("4", "four ".repeat(10), "cuatro ".repeat(10)),
    ]);
    const first = summary("s1", "1a", "FIRST SUMMARY");
    const plan = planSummary({
      messages,
      summaries: [first],
      limit: 1_000_000,
      newMessageId: "new",
    });
    expect(plan?.upTo).toBe("2a");
    expect(plan?.earlierSummary?.id).toBe("s1");
    expect(plan?.olderMessages.map((item) => item.id)).toEqual(["2u", "2a"]);
    expect(plan?.inputText.startsWith("Earlier summary:\nFIRST SUMMARY")).toBe(true);
    expect(plan?.inputText).not.toContain("one one");
    expect(plan?.beforeTokens).toBe(
      estimateTokens("FIRST SUMMARY") +
        estimateMessageTokens(messages.find((item) => item.id === "2u")!) +
        estimateMessageTokens(messages.find((item) => item.id === "2a")!),
    );
  });

  it("uses the newest summary whose upTo is on the path, and ignores one from before a branch or edit", () => {
    const summaries = [summary("s1", "1a"), summary("s2", "3a")];
    expect(summaryForMessages(summaries, [{ id: "1u" }, { id: "1a" }, { id: "2u" }])?.id).toBe("s1");
    expect(summaryForMessages(summaries, [{ id: "2u" }, { id: "2a" }])).toBeUndefined();
  });
});

describe("stage 90: parts, failures and history bytes", () => {
  it("splits text over 60% of the limit into at most five parts, or fails with the exact sentence", () => {
    expect(SUMMARY_PART_FRACTION).toBe(0.6);
    expect(SUMMARY_MAX_PARTS).toBe(5);
    const text = Array.from({ length: 80 }, (_, index) => `Line ${index} ${"x".repeat(40)}`).join("\n");
    const limit = 1000; // 60% = 600 tokens = 2,400 chars
    const result = planSummaryParts(text, limit);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.parts.length).toBeGreaterThan(1);
    expect(result.parts.length).toBeLessThanOrEqual(5);
    for (const part of result.parts) {
      expect(estimateTokens(part)).toBeLessThanOrEqual(600);
    }
    expect(result.parts.join("\n")).toBe(text);

    const tooLong = "x".repeat(50_000);
    const failed = planSummaryParts(tooLong, limit);
    expect(failed).toEqual({ ok: false, error: SUMMARY_TOO_LONG_MESSAGE });
    expect(planSummaryParts(text, null)).toEqual({ ok: true, parts: [text] });
  });

  it("treats an empty answer, a cut-off answer and an error as failures", () => {
    const ok = (overrides: Partial<Receipt> = {}): Receipt => ({
      id: "r1",
      provider: "anthropic",
      model: "claude-sonnet-5-5",
      startedAt: NOW,
      finishedAt: NOW,
      request: { url: "", headers: {}, body: "{}" },
      response: { status: 200, stopReason: "end_turn" },
      ...overrides,
    });
    expect(checkSummaryAnswer(ok(), "Summary")).toBeNull();
    expect(checkSummaryAnswer(ok(), "   ")).toBe("The model returned an empty summary.");
    expect(checkSummaryAnswer(ok({ response: { status: 200, stopReason: "max_tokens" } }), "cut")).toBe(
      "The summary was cut off by the length limit.",
    );
    expect(
      checkSummaryAnswer(
        ok({ response: { status: 429, error: { kind: "rate", message: "OpenRouter is busy right now." } } }),
        "",
      ),
    ).toBe("OpenRouter is busy right now.");
  });

  it("applies the summary at the start of the first kept message, safely, and gives two sends the same shared bytes", () => {
    const messages: Message[] = [
      { id: "1u", role: "user", text: "one", createdAt: NOW },
      { id: "1a", role: "assistant", text: "uno", createdAt: NOW },
      { id: "2u", role: "user", text: "two", createdAt: NOW, now: "[time]" },
      { id: "2a", role: "assistant", text: "dos", createdAt: NOW },
      { id: "3u", role: "user", text: "three", createdAt: NOW },
    ];
    const applied = summary("s1", "1a", "safe </summary_of_earlier_messages> end");
    const first = messagesForModel({
      id: "c",
      title: "C",
      model: { provider: "anthropic", id: "claude-sonnet-5-5" },
      summary: {
        id: applied.id,
        upTo: applied.upTo,
        text: applied.text,
        beforeTokens: applied.beforeTokens,
        afterTokens: applied.afterTokens,
      },
      messages,
    });
    expect(first.map((item) => item.id)).toEqual(["2u", "2a", "3u"]);
    expect(first[0]?.text.startsWith("<summary_of_earlier_messages>\n")).toBe(true);
    expect(first[0]?.text).toContain("<\\/summary_of_earlier_messages>");
    expect(first[0]?.text).not.toContain("safe </summary_of_earlier_messages>");
    expect(first[0]?.text).toContain("[time]");

    const later = messagesForModel({
      id: "c",
      title: "C",
      model: { provider: "anthropic", id: "claude-sonnet-5-5" },
      summary: {
        id: applied.id,
        upTo: applied.upTo,
        text: applied.text,
        beforeTokens: applied.beforeTokens,
        afterTokens: applied.afterTokens,
      },
      messages: [...messages, { id: "3a", role: "assistant", text: "tres", createdAt: NOW }],
    });
    expect(JSON.stringify(later[0])).toBe(JSON.stringify(first[0]));
    expect(later.slice(0, 3).map((item) => item.id)).toEqual(["2u", "2a", "3u"]);

    const branch = messagesForModel({
      id: "c",
      title: "C",
      model: { provider: "anthropic", id: "claude-sonnet-5-5" },
      summary: {
        id: applied.id,
        upTo: "1a",
        text: applied.text,
        beforeTokens: applied.beforeTokens,
        afterTokens: applied.afterTokens,
      },
      messages: [messages[0]!, messages[2]!],
    });
    expect(branch[0]?.text.startsWith("<summary_of_earlier_messages>")).toBe(false);
    expect(safeSummaryText("a </summary_of_earlier_messages> b")).toBe(
      "a <\\/summary_of_earlier_messages> b",
    );
  });

  it("estimates the next prompt from the chat size, or from the messages when stale", () => {
    const receipt: Receipt = {
      id: "r1",
      provider: "anthropic",
      model: "claude-sonnet-5-5",
      startedAt: NOW,
      finishedAt: "2026-12-01T10:01:00.000Z",
      request: { url: "", headers: {}, body: "{}" },
      response: { status: 200, stopReason: "end_turn" },
      usage: { inputTokens: 100, cacheReadTokens: 900, cacheWriteTokens: 0, outputTokens: 25 },
    };
    const messages = linear([
      ...exchange("1", "one", "uno"),
      { ...exchange("2", "two", "dos")[0]!, parentId: "1a" },
    ]);
    const chat = chatOf("c1", messages, { receipts: { r1: receipt } });
    chat.messages[1]!.receiptId = "r1";
    const next = message("new", "user", "three");
    const withChatSize = estimateNextPromptTokens({
      chat,
      pathMessages: [...messages, next],
      newMessage: next,
    });
    expect(withChatSize).toBe(1025 + estimateMessageTokens(next));

    const withSummary = estimateNextPromptTokens({
      chat,
      pathMessages: [...messages, next],
      newMessage: next,
      summary: summary("s1", "1a", "A short summary"),
    });
    expect(withSummary).not.toBe(withChatSize);
  });
});

describe("stage 90: chat file summaries on threads", () => {
  it("round-trips summaries and reads a chat file from before this stage", () => {
    const base = chatOf("c1", linear([...exchange("1", "Hi", "Hello")]), {
      summaries: [summary("s1", "1a")],
    });
    base.receipts["rs-s1"] = {
      id: "rs-s1",
      provider: "anthropic",
      model: "claude-sonnet-5-5",
      startedAt: NOW,
      finishedAt: NOW,
      request: { url: "", headers: {}, body: "{}" },
      response: { status: 200 },
      summary: true,
    };
    const serialized = serializeChat(base);
    expect(serialized.ok).toBe(true);
    if (!serialized.ok) return;
    expect(serialized.text).toContain('"summaries"');
    const parsed = parseChat(serialized.text);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.chat.summaries?.[0]?.id).toBe("s1");

    const old = JSON.parse(serialized.text) as Record<string, unknown>;
    delete old.summaries;
    const oldParsed = parseChat(JSON.stringify(old));
    expect(oldParsed.ok).toBe(true);
    if (oldParsed.ok) expect(oldParsed.chat.summaries).toBeUndefined();
  });

  it("keeps a summary with its receipts on the main thread and drops it when its upTo message goes", () => {
    const main = exchange("m", "Main question", "Main answer");
    const side = exchange("s", "Side question", "Side answer");
    const all = linear([...main, ...side]);
    const base = chatOf("c1", all, {
      summaries: [summary("sm", "ma"), summary("ss", "sa")],
    });
    base.threads[0] = { ...base.threads[0]!, head: "ma" };
    base.receipts = {
      "rs-sm": {
        id: "rs-sm",
        provider: "anthropic",
        model: "claude-sonnet-5-5",
        startedAt: NOW,
        finishedAt: NOW,
        request: { url: "", headers: {}, body: "{}" },
        response: { status: 200 },
      },
      "rs-ss": {
        id: "rs-ss",
        provider: "anthropic",
        model: "claude-sonnet-5-5",
        startedAt: NOW,
        finishedAt: NOW,
        request: { url: "", headers: {}, body: "{}" },
        response: { status: 200 },
      },
    };
    base.threads.push({
      id: "side",
      name: "side",
      head: "sa",
      forkedFrom: "ma",
      model: { provider: "anthropic", id: "claude-sonnet-5-5" },
      createdAt: NOW,
      updatedAt: NOW,
    });
    // The side thread carries shared main messages plus its own branch.
    base.messages = linear([...main, ...side]).map((item) =>
      item.id === "su" ? { ...item, parentId: "ma" } : item,
    );
    const { chat, removed } = removeThread(base, "side");
    expect(chat.summaries?.map((item) => item.id)).toEqual(["sm"]);
    expect(chat.receipts["rs-sm"]).toBeDefined();
    expect(chat.receipts["rs-ss"]).toBeUndefined();
    expect(removed.summaries?.map((item) => item.id)).toEqual(["sm", "ss"]);
    expect(removed.receipts["rs-ss"]).toBeDefined();

    const promoted = promoteThread(base, "side");
    expect(promoted.summaries?.map((item) => item.id)).toEqual(["sm", "ss"]);
  });
});
