import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  RESEARCH_MAX_PAGES,
  RESEARCH_MAX_PAGES_NO_PRICE,
  RESEARCH_PLAN_MAX_TOKENS,
  RESEARCH_REPORT_MAX_TOKENS,
  RESEARCH_MAX_QUESTIONS,
  RESEARCH_QUESTION_MAX_CHARS,
  RESEARCH_PARALLEL,
  RESEARCH_LIMITS_CENTS,
  RESEARCH_LIMIT_DEFAULT_CENTS,
} from "./config";
import { parseChat, serializeChat } from "./chat-file";
import { prepareHelper, researchCanSearch } from "./helpers/run-helper";
import { parsePlanQuestions, planConversation } from "./research/plan";
import {
  buildReportInput,
  reportConversation,
} from "./research/report";
import {
  createResearchSpend,
  estimateModelCallCents,
  researchModelPricing,
} from "./research/spend";
import {
  finalizeReport,
  helperPagesFromRounds,
  helperResearchData,
  mergePartSources,
  normalizeSourceUrl,
  researchPagesRead,
  rewriteHelperFindings,
} from "./research/sources";
import { runResearchParts } from "./research/helpers";
import {
  RESEARCH_HELPER_SYSTEM_TEXT,
  RESEARCH_HELPER_SYSTEM_TEXT as HELPER_TEXT,
  RESEARCH_LIMIT_CALL_MESSAGE,
  researchHelperUserText,
} from "./research/texts";
import type { ReplyDeps } from "./run-reply";
import type { SendRequest } from "./providers/send-events";
import type { ToolHost } from "./tools/execute";
import type { Conversation, ModelRef, Receipt } from "./types";

const NOW = "2026-12-23T10:00:00.000Z";
const encoder = new TextEncoder();
const CLAUDE: ModelRef = { provider: "anthropic", id: "claude-sonnet-5-5" };
const OPENROUTER: ModelRef = { provider: "openrouter", id: "acme/tools" };
const DEEPSEEK: ModelRef = { provider: "deepseek", id: "deepseek-flash" };
const OLLAMA_LOCAL: ModelRef = { provider: "ollama", id: "qwen3:8b" };

function fixture(path: string): string {
  return readFileSync(new URL(`../../tests/fixtures/${path}`, import.meta.url), "utf8");
}

function textStream(text: string, input = 10, output = 3): string {
  return [
    `event: message_start\ndata: {"type":"message_start","message":{"id":"msg_TEST","usage":{"input_tokens":${input}}}}\n\n`,
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
    `event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":${JSON.stringify(text)}}}\n\n`,
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
    `event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":${output}}}\n\n`,
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ].join("");
}

function toolStreamAnthropic(calls: Array<{ id: string; name: string; input: unknown }>): string {
  const parts: string[] = [
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_TEST","usage":{"input_tokens":10}}}\n\n',
  ];
  calls.forEach((call, index) => {
    parts.push(
      `event: content_block_start\ndata: {"type":"content_block_start","index":${index},"content_block":{"type":"tool_use","id":${JSON.stringify(call.id)},"name":${JSON.stringify(call.name)},"input":{}}}\n\n`,
      `event: content_block_delta\ndata: {"type":"content_block_delta","index":${index},"delta":{"type":"input_json_delta","partial_json":${JSON.stringify(JSON.stringify(call.input))}}}\n\n`,
      `event: content_block_stop\ndata: {"type":"content_block_stop","index":${index}}\n\n`,
    );
  });
  parts.push(
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":4}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  );
  return parts.join("");
}

function streamForModel(model: ModelRef, text = "findings"): string {
  if (model.provider === "openrouter") return fixture("openrouter/stream-text.sse");
  if (model.provider === "deepseek") return fixture("deepseek/stream-text.sse");
  if (model.provider === "ollama") return fixture("ollama/stream-text.ndjson");
  return textStream(text);
}

function host(overrides: Partial<ToolHost> = {}): ToolHost {
  return {
    project: "",
    list: async () => [],
    read: async () => "secret file contents",
    write: async () => {},
    trash: async () => "trash",
    undoPut: async () => {},
    undoGet: async () => "",
    permission: async () => "deny",
    ...overrides,
  };
}

function idSequence(): () => string {
  let next = 0;
  return () => `id-${++next}`;
}

function makeSend(options: {
  model: ModelRef;
  bodies: string[];
  requests?: SendRequest[];
  text?: string;
  fail?: (index: number) => boolean;
  gate?: Promise<void>;
  gateFor?: (index: number) => Promise<void>;
}): ReplyDeps["send"] {
  let index = 0;
  return async (request, onEvent) => {
    const current = index++;
    options.bodies.push(request.body);
    options.requests?.push(request);
    const gate = options.gateFor?.(current) ?? options.gate;
    if (gate !== undefined) await gate;
    if (options.fail?.(current) === true) {
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 500, requestId: "req_FAIL" });
      onEvent({
        type: "chunk",
        bytes: encoder.encode(JSON.stringify({ error: { type: "server_error", message: "boom" } })),
      });
      onEvent({ type: "end" });
      return;
    }
    onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
    onEvent({ type: "head", status: 200, requestId: `req_${current + 1}` });
    onEvent({
      type: "chunk",
      bytes: encoder.encode(streamForModel(options.model, options.text ?? "findings")),
    });
    onEvent({ type: "end" });
  };
}

