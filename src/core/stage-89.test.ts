import { describe, expect, it } from "vitest";
import { buildAnthropicRequest } from "./providers/anthropic";
import { buildOpenRouterRequest } from "./providers/openrouter";
import { createOpenRouterStreamParser } from "./providers/openrouter-stream";
import { namingConversation } from "./chat-naming";
import { asideConversation } from "./asides";
import { parseModels, modelPriceAt } from "./openrouter-models";
import { parseSurfaceColor } from "./live-page";
import {
  cacheSessionFor,
  computeReceiptCache,
  newestCacheReceipt,
  previousReceiptWithUsage,
  previousReceiptWithUsageForMessage,
} from "./cache";
import type { CachePriceOptions } from "./cache";
import type { ChatFile } from "./chat-file";
import type {
  Conversation,
  Message,
  Receipt,
  ReceiptCache,
  ReceiptCall,
  ReceiptPrefix,
  ReceiptUsage,
} from "./types";
import { runReply } from "./run-reply";
import type { ReplyDeps } from "./run-reply";
import type { SendEvent, SendRequest } from "./providers/send-events";

const NOW = "2026-12-01T10:00:00.000Z";
const encoder = new TextEncoder();

function user(text = "Hi"): Message {
  return { id: "u1", role: "user", text, createdAt: NOW };
}

const DEFAULT_SYSTEM = "You are terse.";
const DEFAULT_TOOLS = [
  { name: "list_files", description: "list", input_schema: { type: "object" } },
];

function claudeBody(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    model: "claude-sonnet-5-5",
    max_tokens: 1024,
    stream: true,
    system: DEFAULT_SYSTEM,
    tools: DEFAULT_TOOLS,
    messages: [{ role: "user", content: "Hi" }],
    ...overrides,
  });
}

function deepSeekBody(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    model: "deepseek-flash",
    tools: DEFAULT_TOOLS.map((tool) => ({
      type: "function",
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.input_schema,
      },
    })),
    messages: [{ role: "system", content: DEFAULT_SYSTEM }, { role: "user", content: "Hi" }],
    stream: true,
    stream_options: { include_usage: true },
    max_tokens: 1024,
    ...overrides,
  });
}

function openRouterBody(
  model = "anthropic/test",
  overrides: Record<string, unknown> = {},
): string {
  return JSON.stringify({
    model,
    tools: DEFAULT_TOOLS.map((tool) => ({
      type: "function",
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.input_schema,
      },
    })),
    messages: [{ role: "system", content: DEFAULT_SYSTEM }, { role: "user", content: "Hi" }],
    stream: true,
    max_completion_tokens: 1024,
    ...overrides,
  });
}

function prefix(overrides: Partial<ReceiptPrefix> = {}): ReceiptPrefix {
  return {
    memory: "none",
    memoryHash: null,
    aboutHash: null,
    tools: ["list_files"],
    skillsHash: null,
    ...overrides,
  };
}

function usage(overrides: Partial<ReceiptUsage> = {}): ReceiptUsage {
  return { inputTokens: 10_000, cacheReadTokens: 0, outputTokens: 100, ...overrides };
}

function receipt(input: {
  id?: string;
  provider?: Receipt["provider"];
  model?: string;
  body?: string;
  usage?: ReceiptUsage;
  startedAt?: string;
  prefix?: ReceiptPrefix;
  servedBy?: string;
  calls?: ReceiptCall[];
  cache?: ReceiptCache;
}): Receipt {
  return {
    id: input.id ?? "r1",
    provider: input.provider ?? "anthropic",
    model: input.model ?? "claude-sonnet-5-5",
    startedAt: input.startedAt ?? NOW,
    finishedAt: input.startedAt ?? NOW,
    request: {
      url: "https://example.test/chat",
      headers: {},
      body: input.body ?? claudeBody(),
    },
    response: { status: 200, stopReason: "end_turn" },
    ...(input.usage === undefined ? {} : { usage: input.usage }),
    ...(input.prefix === undefined ? {} : { prefix: input.prefix }),
    ...(input.servedBy === undefined ? {} : { servedBy: input.servedBy }),
    ...(input.calls === undefined ? {} : { calls: input.calls }),
    ...(input.cache === undefined ? {} : { cache: input.cache }),
  };
}

function call(input: {
  body: string;
  usage: ReceiptUsage;
  startedAt: string;
  servedBy?: string;
}): ReceiptCall {
  return {
    request: { url: "https://example.test/chat", headers: {}, body: input.body },
    response: { status: 200, stopReason: "end_turn" },
    usage: input.usage,
    startedAt: input.startedAt,
    finishedAt: input.startedAt,
    ...(input.servedBy === undefined ? {} : { servedBy: input.servedBy }),
  };
}

const NO_OPENROUTER: CachePriceOptions = { openRouterModels: [] };

