import { describe, expect, it } from "vitest";
import {
  ANTHROPIC_MODELS,
  CLAUDE_HIGH_RES_MODELS,
  CLAUDE_MAX_OUTPUT_TOKENS,
  HELPER_MAX_STEPS,
} from "./config";
import { effortLevelsFor } from "./effort";
import { costFor, formatCents } from "./cost";
import { ANTHROPIC_PRICES } from "./prices/anthropic";
import { buildAnthropicRequest } from "./providers/anthropic";
import { effectiveMaxTokens } from "./model-limits";
import { estimateTokens } from "./memory";
import { cleanText } from "./clean";
import { mcpResultToToolResult } from "./mcp";
import { executeFetchPageTool } from "./tools/execute";
import type { ToolHost } from "./tools/execute";
import { capPageText } from "./readable";
import { computeReceiptSaved } from "./savings";
import { runReply } from "./run-reply";
import type { SendEvent, SendRequest } from "./providers/send-events";
import type { StreamEvent } from "./providers/anthropic-stream";
import type { Receipt, ToolRound } from "./types";

const NOW = "2026-12-20T12:00:00.000Z";
const encoder = new TextEncoder();

function user(text: string) {
  return { id: "u1", role: "user" as const, text, createdAt: NOW };
}

function receipt(overrides: Partial<Receipt> = {}): Receipt {
  return {
    id: "r1",
    provider: "anthropic",
    model: "claude-sonnet-5-5",
    startedAt: NOW,
    finishedAt: NOW,
    request: { url: "https://api.anthropic.com/v1/messages", headers: {}, body: "{}" },
    response: { status: 200, stopReason: "end_turn" },
    usage: { inputTokens: 100, cacheReadTokens: 0, outputTokens: 10 },
    ...overrides,
  };
}

