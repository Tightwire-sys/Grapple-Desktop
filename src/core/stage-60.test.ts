import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  effortForModelChange,
  effortFromBody,
  effortLevelsFor,
  applyEffort,
} from "./effort";
import type { EffortCatalog, EffortLevel } from "./effort";
import { asideConversation } from "./asides";
import { namingConversation } from "./chat-naming";
import {
  conversationFromChat,
  parseChat,
  serializeChat,
} from "./chat-file";
import type { ChatFile } from "./chat-file";
import { prepareHelper } from "./helpers/run-helper";
import { parseModels } from "./openrouter-models";
import { buildAnthropicRequest } from "./providers/anthropic";
import { buildDeepSeekRequest } from "./providers/deepseek";
import { buildOllamaRequest } from "./providers/ollama";
import { buildOpenRouterRequest } from "./providers/openrouter";
import type { ReplyDeps } from "./run-reply";
import type { SendEvent, SendRequest } from "./providers/send-events";
import type { Conversation, Message, ModelRef, Receipt } from "./types";

const NOW = "2026-12-18T10:00:00.000Z";
const SONNET: ModelRef = { provider: "anthropic", id: "claude-sonnet-5-5" };
const OPUS: ModelRef = { provider: "anthropic", id: "claude-opus-5-5" };
const HAIKU: ModelRef = { provider: "anthropic", id: "claude-haiku-5-5" };
const DEEPSEEK: ModelRef = { provider: "deepseek", id: "deepseek-flash" };
const OLLAMA_LOCAL: ModelRef = { provider: "ollama", id: "qwen3:8b" };
const OLLAMA_CLOUD: ModelRef = { provider: "ollama-cloud", id: "qwen3:8b" };
const encoder = new TextEncoder();

function user(text = "Hi"): Message {
  return { id: "u1", role: "user", text, createdAt: NOW };
}

function fixtureModels(): ReturnType<typeof parseModels> {
  return parseModels(
    readFileSync(`${process.cwd()}/tests/fixtures/openrouter/models.json`, "utf8"),
  );
}

describe("stage 60: effortLevelsFor", () => {
  it("gives Claude all three levels with each model's default", () => {
    expect(effortLevelsFor(SONNET)).toEqual({
      levels: ["low", "medium", "high"],
      defaultLabel: "high",
    });
    expect(effortLevelsFor(HAIKU)).toEqual({
      levels: ["low", "medium", "high"],
      defaultLabel: "medium",
    });
    expect(effortLevelsFor(OPUS)).toEqual({
      levels: ["low", "medium", "high"],
      defaultLabel: "medium",
    });
  });

  it("gives DeepSeek Low and High only, defaulting to High", () => {
    expect(effortLevelsFor(DEEPSEEK)).toEqual({
      levels: ["low", "high"],
      defaultLabel: "high",
    });
    expect(effortLevelsFor({ provider: "deepseek", id: "deepseek-v4-pro" })).toEqual({
      levels: ["low", "high"],
      defaultLabel: "high",
    });
  });

  it("reads OpenRouter support, levels and default from the models fixture", () => {
    const catalog: EffortCatalog = { openRouterModels: fixtureModels() };
    expect(
      effortLevelsFor({ provider: "openrouter", id: "perplexity/sonar-reasoning-pro" }, catalog),
    ).toEqual({ levels: ["low", "medium", "high"], defaultLabel: "high" });
    expect(
      effortLevelsFor({ provider: "openrouter", id: "x-ai/grok-4.7" }, catalog),
    ).toEqual({ levels: ["low", "high"], defaultLabel: null });
    expect(
      effortLevelsFor({ provider: "openrouter", id: "acme/foo-1" }, catalog),
    ).toBeNull();
  });

  it("offers all three for an OpenRouter reasoning model whose supported list is null", () => {
    const catalog: EffortCatalog = {
      openRouterModels: [
        {
          id: "acme/no-list",
          supportedParameters: ["reasoning"],
          reasoning: { supportedEfforts: null, defaultEffort: null },
        },
      ],
    };
    expect(effortLevelsFor({ provider: "openrouter", id: "acme/no-list" }, catalog)).toEqual({
      levels: ["low", "medium", "high"],
      defaultLabel: null,
    });
  });

  it("hides effort for an OpenRouter model whose supported list is missing or has no reasoning object", () => {
    const catalog: EffortCatalog = {
      openRouterModels: [
        {
          id: "acme/missing-list",
          supportedParameters: ["reasoning"],
          reasoning: { supportedEfforts: undefined, defaultEffort: null },
        },
        {
          id: "acme/no-reasoning",
          supportedParameters: ["reasoning"],
        },
      ],
    };
    expect(
      effortLevelsFor({ provider: "openrouter", id: "acme/missing-list" }, catalog),
    ).toBeNull();
    expect(
      effortLevelsFor({ provider: "openrouter", id: "acme/no-reasoning" }, catalog),
    ).toBeNull();
  });

  it("reads Ollama local thinking values and default, and hides it for [true,false] or cloud", () => {
    const catalog: EffortCatalog = {
      ollama: {
        "qwen3:8b": { thinkLevels: ["low", "medium", "high"], thinkDefault: "low" },
        "other:latest": { thinkLevels: [], thinkDefault: null },
      },
    };
    expect(effortLevelsFor(OLLAMA_LOCAL, catalog)).toEqual({
      levels: ["low", "medium", "high"],
      defaultLabel: "low",
    });
    expect(effortLevelsFor({ provider: "ollama", id: "other:latest" }, catalog)).toBeNull();
    expect(effortLevelsFor(OLLAMA_CLOUD, catalog)).toBeNull();
    expect(
      effortLevelsFor({ provider: "ollama", id: "gpt-oss:cloud" }, catalog),
    ).toBeNull();
    expect(
      effortLevelsFor(
        OLLAMA_LOCAL,
        { ollama: { "qwen3:8b": { thinkLevels: ["true", "false"], thinkDefault: null } } },
      ),
    ).toBeNull();
  });

  it("returns null for models with no effort setting", () => {
    expect(effortLevelsFor({ provider: "demo", id: "grapple-demo" })).toBeNull();
    expect(effortLevelsFor({ provider: "anthropic", id: "unknown-claude" })).toBeNull();
  });
});

