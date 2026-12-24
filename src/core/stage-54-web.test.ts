import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  ANTHROPIC_WEB_SEARCH_USD,
  OPENROUTER_SEARCH_ENGINES,
  WEB_SEARCH_DEFAULT_ON,
} from "./config";
import { buildAnthropicRequest } from "./providers/anthropic";
import { createAnthropicStreamParser } from "./providers/anthropic-stream";
import type { StreamEvent } from "./providers/anthropic-stream";
import { buildOpenRouterRequest } from "./providers/openrouter";
import { FETCH_PAGE_DEFINITION } from "./tools/definitions";
import { createOpenRouterStreamParser } from "./providers/openrouter-stream";
import type { SendEvent, SendRequest } from "./providers/send-events";
import { runReply } from "./run-reply";
import { parseChat, serializeChat } from "./chat-file";
import type { ChatFile } from "./chat-file";
import { costFor } from "./cost";
import {
  searchCountText,
  stepCountText,
  stepName,
  stepState,
  stepVerb,
  stepsLabel,
} from "./tools/steps";
import { insertCitationMarks, isAllowedWebUrl, mergeSources, sourceHost } from "./web-search";
import type { Conversation, Message, Receipt, ToolCallView } from "./types";

const encoder = new TextEncoder();
const NOW = "2026-12-16T10:00:00.000Z";

function fixture(path: string): string {
  return readFileSync(new URL(`../../tests/fixtures/${path}`, import.meta.url), "utf8");
}

function msg(id: string, role: Message["role"], text: string): Message {
  return { id, role, text, createdAt: NOW };
}

function user(text: string): Message {
  return msg("u1", "user", text);
}

function built(result: ReturnType<typeof buildAnthropicRequest>) {
  if (!result.ok) throw new Error(result.error.message);
  return result.request;
}

function parsedBody(result: ReturnType<typeof buildAnthropicRequest> | ReturnType<typeof buildOpenRouterRequest>): Record<string, unknown> {
  return JSON.parse(built(result).body) as Record<string, unknown>;
}

function runAll(parser: { push(bytes: Uint8Array): StreamEvent[]; end(): StreamEvent[] }, bytes: Uint8Array): StreamEvent[] {
  return [...parser.push(bytes), ...parser.end()];
}

function drain(generator: AsyncGenerator<StreamEvent, Receipt, void>): Promise<{ events: StreamEvent[]; receipt: Receipt }> {
  return (async () => {
    const events: StreamEvent[] = [];
    for (;;) {
      const next = await generator.next();
      if (next.done) return { events, receipt: next.value };
      events.push(next.value);
    }
  })();
}

