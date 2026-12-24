import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  DEFAULT_PROVIDER_MODEL,
  MODEL_CHOICES,
  RECEIPT_RAW_MAX_BYTES,
  SETUP_OLLAMA_PROBE_MS,
} from "./config";
import { composerPlaceholder, modelButtonName } from "./model-display";
import { cleanTranscript, joinDictation } from "./voice";
import { createAnthropicStreamParser } from "./providers/anthropic-stream";
import { createOpenRouterStreamParser } from "./providers/openrouter-stream";
import { createOllamaStreamParser } from "./providers/ollama-stream";
import { runProvider } from "./providers/run-provider";
import type { SendEvent } from "./providers/send-events";
import { createReplySession } from "./reply-session";
import { mergeReceipts } from "./receipt";
import type { Conversation, Receipt } from "./types";

const encoder = new TextEncoder();

function fixture(name: string): Uint8Array {
  return encoder.encode(
    readFileSync(new URL(`../../tests/fixtures/${name}`, import.meta.url), "utf8"),
  );
}

function runAll(
  parser: { push(chunk: Uint8Array): unknown[]; end(): unknown[] },
  bytes: Uint8Array,
): unknown[] {
  return [...parser.push(bytes), ...parser.end()];
}

describe("stage 38: config and model choices", () => {
  it("has no Demo choice and no default model", () => {
    expect(MODEL_CHOICES).toHaveLength(11);
    expect(MODEL_CHOICES.some((choice) => choice.model.provider === "demo")).toBe(false);
    expect(DEFAULT_PROVIDER_MODEL).toBeNull();
  });

  it("pins the setup probe and raw receipt limits", () => {
    expect(SETUP_OLLAMA_PROBE_MS).toBe(1500);
    expect(RECEIPT_RAW_MAX_BYTES).toBe(2_000_000);
  });

  it("names a missing model and a removed demo model", () => {
    expect(modelButtonName(null, [])).toBe("Pick a model");
    expect(modelButtonName({ provider: "demo", id: "grapple-demo" }, [])).toBe(
      "Demo (removed)",
    );
    expect(composerPlaceholder("Pick a model", false)).toBe("Message…");
  });
});

describe("stage 38: joined dictation", () => {
  it("adds a space before a new sentence", () => {
    expect(joinDictation("Hello there.", "and the rest", "")).toBe(
      "Hello there. And the rest",
    );
  });

  it("adds no space before closing punctuation", () => {
    expect(joinDictation("Hello", ", world", "")).toBe("Hello, world");
    expect(joinDictation("Hello", ".", "")).toBe("Hello.");
    expect(joinDictation("Hello", "!", "")).toBe("Hello!");
    expect(joinDictation("Hello", "?", "")).toBe("Hello?");
    expect(joinDictation("Hello", "; next", "")).toBe("Hello; next");
    expect(joinDictation("Hello", ": next", "")).toBe("Hello: next");
    expect(joinDictation("Hello", ") there", "")).toBe("Hello) there");
    expect(joinDictation("Hello", "] there", "")).toBe("Hello] there");
  });

  it("does not double spaces", () => {
    expect(joinDictation("Hello ", "there", "")).toBe("Hello there");
    expect(joinDictation("", "hello", "")).toBe("Hello");
    expect(joinDictation("  ", "hello", "")).toBe("  Hello");
  });

  it("capitalizes the start of a sentence but never lowercases names", () => {
    expect(joinDictation("", "hello", "")).toBe("Hello");
    expect(joinDictation("Hello.", "iPhone notes", "")).toBe("Hello. IPhone notes");
    expect(joinDictation("Hello!", "next", "")).toBe("Hello! Next");
    expect(joinDictation("Hello?", "next", "")).toBe("Hello? Next");
    expect(joinDictation("Hello\n", "next", "")).toBe("Hello\nNext");
    expect(joinDictation("Hello\n  ", "next", "")).toBe("Hello\n  Next");
    expect(joinDictation("Hello", "next", "")).toBe("Hello next");
    expect(joinDictation("Hello ", "next", "")).toBe("Hello next");
  });

  it("adds a space after when the text after starts with a letter or digit", () => {
    expect(joinDictation("", "hello", "world")).toBe("Hello world");
    expect(joinDictation("", "version", "2 is out")).toBe("Version 2 is out");
    expect(joinDictation("", "hello", ". Next")).toBe("Hello. Next");
    expect(joinDictation("", "hello", "")).toBe("Hello");
  });

  it("joins two recordings in a row", () => {
    const first = joinDictation("", "Hello there.", "");
    const second = joinDictation(first, "and the rest", "");
    expect(second).toBe("Hello there. And the rest");
  });
});

