import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { composerFit } from "./composer-fit";
import { ICONS_V2 } from "./pixels/icons-v2";
import {
  DELEGATE_BASE_DESCRIPTION,
  DELEGATE_NO_WEB_DESCRIPTION,
  delegateDefinition,
} from "./tools/definitions";
import { buildOpenRouterRequest } from "./providers/openrouter";
import { createReplySession } from "./reply-session";
import { runReply } from "./run-reply";
import type { ReplyDeps } from "./run-reply";
import type { SendEvent, SendRequest } from "./providers/send-events";
import type { StreamEvent } from "./providers/anthropic-stream";
import { costFor } from "./cost";
import type { Conversation, Message, ModelRef, Receipt } from "./types";
import type { ToolHost } from "./tools/execute";

const NOW = "2026-12-17T10:00:00.000Z";
const encoder = new TextEncoder();
const OPUS: ModelRef = { provider: "anthropic", id: "claude-opus-5-5" };

function user(text: string): Message {
  return { id: "u1", role: "user", text, createdAt: NOW };
}

function host(): ToolHost {
  return {
    project: "",
    list: async () => [],
    read: async () => "",
    write: async () => {},
    trash: async () => "trash",
    undoPut: async () => {},
    undoGet: async () => "",
    permission: async () => "allow",
  };
}

