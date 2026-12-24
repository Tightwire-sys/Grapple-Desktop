import { describe, expect, it } from "vitest";
import { asideConversation } from "./asides";
import { computeReceiptCache } from "./cache";
import { outcomeLabel } from "./errors";
import { createAnthropicStreamParser } from "./providers/anthropic-stream";
import type { StreamEvent } from "./providers/anthropic-stream";
import { createOpenAIStreamParser } from "./providers/openai-stream";
import { runReply } from "./run-reply";
import type { ReplyDeps } from "./run-reply";
import type { ToolHost } from "./tools/execute";
import type { Conversation, Message, ModelRef, Receipt, ReceiptPrefix } from "./types";

const NOW = "2026-12-23T10:00:00.000Z";
const encoder = new TextEncoder();
const OPUS: ModelRef = { provider: "anthropic", id: "claude-opus-5-5" };
const OPENAI: ModelRef = { provider: "openai", id: "gpt-6.2-sol" };

function user(text: string): Message {
  return { id: "u1", role: "user", text, createdAt: NOW };
}

function host(): ToolHost {
  return {
    project: "",
    list: async () => [],
    read: async () => "# About",
    write: async () => {},
    trash: async () => "trash",
    undoPut: async () => {},
    undoGet: async () => "",
    permission: async () => "allow",
  };
}

