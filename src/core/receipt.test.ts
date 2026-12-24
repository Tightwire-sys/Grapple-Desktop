import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { costFor } from "./cost";
import { createAnthropicStreamParser } from "./providers/anthropic-stream";
import type { StreamEvent } from "./providers/anthropic-stream";
import { applyEvent, createReceipt, finishReceipt } from "./receipt";
import type { Receipt } from "./types";

function golden(name: string): string {
  const text = readFileSync(
    new URL(`../../tests/fixtures/anthropic/${name}`, import.meta.url),
    "utf8",
  );
  return text.endsWith("\n") ? text.slice(0, -1) : text;
}

function baseReceipt(): Receipt {
  return createReceipt({
    id: "receipt-1",
    provider: "anthropic",
    model: "claude-opus-5-5",
    startedAt: "2026-12-01T10:00:00.000Z",
    request: {
      url: "https://api.anthropic.com/v1/messages",
      headers: { "content-type": "application/json", "anthropic-version": "2026-10-21" },
      body: golden("request-basic.json"),
    },
  });
}

describe("createReceipt", () => {
  it("builds a receipt with the request exactly as given and no response yet", () => {
    const receipt = baseReceipt();
    expect(receipt).toEqual({
      id: "receipt-1",
      provider: "anthropic",
      model: "claude-opus-5-5",
      startedAt: "2026-12-01T10:00:00.000Z",
      request: {
        url: "https://api.anthropic.com/v1/messages",
        headers: { "content-type": "application/json", "anthropic-version": "2026-10-21" },
        body: golden("request-basic.json"),
      },
      response: {},
    });
    expect(receipt.usage).toBeUndefined();
    expect(receipt.cost).toBeUndefined();
    expect(receipt.finishedAt).toBeUndefined();
  });

  it("keeps the request body byte for byte", () => {
    const body = golden("request-unicode.json");
    const receipt = createReceipt({
      id: "receipt-unicode",
      provider: "anthropic",
      model: "claude-haiku-5-5",
      startedAt: "2026-12-01T10:00:00.000Z",
      request: { url: "https://api.anthropic.com/v1/messages", headers: {}, body },
    });
    expect(receipt.request.body).toBe(body);
  });

  it("keeps a non-canonical body byte for byte", () => {
    // Spaces after colons, an escaped é and keys out of order: a re-serialise would change it.
    const body = '{ "z" : 1, "a" : "caf\\u00e9", "m" : [ 1, 2 ] }';
    const receipt = createReceipt({
      id: "receipt-non-canonical",
      provider: "anthropic",
      model: "claude-opus-5-5",
      startedAt: "2026-12-01T10:00:00.000Z",
      request: { url: "https://api.anthropic.com/v1/messages", headers: {}, body },
    });
    expect(receipt.request.body).toBe(body);
  });
});