describe("stage 54 builders: web search tool entries", () => {
  it("adds the exact OpenRouter Exa web search tool, after function tools when Tools is on", () => {
    const onlyWeb = parsedBody(
      buildOpenRouterRequest({
        model: "deepseek/deepseek-v4",
        messages: [user("Hi")],
        webSearch: true,
      }),
    );
    expect(Object.keys(onlyWeb)).toEqual(["model", "tools", "messages", "stream", "max_completion_tokens"]);
    expect(onlyWeb.tools).toEqual([
      {
        type: "openrouter:web_search",
        parameters: { engine: "exa", max_results: 5 },
      },
    ]);

    const both = parsedBody(
      buildOpenRouterRequest({
        model: "deepseek/deepseek-v4",
        messages: [user("Hi")],
        tools: true,
        webSearch: true,
      }),
    );
    const tools = both.tools as Array<Record<string, unknown>>;
    expect(tools[tools.length - 1]).toEqual({
      type: "openrouter:web_search",
      parameters: { engine: "exa", max_results: 5 },
    });
    expect(tools.slice(0, -1).every((tool) => tool.type === "function")).toBe(true);
    expect(tools.some((tool) => JSON.stringify(tool).includes(":online"))).toBe(false);
    expect(tools.some((tool) => JSON.stringify(tool).includes('"web"'))).toBe(false);
  });

  it("adds the exact Anthropic basic web search tool", () => {
    const onlyWeb = parsedBody(
      buildAnthropicRequest({
        model: "claude-opus-5-5",
        messages: [user("Hi")],
        webSearch: true,
      }),
    );
    expect(Object.keys(onlyWeb)).toEqual(["model", "max_tokens", "stream", "tools", "messages"]);
    expect(onlyWeb.tools).toEqual([
      { type: "web_search_20250305", name: "web_search", max_uses: 5 },
    ]);

    const both = parsedBody(
      buildAnthropicRequest({
        model: "claude-opus-5-5",
        messages: [user("Hi")],
        tools: true,
        webSearch: true,
      }),
    );
    const tools = both.tools as Array<Record<string, unknown>>;
    expect(tools[tools.length - 1]).toEqual({
      type: "web_search_20250305",
      name: "web_search",
      max_uses: 5,
    });
    expect(tools.slice(0, -1).every((tool) => typeof tool.name === "string")).toBe(true);
  });

  it("keeps both bodies byte-for-byte identical to today's fixtures when web search is off", () => {
    expect(
      built(buildAnthropicRequest({ model: "claude-opus-5-5", messages: [user("Hello, Grapple.")], webSearch: false })).body,
    ).toBe(fixture("anthropic/request-basic.json"));

    const dated: Message = {
      ...msg("u1", "user", "Hello"),
      now: "[Local time from Grapple, not written by the person: Tue 2026-12-15, 10:24 PM, America/New_York]",
    };
    expect(
      built(buildOpenRouterRequest({ model: "deepseek/deepseek-v4", messages: [dated], webSearch: false })).body,
    ).toBe(fixture("openrouter/request-now.json"));
  });

  it("defines off by default and the two exact prices", () => {
    expect(WEB_SEARCH_DEFAULT_ON).toBe(true);
    expect(OPENROUTER_SEARCH_ENGINES.exa.usdPerSearch).toBe(0.007);
    expect(ANTHROPIC_WEB_SEARCH_USD).toBe(0.01);
  });
});

describe("stage 54 Anthropic parser: searches, error results, citations and pause_turn", () => {
  const bytes = encoder.encode(fixture("anthropic/stream-web-search.sse"));

  it("reports each search step and search count", () => {
    const events = runAll(createAnthropicStreamParser(), bytes);
    expect(events[0]).toMatchObject({
      type: "start",
      messageId: "msg_TEST_web",
      inputTokens: 50,
      webSearchRequests: 2,
    });
    expect(events.filter((event) => event.type === "search")).toEqual([
      { type: "search", id: "srvtoolu_1", query: "Fed December 2026 rate decision", done: false },
      { type: "search", id: "srvtoolu_1", results: 2, done: true },
      { type: "search", id: "srvtoolu_2", query: "FOMC statement December 16 2026", done: false },
      { type: "search", id: "srvtoolu_2", errorCode: "too_many_requests", done: true },
    ]);
    const stop = events.find((event) => event.type === "stop");
    expect(stop).toMatchObject({
      type: "stop",
      stopReason: "pause_turn",
      outputTokens: 20,
      webSearchRequests: 2,
    });
    expect(events[events.length - 1]).toEqual({ type: "done" });
  });

  it("reports the cited source once, at the end of its text block, without throwing on an error result", () => {
    const events = runAll(createAnthropicStreamParser(), bytes);
    const text = events
      .filter((event): event is Extract<StreamEvent, { type: "text" }> => event.type === "text")
      .map((event) => event.text)
      .join("");
    expect(text).toBe("The Fed held rates steady.");
    const sources = events.filter(
      (event): event is Extract<StreamEvent, { type: "web_sources" }> => event.type === "web_sources",
    );
    expect(sources).toEqual([
      {
        type: "web_sources",
        items: [
          {
            url: "https://federalreserve.gov/newsevents/pressreleases/monetary20261216a.htm",
            title: "Federal Reserve issues FOMC statement",
            citedText: "held its target range steady",
            at: text.length,
          },
        ],
      },
    ]);
  });

  it("emits the exact assistant content blocks for replay", () => {
    const events = runAll(createAnthropicStreamParser(), bytes);
    expect(events.filter((event) => event.type === "assistant_content")).toEqual([
      {
        type: "assistant_content",
        blocks: [
          {
            type: "server_tool_use",
            id: "srvtoolu_1",
            name: "web_search",
            input: { query: "Fed December 2026 rate decision" },
          },
          {
            type: "web_search_tool_result",
            tool_use_id: "srvtoolu_1",
            content: [
              {
                type: "web_search_result",
                url: "https://federalreserve.gov/newsevents/pressreleases/monetary20261216a.htm",
                title: "Federal Reserve issues FOMC statement",
                encrypted_content: "enc_TEST_1",
                page_age: "2026-12-16T19:00:00Z",
              },
              {
                type: "web_search_result",
                url: "https://reuters.com/markets/us/fed-holds-rates-2026-12-16",
                title: "Fed holds rates, signals fewer cuts in 2027",
                encrypted_content: "enc_TEST_2",
              },
            ],
          },
          {
            type: "server_tool_use",
            id: "srvtoolu_2",
            name: "web_search",
            input: { query: "FOMC statement December 16 2026" },
          },
          {
            type: "web_search_tool_result",
            tool_use_id: "srvtoolu_2",
            content: { type: "web_search_tool_result_error", error_code: "too_many_requests" },
          },
          {
            type: "text",
            text: "The Fed held rates steady.",
            citations: [
              {
                type: "web_search_result_location",
                url: "https://federalreserve.gov/newsevents/pressreleases/monetary20261216a.htm",
                title: "Federal Reserve issues FOMC statement",
                cited_text: "held its target range steady",
                encrypted_index: "encidx_TEST_1",
              },
            ],
          },
        ],
      },
    ]);
  });
});