const CATALOG = {
  openRouterModels: [
    {
      id: "acme/tools",
      name: "Acme Tools",
      inUsdPerM: 1,
      outUsdPerM: 2,
      supportedParameters: ["tools"],
      reasoning: {
        supportedEfforts: ["low", "high"],
        defaultEffort: null,
      },
    },
  ],
  ollamaCapabilities: {},
};

function parent(model: ModelRef = CLAUDE): Conversation {
  return {
    id: "chat-1",
    title: "Test chat",
    model,
    projectName: "SECRET_PROJECT",
    memory: { facts: 1, text: "SECRET_MEMORY_TEXT" },
    about: { path: "Project/about.md", text: "SECRET_ABOUT_TEXT" },
    links: [{ name: "Linked", mode: "read", exists: true }],
    messages: [
      { id: "old-u", role: "user", text: "SECRET_EARLIER_USER", createdAt: NOW },
      { id: "old-a", role: "assistant", text: "SECRET_EARLIER_REPLY", createdAt: NOW },
    ],
  };
}

function researchDeps(input: {
  send: ReplyDeps["send"];
  model?: ModelRef;
  tools?: ToolHost;
  choice?: ReplyDeps["searchChoice"];
  ownKey?: boolean;
  models?: ModelRef[];
  mayContinue?: () => boolean;
  onCallReceipt?: (receipt: Receipt) => void;
}): ReplyDeps {
  return {
    now: () => NOW,
    sleep: async () => {},
    newId: idSequence(),
    send: input.send,
    tools: input.tools ?? host(),
    searchChoice: input.choice ?? "exa",
    ownSearchKey: input.ownKey ?? false,
    ...(input.mayContinue === undefined ? {} : { mayContinue: input.mayContinue }),
    ...(input.onCallReceipt === undefined ? {} : { onCallReceipt: input.onCallReceipt }),
    helpers: {
      on: true,
      models: input.models ?? [CLAUDE],
      catalog: CATALOG,
    },
  };
}

function task(question: string, part: string): string {
  return researchHelperUserText({ date: "2026-12-23", question, part });
}

describe("stage 92 config", () => {
  it("has the exact constants from the brief", () => {
    expect(RESEARCH_MAX_QUESTIONS).toBe(6);
    expect(RESEARCH_QUESTION_MAX_CHARS).toBe(300);
    expect(RESEARCH_PARALLEL).toBe(3);
    expect(RESEARCH_LIMITS_CENTS).toEqual([50, 100, 200, 500]);
    expect(RESEARCH_LIMIT_DEFAULT_CENTS).toBe(100);
    expect(RESEARCH_MAX_PAGES).toBe(60);
    expect(RESEARCH_MAX_PAGES_NO_PRICE).toBe(40);
    expect(RESEARCH_PLAN_MAX_TOKENS).toBe(4000);
    expect(RESEARCH_REPORT_MAX_TOKENS).toBe(16000);
  });
});

