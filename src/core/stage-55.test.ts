import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import {
  HELPER_MAX_PER_REPLY,
  HELPER_MAX_STEPS,
  HELPER_RESULT_MAX_CHARS,
  HELPERS_DEFAULT_ON,
} from "./config";
import { chooseHelperModel, helperRouteText } from "./helpers/route";
import type { HelperUpdate } from "./helpers/run-helper";
import {
  parseChat,
  promoteThread,
  removeThread,
  serializeChat,
  threadPath,
  threadsForList,
  threadSummary,
} from "./chat-file";
import type { ChatFile } from "./chat-file";
import { createReplySession } from "./reply-session";
import { runReply } from "./run-reply";
import type { ReplyDeps } from "./run-reply";
import type { SendEvent, SendRequest } from "./providers/send-events";
import type { StreamEvent } from "./providers/anthropic-stream";
import { buildAnthropicRequest } from "./providers/anthropic";
import { buildDeepSeekRequest } from "./providers/deepseek";
import { buildOllamaRequest } from "./providers/ollama";
import { buildOpenRouterRequest } from "./providers/openrouter";
import { parseResult } from "./tools/envelope";
import { helperGuide, toolsGuide } from "./tools/guide";
import { threadMap } from "./thread-map";
import type { ToolHost } from "./tools/execute";
import type {
  Conversation,
  Message,
  ModelRef,
  Receipt,
  ToolRoundView,
} from "./types";

const NOW = "2026-12-16T10:00:00.000Z";
const encoder = new TextEncoder();
const HAIKU: ModelRef = { provider: "anthropic", id: "claude-haiku-5-5" };
const OPUS: ModelRef = { provider: "anthropic", id: "claude-opus-5-5" };

function fixture(path: string): string {
  return readFileSync(new URL(`../../tests/fixtures/${path}`, import.meta.url), "utf8");
}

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