function anthropicToolStream(name: string, input: unknown, extraText = ""): string {
  const json = JSON.stringify(input);
  const textBlock = extraText.length > 0 ? 0 : null;
  const toolIndex = textBlock === null ? 0 : 1;
  const parts = [
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","usage":{"input_tokens":10}}}\n\n',
  ];
  if (textBlock !== null) {
    parts.push(
      'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
      `event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":${JSON.stringify(extraText)}}}\n\n`,
      'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
    );
  }
  parts.push(
    `event: content_block_start\ndata: {"type":"content_block_start","index":${toolIndex},"content_block":{"type":"tool_use","id":"toolu_1","name":${JSON.stringify(name)},"input":{}}}\n\n`,
    `event: content_block_delta\ndata: {"type":"content_block_delta","index":${toolIndex},"delta":{"type":"input_json_delta","partial_json":${JSON.stringify(json)}}}\n\n`,
    `event: content_block_stop\ndata: {"type":"content_block_stop","index":${toolIndex}}\n\n`,
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":4}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  );
  return parts.join("");
}

function anthropicTextStream(text: string): string {
  return [
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_2","usage":{"input_tokens":10}}}\n\n',
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
    `event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":${JSON.stringify(text)}}}\n\n`,
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":2}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ].join("");
}

function openAiToolStream(name: string, input: unknown): string {
  const tc = {
    id: "call_1",
    type: "function",
    function: { name, arguments: JSON.stringify(input) },
  };
  return [
    `data: ${JSON.stringify({
      id: "chatcmpl-1",
      model: "m",
      choices: [{ index: 0, delta: { tool_calls: [{ index: 0, ...tc }] }, finish_reason: null }],
    })}\n\n`,
    `data: ${JSON.stringify({
      id: "chatcmpl-1",
      model: "m",
      choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
      usage: {
        prompt_tokens: 10,
        completion_tokens: 2,
        prompt_cache_hit_tokens: 0,
        prompt_cache_miss_tokens: 10,
        cost: 0.00001,
      },
    })}\n\n`,
    "data: [DONE]\n\n",
  ].join("");
}

function openAiTextStream(text: string): string {
  return [
    `data: ${JSON.stringify({
      id: "chatcmpl-2",
      model: "m",
      choices: [{ index: 0, delta: { content: text }, finish_reason: null }],
    })}\n\n`,
    `data: ${JSON.stringify({
      id: "chatcmpl-2",
      model: "m",
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      usage: {
        prompt_tokens: 10,
        completion_tokens: 2,
        prompt_cache_hit_tokens: 0,
        prompt_cache_miss_tokens: 10,
        cost: 0.00001,
      },
    })}\n\n`,
    "data: [DONE]\n\n",
  ].join("");
}

function baseHost(overrides: Partial<ToolHost> = {}): ToolHost {
  return {
    project: "",
    list: async () => [],
    read: async () => "",
    write: async () => {},
    trash: async () => "t",
    undoPut: async () => {},
    undoGet: async () => "",
    permission: async () => "allow",
    ...overrides,
  };
}

async function drain(generator: AsyncGenerator<StreamEvent, Receipt, void>) {
  const events: StreamEvent[] = [];
  for (;;) {
    const next = await generator.next();
    if (next.done) return { events, receipt: next.value };
    events.push(next.value);
  }
}

function helperIds() {
  let next = 0;
  return () => `id-${++next}`;
}

describe("stage 91: helper step limit on Claude", () => {
  it("keeps tools and system and adds tool_choice none; a tool call at the limit is not run", async () => {
    const bodies: string[] = [];
    let mainCalls = 0;
    let helperCalls = 0;
    let listCalls = 0;
    const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
      const body = JSON.parse(request.body) as { model: string };
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 200, requestId: "req_1" });
      if (body.model === "claude-opus-5-5") {
        mainCalls += 1;
        const stream =
          mainCalls === 1
            ? anthropicToolStream("delegate", { task: "Deep task" })
            : anthropicTextStream("Main done.");
        onEvent({ type: "chunk", bytes: encoder.encode(stream) });
        onEvent({ type: "end" });
        return;
      }
      helperCalls += 1;
      bodies.push(request.body);
      const stream =
        helperCalls <= HELPER_MAX_STEPS
          ? anthropicToolStream("list_files", {})
          : anthropicToolStream("list_files", {}, "Limit answer.");
      onEvent({ type: "chunk", bytes: encoder.encode(stream) });
      onEvent({ type: "end" });
    };
    const { events } = await drain(
      runReply(
        {
          id: "c1",
          title: "Chat",
          model: { provider: "anthropic", id: "claude-opus-5-5" },
          tools: { files: true },
          messages: [user("Do research")],
        },
        {
          now: () => NOW,
          sleep: async () => {},
          newId: helperIds(),
          send,
          tools: baseHost({
            list: async () => {
              listCalls += 1;
              return [];
            },
          }),
          helpers: {
            on: true,
            models: [{ provider: "anthropic", id: "claude-haiku-5-5" }],
            catalog: {},
          },
        },
      ),
    );
    expect(helperCalls).toBe(HELPER_MAX_STEPS + 1);
    expect(listCalls).toBe(HELPER_MAX_STEPS);
    const previous = JSON.parse(bodies[bodies.length - 2]!) as Record<string, unknown>;
    const last = JSON.parse(bodies[bodies.length - 1]!) as Record<string, unknown>;
    expect(JSON.stringify(last.tools)).toBe(JSON.stringify(previous.tools));
    expect(last.system).toBe(previous.system);
    expect(last.tool_choice).toEqual({ type: "none" });
    const messages = last.messages as Array<{ role: string; content: unknown }>;
    expect(messages[messages.length - 1]?.role).toBe("user");
    expect(messages[messages.length - 1]?.content).toBe(
      "You've reached your step limit. Reply now with what you found so far.",
    );
    const rounds = events
      .filter((event): event is Extract<StreamEvent, { type: "tool_round" }> => event.type === "tool_round")
      .map((event) => event.rounds);
    const lastRounds = rounds[rounds.length - 1] ?? [];
    const delegate = lastRounds.flatMap((round) => round.calls).find((call) => call.name === "delegate");
    expect(delegate?.result.content).toBe("Limit answer.");
  });

  it("leaves DeepSeek and OpenRouter helpers without tools at the limit", async () => {
    for (const [provider, modelId, catalog] of [
      ["deepseek", "deepseek-flash", {}],
      [
        "openrouter",
        "acme/tooled",
        { openRouterModels: [{ id: "acme/tooled", supportedParameters: ["tools"] }] },
      ],
    ] as const) {
      const bodies: string[] = [];
      let mainCalls = 0;
      let helperCalls = 0;
      const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
        const body = JSON.parse(request.body) as { model: string };
        onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
        onEvent({ type: "head", status: 200, requestId: "req_1" });
        if (body.model === "claude-opus-5-5") {
          mainCalls += 1;
          const stream =
            mainCalls === 1
              ? anthropicToolStream("delegate", { task: "Deep task" })
              : anthropicTextStream("Main done.");
          onEvent({ type: "chunk", bytes: encoder.encode(stream) });
          onEvent({ type: "end" });
          return;
        }
        helperCalls += 1;
        bodies.push(request.body);
        const stream =
          helperCalls <= HELPER_MAX_STEPS
            ? openAiToolStream("list_files", {})
            : openAiTextStream("Limit answer.");
        onEvent({ type: "chunk", bytes: encoder.encode(stream) });
        onEvent({ type: "end" });
      };
      await drain(
        runReply(
          {
            id: "c1",
            title: "Chat",
            model: { provider: "anthropic", id: "claude-opus-5-5" },
            tools: { files: true },
            messages: [user("Do research")],
          },
          {
            now: () => NOW,
            sleep: async () => {},
            newId: helperIds(),
            send,
            tools: baseHost(),
            helpers: {
              on: true,
              models: [{ provider, id: modelId }],
              catalog,
            },
          },
        ),
      );
      expect(helperCalls, provider).toBe(HELPER_MAX_STEPS + 1);
      const last = JSON.parse(bodies[bodies.length - 1]!) as Record<string, unknown>;
      expect(last.tools, provider).toBeUndefined();
      expect(last.tool_choice, provider).toBeUndefined();
    }
  });
});