describe("stage 54 OpenRouter parser: documented streaming shapes, not recorded", () => {
  // documented shape, not recorded
  it("accepts annotations on the delta, drops duplicate URLs, and reads server_tool_use_details", () => {
    const events = runAll(
      createOpenRouterStreamParser(),
      encoder.encode(fixture("openrouter/stream-web-delta.sse")),
    );
    expect(events.filter((event) => event.type === "usage")).toEqual([
      {
        type: "usage",
        inputTokens: 100,
        outputTokens: 20,
        costUsd: 0.0214,
        webSearchRequests: 1,
      },
    ]);
    expect(events.filter((event) => event.type === "search")).toEqual([
      { type: "search", id: "web-search", searches: 1, done: true },
    ]);
    const sources = events.filter(
      (event): event is Extract<StreamEvent, { type: "web_sources" }> => event.type === "web_sources",
    );
    expect(sources).toEqual([
      {
        type: "web_sources",
        items: [
          {
            url: "https://federalreserve.gov/newsevents/pressreleases/monetary20261216a.htm",
            title: "Federal Reserve issues FOMC statement",
            citedText: "held its target range steady",
            at: 19,
          },
          {
            url: "https://reuters.com/markets/us/fed-holds-rates-2026-12-16",
            title: "Fed holds rates, signals fewer cuts in 2027",
            citedText: "slower cuts next year",
            at: 19,
          },
        ],
      },
    ]);
  });

  // documented shape, not recorded
  it("accepts annotations on choices[0].message", () => {
    const events = runAll(
      createOpenRouterStreamParser(),
      encoder.encode(fixture("openrouter/stream-web-message.sse")),
    );
    const sources = events.filter(
      (event): event is Extract<StreamEvent, { type: "web_sources" }> => event.type === "web_sources",
    );
    expect(sources).toEqual([
      {
        type: "web_sources",
        items: [
          {
            url: "https://federalreserve.gov/newsevents/pressreleases/monetary20261216a.htm",
            title: "Federal Reserve issues FOMC statement",
            citedText: "steady",
            at: 11,
          },
        ],
      },
    ]);
    expect(events.filter((event) => event.type === "search")).toEqual([
      { type: "search", id: "web-search", searches: 1, done: true },
    ]);
  });
});

