import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createOpenRouterStreamParser } from "./openrouter-stream";
import type { StreamEvent } from "./anthropic-stream";

const encoder = new TextEncoder();

function fixture(name: string): Uint8Array {
  return encoder.encode(
    readFileSync(new URL(`../../../tests/fixtures/openrouter/${name}`, import.meta.url), "utf8"),
  );
}

function runAll(bytes: Uint8Array): StreamEvent[] {
  const parser = createOpenRouterStreamParser();
  return [...parser.push(bytes), ...parser.end()];
}

const INCOMPLETE = {
  type: "error",
  kind: "incomplete",
  message: "The reply was cut off before it finished.",
} as const;

describe("createOpenRouterStreamParser", () => {
  it("parses text, comments, the stop reason and the usage chunk with cost", () => {
    expect(runAll(fixture("stream-text.sse"))).toEqual([
      {
        type: "start",
        messageId: "gen-1",
        model: "deepseek/deepseek-v4",
        provider: "DeepInfra",
      },
      { type: "text", text: "Hello" },
      { type: "text", text: " there" },
      { type: "stop", stopReason: "stop" },
      {
        type: "usage",
        inputTokens: 1204,
        outputTokens: 388,
        cacheReadTokens: 512,
        reasoningTokens: 96,
        costUsd: 0.0063,
      },
      { type: "done" },
    ]);
  });

  it("handles an event split across two reads", () => {
    const bytes = fixture("stream-text.sse");
    const parser = createOpenRouterStreamParser();
    const cut = Math.floor(bytes.length / 2);
    const events = [...parser.push(bytes.slice(0, cut)), ...parser.push(bytes.slice(cut))];
    events.push(...parser.end());
    expect(events).toEqual(runAll(bytes));
  });

  it("keeps the length stop reason", () => {
    const events = runAll(fixture("stream-length.sse"));
    expect(events).toContainEqual({ type: "stop", stopReason: "length" });
    expect(events).toContainEqual({
      type: "usage",
      inputTokens: 10,
      outputTokens: 20,
      costUsd: 0.0001,
    });
    expect(events[events.length - 1]).toEqual({ type: "done" });
  });

  it("keeps the content_filter stop reason", () => {
    const events = runAll(fixture("stream-content-filter.sse"));
    expect(events).toContainEqual({ type: "stop", stopReason: "content_filter" });
  });

  it("ends a mid-stream error with a visible error even with no text", () => {
    const events = runAll(fixture("stream-error.sse"));
    expect(events).toEqual([
      { type: "start", messageId: "gen-4", model: "deepseek/deepseek-v4" },
      { type: "error", kind: "openrouter_error", message: "Upstream provider failed" },
    ]);
    expect(events.some((event) => event.type === "text")).toBe(false);
  });

  it("reports a stream cut off before usage as incomplete", () => {
    expect(runAll(fixture("stream-cutoff.sse"))).toEqual([
      {
        type: "start",
        messageId: "gen-5",
        model: "anthropic/claude-sonnet-5.5",
        provider: "Amazon Bedrock",
      },
      { type: "text", text: "Cut" },
      INCOMPLETE,
    ]);
  });

  it("treats a malformed event as a parse error", () => {
    const parser = createOpenRouterStreamParser();
    const events = [...parser.push(encoder.encode("data: {not json}\n\n")), ...parser.end()];
    expect(events).toEqual([
      { type: "error", kind: "parse_error", message: "The reply contained a malformed event." },
    ]);
  });
});