describe("stage 60: effortForModelChange", () => {
  it("keeps a level the new model offers and resets otherwise", () => {
    expect(effortForModelChange("low", DEEPSEEK)).toBe("low");
    expect(effortForModelChange("medium", DEEPSEEK)).toBeUndefined();
    expect(effortForModelChange("low", { provider: "demo", id: "grapple-demo" })).toBeUndefined();
    expect(effortForModelChange(undefined, SONNET)).toBeUndefined();
  });
});

describe("stage 60: exact bodies at Low", () => {
  const messages = [user()];

  it("Claude sends output_config.effort", () => {
    const built = buildAnthropicRequest({
      model: OPUS.id,
      messages,
      effort: "low",
    });
    if (!built.ok) throw new Error(built.error.message);
    expect(built.request.body).toBe(
      JSON.stringify({
        model: "claude-opus-5-5",
        max_tokens: 128000,
        stream: true,
        messages: [{ role: "user", content: "Hi" }],
        output_config: { effort: "low" },
      }),
    );
  });

  it("DeepSeek sends top-level reasoning_effort", () => {
    const built = buildDeepSeekRequest({
      model: "deepseek-flash",
      messages,
      effort: "low",
    });
    if (!built.ok) throw new Error(built.error.message);
    expect(built.request.body).toBe(
      JSON.stringify({
        model: "deepseek-flash",
        messages: [{ role: "user", content: "Hi" }],
        stream: true,
        stream_options: { include_usage: true },
        max_tokens: 16384,
        reasoning_effort: "low",
      }),
    );
  });

  it("OpenRouter sends reasoning.effort", () => {
    const built = buildOpenRouterRequest({
      model: "acme/model",
      messages,
      effort: "low",
    });
    if (!built.ok) throw new Error(built.error.message);
    expect(built.request.body).toBe(
      JSON.stringify({
        model: "acme/model",
        messages: [{ role: "user", content: "Hi" }],
        stream: true,
        max_completion_tokens: 16384,
        reasoning: { effort: "low" },
      }),
    );
  });

  it("Ollama local sends think as a string, and Ollama Cloud sends nothing", () => {
    const local = buildOllamaRequest({
      provider: "ollama",
      model: "llama3.3:70b",
      messages,
      effort: "low",
    });
    if (!local.ok) throw new Error(local.error.message);
    expect(local.request.body).toBe(
      JSON.stringify({
        model: "llama3.3:70b",
        messages: [{ role: "user", content: "Hi" }],
        stream: true,
        options: { num_predict: 16384 },
        think: "low",
      }),
    );
    const cloud = buildOllamaRequest({
      provider: "ollama-cloud",
      model: "gpt-oss:120b",
      messages,
      effort: "low",
    });
    if (!cloud.ok) throw new Error(cloud.error.message);
    expect(cloud.request.body).not.toContain("think");
  });

  it("applyEffort adds exactly the provider field and adds nothing for Default", () => {
    const base = { model: "x" };
    expect(applyEffort(base, "anthropic", "high")).toEqual({
      model: "x",
      output_config: { effort: "high" },
    });
    expect(applyEffort(base, "deepseek", "low")).toEqual({
      model: "x",
      reasoning_effort: "low",
    });
    expect(applyEffort(base, "openrouter", "medium")).toEqual({
      model: "x",
      reasoning: { effort: "medium" },
    });
    expect(applyEffort(base, "ollama", "high")).toEqual({
      model: "x",
      think: "high",
    });
    expect(applyEffort(base, "anthropic", null)).toEqual(base);
    expect(applyEffort(base, "ollama-cloud", "high")).toEqual(base);
  });

  it("default bodies stay free of effort fields", () => {
    const bodies = [
      buildAnthropicRequest({ model: OPUS.id, messages }),
      buildDeepSeekRequest({ model: "deepseek-flash", messages }),
      buildOpenRouterRequest({ model: "acme/model", messages }),
      buildOllamaRequest({ provider: "ollama", model: "llama3.3:70b", messages }),
    ];
    for (const built of bodies) {
      if (!built.ok) throw new Error(built.error.message);
      expect(built.request.body).not.toMatch(/output_config|reasoning_effort|"reasoning"|"think"/);
    }
  });
});

