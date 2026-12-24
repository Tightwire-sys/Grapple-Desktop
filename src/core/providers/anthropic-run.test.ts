import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { STREAM_END_GRACE_MS } from "../config";
import type { Conversation, Message, Receipt } from "../types";
import type { StreamEvent } from "./anthropic-stream";
import { runAnthropic } from "./anthropic-run";
import type { SendEvent, SendRequest } from "./send-events";

const encoder = new TextEncoder();

function fixture(name: string): string {
  return readFileSync(new URL(`../../../tests/fixtures/anthropic/${name}`, import.meta.url), "utf8");
}

function message(role: Message["role"], text: string, id: string): Message {
  return { id, role, text, createdAt: "2026-12-01T09:59:00.000Z" };
}

function conversation(messages: Message[] = [message("user", "Hello", "m1")]): Conversation {
  return {
    id: "conversation-1",
    title: "Test",
    model: { provider: "anthropic", id: "claude-opus-5-5" },
    messages,
  };
}

const NOW = "2026-12-01T10:00:00.000Z";

interface SendCall {
  request: SendRequest;
  events: SendEvent[];
}

function scriptedSend(script: (request: SendRequest) => SendEvent[]): {
  calls: SendCall[];
  send: (request: SendRequest, onEvent: (event: SendEvent) => void) => Promise<void>;
} {
  const calls: SendCall[] = [];
  return {
    calls,
    async send(request, onEvent) {
      const events = script(request);
      calls.push({ request, events });
      for (const event of events) onEvent(event);
    },
  };
}