describe("stage 91: Claude 5.6", () => {
  it("adds both models in order with prices, limits, effort defaults and image tiers", () => {
    expect(ANTHROPIC_MODELS.map((model) => model.id)).toEqual([
      "claude-opus-5-6",
      "claude-sonnet-5-6",
      "claude-opus-5-5",
      "claude-sonnet-5-5",
      "claude-haiku-5-5",
    ]);
    expect(ANTHROPIC_MODELS.map((model) => model.label)).toEqual([
      "Claude Opus 5.6",
      "Claude Sonnet 5.6",
      "Claude Opus 5.5",
      "Claude Sonnet 5.5",
      "Claude Haiku 5.5",
    ]);
    expect(ANTHROPIC_PRICES.date).toBe("2026-12-23");
    for (const id of ["claude-opus-5-6", "claude-sonnet-5-6"]) {
      expect(CLAUDE_MAX_OUTPUT_TOKENS[id]).toBe(128_000);
      expect((CLAUDE_HIGH_RES_MODELS as readonly string[]).includes(id)).toBe(true);
      expect(
        effortLevelsFor({ provider: "anthropic", id })?.defaultLabel,
      ).toBe("medium");
    }
    expect(ANTHROPIC_PRICES.models["claude-opus-5-6"]).toEqual({
      upTo100k: {
        inputMicroUsdPerMTok: 4_000_000,
        outputMicroUsdPerMTok: 20_000_000,
        cacheWriteMicroUsdPerMTok: 5_000_000,
        cacheReadMicroUsdPerMTok: 200_000,
      },
    });
    expect(ANTHROPIC_PRICES.models["claude-sonnet-5-6"]).toEqual({
      upTo100k: {
        inputMicroUsdPerMTok: 2_000_000,
        outputMicroUsdPerMTok: 10_000_000,
        cacheWriteMicroUsdPerMTok: 2_500_000,
        cacheReadMicroUsdPerMTok: 100_000,
      },
    });
  });

  it("prices receipts for both new models", () => {
    const opus = costFor(
      receipt({
        model: "claude-opus-5-6",
        usage: { inputTokens: 1_000, outputTokens: 500 },
      }),
    );
    const sonnet = costFor(
      receipt({
        model: "claude-sonnet-5-6",
        usage: { inputTokens: 2_000, cacheReadTokens: 50_000, outputTokens: 1_000 },
      }),
    );
    expect(opus.kind).toBe("known");
    if (opus.kind === "known") {
      expect(opus.cents).toBe(1.4);
      expect(formatCents(opus.cents)).toBe("1.40¢");
    }
    expect(sonnet.kind).toBe("known");
    if (sonnet.kind === "known") {
      expect(sonnet.cents).toBe(1.9);
      expect(formatCents(sonnet.cents)).toBe("1.90¢");
    }
    const built = buildAnthropicRequest({
      model: "claude-opus-5-6",
      messages: [user("Hi")],
    });
    expect(built.ok).toBe(true);
    if (built.ok) {
      expect(JSON.parse(built.request.body).max_tokens).toBe(128_000);
    }
  });
});

