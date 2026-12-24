import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ICONS_V2 } from "./pixels/icons-v2";
import { ASIDE_QUOTE_MAX_CHARS, QUOTE_MAX } from "./config";
import {
  ASIDE_SYSTEM_TEXT,
  asideConversation,
  asideUserText,
  collapseWhitespace,
  messageWithQuote,
  messageWithQuotes,
  occurrenceForSelection,
  passageFromSelection,
  quoteMarkdown,
  quotePassage,
} from "./asides";
import { buildAnthropicRequest, providerHistory } from "./providers/anthropic";
import { buildOpenRouterRequest } from "./providers/openrouter";
import { conversationSystemText } from "./about";
import { chooseAsideModel } from "./helpers/route";
import {
  continueAsideInThread,
  conversationFromChat,
  parseChat,
  removeThread,
  serializeChat,
} from "./chat-file";
import type { Aside, ChatFile } from "./chat-file";
import { costTotals, chatFacts } from "./library-view";
import type { Message, ModelRef, Receipt } from "./types";

const NOW = "2026-12-17T10:00:00.000Z";
const HAIKU: ModelRef = { provider: "anthropic", id: "claude-haiku-5-5" };
const OPUS: ModelRef = { provider: "anthropic", id: "claude-opus-5-5" };
const OPENROUTER: ModelRef = { provider: "openrouter", id: "acme/plain" };

function receipt(id: string, extra: Partial<Receipt> = {}): Receipt {
  return {
    id,
    provider: "openrouter",
    model: "acme/plain",
    startedAt: NOW,
    finishedAt: NOW,
    request: { url: "https://openrouter.ai/api/v1/chat/completions", headers: {}, body: "{}" },
    response: { status: 200, stopReason: "end_turn" },
    usage: { inputTokens: 10, outputTokens: 2 },
    cost: { actualCents: 0.1, priceFileDate: "openrouter" },
    ...extra,
  };
}

