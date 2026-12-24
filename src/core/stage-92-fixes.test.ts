import { describe, expect, it } from "vitest";
import { asideConversation } from "./asides";
import type { ChatFile, ChatMessage } from "./chat-file";
import { effortForModelChange, effortLevelsFor, effortModelKnown } from "./effort";
import { receiptCostSummary } from "./cost";
import { buildExportData } from "./export";
import { hideKeys } from "./export/keys";
import { costTotals } from "./library-view";
import { parseModels } from "./openrouter-models";
import { replyTotal } from "./reply-total";
import type { Receipt, ReceiptCall } from "./types";

const NOW = "2026-12-23T12:00:00.000Z";

function orReceipt(id: string, cents: number | null): Receipt {
  return {
    id,
    provider: "openrouter",
    model: "acme/tools",
    startedAt: NOW,
    finishedAt: NOW,
    request: {
      url: "https://openrouter.ai/api/v1/chat/completions",
      headers: {},
      body: "{}",
    },
    response: { status: 200, stopReason: "end_turn" },
    usage: { inputTokens: 10, outputTokens: 5 },
    ...(cents === null
      ? {}
      : { cost: { actualCents: cents, priceFileDate: "OpenRouter" } }),
  };
}

function message(
  id: string,
  parentId: string | null,
  role: "user" | "assistant",
  text: string,
  extra: Partial<ChatMessage> = {},
): ChatMessage {
  return { id, parentId, role, text, createdAt: NOW, ...extra };
}

function chatWithTotals(unknownHelper: boolean): ChatFile {
  const mainReceipt = { ...orReceipt("r-main", 10), summaryId: "s1" };
  const receipts: Record<string, Receipt> = {
    "r-main": mainReceipt,
    "r-naming": orReceipt("r-naming", 2),
    "r-helper-1": orReceipt("r-helper-1", 5),
    "r-helper-2": orReceipt("r-helper-2", unknownHelper ? null : 7),
    "r-summary": orReceipt("r-summary", 3),
  };
  const messages: ChatMessage[] = [
    message("u1", null, "user", "Question"),
    message("a1", "u1", "assistant", "Reply", {
      receiptId: "r-main",
      namingReceiptId: "r-naming",
      rounds: [
        {
          text: "",
          calls: [
            {
              id: "d1",
              name: "delegate",
              input: { task: "One" },
              result: { content: "one", isError: false },
              state: "done",
              helper: {
                threadId: "h1",
                model: { provider: "openrouter", id: "acme/tools" },
                route: { reason: "default" },
                state: "done",
                steps: 1,
              },
            },
            {
              id: "d2",
              name: "delegate",
              input: { task: "Two" },
              result: { content: "two", isError: false },
              state: "done",
              helper: {
                threadId: "h2",
                model: { provider: "openrouter", id: "acme/tools" },
                route: { reason: "default" },
                state: "done",
                steps: 1,
              },
            },
          ],
        },
      ],
    }),
    message("h1-u", null, "user", "One"),
    message("h1-a", "h1-u", "assistant", "helper one", { receiptId: "r-helper-1" }),
    message("h2-u", null, "user", "Two"),
    message("h2-a", "h2-u", "assistant", "helper two", { receiptId: "r-helper-2" }),
  ];
  return {
    grapple: 2,
    id: "c1",
    title: "Totals",
    createdAt: NOW,
    updatedAt: NOW,
    summaries: [
      {
        id: "s1",
        upTo: "u1",
        text: "Summary",
        model: { provider: "openrouter", id: "acme/tools" },
        receiptIds: ["r-summary"],
        beforeTokens: 100,
        afterTokens: 10,
        createdAt: NOW,
      },
    ],
    threads: [
      {
        id: "main",
        name: "main",
        head: "a1",
        forkedFrom: null,
        model: { provider: "openrouter", id: "acme/tools" },
        createdAt: NOW,
        updatedAt: NOW,
      },
      {
        id: "h1",
        name: "One",
        head: "h1-a",
        forkedFrom: null,
        model: { provider: "openrouter", id: "acme/tools" },
        createdAt: NOW,
        updatedAt: NOW,
        helperOf: { threadId: "main", messageId: "a1" },
      },
      {
        id: "h2",
        name: "Two",
        head: "h2-a",
        forkedFrom: null,
        model: { provider: "openrouter", id: "acme/tools" },
        createdAt: NOW,
        updatedAt: NOW,
        helperOf: { threadId: "main", messageId: "a1" },
      },
    ],
    messages,
    receipts,
  };
}