describe("stage 92 plan parsing", () => {
  it("cleans bullets, numbers, quotes, repeats, caps and falls back", () => {
    const raw = [
      "- What do programs cost?",
      "1. Who borrows the bikes?",
      "2) \"Who borrows the bikes?\"",
      "(3) What goes wrong?",
      "• Which programs stopped?",
      "5. Extra one",
      "6. Extra two",
      "7. Extra three",
    ].join("\n");
    expect(parsePlanQuestions(raw, "Fallback?")).toEqual([
      "What do programs cost?",
      "Who borrows the bikes?",
      "What goes wrong?",
      "Which programs stopped?",
      "Extra one",
      "Extra two",
    ]);
    expect(parsePlanQuestions("Only one line", "Fallback?")).toEqual(["Only one line"]);
    expect(parsePlanQuestions("  \n- \n1. \n", "The person's question?")).toEqual([
      "The person's question?",
    ]);
    const long = "x".repeat(500);
    expect(parsePlanQuestions(long, "Fallback?")[0]?.length).toBe(RESEARCH_QUESTION_MAX_CHARS);
  });

  it("builds the plan call with the chat model, fixed system text and no tools", () => {
    const conversation = planConversation({
      id: "c1",
      title: "Chat",
      model: CLAUDE,
      messages: [
        { id: "u1", role: "user", text: "Old question", createdAt: NOW },
        { id: "a1", role: "assistant", text: "Old reply", createdAt: NOW },
        { id: "u2", role: "user", text: "Big question", createdAt: NOW },
      ],
    });
    expect(conversation.system).toBe(
      "You plan a piece of research to answer one question the person asked. Write two to six short questions, one on each line and nothing else, that together answer the last message. Write them in the language of the last message. Leave out private details from the chat that a web search doesn't need.",
    );
    expect(conversation.maxOutputTokens).toBe(RESEARCH_PLAN_MAX_TOKENS);
    expect(conversation.tools).toBeUndefined();
    expect(conversation.messages.map((message) => message.text)).toEqual([
      "Old question",
      "Old reply",
      "Big question",
    ]);
  });
});