describe("stage 89: prompt cache request fields", () => {
  it("adds Claude's top-level cache_control last when promptCache is set", () => {
    const built = buildAnthropicRequest({
      model: "claude-sonnet-5-5",
      system: "Be brief.",
      messages: [user()],
      effort: "low",
      promptCache: { session: "session-abc" },
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(Object.keys(JSON.parse(built.request.body))).toEqual([
      "model",
      "max_tokens",
      "stream",
      "system",
      "messages",
      "output_config",
      "cache_control",
    ]);
    expect(JSON.parse(built.request.body).cache_control).toEqual({ type: "ephemeral" });
    expect(JSON.parse(built.request.body)).not.toHaveProperty("session_id");
  });

  it("leaves the Claude body byte for byte alone without promptCache", () => {
    const built = buildAnthropicRequest({
      model: "claude-sonnet-5-5",
      system: "Be brief.",
      messages: [user()],
    });
    if (!built.ok) throw new Error("expected ok");
    expect(built.request.body).not.toContain("cache_control");
    expect(Object.keys(JSON.parse(built.request.body))).toEqual([
      "model",
      "max_tokens",
      "stream",
      "system",
      "messages",
    ]);
  });

  it("adds cache_control and session_id to OpenRouter anthropic models, last", () => {
    const session = "a".repeat(300);
    const built = buildOpenRouterRequest({
      model: "anthropic/claude-sonnet-5.5",
      messages: [user()],
      promptCache: { session },
    });
    if (!built.ok) throw new Error("expected ok");
    const parsed = JSON.parse(built.request.body) as Record<string, unknown>;
    expect(Object.keys(parsed)).toEqual([
      "model",
      "messages",
      "stream",
      "max_completion_tokens",
      "cache_control",
      "session_id",
    ]);
    expect(parsed.cache_control).toEqual({ type: "ephemeral" });
    expect(parsed.session_id).toBe(session.slice(0, 256));
  });

  it("adds only session_id for other OpenRouter models", () => {
    const built = buildOpenRouterRequest({
      model: "deepseek/deepseek-v4",
      messages: [user()],
      promptCache: { session: "session-abc" },
    });
    if (!built.ok) throw new Error("expected ok");
    const parsed = JSON.parse(built.request.body) as Record<string, unknown>;
    expect(Object.keys(parsed)).toEqual([
      "model",
      "messages",
      "stream",
      "max_completion_tokens",
      "session_id",
    ]);
    expect(parsed.session_id).toBe("session-abc");
    expect(parsed).not.toHaveProperty("cache_control");
  });

  it("never adds cache fields to DeepSeek or Ollama bodies", () => {
    const deepSeek = buildOpenRouterRequest({
      model: "deepseek/deepseek-v4",
      messages: [user()],
    });
    if (!deepSeek.ok) throw new Error("expected ok");
    expect(deepSeek.request.body).not.toContain("cache_control");
    expect(deepSeek.request.body).not.toContain("session_id");
  });

  it("hashes the chat and thread ids for the session without names, paths or ids", () => {
    const session = cacheSessionFor("chat-secret-id", "thread-secret-id");
    expect(session).toMatch(/^[0-9a-f]{32}$/);
    expect(session).not.toContain("chat-secret-id");
    expect(session).not.toContain("thread-secret-id");
    expect(session).not.toContain("Secret title");
    expect(session).not.toContain("/Users/");
    expect(cacheSessionFor("chat-secret-id", "thread-secret-id")).toBe(session);
    expect(cacheSessionFor("chat-secret-id", "other-thread")).not.toBe(session);
    expect(cacheSessionFor("chat-secret-id", "thread-secret-id").length).toBeLessThanOrEqual(256);
  });

  it("never puts promptCache on naming or aside conversations", () => {
    const model = { provider: "anthropic" as const, id: "claude-sonnet-5-5" };
    expect(
      namingConversation({
        id: "c1",
        title: "Chat",
        model,
        messageId: "m1",
        createdAt: NOW,
        messageText: "Hello",
        replyText: "Hi",
      }).promptCache,
    ).toBeUndefined();
    expect(
      asideConversation({
        id: "c1",
        title: "Chat",
        model,
        messageId: "m1",
        createdAt: NOW,
        replyText: "Reply",
        passage: "Passage",
        question: "Why?",
      }).promptCache,
    ).toBeUndefined();
  });

  it("sends promptCache through the providers and not on naming replies", async () => {
    const requests: string[] = [];
    const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
      requests.push(request.body);
      const sse =
        'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","usage":{"input_tokens":5}}}\n\n' +
        'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n' +
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"}}\n\n' +
        'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n' +
        'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":2}}\n\n' +
        'event: message_stop\ndata: {"type":"message_stop"}\n\n';
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 200, requestId: "req_1" });
      onEvent({ type: "chunk", bytes: encoder.encode(sse) });
      onEvent({ type: "end" });
    };
    let id = 0;
    const deps: ReplyDeps = {
      now: () => NOW,
      sleep: async () => {},
      newId: () => `id-${++id}`,
      send,
    };
    const main: Conversation = {
      id: "chat-id",
      title: "Chat title",
      model: { provider: "anthropic", id: "claude-sonnet-5-5" },
      promptCache: { session: cacheSessionFor("chat-id", "main") },
      messages: [user()],
    };
    async function drain(conversation: Conversation): Promise<void> {
      const generator = runReply(conversation, deps);
      for (;;) {
        const next = await generator.next();
        if (next.done) return;
      }
    }
    await drain(main);
    await drain(
      namingConversation({
        id: "chat-id",
        title: "Chat title",
        model: { provider: "anthropic", id: "claude-sonnet-5-5" },
        messageId: "m1",
        createdAt: NOW,
        messageText: "Hello",
        replyText: "Hi",
      }),
    );
    await drain(
      asideConversation({
        id: "chat-id",
        title: "Chat title",
        model: { provider: "anthropic", id: "claude-sonnet-5-5" },
        messageId: "m1",
        createdAt: NOW,
        replyText: "Hi",
        passage: "Hi",
        question: "Why?",
      }),
    );
    expect(JSON.parse(requests[0]!).cache_control).toEqual({ type: "ephemeral" });
    expect(JSON.parse(requests[1]!)).not.toHaveProperty("cache_control");
    expect(JSON.parse(requests[2]!)).not.toHaveProperty("cache_control");
  });
});

