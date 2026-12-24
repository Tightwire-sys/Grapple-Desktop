import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DEEPSEEK_MODELS, MODEL_CHOICES, modelLabel } from "./config";
import { chatFromConversation, conversationFromChat, parseChat, serializeChat } from "./chat-file";
import { describeError, describeErrorFor } from "./errors";
import type { SendEvent, SendRequest } from "./providers/send-events";
import { runReply } from "./run-reply";
import type { ToolHost } from "./tools/execute";
import type { Conversation, Message, Receipt } from "./types";

const NOW = "2026-12-16T02:00:00.000Z";
const encoder = new TextEncoder();

function fixture(name: string): string {
  return readFileSync(new URL(`../../tests/fixtures/deepseek/${name}`, import.meta.url), "utf8");
}

function message(id: string, role: Message["role"], text: string): Message {
  return { id, role, text, createdAt: NOW };
}

async function drain(
  conversation: Conversation,
  streams: string[],
  tools?: ToolHost,
  now = () => NOW,
): Promise<{ bodies: string[]; requests: SendRequest[]; text: string; receipt: Receipt }> {
  const bodies: string[] = [];
  const requests: SendRequest[] = [];
  let call = 0;
  let counter = 0;
  const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
    const index = call;
    call += 1;
    bodies.push(request.body);
    requests.push(request);
    onEvent({
      type: "request",
      url: request.url,
      headers: request.headers,
      body: request.body,
    });
    onEvent({ type: "head", status: 200, requestId: `req_${index + 1}` });
    onEvent({ type: "chunk", bytes: encoder.encode(streams[index] ?? streams[streams.length - 1] ?? "") });
    onEvent({ type: "end" });
  };
  let text = "";
  const generator = runReply(conversation, {
    now,
    sleep: async () => {},
    newId: () => `id-${++counter}`,
    send,
    ...(tools === undefined ? {} : { tools }),
  });
  let receipt: Receipt | undefined;
  for (;;) {
    const next = await generator.next();
    if (next.done) {
      receipt = next.value;
      break;
    }
    if (next.value.type === "text") text += next.value.text;
  }
  return { bodies, requests, text, receipt: receipt! };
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

describe("stage 40: model choices and labels", () => {
  it("adds DeepSeek Flash and DeepSeek V4 Pro to MODEL_CHOICES", () => {
    expect(DEEPSEEK_MODELS).toEqual([
      { id: "deepseek-flash", label: "DeepSeek Flash" },
      { id: "deepseek-v4-pro", label: "DeepSeek V4 Pro" },
    ]);
    expect(MODEL_CHOICES).toHaveLength(11);
    expect(MODEL_CHOICES.filter((choice) => choice.model.provider === "deepseek")).toEqual([
      { model: { provider: "deepseek", id: "deepseek-flash" }, label: "DeepSeek Flash" },
      { model: { provider: "deepseek", id: "deepseek-v4-pro" }, label: "DeepSeek V4 Pro" },
    ]);
    expect(modelLabel({ provider: "deepseek", id: "deepseek-flash" })).toBe("DeepSeek Flash");
    expect(modelLabel({ provider: "deepseek", id: "deepseek-v4-pro" })).toBe("DeepSeek V4 Pro");
  });
});

