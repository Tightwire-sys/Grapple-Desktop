import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createAnthropicStreamParser } from "./anthropic-stream";
import type { StreamEvent } from "./anthropic-stream";

const encoder = new TextEncoder();

function fixtureText(name: string): string {
  return readFileSync(new URL(`../../../tests/fixtures/anthropic/${name}`, import.meta.url), "utf8");
}

function fixture(name: string): Uint8Array {
  return encoder.encode(fixtureText(name));
}

function runAll(bytes: Uint8Array): StreamEvent[] {
  const parser = createAnthropicStreamParser();
  return [...parser.push(bytes), ...parser.end()];
}

const INCOMPLETE = {
  type: "error",
  kind: "incomplete",
  message: "The reply was cut off before it finished.",
} as const;

const cases: { name: string; expected: StreamEvent[] }[] = [
  {
    name: "stream-text.sse",
    expected: [
      { type: "start", messageId: "msg_TEST_text", inputTokens: 12 },
      { type: "text", text: "Hello" },
      { type: "text", text: ", world. 안녕 👋" },
      { type: "stop", stopReason: "end_turn", outputTokens: 5 },
      { type: "done" },
    ],
  },
  {
    name: "stream-thinking.sse",
    expected: [
      { type: "start", messageId: "msg_TEST_thinking", inputTokens: 9 },
      { type: "text", text: "Thinking is skipped." },
      {
        type: "assistant_content",
        blocks: [
          { type: "thinking", thinking: "", signature: "sig_TEST" },
          { type: "text", text: "Thinking is skipped." },
        ],
      },
      { type: "stop", stopReason: "end_turn", outputTokens: 3 },
      { type: "done" },
    ],
  },
  {
    name: "stream-refusal.sse",
    expected: [
      { type: "start", messageId: "msg_TEST_refusal", inputTokens: 20 },
      { type: "stop", stopReason: "refusal", outputTokens: 0 },
      { type: "done" },
    ],
  },
  {
    name: "stream-error.sse",
    expected: [
      { type: "start", messageId: "msg_TEST_error", inputTokens: 7 },
      { type: "text", text: "Partial" },
      { type: "error", kind: "overloaded_error", message: "Overloaded" },
    ],
  },
  {
    name: "stream-cutoff.sse",
    expected: [
      { type: "start", messageId: "msg_TEST_cutoff", inputTokens: 4 },
      { type: "text", text: "Cut" },
      INCOMPLETE,
    ],
  },
  {
    name: "stream-cache.sse",
    expected: [
      {
        type: "start",
        messageId: "msg_TEST_cache",
        inputTokens: 30,
        cacheReadTokens: 100,
        cacheWriteTokens: 20,
      },
      { type: "text", text: "Cached." },
      { type: "stop", stopReason: "end_turn", outputTokens: 2 },
      { type: "done" },
    ],
  },
];

for (const testCase of cases) {
  describe(testCase.name, () => {
    it("one push yields the expected events", () => {
      expect(runAll(fixture(testCase.name))).toEqual(testCase.expected);
    });

    it("survives a split at every byte offset", () => {
      const bytes = fixture(testCase.name);
      for (let offset = 0; offset <= bytes.length; offset++) {
        const parser = createAnthropicStreamParser();
        const events = [
          ...parser.push(bytes.slice(0, offset)),
          ...parser.push(bytes.slice(offset)),
          ...parser.end(),
        ];
        expect(events, `split at byte ${offset} of ${testCase.name}`).toEqual(testCase.expected);
      }
    });

    it("survives one byte at a time", () => {
      const bytes = fixture(testCase.name);
      const parser = createAnthropicStreamParser();
      const events: StreamEvent[] = [];
      for (let offset = 0; offset < bytes.length; offset++) {
        events.push(...parser.push(bytes.slice(offset, offset + 1)));
      }
      events.push(...parser.end());
      expect(events).toEqual(testCase.expected);
    });

    it("treats CRLF line endings the same as LF", () => {
      const crlf = fixtureText(testCase.name).replace(/\n/g, "\r\n");
      expect(runAll(encoder.encode(crlf))).toEqual(testCase.expected);
    });
  });
}

describe("createAnthropicStreamParser", () => {
  it("ignores bytes after message_stop", () => {
    const after = fixtureText("stream-text.sse") +
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"late"}}\n\n' +
      'event: message_stop\ndata: {"type":"message_stop"}\n\n';
    const expected = cases.find((c) => c.name === "stream-text.sse")?.expected ?? [];
    expect(runAll(encoder.encode(after))).toEqual(expected);
  });

  it("ignores invalid JSON after message_stop", () => {
    const after = fixtureText("stream-text.sse") + "data: {not json\n\n";
    const expected = cases.find((c) => c.name === "stream-text.sse")?.expected ?? [];
    expect(runAll(encoder.encode(after))).toEqual(expected);
  });

  it("reports invalid JSON as parse_error without throwing", () => {
    const parser = createAnthropicStreamParser();
    let events: StreamEvent[] = [];
    expect(() => {
      events = [...parser.push(encoder.encode("event: ping\ndata: {not json\n\n")), ...parser.end()];
    }).not.toThrow();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "error", kind: "parse_error" });
    const error = events[0];
    if (error?.type !== "error") throw new Error("expected a parse_error event");
    expect(typeof error.message).toBe("string");
  });

  it("reports a stream that ends before message_stop as incomplete", () => {
    expect(createAnthropicStreamParser().end()).toEqual([INCOMPLETE]);
  });

  it("calls a half-received last line cut off instead of malformed", () => {
    const parser = createAnthropicStreamParser();
    const events = [
      ...parser.push(
        encoder.encode(
          'data: {"type":"message_start","message":{"id":"msg_1","usage":{"input_tokens":1}}}\n\n' +
            'data: {"type":"content_block_delta","index":1,"delta":{"type":"input_js',
        ),
      ),
      ...parser.end(),
    ];
    expect(events).toEqual([
      { type: "start", messageId: "msg_1", inputTokens: 1 },
      INCOMPLETE,
    ]);
  });

  it("emits stop without outputTokens when message_delta has no usage", () => {
    const sse =
      'data: {"type":"message_start","message":{"id":"msg_no_usage","usage":{"input_tokens":2}}}\n\n' +
      'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n' +
      'data: {"type":"message_stop"}\n\n';
    expect(runAll(encoder.encode(sse))).toEqual([
      { type: "start", messageId: "msg_no_usage", inputTokens: 2 },
      { type: "stop", stopReason: "end_turn" },
      { type: "done" },
    ]);
  });
});
