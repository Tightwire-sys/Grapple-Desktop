import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { chatFromConversation, conversationFromChat, parseChat, serializeChat } from "./chat-file";
import type { ChatFile } from "./chat-file";
import {
  CONNECT_TIMEOUT_MS,
  IDLE_TIMEOUT_MS,
  TOOL_NUDGE_EVERY,
  TOOL_READ_MAX_CHARS,
  TOOL_TEXT_EXTENSIONS,
} from "./config";
import { buildAnthropicRequest } from "./providers/anthropic";
import { createAnthropicStreamParser } from "./providers/anthropic-stream";
import { buildOpenRouterRequest } from "./providers/openrouter";
import { createOpenRouterStreamParser } from "./providers/openrouter-stream";
import type { SendEvent, SendRequest } from "./providers/send-events";
import { runReply } from "./run-reply";
import type { ReplyDeps } from "./run-reply";
import {
  TOOL_DEFINITIONS,
  anthropicTools,
  openRouterTools,
} from "./tools/definitions";
import { parseResult } from "./tools/envelope";
import { executeReadTool, prepareWriteTool } from "./tools/execute";
import type { ToolHost } from "./tools/execute";
import { isToolTextPath, resolveToolPath } from "./tools/paths";
import type { Conversation, Message, Receipt, ToolRound } from "./types";

const NOW = "2026-12-02T10:00:00.000Z";
const encoder = new TextEncoder();

function fixture(name: string): string {
  return readFileSync(new URL(`../../tests/fixtures/${name}`, import.meta.url), "utf8");
}

function memoryHost(
  files: Record<string, string>,
  overrides: Partial<ToolHost> = {},
): ToolHost & { files: Record<string, string>; writes: Array<{ path: string; text: string }> } {
  const entries = new Map(Object.entries(files));
  const writes: Array<{ path: string; text: string }> = [];
  const host: ToolHost & { files: Record<string, string>; writes: typeof writes } = {
    files,
    writes,
    project: "Thesis",
    list: async (dir) => {
      const prefix = dir.length > 0 ? `${dir}/` : "";
      const folders = new Set<string>();
      const out: Array<{ name: string; kind: "folder" | "chat" | "about" | "other" }> = [];
      for (const path of entries.keys()) {
        if (!path.startsWith(prefix)) continue;
        const rest = path.slice(prefix.length);
        if (rest.length === 0) continue;
        const slash = rest.indexOf("/");
        if (slash !== -1) {
          folders.add(rest.slice(0, slash));
          continue;
        }
        out.push({
          name: rest,
          kind: rest.endsWith(".grapple.json")
            ? "chat"
            : rest === "about.md"
              ? "about"
              : "other",
        });
      }
      for (const name of folders) out.push({ name, kind: "folder" });
      return out;
    },
    read: async (path) => {
      const text = entries.get(path);
      if (text === undefined) throw new Error("No such file.");
      return text;
    },
    write: async (path, contents) => {
      writes.push({ path, text: contents });
      entries.set(path, contents);
      host.files[path] = contents;
    },
    trash: async (path) => {
      entries.delete(path);
      return `${path}.1`;
    },
    undoPut: async () => {},
    undoGet: async () => "",
    permission: async () => "allow",
    ...overrides,
  };
  return host;
}