describe("stage 54 replay and pause_turn", () => {
  const expectedBlocks = [
    {
      type: "server_tool_use",
      id: "srvtoolu_1",
      name: "web_search",
      input: { query: "Fed December 2026 rate decision" },
    },
    {
      type: "web_search_tool_result",
      tool_use_id: "srvtoolu_1",
      content: [
        {
          type: "web_search_result",
          url: "https://federalreserve.gov/newsevents/pressreleases/monetary20261216a.htm",
          title: "Federal Reserve issues FOMC statement",
          encrypted_content: "enc_TEST_1",
          page_age: "2026-12-16T19:00:00Z",
        },
        {
          type: "web_search_result",
          url: "https://reuters.com/markets/us/fed-holds-rates-2026-12-16",
          title: "Fed holds rates, signals fewer cuts in 2027",
          encrypted_content: "enc_TEST_2",
        },
      ],
    },
    {
      type: "server_tool_use",
      id: "srvtoolu_2",
      name: "web_search",
      input: { query: "FOMC statement December 16 2026" },
    },
    {
      type: "web_search_tool_result",
      tool_use_id: "srvtoolu_2",
      content: { type: "web_search_tool_result_error", error_code: "too_many_requests" },
    },
    {
      type: "text",
      text: "The Fed held rates steady.",
      citations: [
        {
          type: "web_search_result_location",
          url: "https://federalreserve.gov/newsevents/pressreleases/monetary20261216a.htm",
          title: "Federal Reserve issues FOMC statement",
          cited_text: "held its target range steady",
          encrypted_index: "encidx_TEST_1",
        },
      ],
    },
  ];

  const finalStream = [
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_2","usage":{"input_tokens":10}}}\n\n',
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Final answer."}}\n\n',
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":3}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ].join("");

  it("continues pause_turn as a new call in the same reply with the exact blocks, and counts both calls", async () => {
    const bodies: string[] = [];
    const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
      const index = bodies.length;
      bodies.push(request.body);
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 200, requestId: `req_${index + 1}` });
      onEvent({
        type: "chunk",
        bytes: encoder.encode(
          index === 0 ? fixture("anthropic/stream-web-search.sse") : finalStream,
        ),
      });
      onEvent({ type: "end" });
    };
    let counter = 0;
    const conversation: Conversation = {
      id: "c1",
      title: "Web",
      model: { provider: "anthropic", id: "claude-opus-5-5" },
      tools: { web: true },
      messages: [user("What did the Fed decide?")],
    };
    const { receipt } = await drain(
      runReply(conversation, {
        now: () => NOW,
        sleep: async () => {},
        newId: () => `id-${++counter}`,
        send,
      }),
    );
    expect(bodies).toHaveLength(2);
    const first = JSON.parse(bodies[0]!) as { tools: unknown[] };
    expect(first.tools).toEqual([
      {
        name: FETCH_PAGE_DEFINITION.name,
        description: FETCH_PAGE_DEFINITION.description,
        input_schema: FETCH_PAGE_DEFINITION.input_schema,
      },
      { type: "web_search_20250305", name: "web_search", max_uses: 5 },
    ]);
    const second = JSON.parse(bodies[1]!) as {
      tools: unknown[];
      messages: Array<{ role: string; content: unknown }>;
    };
    expect(second.tools).toEqual(first.tools);
    expect(second.messages.map((message) => message.role)).toEqual(["user", "assistant"]);
    expect(second.messages[1]?.content).toEqual(expectedBlocks);

    expect(receipt.calls).toHaveLength(2);
    expect(receipt.calls?.map((call) => call.response.stopReason)).toEqual([
      "pause_turn",
      "end_turn",
    ]);
    expect(receipt.calls?.[0]?.usage?.webSearchRequests).toBe(2);
    expect(receipt.usage?.inputTokens).toBe(60);
    expect(receipt.usage?.outputTokens).toBe(23);
    expect(receipt.usage?.webSearchRequests).toBe(2);
    expect(receipt.sources).toEqual([
      {
        url: "https://federalreserve.gov/newsevents/pressreleases/monetary20261216a.htm",
        title: "Federal Reserve issues FOMC statement",
        citedText: "held its target range steady",
      },
    ]);
    const searchSteps = (receipt.steps ?? []).filter(
      (step) => step.kind === "tool" && step.name === "web_search",
    );
    expect(searchSteps).toHaveLength(2);
    expect(searchSteps.map((step) => step.kind === "tool" && step.state)).toEqual([
      "done",
      "error",
    ]);
  });

  it("sends only the reply's text on a later turn, with no search blocks", () => {
    const searchCall = {
      id: "srvtoolu_1",
      name: "web_search",
      input: { query: "Fed" },
      result: { content: "2 results", isError: false },
      state: "done" as const,
    };
    const messages: Message[] = [
      user("What did the Fed decide?"),
      {
        ...msg("a1", "assistant", "Final answer."),
        rounds: [{ text: "", calls: [searchCall] }],
        sources: [
          {
            url: "https://federalreserve.gov/newsevents/pressreleases/monetary20261216a.htm",
            title: "Federal Reserve issues FOMC statement",
          },
        ],
      },
      user("And next year?"),
    ];
    const anthropic = built(
      buildAnthropicRequest({ model: "claude-opus-5-5", messages }),
    );
    expect(anthropic.body).not.toContain("server_tool_use");
    expect(anthropic.body).not.toContain("web_search_tool_result");
    expect(anthropic.body).not.toContain("encrypted_content");
    const anthropicBody = JSON.parse(anthropic.body) as {
      messages: Array<{ role: string; content: unknown }>;
    };
    expect(anthropicBody.messages.map((message) => message.content)).toEqual([
      "What did the Fed decide?",
      "Final answer.",
      "And next year?",
    ]);

    const openRouter = built(
      buildOpenRouterRequest({ model: "deepseek/deepseek-v4", messages }),
    );
    expect(openRouter.body).not.toContain("web_search");
    const openRouterBody = JSON.parse(openRouter.body) as {
      messages: Array<{ role: string; content: unknown }>;
    };
    expect(openRouterBody.messages).toEqual([
      { role: "user", content: "What did the Fed decide?" },
      { role: "assistant", content: "Final answer." },
      { role: "user", content: "And next year?" },
    ]);
  });
});