function toolStream(calls: Array<{ id: string; name: string; input: unknown }>): string {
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

function okEvents(request: SendRequest, stream: string): SendEvent[] {
  return [
    { type: "request", url: request.url, headers: request.headers, body: request.body },
    { type: "head", status: 200, requestId: "req_TEST" },
    { type: "chunk", bytes: encoder.encode(stream) },
    { type: "end" },
  ];
}

function idSequence(): () => string {
  let next = 0;
  return () => `id-${++next}`;
}

function replyDeps(send: ReplyDeps["send"], overrides: Partial<ReplyDeps> = {}): ReplyDeps {
  return {
    now: () => NOW,
    sleep: async () => {},
    newId: idSequence(),
    send,
    tools: host(),
    ...overrides,
  };
}

async function drain(
  generator: AsyncGenerator<StreamEvent, Receipt, void>,
): Promise<{ events: StreamEvent[]; receipt: Receipt }> {
  const events: StreamEvent[] = [];
  for (;;) {
    const next = await generator.next();
    if (next.done) return { events, receipt: next.value };
    events.push(next.value);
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

function helperUpdates() {
  const updates: HelperUpdate[] = [];
  return {
    updates,
    onUpdate: (update: HelperUpdate) => {
      updates.push(update);
    },
  };
}

function mainConversation(overrides: Partial<Conversation> = {}): Conversation {
  return {
    id: "c1",
    title: "Chat",
    model: OPUS,
    tools: { files: true },
    messages: [user("Do research")],
    ...overrides,
  };
}

function finalDelegateCalls(events: StreamEvent[]): Array<{
  task: string;
  content: string;
  isError: boolean;
  helper: {
    threadId: string;
    model: ModelRef;
    route: { reason: string; asked?: string };
    state: string;
    steps: number;
  };
}> {
  const rounds = events
    .filter(
      (event): event is Extract<StreamEvent, { type: "tool_round" }> =>
        event.type === "tool_round",
    )
    .map((event) => event.rounds);
  const last: ToolRoundView[] = rounds[rounds.length - 1] ?? [];
  return last.flatMap((round) =>
    round.calls
      .filter((call) => call.name === "delegate" && call.helper !== undefined)
      .map((call) => ({
        task: typeof call.input.task === "string" ? call.input.task : "",
        content: call.result.content,
        isError: call.result.isError,
        helper: call.helper!,
      })),
  );
}

const BASE_DELEGATE_DESCRIPTION =
  "Hand a self-contained task to a helper that starts with no memory of this chat. It can list, read and search files in this folder and search the web if you set web to true, but it can't change anything. Only its final message comes back to you. Use it for research you can split into separate parts, up to 4 helpers per reply. Write the task so it stands alone.";
const NO_WEB_DELEGATE_DESCRIPTION =
  "Hand a self-contained task to a helper that starts with no memory of this chat. It can list, read and search files in this folder, but it can't change anything. Only its final message comes back to you. Use it for research you can split into separate parts, up to 4 helpers per reply. Write the task so it stands alone.";

describe("stage 55 Part A: routing seam", () => {
  const usable = () => true;

  it("uses the asked model when its id matches a usable entry", () => {
    const route = chooseHelperModel({
      asked: "deepseek-flash",
      list: [HAIKU, { provider: "deepseek", id: "deepseek-flash" }],
      chatModel: OPUS,
      usable,
    });
    expect(route).toEqual({
      model: { provider: "deepseek", id: "deepseek-flash" },
      reason: "asked",
    });
  });

  it("falls back to the first usable entry when the asked model is missing or unusable", () => {
    const list = [
      { provider: "openrouter", id: "acme/no-tools" } as ModelRef,
      HAIKU,
      { provider: "deepseek", id: "deepseek-flash" } as ModelRef,
    ];
    const missing = chooseHelperModel({
      asked: "not-in-list",
      list,
      chatModel: OPUS,
      usable: (model) => model.provider === "anthropic" || model.provider === "deepseek",
    });
    expect(missing).toEqual({
      model: HAIKU,
      reason: "asked-unavailable",
      asked: "not-in-list",
    });

    const unusable = chooseHelperModel({
      asked: "acme/no-tools",
      list,
      chatModel: OPUS,
      usable: (model) => model.provider !== "openrouter",
    });
    expect(unusable).toEqual({
      model: HAIKU,
      reason: "asked-unavailable",
      asked: "acme/no-tools",
    });
  });

  it("uses the first usable entry as default and skips unusable entries", () => {
    const route = chooseHelperModel({
      list: [{ provider: "openrouter", id: "acme/no-tools" }, HAIKU],
      chatModel: OPUS,
      usable: (model) => model.provider === "anthropic",
    });
    expect(route).toEqual({ model: HAIKU, reason: "default" });
  });

  it("uses the chat model when the list is empty or nothing is usable", () => {
    expect(chooseHelperModel({ list: [], chatModel: OPUS, usable })).toEqual({
      model: OPUS,
      reason: "chat-model",
    });
    expect(
      chooseHelperModel({
        asked: "x",
        list: [HAIKU],
        chatModel: OPUS,
        usable: () => false,
      }),
    ).toEqual({ model: OPUS, reason: "chat-model" });
  });

  it("explains every reason in words", () => {
    expect(helperRouteText({ model: HAIKU, reason: "asked" })).toBe(
      "The main model asked for this one.",
    );
    expect(helperRouteText({ model: HAIKU, reason: "default" })).toBe(
      "Your default helper model.",
    );
    expect(helperRouteText({ model: OPUS, reason: "chat-model" })).toBe(
      "Same as this chat. Add helper models in Settings.",
    );
    expect(
      helperRouteText({ model: HAIKU, reason: "asked-unavailable", asked: "deepseek-flash" }),
    ).toBe(
      "The main model asked for deepseek-flash, which isn't in your helper models, so your default was used.",
    );
  });

  it("keeps model choice only in route.ts", () => {
    const root = process.cwd();
    function walk(dir: string): string[] {
      return readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        return statSync(path).isDirectory() ? walk(path) : [path];
      });
    }
    const callers = walk(join(root, "src"))
      .filter((file) => /\.(ts|tsx)$/.test(file) && !/\.test\./.test(file))
      .filter((file) => readFileSync(file, "utf8").includes("chooseHelperModel("))
      .map((file) => relative(root, file).replace(/\\/g, "/"))
      .sort();
    expect(callers).toEqual(["src/core/helpers/route.ts", "src/core/helpers/run-helper.ts"]);
  });
});

describe("stage 55 Part B: the delegate definition and guides", () => {
  it("holds the helper limits in config", () => {
    expect(HELPER_MAX_STEPS).toBe(20);
    expect(HELPER_MAX_PER_REPLY).toBe(4);
    expect(HELPER_RESULT_MAX_CHARS).toBe(12000);
    expect(HELPERS_DEFAULT_ON).toBe(true);
  });

  it("offers delegate only with Tools on, helpers on, and a tool-capable reply model", async () => {
    async function bodyFor(
      conversation: Conversation,
      helpers?: ReplyDeps["helpers"],
    ): Promise<string> {
      const bodies: string[] = [];
      const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
        bodies.push(request.body);
        for (const event of okEvents(request, textStream("Done."))) onEvent(event);
      };
      await drain(
        runReply(
          conversation,
          replyDeps(send, { ...(helpers === undefined ? {} : { helpers }) }),
        ),
      );
      return bodies[0] ?? "";
    }

    const on = { on: true, models: [], catalog: {} };
    const onBody = await bodyFor(mainConversation(), on);
    expect(delegateDescription(onBody)).toBe(NO_WEB_DELEGATE_DESCRIPTION);

    const offBody = await bodyFor(
      mainConversation(),
      { on: false, models: [HAIKU], catalog: {} },
    );
    expect(delegateTool(offBody)).toBeUndefined();

    const toolsOff = await bodyFor(
      mainConversation({ tools: { files: false, web: true } }),
      on,
    );
    expect(delegateTool(toolsOff)).toBeUndefined();

    const noToolModel = await bodyFor(
      mainConversation({ model: { provider: "openrouter", id: "acme/plain" } }),
      on,
    );
    expect(delegateTool(noToolModel)).toBeUndefined();
  });

  it("appends only usable helper model ids to the description, and puts delegate before web search", async () => {
    const bodies: string[] = [];
    const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
      bodies.push(request.body);
      for (const event of okEvents(request, textStream("Done."))) onEvent(event);
    };
    await drain(
      runReply(
        mainConversation({ tools: { files: true, web: true } }),
        replyDeps(send, {
          helpers: {
            on: true,
            models: [HAIKU, { provider: "openrouter", id: "acme/plain" }, { provider: "deepseek", id: "deepseek-flash" }],
            catalog: { openRouterModels: [{ id: "acme/plain", supportedParameters: [] }] },
          },
        }),
      ),
    );
    const body = bodies[0] ?? "";
    expect(delegateDescription(body)).toBe(
      `${BASE_DELEGATE_DESCRIPTION} Helper models you may pick: claude-haiku-5-5, deepseek-flash. If you don't pick, the first is used.`,
    );
    const tools = requestTools(body);
    const names = toolNames(body);
    expect(names[names.length - 1]).toBe("web_search");
    expect(names[names.length - 2]).toBe("delegate");
    const schema = delegateTool(body)?.input_schema as {
      properties: Record<string, unknown>;
      required: string[];
    };
    expect(Object.keys(schema.properties)).toEqual(["task", "model", "web"]);
    expect(schema.required).toEqual(["task"]);
    expect(tools).toHaveLength(names.length);
  });

  it("uses the base description when the helper list has no usable entries", async () => {
    const bodies: string[] = [];
    const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
      bodies.push(request.body);
      for (const event of okEvents(request, textStream("Done."))) onEvent(event);
    };
    await drain(
      runReply(
        mainConversation(),
        replyDeps(send, {
          helpers: {
            on: true,
            models: [{ provider: "openrouter", id: "acme/plain" }],
            catalog: { openRouterModels: [{ id: "acme/plain", supportedParameters: [] }] },
          },
        }),
      ),
    );
    expect(delegateDescription(bodies[0] ?? "")).toBe(NO_WEB_DELEGATE_DESCRIPTION);
  });

  it("puts delegate last among OpenRouter function tools, before the web search entry", async () => {
    const bodies: string[] = [];
    const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
      bodies.push(request.body);
      for (const event of okEvents(request, textStream("Done."))) onEvent(event);
    };
    await drain(
      runReply(
        mainConversation({
          model: { provider: "openrouter", id: "acme/tools" },
          tools: { files: true, web: true },
        }),
        replyDeps(send, {
          helpers: {
            on: true,
            models: [HAIKU],
            catalog: {
              openRouterModels: [
                { id: "acme/tools", supportedParameters: ["tools"] },
              ],
            },
          },
        }),
      ),
    );
    const tools = requestTools(bodies[0] ?? "");
    expect(tools[tools.length - 1]).toEqual({
      type: "openrouter:web_search",
      parameters: { engine: "exa", max_results: 5 },
    });
    const fnNames = tools.slice(0, -1).map((tool) => {
      const fn = tool.function as { name?: string } | undefined;
      return fn?.name ?? "";
    });
    expect(fnNames[fnNames.length - 1]).toBe("delegate");
  });

  it("gives helpers read-only tools only, plus render_page and web search when supported", async () => {
    let mainCalls = 0;
    const helperBodies: string[] = [];
    const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
      const body = JSON.parse(request.body) as { model: string };
      if (body.model === "claude-opus-5-5") {
        mainCalls += 1;
        const stream =
          mainCalls === 1
            ? toolStream([
                {
                  id: "d1",
                  name: "delegate",
                  input: { task: "Claude helper task", web: true },
                },
                {
                  id: "d2",
                  name: "delegate",
                  input: { task: "DeepSeek helper task", model: "deepseek-v4-pro", web: true },
                },
              ])
            : textStream("Main done.");
        for (const event of okEvents(request, stream)) onEvent(event);
        return;
      }
      helperBodies.push(request.body);
      for (const event of okEvents(request, textStream("Helper answer."))) onEvent(event);
    };
    await drain(
      runReply(
        mainConversation({ tools: { files: true, web: true } }),
        replyDeps(send, {
          helpers: {
            on: true,
            models: [HAIKU, { provider: "deepseek", id: "deepseek-v4-pro" }],
            catalog: {},
          },
        }),
      ),
    );
    expect(helperBodies).toHaveLength(2);
    const claudeBody = helperBodies.find((body) => (JSON.parse(body) as { model: string }).model === "claude-haiku-5-5")!;
    const deepseekBody = helperBodies.find((body) => (JSON.parse(body) as { model: string }).model === "deepseek-v4-pro")!;
    const claudeTools = toolNames(claudeBody);
    for (const forbidden of [
      "create_file",
      "edit_file",
      "replace_file",
      "update_about",
      "remember",
      "delegate",
    ]) {
      expect(claudeTools).not.toContain(forbidden);
      expect(toolNames(deepseekBody)).not.toContain(forbidden);
    }
    expect(claudeTools).toEqual([
      "list_files",
      "read_file",
      "search_files",
      "render_page",
      "fetch_page",
      "web_search",
    ]);
    expect(toolNames(deepseekBody)).toEqual([
      "list_files",
      "read_file",
      "search_files",
      "fetch_page",
    ]);
  });

  it("leaves the off guide byte-for-byte unchanged and adds the delegate sentence only when offered", () => {
    const off =
      'You\'re working inside Grapple, a desktop app, in the folder "Project". With your tools you can list, read and search files in this folder (including the text of PDF and Word files), create and edit text files, make Word documents and PDFs, update this folder\'s instructions (about.md), save lasting facts and notes to Grapple memory, and look up notes with recall. You can\'t delete, move or rename files, or run commands.\n\nWhen one of these would clearly help, offer it in one short question before doing it, for example "Want me to save this as a Markdown file in this folder?" Don\'t offer things you can\'t do. The person approves every change before it\'s saved, so never say a file was changed unless the tool result says so.\n\nAn HTML file the person opens in Grapple runs as a live page with no internet access. Keep it to one file when you can. Chart.js, D3 and Tailwind work from their usual CDN addresses. Anything a page saves in localStorage lasts until the page restarts.';
    expect(toolsGuide("Project", false)).toBe(off);
    expect(toolsGuide("Project", false, false)).toBe(off);
    const delegateSentence =
      " You can also hand a self-contained research task to a helper with delegate.";
    expect(toolsGuide("Project", false, true)).toBe(
      off.replace("look up notes with recall.", `look up notes with recall.${delegateSentence}`),
    );
    expect(toolsGuide("Project", true, false)).toContain(
      " You can also look at a page of a PDF, or at an image file, with render_page.",
    );
  });

  it("uses the exact helper guide, adding the web sentence only when web search is sent", () => {
    const base =
      "You're a helper inside Grapple, a desktop app, working for another model. Do the task below and reply with a complete, self-contained answer: it's the only thing the other model will see. You can list, read and search files in this folder and look at pages and images if your tools allow it. You can't change anything.";
    expect(helperGuide(false)).toBe(base);
    expect(helperGuide(true)).toBe(`${base} You can also search the web.`);
  });
});