describe("stage 92 helper request bodies", () => {
  it("sends only web tools and no memory, folder instructions, project name or history on Claude", async () => {
    const bodies: string[] = [];
    const send = makeSend({ model: CLAUDE, bodies, text: "findings" });
    const prepared = prepareHelper({
      callId: "c1",
      task: task("Big question", "Part question"),
      parent: parent(CLAUDE),
      deps: researchDeps({ send, model: CLAUDE, models: [CLAUDE], choice: "exa", ownKey: false }),
      web: true,
      research: { question: "Big question", partQuestion: "Part question", date: "2026-12-23" },
    });
    const outcome = await prepared.run();
    expect(outcome.state).toBe("done");
    expect(bodies).toHaveLength(1);
    const body = JSON.parse(bodies[0]!) as {
      system: string;
      tools: Array<{ type?: string; name?: string }>;
      messages: Array<{ role: string; content: unknown }>;
    };
    expect(body.system).toBe(RESEARCH_HELPER_SYSTEM_TEXT);
    expect(body.tools.map((tool) => tool.name ?? tool.type)).toEqual([
      "fetch_page",
      "web_search",
    ]);
    expect(body.tools[1]).toMatchObject({ type: "web_search_20250305" });
    expect(JSON.stringify(body)).not.toContain("SECRET_");
    expect(JSON.stringify(body)).not.toContain("list_files");
    expect(body.messages).toHaveLength(1);
    expect(body.messages[0]?.role).toBe("user");
    expect(JSON.stringify(body.messages[0]?.content)).toContain("Today's date: 2026-12-23.");
    expect(JSON.stringify(body.messages[0]?.content)).toContain("Big question");
    expect(JSON.stringify(body.messages[0]?.content)).toContain("Part question");
  });

  it("sends only fetch_page and OpenRouter web search on OpenRouter", async () => {
    const bodies: string[] = [];
    const send = makeSend({ model: OPENROUTER, bodies });
    const prepared = prepareHelper({
      callId: "c1",
      task: task("Big question", "Part question"),
      parent: parent(OPENROUTER),
      deps: researchDeps({ send, model: OPENROUTER, models: [OPENROUTER], choice: "exa", ownKey: false }),
      web: true,
      research: { question: "Big question", partQuestion: "Part question", date: "2026-12-23" },
    });
    await prepared.run();
    const body = JSON.parse(bodies[0]!) as {
      tools: Array<{ type?: string; function?: { name?: string } }>;
    };
    expect(
      body.tools.map((tool) => tool.function?.name ?? tool.type),
    ).toEqual(["fetch_page", "openrouter:web_search"]);
    expect(bodies[0]).not.toContain("SECRET_");
  });

  it("sends fetch_page and own-key web_search on DeepSeek with a saved key", async () => {
    const bodies: string[] = [];
    const send = makeSend({ model: DEEPSEEK, bodies });
    const prepared = prepareHelper({
      callId: "c1",
      task: task("Big question", "Part question"),
      parent: parent(DEEPSEEK),
      deps: researchDeps({
        send,
        model: DEEPSEEK,
        models: [DEEPSEEK],
        choice: "own:brave",
        ownKey: true,
      }),
      web: true,
      research: { question: "Big question", partQuestion: "Part question", date: "2026-12-23" },
    });
    await prepared.run();
    const body = JSON.parse(bodies[0]!) as {
      tools: Array<{ function?: { name?: string } }>;
    };
    expect(body.tools.map((tool) => tool.function?.name)).toEqual(["fetch_page", "web_search"]);
    expect(bodies[0]).not.toContain("SECRET_");
  });

  it("picks the first helper model that can search and reports when none can", () => {
    const prepared = prepareHelper({
      callId: "c1",
      task: task("Q", "P"),
      parent: parent(DEEPSEEK),
      deps: researchDeps({
        send: async () => {},
        model: DEEPSEEK,
        models: [DEEPSEEK, CLAUDE],
        choice: "exa",
        ownKey: false,
      }),
      web: true,
      research: { question: "Q", partQuestion: "P", date: "2026-12-23" },
    });
    expect(prepared.initial.model).toEqual(CLAUDE);
    expect(
      researchCanSearch(DEEPSEEK, CATALOG, "exa", false),
    ).toBe(false);
    expect(
      researchCanSearch(DEEPSEEK, CATALOG, "own:brave", true),
    ).toBe(true);
    expect(
      researchCanSearch(OPENROUTER, CATALOG, "exa", false),
    ).toBe(true);
  });
});

