import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { computeReceiptCache } from "./cache";
import type { CachePriceOptions } from "./cache";
import type { Receipt, ReceiptPrefix, ReceiptUsage } from "./types";

const NOW = "2026-12-07T10:00:00.000Z";
const NO_OPENROUTER: CachePriceOptions = { openRouterModels: [] };

function prefix(overrides: Partial<ReceiptPrefix> = {}): ReceiptPrefix {
  return {
    memory: "none",
    memoryHash: null,
    aboutHash: null,
    tools: ["list_files"],
    skillsHash: null,
    ...overrides,
  };
}

function usage(overrides: Partial<ReceiptUsage> = {}): ReceiptUsage {
  return { inputTokens: 10_000, cacheReadTokens: 0, outputTokens: 100, ...overrides };
}

function receipt(input: {
  provider: Receipt["provider"];
  model: string;
  body: string;
  usage: ReceiptUsage;
  prefix?: ReceiptPrefix;
  finishedAt?: string;
}): Receipt {
  return {
    id: "r",
    provider: input.provider,
    model: input.model,
    startedAt: NOW,
    finishedAt: input.finishedAt ?? NOW,
    request: { url: "https://example.test/chat", headers: {}, body: input.body },
    response: { status: 200, stopReason: "end_turn" },
    usage: input.usage,
    ...(input.prefix === undefined ? {} : { prefix: input.prefix }),
  };
}

const CLAUDE_BODY = JSON.stringify({
  model: "claude-sonnet-5-5",
  max_tokens: 1024,
  stream: true,
  system: "Claude system",
  tools: [{ name: "list_files", description: "list", input_schema: { type: "object" } }],
  messages: [{ role: "user", content: "Hi" }],
  cache_control: { type: "ephemeral" },
});

const DEEPSEEK_BODY = JSON.stringify({
  model: "deepseek-flash",
  tools: [
    {
      type: "function",
      function: { name: "list_files", description: "different form", parameters: {} },
    },
  ],
  messages: [
    { role: "system", content: "DeepSeek system" },
    { role: "user", content: "Hi" },
  ],
  stream: true,
  max_tokens: 1024,
});

describe("stage 90: stage 89 fixes", () => {
  it("counts the earlier call by its own provider and names Model switched on Claude to DeepSeek", () => {
    // Claude prompt: 100 input + 9,000 cached = 9,100. DeepSeek prompt: 9,010.
    const previous = receipt({
      provider: "anthropic",
      model: "claude-sonnet-5-5",
      body: CLAUDE_BODY,
      usage: usage({ inputTokens: 100, cacheReadTokens: 9_000 }),
      prefix: prefix(),
    });
    const current = receipt({
      provider: "deepseek",
      model: "deepseek-flash",
      body: DEEPSEEK_BODY,
      usage: usage({ inputTokens: 9_010, cacheReadTokens: 0 }),
      prefix: prefix(),
    });
    const result = computeReceiptCache(previous, current, NO_OPENROUTER);
    expect(result?.state).toBe("explained");
    expect(result?.causes).toEqual(["model"]);
    expect(result?.readAgainTokens).toBe(9_010);
  });

  it("skips body comparisons after a provider switch but keeps model and prefix hashes", () => {
    const previous = receipt({
      provider: "anthropic",
      model: "claude-sonnet-5-5",
      body: CLAUDE_BODY,
      usage: usage({ inputTokens: 10_000, cacheReadTokens: 0 }),
      prefix: prefix({ memoryHash: "a" }),
    });
    const current = receipt({
      provider: "deepseek",
      model: "deepseek-flash",
      body: DEEPSEEK_BODY,
      usage: usage({ inputTokens: 10_000, cacheReadTokens: 0 }),
      prefix: prefix({ memoryHash: "b" }),
    });
    const result = computeReceiptCache(previous, current, NO_OPENROUTER);
    expect(result?.state).toBe("explained");
    expect(result?.causes).toEqual(["model", "memory"]);
    expect(result?.causes).not.toContain("tools");
    expect(result?.causes).not.toContain("system");
    expect(result?.causes).not.toContain("effort");
    expect(result?.causes).not.toContain("history");
  });

  it("returns nothing when every pair was skipped for an unreadable body", () => {
    const previous = receipt({
      provider: "anthropic",
      model: "claude-sonnet-5-5",
      body: "{not json",
      usage: usage(),
      prefix: prefix(),
    });
    const current = receipt({
      provider: "anthropic",
      model: "claude-sonnet-5-5",
      body: CLAUDE_BODY,
      usage: usage(),
      prefix: prefix(),
    });
    expect(computeReceiptCache(previous, current, NO_OPENROUTER)).toBeUndefined();
  });

  it("tells Vite to scan only index.html for dependencies", () => {
    const vite = readFileSync(`${process.cwd()}/vite.config.ts`, "utf8");
    expect(vite).toContain('entries: ["index.html"]');
  });
});