describe("stage 92 fixes", () => {
  it("keeps explicit null, missing list and missing reasoning apart for OpenRouter effort", () => {
    const models = parseModels(
      JSON.stringify({
        data: [
          {
            id: "acme/null",
            pricing: { prompt: "0.000001", completion: "0.000002" },
            supported_parameters: ["reasoning"],
            reasoning: { supported_efforts: null },
          },
          {
            id: "acme/missing",
            pricing: { prompt: "0.000001", completion: "0.000002" },
            supported_parameters: ["reasoning"],
            reasoning: { default_effort: "high" },
          },
          {
            id: "acme/none",
            pricing: { prompt: "0.000001", completion: "0.000002" },
            supported_parameters: ["reasoning"],
          },
        ],
      }),
    );
    const catalog = { openRouterModels: models };
    expect(effortLevelsFor({ provider: "openrouter", id: "acme/null" }, catalog)?.levels).toEqual([
      "low",
      "medium",
      "high",
    ]);
    expect(effortLevelsFor({ provider: "openrouter", id: "acme/missing" }, catalog)).toBeNull();
    expect(effortLevelsFor({ provider: "openrouter", id: "acme/none" }, catalog)).toBeNull();
    expect(effortForModelChange("low", { provider: "openrouter", id: "acme/missing" }, catalog)).toBeUndefined();
    const aside = asideConversation({
      id: "c1",
      title: "Chat",
      model: { provider: "openrouter", id: "acme/missing" },
      messageId: "m1",
      createdAt: NOW,
      replyText: "Reply",
      passage: "Reply",
      question: "Why?",
      catalog,
    });
    expect(aside.effort).toBeUndefined();
  });

  it("knows when a model's effort information is loaded", () => {
    expect(effortModelKnown({ provider: "openrouter", id: "acme/x" }, { openRouterModels: [] })).toBe(false);
    expect(
      effortModelKnown(
        { provider: "openrouter", id: "acme/x" },
        {
          openRouterModels: [
            {
              id: "acme/x",
              supportedParameters: ["reasoning"],
              reasoning: { supportedEfforts: null, defaultEffort: null },
            },
          ],
        },
      ),
    ).toBe(true);
    expect(effortModelKnown({ provider: "ollama", id: "qwen3:8b" }, { ollama: {} })).toBe(false);
    expect(
      effortModelKnown(
        { provider: "ollama", id: "qwen3:8b" },
        { ollama: { "qwen3:8b": { thinkLevels: ["low"], thinkDefault: null } } },
      ),
    ).toBe(true);
    expect(effortModelKnown({ provider: "anthropic", id: "claude-opus-5-5" })).toBe(true);
  });

  it("sums a reply, its helpers, chat name and summary once, and exports the same total", () => {
    const chat = chatWithTotals(false);
    const total = replyTotal({
      receipt: chat.receipts["r-main"]!,
      helpers: [chat.receipts["r-helper-1"]!, chat.receipts["r-helper-2"]!],
      naming: chat.receipts["r-naming"]!,
      summary: [chat.receipts["r-summary"]!],
    });
    expect(total).toEqual({ knownCents: 27, unknown: false, allFree: false });
    const exported = buildExportData({
      chat,
      switches: { receipts: true, images: true, steps: false },
    });
    expect(exported.data.header.totalText).toBe("27.00¢");
    const reply = exported.data.entries.find((entry) => entry.kind === "reply");
    expect(reply?.kind === "reply" ? reply.receipt?.total : undefined).toBe("27.00¢");
  });

  it("leaves the exported total out when any part is unknown", () => {
    const chat = chatWithTotals(true);
    const exported = buildExportData({
      chat,
      switches: { receipts: true, images: true, steps: false },
    });
    expect(exported.data.header.totalText).toBeUndefined();
    const reply = exported.data.entries.find((entry) => entry.kind === "reply");
    expect(reply?.kind === "reply" ? reply.receipt?.total : "missing").toBeUndefined();
  });

  it("hides lowercase bearer tokens but keeps the other key patterns case-sensitive", () => {
    const token = "abcdefghijklmnopqrstuvwxyz123456";
    expect(hideKeys(`bearer ${token}`).text).toBe("[key hidden]");
    expect(hideKeys(`Bearer ${token}`).text).toBe("[key hidden]");
    expect(hideKeys(`ak-${token}`).text).toBe(`ak-${token}`);
  });

  it("adds up the finished calls of a stopped receipt and marks an unknown call at least", () => {
    const call = (usage?: { inputTokens: number; outputTokens: number }): ReceiptCall => ({
      request: { url: "https://api.anthropic.com/v1/messages", headers: {}, body: "{}" },
      response: { status: 200, stopReason: "end_turn" },
      ...(usage === undefined ? {} : { usage }),
      startedAt: NOW,
      finishedAt: NOW,
    });
    const knownCalls: Receipt = {
      ...orReceipt("r-known-calls", null),
      provider: "anthropic",
      model: "claude-sonnet-5-5",
      calls: [call({ inputTokens: 1000, outputTokens: 100 }), call({ inputTokens: 1000, outputTokens: 100 })],
    };
    const knownSummary = receiptCostSummary(knownCalls);
    expect(knownSummary.unknown).toBe(false);
    expect(knownSummary.knownCents).toBeCloseTo(0.6, 5);
    expect(
      replyTotal({ receipt: knownCalls }),
    ).toEqual({ knownCents: knownSummary.knownCents, unknown: false, allFree: false });
    const partial: Receipt = {
      ...knownCalls,
      calls: [call({ inputTokens: 1000, outputTokens: 100 }), call()],
    };
    const partialSummary = receiptCostSummary(partial);
    expect(partialSummary.unknown).toBe(true);
    expect(partialSummary.knownCents).toBeCloseTo(0.3, 5);
    expect(replyTotal({ receipt: partial })).toEqual({
      knownCents: partialSummary.knownCents,
      unknown: true,
      allFree: false,
    });
    const stoppedMessage = message("a2", "u1", "assistant", "Stopped", {
      receiptId: "r-stopped",
    });
    const totals = costTotals(
      [stoppedMessage],
      { "r-stopped": { ...partial, id: "r-stopped" } },
    );
    expect(totals.unknownCount).toBe(1);
    expect(totals.knownCents).toBeCloseTo(0.3, 5);
  });
});