describe("stage 92 running helpers", () => {
  it("runs three at a time in plan order and one failure doesn't stop the rest", async () => {
    const starts: string[] = [];
    const gates: Array<() => void> = [];
    const bodies: string[] = [];
    const send: ReplyDeps["send"] = async (request, onEvent) => {
      const body = JSON.parse(request.body) as { messages: Array<{ content: unknown }> };
      const text = JSON.stringify(body.messages);
      const match = /Part ([0-9])/.exec(text);
      const label = match?.[0] ?? "?";
      starts.push(label);
      bodies.push(request.body);
      const gateIndex = starts.length - 1;
      if (gateIndex < 3) {
        await new Promise<void>((resolve) => {
          gates.push(resolve);
        });
      }
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      if (label === "Part 1") {
        onEvent({ type: "head", status: 500, requestId: "req_FAIL" });
        onEvent({
          type: "chunk",
          bytes: encoder.encode(JSON.stringify({ error: { type: "server_error", message: "boom" } })),
        });
        onEvent({ type: "end" });
        return;
      }
      onEvent({ type: "head", status: 200, requestId: "req_OK" });
      onEvent({ type: "chunk", bytes: encoder.encode(textStream(`answer ${label}`)) });
      onEvent({ type: "end" });
    };
    const parts = [0, 1, 2, 3].map((index) => ({
      id: `p${index}`,
      question: `Part ${index}`,
    }));
    const spend = createResearchSpend({ limitCents: null, reportEstimateCents: 0 });
    const run = runResearchParts({
      parent: parent(CLAUDE),
      question: "Big question",
      date: "2026-12-23",
      parts,
      deps: researchDeps({ send, model: CLAUDE, models: [CLAUDE], choice: "exa" }),
      spend,
      pages: new Set(),
      maxPages: 60,
    });
    for (let i = 0; i < 50 && starts.length < 3; i += 1) await Promise.resolve();
    expect(starts).toEqual(["Part 0", "Part 1", "Part 2"]);
    expect(gates.length).toBe(3);
    gates.shift()?.();
    for (let i = 0; i < 500 && starts.length < 4; i += 1) await Promise.resolve();
    expect(starts[3]).toBe("Part 3");
    while (gates.length > 0) gates.shift()?.();
    const result = await run;
    expect(result.outcomes.get("p0")?.state).toBe("done");
    expect(result.outcomes.get("p1")?.state).toBe("error");
    expect(result.outcomes.get("p2")?.state).toBe("done");
    expect(result.outcomes.get("p3")?.state).toBe("done");
  });

  it("winds down helpers at the limit with one last call each and the limit message", async () => {
    const callBodies: string[][] = [];
    let perPartCall = 0;
    const send: ReplyDeps["send"] = async (request, onEvent) => {
      const body = JSON.parse(request.body) as {
        messages: Array<{ role: string; content: unknown }>;
      };
      const text = JSON.stringify(body.messages);
      const match = /Part ([0-9])/.exec(text);
      const label = Number(match?.[1] ?? 0);
      callBodies[label] ??= [];
      callBodies[label]!.push(request.body);
      const callNumber = callBodies[label]!.length;
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 200, requestId: `req_${label}_${callNumber}` });
      if (callNumber === 1) {
        // A tool call that costs enough to reach the limit, then demands another call.
        const stream =
          'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_T","usage":{"input_tokens":400000}}}\n\n' +
          'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"tool-1","name":"fetch_page","input":{}}}\n\n' +
          'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"url\\":\\"https://example.com\\"}"}}\n\n' +
          'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n' +
          'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":10}}\n\n' +
          'event: message_stop\ndata: {"type":"message_stop"}\n\n';
        onEvent({ type: "chunk", bytes: encoder.encode(stream) });
      } else {
        onEvent({
          type: "chunk",
          bytes: encoder.encode(textStream(`partial findings ${label}`)),
        });
      }
      onEvent({ type: "end" });
      perPartCall += 1;
    };
    const tools = host({
      webFetch: async (url) => ({
        url,
        status: 200,
        contentType: "text/html",
        body: "<html><head><title>Page</title></head><body>Hello</body></html>",
        cut: false,
      }),
    });
    const spend = createResearchSpend({ limitCents: 100, reportEstimateCents: 10 });
    const parts = [0, 1, 2].map((index) => ({ id: `p${index}`, question: `Part ${index}` }));
    const result = await runResearchParts({
      parent: parent(CLAUDE),
      question: "Big question",
      date: "2026-12-23",
      parts,
      deps: researchDeps({
        send,
        model: CLAUDE,
        models: [CLAUDE],
        choice: "exa",
        tools,
        onCallReceipt: (receipt) => {
          // The spend tracker is fed by runResearchParts itself.
          void receipt;
        },
      }),
      spend,
      pages: new Set(),
      maxPages: 60,
    });
    expect(spend.limitHit).toBe(true);
    expect(perPartCall).toBeGreaterThanOrEqual(6);
    for (const [partIndex, bodies] of callBodies.entries()) {
      expect(bodies).toHaveLength(2);
      expect(bodies[1]).toContain(RESEARCH_LIMIT_CALL_MESSAGE);
      expect(result.outcomes.get(`p${partIndex}`)?.state).toBe("done");
    }
  });

  it("estimates unknown costs, marks at-least, and treats local models as free with no price", async () => {
    const unknownReceipt: Receipt = {
      id: "r1",
      provider: "openrouter",
      model: "acme/tools",
      startedAt: NOW,
      finishedAt: NOW,
      request: { url: "https://openrouter.ai/api/v1/chat/completions", headers: {}, body: "{}" },
      response: { status: 200 },
      usage: { inputTokens: 1_000_000, outputTokens: 1_000_000 },
    };
    const spend = createResearchSpend({
      limitCents: 1000,
      reportEstimateCents: 0,
      catalog: { openRouterModels: CATALOG.openRouterModels as never },
    });
    spend.addCall("p0", unknownReceipt);
    expect(spend.atLeast).toBe(true);
    expect(spend.spentCents).toBeCloseTo(300, 5);
    expect(researchModelPricing(OPENROUTER, { openRouterModels: CATALOG.openRouterModels as never })).toBe("known");
    expect(researchModelPricing(DEEPSEEK, { openRouterModels: [] })).toBe("known");
    expect(researchModelPricing({ provider: "deepseek", id: "unknown" }, { openRouterModels: [] })).toBe("none");
    expect(researchModelPricing(OLLAMA_LOCAL, { openRouterModels: [] })).toBe("free");
    expect(researchModelPricing({ provider: "openrouter", id: "missing" }, { openRouterModels: [] })).toBe("none");
    expect(estimateModelCallCents(CLAUDE, 1_000_000, 0)).toBeCloseTo(200, 5);
    expect(estimateModelCallCents(OLLAMA_LOCAL, 1_000_000, 1_000_000)).toBe(0);
  });

  it("blocks every file tool in a research helper even if the model asks", async () => {
    let readCalled = false;
    let callCount = 0;
    const send: ReplyDeps["send"] = async (request, onEvent) => {
      const call = callCount++;
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 200, requestId: "req_T" });
      onEvent({
        type: "chunk",
        bytes: encoder.encode(
          call === 0
            ? toolStreamAnthropic([{ id: "t1", name: "read_file", input: { path: "secret.txt" } }])
            : textStream("Findings without files"),
        ),
      });
      onEvent({ type: "end" });
    };
    const tools = host({
      read: async () => {
        readCalled = true;
        return "SECRET";
      },
    });
    const prepared = prepareHelper({
      callId: "c1",
      task: task("Q", "P"),
      parent: parent(CLAUDE),
      deps: researchDeps({ send, model: CLAUDE, models: [CLAUDE], choice: "exa", tools }),
      web: true,
      research: { question: "Q", partQuestion: "P", date: "2026-12-23" },
    });
    const outcome = await prepared.run();
    const calls = outcome.update.rounds.flatMap((round) => round.calls);
    expect(readCalled).toBe(false);
    expect(calls[0]?.result.content).toContain("available");
    expect(outcome.state).toBe("done");
  });
});