describe("stage 60: effortFromBody", () => {
  it("reads each provider's recorded field and ignores Default", () => {
    expect(
      effortFromBody("anthropic", JSON.stringify({ output_config: { effort: "low" } })),
    ).toBe("low");
    expect(effortFromBody("deepseek", JSON.stringify({ reasoning_effort: "high" }))).toBe("high");
    expect(
      effortFromBody("openrouter", JSON.stringify({ reasoning: { effort: "medium" } })),
    ).toBe("medium");
    expect(effortFromBody("ollama", JSON.stringify({ think: "low" }))).toBe("low");
    expect(effortFromBody("anthropic", "{}")).toBeNull();
    expect(effortFromBody("deepseek", "not json")).toBeNull();
    expect(effortFromBody("ollama-cloud", JSON.stringify({ think: "low" }))).toBeNull();
  });
});

describe("stage 60: what never gets effort", () => {
  function okAnthropicStream(text: string): string {
    return [
      'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_TEST","usage":{"input_tokens":10}}}\n\n',
      'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
      `event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":${JSON.stringify(text)}}}\n\n`,
      'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
      'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":3}}\n\n',
      'event: message_stop\ndata: {"type":"message_stop"}\n\n',
    ].join("");
  }

  it("asides carry low effort while naming requests carry no effort", () => {
    const aside = asideConversation({
      id: "c1",
      title: "Chat",
      model: HAIKU,
      messageId: "m1",
      createdAt: NOW,
      replyText: "A reply.",
      passage: "A reply.",
      question: "Why?",
    });
    expect(aside.effort).toBe("low");
    expect(aside.maxOutputTokens).toBe(150);
    const asideBuilt = buildAnthropicRequest({
      model: HAIKU.id,
      system: aside.system,
      messages: aside.messages,
      ...(aside.maxOutputTokens === undefined ? {} : { maxTokens: aside.maxOutputTokens }),
      ...(aside.effort === undefined ? {} : { effort: aside.effort }),
    });
    if (!asideBuilt.ok) throw new Error(asideBuilt.error.message);
    expect(JSON.parse(asideBuilt.request.body)).toMatchObject({
      max_tokens: 150,
      output_config: { effort: "low" },
    });

    const naming = namingConversation({
      id: "c1",
      title: "Chat",
      model: HAIKU,
      messageId: "m1",
      createdAt: NOW,
      messageText: "Hello",
      replyText: "Hi",
    });
    expect(naming.effort).toBeUndefined();
    const namingBuilt = buildAnthropicRequest({
      model: HAIKU.id,
      system: naming.system,
      messages: naming.messages,
      ...(naming.effort === undefined ? {} : { effort: naming.effort }),
    });
    if (!namingBuilt.ok) throw new Error(namingBuilt.error.message);
    expect(namingBuilt.request.body).not.toContain("output_config");
  });

  it("helpers never copy their parent's effort", async () => {
    const bodies: string[] = [];
    const send: ReplyDeps["send"] = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
      bodies.push(request.body);
      const events: SendEvent[] = [
        { type: "request", url: request.url, headers: request.headers, body: request.body },
        { type: "head", status: 200, requestId: "req_HELPER" },
        { type: "chunk", bytes: encoder.encode(okAnthropicStream("Helper answer.")) },
        { type: "end" },
      ];
      for (const event of events) onEvent(event);
    };
    const parent: Conversation = {
      id: "c1",
      title: "Chat",
      model: OPUS,
      effort: "low",
      tools: { files: true },
      messages: [user("Do the task")],
    };
    const prepared = prepareHelper({
      callId: "d1",
      task: "Find something",
      parent,
      web: false,
      deps: {
        now: () => NOW,
        sleep: async () => {},
        newId: () => "id-1",
        send,
        helpers: {
          on: true,
          models: [HAIKU],
          catalog: {},
        },
      },
    });
    const outcome = await prepared.run();
    expect(outcome.state).toBe("done");
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).not.toContain("output_config");
  });
});

