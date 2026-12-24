import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { StreamEvent } from "./anthropic-stream";
import { createOpenAIStreamParser } from "./openai-stream";
import { INCOMPLETE_MESSAGE, PARSE_ERROR_MESSAGE } from "./line-stream";

const encoder = new TextEncoder();

function fixture(name: string): Uint8Array {
  return encoder.encode(
    readFileSync(new URL(`../../../tests/fixtures/openai/${name}`, import.meta.url), "utf8"),
  );
}

function runAll(bytes: Uint8Array): StreamEvent[] {
  const parser = createOpenAIStreamParser();
  return [...parser.push(bytes), ...parser.end()];
}

describe("createOpenAIStreamParser", () => {
  it("parses text, the finished message and usage with cached and write tokens", () => {
    expect(runAll(fixture("stream-text.sse"))).toEqual([
      { type: "start", messageId: "resp_test_1", model: "gpt-6.2-sol" },
      { type: "text", text: "Hello" },
      { type: "text", text: " there" },
      {
        type: "assistant_content",
        blocks: [
          {
            id: "msg_test_1",
            type: "message",
            role: "assistant",
            status: "completed",
            phase: "final_answer",
            content: [{ type: "output_text", text: "Hello there", annotations: [] }],
          },
        ],
      },
      {
        type: "usage",
        inputTokens: 120,
        outputTokens: 30,
        cacheReadTokens: 40,
        cacheWriteTokens: 10,
        reasoningTokens: 5,
      },
      { type: "stop", stopReason: "completed" },
      { type: "done" },
    ]);
  });

  it("reads refusal text from refusal deltas", () => {
    expect(runAll(fixture("stream-refusal.sse"))).toEqual([
      { type: "start", messageId: "resp_refusal", model: "gpt-6.2-sol" },
      { type: "text", text: "I can't help with that." },
      {
        type: "assistant_content",
        blocks: [
          {
            id: "msg_refusal",
            type: "message",
            role: "assistant",
            status: "completed",
            phase: "final_answer",
            content: [{ type: "refusal", refusal: "I can't help with that." }],
          },
        ],
      },
      { type: "usage", inputTokens: 20, outputTokens: 6 },
      { type: "stop", stopReason: "completed" },
      { type: "done" },
    ]);
  });

  it("handles two tool calls at once and keeps done items, never added ones", () => {
    const events = runAll(fixture("stream-tool-calls.sse"));
    expect(events).toEqual([
      { type: "start", messageId: "resp_tools", model: "gpt-6.2-sol" },
      {
        type: "tool_call",
        id: "call_TEST_1",
        name: "read_file",
        input: { path: "about.md" },
        rawArguments: '{"path":"about.md"}',
      },
      { type: "tool_call", id: "call_TEST_2", name: "list_files", input: {}, rawArguments: "{}" },
      {
        type: "assistant_content",
        blocks: [
          { id: "rs_1", type: "reasoning", encrypted_content: "ENC_REAL", summary: [] },
          {
            id: "fc_1",
            type: "function_call",
            call_id: "call_TEST_1",
            name: "read_file",
            arguments: '{"path":"about.md"}',
            status: "completed",
          },
          {
            id: "fc_2",
            type: "function_call",
            call_id: "call_TEST_2",
            name: "list_files",
            arguments: "{}",
            status: "completed",
          },
        ],
      },
      { type: "usage", inputTokens: 50, outputTokens: 10 },
      { type: "stop", stopReason: "completed" },
      { type: "done" },
    ]);
    const json = JSON.stringify(events);
    expect(json).toContain("ENC_REAL");
    expect(json).not.toContain("ADDED_MUST_NOT_BE_USED");
  });

  it("shows a search step with its query, converts citation positions past an emoji and counts searches", () => {
    const events = runAll(fixture("stream-search.sse"));
    expect(events[0]).toEqual({
      type: "start",
      messageId: "resp_search",
      model: "gpt-6.2-sol",
    });
    expect(
      events.filter((event) => event.type === "search"),
    ).toEqual([
      { type: "search", id: "ws_1", query: "grapple weather", done: false },
      { type: "search", id: "ws_1", query: "grapple weather", done: true },
    ]);
    expect(events.find((event) => event.type === "text")).toEqual({
      type: "text",
      text: "😀 Sunny",
    });
    expect(events.find((event) => event.type === "web_sources")).toEqual({
      type: "web_sources",
      items: [{ url: "https://a.example/weather", title: "Weather", at: 8 }],
    });
    expect(events.find((event) => event.type === "usage")).toEqual({
      type: "usage",
      inputTokens: 80,
      outputTokens: 12,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      webSearchRequests: 1,
    });
    expect(events.find((event) => event.type === "stop")).toEqual({
      type: "stop",
      stopReason: "completed",
    });
  });

  it("counts only finished search actions when tool_usage is missing", () => {
    const stream = [
      'data: {"type":"response.created","response":{"id":"r1","model":"gpt-6.2-sol"}}\n\n',
      'data: {"type":"response.output_item.done","output_index":0,"item":{"id":"ws_1","type":"web_search_call","status":"completed","action":{"type":"search","query":"one"}}}\n\n',
      'data: {"type":"response.output_item.done","output_index":1,"item":{"id":"ws_2","type":"web_search_call","status":"completed","action":{"type":"search","query":"two"}}}\n\n',
      'data: {"type":"response.output_item.done","output_index":2,"item":{"id":"ws_3","type":"web_search_call","status":"completed","action":{"type":"open_page","url":"https://a.example"}}}\n\n',
      'data: {"type":"response.completed","response":{"id":"r1","status":"completed","usage":{"input_tokens":10,"output_tokens":2}}}\n\n',
    ].join("");
    const events = runAll(encoder.encode(stream));
    expect(events.find((event) => event.type === "usage")).toEqual({
      type: "usage",
      inputTokens: 10,
      outputTokens: 2,
      webSearchRequests: 2,
    });
  });

  it("maps incomplete to max_tokens or incomplete and keeps usage", () => {
    expect(runAll(fixture("stream-incomplete.sse"))).toEqual([
      { type: "start", messageId: "resp_inc", model: "gpt-6.2-sol" },
      { type: "text", text: "Cut off" },
      { type: "usage", inputTokens: 100, outputTokens: 50 },
      { type: "stop", stopReason: "max_tokens" },
      { type: "done" },
    ]);
    const other = [
      'data: {"type":"response.created","response":{"id":"r2","model":"gpt-6.2-sol"}}\n\n',
      'data: {"type":"response.incomplete","response":{"id":"r2","status":"incomplete","incomplete_details":{"reason":"content_filter"},"usage":{"input_tokens":10,"output_tokens":1}}}\n\n',
    ].join("");
    expect(runAll(encoder.encode(other)).slice(-3)).toEqual([
      { type: "usage", inputTokens: 10, outputTokens: 1 },
      { type: "stop", stopReason: "incomplete" },
      { type: "done" },
    ]);
  });

  it("maps response.failed and error events by code and keeps usage", () => {
    expect(runAll(fixture("stream-failed.sse"))).toEqual([
      { type: "start", messageId: "resp_fail", model: "gpt-6.2-sol" },
      { type: "usage", inputTokens: 20, outputTokens: 0 },
      { type: "error", kind: "openai_down", message: "Boom" },
    ]);
    expect(runAll(fixture("stream-error-event.sse"))).toEqual([
      { type: "start", messageId: "resp_err", model: "gpt-6.2-sol" },
      { type: "error", kind: "openai_429", message: "Too fast" },
    ]);
    const quota = [
      'data: {"type":"response.failed","response":{"id":"r3","status":"failed","error":{"code":"credit_balance_exhausted","message":"No credit"}}}\n\n',
    ].join("");
    expect(runAll(encoder.encode(quota))).toEqual([
      { type: "error", kind: "openai_quota", message: "No credit" },
    ]);
  });

  it("reports a stream that just stops as incomplete", () => {
    expect(runAll(fixture("stream-cutoff.sse"))).toEqual([
      { type: "start", messageId: "resp_cut", model: "gpt-6.2-sol" },
      { type: "text", text: "Cut" },
      { type: "error", kind: "incomplete", message: INCOMPLETE_MESSAGE },
    ]);
  });

  it("handles bytes split in the middle of a character", () => {
    const bytes = fixture("stream-unicode.sse");
    const marker = encoder.encode("안녕 👋");
    const at = bytes.indexOf(marker[0]!) + 1;
    const split = bytes.slice(0, at);
    const rest = bytes.slice(at);
    const allEvents = runAll(bytes);
    const parser = createOpenAIStreamParser();
    const events = [...parser.push(split), ...parser.push(rest), ...parser.end()];
    expect(events).toEqual(allEvents);
    expect(events).toContainEqual({ type: "text", text: "안녕 👋" });
  });

  it("reports malformed JSON and broken tool arguments as parse errors", () => {
    const parser = createOpenAIStreamParser();
    expect([...parser.push(encoder.encode("data: {not json}\n\n")), ...parser.end()]).toEqual([
      { type: "error", kind: "parse_error", message: PARSE_ERROR_MESSAGE },
    ]);
    const broken = [
      'data: {"type":"response.created","response":{"id":"r4","model":"gpt-6.2-sol"}}\n\n',
      'data: {"type":"response.output_item.done","output_index":0,"item":{"type":"function_call","call_id":"call_1","name":"create_file","arguments":"{oops"}}\n\n',
    ].join("");
    expect(runAll(encoder.encode(broken)).slice(-1)[0]).toEqual({
      type: "error",
      kind: "parse_error",
      message: "OpenAI's create_file call couldn't be read (its input wasn't valid JSON).",
    });
  });
});
