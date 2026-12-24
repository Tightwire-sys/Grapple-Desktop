import { describe, expect, it } from "vitest";
import { slashQuery } from "./commands";
import {
  MCP_GUIDE_LINE,
  MCP_PROBLEM_SCHEMA,
  MCP_PROBLEM_TOO_LONG,
  buildConversationMcp,
  formatMcpCommand,
  mcpInputEntries,
  mcpResultToToolResult,
  mcpToolProblem,
  parseMcpPaste,
  receiptMcp,
  sanitizeMcpPart,
  splitCommand,
  validateMcpName,
} from "./mcp";
import type { McpServerView, McpToolReply } from "./mcp";
import { prefixChangeReasons, prefixForConversation } from "./prefix";
import { conversationSystemText, systemText } from "./about";
import { buildAnthropicRequest } from "./providers/anthropic";
import { buildDeepSeekRequest } from "./providers/deepseek";
import { buildOpenRouterRequest } from "./providers/openrouter";
import { buildOllamaRequest } from "./providers/ollama";
import { runReply } from "./run-reply";
import type { ReplyDeps } from "./run-reply";
import type { SendEvent, SendRequest } from "./providers/send-events";
import type { StreamEvent } from "./providers/anthropic-stream";
import type {
  Conversation,
  Message,
  Receipt,
  ReceiptPrefix,
  ToolCallView,
  ToolRoundView,
} from "./types";
import {
  commitPreparedSaveSkill,
  prepareSaveSkillTool,
} from "./tools/execute";
import type { ToolHost } from "./tools/execute";
import {
  pendingWriteTitle,
  stepName,
  stepState,
  stepVerb,
  stepsLabel,
} from "./tools/steps";
import { parseResult } from "./tools/envelope";

const NOW = "2026-12-22T10:00:00.000Z";
const encoder = new TextEncoder();
const USER: Message = { id: "m1", role: "user", text: "Hi", createdAt: NOW };

function server(overrides: Partial<McpServerView> = {}): McpServerView {
  return {
    id: "s1",
    name: "issues",
    program: "uvx",
    args: ["issue-tracker-mcp", "--project", "website"],
    on: true,
    values: ["TRACKER_TOKEN"],
    running: true,
    tools: [
      {
        name: "search_issues",
        description: "Finds issues.",
        inputSchema: {
          type: "object",
          properties: { query: { type: "string" } },
          required: ["query"],
        },
        on: true,
      },
      {
        name: "create_issue",
        description: "Opens an issue.",
        inputSchema: { type: "object", properties: { title: { type: "string" } } },
        on: true,
      },
    ],
    ...overrides,
  };
}

function conversation(mcp?: Conversation["mcp"]): Conversation {
  return {
    id: "c1",
    title: "Chat",
    model: { provider: "anthropic", id: "claude-haiku-5-5" },
    tools: { files: true, vision: true },
    projectName: "Thesis",
    ...(mcp === undefined ? {} : { mcp }),
    messages: [USER],
  };
}

