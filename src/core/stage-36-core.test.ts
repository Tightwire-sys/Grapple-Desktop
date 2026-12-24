import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createOllamaStreamParser } from "./providers/ollama-stream";
import { buildOllamaRequest } from "./providers/ollama";
import type { SendEvent, SendRequest } from "./providers/send-events";
import { createReplySession } from "./reply-session";
import { runReply } from "./run-reply";
import type { ReplyDeps } from "./run-reply";
import { openRouterTools, ollamaTools, TOOL_DEFINITIONS } from "./tools/definitions";
import type { ToolHost } from "./tools/execute";
import { canUseTools, UNKNOWN_TOOLS_REASON, TOOLS_UNAVAILABLE_REASON } from "./tools/availability";
import type {
  Conversation,
  LoadedImage,
  Message,
  Receipt,
  ToolRound,
  ToolRoundView,
} from "./types";

const NOW = "2026-12-15T10:00:00.000Z";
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

function anthropicTextStream(text: string): string {
  return [
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_TEST_text","usage":{"input_tokens":5}}}\n\n',
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
    `event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":${JSON.stringify(text)}}}\n\n`,
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":3}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ].join("");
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

function clockDeps(overrides: Partial<ReplyDeps> = {}): ReplyDeps {
  let next = 0;
  let tick = 0;
  const base = Date.parse("2026-12-15T10:00:00.000Z");
  return {
    now: () => new Date(base + tick++ * 250).toISOString(),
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

describe("stage 36: Ollama tools request and history", () => {
  it("puts the same tool definitions in the same order, byte for byte", () => {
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
    expect(JSON.stringify(ollamaTools())).toBe(JSON.stringify(openRouterTools()));
    expect(JSON.stringify(ollamaTools())).toBe(JSON.stringify(ollamaTools()));

    const messages: Message[] = [{ id: "u1", role: "user", text: "Hi", createdAt: NOW }];
    const withTools = buildOllamaRequest({
      provider: "ollama",
      model: "qwen3:8b",
      messages,
      tools: true,
    });
    const without = buildOllamaRequest({ provider: "ollama", model: "qwen3:8b", messages });
    expect(withTools.ok && without.ok).toBe(true);
    if (!withTools.ok || !without.ok) return;
    const body = JSON.parse(withTools.request.body) as {
      tools: Array<{ type: string; function: { name: string; description: string; parameters: unknown } }>;
    };
    expect(body.tools).toEqual(
      TOOL_DEFINITIONS.filter((tool) => tool.name !== "render_page").map((tool) => ({
        type: "function",
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.input_schema,
        },
      })),
    );
    expect(JSON.stringify(body.tools)).toBe(JSON.stringify(ollamaTools()));
    expect(without.request.body).not.toContain('"tools"');
  });

  it("keeps tool calls, tool results and key order in history, and builds identical bytes twice", () => {
    const rounds: ToolRound[] = [
      {
        text: "Checking.",
        calls: [
          {
            id: "call_srv_1",
            name: "edit_file",
            input: { new_text: "b", path: "notes.md", old_text: "a" },
            result: { content: "Edited notes.md.", isError: false },
            state: "done",
          },
          {
            id: "ollama-1",
            name: "read_file",
            input: { path: "about.md" },
            result: { content: "About", isError: false },
            state: "done",
          },
        ],
      },
    ];
    const messages: Message[] = [
      { id: "u1", role: "user", text: "Do it", createdAt: NOW },
      { id: "a1", role: "assistant", text: "Done.", createdAt: NOW, rounds },
    ];
    const input = { provider: "ollama" as const, model: "qwen3:8b", messages, tools: true };
    const first = buildOllamaRequest(input);
    const second = buildOllamaRequest(input);
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(first.request.body).toBe(second.request.body);
    expect(first.request.body).toContain(
      '"arguments":{"new_text":"b","path":"notes.md","old_text":"a"}',
    );
    expect(first.request.body).not.toContain("ollama-1");
    const body = JSON.parse(first.request.body) as {
      messages: Array<Record<string, unknown>>;
    };
    expect(body.messages).toEqual([
      { role: "user", content: "Do it" },
      {
        role: "assistant",
        content: "Checking.",
        tool_calls: [
          {
            id: "call_srv_1",
            function: {
              name: "edit_file",
              arguments: { new_text: "b", path: "notes.md", old_text: "a" },
            },
          },
          { function: { name: "read_file", arguments: { path: "about.md" } } },
        ],
      },
      { role: "tool", content: "Edited notes.md.", tool_name: "edit_file" },
      { role: "tool", content: "About", tool_name: "read_file" },
      { role: "assistant", content: "Done." },
    ]);
  });

  it("keeps the cloud endpoint and includes tools there too", () => {
    const result = buildOllamaRequest({
      provider: "ollama-cloud",
      model: "qwen3:cloud",
      messages: [{ id: "u1", role: "user", text: "Hi", createdAt: NOW }],
      tools: true,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.request.url).toBe("https://ollama.com/api/chat");
    expect(result.request.body).toContain('"tools"');
  });
});

describe("stage 36: Ollama stream parser tool calls", () => {
  it("parses one whole tool call with its arguments object and stop at done", () => {
    const parser = createOllamaStreamParser();
    const bytes = encoder.encode(fixture("ollama/stream-tool-single.ndjson"));
    const events = [...parser.push(bytes), ...parser.end()];
    expect(events).toEqual([
      { type: "start", messageId: "", model: "qwen3:8b" },
      { type: "text", text: "Let me check." },
      {
        type: "tool_call",
        id: "ollama-1",
        name: "read_file",
        input: { path: "about.md" },
      },
      {
        type: "usage",
        inputTokens: 120,
        outputTokens: 12,
      },
      { type: "stop", stopReason: "stop" },
      { type: "done" },
    ]);

    const splitParser = createOllamaStreamParser();
    const cut = Math.floor(bytes.length / 2);
    expect([
      ...splitParser.push(bytes.slice(0, cut)),
      ...splitParser.push(bytes.slice(cut)),
      ...splitParser.end(),
    ]).toEqual(events);
  });

  it("parses two tool calls in one turn, keeps a server id and assigns a Grapple id", () => {
    const parser = createOllamaStreamParser();
    const events = [...parser.push(encoder.encode(fixture("ollama/stream-tool-two.ndjson"))), ...parser.end()];
    expect(events).toEqual([
      { type: "start", messageId: "", model: "qwen3:8b" },
      { type: "tool_call", id: "call_srv_1", name: "list_files", input: {} },
      { type: "tool_call", id: "ollama-1", name: "read_file", input: { path: "about.md" } },
      { type: "usage", inputTokens: 140, outputTokens: 18 },
      { type: "stop", stopReason: "stop" },
      { type: "done" },
    ]);
  });

  it("keeps the arguments object's key order from the stream", () => {
    const parser = createOllamaStreamParser();
    const line = JSON.stringify({
      model: "qwen3:8b",
      message: {
        role: "assistant",
        content: "",
        tool_calls: [
          {
            function: {
              name: "edit_file",
              arguments: { new_text: "b", path: "notes.md", old_text: "a" },
            },
          },
        ],
      },
      done: false,
    });
    const events = [...parser.push(encoder.encode(`${line}\n`)), ...parser.end()];
    const call = events.find((event) => event.type === "tool_call");
    expect(call).toBeTruthy();
    if (call?.type === "tool_call") {
      expect(JSON.stringify(call.input)).toBe(
        '{"new_text":"b","path":"notes.md","old_text":"a"}',
      );
    }
  });
});

describe("stage 36: Ollama reply loop (rule 74)", () => {
  function ollamaLoopSetup(
    streams: string[],
    options: { provider?: "ollama" | "ollama-cloud"; deny?: boolean } = {},
  ) {
    const host = memoryHost(
      { "Thesis/about.md": "About text", "Thesis/notes.md": "one" },
      options.deny ? { permission: async () => "deny" } : {},
    );
    const bodies: string[] = [];
    const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
      const index = bodies.length;
      bodies.push(request.body);
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 200, requestId: `req_${index + 1}` });
      onEvent({ type: "chunk", bytes: encoder.encode(streams[index] ?? "") });
      onEvent({ type: "end" });
    };
    const model =
      options.provider === "ollama-cloud"
        ? { provider: "ollama-cloud" as const, id: "qwen3:cloud" }
        : { provider: "ollama" as const, id: "qwen3:8b" };
    const conversation: Conversation = {
      id: "c1",
      title: "Ollama tools",
      model,
      tools: { files: true },
      messages: [{ id: "u1", role: "user", text: "Check and edit", createdAt: NOW }],
    };
    return { host, bodies, send, conversation };
  }

  it("runs a three-round loop through recorded fixtures and records every call (rule 74)", async () => {
    const streams = [
      fixture("ollama/stream-tool-single.ndjson"),
      fixture("ollama/stream-tool-two.ndjson"),
      fixture("ollama/stream-tool-final.ndjson"),
    ];
    const { host, bodies, send, conversation } = ollamaLoopSetup(streams);
    const { events, receipt } = await drain(
      runReply(conversation, makeDeps({ send, tools: host })),
    );
    expect(bodies).toHaveLength(3);
    expect(receipt.calls).toHaveLength(3);
    expect(receipt.calls?.map((call) => call.request.body)).toEqual(bodies);
    expect(receipt.request.body).toBe(bodies[0]);
    expect(receipt.calls?.map((call) => call.response.requestId)).toEqual([
      "req_1",
      "req_2",
      "req_3",
    ]);
    expect(receipt.calls?.map((call) => call.response.stopReason)).toEqual([
      "stop",
      "stop",
      "stop",
    ]);
    expect(receipt.usage).toEqual({
      inputTokens: 420,
      outputTokens: 38,
    });
    expect(receipt.cost?.actualCents).toBe(0);
    expect(receipt.response.stopReason).toBe("stop");

    const second = JSON.parse(bodies[1] ?? "") as {
      messages: Array<{ role: string; content?: string; tool_calls?: unknown[]; tool_name?: string }>;
    };
    expect(second.messages.map((message) => message.role)).toEqual([
      "system",
      "user",
      "assistant",
      "tool",
    ]);
    expect(second.messages[3]).toMatchObject({ role: "tool", tool_name: "read_file" });
    const third = JSON.parse(bodies[2] ?? "") as {
      messages: Array<{ role: string; content?: string; tool_calls?: unknown[]; tool_name?: string }>;
    };
    expect(third.messages.map((message) => message.role)).toEqual([
      "system",
      "user",
      "assistant",
      "tool",
      "assistant",
      "tool",
      "tool",
    ]);
    expect(third.messages[5]).toMatchObject({ role: "tool", tool_name: "list_files" });
    expect(third.messages[6]).toMatchObject({ role: "tool", tool_name: "read_file" });
    for (const body of bodies) expect(body).not.toContain("ollama-");
    expect(events.some((event) => event.type === "tool_round")).toBe(true);
    const finalToolSteps = receipt.steps?.filter((step) => step.kind === "tool") ?? [];
    expect(finalToolSteps.map((step) => step.callId)).toEqual([
      "ollama-1",
      "call_srv_1",
      "ollama-2",
    ]);
  });

  it("sends the denied write result back and keeps going", async () => {
    const streams = [
      [
        JSON.stringify({
          model: "qwen3:8b",
          message: {
            role: "assistant",
            content: "",
            tool_calls: [
              { function: { name: "create_file", arguments: { path: "new.md", content: "hi" } } },
            ],
          },
          done: false,
        }),
        JSON.stringify({
          model: "qwen3:8b",
          message: { role: "assistant", content: "" },
          done: true,
          done_reason: "stop",
          prompt_eval_count: 10,
          eval_count: 5,
        }),
      ].join("\n") + "\n",
      [
        JSON.stringify({
          model: "qwen3:8b",
          message: { role: "assistant", content: "Okay." },
          done: false,
        }),
        JSON.stringify({
          model: "qwen3:8b",
          message: { role: "assistant", content: "" },
          done: true,
          done_reason: "stop",
          prompt_eval_count: 12,
          eval_count: 2,
        }),
      ].join("\n") + "\n",
    ];
    const host = memoryHost({ "Thesis/about.md": "About" }, { permission: async () => "deny" });
    const bodies: string[] = [];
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
      model: { provider: "ollama", id: "qwen3:8b" },
      tools: { files: true },
      messages: [{ id: "u1", role: "user", text: "Make a file", createdAt: NOW }],
    };
    const { receipt } = await drain(runReply(conversation, makeDeps({ send, tools: host })));
    expect(bodies).toHaveLength(2);
    expect(host.files["Thesis/new.md"]).toBeUndefined();
    expect(receipt.calls).toHaveLength(2);
  });
});