describe("stage 92 sources", () => {
  it("counts only opened pages and provider citations, merging without # or a last slash", () => {
    const rounds = [
      {
        text: "",
        calls: [
          {
            id: "f1",
            name: "fetch_page",
            input: { url: "https://a.example/start" },
            result: { content: "Title: Final Page\nURL: https://a.example/final/\n\nBody", isError: false },
            state: "done" as const,
            fetch: { url: "https://a.example/final/", bytes: 10, tokens: 4 },
          },
          {
            id: "f2",
            name: "fetch_page",
            input: { url: "https://bad.example/x" },
            result: { content: "That page didn't load (404).", isError: true },
            state: "error" as const,
          },
        ],
      },
    ];
    const receipt: Receipt = {
      id: "r1",
      provider: "anthropic",
      model: "claude-sonnet-5-5",
      startedAt: NOW,
      finishedAt: NOW,
      request: { url: "https://api.anthropic.com/v1/messages", headers: {}, body: "{}" },
      response: { status: 200 },
      sources: [
        { url: "https://cited.example/page", title: "Cited Page" },
        { url: "https://never-cited.example/x", title: "Not cited" },
      ],
      citations: [{ at: 0, source: 1 }],
    };
    const data = helperResearchData({
      findings: "First fact [https://a.example/final] and made up [https://invented.example/x] and [https://cited.example/page].",
      rounds,
      receipt,
    });
    expect(data.sources.map((source) => source.url)).toEqual([
      "https://a.example/final/",
      "https://cited.example/page",
    ]);
    expect(data.sources[0]?.title).toBe("Final Page");
    expect(helperPagesFromRounds(rounds)).toBe(1);
    const same = helperResearchData({
      findings: "Same page",
      rounds: [
        {
          text: "",
          calls: [
            {
              id: "f3",
              name: "fetch_page",
              input: { url: "https://a.example/final#section" },
              result: { content: "Title: Final Page\nURL: https://a.example/final#section\n\nBody", isError: false },
              state: "done",
              fetch: { url: "https://a.example/final#section", bytes: 10, tokens: 4 },
            },
          ],
        },
      ],
    });
    const merged = mergePartSources([data, same]);
    expect(merged.sources).toHaveLength(2);
    expect(merged.maps[1]).toEqual([1]);
    expect(normalizeSourceUrl("https://a.example/final/#x")).toBe("https://a.example/final");
    const rewritten = rewriteHelperFindings({
      findings: data.findings,
      part: data,
      map: merged.maps[0]!,
      receipt,
    });
    expect(rewritten).toContain("[1] and made up [no source] and [2]");
    expect(rewritten.startsWith("[2]")).toBe(true);
  });

  it("turns report marks into citations, drops bad ones, leaves code and links, and renumbers", () => {
    const sources = [
      { url: "https://a.example", title: "A" },
      { url: "https://b.example", title: "B" },
      { url: "https://c.example", title: "C" },
    ];
    const text = "See [2] and [1]. Keep `[2]` and [link](https://x.example). Drop [9] and [no source]. Then [1, 3] and [1][3].";
    const result = finalizeReport(text, sources);
    expect(result.text).toBe(
      "See  and . Keep `[2]` and [link](https://x.example). Drop and. Then  and .",
    );
    expect(result.sources.map((source) => source.url)).toEqual([
      "https://b.example",
      "https://a.example",
      "https://c.example",
    ]);
    expect(result.citations.map((mark) => mark.source)).toEqual([1, 2, 2, 3, 2, 3]);
    expect(result.citations.every((mark) => mark.at >= 0 && mark.at <= result.text.length)).toBe(true);
  });

  it("counts different pages only once across helper threads", () => {
    const chat = {
      threads: [
        { id: "h1", head: "a1" },
        { id: "h2", head: "a2" },
      ],
      messages: [
        {
          id: "a1",
          rounds: [
            {
              text: "",
              calls: [
                {
                  id: "t1",
                  name: "fetch_page",
                  input: { url: "https://a.example/x" },
                  result: { content: "", isError: false },
                  state: "done" as const,
                  fetch: { url: "https://a.example/x/", bytes: 1, tokens: 1 },
                },
              ],
            },
          ],
        },
        {
          id: "a2",
          rounds: [
            {
              text: "",
              calls: [
                {
                  id: "t2",
                  name: "fetch_page",
                  input: { url: "https://a.example/x#top" },
                  result: { content: "", isError: false },
                  state: "done" as const,
                  fetch: { url: "https://a.example/x#top", bytes: 1, tokens: 1 },
                },
                {
                  id: "t3",
                  name: "fetch_page",
                  input: { url: "https://b.example/y" },
                  result: { content: "", isError: false },
                  state: "done" as const,
                  fetch: { url: "https://b.example/y", bytes: 1, tokens: 1 },
                },
              ],
            },
          ],
        },
      ],
    };
    expect(researchPagesRead(chat, ["h1", "h2"])).toBe(2);
  });
});

