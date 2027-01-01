import { describe, expect, it } from "vitest";
import {
  SUMMARY_MIN_TOKENS,
  SUMMARY_TARGET_FRACTION,
  SUMMARY_TARGET_MAX_TOKENS,
} from "./config";
import { estimateTokens } from "./memory";
import { parseChat, serializeChat } from "./chat-file";
import type { ChatFile, ChatMessage, ChatSummary } from "./chat-file";
import type { Receipt } from "./types";
import {
  SUMMARY_SYSTEM_TEXT,
  messagesForModel,
  summaryAfterTokens,
  summaryBlock,
  summaryConversation,
  summaryForMessages,
  summarySystemText,
  summaryWordLimit,
} from "./summary";

const NOW = "2026-12-01T10:00:00.000Z";

function message(id: string, parentId: string | null, role: "user" | "assistant", text: string): ChatMessage {
  return { id, parentId, role, text, createdAt: NOW };
}

function summary(
  id: string,
  upTo: string,
  beforeTokens: number,
  afterTokens: number,
  text = "Summary text.",
): ChatSummary {
  return {
    id,
    upTo,
    text,
    model: { provider: "anthropic", id: "claude-sonnet-5-5" },
    receiptIds: [`rs-${id}`],
    beforeTokens,
    afterTokens,
    createdAt: NOW,
  };
}

function chatWith(summaries: ChatSummary[], receipts: ChatFile["receipts"] = {}): ChatFile {
  const messages = [
    message("1u", null, "user", "one"),
    message("1a", "1u", "assistant", "uno"),
    message("2u", "1a", "user", "two"),
    message("2a", "2u", "assistant", "dos"),
    message("3u", "2a", "user", "three"),
    message("3a", "3u", "assistant", "tres"),
  ];
  return {
    grapple: 2,
    id: "c1",
    title: "Chat",
    createdAt: NOW,
    updatedAt: NOW,
    summaries,
    threads: [
      {
        id: "main",
        name: "main",
        head: "3a",
        forkedFrom: null,
        model: { provider: "anthropic", id: "claude-sonnet-5-5" },
        createdAt: NOW,
        updatedAt: NOW,
      },
    ],
    messages,
    receipts: {
      ...Object.fromEntries(
        summaries.map((item) => [
          `rs-${item.id}`,
          {
            id: `rs-${item.id}`,
            provider: "anthropic",
            model: "claude-sonnet-5-5",
            startedAt: NOW,
            finishedAt: NOW,
            request: { url: "", headers: {}, body: "{}" },
            response: { status: 200 },
            summary: true,
          },
        ]),
      ),
      ...receipts,
    },
  };
}

describe("stage 98 fixes: summary size limits", () => {
  it("sets the minimum, target fraction and target cap, and turns the target into words", () => {
    expect(SUMMARY_MIN_TOKENS).toBe(1_000);
    expect(SUMMARY_TARGET_FRACTION).toBe(0.5);
    expect(SUMMARY_TARGET_MAX_TOKENS).toBe(4_000);
    expect(summaryWordLimit(1_000)).toBe(350);
    expect(summaryWordLimit(4_000)).toBe(1_500);
    expect(summaryWordLimit(10_000)).toBe(3_000);
    expect(summarySystemText(4_000)).toBe(
      `${SUMMARY_SYSTEM_TEXT}\nUse at most 1,500 words.`,
    );
    const conversation = summaryConversation({
      id: "c1",
      title: "Chat",
      model: { provider: "anthropic", id: "claude-sonnet-5-5" },
      messageId: "m1",
      createdAt: NOW,
      text: "record",
      beforeTokens: 4_000,
    });
    expect(conversation.system).toBe(summarySystemText(4_000));
    expect(conversation.system?.endsWith("Use at most 1,500 words.")).toBe(true);
  });

  it("counts the wrapper tags and escaped text exactly as messagesForModel sends them", () => {
    const text = "a </summary_of_earlier_messages> b";
    const block =
      "<summary_of_earlier_messages>\na <\\/summary_of_earlier_messages> b\n</summary_of_earlier_messages>";
    expect(summaryBlock(text)).toBe(block);
    expect(summaryAfterTokens(text)).toBe(estimateTokens(block));
    const plain = "A summary.";
    expect(summaryAfterTokens(plain)).toBe(
      estimateTokens(
        `<summary_of_earlier_messages>\n${plain}\n</summary_of_earlier_messages>`,
      ),
    );
  });
});

describe("stage 98 fixes: saved chats ignore summaries that save nothing", () => {
  it("skips a too-long or equal summary when alone and keeps the older good one", () => {
    const messages = chatWith([]).messages;
    for (const afterTokens of [101, 100]) {
      const bad = summary("sb", "3a", 100, afterTokens, "BAD SUMMARY");
      expect(summaryForMessages([bad], messages)).toBeUndefined();
      expect(
        summaryForMessages([summary("sg", "1a", 1_000, 10, "GOOD SUMMARY"), bad], messages)?.id,
      ).toBe("sg");
    }

    const good = summary("sg", "1a", 1_000, 10, "GOOD SUMMARY");
    const bad = summary("sb", "3a", 100, 120, "BAD SUMMARY");
    const chat = chatWith([good, bad]);
    const serialized = serializeChat(chat);
    expect(serialized.ok).toBe(true);
    if (!serialized.ok) return;
    const parsed = parseChat(serialized.text);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.chat.summaries?.map((item) => item.id)).toEqual(["sg", "sb"]);
    expect(parsed.chat.summaries?.[1]?.afterTokens).toBe(120);

    const conversation = {
      id: "c1",
      title: "Chat",
      model: { provider: "anthropic" as const, id: "claude-sonnet-5-5" },
      messages: messages.map((item) => ({
        id: item.id,
        role: item.role,
        text: item.text,
        createdAt: item.createdAt,
      })),
      summary: {
        id: good.id,
        upTo: good.upTo,
        text: good.text,
        beforeTokens: good.beforeTokens,
        afterTokens: good.afterTokens,
      },
    };
    const sent = messagesForModel(conversation);
    expect(sent[0]?.text).toContain("GOOD SUMMARY");
    expect(sent[0]?.text).not.toContain("BAD SUMMARY");
  });

  it("keeps a refused summary's receipt when reading the saved chat back", () => {
    const rejectedReceipt: Receipt = {
      id: "r-rejected",
      provider: "anthropic",
      model: "claude-sonnet-5-5",
      startedAt: NOW,
      finishedAt: NOW,
      request: { url: "", headers: {}, body: "{}" },
      response: { status: 200 },
      summary: true,
    };
    const chat = chatWith([], { "r-rejected": rejectedReceipt });
    const serialized = serializeChat(chat);
    expect(serialized.ok).toBe(true);
    if (!serialized.ok) return;
    const parsed = parseChat(serialized.text);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.chat.summaries).toBeUndefined();
    expect(parsed.chat.receipts["r-rejected"]?.summary).toBe(true);
  });
});