describe("stage 38: whisper marker cleanup", () => {
  it("drops every marker-only transcript segment", () => {
    for (const marker of ["[BLANK_AUDIO]", "[ Silence ]", "(silence)", "[MUSIC]", "(wind blowing)"]) {
      expect(cleanTranscript(marker)).toBe("");
      expect(cleanTranscript(`${marker}\n${marker}`)).toBe("");
    }
  });

  it("keeps the spoken parts of a mixed transcript", () => {
    expect(cleanTranscript("[BLANK_AUDIO]\nHello there.\n(wind blowing)\nAnd the rest.")).toBe(
      "Hello there. And the rest.",
    );
  });

  it("keeps brackets inside normal speech", () => {
    expect(cleanTranscript("The array [one, two] and (maybe) more.")).toBe(
      "The array [one, two] and (maybe) more.",
    );
  });
});

describe("stage 38: named tool JSON errors", () => {
  it("names Claude's tool when input_json_delta is broken", () => {
    const events = runAll(
      createAnthropicStreamParser(),
      fixture("anthropic/stream-tool-broken-json.sse"),
    );
    expect(events).toContainEqual({
      type: "error",
      kind: "parse_error",
      message: "Claude's create_file call couldn't be read (its input wasn't valid JSON).",
    });
    expect(events.some((event) => (event as { type?: string }).type === "tool_call")).toBe(false);
  });

  it("names OpenRouter's tool when tool arguments are broken", () => {
    const events = runAll(
      createOpenRouterStreamParser(),
      fixture("openrouter/stream-tool-broken-json.sse"),
    );
    expect(events).toContainEqual({
      type: "error",
      kind: "parse_error",
      message: "OpenRouter's create_file call couldn't be read (its input wasn't valid JSON).",
    });
  });

  it("names DeepSeek's tool when the same parser is used for it", () => {
    const events = runAll(
      createOpenRouterStreamParser("DeepSeek"),
      fixture("openrouter/stream-tool-broken-json.sse"),
    );
    expect(events).toContainEqual({
      type: "error",
      kind: "parse_error",
      message: "DeepSeek's create_file call couldn't be read (its input wasn't valid JSON).",
    });
  });

  it("names Ollama's tool when tool arguments are broken", () => {
    const events = runAll(
      createOllamaStreamParser(),
      fixture("ollama/stream-tool-broken-json.ndjson"),
    );
    expect(events).toContainEqual({
      type: "error",
      kind: "parse_error",
      message: "Ollama's create_file call couldn't be read (its input wasn't valid JSON).",
    });
  });
});

function conversation(model = "claude-haiku-5-5"): Conversation {
  return {
    id: "c1",
    title: "Test",
    model: { provider: "anthropic", id: model },
    messages: [
      { id: "m1", role: "user", text: "Hi", createdAt: "2026-12-15T10:00:00.000Z" },
    ],
  };
}

async function runAnthropicError(
  events: SendEvent[],
): Promise<{ receipt: Receipt; events: unknown[] }> {
  const seen: unknown[] = [];
  const generator = runProvider({
    receiptId: "r1",
    sendId: "s1",
    provider: "anthropic",
    model: "claude-haiku-5-5",
    startedAt: "2026-12-15T10:00:00.000Z",
    idleTimeoutMs: 1000,
    now: () => "2026-12-15T10:00:01.000Z",
    send: async (_request, onEvent) => {
      for (const event of events) onEvent(event);
    },
    build: () => ({
      ok: true,
      request: {
        url: "https://api.anthropic.com/v1/messages",
        headers: { "content-type": "application/json" },
        body: "{}",
      },
    }),
    parser: createAnthropicStreamParser,
    failureFrom: (error: unknown) => ({
      kind: "network",
      message: error instanceof Error ? error.message : String(error),
    }),
    httpError: (body, status) => ({
      kind: `http_${status ?? 0}`,
      message: body || "HTTP failed",
    }),
  });
  let next = await generator.next();
  while (!next.done) {
    seen.push(next.value);
    next = await generator.next();
  }
  return { receipt: next.value, events: seen };
}