describe("stage 91: fixes from the stage 90 review", () => {
  it("counts only the messages that are sent after a summary when sizing the output", () => {
    const older = Array.from({ length: 220 }, (_, index) => ({
      id: `m-${index}`,
      role: index % 2 === 0 ? ("user" as const) : ("assistant" as const),
      text: index % 2 === 0 ? "x".repeat(2_000) : "y".repeat(2_000),
      createdAt: NOW,
    }));
    const kept = {
      id: "m-new",
      role: "user" as const,
      text: "Short question",
      createdAt: NOW,
    };
    const conversation = {
      id: "c1",
      title: "Long",
      model: { provider: "openrouter" as const, id: "acme/long" },
      summary: {
        id: "s1",
        upTo: "m-199",
        text: "Short summary.",
        beforeTokens: 200_000,
        afterTokens: 4,
      },
      messages: [...older, kept],
    };
    const catalog = [{ id: "acme/long", contextLength: 200_000 }];
    expect(estimateTokens(older.map((item) => item.text).join(""))).toBeGreaterThan(100_000);
    expect(effectiveMaxTokens(conversation, catalog, 64_000)).toBe(64_000);
  });

  it("removes only the opening two characters of an unfinished string escape", () => {
    const rows = Array.from({ length: 40 }, (_, index) => `row ${index} with useful words`).join("\n");
    for (const opener of ["\u001b]", "\u001bP", "\u001b^", "\u001b_"]) {
      const input = `${opener}0;title\n${rows}`;
      expect(cleanText(input)).toBe(`0;title\n${rows}`);
    }
    expect(cleanText("\u001b]0;title\u0007kept")).toBe("kept");
    expect(cleanText("\u001b]8;;https://example.com\u001b\\link")).toBe("link");
    expect(cleanText("\u001bPdata\u001b\\after")).toBe("after");
    const long = "x".repeat(2_100);
    expect(cleanText(`\u001b]${long}`)).toBe(long);
  });

  it("stops an unfinished CSI at the first character outside the code without removing it", () => {
    expect(cleanText("a\u001b[31\nb")).toBe("a\nb");
    expect(cleanText("\u001b[36mblue\u001b[0m")).toBe("blue");
    expect(cleanText("\u001b[1;32mgreen\u001b[0m")).toBe("green");
  });

  it("stores the tokens that would have been sent without cleaning, after the same length limit", () => {
    const noise = "\u001b[31m[==] 100%\u001b[0m\n".repeat(200);
    const result = mcpResultToToolResult(
      { content: [{ type: "text", text: `${noise}USEFUL END` }] },
      true,
      200,
    );
    expect(result.cleaned?.uncleanedTokens).toBeDefined();
    expect(result.cleaned!.uncleanedTokens!).toBeGreaterThan(result.cleaned!.sentTokens);

    const raw = "\u001b[32m\ufffd noisy progress line\u001b[0m\n".repeat(2_500);
    const body = `${raw}USEFUL TAIL`;
    return executeFetchPageTool(
      { url: "https://example.com/long" },
      baseHost({
        webFetch: async (url) => ({
          url,
          status: 200,
          contentType: "text/plain",
          body,
          cut: false,
        }),
      }),
    ).then((outcome) => {
      expect(outcome.result.cleaned?.uncleanedTokens).toBeDefined();
      const capped = capPageText(body).text;
      const title = body.split("\n")[0] ?? "";
      const expectedHeader = `Title: ${title.length > 200 ? title.slice(0, 200) : title}\nURL: https://example.com/long\n\n`;
      expect(outcome.result.cleaned!.uncleanedTokens).toBe(
        estimateTokens(`${expectedHeader}${capped}`),
      );
    });
  });

  it("drops cleaner savings that are zero or below and uses uncleanedTokens in the receipt row", () => {
    const rounds: ToolRound[] = [
      {
        text: "",
        calls: [
          {
            id: "t1",
            name: "mcp__srv__a",
            input: {},
            result: { content: "sent", isError: false },
            state: "done",
            cleaned: {
              original: "long original",
              originalTokens: 5_000,
              uncleanedTokens: 1_000,
              sentTokens: 900,
            },
          },
          {
            id: "t2",
            name: "mcp__srv__b",
            input: {},
            result: { content: "same", isError: false },
            state: "done",
            cleaned: {
              original: "long original",
              originalTokens: 5_000,
              uncleanedTokens: 900,
              sentTokens: 900,
            },
          },
        ],
      },
    ];
    const saved = computeReceiptSaved({
      receipt: receipt({
        usage: { inputTokens: 10_000, cacheReadTokens: 0, outputTokens: 10 },
        request: { url: "", headers: {}, body: "{}" },
      }),
      rounds,
    });
    expect(saved?.cleaned?.originalTokens).toBe(1_000);
    expect(saved?.cleaned?.sentTokens).toBe(900);
    expect(saved?.cleaned?.tokensSaved).toBe(100);

    const onlyZero = computeReceiptSaved({
      receipt: receipt({
        usage: { inputTokens: 10_000, cacheReadTokens: 0, outputTokens: 10 },
        request: { url: "", headers: {}, body: "{}" },
      }),
      rounds: [
        {
          text: "",
          calls: [rounds[0]!.calls[1]!],
        },
      ],
    });
    expect(onlyZero).toBeUndefined();
  });

  it("leaves out a summary row that saves nothing", () => {
    expect(
      computeReceiptSaved({
        receipt: receipt({ request: { url: "", headers: {}, body: "{}" } }),
        summary: { beforeTokens: 100, afterTokens: 125 },
      }),
    ).toBeUndefined();
    expect(
      computeReceiptSaved({
        receipt: receipt({ request: { url: "", headers: {}, body: "{}" } }),
        summary: { beforeTokens: 100, afterTokens: 100 },
      }),
    ).toBeUndefined();
  });
});