describe("stage 55 builders: delegate off stays byte-identical", () => {
  function built(result: ReturnType<typeof buildAnthropicRequest>): string {
    if (!result.ok) throw new Error(result.error.message);
    return result.request.body;
  }

  it("matches today's fixtures with delegate off", () => {
    expect(
      built(
        buildAnthropicRequest({
          model: "claude-opus-5-5",
          messages: [user("Hello, Grapple.")],
          delegate: false,
        }),
      ),
    ).toBe(fixture("anthropic/request-basic.json"));
    expect(
      built(
        buildDeepSeekRequest({
          model: "deepseek-flash",
          messages: [{ id: "m1", role: "user", text: "Hello", createdAt: NOW }],
          delegate: false,
        }),
      ),
    ).toBe(fixture("deepseek/request-plain.json"));
    const dated: Message = {
      ...user("Hello"),
      now: "[Local time from Grapple, not written by the person: Tue 2026-12-15, 10:24 PM, America/New_York]",
    };
    expect(
      built(
        buildOpenRouterRequest({
          model: "deepseek/deepseek-v4",
          messages: [dated],
          webSearch: false,
          delegate: false,
        }),
      ),
    ).toBe(fixture("openrouter/request-now.json"));
    const turns: Message[] = [
      { id: "u1", role: "user", text: "What is an SSE event?", createdAt: NOW },
      {
        id: "a1",
        role: "assistant",
        text: "A named block of text separated by a blank line.",
        createdAt: NOW,
      },
      { id: "u2", role: "user", text: "Give an example.", createdAt: NOW },
    ];
    expect(
      built(
        buildOllamaRequest({
          provider: "ollama-cloud",
          model: "gpt-oss:120b",
          messages: turns,
          delegate: false,
        }) as ReturnType<typeof buildAnthropicRequest>,
      ),
    ).toBe(fixture("ollama/request-multiturn.json").replace(/\n$/, ""));
    expect(
      built(
        buildDeepSeekRequest({
          model: "deepseek-flash",
          messages: [{ id: "m1", role: "user", text: "Hi", createdAt: NOW }],
          tools: true,
          delegate: false,
        }),
      ),
    ).toBe(fixture("deepseek/request-tools.json"));
  });

  it("keeps delegate false identical to the old call on every provider", () => {
    const messages = [user("Hello")];
    expect(
      built(
        buildAnthropicRequest({
          model: "claude-opus-5-5",
          messages,
          tools: true,
          vision: true,
          delegate: false,
        }),
      ),
    ).toBe(
      built(
        buildAnthropicRequest({
          model: "claude-opus-5-5",
          messages,
          tools: true,
          vision: true,
        }),
      ),
    );
    expect(
      built(
        buildOpenRouterRequest({
          model: "x",
          messages,
          tools: true,
          vision: true,
          delegate: false,
        }),
      ),
    ).toBe(
      built(buildOpenRouterRequest({ model: "x", messages, tools: true, vision: true })),
    );
    expect(
      built(
        buildDeepSeekRequest({
          model: "deepseek-flash",
          messages,
          tools: true,
          vision: true,
          delegate: false,
        }),
      ),
    ).toBe(
      built(
        buildDeepSeekRequest({
          model: "deepseek-flash",
          messages,
          tools: true,
          vision: true,
        }),
      ),
    );
    expect(
      built(
        buildOllamaRequest({
          provider: "ollama",
          model: "qwen3:8b",
          messages,
          tools: true,
          vision: true,
          delegate: false,
        }) as ReturnType<typeof buildAnthropicRequest>,
      ),
    ).toBe(
      built(
        buildOllamaRequest({
          provider: "ollama",
          model: "qwen3:8b",
          messages,
          tools: true,
          vision: true,
        }) as ReturnType<typeof buildAnthropicRequest>,
      ),
    );
  });
});

