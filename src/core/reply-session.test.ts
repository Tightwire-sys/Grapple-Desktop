import { describe, expect, it } from "vitest";
import { createReplySession } from "./reply-session";
import type { ReplyDeps } from "./run-reply";
import type { Conversation } from "./types";

const NOW = "2026-12-01T10:00:00.000Z";
const LATER = "2026-12-01T10:00:05.000Z";
const encoder = new TextEncoder();

function conversation(model: Conversation["model"]): Conversation {
  return {
    id: "c1",
    title: "Chat",
    model,
    messages: [{ id: "m1", role: "user", text: "Hello", createdAt: NOW }],
  };
}

function deps(overrides: Partial<ReplyDeps> = {}): ReplyDeps {
  let next = 0;
  return {
    now: () => NOW,
    sleep: async () => {},
    newId: () => `id-${++next}`,
    send: async () => {},
    ...overrides,
  };
}

describe("createReplySession", () => {
  it("tracks the request Rust reported and turns a stop into a cancelled receipt", async () => {
    const start =
      'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_TEST","usage":{"input_tokens":12}}}\n\n';
    let reportedSendId: string | null = null;

    const session = createReplySession(
      conversation({ provider: "anthropic", id: "claude-opus-5-5" }),
      deps({
        send: (request, onEvent) => {
          reportedSendId = request.sendId;
          onEvent({
            type: "request",
            url: "https://sent.example/v1",
            headers: [["a", "b"]],
            body: "SENT",
          });
          onEvent({ type: "head", status: 200, requestId: "req_1" });
          onEvent({ type: "chunk", bytes: encoder.encode(start) });
          return new Promise<void>(() => {});
        },
      }),
    );

    const first = await session.next();
    expect(first.done).toBe(false);
    expect(session.sendId()).toBe(reportedSendId);

    const stopped = session.stop(LATER);
    expect(stopped.request).toEqual({
      url: "https://sent.example/v1",
      headers: { a: "b" },
      body: "SENT",
    });
    expect(stopped.usage?.inputTokens).toBe(12);
    expect(stopped.response.error).toEqual({ kind: "cancelled", message: "Stopped." });
    expect(stopped.finishedAt).toBe(LATER);
  });

  it("reports the request size and the time to headers from real send events", async () => {
    const start =
      'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_TEST","usage":{"input_tokens":12}}}\n\n';
    let calls = 0;
    const session = createReplySession(
      conversation({ provider: "anthropic", id: "claude-opus-5-5" }),
      deps({
        now: () => new Date(Date.parse(NOW) + calls++ * 400).toISOString(),
        send: (request, onEvent) => {
          onEvent({
            type: "request",
            url: request.url,
            headers: [],
            body: "SENT",
          });
          onEvent({ type: "head", status: 200, requestId: "req_1" });
          onEvent({ type: "chunk", bytes: encoder.encode(start) });
          return new Promise<void>(() => {});
        },
      }),
    );

    await session.next();
    expect(session.stats()).toEqual({ requestBytes: 4, headMs: 400 });
  });

  it("has no request figures before Rust reports a request", () => {
    const session = createReplySession(
      conversation({ provider: "demo", id: "grapple-demo" }),
      deps(),
    );

    expect(session.stats()).toEqual({ requestBytes: null, headMs: null });
  });

  it("turns a crash into an internal error receipt that keeps the request", () => {
    const session = createReplySession(
      conversation({ provider: "demo", id: "grapple-demo" }),
      deps(),
    );

    const failed = session.fail(new Error("The bridge is unavailable."), LATER);

    expect(failed.response.error).toEqual({
      kind: "internal",
      message: "The bridge is unavailable.",
    });
    expect(failed.request.url).toBe("demo://grapple/v1/messages");
    expect(failed.finishedAt).toBe(LATER);
  });
});
