import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { NAMING_REASONING_MAX_TOKENS, OPENAI_MODELS, OPENAI_RESPONSES_URL, SUMMARY_MAX_OUTPUT_TOKENS } from "../config";
import { NAMING_SYSTEM_TEXT, namingConversation, namingUserText } from "../chat-naming";
import { effortLevelsFor } from "../effort";
import { summaryConversation, SUMMARY_SYSTEM_TEXT } from "../summary";
import { openaiTools } from "../tools/definitions";
import type { LoadedFile, LoadedImage, Message } from "../types";
import { buildOpenAIRequest } from "./openai";

function fixture(name: string): string {
  const text = readFileSync(
    new URL(`../../../tests/fixtures/openai/${name}`, import.meta.url),
    "utf8",
  );
  return text.endsWith("\n") ? text.slice(0, -1) : text;
}

function message(id: string, role: Message["role"], text: string, extra: Partial<Message> = {}): Message {
  return { id, role, text, createdAt: "2026-12-23T10:00:00.000Z", ...extra };
}

const IMAGE: LoadedImage = {
  sha256: "1".repeat(64),
  ext: "png",
  mediaType: "image/png",
  bytes: 8,
  name: "pixel.png",
  width: 1,
  height: 1,
  base64: "iVBORw0KGgo=",
};

const TEXT_FILE: LoadedFile = {
  sha256: "2".repeat(64),
  ext: "txt",
  name: "notes.txt",
  bytes: 18,
  kind: "text",
  lines: 2,
  text: "line one\nline two",
};

function built(input: Parameters<typeof buildOpenAIRequest>[0]) {
  const result = buildOpenAIRequest(input);
  if (!result.ok) throw new Error(`expected ok, got ${result.error.message}`);
  return result.request;
}