describe("stage 36: Ollama tools toggle availability", () => {
  it("reports available, unavailable and unknown from the cached capabilities", () => {
    const model = { provider: "ollama" as const, id: "qwen3:8b" };
    expect(
      canUseTools(model, { ollamaCapabilities: { "qwen3:8b": ["completion", "tools"] } }),
    ).toEqual({ canUse: true, reason: null });
    expect(
      canUseTools(model, { ollamaCapabilities: { "qwen3:8b": ["completion"] } }),
    ).toEqual({ canUse: false, reason: TOOLS_UNAVAILABLE_REASON });
    expect(canUseTools(model, { ollamaCapabilities: {} })).toEqual({
      canUse: false,
      reason: UNKNOWN_TOOLS_REASON,
    });
    expect(
      canUseTools(
        { provider: "ollama-cloud", id: "qwen3:cloud" },
        { ollamaCapabilities: { "qwen3:cloud": ["tools"] } },
      ),
    ).toEqual({ canUse: true, reason: null });
  });
});

describe("stage 36: trajectory steps", () => {
  it("records input and one call for a plain reply", async () => {
    const image: LoadedImage = {
      sha256: "a".repeat(64),
      ext: "png",
      mediaType: "image/png",
      bytes: 10,
      name: "a.png",
      width: 1,
      height: 1,
      base64: "iVBORw0KGgo=",
    };
    const conversation: Conversation = {
      id: "c1",
      title: "Plain",
      model: { provider: "anthropic", id: "claude-haiku-5-5" },
      messages: [
        {
          id: "u1",
          role: "user",
          text: "Hello world",
          createdAt: NOW,
          images: [image],
        },
      ],
    };
    const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 200, requestId: "req_1" });
      onEvent({
        type: "chunk",
        bytes: encoder.encode(anthropicTextStream("Hi")),
      });
      onEvent({ type: "end" });
    };
    const { receipt } = await drain(runReply(conversation, clockDeps({ send })));
    expect(receipt.steps?.map((step) => step.kind)).toEqual(["input", "call"]);
    const input = receipt.steps?.[0];
    expect(input).toMatchObject({ kind: "input", chars: 11, images: 1 });
    if (input?.kind === "input") expect(input.at).toBeTruthy();
    const call = receipt.steps?.[1];
    expect(call).toMatchObject({ kind: "call", index: 0, stopReason: "end_turn" });
    if (call?.kind === "call") {
      expect(call.startedAt).toBeTruthy();
      expect(call.finishedAt).toBeTruthy();
      expect(call.inputTokens).toBe(5);
      expect(call.outputTokens).toBe(3);
    }
  });

  it("records the steps for a three-round Claude loop with one denied write", async () => {
    const host = memoryHost(
      { "Thesis/about.md": "old text", "Thesis/notes.md": "one" },
      { permission: async () => "deny" },
    );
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
    let callIndex = 0;
    const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
      const index = callIndex;
      callIndex += 1;
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 200, requestId: `req_${index + 1}` });
      onEvent({ type: "chunk", bytes: encoder.encode(toolStreams[index] ?? "") });
      onEvent({ type: "end" });
    };
    const conversation: Conversation = {
      id: "c1",
      title: "Trajectory",
      model: { provider: "anthropic", id: "claude-opus-5-5" },
      tools: { files: true },
      messages: [{ id: "u1", role: "user", text: "Edit notes", createdAt: NOW }],
    };
    const { receipt } = await drain(
      runReply(conversation, clockDeps({ send, tools: host })),
    );
    expect(receipt.steps?.map((step) => step.kind)).toEqual([
      "input",
      "call",
      "tool",
      "call",
      "wait",
      "tool",
      "call",
    ]);
    const steps = receipt.steps ?? [];
    expect(steps[0]).toMatchObject({ kind: "input", chars: 10, images: 0 });
    expect(steps[1]).toMatchObject({ kind: "call", index: 0, stopReason: "tool_use" });
    expect(steps[2]).toMatchObject({
      kind: "tool",
      callId: "toolu_1",
      name: "read_file",
      path: "about.md",
      state: "done",
    });
    expect(steps[3]).toMatchObject({ kind: "call", index: 1, stopReason: "tool_use" });
    expect(steps[4]).toMatchObject({
      kind: "wait",
      callId: "toolu_2",
      outcome: "denied",
    });
    expect(steps[5]).toMatchObject({
      kind: "tool",
      callId: "toolu_2",
      name: "edit_file",
      path: "notes.md",
      state: "denied",
    });
    expect(steps[6]).toMatchObject({ kind: "call", index: 2, stopReason: "end_turn" });
    for (const step of steps) {
      if (step.kind === "call" || step.kind === "tool" || step.kind === "wait") {
        expect(step.startedAt).toBeTruthy();
        expect(step.finishedAt).toBeTruthy();
      }
    }
  });

  it("records wait outcomes allowed and allowed-for-chat", async () => {
    for (const decision of ["allow", "allow-chat"] as const) {
      const host = memoryHost(
        { "Thesis/about.md": "old" },
        { permission: async () => decision },
      );
      const streams = [
        assistantToolStream([
          { id: "toolu_1", name: "create_file", input: { path: "new.md", content: "hi" } },
        ]),
        anthropicTextStream("Done."),
      ];
      let turn = 0;
      const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
        const index = turn;
        turn += 1;
        onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
        onEvent({ type: "head", status: 200, requestId: `req_${index + 1}` });
        onEvent({ type: "chunk", bytes: encoder.encode(streams[index] ?? "") });
        onEvent({ type: "end" });
      };
      const conversation: Conversation = {
        id: "c1",
        title: "Wait",
        model: { provider: "anthropic", id: "claude-opus-5-5" },
        tools: { files: true },
        messages: [{ id: "u1", role: "user", text: "Create it", createdAt: NOW }],
      };
      const { receipt } = await drain(runReply(conversation, clockDeps({ send, tools: host })));
      const wait = receipt.steps?.find((step) => step.kind === "wait");
      expect(wait).toMatchObject({
        kind: "wait",
        outcome: decision === "allow" ? "allowed" : "allowed-for-chat",
      });
    }
  });

  it("keeps wait and denied tool steps when a write waits and the reply stops", async () => {
    const host = memoryHost(
      { "Thesis/about.md": "old" },
      { permission: () => new Promise(() => {}) },
    );
    const stream = encoder.encode(
      [
        JSON.stringify({
          model: "qwen3:8b",
          message: {
            role: "assistant",
            content: "",
            tool_calls: [
              { function: { name: "create_file", arguments: { path: "new.md", content: "hi" } } },
            ],
          },
          done: false,
        }),
        JSON.stringify({
          model: "qwen3:8b",
          message: { role: "assistant", content: "" },
          done: true,
          done_reason: "stop",
          prompt_eval_count: 10,
          eval_count: 5,
        }),
      ].join("\n") + "\n",
    );
    const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 200, requestId: "req_1" });
      onEvent({ type: "chunk", bytes: stream });
      onEvent({ type: "end" });
    };
    const conversation: Conversation = {
      id: "c1",
      title: "Stop while waiting",
      model: { provider: "ollama", id: "qwen3:8b" },
      tools: { files: true },
      messages: [{ id: "u1", role: "user", text: "Create it", createdAt: NOW }],
    };
    const session = createReplySession(conversation, clockDeps({ send, tools: host }));
    for (;;) {
      const next = await session.next();
      if (next.done) throw new Error("The reply ended before the write waited.");
      if (next.value.type === "tool_round") break;
    }
    const stopped = session.stop("2026-12-15T10:00:05.000Z");
    expect(stopped.steps?.find((step) => step.kind === "wait")).toMatchObject({
      kind: "wait",
      outcome: "stopped",
    });
    expect(stopped.steps?.find((step) => step.kind === "tool")).toMatchObject({
      kind: "tool",
      callId: "ollama-1",
      name: "create_file",
      path: "new.md",
      state: "denied",
    });
  });

  it("records a stopped wait as stopped", async () => {
    let cancel = false;
    const host = memoryHost(
      { "Thesis/about.md": "old" },
      {
        permission: async () => {
          cancel = true;
          return "deny";
        },
      },
    );
    const streams = [
      assistantToolStream([
        { id: "toolu_1", name: "create_file", input: { path: "new.md", content: "hi" } },
      ]),
      anthropicTextStream("Done."),
    ];
    let turn = 0;
    const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
      const index = turn;
      turn += 1;
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 200, requestId: `req_${index + 1}` });
      onEvent({ type: "chunk", bytes: encoder.encode(streams[index] ?? "") });
      onEvent({ type: "end" });
    };
    const conversation: Conversation = {
      id: "c1",
      title: "Stopped wait",
      model: { provider: "anthropic", id: "claude-opus-5-5" },
      tools: { files: true },
      messages: [{ id: "u1", role: "user", text: "Create it", createdAt: NOW }],
    };
    const { receipt } = await drain(
      runReply(conversation, clockDeps({ send, tools: host, isCancelled: () => cancel })),
    );
    expect(receipt.steps?.find((step) => step.kind === "wait")).toMatchObject({
      kind: "wait",
      callId: "toolu_1",
      outcome: "stopped",
    });
  });

  it(
    "rule 75: trajectory matches the receipt (every call and tool step)",
    async () => {
      const host = memoryHost({ "Thesis/about.md": "old", "Thesis/notes.md": "one" });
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
      let turn = 0;
      const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
        const index = turn;
        turn += 1;
        onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
        onEvent({ type: "head", status: 200, requestId: `req_${index + 1}` });
        onEvent({ type: "chunk", bytes: encoder.encode(toolStreams[index] ?? "") });
        onEvent({ type: "end" });
      };
      const conversation: Conversation = {
        id: "c1",
        title: "Rule 75",
        model: { provider: "anthropic", id: "claude-opus-5-5" },
        tools: { files: true },
        messages: [{ id: "u1", role: "user", text: "Edit notes", createdAt: NOW }],
      };
      const { events, receipt } = await drain(
        runReply(conversation, clockDeps({ send, tools: host })),
      );
      const roundEvents = events.filter((event) => event.type === "tool_round");
      const lastRound = roundEvents[roundEvents.length - 1] as
        | { type: "tool_round"; rounds: ToolRoundView[] }
        | undefined;
      const rounds = lastRound?.rounds ?? [];
      const roundCalls = rounds.flatMap((round) => round.calls);

      const callSteps = (receipt.steps ?? []).filter(
        (step): step is Extract<NonNullable<Receipt["steps"]>[number], { kind: "call" }> =>
          step.kind === "call",
      );
      const calls = receipt.calls ?? [];
      expect(callSteps).toHaveLength(calls.length);
      expect(callSteps.map((step) => step.index)).toEqual(calls.map((_, index) => index));
      for (const [index, step] of callSteps.entries()) {
        const call = calls[index]!;
        expect(step.startedAt).toBe(call.startedAt);
        expect(step.finishedAt).toBe(call.finishedAt);
        expect(step.inputTokens).toBe(call.usage?.inputTokens);
        expect(step.outputTokens).toBe(call.usage?.outputTokens);
        expect(step.stopReason).toBe(call.response.stopReason);
      }

      const toolSteps = (receipt.steps ?? []).filter(
        (step): step is Extract<NonNullable<Receipt["steps"]>[number], { kind: "tool" }> =>
          step.kind === "tool",
      );
      expect(toolSteps).toHaveLength(roundCalls.length);
      for (const [index, step] of toolSteps.entries()) {
        const call = roundCalls[index]!;
        expect(step.callId).toBe(call.id);
        expect(step.name).toBe(call.name);
        expect(step.state).toBe(call.state);
      }
    },
  );
});