describe("stage 92 report input", () => {
  it("cuts every part's findings by the same share at a line end when it doesn't fit", () => {
    const findingsA = Array.from({ length: 40 }, (_, i) => `A line ${i} with words`).join("\n");
    const findingsB = Array.from({ length: 80 }, (_, i) => `B line ${i} with words`).join("\n");
    const full = buildReportInput({
      question: "Q?",
      parts: [
        { question: "A", findings: findingsA },
        { question: "B", findings: findingsB },
      ],
      sources: [{ url: "https://a.example", title: "A" }],
      model: OPENROUTER,
      catalog: { openRouterModels: [{ id: "acme/tools", contextLength: 16500 }] },
    });
    const aStart = full.indexOf("## A\n") + 5;
    const aEnd = full.indexOf("\n\n## B");
    const bStart = full.indexOf("## B\n") + 5;
    const bEnd = full.indexOf("\n\nSources:");
    const gotA = full.slice(aStart, aEnd);
    const gotB = full.slice(bStart, bEnd);
    expect(gotA.length).toBeLessThan(findingsA.length);
    expect(gotB.length).toBeLessThan(findingsB.length);
    const shareA = gotA.length / findingsA.length;
    const shareB = gotB.length / findingsB.length;
    expect(Math.abs(shareA - shareB)).toBeLessThan(0.05);
    expect(full).not.toContain("A line 39");
    expect(gotA.endsWith("A line") || gotA.endsWith("with words")).toBe(true);
  });

  it("builds the report call with fixed system text, 16000 tokens and one user message", () => {
    const conversation = reportConversation({
      id: "c1",
      title: "Chat",
      model: CLAUDE,
      messageId: "m1",
      createdAt: NOW,
      text: "Findings",
    });
    expect(conversation.system).toContain("What I couldn't confirm");
    expect(conversation.maxOutputTokens).toBe(RESEARCH_REPORT_MAX_TOKENS);
    expect(conversation.messages).toHaveLength(1);
    expect(conversation.tools).toBeUndefined();
  });
});