function textStream(name = "stream-text.sse"): SendEvent[] {
  return [
    { type: "request", url: "https://api.anthropic.com/v1/messages", headers: [], body: "sent" },
    { type: "head", status: 200, requestId: "req_TEST_1" },
    { type: "chunk", bytes: encoder.encode(fixture(name)) },
    { type: "end" },
  ];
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

describe("runAnthropic", () => {
  it("builds the request and sends it with the config timeouts", async () => {
    const fake = scriptedSend(() => textStream());
    const { events, receipt } = await drain(
      runAnthropic({
        conversation: conversation(),
        ids: { receiptId: "receipt-1", sendId: "send-1" },
        now: () => NOW,
        send: fake.send,
      }),
    );

    expect(fake.calls).toHaveLength(1);
    const request = fake.calls[0]?.request;
    expect(request?.sendId).toBe("send-1");
    expect(request?.provider).toBe("anthropic");
    expect(request?.url).toBe("https://api.anthropic.com/v1/messages");
    expect(request?.headers).toEqual([
      ["content-type", "application/json"],
      ["anthropic-version", "2026-10-21"],
    ]);
    expect(request?.connectTimeoutMs).toBe(15000);
    expect(request?.idleTimeoutMs).toBe(60000);
    const body = JSON.parse(request?.body ?? "{}") as {
      model?: string;
      stream?: boolean;
      messages?: { role: string; content: string }[];
    };
    expect(body.model).toBe("claude-opus-5-5");
    expect(body.stream).toBe(true);
    expect(body.messages).toEqual([{ role: "user", content: "Hello" }]);
    expect(events[events.length - 1]).toEqual({ type: "done" });
    expect(receipt.provider).toBe("anthropic");
    expect(receipt.finishedAt).toBe(NOW);
  });

  it("takes the receipt request from the Request event, not from what TS built", async () => {
    const fake = scriptedSend(() => [
      { type: "request", url: "https://sent.example/v1", headers: [["a", "b"]], body: "SENT" },
      { type: "head", status: 200, requestId: "req_1" },
      { type: "chunk", bytes: encoder.encode(fixture("stream-text.sse")) },
      { type: "end" },
    ]);
    const { receipt } = await drain(
      runAnthropic({
        conversation: conversation(),
        ids: { receiptId: "receipt-1", sendId: "send-1" },
        now: () => NOW,
        send: fake.send,
      }),
    );

    expect(receipt.request).toEqual({
      url: "https://sent.example/v1",
      headers: { a: "b" },
      body: "SENT",
    });
    expect(receipt.response.status).toBe(200);
    expect(receipt.response.requestId).toBe("req_1");
  });

  it("gives the same events and receipt when the stream is split at every byte", async () => {
    const whole = await drain(
      runAnthropic({
        conversation: conversation(),
        ids: { receiptId: "receipt-1", sendId: "send-1" },
        now: () => NOW,
        send: scriptedSend(() => textStream()).send,
      }),
    );

    const text = fixture("stream-text.sse");
    const bytes = Array.from(encoder.encode(text));
    for (let offset = 0; offset <= bytes.length; offset++) {
      const head = [
        { type: "request", url: "https://api.anthropic.com/v1/messages", headers: [], body: "sent" },
        { type: "head", status: 200, requestId: "req_TEST_1" },
      ] satisfies SendEvent[];
      const chunks = [
        { type: "chunk", bytes: new Uint8Array(bytes.slice(0, offset)) },
        { type: "chunk", bytes: new Uint8Array(bytes.slice(offset)) },
      ] satisfies SendEvent[];
      const split = await drain(
        runAnthropic({
          conversation: conversation(),
          ids: { receiptId: "receipt-1", sendId: "send-1" },
          now: () => NOW,
          send: scriptedSend(() => [...head, ...chunks, { type: "end" }]).send,
        }),
      );
      expect(split.events, `split at byte ${offset}`).toEqual(whole.events);
      expect(split.receipt, `split at byte ${offset}`).toEqual(whole.receipt);
    }
  });

  it("turns a 529 overloaded_error body into that error", async () => {
    const body = JSON.stringify({
      type: "error",
      error: { type: "overloaded_error", message: "Overloaded" },
    });
    const { events, receipt } = await drain(
      runAnthropic({
        conversation: conversation(),
        ids: { receiptId: "receipt-1", sendId: "send-1" },
        now: () => NOW,
        send: scriptedSend((request) => [
          { type: "request", url: request.url, headers: [], body: request.body },
          { type: "head", status: 529, requestId: "req_529" },
          { type: "chunk", bytes: encoder.encode(body) },
          { type: "end" },
        ]).send,
      }),
    );

    expect(events).toEqual([
      { type: "error", kind: "overloaded_error", message: "Overloaded" },
    ]);
    expect(receipt.response.status).toBe(529);
    expect(receipt.response.error).toEqual({
      kind: "overloaded_error",
      message: "Overloaded",
    });
  });

  it("falls back to http_<status> when an error body does not parse", async () => {
    const { events, receipt } = await drain(
      runAnthropic({
        conversation: conversation(),
        ids: { receiptId: "receipt-1", sendId: "send-1" },
        now: () => NOW,
        send: scriptedSend((request) => [
          { type: "request", url: request.url, headers: [], body: request.body },
          { type: "head", status: 500, requestId: null },
          { type: "chunk", bytes: encoder.encode("<html>nope</html>") },
          { type: "end" },
        ]).send,
      }),
    );

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "error", kind: "http_500" });
    expect(receipt.response.error?.kind).toBe("http_500");
  });

  it("turns a Rust timeout error mid-stream into a timeout error with unknown output", async () => {
    const start = encoder.encode(
      'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_TEST_text","usage":{"input_tokens":12}}}\n\n',
    );
    const { events, receipt } = await drain(
      runAnthropic({
        conversation: conversation(),
        ids: { receiptId: "receipt-1", sendId: "send-1" },
        now: () => NOW,
        send: scriptedSend((request) => [
          { type: "request", url: request.url, headers: [], body: request.body },
          { type: "head", status: 200, requestId: null },
          { type: "chunk", bytes: start },
          { type: "error", error: { kind: "timeout", message: "The request timed out." } },
        ]).send,
      }),
    );

    expect(events[events.length - 1]).toEqual({
      type: "error",
      kind: "timeout",
      message: "The request timed out.",
    });
    expect(receipt.usage?.inputTokens).toBe(12);
    expect(receipt.usage?.outputTokens).toBeUndefined();
  });

  it("keeps the request empty when Rust reports an error before sending", async () => {
    const { events, receipt } = await drain(
      runAnthropic({
        conversation: conversation(),
        ids: { receiptId: "receipt-1", sendId: "send-1" },
        now: () => NOW,
        send: scriptedSend(() => [
          {
            type: "error",
            error: { kind: "no_key", message: "No API key is saved for Anthropic." },
          },
        ]).send,
      }),
    );

    expect(events).toEqual([
      { type: "error", kind: "no_key", message: "No API key is saved for Anthropic." },
    ]);
    expect(receipt.request).toEqual({ url: "", headers: {}, body: "" });
  });

  it("keeps the no_app kind when send rejects outside the Grapple window", async () => {
    const { events } = await drain(
      runAnthropic({
        conversation: conversation(),
        ids: { receiptId: "receipt-1", sendId: "send-1" },
        now: () => NOW,
        send: async () => {
          throw { kind: "no_app", message: "This page is open outside the Grapple app." };
        },
      }),
    );

    expect(events).toEqual([
      {
        type: "error",
        kind: "no_app",
        message: "This page is open outside the Grapple app.",
      },
    ]);
  });

  it("keeps the request Rust reported when a later error arrives", async () => {
    const { receipt } = await drain(
      runAnthropic({
        conversation: conversation(),
        ids: { receiptId: "receipt-1", sendId: "send-1" },
        now: () => NOW,
        send: scriptedSend(() => [
          {
            type: "request",
            url: "https://sent.example/v1",
            headers: [["a", "b"]],
            body: "REPORTED",
          },
          { type: "error", error: { kind: "timeout", message: "The request timed out." } },
        ]).send,
      }),
    );

    expect(receipt.request).toEqual({
      url: "https://sent.example/v1",
      headers: { a: "b" },
      body: "REPORTED",
    });
    expect(receipt.response.error?.kind).toBe("timeout");
  });

  it("never calls send for an invalid conversation", async () => {
    const fake = scriptedSend(() => []);
    const { events, receipt } = await drain(
      runAnthropic({
        conversation: conversation([
          message("assistant", "Hi", "m1"),
          message("user", "Hello", "m2"),
        ]),
        ids: { receiptId: "receipt-1", sendId: "send-1" },
        now: () => NOW,
        send: fake.send,
      }),
    );

    expect(fake.calls).toHaveLength(0);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "error", kind: "invalid_request" });
    expect(receipt.response.error?.kind).toBe("invalid_request");
    expect(receipt.request).toEqual({ url: "", headers: {}, body: "" });
  });

  it("waits for the channel after send resolves and finishes a long tool call", async () => {
    let emit: ((event: SendEvent) => void) | undefined;
    let resolveSend: (() => void) | undefined;
    const send = (_request: SendRequest, onEvent: (event: SendEvent) => void) => {
      emit = onEvent;
      return new Promise<void>((resolve) => {
        resolveSend = resolve;
      });
    };
    const pending = drain(
      runAnthropic({
        conversation: conversation(),
        ids: { receiptId: "receipt-1", sendId: "send-1" },
        now: () => NOW,
        send,
      }),
    );
    await Promise.resolve();
    expect(emit).toBeDefined();
    emit!({
      type: "request",
      url: "https://api.anthropic.com/v1/messages",
      headers: [],
      body: "sent",
    });
    emit!({ type: "head", status: 200, requestId: "req_long" });
    resolveSend!();
    // Let send settle while the loop's queue is still empty, then stream 600 chunks.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    const bytes = encoder.encode(fixture("stream-long-tool.sse"));
    const totalChunks = 600;
    for (let index = 0; index < totalChunks; index += 1) {
      const from = Math.floor((bytes.length * index) / totalChunks);
      const to = Math.floor((bytes.length * (index + 1)) / totalChunks);
      if (to > from) emit!({ type: "chunk", bytes: bytes.slice(from, to) });
    }
    emit!({ type: "end" });

    const { events, receipt } = await pending;
    expect(events.some((event) => event.type === "error")).toBe(false);
    const calls = events.filter((event) => event.type === "tool_call");
    expect(calls).toHaveLength(1);
    const call = calls[0];
    if (call?.type !== "tool_call") throw new Error("expected a tool call");
    expect(call.name).toBe("create_file");
    expect(call.input.path).toBe("study-guide.md");
    expect(typeof call.input.contents).toBe("string");
    expect((call.input.contents as string).length).toBeGreaterThan(20_000);
    expect(events[events.length - 1]).toEqual({ type: "done" });
    expect(receipt.response.error).toBeUndefined();
    expect(receipt.response.stopReason).toBe("tool_use");
  });

  it("cuts off after the grace period when send resolves and the channel never ends", async () => {
    vi.useFakeTimers();
    try {
      let emit: ((event: SendEvent) => void) | undefined;
      const send = (_request: SendRequest, onEvent: (event: SendEvent) => void) => {
        emit = onEvent;
        return Promise.resolve();
      };
      const pending = drain(
        runAnthropic({
          conversation: conversation(),
          ids: { receiptId: "receipt-1", sendId: "send-1" },
          now: () => NOW,
          send,
        }),
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(emit).toBeDefined();
      emit!({
        type: "request",
        url: "https://api.anthropic.com/v1/messages",
        headers: [],
        body: "sent",
      });
      emit!({ type: "head", status: 200, requestId: "req_grace" });
      emit!({
        type: "chunk",
        bytes: encoder.encode(
          'data: {"type":"message_start","message":{"id":"msg_1","usage":{"input_tokens":1}}}\n\n',
        ),
      });
      await vi.advanceTimersByTimeAsync(STREAM_END_GRACE_MS);

      const { events, receipt } = await pending;
      expect(events[events.length - 1]).toEqual({
        type: "error",
        kind: "incomplete",
        message: "The reply was cut off before it finished.",
      });
      expect(
        events.some(
          (event) =>
            event.type === "error" && event.message === "The reply contained a malformed event.",
        ),
      ).toBe(false);
      expect(receipt.response.error).toEqual({
        kind: "incomplete",
        message: "The reply was cut off before it finished.",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops an empty assistant message after a no_key reply so the next request is valid", async () => {
    const first = await drain(
      runAnthropic({
        conversation: conversation(),
        ids: { receiptId: "receipt-1", sendId: "send-1" },
        now: () => NOW,
        send: scriptedSend(() => [
          { type: "error", error: { kind: "no_key", message: "No API key is saved." } },
        ]).send,
      }),
    );
    const placeholder: Message = {
      id: "assistant-1",
      role: "assistant",
      text: "",
      createdAt: NOW,
      receiptId: first.receipt.id,
    };

    const fake = scriptedSend((request) => [
      { type: "request", url: request.url, headers: [], body: request.body },
      { type: "head", status: 200, requestId: "req_2" },
      { type: "chunk", bytes: encoder.encode(fixture("stream-text.sse")) },
      { type: "end" },
    ]);
    await drain(
      runAnthropic({
        conversation: conversation([
          message("user", "Hello", "user-1"),
          placeholder,
          message("user", "Again", "user-2"),
        ]),
        ids: { receiptId: "receipt-2", sendId: "send-2" },
        now: () => NOW,
        send: fake.send,
      }),
    );

    const body = JSON.parse(fake.calls[0]?.request.body ?? "{}") as { messages?: unknown };
    expect(body.messages).toEqual([
      { role: "user", content: "Hello" },
      { role: "user", content: "Again" },
    ]);
  });
});