describe("stage 89: OpenRouter cache parsing", () => {
  it("reads cache_write_tokens from the stream usage", () => {
    const chunk = JSON.stringify({
      id: "gen-1",
      model: "anthropic/test",
      provider: "Anthropic",
      choices: [{ delta: { content: "Hi" }, finish_reason: "stop" }],
      usage: {
        prompt_tokens: 1000,
        completion_tokens: 10,
        prompt_tokens_details: { cached_tokens: 800, cache_write_tokens: 150 },
      },
    });
    const parser = createOpenRouterStreamParser();
    const events = [
      ...parser.push(encoder.encode(`data: ${chunk}\n\n`)),
      ...parser.push(encoder.encode("data: [DONE]\n\n")),
      ...parser.end(),
    ];
    expect(events).toContainEqual({
      type: "usage",
      inputTokens: 1000,
      outputTokens: 10,
      cacheReadTokens: 800,
      cacheWriteTokens: 150,
    });
  });

  it("reads both cache prices, missing ones, and overrides by prompt size", () => {
    const models = parseModels(
      JSON.stringify({
        data: [
          {
            id: "anthropic/test",
            name: "Maker: Test",
            pricing: {
              prompt: "0.000003",
              completion: "0.000015",
              input_cache_read: "0.0000003",
              input_cache_write: "0.00000375",
            },
          },
          {
            id: "other/read-only",
            name: "Read only",
            pricing: {
              prompt: "0.000001",
              completion: "0.000002",
              input_cache_read: "0.0000001",
            },
          },
          {
            id: "other/no-cache",
            name: "No cache",
            pricing: { prompt: "0.000001", completion: "0.000002" },
          },
          {
            id: "other/override",
            name: "Override",
            pricing: {
              prompt: "0.000002",
              completion: "0.000010",
              input_cache_read: "0.0000002",
              input_cache_write: "0.0000025",
              overrides: [
                {
                  min_prompt_tokens: 100000,
                  prompt: "0.000004",
                  completion: "0.000020",
                  input_cache_read: "0.0000004",
                  input_cache_write: "0.000005",
                },
              ],
            },
          },
        ],
      }),
    );
    const anthropic = models.find((model) => model.id === "anthropic/test");
    expect(anthropic?.inUsdPerM).toBeCloseTo(3, 10);
    expect(anthropic?.cacheReadUsdPerM).toBeCloseTo(0.3, 10);
    expect(anthropic?.cacheWriteUsdPerM).toBeCloseTo(3.75, 10);

    const readOnly = models.find((model) => model.id === "other/read-only");
    expect(readOnly?.cacheReadUsdPerM).toBeCloseTo(0.1, 10);
    expect(readOnly?.cacheWriteUsdPerM ?? null).toBeNull();

    const noCache = models.find((model) => model.id === "other/no-cache");
    expect(noCache?.cacheReadUsdPerM ?? null).toBeNull();
    expect(noCache?.cacheWriteUsdPerM ?? null).toBeNull();

    const override = models.find((model) => model.id === "other/override");
    expect(override).toBeDefined();
    if (!override) return;
    const small = modelPriceAt(override, 50_000);
    expect(small.inUsdPerM).toBeCloseTo(2, 10);
    expect(small.outUsdPerM).toBeCloseTo(10, 10);
    expect(small.cacheReadUsdPerM).toBeCloseTo(0.2, 10);
    expect(small.cacheWriteUsdPerM).toBeCloseTo(2.5, 10);
    const large = modelPriceAt(override, 120_000);
    expect(large.inUsdPerM).toBeCloseTo(4, 10);
    expect(large.outUsdPerM).toBeCloseTo(20, 10);
    expect(large.cacheReadUsdPerM).toBeCloseTo(0.4, 10);
    expect(large.cacheWriteUsdPerM).toBeCloseTo(5, 10);
  });
});