describe("stage 40: DeepSeek errors", () => {
  it("maps every status to its plain sentence", () => {
    expect(describeError("deepseek_401", "")).toBe(
      "DeepSeek didn't accept this key. Check it in Settings.",
    );
    expect(describeError("deepseek_402", "")).toBe(
      "Your DeepSeek balance is empty. Top up at platform.deepseek.com.",
    );
    expect(describeError("deepseek_400", "bad format")).toBe(
      "DeepSeek refused the request: bad format.",
    );
    expect(describeError("deepseek_422", "Invalid max_tokens")).toBe(
      "DeepSeek refused the request: Invalid max_tokens.",
    );
    expect(describeError("deepseek_429", "")).toBe(
      "DeepSeek is rate-limiting you. Wait a moment and try again.",
    );
    expect(describeError("deepseek_500", "")).toBe(
      "DeepSeek is having trouble. Try again shortly.",
    );
    expect(describeError("deepseek_503", "")).toBe(
      "DeepSeek is having trouble. Try again shortly.",
    );
  });

  it("maps HTTP statuses from a DeepSeek call through describeErrorFor", async () => {
    const cases: Array<[number, string, string]> = [
      [401, '{"error":{"message":"bad key"}}', "DeepSeek didn't accept this key. Check it in Settings."],
      [402, '{"error":{"message":"no balance"}}', "Your DeepSeek balance is empty. Top up at platform.deepseek.com."],
      [400, '{"error":{"message":"bad format"}}', "DeepSeek refused the request: bad format."],
      [422, '{"error":{"message":"invalid parameters"}}', "DeepSeek refused the request: invalid parameters."],
      [429, '{"error":{"message":"slow down"}}', "DeepSeek is rate-limiting you. Wait a moment and try again."],
      [500, '{"error":{"message":"server"}}', "DeepSeek is having trouble. Try again shortly."],
      [503, '{"error":{"message":"busy"}}', "DeepSeek is having trouble. Try again shortly."],
    ];
    for (const [status, body, sentence] of cases) {
      let counter = 0;
      const generator = runReply(
        { id: "c1", title: "Errors", model: { provider: "deepseek", id: "deepseek-flash" }, messages: [message("m1", "user", "Hi")] },
        {
          now: () => NOW,
          sleep: async () => {},
          newId: () => `id-${++counter}`,
          send: async (request, onEvent) => {
            onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
            onEvent({ type: "head", status, requestId: null });
            onEvent({ type: "chunk", bytes: encoder.encode(body) });
            onEvent({ type: "end" });
          },
        },
      );
      let result = await generator.next();
      while (!result.done) result = await generator.next();
      const receipt = result.value;
      expect(receipt.response.error, `status ${status}`).toBeTruthy();
      expect(receipt.response.status).toBe(status);
      expect(
        describeErrorFor(receipt, receipt.response.error!.kind, receipt.response.error!.message),
        `status ${status}`,
      ).toBe(sentence);
    }
  });

  it("keeps no_key plain too", () => {
    const receipt: Receipt = {
      id: "r1",
      provider: "deepseek",
      model: "deepseek-flash",
      startedAt: NOW,
      request: { url: "", headers: {}, body: "" },
      response: {},
    };
    expect(describeErrorFor(receipt, "deepseek_no_key", "")).toBe(
      "Add a DeepSeek key in Settings to use its models.",
    );
  });
});

