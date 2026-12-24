import { describe, expect, it } from "vitest";
import { makerIconForOllama, newestFirst, parseTags } from "./ollama-models";

const TAGS = JSON.stringify({
  models: [
    {
      name: "llama3.3:70b",
      model: "llama3.3:70b",
      modified_at: "2026-12-01T10:00:00Z",
      size: 42,
      digest: "abc",
      details: { family: "llama", parameter_size: "70B", quantization_level: "Q4_K_M" },
    },
    {
      name: "gpt-oss:120b-cloud",
      model: "gpt-oss:120b-cloud",
      remote_model: "gpt-oss:120b",
      remote_host: "https://ollama.com",
      details: { family: "gptoss", parameter_size: "120B" },
    },
    { name: "gemma4:cloud", model: "gemma4:cloud" },
    { name: "mystery:latest", model: "mystery:latest" },
  ],
});

describe("parseTags", () => {
  it("keeps the name, family and parameter size", () => {
    expect(parseTags(TAGS)[0]).toEqual({
      id: "llama3.3:70b",
      name: "llama3.3:70b",
      family: "llama",
      parameterSize: "70B",
      modifiedAt: "2026-12-01T10:00:00Z",
      remote: false,
    });
  });

  it("marks a remote_host entry as remote", () => {
    expect(parseTags(TAGS)[1]?.remote).toBe(true);
  });

  it("marks a :cloud or -cloud name as remote without a remote_host", () => {
    expect(parseTags(TAGS)[2]?.remote).toBe(true);
  });

  it("returns an empty list for junk without throwing", () => {
    expect(parseTags("not json")).toEqual([]);
    expect(parseTags('{"models":null}')).toEqual([]);
  });
});

describe("newestFirst", () => {
  it("puts the most recently changed local copy first and an unknown date last", () => {
    const models = parseTags(
      JSON.stringify({
        models: [
          { name: "old", modified_at: "2026-11-01T00:00:00Z" },
          { name: "new", modified_at: "2026-12-02T00:00:00Z" },
          { name: "middle", modified_at: "2026-11-15T00:00:00Z" },
          { name: "unknown" },
        ],
      }),
    );
    expect(newestFirst(models).map((model) => model.name)).toEqual([
      "new",
      "middle",
      "old",
      "unknown",
    ]);
  });
});

describe("makerIconForOllama", () => {
  const cases: Array<[string, string]> = [
    ["gpt-oss:120b", "openai"],
    ["gpt-oss:20b", "openai"],
    ["gemma4:31b", "google"],
    ["llama3.3:70b", "meta_ai"],
    ["qwen3:32b", "qwen"],
    ["deepseek-v4.1-flash", "deepseek"],
    ["mistral-large-4", "mistral"],
    ["ministral-3", "mistral"],
    ["devstral-small", "mistral"],
    ["magistral-medium", "mistral"],
    ["glm-5.3", "zai"],
    ["kimi-k3", "moonshot"],
    ["minimax-m3", "minimax"],
    ["nemotron-3-super", "nvidia"],
    ["command-r", "cohere"],
    ["cogito:8b", "model-16"],
    ["mimo-7b", "xiaomi_mimo"],
    ["my-notes-tuned:latest", "model-16"],
  ];

  for (const [name, icon] of cases) {
    it(`maps ${name} to ${icon}`, () => {
      expect(makerIconForOllama(name)).toBe(icon);
    });
  }

  it("never returns a blank", () => {
    expect(makerIconForOllama("")).toBe("model-16");
  });
});
