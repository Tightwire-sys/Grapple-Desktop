import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  NAMING_INPUT_MAX_CHARS,
  NAMING_MAX_TOKENS,
  NAMING_SYSTEM_TEXT,
  NAMING_TITLE_MAX,
  cleanChatName,
  namingConversation,
  namingUserText,
} from "./chat-naming";
import { titleFromMessage } from "./conversation";
import { chooseNamingModel } from "./helpers/route";
import {
  buildAnthropicRequest,
  providerHistory,
} from "./providers/anthropic";
import { buildOpenRouterRequest } from "./providers/openrouter";
import { conversationSystemText } from "./about";
import {
  conversationFromChat,
  parseChat,
  serializeChat,
} from "./chat-file";
import type { ChatFile } from "./chat-file";
import { chatFacts, costTotals, todayCents } from "./library-view";
import type { Message, ModelRef, Receipt } from "./types";

const NOW = "2026-12-17T10:00:00.000Z";
const HAIKU: ModelRef = { provider: "anthropic", id: "claude-haiku-5-5" };
const OPUS: ModelRef = { provider: "anthropic", id: "claude-opus-5-5" };
const DEEPSEEK: ModelRef = { provider: "deepseek", id: "deepseek-flash" };
const OPENROUTER: ModelRef = { provider: "openrouter", id: "acme/cheap" };

function receipt(id: string, extra: Partial<Receipt> = {}): Receipt {
  return {
    id,
    provider: "openrouter",
    model: "acme/cheap",
    startedAt: NOW,
    finishedAt: NOW,
    request: {
      url: "https://openrouter.ai/api/v1/chat/completions",
      headers: {},
      body: "{}",
    },
    response: { status: 200, stopReason: "end_turn" },
    usage: { inputTokens: 10, outputTokens: 2 },
    cost: { actualCents: 0.42, priceFileDate: "openrouter" },
    ...extra,
  };
}