describe("stage 55 run: delegate loop behavior", () => {
  it("runs two delegate calls in one turn at the same time and returns only their final text", async () => {
    let releaseA: () => void = () => {};
    let releaseB: () => void = () => {};
    const deferredA = new Promise<void>((resolve) => {
      releaseA = resolve;
    });
    const deferredB = new Promise<void>((resolve) => {
      releaseB = resolve;
    });
    let bothStarted: () => void = () => {};
    const bothStartedPromise = new Promise<void>((resolve) => {
      bothStarted = resolve;
    });
    let pending = 0;
    let maxPending = 0;
    let mainCalls = 0;
    const startedTasks: string[] = [];
    const helperRequests: string[] = [];
    const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
      const body = JSON.parse(request.body) as {
        model: string;
        messages: Array<{ role: string; content: unknown }>;
      };
      if (body.model === "claude-opus-5-5") {
        mainCalls += 1;
        const stream =
          mainCalls === 1
            ? toolStream([
                { id: "d1", name: "delegate", input: { task: "Task A" } },
                { id: "d2", name: "delegate", input: { task: "Task B" } },
              ])
            : textStream("All done.");
        for (const event of okEvents(request, stream)) onEvent(event);
        return;
      }
      helperRequests.push(request.body);
      const task = String(body.messages[0]?.content ?? "");
      startedTasks.push(task);
      pending += 1;
      maxPending = Math.max(maxPending, pending);
      if (startedTasks.length === 2) bothStarted();
      await (task === "Task A" ? deferredA : deferredB);
      pending -= 1;
      for (const event of okEvents(request, textStream(`${task} answer`))) onEvent(event);
    };
    const { updates, onUpdate } = helperUpdates();
    const run = drain(
      runReply(
        mainConversation(),
        replyDeps(send, {
          helpers: { on: true, models: [HAIKU], catalog: {}, onUpdate },
        }),
      ),
    );
    await bothStartedPromise;
    expect(pending).toBe(2);
    expect(maxPending).toBe(2);
    expect(helperRequests).toHaveLength(2);
    expect(startedTasks.sort()).toEqual(["Task A", "Task B"]);
    expect(updates.some((update) => update.state === "running")).toBe(true);
    releaseA();
    releaseB();
    const { events, receipt } = await run;
    expect(receipt.calls).toHaveLength(2);
    const calls = finalDelegateCalls(events);
    expect(calls.map((call) => call.task)).toEqual(["Task A", "Task B"]);
    expect(calls.map((call) => call.content)).toEqual(["Task A answer", "Task B answer"]);
    expect(calls.every((call) => call.helper.state === "done")).toBe(true);
    expect(calls.every((call) => call.helper.steps === 0)).toBe(true);
    const done = updates.filter((update) => update.state === "done");
    expect(done).toHaveLength(2);
    expect(done.every((update) => update.model.id === "claude-haiku-5-5")).toBe(true);
    expect(done.every((update) => update.route.reason === "default")).toBe(true);
    expect(done[0]?.receipt?.route).toEqual({ reason: "default" });
    expect(done[0]?.receipt?.threadId).toBe(done[0]?.threadId);
  });

  it("returns HELPER_LIMIT for the fifth helper in a reply", async () => {
    let mainCalls = 0;
    let helperCalls = 0;
    const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
      const body = JSON.parse(request.body) as { model: string };
      if (body.model === "claude-opus-5-5") {
        mainCalls += 1;
        const stream =
          mainCalls === 1
            ? toolStream(
                [1, 2, 3, 4, 5].map((n) => ({
                  id: `d${n}`,
                  name: "delegate",
                  input: { task: `Task ${n}` },
                })),
              )
            : textStream("Done.");
        for (const event of okEvents(request, stream)) onEvent(event);
        return;
      }
      helperCalls += 1;
      for (const event of okEvents(request, textStream(`Answer ${helperCalls}`))) onEvent(event);
    };
    const { events } = await drain(
      runReply(
        mainConversation(),
        replyDeps(send, {
          helpers: { on: true, models: [HAIKU], catalog: {} },
        }),
      ),
    );
    expect(helperCalls).toBe(4);
    const calls = finalDelegateCalls(events);
    expect(calls).toHaveLength(4);
    expect(calls.every((call) => !call.isError)).toBe(true);
    const rounds = events
      .filter(
        (event): event is Extract<StreamEvent, { type: "tool_round" }> =>
          event.type === "tool_round",
      )
      .map((event) => event.rounds);
    const last = rounds[rounds.length - 1] ?? [];
    const allCalls = last.flatMap((round) => round.calls);
    const fifth = allCalls.find((call) => call.id === "d5");
    expect(fifth?.state).toBe("error");
    expect(fifth?.result.isError).toBe(true);
    const parsed = parseResult(fifth?.result.content ?? "");
    expect(parsed.status).toBe("error");
    expect(parsed.code).toBe("HELPER_LIMIT");
    expect(parsed.reason).toBe("This reply already used 4 helpers. Do the rest yourself.");
  });

  it("makes the final no-tools call at 20 helper steps with the exact limit message", async () => {
    let mainCalls = 0;
    let helperCalls = 0;
    const helperBodies: string[] = [];
    const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
      const body = JSON.parse(request.body) as {
        model: string;
        tools?: unknown[];
      };
      if (body.model === "claude-opus-5-5") {
        mainCalls += 1;
        const stream =
          mainCalls === 1
            ? toolStream([{ id: "d1", name: "delegate", input: { task: "Deep task" } }])
            : textStream("Main done.");
        for (const event of okEvents(request, stream)) onEvent(event);
        return;
      }
      helperCalls += 1;
      helperBodies.push(request.body);
      const withTools = Array.isArray(body.tools) && body.tools.length > 0;
      const stream =
        withTools && helperCalls <= HELPER_MAX_STEPS
          ? toolStream([{ id: `h${helperCalls}`, name: "list_files", input: {} }])
          : textStream("Limit answer.");
      for (const event of okEvents(request, stream)) onEvent(event);
    };
    const { updates, onUpdate } = helperUpdates();
    await drain(
      runReply(
        mainConversation(),
        replyDeps(send, {
          helpers: { on: true, models: [HAIKU], catalog: {}, onUpdate },
        }),
      ),
    );
    expect(helperCalls).toBe(HELPER_MAX_STEPS + 1);
    const lastBody = JSON.parse(helperBodies[helperBodies.length - 1]!) as {
      tools?: unknown;
      tool_choice?: unknown;
      system?: unknown;
      messages: Array<{ role: string; content: unknown }>;
    };
    const previousBody = JSON.parse(helperBodies[helperBodies.length - 2]!) as {
      tools?: unknown;
      system?: unknown;
    };
    expect(JSON.stringify(lastBody.tools)).toBe(JSON.stringify(previousBody.tools));
    expect(lastBody.system).toBe(previousBody.system);
    expect(lastBody.tool_choice).toEqual({ type: "none" });
    const lastMessage = lastBody.messages[lastBody.messages.length - 1]!;
    expect(lastMessage.role).toBe("user");
    expect(lastMessage.content).toBe(
      "You've reached your step limit. Reply now with what you found so far.",
    );
    const done = updates[updates.length - 1]!;
    expect(done.state).toBe("done");
    expect(done.steps).toBe(HELPER_MAX_STEPS);
    expect(done.text).toBe("Limit answer.");
  });

  it("cuts a long helper answer at 12,000 characters with the exact note", async () => {
    const longText = "x".repeat(HELPER_RESULT_MAX_CHARS) + "TAIL";
    let mainCalls = 0;
    const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
      const body = JSON.parse(request.body) as { model: string };
      if (body.model === "claude-opus-5-5") {
        mainCalls += 1;
        const stream =
          mainCalls === 1
            ? toolStream([{ id: "d1", name: "delegate", input: { task: "Long task" } }])
            : textStream("Short.");
        for (const event of okEvents(request, stream)) onEvent(event);
        return;
      }
      for (const event of okEvents(request, textStream(longText))) onEvent(event);
    };
    const { updates, onUpdate } = helperUpdates();
    const { events } = await drain(
      runReply(
        mainConversation(),
        replyDeps(send, {
          helpers: { on: true, models: [HAIKU], catalog: {}, onUpdate },
        }),
      ),
    );
    const delegate = finalDelegateCalls(events)[0]!;
    expect(delegate.content).toBe(
      `${"x".repeat(HELPER_RESULT_MAX_CHARS)}\n(cut: the helper's full answer is in its thread)`,
    );
    const done = updates.find((update) => update.state === "done")!;
    expect(done.text).toBe(longText);
  });

  it("returns HELPER_EMPTY and HELPER_FAILED with the provider's message in words", async () => {
    let mainCalls = 0;
    const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
      const body = JSON.parse(request.body) as {
        model: string;
        messages: Array<{ content: unknown }>;
      };
      if (body.model === "claude-opus-5-5") {
        mainCalls += 1;
        const stream =
          mainCalls === 1
            ? toolStream([
                { id: "d1", name: "delegate", input: { task: "Empty task" } },
                { id: "d2", name: "delegate", input: { task: "Fail task" } },
              ])
            : textStream("Recovered.");
        for (const event of okEvents(request, stream)) onEvent(event);
        return;
      }
      const task = String(body.messages[0]?.content ?? "");
      if (task === "Empty task") {
        for (const event of okEvents(request, textStream(""))) onEvent(event);
        return;
      }
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 500, requestId: "req_fail" });
      onEvent({
        type: "chunk",
        bytes: encoder.encode('{"error":{"type":"api_error","message":"boom"}}'),
      });
      onEvent({ type: "end" });
    };
    const { updates, onUpdate } = helperUpdates();
    const { events } = await drain(
      runReply(
        mainConversation(),
        replyDeps(send, {
          helpers: { on: true, models: [HAIKU], catalog: {}, onUpdate },
        }),
      ),
    );
    const calls = finalDelegateCalls(events);
    const empty = calls.find((call) => call.task === "Empty task")!;
    const failed = calls.find((call) => call.task === "Fail task")!;
    const emptyResult = parseResult(empty.content);
    expect(emptyResult.status).toBe("error");
    expect(emptyResult.code).toBe("HELPER_EMPTY");
    expect(empty.isError).toBe(true);
    expect(empty.helper.state).toBe("error");
    const failedResult = parseResult(failed.content);
    expect(failedResult.status).toBe("error");
    expect(failedResult.code).toBe("HELPER_FAILED");
    expect(failedResult.reason).toBe("boom");
    expect(failed.isError).toBe(true);
    expect(failed.helper.state).toBe("error");
    expect(updates.filter((update) => update.state === "error")).toHaveLength(2);
  });

  it("marks running helpers stopped when the reply is stopped", async () => {
    let helperStarted: () => void = () => {};
    const helperStartedPromise = new Promise<void>((resolve) => {
      helperStarted = resolve;
    });
    const send: ReplyDeps["send"] = (request, onEvent) => {
      const body = JSON.parse(request.body) as { model: string };
      if (body.model === "claude-opus-5-5") {
        const stream = toolStream([
          { id: "d1", name: "delegate", input: { task: "Slow task" } },
        ]);
        for (const event of okEvents(request, stream)) onEvent(event);
        return Promise.resolve();
      }
      helperStarted();
      return new Promise<void>(() => {});
    };
    const { updates, onUpdate } = helperUpdates();
    const session = createReplySession(
      mainConversation(),
      replyDeps(send, {
        helpers: { on: true, models: [HAIKU], catalog: {}, onUpdate },
      }),
    );
    let sawRunning = false;
    for (let index = 0; index < 20; index += 1) {
      const next = await session.next();
      if (next.done) break;
      if (next.value.type === "tool_round") {
        const calls = next.value.rounds.flatMap((round) => round.calls);
        if (calls.some((call) => call.name === "delegate" && call.helper?.state === "running")) {
          sawRunning = true;
          break;
        }
      }
    }
    await helperStartedPromise;
    expect(sawRunning).toBe(true);
    const stopped = session.stop("2026-12-16T10:00:05.000Z");
    expect(stopped.response.error?.kind).toBe("cancelled");
    expect(updates[updates.length - 1]?.state).toBe("stopped");
  });
});