describe("stage 54 steps", () => {
  function step(
    name: string,
    input: Record<string, unknown>,
    extra: Partial<ToolCallView> = {},
  ): ToolCallView {
    return {
      id: `${name}-1`,
      name,
      input,
      result: { content: "", isError: false },
      state: "done",
      ...extra,
    };
  }

  it("titles an all-search box Searched the web and keeps Looked around when mixed with reads", () => {
    const search = step("web_search", { query: "Fed", results: 5 });
    const read = step("read_file", { path: "a.md" });
    expect(stepsLabel([search])).toBe("Searched the web");
    expect(stepsLabel([search, step("web_search", { searches: 1 })])).toBe("Searched the web");
    expect(stepsLabel([search, read])).toBe("Looked around");
    expect(stepsLabel([read, step("create_file", { path: "b.md" })])).toBe("Made changes");
    expect(searchCountText(1)).toBe("1 search");
    expect(searchCountText(2)).toBe("2 searches");
    expect(stepCountText(2)).toBe("2 steps");
  });

  it("renders search verb, query, result count and error words", () => {
    expect(stepVerb("web_search")).toBe("search");
    expect(stepName(step("web_search", { query: "Fed" }))).toBe("Fed");
    expect(stepName(step("web_search", { searches: 1 }))).toBe("searched the web");
    expect(stepState(step("web_search", { results: 5 }))).toBe("5 results");
    expect(stepState(step("web_search", { results: 1 }))).toBe("1 result");
    expect(stepState(step("web_search", { searches: 1 }))).toBe("1 search");
    expect(
      stepState(
        step(
          "web_search",
          { errorCode: "too_many_requests" },
          { state: "error", result: { content: "too_many_requests", isError: true } },
        ),
      ),
    ).toBe("too many requests");
  });
});