function event(type: string, data: unknown): string {
  return `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
}

function anthropicStart(id = "msg_TEST"): string {
  return event("message_start", {
    type: "message_start",
    message: { id, usage: { input_tokens: 10 } },
  });
}

function anthropicEnd(stopReason: string, output = 4): string {
  return (
    event("message_delta", {
      type: "message_delta",
      delta: { stop_reason: stopReason },
      usage: { output_tokens: output },
    }) + event("message_stop", { type: "message_stop" })
  );
}

function thinkingBlock(
  index: number,
  options: { thinking?: string; signature?: string } = {},
): string {
  const thinking = options.thinking ?? "Let me check.";
  const signature = options.signature ?? "sig_TEST";
  return (
    event("content_block_start", {
      type: "content_block_start",
      index,
      content_block: { type: "thinking", thinking: "", signature: "" },
    }) +
    event("content_block_delta", {
      type: "content_block_delta",
      index,
      delta: { type: "thinking_delta", thinking },
    }) +
    event("content_block_delta", {
      type: "content_block_delta",
      index,
      delta: { type: "signature_delta", signature },
    }) +
    event("content_block_stop", { type: "content_block_stop", index })
  );
}

function toolUseBlock(
  index: number,
  id: string,
  name: string,
  input: unknown,
): string {
  return (
    event("content_block_start", {
      type: "content_block_start",
      index,
      content_block: { type: "tool_use", id, name, input: {} },
    }) +
    event("content_block_delta", {
      type: "content_block_delta",
      index,
      delta: { type: "input_json_delta", partial_json: JSON.stringify(input) },
    }) +
    event("content_block_stop", { type: "content_block_stop", index })
  );
}

function textBlock(index: number, text: string): string {
  return (
    event("content_block_start", {
      type: "content_block_start",
      index,
      content_block: { type: "text", text: "" },
    }) +
    event("content_block_delta", {
      type: "content_block_delta",
      index,
      delta: { type: "text_delta", text },
    }) +
    event("content_block_stop", { type: "content_block_stop", index })
  );
}

function searchBlocks(index: number, query: string): string {
  return (
    event("content_block_start", {
      type: "content_block_start",
      index,
      content_block: { type: "server_tool_use", id: "srvtoolu_1", name: "web_search", input: {} },
    }) +
    event("content_block_delta", {
      type: "content_block_delta",
      index,
      delta: { type: "input_json_delta", partial_json: JSON.stringify({ query }) },
    }) +
    event("content_block_stop", { type: "content_block_stop", index }) +
    event("content_block_start", {
      type: "content_block_start",
      index: index + 1,
      content_block: {
        type: "web_search_tool_result",
        tool_use_id: "srvtoolu_1",
        content: [
          {
            type: "web_search_result",
            url: "https://example.test/a",
            title: "A",
            encrypted_content: "enc_TEST",
          },
        ],
      },
    }) +
    event("content_block_stop", { type: "content_block_stop", index: index + 1 })
  );
}

function finalTextStream(text = "Done."): string {
  return anthropicStart("msg_FINAL") + textBlock(0, text) + anthropicEnd("end_turn");
}

async function drainAnthropic(
  conversation: Conversation,
  streams: string[],
): Promise<{ bodies: string[]; receipt: Receipt }> {
  const bodies: string[] = [];
  let index = 0;
  let next = 0;
  const send: ReplyDeps["send"] = async (request, onEvent) => {
    const at = index++;
    bodies.push(request.body);
    onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
    onEvent({ type: "head", status: 200, requestId: `req_${at + 1}` });
    onEvent({ type: "chunk", bytes: encoder.encode(streams[at] ?? streams[streams.length - 1] ?? "") });
    onEvent({ type: "end" });
  };
  const generator = runReply(conversation, {
    now: () => NOW,
    sleep: async () => {},
    newId: () => `id-${++next}`,
    send,
    tools: host(),
  });
  let receipt: Receipt | undefined;
  for (;;) {
    const step = await generator.next();
    if (step.done) {
      receipt = step.value;
      break;
    }
  }
  return { bodies, receipt: receipt! };
}

function parsed(body: string): {
  system?: string;
  tools?: unknown[];
  messages: Array<{ role: string; content: unknown }>;
} {
  return JSON.parse(body) as {
    system?: string;
    tools?: unknown[];
    messages: Array<{ role: string; content: unknown }>;
  };
}

describe("stage 94 section 0.1: Claude thinking in a tool loop", () => {
  it("keeps the signature and replays thinking, a search and a file tool unchanged in order", async () => {
    const first =
      anthropicStart() +
      thinkingBlock(0) +
      searchBlocks(1, "grapple") +
      toolUseBlock(3, "toolu_1", "read_file", { path: "about.md" }) +
      anthropicEnd("tool_use");
    const conversation: Conversation = {
      id: "c1",
      title: "Thinking",
      model: OPUS,
      tools: { files: true, web: true },
      messages: [user("Read about.md and search")],
    };
    const { bodies, receipt } = await drainAnthropic(conversation, [first, finalTextStream()]);
    expect(bodies).toHaveLength(2);
    expect(receipt.calls).toHaveLength(2);

    const firstBody = parsed(bodies[0]!);
    const secondBody = parsed(bodies[1]!);
    expect(secondBody.system).toBe(firstBody.system);
    expect(secondBody.tools).toEqual(firstBody.tools);
    expect(secondBody.messages.slice(0, firstBody.messages.length)).toEqual(firstBody.messages);

    const assistant = secondBody.messages[firstBody.messages.length]!;
    expect(assistant.role).toBe("assistant");
    expect(assistant.content).toEqual([
      { type: "thinking", thinking: "Let me check.", signature: "sig_TEST" },
      { type: "server_tool_use", id: "srvtoolu_1", name: "web_search", input: { query: "grapple" } },
      {
        type: "web_search_tool_result",
        tool_use_id: "srvtoolu_1",
        content: [
          {
            type: "web_search_result",
            url: "https://example.test/a",
            title: "A",
            encrypted_content: "enc_TEST",
          },
        ],
      },
      { type: "tool_use", id: "toolu_1", name: "read_file", input: { path: "about.md" } },
    ]);
    const toolResult = secondBody.messages[firstBody.messages.length + 1]!;
    expect(toolResult.role).toBe("user");
    expect(toolResult.content).toEqual([
      { type: "tool_result", tool_use_id: "toolu_1", content: expect.stringContaining("status: ok") },
    ]);
  });

  it("replays thinking with a file tool when no search ran", async () => {
    const first =
      anthropicStart() +
      thinkingBlock(0, { thinking: "Read the file.", signature: "sig_FILE" }) +
      toolUseBlock(1, "toolu_2", "read_file", { path: "about.md" }) +
      anthropicEnd("tool_use");
    const conversation: Conversation = {
      id: "c1",
      title: "Thinking file",
      model: OPUS,
      tools: { files: true },
      messages: [user("Read about.md")],
    };
    const { bodies } = await drainAnthropic(conversation, [first, finalTextStream()]);
    expect(bodies).toHaveLength(2);
    const second = parsed(bodies[1]!);
    const firstBody = parsed(bodies[0]!);
    expect(second.system).toBe(firstBody.system);
    expect(second.tools).toEqual(firstBody.tools);
    expect(second.messages.slice(0, firstBody.messages.length)).toEqual(firstBody.messages);
    const assistant = second.messages[firstBody.messages.length]!;
    expect(assistant.content).toEqual([
      { type: "thinking", thinking: "Read the file.", signature: "sig_FILE" },
      { type: "tool_use", id: "toolu_2", name: "read_file", input: { path: "about.md" } },
    ]);
  });

  it("replays redacted_thinking blocks exactly", async () => {
    const first =
      anthropicStart() +
      event("content_block_start", {
        type: "content_block_start",
        index: 0,
        content_block: { type: "redacted_thinking", data: "REDACTED_TEST" },
      }) +
      event("content_block_stop", { type: "content_block_stop", index: 0 }) +
      toolUseBlock(1, "toolu_3", "read_file", { path: "about.md" }) +
      anthropicEnd("tool_use");
    const conversation: Conversation = {
      id: "c1",
      title: "Redacted",
      model: OPUS,
      tools: { files: true },
      messages: [user("Read about.md")],
    };
    const { bodies } = await drainAnthropic(conversation, [first, finalTextStream()]);
    const second = parsed(bodies[1]!);
    const firstMessages = parsed(bodies[0]!).messages;
    const assistant = second.messages[firstMessages.length]!;
    expect(assistant.content).toEqual([
      { type: "redacted_thinking", data: "REDACTED_TEST" },
      { type: "tool_use", id: "toolu_3", name: "read_file", input: { path: "about.md" } },
    ]);
  });

  it("leaves a reply with no thinking and no search as it is today", () => {
    const stream = anthropicStart() + toolUseBlock(0, "toolu_4", "read_file", { path: "about.md" }) + anthropicEnd("tool_use");
    const events = [...createAnthropicStreamParser().push(encoder.encode(stream)), ...[]];
    expect(events.some((item) => item.type === "assistant_content")).toBe(false);

    const conversation: Conversation = {
      id: "c1",
      title: "Plain",
      model: OPUS,
      tools: { files: true },
      messages: [user("Read about.md")],
    };
    return drainAnthropic(conversation, [stream, finalTextStream()]).then(({ bodies }) => {
      const second = parsed(bodies[1]!);
      const firstMessages = parsed(bodies[0]!).messages;
      const assistant = second.messages[firstMessages.length]!;
      expect(assistant.content).toEqual([
        { type: "tool_use", id: "toolu_4", name: "read_file", input: { path: "about.md" } },
      ]);
    });
  });

  it("keeps the signature in the parser's raw thinking block", () => {
    const bytes = encoder.encode(
      anthropicStart() +
        thinkingBlock(0, { thinking: "Hmm", signature: "sig_PARSER" }) +
        anthropicEnd("end_turn"),
    );
    const parser = createAnthropicStreamParser();
    const events: StreamEvent[] = [...parser.push(bytes), ...parser.end()];
    expect(events.find((item) => item.type === "assistant_content")).toEqual({
      type: "assistant_content",
      blocks: [{ type: "thinking", thinking: "Hmm", signature: "sig_PARSER" }],
    });
  });
});

describe("stage 94 section 0.2 and 0.3: OpenAI citations and searches", () => {
  function runOpenAI(bytes: string): StreamEvent[] {
    const parser = createOpenAIStreamParser();
    return [...parser.push(encoder.encode(bytes)), ...parser.end()];
  }

  it("adds each text part's start in the reply to its citation positions", () => {
    const earlier = "Earlier. ";
    const firstPart = "Let me look that up.";
    const secondPart = "😀 Sunny";
    const stream = [
      'data: {"type":"response.created","response":{"id":"r1","model":"gpt-6.2-sol"}}\n\n',
      'data: {"type":"response.output_text.delta","output_index":0,"content_index":0,"delta":"Earlier. "}\n\n',
      'data: {"type":"response.output_item.done","output_index":0,"item":{"id":"msg_0","type":"message","role":"assistant","status":"completed","content":[{"type":"output_text","text":"Earlier. ","annotations":[]}]}}\n\n',
      'data: {"type":"response.output_text.delta","output_index":1,"content_index":0,"delta":"Let me look that up."}\n\n',
      'data: {"type":"response.output_text.delta","output_index":1,"content_index":1,"delta":"😀 Sunny"}\n\n',
      `data: ${JSON.stringify({
        type: "response.output_item.done",
        output_index: 1,
        item: {
          id: "msg_1",
          type: "message",
          role: "assistant",
          status: "completed",
          content: [
            { type: "output_text", text: firstPart, annotations: [] },
            {
              type: "output_text",
              text: secondPart,
              annotations: [
                {
                  type: "url_citation",
                  url: "https://a.example/weather",
                  title: "Weather",
                  start_index: 2,
                  end_index: 7,
                },
              ],
            },
          ],
        },
      })}\n\n`,
      'data: {"type":"response.completed","response":{"id":"r1","status":"completed","usage":{"input_tokens":10,"output_tokens":2}}}\n\n',
    ].join("");
    const events = runOpenAI(stream);
    const sources = events.find((item) => item.type === "web_sources");
    expect(sources).toEqual({
      type: "web_sources",
      items: [
        {
          url: "https://a.example/weather",
          title: "Weather",
          at: earlier.length + firstPart.length + 8,
        },
      ],
    });
  });

  it("reads search count from response.tool_usage.web_search.num_requests beside usage", () => {
    const stream = [
      'data: {"type":"response.created","response":{"id":"r1","model":"gpt-6.2-sol"}}\n\n',
      'data: {"type":"response.completed","response":{"id":"r1","status":"completed","usage":{"input_tokens":10,"output_tokens":2},"tool_usage":{"web_search":{"num_requests":3}}}}\n\n',
    ].join("");
    const events = runOpenAI(stream);
    expect(events.find((item) => item.type === "usage")).toEqual({
      type: "usage",
      inputTokens: 10,
      outputTokens: 2,
      webSearchRequests: 3,
    });
  });

  it("shows queries joined with a comma when an action has queries but no query", () => {
    const stream = [
      'data: {"type":"response.created","response":{"id":"r1","model":"gpt-6.2-sol"}}\n\n',
      'data: {"type":"response.output_item.added","output_index":0,"item":{"id":"ws_1","type":"web_search_call","status":"in_progress","action":{"type":"search","queries":["first query","second query"]}}}\n\n',
      'data: {"type":"response.output_item.done","output_index":0,"item":{"id":"ws_1","type":"web_search_call","status":"completed","action":{"type":"search","queries":["first query","second query"]}}}\n\n',
      'data: {"type":"response.completed","response":{"id":"r1","status":"completed","usage":{"input_tokens":10,"output_tokens":2}}}\n\n',
    ].join("");
    const searches = runOpenAI(stream).filter((item) => item.type === "search");
    expect(searches).toEqual([
      { type: "search", id: "ws_1", query: "first query, second query", done: false },
      { type: "search", id: "ws_1", query: "first query, second query", done: true },
    ]);
  });
});

describe("stage 94 section 0.4: cache cause thinking", () => {
  function receipt(input: {
    id: string;
    provider?: Receipt["provider"];
    model?: string;
    body: string;
    startedAt?: string;
  }): Receipt {
    return {
      id: input.id,
      provider: input.provider ?? "anthropic",
      model: input.model ?? "claude-sonnet-5-5",
      startedAt: input.startedAt ?? NOW,
      finishedAt: input.startedAt ?? NOW,
      request: { url: "https://example.test/chat", headers: {}, body: input.body },
      response: { status: 200, stopReason: "end_turn" },
      usage: { inputTokens: 10_000, cacheReadTokens: 0, outputTokens: 10 },
    };
  }

  const prefix: ReceiptPrefix = {
    memory: "none",
    memoryHash: null,
    aboutHash: null,
    tools: ["list_files"],
    skillsHash: null,
  };

  it("names thinking instead of history for Claude thinking blocks left out", () => {
    const earlierBody = JSON.stringify({
      model: "claude-sonnet-5-5",
      system: "Be brief.",
      messages: [
        { role: "user", content: "Hi" },
        {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "Private", signature: "sig_TEST" },
            { type: "tool_use", id: "t1", name: "list_files", input: {} },
          ],
        },
        {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "t1", content: "status: ok" }],
        },
      ],
    });
    const laterBody = JSON.stringify({
      model: "claude-sonnet-5-5",
      system: "Be brief.",
      messages: [
        { role: "user", content: "Hi" },
        {
          role: "assistant",
          content: [{ type: "tool_use", id: "t1", name: "list_files", input: {} }],
        },
        {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "t1", content: "status: ok" }],
        },
        { role: "assistant", content: "There are no files." },
        { role: "user", content: "Thanks" },
      ],
    });
    const result = computeReceiptCache(
      receipt({ id: "r1", body: earlierBody }),
      receipt({ id: "r2", body: laterBody, startedAt: "2026-12-23T10:01:00.000Z" }),
    );
    expect(result?.causes).toEqual(["thinking"]);
  });

  it("names thinking for OpenAI reasoning items and replay-only fields left out", () => {
    const earlierBody = JSON.stringify({
      model: "gpt-6.2-sol",
      input: [
        { role: "developer", content: "Be brief." },
        { role: "user", content: [{ type: "input_text", text: "Hi" }] },
        { id: "rs_1", type: "reasoning", encrypted_content: "ENC_TEST", summary: [] },
        {
          id: "msg_1",
          type: "message",
          role: "assistant",
          status: "completed",
          content: [
            {
              type: "output_text",
              text: "Hello",
              annotations: [{ type: "url_citation", url: "https://a.example" }],
            },
          ],
        },
      ],
    });
    const laterBody = JSON.stringify({
      model: "gpt-6.2-sol",
      input: [
        { role: "developer", content: "Be brief." },
        { role: "user", content: [{ type: "input_text", text: "Hi" }] },
        {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "Hello" }],
        },
        { role: "user", content: [{ type: "input_text", text: "Again" }] },
      ],
    });
    const result = computeReceiptCache(
      receipt({ id: "r1", provider: "openai", model: "gpt-6.2-sol", body: earlierBody }),
      receipt({
        id: "r2",
        provider: "openai",
        model: "gpt-6.2-sol",
        body: laterBody,
        startedAt: "2026-12-23T10:01:00.000Z",
      }),
    );
    expect(result?.causes).toEqual(["thinking"]);
  });

  it("keeps history for a message the person really edited", () => {
    const earlierBody = JSON.stringify({
      model: "claude-sonnet-5-5",
      system: "Be brief.",
      messages: [
        { role: "user", content: "Hi" },
        {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "Private", signature: "sig_TEST" },
            { type: "text", text: "Hello" },
          ],
        },
      ],
    });
    const laterBody = JSON.stringify({
      model: "claude-sonnet-5-5",
      system: "Be brief.",
      messages: [
        { role: "user", content: "Hi" },
        { role: "assistant", content: "Goodbye" },
        { role: "user", content: "Again" },
      ],
    });
    const result = computeReceiptCache(
      { ...receipt({ id: "r1", body: earlierBody }), prefix },
      { ...receipt({ id: "r2", body: laterBody, startedAt: "2026-12-23T10:01:00.000Z" }), prefix },
    );
    expect(result?.causes).toContain("history");
    expect(result?.causes).not.toContain("thinking");
  });
});

describe("stage 94 section 0.5: Quick Ask output limit", () => {
  it("uses 1024 tokens on OpenAI and keeps 150 elsewhere", () => {
    const base = {
      id: "c1",
      title: "Chat",
      messageId: "m1",
      createdAt: NOW,
      replyText: "Reply",
      passage: "Passage",
      question: "Why?",
    };
    expect(
      asideConversation({ ...base, model: OPENAI }).maxOutputTokens,
    ).toBe(1024);
    expect(
      asideConversation({ ...base, model: OPUS }).maxOutputTokens,
    ).toBe(150);
    expect(
      asideConversation({
        ...base,
        model: { provider: "deepseek", id: "deepseek-flash" },
      }).maxOutputTokens,
    ).toBe(150);
    expect(
      asideConversation({
        ...base,
        model: { provider: "openrouter", id: "deepseek/deepseek-v4.1-flash" },
      }).maxOutputTokens,
    ).toBe(150);
  });
});

describe("stage 94 section 2.7: plain outcome labels", () => {
  it("maps every outcome to plain words", () => {
    expect(outcomeLabel({ stopReason: "completed" })).toBe("Finished");
    expect(outcomeLabel({ stopReason: "end_turn" })).toBe("Finished");
    expect(outcomeLabel({ error: { kind: "openai_quota" } })).toBe("Out of credits");
    expect(outcomeLabel({ error: { kind: "openai_401" } })).toBe("Key refused");
    expect(outcomeLabel({ error: { kind: "openai_429" } })).toBe("Rate limited");
    expect(outcomeLabel({ error: { kind: "openai_model" } })).toBe("Model not available");
    expect(outcomeLabel({ error: { kind: "openai_400" } })).toBe("Request refused");
    expect(outcomeLabel({ error: { kind: "openai_no_key" } })).toBe("No key");
    expect(outcomeLabel({ error: { kind: "openrouter_no_key" } })).toBe("No key");
    expect(outcomeLabel({ error: { kind: "deepseek_no_key" } })).toBe("No key");
    expect(outcomeLabel({ error: { kind: "no_key" } })).toBe("No key");
    expect(outcomeLabel({ error: { kind: "openrouter_402" } })).toBe("Out of credits");
    expect(outcomeLabel({ error: { kind: "deepseek_402" } })).toBe("Out of credits");
    expect(outcomeLabel({ stopReason: "tool_use" })).toBe("Used a tool");
    expect(outcomeLabel({ error: { kind: "cancelled" } })).toBe("Stopped by you");
  });
});