function textStream(text: string): string {
  return [
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_TEST","usage":{"input_tokens":10}}}\n\n',
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
    text.length === 0
      ? ""
      : `event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":${JSON.stringify(text)}}}\n\n`,
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":3}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ].join("");
}

function toolStream(id: string, name: string, input: unknown): string {
  return [
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_TEST","usage":{"input_tokens":10}}}\n\n',
    `event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":${JSON.stringify(id)},"name":${JSON.stringify(name)},"input":{}}}\n\n`,
    `event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":${JSON.stringify(JSON.stringify(input))}}}\n\n`,
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":4}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ].join("");
}

function okEvents(request: SendRequest, stream: string): SendEvent[] {
  return [
    { type: "request", url: request.url, headers: request.headers, body: request.body },
    { type: "head", status: 200, requestId: "req_TEST" },
    { type: "chunk", bytes: encoder.encode(stream) },
    { type: "end" },
  ];
}

function replyDeps(send: ReplyDeps["send"]): ReplyDeps {
  let next = 0;
  return {
    now: () => NOW,
    sleep: async () => {},
    newId: () => `id-${++next}`,
    send,
    tools: host(),
  };
}

async function drain(generator: AsyncGenerator<StreamEvent, Receipt, void>): Promise<Receipt> {
  for (;;) {
    const next = await generator.next();
    if (next.done) return next.value;
  }
}

function requestTools(body: string): Array<Record<string, unknown>> {
  const parsed = JSON.parse(body) as { tools?: Array<Record<string, unknown>> };
  return parsed.tools ?? [];
}

function toolNames(body: string): string[] {
  return requestTools(body).map((tool) => {
    if (typeof tool.name === "string") return tool.name;
    const fn = tool.function as { name?: unknown } | undefined;
    return typeof fn?.name === "string" ? fn.name : "";
  });
}

function delegateTool(body: string): Record<string, unknown> | undefined {
  return requestTools(body).find((tool) => {
    if (tool.name === "delegate") return true;
    const fn = tool.function as { name?: unknown } | undefined;
    return fn?.name === "delegate";
  });
}

function delegateDescription(body: string): string | undefined {
  const tool = delegateTool(body);
  if (tool === undefined) return undefined;
  if (typeof tool.description === "string") return tool.description;
  const fn = tool.function as { description?: unknown } | undefined;
  return typeof fn?.description === "string" ? fn.description : undefined;
}

function mainConversation(tools: Conversation["tools"]): Conversation {
  return {
    id: "c1",
    title: "Chat",
    model: OPUS,
    tools,
    messages: [user("Do research")],
  };
}

async function delegateRun(input: Record<string, unknown>, tools: Conversation["tools"]): Promise<{
  mainBody: string;
  helperBodies: string[];
}> {
  let mainCalls = 0;
  const helperBodies: string[] = [];
  let mainBody = "";
  const send: ReplyDeps["send"] = async (request, onEvent) => {
    mainCalls += 1;
    if (mainCalls === 1) {
      mainBody = request.body;
      for (const event of okEvents(request, toolStream("d1", "delegate", input))) onEvent(event);
      return;
    }
    if (mainCalls === 2) {
      helperBodies.push(request.body);
      for (const event of okEvents(request, textStream("Helper answer."))) onEvent(event);
      return;
    }
    for (const event of okEvents(request, textStream("Main done."))) onEvent(event);
  };
  await drain(
    runReply(mainConversation(tools), {
      ...replyDeps(send),
      helpers: { on: true, models: [], catalog: {} },
    }),
  );
  return { mainBody, helperBodies };
}

function openRouterReceipt(engine: string | null, searches = 3): Receipt {
  const body =
    engine === null
      ? JSON.stringify({ model: "deepseek/deepseek-v4", messages: [] })
      : JSON.stringify({
          model: "deepseek/deepseek-v4",
          tools: [
            {
              type: "openrouter:web_search",
              parameters: { engine, max_results: 5 },
            },
          ],
          messages: [],
        });
  return {
    id: "r1",
    provider: "openrouter",
    model: "deepseek/deepseek-v4",
    startedAt: NOW,
    request: { url: "https://openrouter.ai/api/v1/chat/completions", headers: {}, body },
    response: { status: 200, stopReason: "end_turn" },
    usage: { inputTokens: 100, outputTokens: 20, webSearchRequests: searches },
    cost: { actualCents: 1.23, priceFileDate: "openrouter" },
  };
}

describe("stage 56 Part A: composerFit", () => {
  const widths = [400, 300, 200, 100, 50];

  it("picks level 0 when everything fits", () => {
    expect(composerFit(1000, widths)).toBe(0);
    expect(composerFit(400, widths)).toBe(0);
  });

  it("picks each level in turn as the available width shrinks", () => {
    expect(composerFit(399, widths)).toBe(1);
    expect(composerFit(299, widths)).toBe(2);
    expect(composerFit(199, widths)).toBe(3);
    expect(composerFit(99, widths)).toBe(4);
  });

  it("picks 5 when nothing fits", () => {
    expect(composerFit(49, widths)).toBe(5);
    expect(composerFit(0, widths)).toBe(5);
  });

  it("counts non-finite widths as not fitting", () => {
    expect(composerFit(1000, [Number.NaN, 100, Infinity, 50])).toBe(1);
    expect(composerFit(1000, [Number.NaN, Number.POSITIVE_INFINITY])).toBe(5);
    expect(composerFit(1000, [100])).toBe(0);
  });

  it("works with empty and short arrays", () => {
    expect(composerFit(1000, [])).toBe(5);
    expect(composerFit(150, [400, 100])).toBe(1);
    expect(composerFit(50, [400, 100])).toBe(5);
  });
});

describe("stage 56 Part A: the stop icon", () => {
  it("matches stop-16.json", () => {
    const stop = JSON.parse(
      readFileSync(`${process.cwd()}/docs/prototypes/readout/stop-16.json`, "utf8"),
    ) as { grid: string[] };
    expect(ICONS_V2["stop-16"]).toEqual(stop.grid);
  });
});

describe("stage 56 Part D: delegate descriptions and schema", () => {
  const webDescription =
    "Hand a self-contained task to a helper that starts with no memory of this chat. It can list, read and search files in this folder and search the web if you set web to true, but it can't change anything. Only its final message comes back to you. Use it for research you can split into separate parts, up to 4 helpers per reply. Write the task so it stands alone.";
  const noWebDescription =
    "Hand a self-contained task to a helper that starts with no memory of this chat. It can list, read and search files in this folder, but it can't change anything. Only its final message comes back to you. Use it for research you can split into separate parts, up to 4 helpers per reply. Write the task so it stands alone.";

  it("writes both exact description texts", () => {
    expect(DELEGATE_BASE_DESCRIPTION).toBe(webDescription);
    expect(DELEGATE_NO_WEB_DESCRIPTION).toBe(noWebDescription);
    expect(delegateDefinition([], true).description).toBe(webDescription);
    expect(delegateDefinition([], false).description).toBe(noWebDescription);
    expect(delegateDefinition([]).description).toBe(noWebDescription);
  });

  it("adds the web property only when web can search", () => {
    expect(delegateDefinition([], true).input_schema).toEqual({
      type: "object",
      properties: {
        task: {
          type: "string",
          description: "The self-contained task for the helper.",
        },
        model: {
          type: "string",
          description: "A helper model id from the list, if you want a particular one.",
        },
        web: {
          type: "boolean",
          description:
            "Set to true only if the task needs to search the web. Each search costs money.",
        },
      },
      required: ["task"],
    });
    expect(delegateDefinition([], false).input_schema).toEqual({
      type: "object",
      properties: {
        task: {
          type: "string",
          description: "The self-contained task for the helper.",
        },
        model: {
          type: "string",
          description: "A helper model id from the list, if you want a particular one.",
        },
      },
      required: ["task"],
    });
  });

  it("with web off, the main delegate schema has no web property and uses the no-web text", async () => {
    const { mainBody } = await delegateRun({ task: "No web task" }, { files: true, web: false });
    expect(delegateDescription(mainBody)).toBe(noWebDescription);
    const schema = delegateTool(mainBody)?.input_schema as { properties: Record<string, unknown> };
    expect(Object.keys(schema.properties)).toEqual(["task", "model"]);
  });

  it("with web on, offers the web property and gives a helper the search tool only for web: true", async () => {
    const asking = await delegateRun({ task: "Web task", web: true }, { files: true, web: true });
    expect(delegateDescription(asking.mainBody)).toBe(webDescription);
    const schema = delegateTool(asking.mainBody)?.input_schema as {
      properties: Record<string, unknown>;
    };
    expect(Object.keys(schema.properties)).toEqual(["task", "model", "web"]);
    expect(asking.helperBodies).toHaveLength(1);
    expect(toolNames(asking.helperBodies[0] ?? "")).toContain("web_search");

    const missing = await delegateRun({ task: "No ask" }, { files: true, web: true });
    expect(toolNames(missing.helperBodies[0] ?? "")).not.toContain("web_search");

    const wrongType = await delegateRun({ task: "Wrong ask", web: "yes" }, { files: true, web: true });
    expect(toolNames(wrongType.helperBodies[0] ?? "")).not.toContain("web_search");
  });

  it("with the chat's Web off, web: true still gives no search tool", async () => {
    const run = await delegateRun({ task: "Web ask", web: true }, { files: true, web: false });
    expect(toolNames(run.helperBodies[0] ?? "")).not.toContain("web_search");
  });
});

describe("stage 56 Part E: search engine request bodies", () => {
  const base = (engine: "exa" | "parallel" | "perplexity" | "firecrawl"): string => {
    const parameters =
      engine === "parallel"
        ? { engine, max_results: 5, mode: "fast" }
        : { engine, max_results: 5 };
    return JSON.stringify({
      model: "deepseek/deepseek-v4",
      tools: [{ type: "openrouter:web_search", parameters }],
      messages: [{ role: "user", content: "Hi" }],
      stream: true,
      max_completion_tokens: 16384,
    });
  };

  for (const engine of ["exa", "parallel", "perplexity", "firecrawl"] as const) {
    it(`builds the exact ${engine} body`, () => {
      const built = buildOpenRouterRequest({
        model: "deepseek/deepseek-v4",
        messages: [user("Hi")],
        webSearch: true,
        searchEngine: engine,
      });
      if (!built.ok) throw new Error(built.error.message);
      expect(built.request.body).toBe(base(engine));
    });
  }

  it("keeps Exa's bytes equal to the default and today's shape", () => {
    const implicit = buildOpenRouterRequest({
      model: "deepseek/deepseek-v4",
      messages: [user("Hi")],
      webSearch: true,
    });
    const explicit = buildOpenRouterRequest({
      model: "deepseek/deepseek-v4",
      messages: [user("Hi")],
      webSearch: true,
      searchEngine: "exa",
    });
    if (!implicit.ok || !explicit.ok) throw new Error("build failed");
    expect(implicit.request.body).toBe(base("exa"));
    expect(explicit.request.body).toBe(base("exa"));
  });
});

describe("stage 56 Part E: search pricing from the receipt", () => {
  it("uses the engine recorded in the request bytes", () => {
    const parallel = costFor(openRouterReceipt("parallel"));
    expect(parallel.kind).toBe("known");
    if (parallel.kind === "known") {
      expect(parallel.webSearch).toEqual({ count: 3, unitUsd: 0.001, cents: 0.3 });
    }
    const perplexity = costFor(openRouterReceipt("perplexity"));
    expect(perplexity.kind).toBe("known");
    if (perplexity.kind === "known") {
      expect(perplexity.webSearch).toEqual({ count: 3, unitUsd: 0.005, cents: 1.5 });
    }
  });

  it("marks Firecrawl's value as from the per-search price only", () => {
    const firecrawl = costFor(openRouterReceipt("firecrawl"));
    expect(firecrawl.kind).toBe("known");
    if (firecrawl.kind === "known") {
      expect(firecrawl.webSearch).toEqual({
        count: 3,
        unitUsd: 0.005,
        cents: 1.5,
        perResultUsd: 0.0125,
        from: true,
      });
      expect(firecrawl.cents).toBe(1.23);
    }
  });

  it("reads a receipt with no engine as Exa", () => {
    const none = costFor(openRouterReceipt(null));
    expect(none.kind).toBe("known");
    if (none.kind === "known") {
      expect(none.webSearch).toEqual({ count: 3, unitUsd: 0.007, cents: 2.1 });
    }
  });
});

// Keep helper imports referenced.
void createReplySession;
