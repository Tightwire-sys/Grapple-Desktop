import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { memoryPrompt } from "../memory";
import { systemText } from "../about";
import { toolsGuide } from "../tools/guide";
import type { SendEvent, SendRequest } from "./send-events";
import { runReply } from "../run-reply";
import type { Conversation, Message, Receipt, ReceiptMemory } from "../types";
import { buildAnthropicRequest } from "./anthropic";
import { buildOllamaRequest } from "./ollama";
import { buildOpenRouterRequest } from "./openrouter";

const NOW = "2026-12-16T10:00:00.000Z";
const encoder = new TextEncoder();

const FACTS = ["I write in American English.", "My defense is in April 2027."];
const PROMPT = memoryPrompt(FACTS)!;
const MEMORY: ReceiptMemory = { facts: FACTS.length, text: PROMPT };

const USER: Message = {
  id: "u1",
  role: "user",
  text: "Hello",
  createdAt: NOW,
};

function requestFixture(name: string): string {
  const text = readFileSync(
    new URL(`../../../tests/fixtures/${name}`, import.meta.url),
    "utf8",
  );
  return text.endsWith("\n") ? text.slice(0, -1) : text;
}

function textStream(text: string): string {
  return [
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","usage":{"input_tokens":5}}}\n\n',
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
    `event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":${JSON.stringify(text)}}}\n\n`,
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":2}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ].join("");
}

function toolStream(call: { id: string; name: string; input: unknown }): string {
  const json = JSON.stringify(call.input);
  return [
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","usage":{"input_tokens":5}}}\n\n',
    `event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":${JSON.stringify(call.id)},"name":${JSON.stringify(call.name)},"input":{}}}\n\n`,
    `event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":${JSON.stringify(json)}}}\n\n`,
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":2}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ].join("");
}

async function run(
  conversation: Conversation,
  streams: string[],
): Promise<{ bodies: string[]; receipt: Receipt }> {
  const bodies: string[] = [];
  let counter = 0;
  const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
    const index = bodies.length;
    bodies.push(request.body);
    onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
    onEvent({ type: "head", status: 200, requestId: `req_${index + 1}` });
    onEvent({ type: "chunk", bytes: encoder.encode(streams[index] ?? textStream("Done.")) });
    onEvent({ type: "end" });
  };
  const deps = {
    now: () => NOW,
    sleep: async () => {},
    newId: () => `id-${++counter}`,
    send,
    ...(conversation.tools?.files === true
      ? {
          tools: {
            list: async () => [],
            read: async () => "",
            write: async () => {},
            trash: async () => "trash",
            undoPut: async () => {},
            undoGet: async () => "",
            permission: async () => "allow" as const,
          },
        }
      : {}),
  };
  let receipt: Receipt | undefined;
  const generator = runReply(conversation, deps);
  for (;;) {
    const next = await generator.next();
    if (next.done) {
      receipt = next.value;
      break;
    }
  }
  return { bodies, receipt: receipt! };
}

describe("stage 39: request builders with memory", () => {
  it("matches the Anthropic memory golden fixture byte for byte", () => {
    const built = buildAnthropicRequest({
      model: "claude-opus-5-5",
      system: PROMPT,
      messages: [USER],
    });
    expect(built.ok).toBe(true);
    if (built.ok) {
      expect(built.request.body).toBe(requestFixture("anthropic/request-memory.json"));
    }
  });

  it("matches the OpenRouter memory golden fixture byte for byte", () => {
    const built = buildOpenRouterRequest({
      model: "deepseek/deepseek-v4",
      system: PROMPT,
      messages: [USER],
    });
    expect(built.ok).toBe(true);
    if (built.ok) {
      expect(built.request.body).toBe(requestFixture("openrouter/request-memory.json"));
    }
  });

  it("matches the Ollama memory golden fixture byte for byte", () => {
    const built = buildOllamaRequest({
      provider: "ollama",
      model: "gpt-4o-mini",
      system: PROMPT,
      messages: [USER],
    });
    expect(built.ok).toBe(true);
    if (built.ok) {
      expect(built.request.body).toBe(requestFixture("ollama/request-memory.json"));
    }
  });

  it("puts OpenRouter's and Ollama's memory into the first system message", () => {
    const or = buildOpenRouterRequest({
      model: "deepseek/deepseek-v4",
      system: PROMPT,
      messages: [USER],
    });
    expect(or.ok).toBe(true);
    if (or.ok) {
      const body = JSON.parse(or.request.body) as { messages: Array<{ role: string; content: string }> };
      expect(body.messages[0]).toEqual({ role: "system", content: PROMPT });
    }
    const ollama = buildOllamaRequest({
      provider: "ollama",
      model: "gpt-4o-mini",
      system: PROMPT,
      messages: [USER],
    });
    expect(ollama.ok).toBe(true);
    if (ollama.ok) {
      const body = JSON.parse(ollama.request.body) as { messages: Array<{ role: string; content: string }> };
      expect(body.messages[0]).toEqual({ role: "system", content: PROMPT });
    }
  });

  it("leaves every payload byte-identical when memory is empty or off", () => {
    const anthropicOff = buildAnthropicRequest({ model: "claude-opus-5-5", messages: [USER] });
    const anthropicEmpty = buildAnthropicRequest({
      model: "claude-opus-5-5",
      system: "",
      messages: [USER],
    });
    expect(anthropicOff.ok && anthropicEmpty.ok).toBe(true);
    if (anthropicOff.ok && anthropicEmpty.ok) {
      expect(anthropicEmpty.request.body).toBe(anthropicOff.request.body);
      expect(anthropicOff.request.body).toBe(
        '{"model":"claude-opus-5-5","max_tokens":128000,"stream":true,"messages":[{"role":"user","content":"Hello"}]}',
      );
    }

    const orOff = buildOpenRouterRequest({ model: "deepseek/deepseek-v4", messages: [USER] });
    const orEmpty = buildOpenRouterRequest({
      model: "deepseek/deepseek-v4",
      system: "",
      messages: [USER],
    });
    expect(orOff.ok && orEmpty.ok).toBe(true);
    if (orOff.ok && orEmpty.ok) {
      expect(orEmpty.request.body).toBe(orOff.request.body);
      expect(orOff.request.body).toBe(
        '{"model":"deepseek/deepseek-v4","messages":[{"role":"user","content":"Hello"}],"stream":true,"max_completion_tokens":16384}',
      );
    }

    const ollamaOff = buildOllamaRequest({
      provider: "ollama",
      model: "gpt-4o-mini",
      messages: [USER],
    });
    const ollamaEmpty = buildOllamaRequest({
      provider: "ollama",
      model: "gpt-4o-mini",
      system: "",
      messages: [USER],
    });
    expect(ollamaOff.ok && ollamaEmpty.ok).toBe(true);
    if (ollamaOff.ok && ollamaEmpty.ok) {
      expect(ollamaEmpty.request.body).toBe(ollamaOff.request.body);
      expect(ollamaOff.request.body).toBe(
        '{"model":"gpt-4o-mini","messages":[{"role":"user","content":"Hello"}],"stream":true,"options":{"num_predict":16384}}',
      );
    }
  });
});

describe("stage 39: memory on the wire and receipt", () => {
  it("sends memory to all three providers and records it on the receipt", async () => {
    const conversations: Conversation[] = [
      {
        id: "c-anthropic",
        title: "Memory",
        model: { provider: "anthropic", id: "claude-opus-5-5" },
        memory: MEMORY,
        messages: [USER],
      },
      {
        id: "c-openrouter",
        title: "Memory",
        model: { provider: "openrouter", id: "deepseek/deepseek-v4" },
        memory: MEMORY,
        messages: [USER],
      },
      {
        id: "c-ollama",
        title: "Memory",
        model: { provider: "ollama", id: "gpt-4o-mini" },
        memory: MEMORY,
        messages: [USER],
      },
    ];
    for (const conversation of conversations) {
      const { bodies, receipt } = await run(conversation, [textStream("Done.")]);
      expect(bodies).toHaveLength(1);
      expect(receipt.memory).toEqual(MEMORY);
      const parsed = JSON.parse(bodies[0]!) as {
        system?: string;
        messages: Array<{ role: string; content?: string }>;
      };
      if (conversation.model.provider === "anthropic") {
        expect(parsed.system).toBe(PROMPT);
      } else {
        expect(parsed.messages[0]).toEqual({ role: "system", content: PROMPT });
      }
    }
  });

  it("leaves the receipt and body without a memory field when memory is off", async () => {
    const { bodies, receipt } = await run(
      {
        id: "c1",
        title: "Memory off",
        model: { provider: "anthropic", id: "claude-opus-5-5" },
        memoryOff: true,
        messages: [USER],
      },
      [textStream("Done.")],
    );
    expect(receipt.memory).toBeUndefined();
    expect(bodies[0]).not.toContain("Grapple memory");
  });

  it("carries the same memory on tool follow-up calls", async () => {
    const { bodies, receipt } = await run(
      {
        id: "c1",
        title: "Tool follow-up",
        model: { provider: "anthropic", id: "claude-opus-5-5" },
        tools: { files: true },
        projectName: "Thesis",
        memory: MEMORY,
        messages: [USER],
      },
      [
        toolStream({ id: "toolu_1", name: "read_file", input: { path: "about.md" } }),
        textStream("Done."),
      ],
    );
    expect(bodies).toHaveLength(2);
    for (const body of bodies) {
      expect(JSON.parse(body).system).toBe(systemText(toolsGuide("Thesis", false), PROMPT));
    }
    expect(receipt.memory).toEqual(MEMORY);
    expect(receipt.calls).toHaveLength(2);
    expect(receipt.calls?.[1]?.request.body).toContain("Grapple memory");
  });
});