describe("applyEvent", () => {
  it("sets input usage and cache fields on start, with no output count", () => {
    const receipt = applyEvent(baseReceipt(), {
      type: "start",
      messageId: "msg_1",
      inputTokens: 5,
      cacheReadTokens: 2,
      cacheWriteTokens: 3,
    });
    expect(receipt.usage).toEqual({ inputTokens: 5, cacheReadTokens: 2, cacheWriteTokens: 3 });
  });

  it("omits the cache fields when the event has none", () => {
    const receipt = applyEvent(baseReceipt(), { type: "start", messageId: "msg_1", inputTokens: 5 });
    expect(receipt.usage).toEqual({ inputTokens: 5 });
  });

  it("leaves usage unset when stop arrives without a start", () => {
    const receipt = applyEvent(baseReceipt(), {
      type: "stop",
      stopReason: "end_turn",
      outputTokens: 9,
    });
    expect(receipt.usage).toBeUndefined();
    expect(receipt.response.stopReason).toBe("end_turn");
  });

  it("leaves outputTokens unknown when stop has no count", () => {
    const started = applyEvent(baseReceipt(), { type: "start", messageId: "msg_1", inputTokens: 5 });
    const stopped = applyEvent(started, { type: "stop", stopReason: "end_turn" });
    expect(stopped.response.stopReason).toBe("end_turn");
    expect(stopped.usage).toEqual({ inputTokens: 5 });
  });

  it("sets the stop reason and output usage on stop", () => {
    const started = applyEvent(baseReceipt(), { type: "start", messageId: "msg_1", inputTokens: 5 });
    const stopped = applyEvent(started, {
      type: "stop",
      stopReason: "end_turn",
      outputTokens: 9,
    });
    expect(stopped.response.stopReason).toBe("end_turn");
    expect(stopped.usage).toEqual({ inputTokens: 5, outputTokens: 9 });
  });

  it("sets response.error on error", () => {
    const receipt = applyEvent(baseReceipt(), {
      type: "error",
      kind: "overloaded_error",
      message: "Overloaded",
    });
    expect(receipt.response.error).toEqual({ kind: "overloaded_error", message: "Overloaded" });
  });

  it("leaves the receipt unchanged for text and done", () => {
    const receipt = baseReceipt();
    expect(applyEvent(receipt, { type: "text", text: "hello" })).toEqual(receipt);
    expect(applyEvent(receipt, { type: "done" })).toEqual(receipt);
  });

  it("never mutates its input", () => {
    const receipt = baseReceipt();
    const frozen = Object.freeze({
      ...receipt,
      request: Object.freeze({
        ...receipt.request,
        headers: Object.freeze({ ...receipt.request.headers }),
      }),
    });
    const events: StreamEvent[] = [
      { type: "start", messageId: "msg_1", inputTokens: 5, cacheReadTokens: 1 },
      { type: "text", text: "hello" },
      { type: "stop", stopReason: "end_turn", outputTokens: 2 },
      { type: "error", kind: "api_error", message: "boom" },
      { type: "done" },
    ];
    for (const event of events) {
      expect(() => applyEvent(frozen, event)).not.toThrow();
    }
    expect(frozen.usage).toBeUndefined();
    expect(frozen.response).toEqual({});
  });

  it("folds stream-cache.sse into all four usage fields", () => {
    const bytes = new TextEncoder().encode(
      readFileSync(
        new URL("../../tests/fixtures/anthropic/stream-cache.sse", import.meta.url),
        "utf8",
      ),
    );
    const parser = createAnthropicStreamParser();
    let receipt = baseReceipt();
    for (const event of [...parser.push(bytes), ...parser.end()]) {
      receipt = applyEvent(receipt, event);
    }
    expect(receipt.usage).toEqual({
      inputTokens: 30,
      outputTokens: 2,
      cacheReadTokens: 100,
      cacheWriteTokens: 20,
    });
    expect(receipt.response.stopReason).toBe("end_turn");
  });

  it.each(["stream-error.sse", "stream-cutoff.sse"])(
    "folds %s with outputTokens unknown, never 0",
    (name) => {
      const bytes = new TextEncoder().encode(golden(name));
      const parser = createAnthropicStreamParser();
      let receipt = baseReceipt();
      for (const event of [...parser.push(bytes), ...parser.end()]) {
        receipt = applyEvent(receipt, event);
      }
      expect(receipt.usage).toBeDefined();
      expect(receipt.usage?.outputTokens).toBeUndefined();
      expect(receipt.response.error?.kind).toBeDefined();
    },
  );
});

describe("OpenRouter receipts", () => {
  function base(): Receipt {
    return createReceipt({
      id: "receipt-or",
      provider: "openrouter",
      model: "deepseek/deepseek-v4",
      startedAt: "2026-12-02T10:00:00.000Z",
      request: { url: "https://openrouter.test/chat", headers: {}, body: "{}" },
    });
  }

  it("marks the route and keeps the answered model and upstream provider", () => {
    let receipt = applyEvent(base(), {
      type: "start",
      messageId: "gen-1",
      model: "deepseek/deepseek-v4",
      provider: "DeepInfra",
    });
    expect(receipt.via).toBe("openrouter");
    expect(receipt.answeredModel).toBe("deepseek/deepseek-v4");
    expect(receipt.servedBy).toBe("DeepInfra");

    receipt = applyEvent(receipt, {
      type: "usage",
      inputTokens: 1204,
      outputTokens: 388,
      cacheReadTokens: 512,
      reasoningTokens: 96,
      costUsd: 0.0063,
    });
    const finished = finishReceipt(receipt, "2026-12-02T10:00:06.200Z");
    expect(finished.cost).toEqual({ actualCents: 0.63, priceFileDate: "openrouter" });
    const cost = costFor(finished);
    expect(cost.kind).toBe("known");
    if (cost.kind === "known") {
      expect(cost.cents).toBeCloseTo(0.63, 10);
      expect(cost.lines).toEqual([]);
    }
  });

  it("keeps the cost unknown when the stream is cut before usage", () => {
    const finished = finishReceipt(base(), "2026-12-02T10:00:01.000Z");
    expect(finished.cost).toBeUndefined();
    expect(costFor(finished)).toEqual({
      kind: "unknown",
      reason: "OpenRouter didn't report a cost for this call.",
    });
  });
});

describe("finishReceipt", () => {
  it("sets finishedAt and leaves everything else alone", () => {
    const receipt = baseReceipt();
    const finished = finishReceipt(receipt, "2026-12-01T10:00:03.000Z");
    expect(finished.finishedAt).toBe("2026-12-01T10:00:03.000Z");
    expect({ ...finished, finishedAt: undefined }).toEqual({ ...receipt, finishedAt: undefined });
  });
});