function assistantToolStream(
  calls: Array<{ id: string; name: string; input: unknown }>,
  text = "",
): string {
  const parts: string[] = [
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_TEST_tool","usage":{"input_tokens":10}}}\n\n',
  ];
  let index = 0;
  if (text.length > 0) {
    parts.push(
      `event: content_block_start\ndata: {"type":"content_block_start","index":${index},"content_block":{"type":"text","text":""}}\n\n`,
      `event: content_block_delta\ndata: {"type":"content_block_delta","index":${index},"delta":{"type":"text_delta","text":${JSON.stringify(text)}}}\n\n`,
      `event: content_block_stop\ndata: {"type":"content_block_stop","index":${index}}\n\n`,
    );
    index += 1;
  }
  for (const call of calls) {
    const json = JSON.stringify(call.input);
    parts.push(
      `event: content_block_start\ndata: {"type":"content_block_start","index":${index},"content_block":{"type":"tool_use","id":${JSON.stringify(call.id)},"name":${JSON.stringify(call.name)},"input":{}}}\n\n`,
      `event: content_block_delta\ndata: {"type":"content_block_delta","index":${index},"delta":{"type":"input_json_delta","partial_json":${JSON.stringify(json)}}}\n\n`,
      `event: content_block_stop\ndata: {"type":"content_block_stop","index":${index}}\n\n`,
    );
    index += 1;
  }
  parts.push(
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":4}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  );
  return parts.join("");
}

function openRouterToolStream(
  calls: Array<{ id: string; name: string; arguments: string }>,
  text = "",
): string {
  const chunks: string[] = [];
  const deltas = calls.map((call, index) => ({
    index,
    id: call.id,
    type: "function",
    function: { name: call.name, arguments: "" },
  }));
  const first: Record<string, unknown> = {
    id: "gen-TEST",
    model: "anthropic/claude-sonnet-5.5",
    provider: "Anthropic",
    choices: [{ delta: { tool_calls: deltas }, finish_reason: null }],
  };
  if (text.length > 0) {
    (first.choices as Array<Record<string, unknown>>)[0]!.delta = {
      content: text,
      tool_calls: deltas,
    };
  }
  chunks.push(`data: ${JSON.stringify(first)}\n\n`);
  for (let index = 0; index < calls.length; index += 1) {
    const call = calls[index]!;
    chunks.push(
      `data: ${JSON.stringify({
        id: "gen-TEST",
        model: "anthropic/claude-sonnet-5.5",
        provider: "Anthropic",
        choices: [
          {
            delta: {
              tool_calls: [
                { index, function: { arguments: call.arguments } },
              ],
            },
            finish_reason: null,
          },
        ],
      })}\n\n`,
    );
  }
  chunks.push(
    `data: ${JSON.stringify({
      id: "gen-TEST",
      model: "anthropic/claude-sonnet-5.5",
      provider: "Anthropic",
      choices: [{ delta: {}, finish_reason: "tool_calls" }],
    })}\n\n`,
    `data: ${JSON.stringify({
      id: "gen-TEST",
      model: "anthropic/claude-sonnet-5.5",
      provider: "Anthropic",
      choices: [],
      usage: { prompt_tokens: 30, completion_tokens: 6, cost: 0.002 },
    })}\n\n`,
    "data: [DONE]\n\n",
  );
  return chunks.join("");
}

function anthropicTextStream(text: string): string {
  return [
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_TEST_text","usage":{"input_tokens":5}}}\n\n',
    `event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n`,
    `event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":${JSON.stringify(text)}}}\n\n`,
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":2}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ].join("");
}

function openRouterTextStream(text: string): string {
  return (
    `data: ${JSON.stringify({
      id: "gen-TEXT",
      model: "acme/tool-model",
      provider: "Acme",
      choices: [{ delta: { content: text }, finish_reason: null }],
    })}\n\n` +
    `data: ${JSON.stringify({
      id: "gen-TEXT",
      model: "acme/tool-model",
      provider: "Acme",
      choices: [{ delta: {}, finish_reason: "stop" }],
    })}\n\n` +
    `data: ${JSON.stringify({
      id: "gen-TEXT",
      model: "acme/tool-model",
      provider: "Acme",
      choices: [],
      usage: { prompt_tokens: 12, completion_tokens: 3, cost: 0.001 },
    })}\n\n` +
    "data: [DONE]\n\n"
  );
}

function makeDeps(overrides: Partial<ReplyDeps> = {}): ReplyDeps {
  let next = 0;
  return {
    now: () => NOW,
    sleep: async () => {},
    newId: () => `id-${++next}`,
    send: async () => {},
    ...overrides,
  };
}

async function drain(
  generator: AsyncGenerator<unknown, Receipt, void>,
): Promise<{ events: Array<{ type: string; [key: string]: unknown }>; receipt: Receipt }> {
  const events: Array<{ type: string; [key: string]: unknown }> = [];
  for (;;) {
    const next = await generator.next();
    if (next.done) return { events, receipt: next.value };
    events.push(next.value as { type: string; [key: string]: unknown });
  }
}

describe("stage 35: resolveToolPath", () => {
  it("resolves relative paths under the chat's project", () => {
    expect(resolveToolPath("Thesis", "notes/plan.md")).toBe("Thesis/notes/plan.md");
    expect(resolveToolPath("", "about.md")).toBe("about.md");
  });

  it("rejects absolute paths, dot parts, empty parts and backslashes", () => {
    for (const shape of [
      "",
      "/etc/passwd",
      "a//b.md",
      "a/./b.md",
      "../outside.md",
      "a/../outside.md",
      "notes/",
      ".hidden",
      "notes/.grapple/layout.json",
      "notes\\plan.md",
    ]) {
      expect(() => resolveToolPath("Thesis", shape), shape).toThrow(
        "Paths stay inside this project.",
      );
    }
  });
});

describe("stage 35: tool file rules", () => {
  it("allows only configured text extensions", () => {
    expect(TOOL_TEXT_EXTENSIONS).toContain(".md");
    expect(TOOL_TEXT_EXTENSIONS).toContain(".txt");
    expect(isToolTextPath("notes/plan.md")).toBe(true);
    expect(isToolTextPath("src/app.ts")).toBe(true);
    expect(isToolTextPath("data/table.csv")).toBe(true);
    expect(isToolTextPath("photo.png")).toBe(false);
    expect(isToolTextPath("archive.zip")).toBe(false);
    expect(isToolTextPath("README")).toBe(false);
  });

  it("refuses chats and non-text files, and lets list_files list chats without .grapple", async () => {
    const host = memoryHost({
      "Thesis/about.md": "# About",
      "Thesis/notes.md": "hello",
      "Thesis/Chat.grapple.json": "{}",
      "Thesis/image.png": "binary",
      "Thesis/Thesis/Deep/File.txt": "deep",
    });
    const listed = await executeReadTool("list_files", {}, "Thesis", host);
    expect(listed.result.isError).toBe(false);
    const listedResult = parseResult(listed.result.content);
    expect(listedResult.status).toBe("ok");
    expect(listedResult.payload).toBe(
      "Thesis/\nChat.grapple.json\nabout.md\nimage.png\nnotes.md",
    );
    expect(listedResult.payload).not.toContain(".grapple/");

    const chat = await executeReadTool("read_file", { path: "Chat.grapple.json" }, "Thesis", host);
    expect(chat.result.isError).toBe(true);
    expect(chat.result.content).toContain("code: CHAT_FILE");
    expect(chat.result.content).toContain("Chats aren't open to tools.");

    const binary = await executeReadTool("read_file", { path: "image.png" }, "Thesis", host);
    expect(binary.result.isError).toBe(true);
    expect(binary.result.content).toMatch(/text/i);

    const createChat = await prepareWriteTool(
      "create_file",
      { path: "Chat.grapple.json", content: "{}" },
      "Thesis",
      host,
    );
    expect(createChat.ok).toBe(false);
    if (!createChat.ok) {
      expect(createChat.result.isError).toBe(true);
      expect(createChat.result.content).toContain("code: CHAT_FILE");
      expect(createChat.result.content).toContain("Chats aren't open to tools.");
    }
    const editChat = await prepareWriteTool(
      "edit_file",
      { path: "Chat.grapple.json", old_text: "a", new_text: "b" },
      "Thesis",
      host,
    );
    expect(editChat.ok).toBe(false);
    if (!editChat.ok) expect(editChat.result.content).toContain("Chats aren't open to tools.");
  });

  it("caps a large read at TOOL_READ_MAX_CHARS inside the result envelope", async () => {
    const big = "x".repeat(TOOL_READ_MAX_CHARS + 5);
    const host = memoryHost({ "Thesis/big.txt": big });
    const result = await executeReadTool("read_file", { path: "big.txt" }, "Thesis", host);
    expect(result.result.isError).toBe(false);
    const parsed = parseResult(result.result.content);
    expect(parsed.status).toBe("truncated");
    expect(parsed.payload).toBe("x".repeat(TOOL_READ_MAX_CHARS));
    expect(parsed.payload).not.toContain("[Grapple:");

    const exact = memoryHost({ "Thesis/exact.txt": "y".repeat(TOOL_READ_MAX_CHARS) });
    const whole = await executeReadTool("read_file", { path: "exact.txt" }, "Thesis", exact);
    const wholeParsed = parseResult(whole.result.content);
    expect(wholeParsed.status).toBe("ok");
    expect(wholeParsed.payload).toBe("y".repeat(TOOL_READ_MAX_CHARS));
    expect(wholeParsed.payload).not.toContain("[Grapple:");
  });

  it("edit_file succeeds only when old_text occurs exactly once", async () => {
    const host = memoryHost({ "Thesis/notes.md": "one two one" });
    const twice = await prepareWriteTool(
      "edit_file",
      { path: "notes.md", old_text: "one", new_text: "1" },
      "Thesis",
      host,
    );
    expect(twice.ok).toBe(false);
    if (!twice.ok) expect(twice.result.isError).toBe(true);

    const none = await prepareWriteTool(
      "edit_file",
      { path: "notes.md", old_text: "three", new_text: "3" },
      "Thesis",
      host,
    );
    expect(none.ok).toBe(false);

    const once = await prepareWriteTool(
      "edit_file",
      { path: "notes.md", old_text: "two", new_text: "2" },
      "Thesis",
      host,
    );
    expect(once.ok).toBe(true);
    if (once.ok) {
      expect(once.content).toBe("one 2 one");
      expect(once.diff.deletions).toBe(1);
      expect(once.diff.additions).toBe(1);
    }
  });

  it("create_file fails if the file already exists", async () => {
    const host = memoryHost({ "Thesis/notes.md": "hello" });
    const created = await prepareWriteTool(
      "create_file",
      { path: "notes.md", content: "again" },
      "Thesis",
      host,
    );
    expect(created.ok).toBe(false);
    if (!created.ok) expect(created.result.isError).toBe(true);
  });
});

describe("stage 35: tool definitions and request history", () => {
  it("defines the alpha tools once, in fixed order, byte-stable on every call", () => {
    expect(TOOL_DEFINITIONS.map((tool) => tool.name)).toEqual([
      "list_files",
      "read_file",
      "create_file",
      "create_document",
      "edit_file",
      "update_about",
      "remember",
      "recall",
      "save_note",
      "create_theme",
      "save_skill",
      "search_files",
      "replace_file",
      "render_page",
    ]);
    expect(JSON.stringify(anthropicTools())).toBe(JSON.stringify(anthropicTools()));
    expect(JSON.stringify(openRouterTools())).toBe(JSON.stringify(openRouterTools()));
    expect(JSON.stringify(anthropicTools(true))).toBe(JSON.stringify(TOOL_BY_ANTHROPIC()));
    const first = anthropicTools()[0]!;
    expect(Object.keys(first)).toEqual(["name", "description", "input_schema"]);
    const orFirst = openRouterTools()[0]!;
    expect(Object.keys(orFirst)).toEqual(["type", "function"]);
    expect(orFirst.type).toBe("function");
  });

  it("puts tools before the history and repeats a later tool turn byte for byte", () => {
    const rounds: ToolRound[] = [
      {
        text: "Let me check.",
        calls: [
          {
            id: "call_1",
            name: "edit_file",
            input: { path: "notes.md", old_text: "a", new_text: "b" },
            rawArguments: '{ "path": "notes.md", "old_text": "a", "new_text": "b" }',
            result: { content: "Edited notes.md.", isError: false },
            state: "done",
            undoId: "a".repeat(32),
          },
        ],
      },
    ];
    const messages: Message[] = [
      { id: "u1", role: "user", text: "Edit it", createdAt: NOW },
      {
        id: "a1",
        role: "assistant",
        text: "Done.",
        createdAt: NOW,
        rounds,
      },
      { id: "u2", role: "user", text: "Continue", createdAt: NOW },
    ];
    const anthropicInput = {
      model: "claude-opus-5-5",
      messages,
      tools: true as const,
    };
    const firstA = buildAnthropicRequest(anthropicInput);
    const secondA = buildAnthropicRequest(anthropicInput);
    expect(firstA.ok && secondA.ok).toBe(true);
    if (!firstA.ok || !secondA.ok) return;
    expect(firstA.request.body).toBe(secondA.request.body);
    const bodyA = JSON.parse(firstA.request.body) as {
      keys: string[];
      tools: unknown[];
      messages: Array<{ role: string; content: unknown }>;
    };
    expect(Object.keys(JSON.parse(firstA.request.body) as object)).toEqual([
      "model",
      "max_tokens",
      "stream",
      "tools",
      "messages",
    ]);
    expect(bodyA.tools).toHaveLength(13);
    expect(bodyA.messages.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "user",
      "assistant",
      "user",
    ]);
    expect(JSON.stringify(bodyA.messages[1])).toContain(
      '"input":{"path":"notes.md","old_text":"a","new_text":"b"}',
    );
    expect(JSON.stringify(bodyA.messages[2])).toContain('"tool_use_id":"call_1"');
    expect(JSON.stringify(bodyA.messages[2])).toContain('"content":"Edited notes.md."');

    const openrouterInput = {
      model: "acme/tool-model",
      messages,
      tools: true as const,
    };
    const firstO = buildOpenRouterRequest(openrouterInput);
    const secondO = buildOpenRouterRequest(openrouterInput);
    expect(firstO.ok && secondO.ok).toBe(true);
    if (!firstO.ok || !secondO.ok) return;
    expect(firstO.request.body).toBe(secondO.request.body);
    const bodyO = JSON.parse(firstO.request.body) as {
      tools: Array<{ type: string; function: { name: string } }>;
      messages: Array<{ role: string; tool_calls?: Array<{ function: { arguments: string } }> }>;
    };
    expect(bodyO.tools[0]?.type).toBe("function");
    expect(bodyO.tools[0]?.function.name).toBe("list_files");
    const assistant = bodyO.messages.find((message) => message.role === "assistant");
    expect(assistant?.tool_calls?.[0]?.function.arguments).toBe(
      '{ "path": "notes.md", "old_text": "a", "new_text": "b" }',
    );
    expect(bodyO.messages.filter((message) => message.role === "tool")).toHaveLength(1);
    expect(bodyO.messages.filter((message) => message.role === "tool")[0]).toMatchObject({
      tool_call_id: "call_1",
      content: "Edited notes.md.",
    });
  });

  it("omits tools when the Files toggle is off", () => {
    const messages: Message[] = [{ id: "u1", role: "user", text: "Hi", createdAt: NOW }];
    const a = buildAnthropicRequest({ model: "claude-opus-5-5", messages });
    const o = buildOpenRouterRequest({ model: "acme/tool-model", messages });
    expect(a.ok && !a.request.body.includes('"tools"')).toBe(true);
    expect(o.ok && !o.request.body.includes('"tools"')).toBe(true);
  });

  it("round-trips tool rounds through the chat file and keeps them when branching", () => {
    const rounds: ToolRound[] = [
      {
        text: "Checking.",
        calls: [
          {
            id: "toolu_1",
            name: "read_file",
            input: { path: "about.md" },
            result: { content: "# About", isError: false },
            state: "done",
          },
        ],
      },
    ];
    const messages: Message[] = [
      { id: "u1", role: "user", text: "Read it", createdAt: NOW },
      { id: "a1", role: "assistant", text: "It says About.", createdAt: NOW, rounds },
    ];
    const chat: ChatFile = chatFromConversation({
      id: "c1",
      title: "Tools",
      createdAt: NOW,
      updatedAt: NOW,
      model: { provider: "anthropic", id: "claude-opus-5-5" },
      messages,
      receipts: {},
    });
    const serialized = serializeChat({ ...chat, tools: { files: true } });
    expect(serialized.ok).toBe(true);
    if (!serialized.ok) return;
    expect(serialized.text).toContain('"tools": {');
    const parsed = parseChat(serialized.text);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.chat.tools).toEqual({ files: true });
    expect(parsed.chat.messages[1]?.rounds).toEqual(rounds);
    const conversation = conversationFromChat(parsed.chat, "main");
    expect(conversation.messages[1]?.rounds).toEqual(rounds);
  });
});