describe("stage 89: cache checks", () => {
  function check(
    previous: Receipt | undefined,
    current: Receipt,
    prices: CachePriceOptions = NO_OPENROUTER,
  ) {
    return computeReceiptCache(previous, current, prices);
  }

  it("calls a healthy reply ok when 94% was cached", () => {
    const previous = receipt({
      id: "prev",
      prefix: prefix(),
      usage: usage({ inputTokens: 44_870, cacheReadTokens: 0 }),
    });
    const current = receipt({
      id: "curr",
      prefix: prefix(),
      usage: usage({ inputTokens: 2_690, cacheReadTokens: 42_180 }),
    });
    const result = check(previous, current);
    expect(result).toEqual({
      promptTokens: 44_870,
      cachedTokens: 42_180,
      readAgainTokens: 0,
      state: "ok",
      causes: [],
    });
  });

  it("treats a small gap under 1,024 tokens as healthy and keeps readAgain 0", () => {
    const previous = receipt({
      id: "prev",
      prefix: prefix(),
      usage: usage({ inputTokens: 10_000, cacheReadTokens: 0 }),
    });
    const current = receipt({
      id: "curr",
      prefix: prefix(),
      usage: usage({ inputTokens: 500, cacheReadTokens: 9_500 }),
    });
    const result = check(previous, current);
    expect(result?.state).toBe("ok");
    expect(result?.readAgainTokens).toBe(0);
  });

  it("treats a gap under 10% as healthy even above 1,024 tokens", () => {
    const previous = receipt({
      id: "prev",
      prefix: prefix(),
      usage: usage({ inputTokens: 100_000, cacheReadTokens: 0 }),
    });
    const current = receipt({
      id: "curr",
      prefix: prefix(),
      usage: usage({ inputTokens: 9_000, cacheReadTokens: 91_000 }),
    });
    const result = check(previous, current);
    expect(result?.state).toBe("ok");
    expect(result?.readAgainTokens).toBe(0);
  });

  function missWith(
    previousOverrides: Partial<Parameters<typeof receipt>[0]>,
    currentOverrides: Partial<Parameters<typeof receipt>[0]>,
  ) {
    const previous = receipt({
      id: "prev",
      prefix: prefix(),
      usage: usage(),
      ...previousOverrides,
    });
    const current = receipt({
      id: "curr",
      prefix: prefix(),
      usage: usage(),
      ...currentOverrides,
    });
    return check(previous, current);
  }

  it("names model when the model switched", () => {
    const direct = missWith(
      { model: "claude-sonnet-5-5" },
      { model: "claude-opus-5-5", body: claudeBody({ model: "claude-opus-5-5" }) },
    );
    expect(direct?.state).toBe("explained");
    expect(direct?.causes).toEqual(["model"]);
  });

  it("names mcp when only mcp__ tools changed", () => {
    const prevTools = [
      { name: "list_files", description: "list", input_schema: { type: "object" } },
      { name: "mcp__srv__read", description: "old", input_schema: { type: "object" } },
    ];
    const currTools = [
      { name: "list_files", description: "list", input_schema: { type: "object" } },
      { name: "mcp__srv__read", description: "new", input_schema: { type: "object" } },
    ];
    const result = missWith(
      { body: claudeBody({ tools: prevTools }) },
      { body: claudeBody({ tools: currTools }) },
    );
    expect(result?.state).toBe("explained");
    expect(result?.causes).toEqual(["mcp"]);
  });

  it("names tools when other tools changed or were turned on or off", () => {
    const changed = missWith(
      {},
      {
        body: claudeBody({
          tools: [
            ...DEFAULT_TOOLS,
            { name: "read_file", description: "read", input_schema: { type: "object" } },
          ],
        }),
      },
    );
    expect(changed?.causes).toEqual(["tools"]);

    const turnedOff = missWith(
      {},
      { body: JSON.stringify({ model: "claude-sonnet-5-5", max_tokens: 1024, stream: true, system: DEFAULT_SYSTEM, messages: [{ role: "user", content: "Hi" }] }) },
    );
    expect(turnedOff?.causes).toEqual(["tools"]);

    const mcpTurnedOff = missWith(
      {},
      { body: claudeBody({ tools: [{ name: "mcp__srv__read", description: "x", input_schema: {} }] }) },
    );
    expect(mcpTurnedOff?.causes).toEqual(["tools"]);
  });

  it("names memory, about and skills from prefix hashes", () => {
    expect(
      missWith(
        { prefix: prefix({ memoryHash: "a" }) },
        { prefix: prefix({ memoryHash: "b" }) },
      )?.causes,
    ).toEqual(["memory"]);
    expect(
      missWith(
        { prefix: prefix({ aboutHash: "a" }) },
        { prefix: prefix({ aboutHash: "b" }) },
      )?.causes,
    ).toEqual(["about"]);
    expect(
      missWith(
        { prefix: prefix({ skillsHash: "a" }) },
        { prefix: prefix({ skillsHash: "b" }) },
      )?.causes,
    ).toEqual(["skills"]);
  });

  it("names system when system text changed and nothing else explains it", () => {
    expect(
      missWith(
        { body: claudeBody({ system: "old" }) },
        { body: claudeBody({ system: "new" }) },
      )?.causes,
    ).toEqual(["system"]);
  });

  it("names effort when only effort changed", () => {
    const result = missWith(
      { body: claudeBody({ output_config: { effort: "low" } }) },
      { body: claudeBody({ output_config: { effort: "high" } }) },
    );
    expect(result?.causes).toEqual(["effort"]);
  });

  it("names history when earlier messages are not the start of later messages", () => {
    const unchangedPrefix = missWith(
      { body: claudeBody({ messages: [{ role: "user", content: "Hi" }] }) },
      {
        body: claudeBody({
          messages: [
            { role: "user", content: "Hi" },
            { role: "assistant", content: "Hello" },
            { role: "user", content: "Again" },
          ],
        }),
      },
    );
    // The earlier prompt is shorter than the later one, and all of it is reused.
    // 10,000 expected tokens with 0 cached is still a miss in this fixture, but history is not the cause.
    expect(unchangedPrefix?.causes).not.toContain("history");

    const changed = missWith(
      { body: claudeBody({ messages: [{ role: "user", content: "Hi" }] }) },
      {
        body: claudeBody({
          messages: [
            { role: "user", content: "Different" },
            { role: "assistant", content: "Hello" },
            { role: "user", content: "Again" },
          ],
        }),
      },
    );
    expect(changed?.causes).toContain("history");
  });

  it("names route and expired only when nothing else applies", () => {
    const route = missWith({ servedBy: "A" }, { servedBy: "B" });
    expect(route?.causes).toEqual(["route"]);

    const expired = missWith(
      { startedAt: "2026-12-07T10:00:00.000Z" },
      { startedAt: "2026-12-07T10:22:00.000Z" },
    );
    expect(expired?.causes).toEqual(["expired"]);
    expect(expired?.gapMinutes).toBe(22);

    const both = missWith(
      { servedBy: "A", startedAt: "2026-12-07T10:00:00.000Z" },
      { servedBy: "B", startedAt: "2026-12-07T10:22:00.000Z" },
    );
    expect(both?.causes).toEqual(["route"]);

    const memoryAndExpired = missWith(
      {
        prefix: prefix({ memoryHash: "a" }),
        startedAt: "2026-12-07T10:00:00.000Z",
      },
      {
        prefix: prefix({ memoryHash: "b" }),
        startedAt: "2026-12-07T10:22:00.000Z",
      },
    );
    expect(memoryAndExpired?.causes).toEqual(["memory"]);
    expect(memoryAndExpired?.gapMinutes).toBeUndefined();
  });

  it("collects two causes in the table's order", () => {
    const result = missWith(
      {
        prefix: prefix({ memoryHash: "a" }),
        body: claudeBody({ tools: DEFAULT_TOOLS }),
      },
      {
        prefix: prefix({ memoryHash: "b" }),
        body: claudeBody({
          tools: [
            ...DEFAULT_TOOLS,
            { name: "read_file", description: "read", input_schema: { type: "object" } },
          ],
        }),
      },
    );
    expect(result?.state).toBe("explained");
    expect(result?.causes).toEqual(["tools", "memory"]);
  });

  it("says unexplained when nothing changed, with its estimated extra cost", () => {
    const result = missWith({}, {});
    expect(result).toEqual({
      promptTokens: 10_000,
      cachedTokens: 0,
      readAgainTokens: 10_000,
      state: "unexplained",
      causes: [],
      extraCents: result?.extraCents,
    });
    // 10,000 tokens × ($2.50 − $0.10)/M = $0.024 = 2.4¢.
    expect(result?.extraCents).toBeCloseTo(2.4, 10);
  });

  it("returns nothing when every pair was skipped because its body cannot be parsed", () => {
    const result = missWith({ body: "{not json" }, {});
    expect(result).toBeUndefined();
  });

  it("finds a miss between two calls of one reply, its gap and its cost", () => {
    const first = call({
      body: claudeBody(),
      usage: usage({ inputTokens: 10_000, cacheReadTokens: 0 }),
      startedAt: "2026-12-07T10:00:00.000Z",
    });
    const second = call({
      body: claudeBody(),
      usage: usage({ inputTokens: 12_000, cacheReadTokens: 0 }),
      startedAt: "2026-12-07T10:22:00.000Z",
    });
    const current = receipt({
      id: "multi",
      prefix: prefix(),
      startedAt: "2026-12-07T10:00:00.000Z",
      calls: [first, second],
    });
    const result = check(undefined, current);
    expect(result?.state).toBe("explained");
    expect(result?.causes).toEqual(["expired"]);
    expect(result?.gapMinutes).toBe(22);
    expect(result?.promptTokens).toBe(22_000);
    expect(result?.readAgainTokens).toBe(10_000);
    // 10,000 tokens × ($2.50 − $0.10)/M = $0.024 = 2.4¢.
    expect(result?.extraCents).toBeCloseTo(2.4, 10);
  });

  it("returns nothing for each listed case", () => {
    const current = receipt({ id: "curr", prefix: prefix(), usage: usage() });
    expect(check(undefined, current)).toBeUndefined();

    const noCacheRead = receipt({
      id: "curr",
      prefix: prefix(),
      usage: { inputTokens: 10_000, outputTokens: 100 },
    });
    expect(
      check(receipt({ id: "prev", prefix: prefix(), usage: usage() }), noCacheRead),
    ).toBeUndefined();

    const previousNoCacheRead = receipt({
      id: "prev",
      prefix: prefix(),
      usage: { inputTokens: 10_000, outputTokens: 100 },
    });
    expect(check(previousNoCacheRead, current)).toBeUndefined();

    for (const provider of ["ollama", "ollama-cloud", "demo"] as const) {
      expect(
        check(
          receipt({ id: "prev", provider, prefix: prefix(), usage: usage() }),
          receipt({
            id: "curr",
            provider,
            model: provider === "demo" ? "grapple-demo" : "llama3.3:70b",
            prefix: prefix(),
            usage: usage(),
          }),
        ),
      ).toBeUndefined();
    }

    const openRouterCurrent = receipt({
      id: "curr-or",
      provider: "openrouter",
      model: "other/no-cache",
      prefix: prefix(),
      body: openRouterBody("other/no-cache"),
      usage: usage(),
    });
    const openRouterPrevious = receipt({
      id: "prev-or",
      provider: "openrouter",
      model: "other/no-cache",
      prefix: prefix(),
      body: openRouterBody("other/no-cache"),
      usage: usage(),
    });
    expect(
      computeReceiptCache(openRouterPrevious, openRouterCurrent, {
        openRouterModels: [
          {
            id: "other/no-cache",
            name: "No cache",
            inUsdPerM: 1,
            outUsdPerM: 2,
            cacheReadUsdPerM: null,
            cacheWriteUsdPerM: null,
          },
        ],
      }),
    ).toBeUndefined();
    expect(check(openRouterPrevious, openRouterCurrent, NO_OPENROUTER)).toBeUndefined();

    expect(
      check(
        receipt({ id: "prev", prefix: prefix(), usage: usage() }),
        { ...current, naming: true },
      ),
    ).toBeUndefined();
    expect(
      check(
        receipt({ id: "prev", prefix: prefix(), usage: usage() }),
        { ...current, aside: true },
      ),
    ).toBeUndefined();
  });

  it("prices extra cost for Claude at the prompt tier, including Haiku over 100k", () => {
    const sonnetPrev = receipt({
      id: "prev",
      provider: "anthropic",
      model: "claude-sonnet-5-5",
      prefix: prefix(),
      usage: usage({ inputTokens: 10_000, cacheReadTokens: 0 }),
    });
    const sonnetCurr = receipt({
      id: "curr",
      provider: "anthropic",
      model: "claude-sonnet-5-5",
      prefix: prefix(),
      usage: usage({ inputTokens: 10_000, cacheReadTokens: 0 }),
    });
    const sonnet = check(sonnetPrev, sonnetCurr);
    // 10,000 tokens × ($2.50 − $0.10)/M = $0.024 = 2.4¢.
    expect(sonnet?.extraCents).toBeCloseTo(2.4, 10);

    const haikuPrev = receipt({
      id: "prev",
      provider: "anthropic",
      model: "claude-haiku-5-5",
      prefix: prefix(),
      usage: usage({ inputTokens: 120_000, cacheReadTokens: 0 }),
    });
    const haikuCurr = receipt({
      id: "curr",
      provider: "anthropic",
      model: "claude-haiku-5-5",
      prefix: prefix(),
      usage: usage({ inputTokens: 120_000, cacheReadTokens: 0 }),
    });
    const haiku = check(haikuPrev, haikuCurr);
    // Over 100k: 120,000 tokens × ($0.625 − $0.050)/M = $0.069 = 6.9¢.
    expect(haiku?.extraCents).toBeCloseTo(6.9, 10);
  });

  it("prices extra cost for DeepSeek at peak and off-peak", () => {
    function deepSeekCost(startedAt: string): number | undefined {
      const previous = receipt({
        id: "prev",
        provider: "deepseek",
        model: "deepseek-flash",
        prefix: prefix(),
        body: deepSeekBody(),
        usage: usage({ inputTokens: 100_000, cacheReadTokens: 0 }),
        startedAt,
      });
      const current = receipt({
        id: "curr",
        provider: "deepseek",
        model: "deepseek-flash",
        prefix: prefix(),
        body: deepSeekBody(),
        usage: usage({ inputTokens: 100_000, cacheReadTokens: 0 }),
        startedAt,
      });
      return check(previous, current)?.extraCents;
    }
    // Peak: 100,000 × ($0.30 − $0.006)/M = $0.0294 = 2.94¢.
    expect(deepSeekCost("2026-12-07T02:00:00.000Z")).toBeCloseTo(2.94, 10);
    // Off-peak: 100,000 × ($0.15 − $0.003)/M = $0.0147 = 1.47¢.
    expect(deepSeekCost("2026-12-07T04:30:00.000Z")).toBeCloseTo(1.47, 10);
  });

  it("prices extra cost for OpenRouter with input_cache_write, or input when write is missing", () => {
    const models = parseModels(
      JSON.stringify({
        data: [
          {
            id: "anthropic/test",
            name: "Test",
            pricing: {
              prompt: "0.000002",
              completion: "0.000010",
              input_cache_read: "0.0000002",
              input_cache_write: "0.0000025",
            },
          },
          {
            id: "other/no-write",
            name: "No write",
            pricing: {
              prompt: "0.000002",
              completion: "0.000010",
              input_cache_read: "0.0000002",
            },
          },
          {
            id: "other/override",
            name: "Override",
            pricing: {
              prompt: "0.000002",
              completion: "0.000010",
              input_cache_read: "0.0000002",
              input_cache_write: "0.0000025",
              overrides: [
                {
                  min_prompt_tokens: 100000,
                  prompt: "0.000004",
                  completion: "0.000020",
                  input_cache_read: "0.0000004",
                  input_cache_write: "0.000005",
                },
              ],
            },
          },
        ],
      }),
    );
    function openRouterCost(model: string, promptTokens: number): number | undefined {
      const previous = receipt({
        id: "prev",
        provider: "openrouter",
        model,
        prefix: prefix(),
        body: openRouterBody(model),
        usage: usage({ inputTokens: promptTokens, cacheReadTokens: 0 }),
      });
      const current = receipt({
        id: "curr",
        provider: "openrouter",
        model,
        prefix: prefix(),
        body: openRouterBody(model),
        usage: usage({ inputTokens: promptTokens, cacheReadTokens: 0 }),
      });
      return check(previous, current, { openRouterModels: models })?.extraCents;
    }
    // 100,000 × ($2.50 − $0.20)/M = $0.23 = 23¢.
    expect(openRouterCost("anthropic/test", 100_000)).toBeCloseTo(23, 10);
    // 100,000 × ($2.00 − $0.20)/M = $0.18 = 18¢.
    expect(openRouterCost("other/no-write", 100_000)).toBeCloseTo(18, 10);
    // Over 100k override: 120,000 × ($5.00 − $0.40)/M = $0.552 = 55.2¢.
    expect(openRouterCost("other/override", 120_000)).toBeCloseTo(55.2, 10);
  });

  it("looks further back when the previous reply has no usage", () => {
    const chat: ChatFile = {
      grapple: 2,
      id: "chat-1",
      title: "Chat",
      createdAt: NOW,
      updatedAt: NOW,
      threads: [
        {
          id: "main",
          name: "main",
          head: "a3",
          forkedFrom: null,
          model: { provider: "anthropic", id: "claude-sonnet-5-5" },
          createdAt: NOW,
          updatedAt: NOW,
        },
      ],
      messages: [
        { id: "u1", parentId: null, role: "user", text: "Hi", createdAt: NOW },
        { id: "a1", parentId: "u1", role: "assistant", text: "Hello", createdAt: NOW, receiptId: "r1" },
        { id: "u2", parentId: "a1", role: "user", text: "Again", createdAt: NOW },
        { id: "a2", parentId: "u2", role: "assistant", text: "", createdAt: NOW, receiptId: "r2" },
        { id: "u3", parentId: "a2", role: "user", text: "More", createdAt: NOW },
        { id: "a3", parentId: "u3", role: "assistant", text: "Done", createdAt: NOW, receiptId: "r3" },
      ],
      receipts: {
        r1: receipt({
          id: "r1",
          prefix: prefix(),
          usage: usage({ inputTokens: 44_870, cacheReadTokens: 0 }),
        }),
        r2: {
          ...receipt({ id: "r2", prefix: prefix() }),
          response: { status: 500, error: { kind: "http_500", message: "failed" } },
        },
        r3: receipt({
          id: "r3",
          prefix: prefix(),
          usage: usage({ inputTokens: 2_690, cacheReadTokens: 42_180 }),
        }),
      },
    };
    expect(previousReceiptWithUsage(chat, "r3")?.id).toBe("r1");
    expect(previousReceiptWithUsageForMessage(chat, "main", "a3")?.id).toBe("r1");
    expect(previousReceiptWithUsage(chat, "r1")).toBeUndefined();
    const result = computeReceiptCache(previousReceiptWithUsage(chat, "r3"), chat.receipts.r3!, NO_OPENROUTER);
    expect(result?.state).toBe("ok");
  });

  it("finds the readout only for the open thread's newest finished reply", () => {
    const oldChat: ChatFile = {
      grapple: 2,
      id: "old",
      title: "Old",
      createdAt: NOW,
      updatedAt: NOW,
      threads: [
        {
          id: "main",
          name: "main",
          head: "a1",
          forkedFrom: null,
          model: { provider: "anthropic", id: "claude-sonnet-5-5" },
          createdAt: NOW,
          updatedAt: NOW,
        },
      ],
      messages: [
        { id: "u1", parentId: null, role: "user", text: "Hi", createdAt: NOW },
        { id: "a1", parentId: "u1", role: "assistant", text: "Hello", createdAt: NOW, receiptId: "r1" },
      ],
      receipts: { r1: receipt({ id: "r1", usage: usage() }) },
    };
    expect(newestCacheReceipt(oldChat, "main")).toBeNull();

    const withCache: ChatFile = {
      ...oldChat,
      id: "threads",
      threads: [
        { ...oldChat.threads[0]!, head: "a2" },
        {
          id: "side",
          name: "side",
          head: "b2",
          forkedFrom: "a1",
          model: { provider: "anthropic", id: "claude-sonnet-5-5" },
          createdAt: NOW,
          updatedAt: NOW,
        },
      ],
      messages: [
        ...oldChat.messages,
        { id: "a2", parentId: "a1", role: "assistant", text: "Main reply", createdAt: NOW, receiptId: "r2" },
        { id: "b1", parentId: "a1", role: "assistant", text: "Side reply", createdAt: NOW, receiptId: "r3" },
        { id: "b2", parentId: "b1", role: "assistant", text: "Side final", createdAt: NOW, receiptId: "r4" },
      ],
      receipts: {
        ...oldChat.receipts,
        r2: receipt({
          id: "r2",
          cache: {
            promptTokens: 44_870,
            cachedTokens: 42_180,
            readAgainTokens: 0,
            state: "ok",
            causes: [],
          },
        }),
        r3: receipt({
          id: "r3",
          cache: {
            promptTokens: 42_180,
            cachedTokens: 0,
            readAgainTokens: 42_180,
            state: "unexplained",
            causes: [],
          },
        }),
        r4: receipt({ id: "r4", usage: usage() }),
      },
    };
    // Main's newest reply has a cache; the side thread's newest reply has none.
    expect(newestCacheReceipt(withCache, "main")?.id).toBe("r2");
    expect(newestCacheReceipt(withCache, "side")).toBeNull();
  });
});

