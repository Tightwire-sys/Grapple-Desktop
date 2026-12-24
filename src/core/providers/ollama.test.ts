import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  DEFAULT_MAX_TOKENS,
  OLLAMA_CLOUD_BASE,
  OLLAMA_LOCAL_BASE,
} from "../config";
import type { Message } from "../types";
import { buildOllamaRequest } from "./ollama";

function message(role: Message["role"], text: string, n: number): Message {
  return { id: `m${n}`, role, text, createdAt: "2026-12-02T00:00:00.000Z" };
}

const TURNS: Message[] = [
  message("user", "What is an SSE event?", 1),
  message("assistant", "A named block of text separated by a blank line.", 2),
  message("user", "Give an example.", 3),
];

function golden(): string {
  const text = readFileSync(
    new URL(`../../../tests/fixtures/ollama/request-multiturn.json`, import.meta.url),
    "utf8",
  );
  return text.endsWith("\n") ? text.slice(0, -1) : text;
}

function built(provider: "ollama" | "ollama-cloud") {
  const result = buildOllamaRequest({ provider, model: "gpt-oss:120b", messages: TURNS });
  if (!result.ok) throw new Error(`expected ok, got ${result.error.message}`);
  return result.request;
}

describe("buildOllamaRequest", () => {
  it("golden-tests the body bytes on this Mac", () => {
    expect(built("ollama").body).toBe(golden());
    expect(built("ollama").url).toBe(`${OLLAMA_LOCAL_BASE}/api/chat`);
  });

  it("golden-tests the body bytes for Ollama Cloud", () => {
    expect(built("ollama-cloud").body).toBe(golden());
    expect(built("ollama-cloud").url).toBe(`${OLLAMA_CLOUD_BASE}/api/chat`);
  });

  it("differs between the hosts only in the URL", () => {
    const local = built("ollama");
    const cloud = built("ollama-cloud");
    expect(local.headers).toEqual(cloud.headers);
    expect(local.body).toBe(cloud.body);
    expect(local.url).not.toBe(cloud.url);
  });

  it("sends only a content-type header; Rust adds the bearer", () => {
    expect(Object.keys(built("ollama-cloud").headers)).toEqual(["content-type"]);
    expect(built("ollama-cloud").headers["content-type"]).toBe("application/json");
  });

  it("sends stream true and the token limit, and leaves think, format, tools and keep_alive out", () => {
    const body = JSON.parse(built("ollama").body) as Record<string, unknown>;
    expect(Object.keys(body)).toEqual(["model", "messages", "stream", "options"]);
    expect(body.stream).toBe(true);
    expect(body.options).toEqual({ num_predict: DEFAULT_MAX_TOKENS });
    for (const key of ["think", "format", "tools", "keep_alive"]) {
      expect(key in body).toBe(false);
    }
  });

  it("rejects a conversation that does not end with the user", () => {
    const result = buildOllamaRequest({
      provider: "ollama",
      model: "llama3.3:70b",
      messages: [message("user", "Hi", 1), message("assistant", "Hello", 2)],
    });
    expect(result.ok).toBe(false);
  });
});
