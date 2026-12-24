import { describe, expect, it } from "vitest";
import { composerPlaceholder, idParts, modelButtonName } from "../core/model-display";
import type { OpenRouterModel } from "../core/openrouter-models";

const OPENROUTER: OpenRouterModel[] = [
  {
    id: "deepseek/deepseek-v4",
    name: "DeepSeek V4",
    inUsdPerM: 0.27,
    outUsdPerM: 1.1,
  },
];

describe("idParts", () => {
  it("splits a model id after each slash and rejoins to the same id", () => {
    for (const id of ["a/b/c", "no-slash", "trailing/"]) {
      expect(idParts(id).join("")).toBe(id);
    }
  });

  it("keeps the slash with the piece before it", () => {
    expect(idParts("a/b/c")).toEqual(["a/", "b/", "c"]);
    expect(idParts("no-slash")).toEqual(["no-slash"]);
    expect(idParts("trailing/")).toEqual(["trailing/"]);
  });
});

describe("modelButtonName", () => {
  it("names a removed demo and no model", () => {
    expect(modelButtonName({ provider: "demo", id: "grapple-demo" }, [])).toBe("Demo (removed)");
    expect(modelButtonName(null, [])).toBe("Pick a model");
  });

  it("names a direct Claude model", () => {
    expect(modelButtonName({ provider: "anthropic", id: "claude-haiku-5-5" }, [])).toBe(
      "Claude Haiku 5.5",
    );
  });

  it("uses OpenRouter's stripped name when the list has it", () => {
    expect(
      modelButtonName({ provider: "openrouter", id: "deepseek/deepseek-v4" }, OPENROUTER),
    ).toBe("DeepSeek V4");
    expect(modelButtonName({ provider: "openrouter", id: "gone/model" }, OPENROUTER)).toBe(
      "gone/model",
    );
  });

  it("names an Ollama model by its name", () => {
    expect(modelButtonName({ provider: "ollama", id: "gpt-oss:120b" }, [])).toBe(
      "gpt-oss:120b",
    );
    expect(modelButtonName({ provider: "ollama-cloud", id: "gemma4:31b" }, [])).toBe(
      "gemma4:31b",
    );
  });
});

describe("composerPlaceholder", () => {
  it("asks for a message before the chat has any", () => {
    expect(composerPlaceholder("gpt-oss:120b", false)).toBe("Message gpt-oss:120b…");
  });

  it("asks for a reply once the chat has messages", () => {
    expect(composerPlaceholder("gpt-oss:120b", true)).toBe("Reply to gpt-oss:120b…");
  });
});