describe("stage 55 Part C: helper threads in the chat file", () => {
  function helperReceipt(): Receipt {
    return {
      id: "r-h",
      provider: "anthropic",
      model: "claude-haiku-5-5",
      threadId: "helper-1",
      route: { reason: "default" },
      startedAt: NOW,
      finishedAt: NOW,
      request: {
        url: "https://api.anthropic.com/v1/messages",
        headers: { "content-type": "application/json" },
        body: "{}",
      },
      response: { status: 200, stopReason: "end_turn" },
      usage: { inputTokens: 10, outputTokens: 5 },
      cost: { actualCents: 0.1, priceFileDate: "2026-12-01" },
    };
  }

  function mainReceipt(): Receipt {
    return {
      id: "r-main",
      provider: "anthropic",
      model: "claude-opus-5-5",
      startedAt: NOW,
      finishedAt: NOW,
      request: {
        url: "https://api.anthropic.com/v1/messages",
        headers: { "content-type": "application/json" },
        body: "{}",
      },
      response: { status: 200, stopReason: "end_turn" },
      usage: { inputTokens: 10, outputTokens: 5 },
      cost: { actualCents: 0.4, priceFileDate: "2026-12-01" },
    };
  }

  function helperChat(): ChatFile {
    return {
      grapple: 2,
      id: "chat-helper",
      title: "Helper chat",
      createdAt: NOW,
      updatedAt: NOW,
      tools: { files: true },
      threads: [
        {
          id: "main",
          name: "main",
          head: "a1",
          forkedFrom: null,
          model: OPUS,
          createdAt: NOW,
          updatedAt: "2026-12-16T10:00:01.000Z",
        },
        {
          id: "side-1",
          name: "side",
          head: "s1",
          forkedFrom: "a1",
          model: OPUS,
          createdAt: NOW,
          updatedAt: "2026-12-16T10:00:02.000Z",
        },
        {
          id: "helper-1",
          name: "Read Target's return policy",
          head: "h2",
          forkedFrom: null,
          model: HAIKU,
          createdAt: "2026-12-16T10:00:03.000Z",
          updatedAt: "2026-12-16T10:00:04.000Z",
          helperOf: { threadId: "main", messageId: "a1" },
        },
      ],
      messages: [
        { id: "u1", parentId: null, role: "user", text: "Compare stores", createdAt: NOW },
        {
          id: "a1",
          parentId: "u1",
          role: "assistant",
          text: "Answer",
          createdAt: NOW,
          receiptId: "r-main",
          rounds: [
            {
              text: "",
              calls: [
                {
                  id: "call-1",
                  name: "delegate",
                  input: { task: "Read Target's return policy" },
                  result: { content: "90 days", isError: false },
                  state: "done",
                  helper: {
                    threadId: "helper-1",
                    model: HAIKU,
                    route: { reason: "default" },
                    state: "done",
                    steps: 2,
                  },
                },
              ],
            },
          ],
        },
        { id: "s1", parentId: "a1", role: "user", text: "Side question", createdAt: NOW },
        {
          id: "h1",
          parentId: null,
          role: "user",
          text: "Read Target's return policy",
          createdAt: NOW,
        },
        {
          id: "h2",
          parentId: "h1",
          role: "assistant",
          text: "90 days",
          createdAt: NOW,
          receiptId: "r-h",
        },
      ],
      receipts: { "r-main": mainReceipt(), "r-h": helperReceipt() },
    };
  }

  function serialized(chat: ChatFile): string {
    const result = serializeChat(chat);
    if (!result.ok) throw new Error(result.error.message);
    return result.text;
  }

  it("saves helperOf, a root first message, and a helper-only threadPath, and round-trips", () => {
    const chat = helperChat();
    const text = serialized(chat);
    const parsed = parseChat(text);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.chat.threads.find((thread) => thread.id === "helper-1")?.helperOf).toEqual({
      threadId: "main",
      messageId: "a1",
    });
    const path = threadPath(parsed.chat, "helper-1");
    expect(path.map((message) => message.id)).toEqual(["h1", "h2"]);
    expect(path[0]?.parentId).toBeNull();
    expect(parsed.chat.receipts["r-h"]?.route).toEqual({ reason: "default" });
    expect(parsed.chat.receipts["r-h"]?.threadId).toBe("helper-1");
    expect(serialized(parsed.chat)).toBe(text);
  });

  it("leaves helper threads out of thread lists and the Threads map", () => {
    const chat = helperChat();
    const withTwo = structuredClone(chat);
    withTwo.threads.push({
      id: "helper-2",
      name: "Read Costco's return policy",
      head: "h4",
      forkedFrom: null,
      model: HAIKU,
      createdAt: "2026-12-16T10:00:05.000Z",
      updatedAt: "2026-12-16T10:00:06.000Z",
      helperOf: { threadId: "main", messageId: "a1" },
    });
    expect(threadsForList(withTwo).map((thread) => thread.id)).toEqual(["main", "side-1"]);
    const summary = threadSummary(serialized(withTwo));
    expect(summary).toEqual([
      { id: "main", name: "main" },
      { id: "side-1", name: "side" },
    ]);
    expect(summary.every((item) => !("helper" in item))).toBe(true);
    const rings = threadMap(withTwo, "main").rings.map((ring) => ring.threadId);
    expect(rings).toContain("main");
    expect(rings).toContain("side-1");
    expect(rings).not.toContain("helper-1");
    expect(rings).not.toContain("helper-2");
  });

  it("rejects malformed helperOf", () => {
    const base = JSON.parse(serialized(helperChat())) as {
      threads: Array<Record<string, unknown>>;
    };
    for (const broken of [
      null,
      "bad",
      {},
      { threadId: "main" },
      { threadId: "main", messageId: "" },
      { threadId: 1, messageId: "a1" },
    ]) {
      const clone = structuredClone(base);
      clone.threads[2]!.helperOf = broken;
      const result = parseChat(JSON.stringify(clone));
      expect(result.ok, JSON.stringify(broken)).toBe(false);
    }
  });

  it("keeps helper threads when their sender thread is deleted", () => {
    const base = helperChat();
    const chat: ChatFile = {
      ...base,
      threads: base.threads.map((thread) =>
        thread.id === "helper-1"
          ? { ...thread, helperOf: { threadId: "side-1", messageId: "s1" } }
          : thread,
      ),
    };
    const { chat: remaining } = removeThread(chat, "side-1");
    expect(remaining.threads.map((thread) => thread.id)).toEqual(["main", "helper-1"]);
    expect(remaining.messages.map((message) => message.id)).toEqual(["u1", "a1", "h1", "h2"]);
    expect(remaining.receipts["r-h"]?.threadId).toBe("helper-1");
    const roundTrip = parseChat(serialized(remaining));
    expect(roundTrip.ok).toBe(true);
  });

  it("promotes a helper thread to main and clears helperOf", () => {
    const chat = helperChat();
    const messagesBefore = structuredClone(chat.messages);
    const promoted = promoteThread(chat, "helper-1");
    expect(promoted.threads[0]).toMatchObject({
      id: "helper-1",
      name: "main",
      forkedFrom: null,
    });
    expect(promoted.threads[0]?.helperOf).toBeUndefined();
    expect(promoted.threads[1]).toMatchObject({ id: "main", name: "former main" });
    expect(promoted.messages).toEqual(messagesBefore);
    expect(threadPath(promoted, "helper-1").map((message) => message.id)).toEqual(["h1", "h2"]);
    const roundTrip = parseChat(serialized(promoted));
    expect(roundTrip.ok).toBe(true);
  });
});