function aside(overrides: Partial<Aside> = {}): Aside {
  return {
    id: "aside-1",
    messageId: "a1",
    passage: "Hello world",
    occurrence: 0,
    question: "Why?",
    answer: "Because.",
    model: HAIKU,
    receiptId: "r-aside",
    createdAt: NOW,
    ...overrides,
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
      { id: "u1", parentId: null, role: "user", text: "Hi", createdAt: NOW },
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

describe("stage 58 icons and CSS", () => {
  it("ask-16 matches ask-16.json's grid", () => {
    const ask = JSON.parse(
      readFileSync(`${process.cwd()}/docs/prototypes/readout/ask-16.json`, "utf8"),
    ) as { grid: string[] };
    expect(ICONS_V2["ask-16"]).toEqual(ask.grid);
  });

  it("readout.css contains section 51 and the header-hung top fade", () => {
    const css = readFileSync(`${process.cwd()}/src/ui/styles/readout.css`, "utf8");
    expect(css).toContain(".rd-selbar");
    expect(css).toContain(".rd-ask");
    expect(css).toContain(".rd-asked");
    expect(css).toContain(".rd-quote-chip");
    expect(css).toContain(
      '.rd-center .t-chat-head::after { content: ""; position: absolute; left: 0; right: 0; top: 100%; z-index: 2; height: 20px; pointer-events: none; background: linear-gradient(to bottom, var(--surface), transparent); }',
    );
    expect(css).not.toContain(".t-thread::before");
  });
});

describe("stage 58 passage and quote text", () => {
  it("trims, collapses whitespace and caps the passage", () => {
    expect(passageFromSelection("  a   b\n\t c  ")).toBe("a b c");
    expect(ASIDE_QUOTE_MAX_CHARS).toBe(2000);
    const long = passageFromSelection("x".repeat(2500));
    expect(long.length).toBe(2001);
    expect(long.endsWith("…")).toBe(true);
    expect(long.slice(0, 2000)).toBe("x".repeat(2000));
    expect(collapseWhitespace(" a \n b ")).toBe("a b");
  });

  it("quotes every line and appends the typed text after a blank line", () => {
    const raw = "  line1\r\nline2  ";
    expect(quotePassage(raw)).toBe("line1\nline2");
    expect(quoteMarkdown("line1\nline2")).toBe("> line1\n> line2");
    expect(messageWithQuote("line1\nline2", "text")).toBe("> line1\n> line2\n\ntext");
    expect(QUOTE_MAX).toBe(5);
    expect(messageWithQuotes(["a1\na2", "b1"], "text")).toBe("> a1\n> a2\n\n> b1\n\ntext");
  });

  it("finds the occurrence of the selection in rendered text", () => {
    expect(occurrenceForSelection("one two one", "one", "one two ")).toBe(1);
    expect(occurrenceForSelection("one two one", "one", "")).toBe(0);
  });
});

describe("stage 58 aside request", () => {
  const replyText = "Earlier **reply**\nwith two lines";
  const passage = "some passage";
  const question = "Why does this work?";
  const userText = asideUserText({ replyText, passage, question });
  const expectedUser = [
    "Here is a reply from earlier in the chat:",
    "",
    "<reply>",
    replyText,
    "</reply>",
    "",
    "The passage I'm asking about:",
    "",
    "<passage>",
    passage,
    "</passage>",
    "",
    question,
  ].join("\n");

  it("writes the exact system and user texts", () => {
    expect(ASIDE_SYSTEM_TEXT).toBe(
      "You answer a short side question about a passage from an earlier reply in a chat. Answer in at most three short sentences, in plain words, with no headings or lists.",
    );
    expect(userText).toBe(expectedUser);
  });

  it("builds the exact Claude body with no tools or web", () => {
    const conversation = asideConversation({
      id: "c1",
      title: "Chat",
      model: HAIKU,
      messageId: "m-aside",
      createdAt: NOW,
      replyText,
      passage,
      question,
    });
    expect(conversation.memory).toBeUndefined();
    expect(conversation.about).toBeUndefined();
    expect(conversation.tools).toBeUndefined();
    expect(conversationSystemText(conversation, false)).toBe(ASIDE_SYSTEM_TEXT);
    const built = buildAnthropicRequest({
      model: HAIKU.id,
      system: conversationSystemText(conversation, false),
      messages: providerHistory(conversation.messages),
      ...(conversation.maxOutputTokens === undefined
        ? {}
        : { maxTokens: conversation.maxOutputTokens }),
      ...(conversation.effort === undefined ? {} : { effort: conversation.effort }),
    });
    if (!built.ok) throw new Error(built.error.message);
    expect(built.request.body).toBe(
      JSON.stringify({
        model: "claude-haiku-5-5",
        max_tokens: 150,
        stream: true,
        system: ASIDE_SYSTEM_TEXT,
        messages: [{ role: "user", content: expectedUser }],
        output_config: { effort: "low" },
      }),
    );
    expect(JSON.parse(built.request.body)).not.toHaveProperty("tools");
  });

  it("builds the exact OpenRouter body with no tools or web", () => {
    const conversation = asideConversation({
      id: "c1",
      title: "Chat",
      model: OPENROUTER,
      messageId: "m-aside",
      createdAt: NOW,
      replyText,
      passage,
      question,
    });
    const built = buildOpenRouterRequest({
      model: OPENROUTER.id,
      system: conversationSystemText(conversation, false),
      messages: providerHistory(conversation.messages),
      maxTokens: conversation.maxOutputTokens,
      ...(conversation.effort === undefined ? {} : { effort: conversation.effort }),
      reasoningOff: conversation.thinkingOff === true,
    });
    if (!built.ok) throw new Error(built.error.message);
    expect(conversation.thinkingOff).toBe(true);
    expect(built.request.body).toBe(
      JSON.stringify({
        model: "acme/plain",
        messages: [
          { role: "system", content: ASIDE_SYSTEM_TEXT },
          { role: "user", content: expectedUser },
        ],
        stream: true,
        max_completion_tokens: 150,
        reasoning: { enabled: false },
      }),
    );
    expect(JSON.parse(built.request.body)).not.toHaveProperty("tools");
  });

  it("chooses the first usable helper model, otherwise the chat model", () => {
    const unusable: ModelRef = { provider: "openrouter", id: "no/tools" };
    const route = chooseAsideModel({
      list: [unusable, HAIKU, OPUS],
      chatModel: OPUS,
      usable: (model) => model !== unusable,
    });
    expect(route).toEqual({ model: HAIKU, reason: "default" });
    expect(
      chooseAsideModel({ list: [], chatModel: OPUS, usable: () => true }),
    ).toEqual({ model: OPUS, reason: "chat-model" });
    expect(
      chooseAsideModel({ list: [unusable], chatModel: OPUS, usable: () => false }),
    ).toEqual({ model: OPUS, reason: "chat-model" });
  });
});

describe("stage 58 asides in the chat file", () => {
  it("parses valid asides, drops invalid entries, and round-trips no-asides files", () => {
    const base = baseChat();
    const withAside = { ...base, asides: [aside()] };
    const serialized = serializeChat(withAside);
    if (!serialized.ok) throw new Error(serialized.error.message);
    const parsed = parseChat(serialized.text);
    if (!parsed.ok) throw new Error(parsed.error.message);
    expect(parsed.chat.asides).toEqual([aside()]);

    const raw = JSON.parse(serialized.text) as Record<string, unknown>;
    raw.asides = [aside(), { id: "bad" }, null, { ...aside({ id: "aside-2" }), occurrence: -1 }];
    const withBad = parseChat(JSON.stringify(raw));
    if (!withBad.ok) throw new Error(withBad.error.message);
    expect(withBad.chat.asides).toEqual([aside()]);

    const noAsides = readFileSync(`${process.cwd()}/tests/fixtures/chat-v2-branched.grapple.json`, "utf8");
    const noParsed = parseChat(noAsides);
    if (!noParsed.ok) throw new Error(noParsed.error.message);
    const back = serializeChat(noParsed.chat);
    if (!back.ok) throw new Error(back.error.message);
    expect(back.text).toBe(noAsides);
  });

  it("keeps continuedTo when it is a string and drops it when it isn't", () => {
    const base = baseChat();
    const withContinued = { ...base, asides: [aside({ continuedTo: "thread-side" })] };
    const serialized = serializeChat(withContinued);
    if (!serialized.ok) throw new Error(serialized.error.message);
    const parsed = parseChat(serialized.text);
    if (!parsed.ok) throw new Error(parsed.error.message);
    expect(parsed.chat.asides).toEqual([aside({ continuedTo: "thread-side" })]);

    const raw = JSON.parse(serialized.text) as Record<string, unknown>;
    raw.asides = [{ ...aside({ continuedTo: "thread-side" }), continuedTo: 42 }];
    const dropped = parseChat(JSON.stringify(raw));
    if (!dropped.ok) throw new Error(dropped.error.message);
    expect(dropped.chat.asides).toEqual([aside()]);
  });

  it("keeps request bodies identical with and without asides", () => {
    const base: ChatFile = {
      ...baseChat(),
      threads: baseChat().threads.map((thread) => ({ ...thread, head: "u2" })),
      messages: [
        ...baseChat().messages,
        { id: "u2", parentId: "a1", role: "user", text: "Next", createdAt: NOW },
      ],
    };
    const withAside: ChatFile = { ...base, asides: [aside()] };
    const convA = conversationFromChat(base, "main");
    const convB = conversationFromChat(withAside, "main");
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
  });

  it("counts aside receipts in the chat's cost total and facts", () => {
    const main = receipt("r1", { cost: { actualCents: 0.42, priceFileDate: "openrouter" } });
    const asideReceipt = receipt("r-aside", {
      aside: true,
      cost: { actualCents: 0.08, priceFileDate: "openrouter" },
      usage: { inputTokens: 100, outputTokens: 20 },
    });
    const chat: ChatFile = {
      ...baseChat(),
      receipts: { ...baseChat().receipts, r1: main, "r-aside": asideReceipt },
      asides: [aside()],
    };
    const messages: Message[] = chat.messages;
    expect(costTotals(messages, chat.receipts)).toEqual({ knownCents: 0.5, unknownCount: 0 });
    expect(chatFacts(chat).cents).toBe(0.5);
  });

  it("drops a removed reply's asides and their receipts", () => {
    const base = baseChat();
    const sideReceipt = receipt("r-side");
    const sideReply: ChatFile["messages"][number] = {
      id: "a2",
      parentId: "u2",
      role: "assistant",
      text: "Side world",
      createdAt: NOW,
      receiptId: "r-side",
    };
    const chat: ChatFile = {
      ...base,
      threads: [
        ...base.threads,
        {
          id: "side",
          name: "side",
          head: "a2",
          forkedFrom: "a1",
          model: OPUS,
          createdAt: NOW,
          updatedAt: NOW,
        },
      ],
      messages: [
        ...base.messages,
        { id: "u2", parentId: "a1", role: "user", text: "Side", createdAt: NOW },
        sideReply,
      ],
      receipts: {
        ...base.receipts,
        "r-side": sideReceipt,
        "r-aside": receipt("r-aside", { aside: true }),
        "r-aside-side": receipt("r-aside-side", { aside: true }),
      },
      asides: [
        aside(),
        aside({
          id: "aside-side",
          messageId: "a2",
          passage: "Side world",
          receiptId: "r-aside-side",
        }),
      ],
    };
    const result = removeThread(chat, "side");
    expect(result.chat.asides).toEqual([aside()]);
    expect(result.chat.receipts["r-aside"]).toBeDefined();
    expect(result.chat.receipts["r-aside-side"]).toBeUndefined();
    expect(result.chat.receipts["r-side"]).toBeUndefined();
  });

  it("creates a side thread with the quoted question and the aside answer", () => {
    const base = baseChat();
    const chat: ChatFile = {
      ...base,
      receipts: { ...base.receipts, "r-aside": receipt("r-aside", { aside: true }) },
      asides: [aside()],
    };
    const result = continueAsideInThread(
      chat,
      aside(),
      { userId: "u2", assistantId: "a2" },
      "2026-12-17T11:00:00.000Z",
    );
    expect(result.chat.threads).toHaveLength(2);
    const thread = result.chat.threads.find((item) => item.id === result.threadId)!;
    expect(thread.forkedFrom).toBe("a1");
    expect(thread.head).toBe("a2");
    expect(thread.model).toEqual(HAIKU);
    const user = result.chat.messages.find((message) => message.id === "u2")!;
    expect(user.parentId).toBe("a1");
    expect(user.text).toBe("> Hello world\n\nWhy?");
    const reply = result.chat.messages.find((message) => message.id === "a2")!;
    expect(reply.parentId).toBe("u2");
    expect(reply.text).toBe("Because.");
    expect(reply.receiptId).toBe("r-aside");
    expect(result.chat.asides).toEqual([aside({ continuedTo: result.threadId })]);

    const removed = removeThread(result.chat, result.threadId);
    expect(removed.chat.asides).toEqual([aside()]);
  });

  it("counts a shared aside receipt once after continuing in a side thread", () => {
    const base = baseChat();
    const chat: ChatFile = {
      ...base,
      receipts: { ...base.receipts, "r-aside": receipt("r-aside", { aside: true }) },
      asides: [aside()],
    };
    const beforeTotals = costTotals(chat.messages, chat.receipts);
    const beforeFacts = chatFacts(chat);
    const { chat: next } = continueAsideInThread(
      chat,
      chat.asides![0]!,
      { userId: "u2", assistantId: "a2" },
      "2026-12-17T11:00:00.000Z",
    );
    expect(costTotals(next.messages, next.receipts)).toEqual(beforeTotals);
    expect(chatFacts(next).cents).toBe(beforeFacts.cents);
    expect(chatFacts(next).tokens).toBe(beforeFacts.tokens);
  });
});
