import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildDeepSeekRequest } from "./providers/deepseek";
import { toolsGuide } from "./tools/guide";
import type { SendEvent, SendRequest } from "./providers/send-events";
import { runReply } from "./run-reply";
import type { ToolHost } from "./tools/execute";
import type { Conversation, Message, Receipt } from "./types";

const NOW = "2026-12-16T02:00:00.000Z";
const encoder = new TextEncoder();

function fixture(name: string): string {
  return readFileSync(`${process.cwd()}/tests/fixtures/deepseek/${name}`, "utf8");
}

function guidedFixture(name: string): string {
  const body = JSON.parse(fixture(name).replace(/\n$/, "")) as {
    messages: Array<Record<string, unknown>>;
  };
  body.messages.unshift({ role: "system", content: toolsGuide("", false) });
  return JSON.stringify(body);
}

function message(
  id: string,
  role: Message["role"],
  text: string,
  extra: Partial<Message> = {},
): Message {
  return { id, role, text, createdAt: NOW, ...extra };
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

interface FakeResponse {
  status: number;
  sse?: string;
  body?: string;
}

async function drain(
  conversation: Conversation,
  responses: FakeResponse[],
  withTools = true,
): Promise<{ bodies: string[]; text: string; receipt: Receipt }> {
  const bodies: string[] = [];
  let call = 0;
  let counter = 0;
  const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
    const index = call;
    call += 1;
    bodies.push(request.body);
    const response = responses[index] ?? responses[responses.length - 1]!;
    onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
    onEvent({ type: "head", status: response.status, requestId: `req_${index + 1}` });
    onEvent({
      type: "chunk",
      bytes: encoder.encode(response.sse ?? response.body ?? ""),
    });
    onEvent({ type: "end" });
  };
  let text = "";
  const generator = runReply(conversation, {
    now: () => NOW,
    sleep: async () => {},
    newId: () => `id-${++counter}`,
    send,
    ...(withTools ? { tools: host() } : {}),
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
  return { bodies, text, receipt: receipt! };
}

function mixedConversation(): Conversation {
  return {
    id: "c1",
    title: "Mixed",
    model: { provider: "deepseek", id: "deepseek-flash" },
    tools: { files: true },
    messages: [
      message("m1", "user", "Hi"),
      message("m2", "assistant", "Hello!"),
      message("m3", "user", "Again"),
    ],
  };
}

describe("stage 42: DeepSeek thinking in mixed chats", () => {
  it("matches the empty-reasoning first-try fixture with no thinking key", () => {
    const built = buildDeepSeekRequest({
      model: "deepseek-flash",
      messages: mixedConversation().messages,
      tools: true,
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.request.body).toBe(fixture("request-empty-reasoning.json").replace(/\n$/, ""));
    const body = JSON.parse(built.request.body) as {
      thinking?: unknown;
      messages: Array<Record<string, unknown>>;
    };
    expect(body.thinking).toBeUndefined();
    expect(body.messages[1]).toMatchObject({
      role: "assistant",
      content: "Hello!",
      reasoning_content: "",
    });
  });

  it("can build today's thinking-off fallback fixture directly", () => {
    const built = buildDeepSeekRequest({
      model: "deepseek-flash",
      messages: mixedConversation().messages,
      tools: true,
      thinkingOff: true,
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.request.body).toBe(fixture("request-thinking-off.json").replace(/\n$/, ""));
  });

  it("fills empty reasoning_content on every missing turn, including tool calls and final text", () => {
    const built = buildDeepSeekRequest({
      model: "deepseek-flash",
      tools: true,
      messages: [
        message("m1", "user", "Hi"),
        message("m2", "assistant", "", {
          rounds: [
            {
              text: "",
              calls: [
                {
                  id: "call_1",
                  name: "read_file",
                  input: { path: "about.md" },
                  result: { content: "# About", isError: false },
                  state: "done",
                },
              ],
            },
          ],
        }),
        message("m3", "user", "Again"),
        message("m4", "assistant", "Other model final"),
        message("m5", "user", "More"),
      ],
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const body = JSON.parse(built.request.body) as {
      messages: Array<Record<string, unknown>>;
    };
    const assistants = body.messages.filter((m) => m.role === "assistant");
    expect(assistants).toHaveLength(2);
    for (const assistant of assistants) expect(assistant.reasoning_content).toBe("");
  });

  it("sends the fallback once on a matching 400 and records both calls in order", async () => {
    const sse = fixture("stream-usage.sse");
    const { bodies, text, receipt } = await drain(mixedConversation(), [
      { status: 400, body: fixture("error-reasoning-400.json") },
      { status: 200, sse },
    ]);
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toBe(guidedFixture("request-empty-reasoning.json"));
    expect(bodies[1]).toBe(guidedFixture("request-thinking-off.json"));
    expect(text).toBe("Hi");
    expect(receipt.response.error).toBeUndefined();
    expect(receipt.response.status).toBe(200);
    expect(receipt.calls).toHaveLength(2);
    expect(receipt.calls?.[0]?.response.status).toBe(400);
    expect(receipt.calls?.[0]?.response.raw).toBe(fixture("error-reasoning-400.json"));
    expect(receipt.calls?.[0]?.cost?.actualCents).toBe(0);
    expect(receipt.calls?.[1]?.response.status).toBe(200);
    expect(receipt.calls?.[1]?.request.body).toBe(bodies[1]);
    expect(receipt.cost?.actualCents).toBeGreaterThan(0);
  });

  it("keeps both retry calls in order through a tool round", async () => {
    const { bodies, receipt } = await drain(mixedConversation(), [
      { status: 400, body: fixture("error-reasoning-400.json") },
      { status: 200, sse: fixture("stream-tool-calls.sse") },
      { status: 200, sse: fixture("stream-usage.sse") },
    ]);
    expect(bodies).toHaveLength(3);
    expect(receipt.calls?.map((item) => item.response.status)).toEqual([400, 200, 200]);
    expect(receipt.calls?.[0]?.response.raw).toBe(fixture("error-reasoning-400.json"));
    expect(receipt.calls?.[0]?.cost?.actualCents).toBe(0);
  });

  it("does not fall back on a 400 about something else", async () => {
    const { bodies, receipt } = await drain(mixedConversation(), [
      { status: 400, body: '{"error":{"message":"bad format"}}' },
    ]);
    expect(bodies).toHaveLength(1);
    expect(receipt.response.status).toBe(400);
    expect(receipt.response.error?.kind).toBe("deepseek_400");
    expect(receipt.calls).toBeUndefined();
  });

  it("does not fall back on a 401 even if the body mentions reasoning_content", async () => {
    const { bodies, receipt } = await drain(mixedConversation(), [
      { status: 401, body: '{"error":{"message":"reasoning_content unauthorized"}}' },
    ]);
    expect(bodies).toHaveLength(1);
    expect(receipt.response.status).toBe(401);
    expect(receipt.response.error?.kind).toBe("deepseek_401");
  });

  it("tries thinking first on each mixed call because the outcome is not remembered", async () => {
    const sse = fixture("stream-text.sse");
    const first = await drain(mixedConversation(), [
      { status: 400, body: fixture("error-reasoning-400.json") },
      { status: 200, sse },
    ]);
    const second = await drain(mixedConversation(), [{ status: 200, sse }]);
    expect(first.bodies[0]).toBe(guidedFixture("request-empty-reasoning.json"));
    expect(second.bodies).toHaveLength(1);
    expect(second.bodies[0]).toBe(guidedFixture("request-empty-reasoning.json"));
  });
});