function sseText(text: string): string {
  return [
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","usage":{"input_tokens":5}}}\n\n',
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
    `event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":${JSON.stringify(text)}}}\n\n`,
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":2}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ].join("");
}

function toolSse(name: string, input: unknown, id = "toolu_1"): string {
  const json = JSON.stringify(input);
  return [
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","usage":{"input_tokens":5}}}\n\n',
    `event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":${JSON.stringify(id)},"name":${JSON.stringify(name)},"input":{}}}\n\n`,
    `event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":${JSON.stringify(json)}}}\n\n`,
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":2}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ].join("");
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

async function runConversation(
  conv: Conversation,
  host?: ToolHost,
  streams: string[] = [sseText("ok")],
  extraDeps: Partial<ReplyDeps> = {},
): Promise<{ receipt: Receipt; bodies: string[]; events: StreamEvent[] }> {
  const bodies: string[] = [];
  const events: StreamEvent[] = [];
  let call = 0;
  let id = 0;
  const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
    bodies.push(request.body);
    onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
    onEvent({ type: "head", status: 200, requestId: "req_1" });
    const stream = streams[Math.min(call, streams.length - 1)] ?? sseText("ok");
    call += 1;
    onEvent({ type: "chunk", bytes: encoder.encode(stream) });
    onEvent({ type: "end" });
  };
  const deps: ReplyDeps = {
    now: () => NOW,
    sleep: async () => {},
    newId: () => `id-${++id}`,
    send,
    ...(host === undefined ? {} : { tools: host }),
    ...extraDeps,
  };
  const generator = runReply(conv, deps);
  for (;;) {
    const next = await generator.next();
    if (next.done) return { receipt: next.value, bodies, events };
    events.push(next.value);
  }
}

describe("stage 86: five stage 85 fixes", () => {
  it("matches /my_ when Lexical escaped the underscore", () => {
    expect(slashQuery("/my\\_")).toBe("my_");
    expect(slashQuery("/my\\_s")).toBe("my_s");
    expect(slashQuery("/my_")).toBe("my_");
    expect(slashQuery("/a\\*")).toBe("a*");
    expect(slashQuery("/usr/bin")).toBe("usr/bin");
  });

  it("save_skill never keeps an Undo when the undo copy couldn't be saved", async () => {
    const writes: string[] = [];
    const host = baseHost({
      skillsList: async () => [],
      skillsOff: () => [],
      skillsWrite: async (folder) => {
        writes.push(folder);
      },
      undoPut: async () => {
        throw new Error("no disk");
      },
    });
    const prepared = await prepareSaveSkillTool(
      { name: "trip-packing", description: "Packs a bag.", instructions: "Pack." },
      host,
    );
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    const committed = await commitPreparedSaveSkill(prepared, host, "undo-1");
    expect(committed.state).toBe("done");
    expect(committed.undoId).toBeUndefined();
    expect(writes).toEqual(["trip-packing"]);
  });
});

describe("stage 86: MCP tool names, filtering and conversation tools", () => {
  it("replaces characters outside A-Z a-z 0-9 _ - and sorts by server then tool", () => {
    expect(sanitizeMcpPart("my.server/tool name")).toBe("my_server_tool_name");
    const mcp = buildConversationMcp([
      server({ id: "b", name: "zeta" }),
      server({
        id: "a",
        name: "alpha",
        tools: [
          {
            name: "z_tool",
            description: "Z.",
            inputSchema: { type: "object" },
            on: true,
          },
          {
            name: "a tool!",
            description: "A.",
            inputSchema: { type: "object" },
            on: true,
          },
        ],
      }),
    ])!;
    expect(mcp.sent.map((item) => item.modelName)).toEqual([
      "mcp__alpha__a_tool_",
      "mcp__alpha__z_tool",
      "mcp__zeta__create_issue",
      "mcp__zeta__search_issues",
    ]);
    expect(mcp.servers).toEqual([
      { name: "alpha", tools: ["a tool!", "z_tool"] },
      { name: "zeta", tools: ["create_issue", "search_issues"] },
    ]);
  });

  it("cuts long names and clashing names with an underscore and six hash characters", () => {
    const longServer = "A".repeat(40);
    const longTool = "tool-" + "b".repeat(60);
    const mcp = buildConversationMcp([
      server({
        name: longServer,
        tools: [
          { name: longTool, description: "Long.", inputSchema: { type: "object" }, on: true },
        ],
      }),
    ])!;
    const longName = mcp.sent[0]!.modelName;
    expect(longName.length).toBe(64);
    expect(longName).toMatch(/_[0-9a-f]{6}$/);
    const again = buildConversationMcp([
      server({
        name: longServer,
        tools: [
          { name: longTool, description: "Long.", inputSchema: { type: "object" }, on: true },
        ],
      }),
    ])!;
    expect(again.sent[0]!.modelName).toBe(longName);

    const clash = buildConversationMcp([
      server({
        id: "s1",
        name: "one/two",
        tools: [
          { name: "read file", description: "A.", inputSchema: { type: "object" }, on: true },
        ],
      }),
      server({
        id: "s2",
        name: "one_two",
        tools: [
          { name: "read_file", description: "B.", inputSchema: { type: "object" }, on: true },
        ],
      }),
    ])!;
    expect(clash.sent.map((item) => item.modelName)).toHaveLength(2);
    expect(clash.sent[0]!.modelName).not.toBe(clash.sent[1]!.modelName);
    for (const item of clash.sent) {
      expect(item.modelName.length).toBeLessThanOrEqual(64);
    }
    expect(clash.sent.some((item) => /_[0-9a-f]{6}$/.test(item.modelName))).toBe(true);
  });

  it("leaves out bad and too-long schemas with the Settings reason, and off tools and servers", () => {
    expect(
      mcpToolProblem({
        name: "a",
        description: "",
        inputSchema: { type: "string" },
      }),
    ).toBe(MCP_PROBLEM_SCHEMA);
    expect(
      mcpToolProblem({
        name: "a",
        description: "",
        inputSchema: { type: "object", oneOf: [] },
      }),
    ).toBe(MCP_PROBLEM_SCHEMA);
    expect(
      mcpToolProblem({
        name: "a",
        description: "d".repeat(20_000),
        inputSchema: { type: "object" },
      }),
    ).toBe(MCP_PROBLEM_TOO_LONG);
    const mcp = buildConversationMcp([
      server({
        tools: [
          {
            name: "good",
            description: "Good.",
            inputSchema: { type: "object" },
            on: true,
          },
          {
            name: "bad",
            description: "Bad.",
            inputSchema: { type: "string" },
            on: true,
          },
          {
            name: "long",
            description: "x".repeat(20_100),
            inputSchema: { type: "object" },
            on: true,
          },
          {
            name: "off",
            description: "Off.",
            inputSchema: { type: "object" },
            on: false,
          },
        ],
      }),
      server({ id: "s2", name: "off-server", on: false }),
      server({
        id: "s3",
        name: "broken",
        error: "Couldn't start.",
        tools: [
          {
            name: "saved",
            description: "Saved before the crash.",
            inputSchema: { type: "object" },
            on: true,
          },
        ],
      }),
    ])!;
    expect(mcp.sent.map((item) => item.toolName)).toEqual(["saved", "good"]);
    expect(mcp.count).toBe(2);
    expect(mcp.tokens).toBeGreaterThan(0);
    expect(buildConversationMcp([])).toBeUndefined();
    expect(
      buildConversationMcp([server({ tools: [] })]),
    ).toBeUndefined();
  });

  it("sends the one MCP guide line after the tools guide only when tools are sent", () => {
    const mcp = buildConversationMcp([server()])!;
    const withMcp = conversation(mcp);
    const text = conversationSystemText(withMcp, true)!;
    expect(text.endsWith(MCP_GUIDE_LINE)).toBe(true);
    expect(text.split(MCP_GUIDE_LINE)).toHaveLength(2);
    expect(conversationSystemText(withMcp, false) ?? "").not.toContain(MCP_GUIDE_LINE);
    expect(
      conversationSystemText(
        { ...withMcp, tools: { ...withMcp.tools, files: false } },
        true,
      ) ?? "",
    ).not.toContain(MCP_GUIDE_LINE);
    expect(
      conversationSystemText({ ...withMcp, helper: true }, true) ?? "",
    ).not.toContain(MCP_GUIDE_LINE);
    expect(
      conversationSystemText(conversation(undefined), true) ?? "",
    ).not.toContain(MCP_GUIDE_LINE);
    expect(systemText("Guide")).toBe("Guide");
  });

  it("appends MCP tools after Grapple's own tools for every provider", () => {
    const mcp = buildConversationMcp([server()])!;
    const conv = conversation(mcp);
    const system = conversationSystemText(conv, true);
    const common = {
      model: "claude-haiku-5-5",
      system,
      messages: [USER],
      tools: true,
      vision: true,
      fetchPage: false,
      ownSearch: false,
      skills: true,
      mcp: mcp.definitions,
    };
    const anthropic = buildAnthropicRequest(common);
    expect(anthropic.ok).toBe(true);
    if (anthropic.ok) {
      const body = JSON.parse(anthropic.request.body) as {
        tools: Array<{ name: string }>;
        system: string;
      };
      const names = body.tools.map((tool) => tool.name);
      expect(names.slice(-2)).toEqual(mcp.sent.map((item) => item.modelName));
      expect(names.indexOf("mcp__issues__search_issues")).toBeGreaterThan(
        names.indexOf("list_files"),
      );
      expect(body.system).toContain(MCP_GUIDE_LINE);
    }
    const deepseek = buildDeepSeekRequest({ ...common, model: "deepseek-flash" });
    expect(deepseek.ok).toBe(true);
    if (deepseek.ok) {
      const body = JSON.parse(deepseek.request.body) as {
        tools: Array<{ function: { name: string } }>;
        messages: Array<{ role: string; content: string }>;
      };
      const names = body.tools.map((tool) => tool.function.name);
      expect(names.slice(-2)).toEqual(mcp.sent.map((item) => item.modelName));
      expect(body.messages[0]?.content).toContain(MCP_GUIDE_LINE);
    }
    const openrouter = buildOpenRouterRequest({ ...common, model: "deepseek/deepseek-v4.1-flash" });
    expect(openrouter.ok).toBe(true);
    if (openrouter.ok) {
      const body = JSON.parse(openrouter.request.body) as {
        tools: Array<{ function: { name: string } }>;
        messages: Array<{ role: string; content: string }>;
      };
      expect(body.tools.map((tool) => tool.function.name).slice(-2)).toEqual(
        mcp.sent.map((item) => item.modelName),
      );
      expect(body.messages[0]?.content).toContain(MCP_GUIDE_LINE);
    }
    for (const provider of ["ollama", "ollama-cloud"] as const) {
      const ollama = buildOllamaRequest({ ...common, provider, model: "llama3" });
      expect(ollama.ok).toBe(true);
      if (ollama.ok) {
        const body = JSON.parse(ollama.request.body) as {
          tools: Array<{ function: { name: string } }>;
          messages: Array<{ role: string; content: string }>;
        };
        expect(body.tools.map((tool) => tool.function.name).slice(-2)).toEqual(
          mcp.sent.map((item) => item.modelName),
        );
        expect(body.messages[0]?.content).toContain(MCP_GUIDE_LINE);
      }
    }
  });

  it("leaves requests exactly as before when no server tools are sent or Tools is off", () => {
    const mcp = buildConversationMcp([server()])!;
    const withMcp = conversation(mcp);
    const before = buildAnthropicRequest({
      model: "claude-haiku-5-5",
      system: conversationSystemText(conversation(), true),
      messages: [USER],
      tools: true,
      vision: true,
      skills: true,
    });
    const noServers = buildAnthropicRequest({
      model: "claude-haiku-5-5",
      system: conversationSystemText(conversation(undefined), true),
      messages: [USER],
      tools: true,
      vision: true,
      skills: true,
    });
    expect(noServers).toEqual(before);
    const toolsOff = buildAnthropicRequest({
      model: "claude-haiku-5-5",
      system: conversationSystemText(withMcp, false),
      messages: [USER],
      tools: false,
      mcp: undefined,
    });
    expect(toolsOff.ok).toBe(true);
    if (toolsOff.ok) {
      const body = JSON.parse(toolsOff.request.body) as Record<string, unknown>;
      expect(body.tools).toBeUndefined();
      expect(String(body.system ?? "")).not.toContain(MCP_GUIDE_LINE);
    }
    expect(receiptMcp(mcp, false, false)).toBeUndefined();
    expect(receiptMcp(mcp, true, true)).toBeUndefined();
  });
});

describe("stage 86: MCP results, inputs and command parsing", () => {
  it("joins text and resources, turns links into name and address, and handles images", () => {
    const reply: McpToolReply = {
      content: [
        { type: "text", text: "Found 2 issues." },
        {
          type: "resource",
          resource: { uri: "file:///a.md", text: "Embedded text." },
        },
        {
          type: "resource_link",
          uri: "file:///project/src/main.rs",
          name: "main.rs",
        },
        { type: "image", mimeType: "image/png", data: "AAAA" },
        { type: "audio", mimeType: "audio/wav", data: "BBBB" },
      ],
      isError: false,
    };
    const seen = mcpResultToToolResult(reply, true);
    const parsed = parseResult(seen.content);
    expect(parsed.status).toBe("ok");
    expect(parsed.payload).toBe(
      "Found 2 issues.\nEmbedded text.\nmain.rs: file:///project/src/main.rs\n[1 audio clip left out]",
    );
    expect(seen.images).toEqual([{ mediaType: "image/png", base64: "AAAA" }]);
    expect(seen.isError).toBe(false);

    const blind = mcpResultToToolResult(reply, false);
    expect(parseResult(blind.content).payload).toContain("[1 image left out]");
    expect(blind.images).toBeUndefined();

    const many: McpToolReply = {
      content: Array.from({ length: 6 }, () => ({
        type: "image",
        mimeType: "image/jpeg",
        data: "AAAA",
      })),
    };
    const capped = mcpResultToToolResult(many, true);
    expect(capped.images).toHaveLength(4);
    expect(parseResult(capped.content).payload).toContain("[2 images left out]");
  });

  it("uses structuredContent only without text, cuts long results and marks isError", () => {
    const structured = mcpResultToToolResult(
      { content: [], structuredContent: { temperature: 22.5, conditions: "Sunny" } },
      true,
    );
    expect(parseResult(structured.content).payload).toContain('"temperature": 22.5');

    const both = mcpResultToToolResult(
      {
        content: [{ type: "text", text: "Plain text wins." }],
        structuredContent: { hidden: true },
      },
      true,
    );
    expect(parseResult(both.content).payload).toBe("Plain text wins.");
    expect(parseResult(both.content).payload).not.toContain("hidden");

    const cut = mcpResultToToolResult(
      { content: [{ type: "text", text: "x".repeat(200) }] },
      true,
      100,
    );
    expect(parseResult(cut.content).status).toBe("truncated");
    expect(parseResult(cut.content).payload).toHaveLength(100);

    const error = mcpResultToToolResult(
      {
        content: [{ type: "text", text: "Invalid departure date." }],
        isError: true,
      },
      true,
    );
    expect(error.isError).toBe(true);
    expect(parseResult(error.content).status).toBe("error");
    expect(parseResult(error.content).reason).toBe("Invalid departure date.");
  });

  it("formats card inputs without cutting anything", () => {
    const entries = mcpInputEntries({
      title: "First line\nSecond line",
      labels: ["bug", "website"],
      nested: { a: 1, b: 2 },
    });
    expect(entries[0]).toMatchObject({
      key: "title",
      text: "First line\nSecond line",
      multiline: true,
    });
    expect(entries[1]?.text).toBe('["bug","website"]');
    expect(entries[1]?.multiline).toBe(false);
    expect(entries[2]?.text).toBe('{"a":1,"b":2}');
    const wide = mcpInputEntries({
      big: { alpha: "a".repeat(50), beta: "b".repeat(50) },
    })[0]!;
    expect(wide.text).toContain('\n  "alpha"');
    expect(wide.multiline).toBe(true);
    const long = "word ".repeat(500);
    expect(mcpInputEntries({ body: long })[0]?.text).toBe(long);
  });

  it("splits commands like a shell without running or expanding", () => {
    expect(
      splitCommand(`npx -y @modelcontextprotocol/server-filesystem ~/Desktop`),
    ).toEqual({
      ok: true,
      words: ["npx", "-y", "@modelcontextprotocol/server-filesystem", "~/Desktop"],
    });
    expect(splitCommand(`uvx 'my server' "two words" back\\ slash`)).toEqual({
      ok: true,
      words: ["uvx", "my server", "two words", "back slash"],
    });
    expect(splitCommand(`sh -c "echo 'hi'"`)).toEqual({
      ok: true,
      words: ["sh", "-c", "echo 'hi'"],
    });
    const unclosed = splitCommand(`uvx "missing`);
    expect(unclosed.ok).toBe(false);
    if (!unclosed.ok) expect(unclosed.error).toContain("unclosed quote");
    expect(formatMcpCommand("uvx", ["my server", "plain"])).toBe("uvx 'my server' plain");
  });

  it("parses pasted JSON in each shape and names the first of several", () => {
    const map = parseMcpPaste(
      JSON.stringify({
        mcpServers: {
          files: { command: "npx", args: ["-y", "server-filesystem", "~/Desktop"] },
          issues: { command: "uvx", args: ["issues"], env: { TOKEN: "sk-ant-TEST-0000" } },
        },
      }),
    );
    expect(map.ok).toBe(true);
    if (map.ok) {
      expect(map.name).toBe("files");
      expect(map.command).toBe("npx -y server-filesystem ~/Desktop");
      expect(map.message).toBe("That had 2 servers. Grapple filled in the first.");
      expect(map.values).toEqual([]);
    }
    const servers = parseMcpPaste(
      JSON.stringify({ servers: { one: { command: "srv", env: { A: "1" } } } }),
    );
    expect(servers.ok && servers.name).toBe("one");
    expect(servers.ok && servers.values).toEqual([{ name: "A", value: "1" }]);
    const single = parseMcpPaste(
      JSON.stringify({ name: "solo", command: "srv", args: ["--x"], env: { B: "2" } }),
    );
    expect(single.ok && single.name).toBe("solo");
    expect(single.ok && single.command).toBe("srv --x");
    const quoted = parseMcpPaste(
      JSON.stringify({
        command: "srv",
        args: ["/Users/me/My Files", "it's", ""],
      }),
    );
    expect(quoted.ok).toBe(true);
    if (quoted.ok) {
      expect(splitCommand(quoted.command)).toEqual({
        ok: true,
        words: ["srv", "/Users/me/My Files", "it's", ""],
      });
    }
    const online = parseMcpPaste(JSON.stringify({ mcpServers: { web: { url: "https://x" } } }));
    expect(online.ok).toBe(true);
    if (online.ok) expect(online.command).toBe("https://x");
    expect(parseMcpPaste("not json").ok).toBe(false);
    expect(validateMcpName("", [])).not.toBeNull();
    expect(validateMcpName("a".repeat(41), [])).not.toBeNull();
    expect(validateMcpName("files", ["files"])).toContain("already");
    expect(validateMcpName("files", ["files"], "files")).toBeNull();
  });
});

describe("stage 86: receipt and prefix", () => {
  it("puts the MCP receipt line, sent list and tokens in the receipt", () => {
    const mcp = buildConversationMcp([server()])!;
    const receipt = receiptMcp(mcp, true, false)!;
    expect(receipt.count).toBe(2);
    expect(receipt.servers).toBe(1);
    expect(receipt.tokens).toBe(mcp.tokens);
    expect(receipt.sent).toEqual([
      { name: "issues", tools: ["create_issue", "search_issues"] },
    ]);
  });

  it("says tools changed when only an MCP description changes, but not for old receipts", () => {
    const before = buildConversationMcp([server()])!;
    const changedServer = server();
    changedServer.tools[0] = {
      ...changedServer.tools[0]!,
      description: "Finds issues by text, label or person.",
    };
    const after = buildConversationMcp([changedServer])!;
    const previous: ReceiptPrefix = {
      memory: "none",
      memoryHash: null,
      aboutHash: null,
      tools: ["list_files", ...before.sent.map((item) => item.modelName)],
      skillsHash: null,
      mcpHash: before.hash,
    };
    const current: ReceiptPrefix = {
      ...previous,
      tools: ["list_files", ...after.sent.map((item) => item.modelName)],
      mcpHash: after.hash,
    };
    expect(prefixChangeReasons(previous, current)).toEqual(["tools changed"]);
    expect(
      prefixChangeReasons(
        {
          memory: "none",
          memoryHash: null,
          tools: previous.tools,
        },
        current,
      ),
    ).toEqual([]);
    expect(prefixChangeReasons(previous, { ...previous, mcpHash: before.hash })).toEqual([]);
  });

  it("adds MCP names and hash to the prefix only when tools are sent", () => {
    const mcp = buildConversationMcp([server()])!;
    const pref = prefixForConversation(conversation(mcp), true);
    expect(pref.tools).toContain("mcp__issues__search_issues");
    expect(pref.mcpHash).toBe(mcp.hash);
    const off = prefixForConversation(conversation(mcp), false);
    expect(off.tools).toEqual([]);
    expect(off.mcpHash).toBeUndefined();
    const none = prefixForConversation(conversation(), true);
    expect(none.mcpHash).toBeNull();
  });
});

describe("stage 86: running MCP tool calls", () => {
  const TOOL_NAME = "mcp__issues__search_issues";

  function mcpConversation(): Conversation {
    const mcp = buildConversationMcp([server()])!;
    return conversation(mcp);
  }

  it("asks with Allow, runs once, and records the server call in the rounds and receipt", async () => {
    const asked: Array<{ server: string; tool: string; signature: string }> = [];
    const calls: Array<{ callId: string; tool: string; input: Record<string, unknown> }> = [];
    const host = baseHost({
      mcpReady: async () => ({ ok: true, signature: "sig-1" }),
      permission: async (request) => {
        expect(request.mcp).toBeDefined();
        asked.push({
          server: request.mcp!.server,
          tool: request.mcp!.tool,
          signature: request.mcp!.signature,
        });
        return "allow";
      },
      mcpCall: async (request) => {
        calls.push({ callId: request.callId, tool: request.toolName, input: request.input });
        return {
          ok: true,
          reply: {
            content: [{ type: "text", text: '{"total":2}' }],
            isError: false,
          },
        };
      },
    });
    const { receipt, events } = await runConversation(
      mcpConversation(),
      host,
      [toolSse(TOOL_NAME, { query: "attachments" }), sseText("It found two.")],
    );
    expect(asked).toEqual([{ server: "issues", tool: "search_issues", signature: "sig-1" }]);
    expect(calls).toEqual([
      { callId: "toolu_1", tool: "search_issues", input: { query: "attachments" } },
    ]);
    const roundEvents = events.filter(
      (event): event is Extract<StreamEvent, { type: "tool_round" }> =>
        event.type === "tool_round",
    );
    const rounds = roundEvents[roundEvents.length - 1]!.rounds as ToolRoundView[];
    const call = rounds[0]!.calls[0]!;
    expect(call.state).toBe("done");
    expect(call.mcp).toMatchObject({ server: "issues", tool: "search_issues" });
    expect(parseResult(call.result.content).payload).toBe('{"total":2}');
    expect(receipt.mcp).toEqual({
      count: 2,
      servers: 1,
      tokens: buildConversationMcp([server()])!.tokens,
      sent: [{ name: "issues", tools: ["create_issue", "search_issues"] }],
    });
    expect(receipt.steps?.some((step) => step.kind === "wait" && step.outcome === "allowed")).toBe(
      true,
    );
    expect(
      receipt.steps?.some((step) => step.kind === "tool" && step.name === TOOL_NAME),
    ).toBe(true);
  });

  it("denies without running and marks the call denied", async () => {
    let ran = false;
    const host = baseHost({
      mcpReady: async () => ({ ok: true, signature: "sig-1" }),
      permission: async () => "deny",
      mcpCall: async () => {
        ran = true;
        return { ok: true, reply: { content: [] } };
      },
    });
    const { events } = await runConversation(mcpConversation(), host, [
      toolSse(TOOL_NAME, { query: "x" }),
      sseText("Okay."),
    ]);
    expect(ran).toBe(false);
    const last = [...events]
      .reverse()
      .find((event): event is Extract<StreamEvent, { type: "tool_round" }> =>
        event.type === "tool_round",
      )!;
    expect(last.rounds[0]!.calls[0]!.state).toBe("denied");
  });

  it("runs an allow-chat call and shows the server is gone before asking", async () => {
    let permissions = 0;
    let ran = 0;
    const host = baseHost({
      mcpReady: async () => ({ ok: true, signature: "sig-1" }),
      permission: async () => {
        permissions += 1;
        return "allow-chat";
      },
      mcpCall: async () => {
        ran += 1;
        return { ok: true, reply: { content: [{ type: "text", text: "ok" }] } };
      },
    });
    const { events } = await runConversation(mcpConversation(), host, [
      toolSse(TOOL_NAME, { query: "a" }, "toolu_1"),
      toolSse(TOOL_NAME, { query: "b" }, "toolu_2"),
      sseText("Done."),
    ]);
    expect(permissions).toBe(2);
    expect(ran).toBe(2);
    const last = [...events]
      .reverse()
      .find((event): event is Extract<StreamEvent, { type: "tool_round" }> =>
        event.type === "tool_round",
      )!;
    expect(
      last.rounds.flatMap((round) => round.calls.map((call) => call.state)),
    ).toEqual(["done", "done"]);

    let removedPermissions = 0;
    const removed = baseHost({
      mcpReady: async () => ({ ok: false, error: "That server was removed." }),
      mcpCall: async () => ({ ok: true, reply: { content: [] } }),
      permission: async () => {
        removedPermissions += 1;
        return "allow";
      },
    });
    const gone = await runConversation(mcpConversation(), removed, [
      toolSse(TOOL_NAME, { query: "x" }),
      sseText("Okay."),
    ]);
    expect(removedPermissions).toBe(0);
    const goneRound = [...gone.events]
      .reverse()
      .find((event): event is Extract<StreamEvent, { type: "tool_round" }> =>
        event.type === "tool_round",
      )!;
    const goneCall = goneRound.rounds[0]!.calls[0]!;
    expect(goneCall.state).toBe("error");
    expect(parseResult(goneCall.result.content).reason).toBe("That server was removed.");
  });

  it("cancels a running call when the person stops and ignores the late answer", async () => {
    const cancelled: string[] = [];
    let callStarted: (() => void) | null = null;
    const started = new Promise<void>((resolve) => {
      callStarted = resolve;
    });
    const listeners = new Set<() => void>();
    let cancelledFlag = false;
    const host = baseHost({
      mcpReady: async () => ({ ok: true, signature: "sig-1" }),
      permission: async () => "allow",
      mcpCall: () =>
        new Promise(() => {
          callStarted?.();
        }),
      mcpCancel: (callId) => {
        cancelled.push(callId);
      },
    });
    const run = runConversation(
      mcpConversation(),
      host,
      [toolSse(TOOL_NAME, { query: "x" }), sseText("Okay.")],
      {
        isCancelled: () => cancelledFlag,
        subscribeCancel: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
    );
    await started;
    cancelledFlag = true;
    for (const listener of [...listeners]) listener();
    const result = await run;
    expect(cancelled).toEqual(["toolu_1"]);
    const round = [...result.events]
      .reverse()
      .find(
        (event): event is Extract<StreamEvent, { type: "tool_round" }> =>
          event.type === "tool_round" && event.rounds[0]?.calls[0]?.mcp !== undefined,
      );
    const view = round?.rounds[0]?.calls[0] as ToolCallView | undefined;
    expect(view?.state).toBe("denied");
  });

  it("records a stopped wait when the person stops while the card waits for approval", async () => {
    let asked = false;
    let ran = false;
    const host = baseHost({
      mcpReady: async () => ({ ok: true, signature: "sig-1" }),
      permission: async () => {
        asked = true;
        return "deny";
      },
      mcpCall: async () => {
        ran = true;
        return { ok: true, reply: { content: [] } };
      },
    });
    const result = await runConversation(
      mcpConversation(),
      host,
      [toolSse(TOOL_NAME, { query: "x" }), sseText("Okay.")],
      {
        isCancelled: () => asked,
      },
    );
    expect(asked).toBe(true);
    expect(ran).toBe(false);
    expect(
      result.receipt.steps?.some(
        (step) => step.kind === "wait" && step.outcome === "stopped",
      ),
    ).toBe(true);
  });

  it("marks stopped waits and handles mcp step labels", async () => {
    const call: ToolCallView = {
      id: "c1",
      name: TOOL_NAME,
      input: {},
      result: { content: "status: ok\n---\nok", isError: false },
      state: "done",
      mcp: { serverId: "s1", server: "issues", tool: "search_issues" },
    };
    expect(stepsLabel([call])).toBe("Used a server");
    expect(stepVerb(call.name, true)).toBe("run");
    expect(stepName(call)).toBe("search_issues from issues");
    expect(stepState(call)).toBe("done");
    expect(pendingWriteTitle("mcp__x")).toBe("Run this tool?");
  });
});
