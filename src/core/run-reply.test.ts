import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { runReply } from "./run-reply";
import type { ReplyDeps } from "./run-reply";
import type { Conversation, Message, Receipt } from "./types";
import type { SendEvent, SendRequest } from "./providers/send-events";
import type { StreamEvent } from "./providers/anthropic-stream";

const NOW = "2026-12-01T10:00:00.000Z";
const encoder = new TextEncoder();

function fixture(name: string): string {
  return readFileSync(new URL(`../../tests/fixtures/anthropic/${name}`, import.meta.url), "utf8");
}

function user(text: string): Message {
  return { id: "m1", role: "user", text, createdAt: NOW };
}

function conversation(model: Conversation["model"]): Conversation {
  return { id: "c1", title: "Chat", model, messages: [user("Hello")] };
}

function idSequence(): () => string {
  let next = 0;
  return () => `id-${++next}`;
}

function deps(overrides: Partial<ReplyDeps> = {}): ReplyDeps {
  return {
    now: () => NOW,
    sleep: async () => {},
    newId: idSequence(),
    send: async () => {},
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

describe("runReply", () => {
  it("runs the demo provider for a demo model", async () => {
    let sent = 0;
    const { events, receipt } = await drain(
      runReply(conversation({ provider: "demo", id: "grapple-demo" }), {
        ...deps({ send: async () => void (sent += 1) }),
      }),
    );

    expect(sent).toBe(0);
    expect(events.some((event) => event.type === "text")).toBe(true);
    expect(receipt.provider).toBe("demo");
    expect(receipt.model).toBe("grapple-demo");
  });

  it("runs the anthropic provider when one is selected", async () => {
    const calls: SendRequest[] = [];
    const scripted: (request: SendRequest) => SendEvent[] = (request) => [
      { type: "request", url: request.url, headers: [], body: request.body },
      { type: "head", status: 200, requestId: "req_TEST" },
      { type: "chunk", bytes: encoder.encode(fixture("stream-text.sse")) },
      { type: "end" },
    ];

    const { events, receipt } = await drain(
      runReply(conversation({ provider: "anthropic", id: "claude-opus-5-5" }), {
        ...deps({
          send: async (request: SendRequest, onEvent) => {
            calls.push(request);
            for (const event of scripted(request)) onEvent(event);
          },
        }),
      }),
    );

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://api.anthropic.com/v1/messages");
    expect(events.some((event) => event.type === "text")).toBe(true);
    expect(receipt.provider).toBe("anthropic");
    expect(receipt.model).toBe("claude-opus-5-5");
  });
});
