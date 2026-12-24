import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { describeStopForCall, describeStopForReceipt } from "./errors";
import type { SendEvent, SendRequest } from "./providers/send-events";
import { runReply } from "./run-reply";
import type { ReplyDeps } from "./run-reply";
import type { ToolHost } from "./tools/execute";
import type { Conversation, Receipt } from "./types";

const NOW = "2026-12-02T10:00:00.000Z";
const encoder = new TextEncoder();

function fixture(name: string): string {
  return readFileSync(new URL(`../../tests/fixtures/${name}`, import.meta.url), "utf8");
}

function makeHost(): ToolHost & { writes: string[] } {
  const writes: string[] = [];
  return {
    writes,
    list: async () => [],
    read: async () => "",
    write: async (path) => {
      writes.push(path);
    },
    trash: async () => "trash",
    undoPut: async () => {},
    undoGet: async () => "",
    permission: async () => "allow",
  };
}

function sendFixture(name: string) {
  const bodies: string[] = [];
  const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
    bodies.push(request.body);
    onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
    onEvent({ type: "head", status: 200, requestId: "req_limit" });
    onEvent({ type: "chunk", bytes: encoder.encode(fixture(name)) });
    onEvent({ type: "end" });
  };
  return { bodies, send };
}

function deps(send: (request: SendRequest, onEvent: (event: SendEvent) => void) => Promise<void>, tools: ToolHost): ReplyDeps {
  let next = 0;
  return {
    now: () => NOW,
    sleep: async () => {},
    newId: () => {
      next += 1;
      return /^[0-9a-f]{32}$/.test(`id`) ? `id-${next}` : "a".repeat(32);
    },
    send,
    tools,
    isCancelled: () => false,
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

function conversation(
  model: Conversation["model"],
  tools = false,
): Conversation {
  return {
    id: "c1",
    title: "Limit",
    model,
    ...(tools ? { tools: { files: true } } : {}),
    messages: [{ id: "u1", role: "user", text: "Write it", createdAt: NOW }],
  };
}

describe("stage 35 fix: the output limit message", () => {
  it("names the Claude token limit when text came through", async () => {
    const fake = sendFixture("anthropic/stream-max-tokens.sse");
    const { events, receipt } = await drain(
      runReply(
        conversation({ provider: "anthropic", id: "claude-opus-5-5" }),
        deps(fake.send, makeHost()),
      ),
    );
    expect(events.some((event) => event.type === "text" && event.text === "Cut off")).toBe(true);
    expect(receipt.response.stopReason).toBe("max_tokens");
    expect(describeStopForReceipt(receipt)).toBe(
      "The reply hit its 128000-token limit before it finished.",
    );
  });

  it("drops a Claude tool call cut off by max_tokens and says so", async () => {
    const host = makeHost();
    const fake = sendFixture("anthropic/stream-tool-max-tokens.sse");
    const { events, receipt } = await drain(
      runReply(
        conversation({ provider: "anthropic", id: "claude-opus-5-5" }, true),
        deps(fake.send, host),
      ),
    );
    expect(events.some((event) => event.type === "tool_call")).toBe(false);
    expect(host.writes).toEqual([]);
    expect(receipt.response.toolCallDropped).toBe(true);
    expect(describeStopForReceipt(receipt)).toBe(
      "The reply hit its 128000-token limit while writing a tool call, so the call was dropped.",
    );
  });

  it("names the OpenRouter token limit when text came through", async () => {
    const fake = sendFixture("openrouter/stream-length.sse");
    const { receipt } = await drain(
      runReply(
        conversation({ provider: "openrouter", id: "deepseek/deepseek-v4" }),
        deps(fake.send, makeHost()),
      ),
    );
    expect(receipt.response.stopReason).toBe("length");
    expect(describeStopForReceipt(receipt)).toBe(
      "The reply hit its 16384-token limit before it finished.",
    );
  });

  it("drops an OpenRouter tool call cut off by length and says so", async () => {
    const host = makeHost();
    const fake = sendFixture("openrouter/stream-length-tool.sse");
    const { events, receipt } = await drain(
      runReply(
        conversation({ provider: "openrouter", id: "deepseek/deepseek-v4" }, true),
        deps(fake.send, host),
      ),
    );
    expect(events.some((event) => event.type === "tool_call")).toBe(false);
    expect(events.some((event) => event.type === "tool_round")).toBe(false);
    expect(host.writes).toEqual([]);
    expect(receipt.response.toolCallDropped).toBe(true);
    expect(describeStopForReceipt(receipt)).toBe(
      "The reply hit its 16384-token limit while writing a tool call, so the call was dropped.",
    );
    const call = {
      request: receipt.request,
      response: receipt.response,
      startedAt: NOW,
      finishedAt: NOW,
    };
    expect(describeStopForCall(call)).toBe(
      "The reply hit its 16384-token limit while writing a tool call, so the call was dropped.",
    );
  });
});