describe("stage 40: DeepSeek runs and receipts", () => {
  it("streams a reply with exact request bytes, token split and cost", async () => {
    const conversation: Conversation = {
      id: "c1",
      title: "DeepSeek",
      model: { provider: "deepseek", id: "deepseek-flash" },
      messages: [message("m1", "user", "Hello")],
    };
    const { bodies, requests, text, receipt } = await drain(conversation, [fixture("stream-usage.sse")]);
    expect(text).toBe("Hi");
    expect(requests[0]?.url).toBe("https://api.deepseek.com/chat/completions");
    expect(requests[0]?.headers).toEqual([["content-type", "application/json"]]);
    expect(bodies[0]).toBe(fixture("request-plain.json").trimEnd());
    expect(receipt.provider).toBe("deepseek");
    expect(receipt.request.body).toBe(bodies[0]);
    expect(receipt.usage).toEqual({
      inputTokens: 1204,
      outputTokens: 388,
      cacheReadTokens: 512,
      cacheMissTokens: 692,
      reasoningTokens: 96,
    });
    expect(receipt.cost?.priceFileDate).toBe("2026-12-16");
    expect(receipt.cost?.actualCents).toBeCloseTo(0.0676272, 12);
  });

  it("keeps reasoning separate from the reply and on the receipt", async () => {
    const conversation: Conversation = {
      id: "c1",
      title: "Reasoning",
      model: { provider: "deepseek", id: "deepseek-flash" },
      messages: [message("m1", "user", "What is 2+2?")],
    };
    const { text, receipt } = await drain(conversation, [fixture("stream-reasoning.sse")]);
    expect(text).toBe("The answer is 4.");
    expect(receipt.reasoning).toBe("Let me think.");
  });

  it("runs a tool chat for several turns with reasoning_content sent back and no 400", async () => {
    const conversation: Conversation = {
      id: "c1",
      title: "Tools",
      model: { provider: "deepseek", id: "deepseek-flash" },
      tools: { files: true },
      messages: [message("m1", "user", "Read about.md")],
    };
    const { bodies, text, receipt } = await drain(
      conversation,
      [
        fixture("stream-tool-calls.sse"),
        fixture("stream-tool-calls.sse"),
        fixture("stream-reasoning.sse"),
      ],
      host(),
    );
    expect(bodies).toHaveLength(3);
    expect(text).toBe("The answer is 4.");
    for (const body of bodies.slice(1)) {
      expect(body).not.toContain('"type":"disabled"');
      const parsed = JSON.parse(body) as {
        messages: Array<{ role: string; reasoning_content?: string; tool_call_id?: string }>;
      };
      const assistant = parsed.messages.filter((item) => item.role === "assistant");
      expect(assistant.length).toBeGreaterThan(0);
      for (const turn of assistant) expect(turn.reasoning_content).toBeTruthy();
      expect(parsed.messages.some((item) => item.role === "tool" && item.tool_call_id)).toBe(true);
    }
    expect(receipt.calls).toHaveLength(3);
  });

  it("switches a Claude chat to DeepSeek with tools on and tries thinking first", async () => {
    const conversation: Conversation = {
      id: "c1",
      title: "Switched",
      model: { provider: "deepseek", id: "deepseek-flash" },
      tools: { files: true },
      messages: [
        message("m1", "user", "Hi"),
        message("m2", "assistant", "Hello from Claude"),
        message("m3", "user", "Now read about.md"),
      ],
    };
    const { bodies, receipt } = await drain(
      conversation,
      [fixture("stream-text.sse")],
      host(),
    );
    const body = JSON.parse(bodies[0]!) as {
      thinking?: { type: string };
      messages: Array<{ role: string; reasoning_content?: string }>;
    };
    expect(body.thinking).toBeUndefined();
    expect(bodies[0]).not.toContain('"thinking":{"type":"disabled"}');
    expect(body.messages.find((item) => item.role === "assistant")?.reasoning_content).toBe("");
    expect(receipt.response.error).toBeUndefined();
  });
});

describe("stage 40: reasoning in the chat file", () => {
  it("round-trips reasoning on an assistant message and keeps old files valid", () => {
    const chat = chatFromConversation({
      id: "chat-1",
      title: "Reasoning",
      createdAt: NOW,
      updatedAt: NOW,
      model: { provider: "deepseek", id: "deepseek-flash" },
      messages: [
        message("m1", "user", "Hi"),
        { ...message("m2", "assistant", "Hello"), reasoning: "Let me think." },
      ],
      receipts: {},
    });
    const text = serializeChat(chat);
    expect(text.ok).toBe(true);
    if (!text.ok) return;
    expect(text.text).toContain('"reasoning": "Let me think."');
    const parsed = parseChat(text.text);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.chat.messages[1]?.reasoning).toBe("Let me think.");
    const conversation = conversationFromChat(parsed.chat, "main");
    expect(conversation.messages[1]?.reasoning).toBe("Let me think.");

    const old: Message = message("m2", "assistant", "Hi");
    expect(old.reasoning).toBeUndefined();
  });
});