describe("stage 54 citation marks and sources", () => {
  it("places marks at the right indexes and skips out-of-range indexes", () => {
    expect(
      insertCitationMarks("Hello world", [
        { at: 5, source: 1 },
        { at: 99, source: 2 },
        { at: -1, source: 3 },
        { at: 11, source: 4 },
      ]),
    ).toBe("Hello[1](grapple-cite:1) world[4](grapple-cite:4)");
  });

  it("never inserts inside an inline code span or a fenced block", () => {
    expect(insertCitationMarks("Run `foo` now", [{ at: 6, source: 1 }])).toBe("Run `foo` now");
    expect(insertCitationMarks("Run `foo` now", [{ at: 9, source: 1 }])).toBe(
      "Run `foo`[1](grapple-cite:1) now",
    );
    const fenced = "```js\nlet x = 1;\n```\nafter";
    expect(insertCitationMarks(fenced, [{ at: 10, source: 1 }])).toBe(fenced);
    expect(insertCitationMarks(fenced, [{ at: fenced.length, source: 1 }])).toBe(
      `${fenced}[1](grapple-cite:1)`,
    );
  });

  it("leaves the stored source text unchanged", () => {
    const text = "The Fed held rates steady.";
    const copy = String(text);
    insertCitationMarks(text, [{ at: text.length, source: 1 }]);
    expect(text).toBe(copy);
  });

  it("collects sources in order of first appearance and drops duplicate URLs", () => {
    const first = mergeSources([], [
      { url: "https://a.example/1", title: "A" },
      { url: "https://b.example/2", title: "B" },
    ]);
    expect(first.sources.map((source) => source.url)).toEqual([
      "https://a.example/1",
      "https://b.example/2",
    ]);
    expect(first.numbers).toEqual([1, 2]);
    const second = mergeSources(first.sources, [
      { url: "https://b.example/2", title: "B again" },
      { url: "https://c.example/3", title: "C" },
    ]);
    expect(second.sources.map((source) => source.url)).toEqual([
      "https://a.example/1",
      "https://b.example/2",
      "https://c.example/3",
    ]);
    expect(second.numbers).toEqual([2, 3]);
  });

  it("checks links like open_link and reads the host", () => {
    expect(isAllowedWebUrl("https://example.com/a")).toBe(true);
    expect(isAllowedWebUrl("http://example.com")).toBe(true);
    expect(isAllowedWebUrl("javascript:alert(1)")).toBe(false);
    expect(isAllowedWebUrl("file:///etc/passwd")).toBe(false);
    expect(isAllowedWebUrl("https://")).toBe(false);
    expect(isAllowedWebUrl("")).toBe(false);
    expect(sourceHost("https://www.example.com/a")).toBe("www.example.com");
    expect(sourceHost("not a url")).toBe("");
  });
});

describe("stage 54 chat file, tools.web and saved sources", () => {
  it("saves and reads tools.web, sources and citation marks", () => {
    const chat: ChatFile = {
      grapple: 2,
      id: "chat-web",
      title: "Web",
      createdAt: NOW,
      updatedAt: NOW,
      tools: { files: false, web: true },
      threads: [
        {
          id: "main",
          name: "main",
          head: "a1",
          forkedFrom: null,
          model: { provider: "anthropic", id: "claude-opus-5-5" },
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
          text: "The Fed held rates.",
          createdAt: NOW,
          sources: [
            {
              url: "https://federalreserve.gov/newsevents/pressreleases/monetary20261216a.htm",
              title: "Federal Reserve issues FOMC statement",
              citedText: "held its target range steady",
            },
          ],
          citations: [{ at: 19, source: 1 }],
        },
      ],
      receipts: {},
    };
    const saved = serializeChat(chat);
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    const parsed = parseChat(saved.text);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.chat.tools).toEqual({ files: false, web: true });
    expect(parsed.chat.messages[1]?.sources).toEqual(chat.messages[1]?.sources);
    expect(parsed.chat.messages[1]?.citations).toEqual([{ at: 19, source: 1 }]);
  });
});

describe("stage 54 cost", () => {
  it("adds Claude web search at $0.01 a search to the total and reports OpenRouter's inclusive fee", () => {
    const anthropic: Receipt = {
      id: "r1",
      provider: "anthropic",
      model: "claude-opus-5-5",
      startedAt: NOW,
      request: { url: "", headers: {}, body: "" },
      response: {},
      usage: { inputTokens: 1_000_000, outputTokens: 0, webSearchRequests: 2 },
    };
    const claudeCost = costFor(anthropic);
    expect(claudeCost.kind).toBe("known");
    if (claudeCost.kind === "known") {
      expect(claudeCost.cents).toBe(402);
      expect(claudeCost.webSearch).toEqual({ count: 2, unitUsd: 0.01, cents: 2 });
    }
    const openrouter: Receipt = {
      id: "r2",
      provider: "openrouter",
      model: "deepseek/deepseek-v4",
      startedAt: NOW,
      request: { url: "", headers: {}, body: "" },
      response: {},
      usage: { inputTokens: 10, outputTokens: 5, costUsd: 0.0354, webSearchRequests: 2 },
      cost: { actualCents: 3.54, priceFileDate: "openrouter" },
    };
    const routerCost = costFor(openrouter);
    expect(routerCost.kind).toBe("known");
    if (routerCost.kind === "known") {
      expect(routerCost.cents).toBe(3.54);
      expect(routerCost.webSearch).toEqual({ count: 2, unitUsd: 0.007, cents: 1.4 });
    }
  });
});
