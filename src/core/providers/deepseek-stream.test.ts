import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { StreamEvent } from "./anthropic-stream";
import { createDeepSeekStreamParser } from "./deepseek-stream";
import { INCOMPLETE_MESSAGE, PARSE_ERROR_MESSAGE } from "./line-stream";

const encoder = new TextEncoder();

function fixture(name: string): Uint8Array {
  return encoder.encode(
    readFileSync(new URL(`../../../tests/fixtures/deepseek/${name}`, import.meta.url), "utf8"),
  );
}

function runAll(bytes: Uint8Array): StreamEvent[] {
  const parser = createDeepSeekStreamParser();
  return [...parser.push(bytes), ...parser.end()];
}

describe("createDeepSeekStreamParser", () => {
  it("parses text, keep-alive comments, the stop reason and [DONE]", () => {
    expect(runAll(fixture("stream-text.sse"))).toEqual([
      { type: "start", messageId: "chatcmpl-8f2c1d", model: "deepseek-flash" },
      { type: "text", text: "Hello" },
      { type: "text", text: " there" },
      { type: "stop", stopReason: "stop" },
      { type: "done" },
    ]);
  });

  it("reads reasoning separately and never puts it in the reply text", () => {
    const events = runAll(fixture("stream-reasoning.sse"));
    expect(events).toEqual([
      { type: "start", messageId: "chatcmpl-reason", model: "deepseek-flash" },
      { type: "reasoning", text: "Let me" },
      { type: "reasoning", text: " think." },
      { type: "text", text: "The answer is 4." },
      { type: "stop", stopReason: "stop" },
      { type: "done" },
    ]);
    const replyText = events
      .filter((event): event is Extract<StreamEvent, { type: "text" }> => event.type === "text")
      .map((event) => event.text)
      .join("");
    expect(replyText).toBe("The answer is 4.");
    expect(replyText).not.toContain("Let me");
  });

  it("handles an event split across two reads", () => {
    const bytes = fixture("stream-reasoning.sse");
    const parser = createDeepSeekStreamParser();
    const cut = Math.floor(bytes.length / 2);
    const events = [...parser.push(bytes.slice(0, cut)), ...parser.push(bytes.slice(cut))];
    events.push(...parser.end());
    expect(events).toEqual(runAll(bytes));
  });

  it("builds tool calls from index deltas, including a split argument string", () => {
    expect(runAll(fixture("stream-tool-calls.sse"))).toEqual([
      { type: "start", messageId: "chatcmpl-tools", model: "deepseek-flash" },
      { type: "reasoning", text: "I will read the file." },
      {
        type: "tool_call",
        id: "call_TEST_1",
        name: "read_file",
        input: { path: "about.md" },
        rawArguments: '{"path":"about.md"}',
      },
      {
        type: "tool_call",
        id: "call_TEST_2",
        name: "list_files",
        input: {},
        rawArguments: "{}",
      },
      { type: "stop", stopReason: "tool_calls" },
      {
        type: "usage",
        inputTokens: 50,
        outputTokens: 10,
        cacheReadTokens: 0,
        cacheMissTokens: 50,
      },
      { type: "done" },
    ]);
  });

  it("reads all usage counts from the last chunk", () => {
    const events = runAll(fixture("stream-usage.sse"));
    expect(events).toEqual([
      { type: "start", messageId: "chatcmpl-usage", model: "deepseek-flash" },
      { type: "text", text: "Hi" },
      { type: "stop", stopReason: "stop" },
      {
        type: "usage",
        inputTokens: 1204,
        outputTokens: 388,
        cacheReadTokens: 512,
        cacheMissTokens: 692,
        reasoningTokens: 96,
      },
      { type: "done" },
    ]);
  });

  it("reports a stream cut off before [DONE] as incomplete", () => {
    expect(runAll(fixture("stream-cutoff.sse"))).toEqual([
      { type: "start", messageId: "chatcmpl-cut", model: "deepseek-flash" },
      { type: "text", text: "Cut" },
      { type: "error", kind: "incomplete", message: INCOMPLETE_MESSAGE },
    ]);
  });

  it("names the tool when its argument JSON is invalid", () => {
    expect(runAll(fixture("stream-tool-broken-json.sse"))).toEqual([
      { type: "start", messageId: "chatcmpl-broken", model: "deepseek-flash" },
      {
        type: "error",
        kind: "parse_error",
        message: "DeepSeek's create_file call couldn't be read (its input wasn't valid JSON).",
      },
    ]);
  });

  it("treats a malformed event as a parse error", () => {
    const parser = createDeepSeekStreamParser();
    const events = [...parser.push(encoder.encode("data: {not json}\n\n")), ...parser.end()];
    expect(events).toEqual([
      { type: "error", kind: "parse_error", message: PARSE_ERROR_MESSAGE },
    ]);
  });
});