describe("stage 38: a failed call keeps what came back", () => {
  it("stores the response body on an HTTP error", async () => {
    const { receipt } = await runAnthropicError([
      { type: "request", url: "https://api.anthropic.com/v1/messages", headers: [], body: "{}" },
      { type: "head", status: 500, requestId: null },
      { type: "chunk", bytes: encoder.encode("bad things happened") },
      { type: "end" },
    ]);
    expect(receipt.response.error?.kind).toBe("http_500");
    expect(receipt.response.raw).toBe("bad things happened");
    expect(receipt.response.rawTruncated).toBeUndefined();
  });

  it("stores the response body on a parser error after a 200", async () => {
    const broken = 'event: ping\ndata: {not json\n\n';
    const { receipt } = await runAnthropicError([
      { type: "request", url: "https://api.anthropic.com/v1/messages", headers: [], body: "{}" },
      { type: "head", status: 200, requestId: "req_1" },
      { type: "chunk", bytes: encoder.encode(broken) },
      { type: "end" },
    ]);
    expect(receipt.response.error?.kind).toBe("parse_error");
    expect(receipt.response.raw).toBe(broken);
  });

  it("does not store raw on a successful call", async () => {
    const ok = fixture("anthropic/stream-text.sse");
    const { receipt } = await runAnthropicError([
      { type: "request", url: "https://api.anthropic.com/v1/messages", headers: [], body: "{}" },
      { type: "head", status: 200, requestId: "req_1" },
      { type: "chunk", bytes: ok },
      { type: "end" },
    ]);
    expect(receipt.response.error).toBeUndefined();
    expect(receipt.response.raw).toBeUndefined();
  });

  it("cuts raw at the byte cap and marks it", async () => {
    const body = "x".repeat(RECEIPT_RAW_MAX_BYTES + 500);
    const { receipt } = await runAnthropicError([
      { type: "request", url: "https://api.anthropic.com/v1/messages", headers: [], body: "{}" },
      { type: "head", status: 500, requestId: null },
      { type: "chunk", bytes: encoder.encode(body) },
      { type: "end" },
    ]);
    expect(receipt.response.raw).toHaveLength(RECEIPT_RAW_MAX_BYTES);
    expect(receipt.response.rawTruncated).toBe(true);
  });

  it("keeps raw for a stop and an internal failure after the response started", async () => {
    const request = {
      url: "https://api.anthropic.com/v1/messages",
      headers: {},
      body: "{}",
    };
    const sse = 'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","usage":{"input_tokens":1}}}\n\n';
    const deps = {
      now: () => "2026-12-15T10:00:01.000Z",
      sleep: async () => {},
      newId: () => "id-1",
      send: async (_req: unknown, onEvent: (event: SendEvent) => void) => {
        onEvent({ type: "request", ...request, headers: [] });
        onEvent({ type: "head", status: 200, requestId: "req_1" });
        onEvent({ type: "chunk", bytes: encoder.encode(sse) });
      },
    };
    const stopped = createReplySession(conversation(), deps);
    const first = await stopped.next();
    expect(first.done).toBe(false);
    const stopReceipt = stopped.stop("2026-12-15T10:00:02.000Z");
    expect(stopReceipt.response.error?.kind).toBe("cancelled");
    expect(stopReceipt.response.raw).toBe(sse);

    const crashed = createReplySession(conversation(), deps);
    const firstCrash = await crashed.next();
    expect(firstCrash.done).toBe(false);
    const failReceipt = crashed.fail(new Error("boom"), "2026-12-15T10:00:02.000Z");
    expect(failReceipt.response.error?.kind).toBe("internal");
    expect(failReceipt.response.raw).toBe(sse);
  });

  it("never puts a key into raw, even when one appears on the request event", async () => {
    const key = "sk-ant-TEST-0000";
    const headerName = "x-api" + "-key";
    const { receipt } = await runAnthropicError([
      {
        type: "request",
        url: "https://api.anthropic.com/v1/messages",
        headers: [[headerName, key]],
        body: "{}",
      },
      { type: "head", status: 500, requestId: null },
      { type: "chunk", bytes: encoder.encode("server error") },
      { type: "end" },
    ]);
    expect(receipt.response.raw).toBe("server error");
    expect(receipt.response.raw).not.toContain(key);
    expect(JSON.stringify(receipt.response)).not.toContain(key);
  });

  it("keeps raw when a later call's error is merged into a multi-call reply", () => {
    const base: Receipt = {
      id: "r1",
      provider: "anthropic",
      model: "claude-haiku-5-5",
      startedAt: "2026-12-15T10:00:00.000Z",
      request: { url: "https://api.anthropic.com/v1/messages", headers: {}, body: "{}" },
      response: { stopReason: "tool_use" },
      finishedAt: "2026-12-15T10:00:01.000Z",
    };
    const failed: Receipt = {
      ...base,
      id: "r2",
      response: {
        status: 500,
        error: { kind: "http_500", message: "failed" },
        raw: "what came back",
        rawTruncated: true,
      },
    };
    const merged = mergeReceipts([base, failed]);
    expect(merged.response.error).toEqual({ kind: "http_500", message: "failed" });
    expect(merged.response.raw).toBe("what came back");
    expect(merged.response.rawTruncated).toBe(true);
  });
});