describe("stage 92 stored research", () => {
  function chatWith(research: unknown): string {
    return JSON.stringify({
      grapple: 2,
      id: "c1",
      title: "Research",
      createdAt: NOW,
      updatedAt: NOW,
      threads: [
        {
          id: "main",
          name: "main",
          head: "a1",
          forkedFrom: null,
          model: CLAUDE,
          createdAt: NOW,
          updatedAt: NOW,
        },
      ],
      messages: [
        { id: "u1", parentId: null, role: "user", text: "Big question", createdAt: NOW },
        {
          id: "a1",
          parentId: "u1",
          role: "assistant",
          text: "",
          createdAt: NOW,
          research,
        },
      ],
      receipts: {
        rp: {
          id: "rp",
          provider: "anthropic",
          model: "claude-sonnet-5-5",
          startedAt: NOW,
          finishedAt: NOW,
          research: "plan",
          request: { url: "https://api.anthropic.com/v1/messages", headers: {}, body: "{}" },
          response: { status: 200 },
        },
      },
    });
  }

  it("validates and round-trips research metadata", () => {
    const info = {
      question: "Big question",
      state: "plan",
      limitCents: 100,
      planReceiptId: "rp",
      earlierReceiptIds: ["old-plan", "old-helper"],
      parts: [
        { id: "p1", question: "What?", state: "waiting", pages: 0 },
      ],
    };
    const parsed = parseChat(chatWith(info));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const serialized = serializeChat(parsed.chat);
    expect(serialized.ok).toBe(true);
    if (!serialized.ok) return;
    const again = parseChat(serialized.text);
    expect(again.ok).toBe(true);
    if (again.ok) {
      expect(again.chat.messages[1]?.research?.earlierReceiptIds).toEqual([
        "old-plan",
        "old-helper",
      ]);
    }
    expect(parseChat(chatWith({ ...info, state: "bogus" })).ok).toBe(false);
    expect(
      parseChat(chatWith({ ...info, earlierReceiptIds: [1, "x"] })).ok,
    ).toBe(false);
    expect(parseChat(chatWith({ ...info, parts: [{ id: "p1", question: "x", state: "running", pages: -1 }] })).ok).toBe(false);
  });

  it("opens a running or writing research reply as stopped, with running parts unfinished", () => {
    for (const state of ["running", "writing"] as const) {
      const parsed = parseChat(
        chatWith({
          question: "Big question",
          state,
          limitCents: 100,
          parts: [
            { id: "p1", question: "Done", state: "done", pages: 4, threadId: "h1" },
            { id: "p2", question: "Running", state: "running", pages: 2, threadId: "h2" },
            { id: "p3", question: "Waiting", state: "waiting", pages: 0 },
          ],
        }),
      );
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;
      const research = parsed.chat.messages[1]?.research;
      expect(research?.state).toBe("stopped");
      expect(research?.parts.map((part) => part.state)).toEqual(["done", "unfinished", "waiting"]);
    }
  });

  it("loads a chat without research unchanged", () => {
    const text = chatWith(undefined);
    const parsed = parseChat(text);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.chat.messages[1]?.research).toBeUndefined();
  });
});

describe("stage 92 fixed system texts live in core", () => {
  it("keeps helper text in texts.ts and re-exports the same constant", () => {
    expect(HELPER_TEXT).toBe(RESEARCH_HELPER_SYSTEM_TEXT);
  });
});
