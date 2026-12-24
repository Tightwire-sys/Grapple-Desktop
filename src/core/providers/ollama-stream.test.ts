import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import type { StreamEvent } from "./anthropic-stream";
import { createOllamaStreamParser } from "./ollama-stream";

const encoder = new TextEncoder();

function fixture(name: string): Uint8Array {
  return encoder.encode(
    readFileSync(new URL(`../../../tests/fixtures/ollama/${name}`, import.meta.url), "utf8"),
  );
}

function runAll(bytes: Uint8Array): StreamEvent[] {
  const parser = createOllamaStreamParser();
  return [...parser.push(bytes), ...parser.end()];
}

const INCOMPLETE = {
  type: "error",
  kind: "incomplete",
  message: "The reply was cut off before it finished.",
} as const;

describe("createOllamaStreamParser", () => {
  it("parses text, usage and the stop reason from NDJSON", () => {
    expect(runAll(fixture("stream-text.ndjson"))).toEqual([
      { type: "start", messageId: "", model: "llama3.3:70b" },
      { type: "text", text: "Hello" },
      { type: "text", text: " there" },
      { type: "usage", inputTokens: 1204, outputTokens: 388, cacheReadTokens: 512 },
      { type: "stop", stopReason: "stop" },
      { type: "done" },
    ]);
  });

  it("handles a line split across two reads", () => {
    const bytes = fixture("stream-text.ndjson");
    const parser = createOllamaStreamParser();
    const cut = Math.floor(bytes.length / 2);
    const events = [...parser.push(bytes.slice(0, cut)), ...parser.push(bytes.slice(cut))];
    events.push(...parser.end());
    expect(events).toEqual(runAll(bytes));
  });

  it("handles two lines arriving in one read", () => {
    const lines = fixture("stream-text.ndjson");
    const firstTwo = lines.slice(0, lines.indexOf(0x0a, lines.indexOf(0x0a) + 1) + 1);
    const parser = createOllamaStreamParser();
    const events = [...parser.push(firstTwo), ...parser.push(lines.slice(firstTwo.length))];
    events.push(...parser.end());
    expect(events.slice(0, 3)).toEqual([
      { type: "start", messageId: "", model: "llama3.3:70b" },
      { type: "text", text: "Hello" },
      { type: "text", text: " there" },
    ]);
  });

  it("keeps the length stop reason", () => {
    expect(runAll(fixture("stream-length.ndjson"))).toContainEqual({
      type: "stop",
      stopReason: "length",
    });
  });

  it("ends on a mid-stream error before any text", () => {
    expect(runAll(fixture("stream-error-empty.ndjson"))).toEqual([
      {
        type: "error",
        kind: "ollama_error",
        message: "the model failed to generate a response",
      },
    ]);
  });

  it("keeps text that arrived before a mid-stream error", () => {
    expect(runAll(fixture("stream-error-after-text.ndjson"))).toEqual([
      { type: "start", messageId: "", model: "llama3.3:70b" },
      { type: "text", text: "Partial answer" },
      {
        type: "error",
        kind: "ollama_error",
        message: "an error was encountered while running the model",
      },
    ]);
  });

  it("calls a stream with no done line cut off", () => {
    expect(runAll(fixture("stream-cutoff.ndjson"))).toEqual([
      { type: "start", messageId: "", model: "llama3.3:70b" },
      { type: "text", text: "Never" },
      { type: "text", text: " finished" },
      INCOMPLETE,
    ]);
  });

  it("leaves the cached count unset when the provider does not report it", () => {
    const usage = runAll(fixture("stream-no-cached.ndjson")).find(
      (event) => event.type === "usage",
    );
    expect(usage).toEqual({ type: "usage", inputTokens: 1204, outputTokens: 388 });
    expect(usage).not.toHaveProperty("cacheReadTokens");
  });

  it("ignores thinking text", () => {
    const bytes = encoder.encode(
      '{"model":"gpt-oss:120b","message":{"role":"assistant","content":"","thinking":"hmm"},"done":false}\n' +
        '{"model":"gpt-oss:120b","message":{"role":"assistant","content":"Hi"},"done":true,"done_reason":"stop","prompt_eval_count":2,"eval_count":1}\n',
    );
    expect(runAll(bytes)).toContainEqual({ type: "text", text: "Hi" });
    expect(runAll(bytes)).not.toContainEqual({ type: "text", text: "hmm" });
  });
});
