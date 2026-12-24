import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ASIDE_MAX_OUTPUT_TOKENS } from "./config";
import { ASIDE_SYSTEM_TEXT, asideConversation } from "./asides";
import type { EffortCatalog } from "./effort";
import { createReplySession } from "./reply-session";
import type { ReplyDeps } from "./run-reply";
import type { SendEvent, SendRequest } from "./providers/send-events";
import type { ModelRef, Receipt } from "./types";

const NOW = "2026-12-20T10:00:00.000Z";
const HAIKU: ModelRef = { provider: "anthropic", id: "claude-haiku-5-5" };
const DEEPSEEK: ModelRef = { provider: "deepseek", id: "deepseek-flash" };
const OPENROUTER: ModelRef = { provider: "openrouter", id: "acme/plain" };
const encoder = new TextEncoder();

const EFFORT_CATALOG: EffortCatalog = {
  openRouterModels: [
    {
      id: "acme/plain",
      supportedParameters: ["reasoning"],
      reasoning: { supportedEfforts: ["low", "high"], defaultEffort: null },
    },
  ],
};

function providerFixture(model: ModelRef): string {
  const name =
    model.provider === "anthropic"
      ? "anthropic/stream-text.sse"
      : model.provider === "deepseek"
        ? "deepseek/stream-text.sse"
        : "openrouter/stream-text.sse";
  return readFileSync(`${process.cwd()}/tests/fixtures/${name}`, "utf8");
}

function asideFor(model: ModelRef, catalog?: EffortCatalog) {
  return asideConversation({
    id: "c1",
    title: "Chat",
    model,
    messageId: "m-aside",
    createdAt: NOW,
    replyText: "An earlier reply.",
    passage: "An earlier reply.",
    question: "Why?",
    ...(catalog === undefined ? {} : { catalog }),
  });
}

async function requestBodyFor(
  model: ModelRef,
  catalog?: EffortCatalog,
): Promise<string> {
  const conversation = asideFor(model, catalog);
  let body = "";
  const send: ReplyDeps["send"] = async (
    request: SendRequest,
    onEvent: (event: SendEvent) => void,
  ) => {
    body = request.body;
    onEvent({
      type: "request",
      url: request.url,
      headers: request.headers,
      body: request.body,
    });
    onEvent({ type: "head", status: 200, requestId: "req_ASIDE" });
    onEvent({ type: "chunk", bytes: encoder.encode(providerFixture(model)) });
    onEvent({ type: "end" });
  };
  let next = 0;
  let tick = 0;
  const base = Date.parse(NOW);
  const session = createReplySession(conversation, {
    now: () => new Date(base + tick++ * 1000).toISOString(),
    sleep: async () => {},
    newId: () => `id-${++next}`,
    send,
  });
  let receipt: Receipt | undefined;
  for (;;) {
    const result = await session.next();
    if (result.done) {
      receipt = result.value;
      break;
    }
  }
  expect(receipt?.response.error).toBeUndefined();
  return body;
}

describe("stage 70: side-answer cap and thinking setting", () => {
  it("keeps the exact ASIDE_SYSTEM_TEXT and the 150-token cap", () => {
    expect(ASIDE_MAX_OUTPUT_TOKENS).toBe(150);
    expect(ASIDE_SYSTEM_TEXT).toBe(
      "You answer a short side question about a passage from an earlier reply in a chat. Answer in at most three short sentences, in plain words, with no headings or lists.",
    );
  });

  it("sends max_tokens 150 and low effort to Anthropic", async () => {
    const body = JSON.parse(await requestBodyFor(HAIKU)) as Record<string, unknown>;
    expect(body.max_tokens).toBe(150);
    expect(body.output_config).toEqual({ effort: "low" });
    expect(body.system).toBe(ASIDE_SYSTEM_TEXT);
  });

  it("sends max_tokens 150, low effort and thinking off to DeepSeek", async () => {
    const body = JSON.parse(await requestBodyFor(DEEPSEEK)) as Record<string, unknown>;
    expect(body.max_tokens).toBe(150);
    expect(body.reasoning_effort).toBe("low");
    expect(body.thinking).toEqual({ type: "disabled" });
  });

  it("sends max_completion_tokens 150, low effort and reasoning off to OpenRouter", async () => {
    const body = JSON.parse(
      await requestBodyFor(OPENROUTER, EFFORT_CATALOG),
    ) as Record<string, unknown>;
    expect(body.max_completion_tokens).toBe(150);
    expect(body.reasoning).toEqual({ effort: "low", enabled: false });

    const unsupported = JSON.parse(await requestBodyFor(OPENROUTER)) as Record<string, unknown>;
    expect(unsupported.max_completion_tokens).toBe(150);
    expect(unsupported.reasoning).toEqual({ enabled: false });
  });
});