function baseChat(): ChatFile {
  return {
    grapple: 2,
    id: "c1",
    title: "Chat",
    createdAt: NOW,
    updatedAt: NOW,
    threads: [
      {
        id: "main",
        name: "main",
        head: "a1",
        forkedFrom: null,
        model: OPUS,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ],
    messages: [
      { id: "u1", parentId: null, role: "user", text: "Hi there", createdAt: NOW },
      {
        id: "a1",
        parentId: "u1",
        role: "assistant",
        text: "Hello world",
        createdAt: NOW,
        receiptId: "r1",
      },
    ],
    receipts: { r1: receipt("r1") },
  };
}

describe("stage 59 naming model", () => {
  it("chooses the first usable same-provider helper model", () => {
    const unusable: ModelRef = { provider: "anthropic", id: "claude-broken" };
    const route = chooseNamingModel({
      list: [DEEPSEEK, unusable, HAIKU, OPUS],
      chatModel: OPUS,
      usable: (model) => model !== unusable,
    });
    expect(route).toEqual(HAIKU);
  });

  it("falls back to the chat's own model when no helper shares its provider", () => {
    expect(
      chooseNamingModel({
        list: [DEEPSEEK, OPENROUTER],
        chatModel: OPUS,
        usable: () => true,
      }),
    ).toEqual(OPUS);
    expect(
      chooseNamingModel({ list: [], chatModel: OPUS, usable: () => true }),
    ).toEqual(OPUS);
  });

  it("never picks a cloud model for an ollama chat", () => {
    const local: ModelRef = { provider: "ollama", id: "llama3.2:latest" };
    const chat: ModelRef = { provider: "ollama", id: "llama3.2" };
    const cloudDirect: ModelRef = { provider: "ollama-cloud", id: "gpt-oss:120b" };
    const cloudThroughLocal: ModelRef = { provider: "ollama", id: "gpt-oss:cloud" };
    expect(
      chooseNamingModel({
        list: [cloudDirect, cloudThroughLocal, local],
        chatModel: chat,
        usable: () => true,
      }),
    ).toEqual(local);
    expect(
      chooseNamingModel({
        list: [cloudDirect, cloudThroughLocal],
        chatModel: chat,
        usable: () => true,
      }),
    ).toEqual(chat);
  });
});

describe("stage 59 naming request", () => {
  const messageText = "hey so can you explain how prompt caching changes what a long chat costs?";
  const replyText = "Each request resends the whole conversation, so a long chat gets more expensive.";
  const expectedUser = [
    "<message>",
    messageText,
    "</message>",
    "",
    "<reply>",
    replyText,
    "</reply>",
  ].join("\n");

  it("writes the exact system and user texts", () => {
    expect(NAMING_SYSTEM_TEXT).toBe(
      "You name chats. Reply with a title of 2 to 6 words for the conversation below, in the language of the user's message, in sentence case, with no quotes and no ending punctuation. Reply with the title only.",
    );
    expect(
      namingUserText({ messageText, replyText }),
    ).toBe(expectedUser);
    expect(NAMING_INPUT_MAX_CHARS).toBe(4000);
    expect(NAMING_MAX_TOKENS).toBe(64);
    expect(NAMING_TITLE_MAX).toBe(60);
  });

  it("caps each part at 4000 code points with an ellipsis", () => {
    const longMessage = "😀".repeat(4010);
    const longReply = "x".repeat(5000);
    const text = namingUserText({ messageText: longMessage, replyText: longReply });
    const [beforeMessage, rest] = text.split("</message>");
    const messagePart = beforeMessage!.replace(/^<message>\n/, "").replace(/\n$/, "");
    expect(Array.from(messagePart)).toHaveLength(NAMING_INPUT_MAX_CHARS + 1);
    expect(messagePart.endsWith("…")).toBe(true);
    const replyPart = rest!.split("<reply>\n")[1]!.replace(/\n<\/reply>$/, "");
    expect(Array.from(replyPart)).toHaveLength(NAMING_INPUT_MAX_CHARS + 1);
    expect(replyPart.endsWith("…")).toBe(true);
  });

  it("builds the exact Claude body with no tools", () => {
    const conversation = namingConversation({
      id: "c1",
      title: "Chat",
      model: HAIKU,
      messageId: "m-name",
      createdAt: NOW,
      messageText,
      replyText,
    });
    expect(conversation.system).toBe(NAMING_SYSTEM_TEXT);
    expect(conversation.tools).toBeUndefined();
    expect(conversation.memory).toBeUndefined();
    expect(conversation.about).toBeUndefined();
    expect(conversation.maxOutputTokens).toBe(NAMING_MAX_TOKENS);
    expect(conversationSystemText(conversation, false)).toBe(NAMING_SYSTEM_TEXT);
    const built = buildAnthropicRequest({
      model: HAIKU.id,
      system: conversationSystemText(conversation, false),
      messages: providerHistory(conversation.messages),
      maxTokens: conversation.maxOutputTokens,
    });
    if (!built.ok) throw new Error(built.error.message);
    expect(built.request.body).toBe(
      JSON.stringify({
        model: "claude-haiku-5-5",
        max_tokens: 64,
        stream: true,
        system: NAMING_SYSTEM_TEXT,
        messages: [{ role: "user", content: expectedUser }],
      }),
    );
    expect(JSON.parse(built.request.body)).not.toHaveProperty("tools");
  });

  it("builds the exact OpenRouter body with no tools", () => {
    const conversation = namingConversation({
      id: "c1",
      title: "Chat",
      model: OPENROUTER,
      messageId: "m-name",
      createdAt: NOW,
      messageText,
      replyText,
    });
    const built = buildOpenRouterRequest({
      model: OPENROUTER.id,
      system: conversationSystemText(conversation, false),
      messages: providerHistory(conversation.messages),
      maxTokens: conversation.maxOutputTokens,
      reasoningOff: conversation.thinkingOff === true,
    });
    if (!built.ok) throw new Error(built.error.message);
    expect(conversation.thinkingOff).toBe(true);
    expect(built.request.body).toBe(
      JSON.stringify({
        model: "acme/cheap",
        messages: [
          { role: "system", content: NAMING_SYSTEM_TEXT },
          { role: "user", content: expectedUser },
        ],
        stream: true,
        max_completion_tokens: 64,
        reasoning: { enabled: false },
      }),
    );
    expect(JSON.parse(built.request.body)).not.toHaveProperty("tools");
  });
});

describe("stage 59 cleanChatName", () => {
  it("strips quotes and a trailing period", () => {
    expect(cleanChatName('"Prompt caching and long chat costs."')).toBe(
      "Prompt caching and long chat costs",
    );
    expect(cleanChatName("“Prompt caching costs”!")).toBe("Prompt caching costs");
    expect(cleanChatName("'Prompt caching costs':")).toBe("Prompt caching costs");
    expect(cleanChatName("`Prompt caching costs`")).toBe("Prompt caching costs");
  });

  it("uses the first non-empty line", () => {
    expect(cleanChatName("\n\nPrompt caching costs\nSecond line")).toBe(
      "Prompt caching costs",
    );
  });

  it("strips Markdown", () => {
    expect(cleanChatName("## **Prompt caching** and [long chats](https://x.y)")).toBe(
      "Prompt caching and long chats",
    );
    expect(cleanChatName("- `Prompt caching` costs")).toBe("Prompt caching costs");
  });

  it("caps at 60 code points at a word boundary", () => {
    const words = Array.from({ length: 14 }, (_, index) => `word${index}`).join(" ");
    const cleaned = cleanChatName(words);
    expect(Array.from(cleaned).length).toBeLessThanOrEqual(60);
    expect(words.startsWith(cleaned)).toBe(true);
    expect(words[cleaned.length]).toBe(" ");
    const solid = "a".repeat(100);
    expect(Array.from(cleanChatName(solid))).toHaveLength(60);
    expect(cleanChatName("😀".repeat(70))).toBe("😀".repeat(60));
  });

  it("returns empty for an empty answer", () => {
    expect(cleanChatName("")).toBe("");
    expect(cleanChatName("   \n  ")).toBe("");
    expect(cleanChatName('""')).toBe("");
  });
});

describe("stage 59 naming fields in the chat file", () => {
  it("parses and serializes namingReceiptId, namedFrom and the naming receipt", () => {
    const chat: ChatFile = {
      ...baseChat(),
      title: "Short name",
      messages: baseChat().messages.map((message) =>
        message.id === "a1"
          ? {
              ...message,
              namingReceiptId: "r-name",
              namedFrom: "Hi there",
              namedTo: "Short name",
            }
          : message,
      ),
      receipts: {
        ...baseChat().receipts,
        "r-name": receipt("r-name", { naming: true }),
      },
    };
    const serialized = serializeChat(chat);
    if (!serialized.ok) throw new Error(serialized.error.message);
    expect(serialized.text).toContain('"namingReceiptId": "r-name"');
    expect(serialized.text).toContain('"namedFrom": "Hi there"');
    expect(serialized.text).toContain('"namedTo": "Short name"');
    expect(serialized.text).toContain('"naming": true');
    const parsed = parseChat(serialized.text);
    if (!parsed.ok) throw new Error(parsed.error.message);
    const message = parsed.chat.messages.find((item) => item.id === "a1")!;
    expect(message.namingReceiptId).toBe("r-name");
    expect(message.namedFrom).toBe("Hi there");
    expect(message.namedTo).toBe("Short name");
    expect(parsed.chat.receipts["r-name"]?.naming).toBe(true);
  });

  it("round-trips a file without the new fields byte for byte", () => {
    const fixture = readFileSync(
      `${process.cwd()}/tests/fixtures/chat-v2-branched.grapple.json`,
      "utf8",
    );
    const parsed = parseChat(fixture);
    if (!parsed.ok) throw new Error(parsed.error.message);
    const back = serializeChat(parsed.chat);
    if (!back.ok) throw new Error(back.error.message);
    expect(back.text).toBe(fixture);
  });

  it("keeps the next request body identical with and without naming fields", () => {
    const base: ChatFile = {
      ...baseChat(),
      threads: baseChat().threads.map((thread) => ({ ...thread, head: "u2" })),
      messages: [
        ...baseChat().messages,
        { id: "u2", parentId: "a1", role: "user", text: "Next", createdAt: NOW },
      ],
    };
    const withNaming: ChatFile = {
      ...base,
      title: "Short name",
      messages: base.messages.map((message) =>
        message.id === "a1"
          ? { ...message, namingReceiptId: "r-name", namedFrom: "Hi there" }
          : message,
      ),
      receipts: { ...base.receipts, "r-name": receipt("r-name", { naming: true }) },
    };
    const convA = conversationFromChat(base, "main");
    const convB = conversationFromChat(withNaming, "main");
    const builtA = buildAnthropicRequest({
      model: OPUS.id,
      system: conversationSystemText(convA, false),
      messages: providerHistory(convA.messages),
    });
    const builtB = buildAnthropicRequest({
      model: OPUS.id,
      system: conversationSystemText(convB, false),
      messages: providerHistory(convB.messages),
    });
    if (!builtA.ok || !builtB.ok) throw new Error("build failed");
    expect(builtB.request.body).toBe(builtA.request.body);

    const directA: Message[] = base.messages;
    const directB: Message[] = withNaming.messages;
    const directBuiltA = buildAnthropicRequest({
      model: OPUS.id,
      messages: directA,
    });
    const directBuiltB = buildAnthropicRequest({
      model: OPUS.id,
      messages: directB,
    });
    if (!directBuiltA.ok || !directBuiltB.ok) throw new Error("build failed");
    expect(directBuiltB.request.body).toBe(directBuiltA.request.body);
  });
});

describe("stage 59 naming cost totals", () => {
  function namedChat(): ChatFile {
    const main = receipt("r1", {
      cost: { actualCents: 0.42, priceFileDate: "openrouter" },
      usage: { inputTokens: 10, outputTokens: 2 },
    });
    const naming = receipt("r-name", {
      naming: true,
      cost: { actualCents: 0.08, priceFileDate: "openrouter" },
      usage: { inputTokens: 100, outputTokens: 20 },
    });
    return {
      ...baseChat(),
      messages: baseChat().messages.map((message) =>
        message.id === "a1"
          ? { ...message, namingReceiptId: "r-name", namedFrom: "Hi there" }
          : message,
      ),
      receipts: { r1: main, "r-name": naming },
    };
  }

  it("counts the naming receipt once in totals, facts and today", () => {
    const chat = namedChat();
    expect(costTotals(chat.messages, chat.receipts)).toEqual({
      knownCents: 0.5,
      unknownCount: 0,
    });
    expect(chatFacts(chat)).toEqual({ tokens: 132, cents: 0.5 });
    expect(todayCents(chat, Date.parse("2026-12-17T00:00:00.000Z"))).toBe(0.5);
  });

  it("does not double count when the naming receipt is also flagged naming", () => {
    const chat = namedChat();
    const rows = Object.entries(chat.receipts);
    expect(rows.filter(([, item]) => item.naming === true)).toHaveLength(1);
    expect(costTotals(chat.messages, chat.receipts).knownCents).toBe(0.5);
  });
});

describe("stage 59 CSS", () => {
  it("has section 52 in readout.css", () => {
    const css = readFileSync(`${process.cwd()}/src/ui/styles/readout.css`, "utf8");
    expect(css).toContain("@keyframes rd-named");
    expect(css).toContain(".t-title.is-named");
    expect(css).toContain("@media (prefers-reduced-motion: reduce) { .t-title.is-named { animation: none; } }");
  });

  it("titleFromMessage still matches the default old chat title", () => {
    expect(titleFromMessage("hey so can you explain how prompt caching changes a long chat")).toBe(
      "hey so can you explain how prompt cachin",
    );
  });
});
