import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { asideConversation } from "./asides";
import { namingConversation } from "./chat-naming";
import { NAMING_REASONING_MAX_TOKENS } from "./config";
import { conversationSystemText } from "./about";
import type { EffortCatalog } from "./effort";
import { parseModels } from "./openrouter-models";
import { providerHistory } from "./providers/anthropic";
import { buildDeepSeekRequest } from "./providers/deepseek";
import { buildOpenRouterRequest } from "./providers/openrouter";
import type { ModelRef } from "./types";

const NOW = "2026-12-21T10:00:00.000Z";
const DEEPSEEK: ModelRef = { provider: "deepseek", id: "deepseek-flash" };
const OPENROUTER_DEEPSEEK: ModelRef = {
  provider: "openrouter",
  id: "deepseek/deepseek-v4.1-flash",
};
const MESSAGE_TEXT = "hey so can you explain how prompt caching works";
const REPLY_TEXT = "Each request resends the whole conversation.";

function fixture(path: string): string {
  return readFileSync(`${process.cwd()}/tests/fixtures/${path}`, "utf8");
}

function naming(model: ModelRef, catalog?: EffortCatalog) {
  return namingConversation({
    id: "c1",
    title: "Chat",
    model,
    messageId: "m-name",
    createdAt: NOW,
    messageText: MESSAGE_TEXT,
    replyText: REPLY_TEXT,
    ...(catalog === undefined ? {} : { catalog }),
  });
}

function aside(model: ModelRef, catalog?: EffortCatalog) {
  return asideConversation({
    id: "c1",
    title: "Chat",
    model,
    messageId: "m-aside",
    createdAt: NOW,
    replyText: REPLY_TEXT,
    passage: "An earlier reply.",
    question: "Why?",
    ...(catalog === undefined ? {} : { catalog }),
  });
}

describe("stage 73 fix round: naming and asides turn reasoning off", () => {
  it("DeepSeek naming and aside bodies match their reasoning-off fixtures", () => {
    const named = naming(DEEPSEEK);
    expect(named.thinkingOff).toBe(true);
    const namedBuilt = buildDeepSeekRequest({
      model: DEEPSEEK.id,
      system: conversationSystemText(named, false),
      messages: providerHistory(named.messages),
      maxTokens: named.maxOutputTokens,
      thinkingOff: named.thinkingOff === true,
    });
    if (!namedBuilt.ok) throw new Error(namedBuilt.error.message);
    expect(namedBuilt.request.body).toBe(
      fixture("deepseek/request-naming-reasoning-off.json"),
    );

    const asked = aside(DEEPSEEK);
    expect(asked.thinkingOff).toBe(true);
    const asideBuilt = buildDeepSeekRequest({
      model: DEEPSEEK.id,
      system: conversationSystemText(asked, false),
      messages: providerHistory(asked.messages),
      maxTokens: asked.maxOutputTokens,
      ...(asked.effort === undefined ? {} : { effort: asked.effort }),
      thinkingOff: asked.thinkingOff === true,
    });
    if (!asideBuilt.ok) throw new Error(asideBuilt.error.message);
    expect(asideBuilt.request.body).toBe(
      fixture("deepseek/request-aside-reasoning-off.json"),
    );
  });

  it("OpenRouter DeepSeek naming and aside bodies match their reasoning-off fixtures", () => {
    const named = naming(OPENROUTER_DEEPSEEK);
    expect(named.thinkingOff).toBe(true);
    const namedBuilt = buildOpenRouterRequest({
      model: OPENROUTER_DEEPSEEK.id,
      system: conversationSystemText(named, false),
      messages: providerHistory(named.messages),
      maxTokens: named.maxOutputTokens,
      reasoningOff: named.thinkingOff === true,
    });
    if (!namedBuilt.ok) throw new Error(namedBuilt.error.message);
    expect(namedBuilt.request.body).toBe(
      fixture("openrouter/request-naming-reasoning-off.json"),
    );

    const asked = aside(OPENROUTER_DEEPSEEK);
    expect(asked.thinkingOff).toBe(true);
    const asideBuilt = buildOpenRouterRequest({
      model: OPENROUTER_DEEPSEEK.id,
      system: conversationSystemText(asked, false),
      messages: providerHistory(asked.messages),
      maxTokens: asked.maxOutputTokens,
      ...(asked.effort === undefined ? {} : { effort: asked.effort }),
      reasoningOff: asked.thinkingOff === true,
    });
    if (!asideBuilt.ok) throw new Error(asideBuilt.error.message);
    expect(asideBuilt.request.body).toBe(
      fixture("openrouter/request-aside-reasoning-off.json"),
    );
  });

  it("raises the naming cap to 1024 and does not disable reasoning for a mandatory model", () => {
    expect(NAMING_REASONING_MAX_TOKENS).toBe(1024);
    const catalog: EffortCatalog = {
      openRouterModels: [
        {
          id: "anthropic/claude-opus-5.5",
          supportedParameters: ["reasoning"],
          reasoning: {
            supportedEfforts: ["low", "medium", "high"],
            defaultEffort: "medium",
            mandatory: true,
          },
        },
      ],
    };
    const conversation = naming(
      { provider: "openrouter", id: "anthropic/claude-opus-5.5" },
      catalog,
    );
    expect(conversation.maxOutputTokens).toBe(NAMING_REASONING_MAX_TOKENS);
    expect(conversation.thinkingOff).toBeUndefined();
    const built = buildOpenRouterRequest({
      model: "anthropic/claude-opus-5.5",
      system: conversationSystemText(conversation, false),
      messages: providerHistory(conversation.messages),
      maxTokens: conversation.maxOutputTokens,
      reasoningOff: conversation.thinkingOff === true,
    });
    if (!built.ok) throw new Error(built.error.message);
    expect(JSON.parse(built.request.body)).not.toHaveProperty("reasoning");
  });

  it("reads OpenRouter reasoning.mandatory from the models list", () => {
    const models = parseModels(
      JSON.stringify({
        data: [
          {
            id: "acme/forced",
            name: "Acme: Forced",
            pricing: { prompt: "0.000001", completion: "0.000002" },
            reasoning: {
              supported_efforts: ["low", "high"],
              default_effort: "high",
              mandatory: true,
            },
          },
        ],
      }),
    );
    expect(models[0]?.reasoning?.mandatory).toBe(true);
  });
});