describe("stage 35: stream parsing tool calls", () => {
  it("parses Claude tool_use blocks with input_json_delta pieces and stop_reason tool_use", () => {
    const parser = createAnthropicStreamParser();
    const bytes = encoder.encode(fixture("anthropic/stream-tool-use.sse"));
    const events = [...parser.push(bytes), ...parser.end()];
    expect(events).toEqual([
      { type: "start", messageId: "msg_TEST_tool_use", inputTokens: 21 },
      { type: "text", text: "Let me check." },
      { type: "tool_call", id: "toolu_TEST_1", name: "read_file", input: { path: "about.md" } },
      { type: "tool_call", id: "toolu_TEST_2", name: "list_files", input: {} },
      { type: "stop", stopReason: "tool_use", outputTokens: 8 },
      { type: "done" },
    ]);

    const splitParser = createAnthropicStreamParser();
    const cut = Math.floor(bytes.length / 2);
    const split = [
      ...splitParser.push(bytes.slice(0, cut)),
      ...splitParser.push(bytes.slice(cut)),
      ...splitParser.end(),
    ];
    expect(split).toEqual(events);
  });

  it("parses OpenRouter delta.tool_calls with arguments in pieces and keeps rawArguments", () => {
    const parser = createOpenRouterStreamParser();
    const bytes = encoder.encode(fixture("openrouter/stream-tool-calls.sse"));
    const events = [...parser.push(bytes), ...parser.end()];
    expect(events).toEqual([
      {
        type: "start",
        messageId: "gen-tools",
        model: "anthropic/claude-sonnet-5.5",
        provider: "Anthropic",
      },
      { type: "text", text: "Let me check." },
      {
        type: "tool_call",
        id: "call_TEST_1",
        name: "read_file",
        input: { path: "about.md" },
        rawArguments: '{"path":"about.md"}',
      },
      {
        type: "tool_call",
        id: "call_TEST_2",
        name: "list_files",
        input: {},
        rawArguments: "{}",
      },
      { type: "stop", stopReason: "tool_calls" },
      {
        type: "usage",
        inputTokens: 50,
        outputTokens: 10,
        costUsd: 0.001,
      },
      { type: "done" },
    ]);
  });
});