describe("stage 60: chat file storage", () => {
  function baseChat(extra: Partial<ChatFile> = {}): ChatFile {
    return {
      grapple: 2,
      id: "c1",
      title: "Chat",
      createdAt: NOW,
      updatedAt: NOW,
      threads: [
        {
          id: "main",
          name: "main",
          head: null,
          forkedFrom: null,
          model: SONNET,
          createdAt: NOW,
          updatedAt: NOW,
        },
      ],
      messages: [],
      receipts: {},
      ...extra,
    };
  }

  it("round-trips effort next to the thread's model and into the conversation", () => {
    const chat: ChatFile = baseChat({
      threads: [
        {
          id: "main",
          name: "main",
          head: null,
          forkedFrom: null,
          model: SONNET,
          effort: "low",
          createdAt: NOW,
          updatedAt: NOW,
        },
      ],
    });
    const serialized = serializeChat(chat);
    if (!serialized.ok) throw new Error(serialized.error.message);
    expect(serialized.text).toContain('"effort": "low"');
    const parsed = parseChat(serialized.text);
    if (!parsed.ok) throw new Error(parsed.error.message);
    expect(parsed.chat.threads[0]?.effort).toBe("low");
    expect(conversationFromChat(parsed.chat, "main").effort).toBe("low");
  });

  it("leaves a file without effort byte for byte and rejects an invalid level", () => {
    const fixture = readFileSync(
      `${process.cwd()}/tests/fixtures/chat-v2-branched.grapple.json`,
      "utf8",
    );
    const parsed = parseChat(fixture);
    if (!parsed.ok) throw new Error(parsed.error.message);
    expect(parsed.chat.threads[0]?.effort).toBeUndefined();
    const back = serializeChat(parsed.chat);
    if (!back.ok) throw new Error(back.error.message);
    expect(back.text).toBe(fixture);

    const broken = JSON.parse(fixture) as { threads: Array<Record<string, unknown>> };
    broken.threads[0]!.effort = "extreme";
    expect(parseChat(JSON.stringify(broken)).ok).toBe(false);
  });

  it("keeps new chats at Default", () => {
    expect(conversationFromChat(baseChat(), "main").effort).toBeUndefined();
  });
});

describe("stage 60: CSS and fixture", () => {
  it("has section 53 in readout.css", () => {
    const css = readFileSync(`${process.cwd()}/src/ui/styles/readout.css`, "utf8");
    expect(css).toContain(".rd-effort");
    expect(css).toContain(".rd-effort-menu");
  });

  it("keeps the effort menu in flow so the positioner measures its height", () => {
    const css = readFileSync(`${process.cwd()}/src/ui/styles/readout.css`, "utf8");
    const start = css.indexOf(".rd-effort-menu {");
    expect(start).toBeGreaterThanOrEqual(0);
    const rule = css.slice(start, css.indexOf("}", start));
    expect(rule).toContain("position: relative");
    expect(rule).not.toContain("position: absolute");
  });
});

// Keep the type imported for the catalog contract.
const levels: EffortLevel[] = ["low", "medium", "high"];
void levels;
void (null as unknown as Receipt);