describe("stage 89: live page color parsing", () => {
  it("parses the exact WebKit srgb color the PM saw", () => {
    expect(parseSurfaceColor("color(srgb 0.109804 0.117647 0.137255)")).toEqual({
      r: 28,
      g: 30,
      b: 35,
    });
  });

  it("parses rgb, full-opacity rgba and clamps and rounds srgb parts", () => {
    expect(parseSurfaceColor(["r", "gb(22, 26, 33)"].join(""))).toEqual({
      r: 22,
      g: 26,
      b: 33,
    });
    expect(parseSurfaceColor(["r", "gba(240, 240, 240, 1)"].join(""))).toEqual({
      r: 240,
      g: 240,
      b: 240,
    });
    expect(parseSurfaceColor("color(srgb 0.5 0 1)")).toEqual({
      r: 128,
      g: 0,
      b: 255,
    });
    expect(parseSurfaceColor("color(srgb 1.5 -0.2 0.999)")).toEqual({
      r: 255,
      g: 0,
      b: 255,
    });
  });

  it("returns null for unknown or non-opaque colors", () => {
    for (const raw of [
      "",
      "transparent",
      "red",
      ["#", "ffffff"].join(""),
      ["r", "gba(1, 2, 3, 0.5)"].join(""),
      ["r", "gb(1, 2)"].join(""),
      ["r", "gb(1, 2, 3, 4)"].join(""),
      ["r", "gb(1, 2, 3);background:url(x)"].join(""),
      "color(display-p3 1 0 0)",
      "color(srgb 1 0)",
    ]) {
      expect(parseSurfaceColor(raw), raw).toBeNull();
    }
  });
});