function TOOL_BY_ANTHROPIC() {
  return TOOL_DEFINITIONS.map((tool) => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.input_schema,
  }));
}

describe("stage 35: the reply loop", () => {
  it("nudges every TOOL_NUDGE_EVERY calls and never caps the loop", async () => {
    const host = memoryHost({ "Thesis/about.md": "hello" });
    const bodies: string[] = [];
    let turn = 0;
    const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
      bodies.push(request.body);
      turn += 1;
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 200, requestId: `req_${turn}` });
      if (turn === 1) {
        const calls = Array.from({ length: TOOL_NUDGE_EVERY }, (_, index) => ({
          id: `call_a_${index}`,
          name: "read_file",
          input: { path: "about.md" },
        }));
        onEvent({ type: "chunk", bytes: encoder.encode(assistantToolStream(calls)) });
      } else if (turn === 2) {
        const calls = Array.from({ length: TOOL_NUDGE_EVERY }, (_, index) => ({
          id: `call_b_${index}`,
          name: "read_file",
          input: { path: "about.md" },
        }));
        onEvent({ type: "chunk", bytes: encoder.encode(assistantToolStream(calls)) });
      } else {
        onEvent({ type: "chunk", bytes: encoder.encode(anthropicToolTextDone()) });
      }
      onEvent({ type: "end" });
    };
    const conversation: Conversation = {
      id: "c1",
      title: "Nudge",
      model: { provider: "anthropic", id: "claude-opus-5-5" },
      tools: { files: true },
      messages: [{ id: "u1", role: "user", text: "Read it a lot", createdAt: NOW }],
    };
    const { events, receipt } = await drain(
      runReply(conversation, makeDeps({ send, tools: host })),
    );
    expect(TOOL_NUDGE_EVERY).toBe(15);
    expect(bodies).toHaveLength(3);
    expect(events.filter((event) => event.type === "nudge")).toEqual([
      { type: "nudge", count: 15 },
      { type: "nudge", count: 30 },
    ]);
    expect(events.some((event) => event.type === "text" && event.text === "All done.")).toBe(true);
    expect(receipt.response.error).toBeUndefined();
  });

  function anthropicToolTextDone(): string {
    return anthropicTextStream("All done.");
  }

  it("runs a three-call tool loop for Claude and records every call in the receipt (rule 74)", async () => {
    const host = memoryHost({ "Thesis/about.md": "old text", "Thesis/notes.md": "one" });
    const bodies: string[] = [];
    const toolStreams = [
      assistantToolStream([{ id: "toolu_1", name: "read_file", input: { path: "about.md" } }]),
      assistantToolStream([
        {
          id: "toolu_2",
          name: "edit_file",
          input: { path: "notes.md", old_text: "one", new_text: "two" },
        },
      ]),
      anthropicTextStream("Finished."),
    ];
    const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
      const index = bodies.length;
      bodies.push(request.body);
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 200, requestId: `req_${index + 1}` });
      onEvent({ type: "chunk", bytes: encoder.encode(toolStreams[index] ?? "") });
      onEvent({ type: "end" });
    };
    const conversation: Conversation = {
      id: "c1",
      title: "Rule 74 Claude",
      model: { provider: "anthropic", id: "claude-opus-5-5" },
      tools: { files: true },
      messages: [{ id: "u1", role: "user", text: "Edit notes", createdAt: NOW }],
    };
    const { receipt } = await drain(runReply(conversation, makeDeps({ send, tools: host })));
    expect(bodies).toHaveLength(3);
    expect(receipt.calls).toHaveLength(3);
    expect(receipt.calls?.map((call) => call.request.body)).toEqual(bodies);
    expect(receipt.request.body).toBe(bodies[0]);
    expect(receipt.calls?.map((call) => call.response.requestId)).toEqual([
      "req_1",
      "req_2",
      "req_3",
    ]);
    expect(receipt.usage).toEqual({ inputTokens: 25, outputTokens: 10 });
    expect(receipt.cost?.actualCents).toBe(receipt.calls?.reduce(
      (sum, call) => sum + (call.cost?.actualCents ?? 0),
      0,
    ));
    expect(host.files["Thesis/notes.md"]).toBe("two");
    expect(receipt.calls?.[0]?.response.stopReason).toBe("tool_use");
    expect(receipt.calls?.[2]?.response.stopReason).toBe("end_turn");
  });

  it("runs the same three-call loop through OpenRouter, keeping raw arguments byte for byte", async () => {
    const host = memoryHost({ "Thesis/about.md": "old text", "Thesis/notes.md": "one" });
    const bodies: string[] = [];
    const rawArgs = '{ "path": "notes.md", "old_text": "one", "new_text": "two" }';
    const toolStreams = [
      openRouterToolStream([{ id: "call_1", name: "read_file", arguments: '{"path":"about.md"}' }]),
      openRouterToolStream([
        {
          id: "call_2",
          name: "edit_file",
          arguments: rawArgs,
        },
      ]),
      openRouterTextStream("Finished."),
    ];
    const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
      const index = bodies.length;
      bodies.push(request.body);
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 200, requestId: `req_${index + 1}` });
      onEvent({ type: "chunk", bytes: encoder.encode(toolStreams[index] ?? "") });
      onEvent({ type: "end" });
    };
    const conversation: Conversation = {
      id: "c1",
      title: "Rule 74 OpenRouter",
      model: { provider: "openrouter", id: "acme/tool-model" },
      tools: { files: true },
      messages: [{ id: "u1", role: "user", text: "Edit notes", createdAt: NOW }],
    };
    const { receipt } = await drain(runReply(conversation, makeDeps({ send, tools: host })));
    expect(bodies).toHaveLength(3);
    expect(receipt.calls).toHaveLength(3);
    expect(receipt.calls?.map((call) => call.request.body)).toEqual(bodies);
    expect(receipt.calls?.[2]?.request.body).toContain(
      JSON.stringify(rawArgs).slice(1, -1),
    );
    expect(receipt.calls?.[0]?.response.stopReason).toBe("tool_calls");
    expect(receipt.usage?.inputTokens).toBe(72);
    expect(receipt.usage?.outputTokens).toBe(15);
    expect(receipt.cost?.actualCents).toBeCloseTo(0.5, 10);
    expect(host.files["Thesis/notes.md"]).toBe("two");
  });

  it("sends a denied write result back and keeps going", async () => {
    const host = memoryHost(
      { "Thesis/about.md": "old" },
      { permission: async () => "deny" },
    );
    const bodies: string[] = [];
    const streams = [
      assistantToolStream([
        { id: "toolu_1", name: "create_file", input: { path: "new.md", content: "hi" } },
      ]),
      anthropicTextStream("Okay, I won't."),
    ];
    const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
      const index = bodies.length;
      bodies.push(request.body);
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 200, requestId: `req_${index + 1}` });
      onEvent({ type: "chunk", bytes: encoder.encode(streams[index] ?? "") });
      onEvent({ type: "end" });
    };
    const conversation: Conversation = {
      id: "c1",
      title: "Deny",
      model: { provider: "anthropic", id: "claude-opus-5-5" },
      tools: { files: true },
      messages: [{ id: "u1", role: "user", text: "Make a file", createdAt: NOW }],
    };
    const { receipt } = await drain(runReply(conversation, makeDeps({ send, tools: host })));
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toContain("The person denied this change.");
    expect(bodies[1]).toContain('"is_error":true');
    expect(host.files["Thesis/new.md"]).toBeUndefined();
    expect(receipt.calls).toHaveLength(2);
  });
});

describe("stage 35: config values", () => {
  it("holds the tool limits in config", () => {
    expect(TOOL_READ_MAX_CHARS).toBe(100_000);
    expect(TOOL_NUDGE_EVERY).toBe(15);
    expect(CONNECT_TIMEOUT_MS).toBeGreaterThan(0);
    expect(IDLE_TIMEOUT_MS).toBeGreaterThan(0);
  });
});
