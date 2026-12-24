import { describe, expect, it } from "vitest";
import { rankModels } from "./model-rank";
import type { ModelUse } from "./model-rank";

const NOW = "2026-12-03T00:00:00.000Z";

function daysAgo(days: number): string {
  return new Date(Date.parse(NOW) - days * 24 * 60 * 60 * 1000).toISOString();
}

function model(id: string, provider = "openrouter"): { provider: string; id: string; name: string } {
  return { provider, id, name: id };
}

function use(id: string, at: string, provider = "openrouter"): ModelUse {
  return { provider, id, at };
}

const MODELS = [model("a"), model("b"), model("c")];

describe("rankModels", () => {
  it("puts the models you used first, whatever their popularity", () => {
    const ranked = rankModels(MODELS, [use("c", NOW)], NOW);
    expect(ranked.map((entry) => entry.id)).toEqual(["c", "a", "b"]);
  });

  it("decays each send by half every 14 days", () => {
    // Three sends two weeks ago score 1.5; one send today scores 1.
    const ranked = rankModels(
      MODELS,
      [use("b", daysAgo(14)), use("b", daysAgo(14)), use("b", daysAgo(14)), use("a", NOW)],
      NOW,
    );
    expect(ranked.map((entry) => entry.id)).toEqual(["b", "a", "c"]);
  });

  it("ignores a send older than 30 days", () => {
    const ranked = rankModels(MODELS, [use("c", daysAgo(31))], NOW);
    expect(ranked.map((entry) => entry.id)).toEqual(["a", "b", "c"]);
  });

  it("counts a send exactly 30 days old", () => {
    const ranked = rankModels(MODELS, [use("c", daysAgo(30))], NOW);
    expect(ranked.map((entry) => entry.id)).toEqual(["c", "a", "b"]);
  });

  it("breaks a score tie by popularity, then keeps the rest in order", () => {
    const ranked = rankModels(
      MODELS,
      [use("c", NOW), use("b", NOW)],
      NOW,
    );
    expect(ranked.map((entry) => entry.id)).toEqual(["b", "c", "a"]);
  });

  it("ignores usage for a model that is no longer in the list", () => {
    const ranked = rankModels(MODELS, [use("gone", NOW), use("b", NOW)], NOW);
    expect(ranked.map((entry) => entry.id)).toEqual(["b", "a", "c"]);
  });

  it("keeps providers apart when they share a model id", () => {
    const ranked = rankModels(
      MODELS,
      [use("c", NOW, "anthropic")],
      NOW,
    );
    expect(ranked.map((entry) => entry.id)).toEqual(["a", "b", "c"]);
  });

  it("does not let a future timestamp inflate a score", () => {
    const ranked = rankModels(MODELS, [use("c", daysAgo(-5))], NOW);
    expect(ranked.map((entry) => entry.id)).toEqual(["c", "a", "b"]);
  });

  it("leaves a list with no usage in popularity order", () => {
    expect(rankModels(MODELS, [], NOW).map((entry) => entry.id)).toEqual(["a", "b", "c"]);
  });
});