describe("buildOpenAIRequest", () => {
  it("matches the plain fixture byte for byte and keeps the key order", () => {
    const request = built({
      model: "gpt-6.2-sol",
      messages: [message("m1", "user", "Hi")],
      maxTokens: 2048,
    });
    expect(request.url).toBe(OPENAI_RESPONSES_URL);
    expect(request.url).toBe("https://api.openai.com/v1/responses");
    expect(request.headers).toEqual({ "content-type": "application/json" });
    expect(request.body).toBe(fixture("request-plain.json"));
    expect(Object.keys(JSON.parse(request.body) as Record<string, unknown>)).toEqual([
      "model",
      "store",
      "input",
      "stream",
      "max_output_tokens",
    ]);
    expect(JSON.parse(request.body).store).toBe(false);
    expect(request.headers).not.toHaveProperty("authorization");
  });

  it("puts the system text first as a developer message, never instructions", () => {
    const request = built({
      model: "gpt-6.2-sol",
      system: "Be brief.",
      messages: [message("m1", "user", "Hi")],
      maxTokens: 2048,
    });
    expect(request.body).toBe(fixture("request-system.json"));
    const body = JSON.parse(request.body) as { instructions?: unknown; input: unknown[] };
    expect(body.instructions).toBeUndefined();
    expect(body.input[0]).toEqual({ role: "developer", content: "Be brief." });
  });

  it("sends reasoning effort only when chosen, and offers Low, Medium and High", () => {
    const request = built({
      model: "gpt-6.2-sol",
      messages: [message("m1", "user", "Hi")],
      maxTokens: 2048,
      effort: "high",
    });
    expect(request.body).toBe(fixture("request-effort.json"));
    expect(Object.keys(JSON.parse(request.body) as Record<string, unknown>)).toEqual([
      "model",
      "store",
      "reasoning",
      "input",
      "stream",
      "max_output_tokens",
    ]);
    const plain = built({
      model: "gpt-6.2-sol",
      messages: [message("m1", "user", "Hi")],
      maxTokens: 2048,
    });
    expect(JSON.parse(plain.body).reasoning).toBeUndefined();
    expect(effortLevelsFor({ provider: "openai", id: "gpt-6.2-sol" })).toEqual({
      levels: ["low", "medium", "high"],
      defaultLabel: "medium",
    });
    for (const model of OPENAI_MODELS) {
      expect(effortLevelsFor({ provider: "openai", id: model.id })?.defaultLabel).toBe("medium");
    }
  });

  it("builds OpenAI function tools with strict false and keeps key order", () => {
    const request = built({
      model: "gpt-6.2-sol",
      messages: [message("m1", "user", "Hi")],
      maxTokens: 2048,
      tools: true,
    });
    const body = JSON.parse(request.body) as {
      tools: Array<Record<string, unknown>>;
      [key: string]: unknown;
    };
    expect(Object.keys(body)).toEqual([
      "model",
      "store",
      "tools",
      "input",
      "stream",
      "max_output_tokens",
    ]);
    expect(body.tools.length).toBeGreaterThan(5);
    const expected = openaiTools(false, { files: true });
    expect(body.tools).toEqual(expected);
    expect(body.tools[0]).toMatchObject({
      type: "function",
      name: "list_files",
      strict: false,
    });
    expect(Object.keys(body.tools[0]!)).toEqual([
      "type",
      "name",
      "description",
      "parameters",
      "strict",
    ]);
    for (const tool of body.tools) {
      expect(tool.type).toBe("function");
      expect(tool.strict).toBe(false);
      expect(tool.function).toBeUndefined();
    }
  });

  it("sends images as input_image data URLs after the user's text", () => {
    const request = built({
      model: "gpt-6.2-sol",
      messages: [message("m1", "user", "What is this?", { images: [IMAGE] })],
      maxTokens: 2048,
    });
    expect(request.body).toBe(fixture("request-image.json"));
  });

  it("sends a text file and a PDF as extracted input_text", () => {
    const request = built({
      model: "gpt-6.2-sol",
      messages: [message("m1", "user", "Read this", { files: [TEXT_FILE] })],
      maxTokens: 2048,
    });
    expect(request.body).toBe(fixture("request-file.json"));
    const pdf: LoadedFile = {
      sha256: "3".repeat(64),
      ext: "pdf",
      name: "report.pdf",
      bytes: 40,
      kind: "pdf",
      pages: 2,
      text: "--- page 1 of 2 ---\nOne\n--- page 2 of 2 ---\nTwo",
    };
    const pdfRequest = built({
      model: "gpt-6.2-sol",
      messages: [message("m2", "user", "Sum it", { files: [pdf] })],
      maxTokens: 2048,
    });
    const content = (
      JSON.parse(pdfRequest.body) as {
        input: Array<{ role: string; content: Array<{ type: string; text?: string }> }>;
      }
    ).input[0]!.content;
    expect(content).toEqual([
      { type: "input_text", text: "Sum it" },
      {
        type: "input_text",
        text: "[Attached file: report.pdf, 2 pages]\n--- page 1 of 2 ---\nOne\n--- page 2 of 2 ---\nTwo",
      },
    ]);
    expect(pdfRequest.body).not.toContain("input_file");
    expect(pdfRequest.body).not.toContain('"file_data"');
  });

  it("adds the built-in web search tool and max_tool_calls only for the built-in search", () => {
    const request = built({
      model: "gpt-6.2-sol",
      messages: [message("m1", "user", "Hi")],
      maxTokens: 2048,
      fetchPage: true,
      webSearch: true,
    });
    expect(request.body).toBe(fixture("request-web.json"));
    const body = JSON.parse(request.body) as {
      tools: Array<Record<string, unknown>>;
      max_tool_calls?: number;
    };
    expect(body.tools[body.tools.length - 1]).toEqual({ type: "web_search" });
    expect(body.max_tool_calls).toBe(5);
    expect(body.tools.some((tool) => tool.name === "web_search")).toBe(false);

    const own = built({
      model: "gpt-6.2-sol",
      messages: [message("m1", "user", "Hi")],
      maxTokens: 2048,
      fetchPage: true,
      ownSearch: true,
    });
    expect(own.body).toBe(fixture("request-own-search.json"));
    const ownBody = JSON.parse(own.body) as {
      tools: Array<Record<string, unknown>>;
      max_tool_calls?: number;
    };
    expect(ownBody.max_tool_calls).toBeUndefined();
    expect(ownBody.tools.map((tool) => tool.name)).toEqual(["fetch_page", "web_search"]);
    expect(ownBody.tools.some((tool) => tool.type === "web_search")).toBe(false);
  });

  it("builds naming and summary bodies with low reasoning and their token caps", () => {
    const naming = namingConversation({
      id: "n1",
      title: "Chat",
      model: { provider: "openai", id: "gpt-6.3-astra" },
      messageId: "m1",
      createdAt: "2026-12-23T10:00:00.000Z",
      messageText: "Hello",
      replyText: "Hi!",
    });
    expect(naming.effort).toBe("low");
    expect(naming.maxOutputTokens).toBe(NAMING_REASONING_MAX_TOKENS);
    expect(naming.system).toBe(NAMING_SYSTEM_TEXT);
    const namingRequest = built({
      model: naming.model.id,
      system: naming.system,
      messages: naming.messages,
      maxTokens: naming.maxOutputTokens,
      effort: naming.effort,
    });
    expect(namingRequest.body).toBe(fixture("request-naming.json"));
    expect(namingUserText({ messageText: "Hello", replyText: "Hi!" })).toContain("<message>\nHello");

    const summary = summaryConversation({
      id: "s1",
      title: "Chat",
      model: { provider: "openai", id: "gpt-6.2-sol" },
      messageId: "m2",
      createdAt: "2026-12-23T10:00:00.000Z",
      text: "Person: Hello",
    });
    expect(summary.effort).toBe("low");
    expect(summary.maxOutputTokens).toBe(SUMMARY_MAX_OUTPUT_TOKENS);
    expect(summary.system).toBe(SUMMARY_SYSTEM_TEXT);
    const summaryRequest = built({
      model: summary.model.id,
      system: summary.system,
      messages: summary.messages,
      maxTokens: summary.maxOutputTokens,
      effort: summary.effort,
    });
    expect(summaryRequest.body).toBe(fixture("request-summary.json"));
  });

  it("never builds a request without store false", () => {
    const cases: Array<Partial<Parameters<typeof buildOpenAIRequest>[0]>> = [
      {},
      { effort: "low" },
      { effort: "medium" },
      { effort: "high" },
      { tools: true },
      { fetchPage: true, webSearch: true },
      { fetchPage: true, ownSearch: true },
      { system: "System text" },
    ];
    for (const model of OPENAI_MODELS) {
      for (const extra of cases) {
        const request = built({
          model: model.id,
          messages: [message("m1", "user", "Hi")],
          ...extra,
        });
        const body = JSON.parse(request.body) as { store?: unknown };
        expect(body.store, `${model.id} ${JSON.stringify(extra)}`).toBe(false);
        expect(Object.keys(body).slice(0, 2)).toEqual(["model", "store"]);
      }
    }
  });
});
