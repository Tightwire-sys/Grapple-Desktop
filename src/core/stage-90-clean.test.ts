import { describe, expect, it } from "vitest";
import {
  cleaningQualifies,
  cleanResultText,
  cleanText,
  showEscapes,
} from "./clean";
import { mcpResultToToolResult } from "./mcp";
import { parseResult } from "./tools/envelope";
import { estimateTokens } from "./memory";
import { executeFetchPageTool } from "./tools/execute";
import type { ToolHost } from "./tools/execute";
import { runReply } from "./run-reply";
import type { ReplyDeps } from "./run-reply";
import type { Conversation, Message, Receipt, ToolRound } from "./types";
import type { StreamEvent } from "./providers/anthropic-stream";
import type { SendEvent, SendRequest } from "./providers/send-events";

const NOW = "2026-12-01T10:00:00.000Z";
const encoder = new TextEncoder();

function toolStream(name: string, input: unknown): string {
  const json = JSON.stringify(input);
  return [
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","usage":{"input_tokens":10}}}\n\n',
    `event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_1","name":${JSON.stringify(name)},"input":{}}}\n\n`,
    `event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":${JSON.stringify(json)}}}\n\n`,
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":4}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ].join("");
}

function textStream(text: string): string {
  return [
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_2","usage":{"input_tokens":10}}}\n\n',
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
    `event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":${JSON.stringify(text)}}}\n\n`,
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":2}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ].join("");
}

function msg(id: string, role: "user" | "assistant", text: string): Message {
  return { id, role, text, createdAt: NOW };
}

function baseHost(overrides: Partial<ToolHost> = {}): ToolHost {
  return {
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

describe("stage 90: cleaning rules", () => {
  it("removes terminal escapes and controls, keeping visible link text and tabs/newlines", () => {
    const input =
      "\u001b[36mblue\u001b[0m\tx\n\u001b]0;window title\u0007text\u001b]8;;https://example.com\u001b\\link\u001b]8;;\u001b\\\u0007\u0008";
    expect(cleanText(input, { keepTwoSpaces: true })).toBe("blue\tx\ntextlink");
  });

  it("normalizes CRLF and keeps the last non-empty carriage-return part", () => {
    expect(cleanText("a\r\nb\r\nc")).toBe("a\nb\nc");
    expect(cleanText("10%\r20%\r30%\r\nnext")).toBe("30%\nnext");
  });

  it("minifies one JSON object or array without changing numbers, repeated keys or escaped quotes", () => {
    const input = `  {
      "big": 123456789012345678901234567890,
      "again": 1,
      "again": 2,
      "quote": "a \\"quoted\\" value"
    }  `;
    expect(cleanText(input)).toBe(
      '{"big":123456789012345678901234567890,"again":1,"again":2,"quote":"a \\"quoted\\" value"}',
    );
    expect(cleanText('[ 1, 2, {"a": "b c"} ]')).toBe('[1,2,{"a":"b c"}]');
    expect(cleanText('{"a": 1} trailing')).toBe('{"a": 1} trailing');
  });

  it("removes spaces at line ends but keeps two on web pages", () => {
    expect(cleanText("a   \nb\t\t")).toBe("a\nb");
    expect(cleanText("a  \nb   \nc ", { keepTwoSpaces: true })).toBe("a  \nb  \nc");
  });

  it("turns three or more blank lines into one", () => {
    expect(cleanText("a\n\n\n\nb")).toBe("a\n\nb");
    expect(cleanText("a\n\nb")).toBe("a\n\nb");
  });

  it("folds four or more identical lines with a marker", () => {
    const repeated = Array.from({ length: 5 }, () => "same line").join("\n");
    expect(cleanText(repeated)).toBe("same line\n[the line above came 4 more times]");
    expect(cleanText("same\nsame\nsame")).toBe("same\nsame\nsame");
  });

  it("folds only progress lines with a drawn bar and non-decreasing percentages", () => {
    const progress = [
      "[=>        ]  12%",
      "[===>      ]  31%",
      "[=====>    ]  58%",
      "[=======>  ]  84%",
      "[==========] 100%",
    ].join("\n");
    expect(cleanText(progress)).toBe("[progress: 5 updates, last one 100%]");

    const percentages = ["12%", "31%", "58%", "84%", "100%"].join("\n");
    expect(cleanText(percentages)).toBe(percentages);

    const blocks = "██████░░░░ 10%\n████████░░ 20%\n██████████ 30%";
    expect(cleanText(blocks)).toBe("[progress: 3 updates, last one 30%]");

    const decreasing = "[=>] 50%\n[==>] 40%\n[===>] 30%";
    expect(cleanText(decreasing)).toBe(decreasing);
  });

  it("cleans the preview's example to exactly its sent text", () => {
    const raw =
      "\u001b[36mBuilding site\u001b[0m\n" +
      "[=>        ]  12%\n[===>      ]  31%\n[=====>    ]  58%\n[=======>  ]  84%\n[==========] 100%\n" +
      "\u001b[33mwarn\u001b[0m: image is missing alt text (home/hero.png)\n".repeat(213) +
      "Built 148 pages in 41 s\n\u001b[31merror\u001b[0m: 1 broken link in /pricing: /plans-old";
    const sent = [
      "Building site",
      "[progress: 5 updates, last one 100%]",
      "warn: image is missing alt text (home/hero.png)",
      "[the line above came 212 more times]",
      "Built 148 pages in 41 s",
      "error: 1 broken link in /pricing: /plans-old",
    ].join("\n");
    expect(cleanText(raw)).toBe(sent);
    expect(cleanText(sent)).toBe(sent);
  });

  it("leaves other scripts and emoji alone and is idempotent", () => {
    const text = "中文한국어日本語 привет 😀👩‍💻\n\u001b[32mgreen\u001b[0m";
    const once = cleanText(text);
    expect(once).toContain("中文한국어日本語 привет 😀👩‍💻");
    expect(cleanText(once)).toBe(once);
  });

  it("keeps the original and stores nothing when cleaning saves too little", () => {
    const text = "\u001b[32mhi\u001b[0m";
    expect(cleaningQualifies(text, cleanText(text))).toBe(false);
    const result = cleanResultText(text, "mcp");
    expect(result.content).toBe(text);
    expect(result.cleaned).toBeUndefined();
  });

  it("stores at most 100,000 characters of the original, sets cut, and counts the whole original", () => {
    const line = "\u001b[36mnoisy line with terminal color\u001b[0m\n";
    const original = line.repeat(4000);
    expect(original.length).toBeGreaterThan(100_000);
    const cleaned = cleanResultText(original, "mcp");
    expect(cleaned.cleaned).toBeDefined();
    expect(cleaned.cleaned?.original.length).toBe(100_000);
    expect(cleaned.cleaned?.cut).toBe(true);
    expect(cleaned.cleaned?.originalTokens).toBe(estimateTokens(original));
    expect(cleaned.cleaned?.sentTokens).toBe(estimateTokens(cleaned.content));
    expect(showEscapes("\u001b[36m")).toBe("\\e[36m");
  });
});

describe("stage 90: cleaning MCP results and fetch_page", () => {
  it("cleans an MCP result before the maxChars limit and keeps the original metadata", () => {
    const noise = "\u001b[31m[==] 100%\u001b[0m\n".repeat(40);
    const payload = `${noise}USEFUL END`;
    const result = mcpResultToToolResult(
      { content: [{ type: "text", text: payload }] },
      true,
      120,
    );
    expect(result.content).toContain("USEFUL END");
    expect(result.content).not.toContain("\u001b[");
    expect(result.cleaned?.original).toContain("\u001b[31m");
    expect(result.cleaned?.cut).toBeUndefined();
    expect(parseResult(result.content).status).toBe("ok");
  });

  it("cleans MCP error results too, and leaves clean results unchanged", () => {
    const error = mcpResultToToolResult(
      {
        content: [{ type: "text", text: "\u001b[31merror\u001b[0m\n".repeat(100) }],
        isError: true,
      },
      true,
    );
    expect(error.isError).toBe(true);
    expect(error.content).not.toContain("\u001b[31m");
    expect(error.cleaned).toBeDefined();

    const plain = mcpResultToToolResult(
      { content: [{ type: "text", text: "Plain result." }] },
      true,
    );
    expect(plain.content).toBe("status: ok\n---\nPlain result.");
    expect(plain.cleaned).toBeUndefined();
  });

  it("cleans fetch_page before the 8,000-token cap so more of the page fits", async () => {
    const noisy = "\u001b[32m\ufffd noisy progress line\u001b[0m\n".repeat(2500);
    const body = `${noisy}USEFUL TAIL`;
    const outcome = await executeFetchPageTool(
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
    );
    expect(outcome.result.content).toContain("USEFUL TAIL");
    expect(outcome.result.content).not.toContain("\u001b[32m");
    expect(outcome.result.cleaned).toBeDefined();
  });

  it("never cleans files or searches", async () => {
    const noisy = "\u001b[36mfile line\u001b[0m\n".repeat(100);
    let first = true;
    const seenBodies: string[] = [];
    const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
      seenBodies.push(request.body);
      const stream = first
        ? toolStream("read_file", { path: "note.txt" })
        : textStream("Done.");
      first = false;
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 200, requestId: "req_1" });
      onEvent({ type: "chunk", bytes: encoder.encode(stream) });
      onEvent({ type: "end" });
    };
    let id = 0;
    const conversation: Conversation = {
      id: "c1",
      title: "Read",
      model: { provider: "anthropic", id: "claude-sonnet-5-5" },
      tools: { files: true },
      messages: [msg("u1", "user", "Read note.txt")],
    };
    const deps: ReplyDeps = {
      now: () => NOW,
      sleep: async () => {},
      newId: () => `id-${++id}`,
      send,
      tools: baseHost({ read: async () => noisy }),
    };
    const { events } = await drain(runReply(conversation, deps));
    const round = events.find((event) => event.type === "tool_round") as
      | { rounds: ToolRound[] }
      | undefined;
    const call = round?.rounds[0]?.calls[0];
    expect(call?.result.content).toContain("\u001b[36mfile line\u001b[0m");
    expect(call?.cleaned).toBeUndefined();
    expect(seenBodies[1]).toContain("\\u001b[36mfile line");
  });

  it("sends the cleaned MCP result in the receipt body in the same reply and the next one", async () => {
    const raw =
      Array.from({ length: 40 }, (_, index) => `\u001b[36mnoise line ${index} with extra words\u001b[0m`).join("\n") +
      "\n[=] 10%\n[==] 20%\n[===] 40%\n[====] 70%\n[=====] 100%";
    const bodies: string[] = [];
    let first = true;
    const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
      bodies.push(request.body);
      const stream = first
        ? toolStream("mcp__srv__fetch", {})
        : textStream("Done.");
      first = false;
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 200, requestId: "req_1" });
      onEvent({ type: "chunk", bytes: encoder.encode(stream) });
      onEvent({ type: "end" });
    };
    let id = 0;
    const conversation: Conversation = {
      id: "c1",
      title: "MCP",
      model: { provider: "anthropic", id: "claude-sonnet-5-5" },
      tools: { files: true },
      mcp: {
        count: 1,
        servers: [{ name: "srv", tools: ["fetch"] }],
        tokens: 10,
        hash: "hash",
        definitions: [{ name: "mcp__srv__fetch", description: "f", input_schema: {} }],
        sent: [{ serverId: "s1", serverName: "srv", toolName: "fetch", modelName: "mcp__srv__fetch" }],
      } as Conversation["mcp"],
      messages: [msg("u1", "user", "Use it")],
    };
    const deps: ReplyDeps = {
      now: () => NOW,
      sleep: async () => {},
      newId: () => `id-${++id}`,
      send,
      tools: baseHost({
        mcpReady: async () => ({ ok: true, signature: "sig" }),
        mcpCall: async () => ({ ok: true, reply: { content: [{ type: "text", text: raw }] } }),
      }),
    };
    const { events, receipt } = await drain(runReply(conversation, deps));
    const rounds = events.filter((event) => event.type === "tool_round") as Array<{
      rounds: ToolRound[];
    }>;
    const round = rounds[rounds.length - 1];
    const call = round?.rounds[0]?.calls[0];
    expect(call?.cleaned).toBeDefined();
    expect(call?.result.content).not.toContain("\u001b[36m");
    expect(bodies[1]).toContain('"status: ok');
    expect(bodies[1]).not.toContain("noisy\u001b[0m");
    expect(bodies[1]).toContain("progress: 5 updates, last one 100%");
    expect(receipt.id).toBeTruthy();
  });
});
