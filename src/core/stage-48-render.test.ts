import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { chatFromConversation, parseChat, serializeChat } from "./chat-file";
import { estimateConversationImageTokens } from "./cost";
import { bytesToBase64, expandBody } from "./images";
import { buildAnthropicRequest } from "./providers/anthropic";
import { buildDeepSeekRequest } from "./providers/deepseek";
import { buildOllamaRequest } from "./providers/ollama";
import { buildOpenRouterRequest } from "./providers/openrouter";
import type { SendEvent, SendRequest } from "./providers/send-events";
import { runReply } from "./run-reply";
import { parseResult } from "./tools/envelope";
import { executeReadTool } from "./tools/execute";
import type { ToolHost } from "./tools/execute";
import { canSeeImages } from "./vision";
import type { Conversation, Message, Receipt, ToolCall } from "./types";

const NOW = "2026-12-16T10:00:00.000Z";
const encoder = new TextEncoder();

function pngBytes(width = 40, height = 20): Uint8Array {
  const bytes = new Uint8Array(32);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  return bytes;
}

const PNG = bytesToBase64(pngBytes());
const SHA = createHash("sha256").update(pngBytes()).digest("hex");

function envelope(): string {
  return [
    "status: ok",
    "meta: path=report.pdf page=2 pages=12 pixels=1190x1684",
    "---",
    "Page 2 of 12 is attached as an image.",
  ].join("\n");
}

function renderResult() {
  return {
    content: envelope(),
    isError: false,
    images: [{ mediaType: "image/png", base64: PNG }],
  };
}

function renderCall(overrides: Partial<ToolCall> = {}): ToolCall {
  return {
    id: "call_1",
    name: "render_page",
    input: { path: "report.pdf", page: 2 },
    result: renderResult(),
    state: "done",
    images: [{ mediaType: "image/png", bytes: 32 }],
    ...overrides,
  };
}

function messagesForRound(): Message[] {
  return [
    { id: "u1", role: "user", text: "Look at page 2", createdAt: NOW },
    {
      id: "a1",
      role: "assistant",
      text: "",
      createdAt: NOW,
      rounds: [{ text: "", calls: [renderCall()] }],
    },
    { id: "u2", role: "user", text: "What is on it?", createdAt: NOW },
  ];
}

function host(overrides: Partial<ToolHost> = {}): ToolHost {
  return {
    project: "Thesis",
    list: async () => [],
    read: async () => "",
    write: async () => {},
    trash: async () => "",
    undoPut: async () => {},
    undoGet: async () => "",
    permission: async () => "allow",
    renderPage: async (_path, page) => {
      if (page > 2) throw { kind: "bad_range", pages: 2 };
      return {
        mediaType: "image/png",
        base64: PNG,
        width: 40,
        height: 20,
        pages: 2,
      };
    },
    ...overrides,
  };
}

function textStream(text: string): string {
  return [
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","usage":{"input_tokens":5}}}\n\n',
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
    `event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":${JSON.stringify(text)}}}\n\n`,
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":2}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ].join("");
}

function toolStream(call: { id: string; name: string; input: unknown }): string {
  return [
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","usage":{"input_tokens":5}}}\n\n',
    `event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":${JSON.stringify(call.id)},"name":${JSON.stringify(call.name)},"input":{}}}\n\n`,
    `event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":${JSON.stringify(JSON.stringify(call.input))}}}\n\n`,
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":2}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ].join("");
}

async function drain(conversation: Conversation, streams: string[], toolHost: ToolHost): Promise<{
  bodies: string[];
  receipt: Receipt;
}> {
  const bodies: string[] = [];
  let counter = 0;
  const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
    const index = bodies.length;
    bodies.push(request.body);
    onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
    onEvent({ type: "head", status: 200, requestId: `req_${index + 1}` });
    onEvent({ type: "chunk", bytes: encoder.encode(streams[index] ?? textStream("Done.")) });
    onEvent({ type: "end" });
  };
  const generator = runReply(conversation, {
    now: () => NOW,
    sleep: async () => {},
    newId: () => `id-${++counter}`,
    send,
    tools: toolHost,
  });
  for (;;) {
    const next = await generator.next();
    if (next.done) return { bodies, receipt: next.value };
  }
}

describe("stage 48 Part B: render_page availability and tools", () => {
  it("offers render_page exactly for models canSeeImages accepts", () => {
    const catalog = {
      openRouterModels: [
        { id: "vision/model", inputModalities: ["text", "image"] },
        { id: "text/model", inputModalities: ["text"] },
      ],
    };
    const cases: Array<{
      model: Conversation["model"];
      expected: boolean;
    }> = [
      { model: { provider: "deepseek", id: "deepseek-flash" }, expected: true },
      { model: { provider: "deepseek", id: "deepseek-v4-pro" }, expected: false },
      { model: { provider: "anthropic", id: "claude-opus-5-5" }, expected: true },
      { model: { provider: "openrouter", id: "vision/model" }, expected: true },
      { model: { provider: "openrouter", id: "text/model" }, expected: false },
    ];
    for (const item of cases) {
      const vision = canSeeImages(item.model, catalog).canSee;
      expect(vision, `${item.model.provider}:${item.model.id}`).toBe(item.expected);
      if (item.model.provider === "deepseek") {
        const built = buildDeepSeekRequest({
          model: item.model.id,
          messages: [{ id: "u1", role: "user", text: "Hi", createdAt: NOW }],
          tools: true,
          vision,
        });
        expect(built.ok).toBe(true);
        if (built.ok) {
          const body = JSON.parse(built.request.body) as {
            tools: Array<{ function: { name: string } }>;
          };
          expect(
            body.tools.some((tool) => tool.function.name === "render_page"),
          ).toBe(item.expected);
        }
      }
      if (item.model.provider === "openrouter") {
        const built = buildOpenRouterRequest({
          model: item.model.id,
          messages: [{ id: "u1", role: "user", text: "Hi", createdAt: NOW }],
          tools: true,
          vision,
        });
        expect(built.ok).toBe(true);
        if (built.ok) {
          const body = JSON.parse(built.request.body) as {
            tools: Array<{ function: { name: string } }>;
          };
          expect(
            body.tools.some((tool) => tool.function.name === "render_page"),
          ).toBe(item.expected);
        }
      }
    }
  });

  it("appends render_page after replace_file only when vision is on", () => {
    const messages: Message[] = [{ id: "u1", role: "user", text: "Hi", createdAt: NOW }];
    const without = buildAnthropicRequest({ model: "claude-opus-5-5", messages, tools: true });
    const withVision = buildAnthropicRequest({
      model: "claude-opus-5-5",
      messages,
      tools: true,
      vision: true,
    });
    expect(without.ok && withVision.ok).toBe(true);
    if (!without.ok || !withVision.ok) return;
    const plainTools = (JSON.parse(without.request.body) as { tools: Array<{ name: string }> }).tools;
    const visionTools = (JSON.parse(withVision.request.body) as { tools: Array<{ name: string }> }).tools;
    expect(plainTools.map((tool) => tool.name)).not.toContain("render_page");
    expect(visionTools[visionTools.length - 1]?.name).toBe("render_page");
    const definition = visionTools[visionTools.length - 1] as unknown as {
      name: string;
      description: string;
      input_schema: {
        properties: Record<string, { type: string; description: string }>;
        required: string[];
      };
    };
    expect(definition.description).toBe(
      "Look at one page of a PDF, or at an image file, as a picture. Use it to check layout, formatting, charts or scanned pages; use read_file for the text. Pages are rendered at most 1568 pixels on the long side.",
    );
    expect(Object.keys(definition.input_schema.properties)).toEqual(["path", "page"]);
    expect(definition.input_schema.required).toEqual(["path"]);
  });
});

describe("stage 48 Part B: exact provider bodies for one render_page round", () => {
  const messages = messagesForRound();
  const text = envelope();

  it("Anthropic puts the text then the image inside the tool_result block", () => {
    const built = buildAnthropicRequest({
      model: "claude-opus-5-5",
      messages,
      tools: true,
      vision: true,
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const body = JSON.parse(built.request.body) as { messages: unknown[] };
    expect(body.messages).toEqual([
      { role: "user", content: "Look at page 2" },
      {
        role: "assistant",
        content: [
          {
            type: "tool_use",
            id: "call_1",
            name: "render_page",
            input: { path: "report.pdf", page: 2 },
          },
        ],
      },
      {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "call_1",
            content: [
              { type: "text", text },
              {
                type: "image",
                source: { type: "base64", media_type: "image/png", data: PNG },
              },
            ],
          },
        ],
      },
      { role: "user", content: "What is on it?" },
    ]);
  });

  it("DeepSeek puts content parts in the role tool message", () => {
    const built = buildDeepSeekRequest({
      model: "deepseek-flash",
      messages,
      tools: true,
      vision: true,
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const body = JSON.parse(built.request.body) as { messages: unknown[] };
    expect(body.messages).toEqual([
      { role: "user", content: "Look at page 2" },
      {
        role: "assistant",
        content: null,
        reasoning_content: "",
        tool_calls: [
          {
            id: "call_1",
            type: "function",
            function: { name: "render_page", arguments: JSON.stringify({ path: "report.pdf", page: 2 }) },
          },
        ],
      },
      {
        role: "tool",
        tool_call_id: "call_1",
        content: [
          { type: "text", text },
          {
            type: "image_url",
            image_url: { url: `data:image/png;base64,${PNG}` },
          },
        ],
      },
      { role: "user", content: "What is on it?" },
    ]);
  });

  it("OpenRouter keeps the tool message as text and adds one user image message after it", () => {
    const built = buildOpenRouterRequest({
      model: "acme/vision",
      messages,
      tools: true,
      vision: true,
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const body = JSON.parse(built.request.body) as { messages: unknown[] };
    expect(body.messages).toEqual([
      { role: "user", content: "Look at page 2" },
      {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: "call_1",
            type: "function",
            function: { name: "render_page", arguments: JSON.stringify({ path: "report.pdf", page: 2 }) },
          },
        ],
      },
      { role: "tool", tool_call_id: "call_1", content: text },
      {
        role: "user",
        content: [
          {
            type: "text",
            text: "[From Grapple, not written by the person: the image for render_page call call_1.]",
          },
          {
            type: "image_url",
            image_url: { url: `data:image/png;base64,${PNG}` },
          },
        ],
      },
      { role: "user", content: "What is on it?" },
    ]);
  });

  it("Ollama adds the follow-up user message with images", () => {
    const built = buildOllamaRequest({
      provider: "ollama",
      model: "qwen3:8b",
      messages,
      tools: true,
      vision: true,
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const body = JSON.parse(built.request.body) as { messages: unknown[] };
    expect(body.messages).toEqual([
      { role: "user", content: "Look at page 2" },
      {
        role: "assistant",
        content: "",
        tool_calls: [
          {
            id: "call_1",
            function: { name: "render_page", arguments: { path: "report.pdf", page: 2 } },
          },
        ],
      },
      { role: "tool", content: text, tool_name: "render_page" },
      {
        role: "user",
        content: "[From Grapple, not written by the person: the image for render_page call call_1.]",
        images: [PNG],
      },
      { role: "user", content: "What is on it?" },
    ]);
  });
});

describe("stage 48 Part B: executing render_page", () => {
  it("returns the envelope and image on success", async () => {
    const outcome = await executeReadTool(
      "render_page",
      { path: "report.pdf", page: 2 },
      "Thesis",
      host(),
    );
    expect(outcome.result.isError).toBe(false);
    const parsed = parseResult(outcome.result.content);
    expect(parsed.status).toBe("ok");
    expect(parsed.meta).toContain("path=report.pdf");
    expect(parsed.meta).toContain("page=2");
    expect(parsed.meta).toContain("pages=2");
    expect(parsed.meta).toContain("40x20");
    expect(parsed.payload).toBe("Page 2 of 2 is attached as an image.");
    expect(outcome.result.images).toEqual([{ mediaType: "image/png", base64: PNG }]);
  });

  it("maps errors to BAD_RANGE, TOO_LONG, INTERNAL and NOT_TEXT", async () => {
    const badRange = await executeReadTool(
      "render_page",
      { path: "report.pdf", page: 3 },
      "Thesis",
      host(),
    );
    expect(parseResult(badRange.result.content).code).toBe("BAD_RANGE");

    const tooLong = await executeReadTool(
      "render_page",
      { path: "report.pdf" },
      "Thesis",
      host({
        renderPage: async () => {
          throw { kind: "too_large" };
        },
      }),
    );
    expect(parseResult(tooLong.result.content).code).toBe("TOO_LONG");

    const internal = await executeReadTool(
      "render_page",
      { path: "report.pdf" },
      "Thesis",
      host({
        renderPage: async () => {
          throw new Error("boom");
        },
      }),
    );
    expect(parseResult(internal.result.content).code).toBe("INTERNAL");

    const word = await executeReadTool(
      "render_page",
      { path: "report.docx" },
      "Thesis",
      host(),
    );
    const parsedWord = parseResult(word.result.content);
    expect(parsedWord.code).toBe("NOT_TEXT");
    expect(parsedWord.hint).toBe("Word pages can't be rendered yet. Use read_file for the text.");

    const zeroPage = await executeReadTool(
      "render_page",
      { path: "report.pdf", page: 0 },
      "Thesis",
      host(),
    );
    expect(parseResult(zeroPage.result.content).code).toBe("BAD_RANGE");
  });

  it("re-renders a stored page on replay and uses the missing text when the file is gone", async () => {
    let calls = 0;
    const replayConversation: Conversation = {
      id: "c1",
      title: "Replay",
      model: { provider: "anthropic", id: "claude-opus-5-5" },
      tools: { files: true, vision: true },
      messages: [
        { id: "u1", role: "user", text: "Look", createdAt: NOW },
        {
          id: "a1",
          role: "assistant",
          text: "",
          createdAt: NOW,
          rounds: [
            {
              text: "",
              calls: [
                renderCall({
                  result: { content: envelope(), isError: false },
                }),
              ],
            },
          ],
        },
        { id: "u2", role: "user", text: "Again", createdAt: NOW },
      ],
    };
    const live = await drain(
      replayConversation,
      [textStream("Done.")],
      host({
        renderPage: async () => {
          calls += 1;
          return { mediaType: "image/png", base64: PNG, width: 40, height: 20, pages: 12 };
        },
      }),
    );
    expect(calls).toBe(1);
    expect(live.bodies[0]).toContain(PNG);

    const missing = await drain(
      replayConversation,
      [textStream("Gone.")],
      host({
        renderPage: async () => {
          throw new Error("missing");
        },
      }),
    );
    expect(missing.bodies[0]).not.toContain(PNG);
    expect(missing.bodies[0]).toContain("The page image is no longer available.");
  });

  it("records the image bytes in the receipt calls in order (rule 74)", async () => {
    const { bodies, receipt } = await drain(
      {
        id: "c1",
        title: "Receipt",
        model: { provider: "anthropic", id: "claude-opus-5-5" },
        tools: { files: true, vision: true },
        messages: [{ id: "u1", role: "user", text: "Look at page 2", createdAt: NOW }],
      },
      [
        toolStream({ id: "call_1", name: "render_page", input: { path: "report.pdf", page: 2 } }),
        textStream("Seen."),
      ],
      host(),
    );
    expect(bodies).toHaveLength(2);
    expect(receipt.calls).toHaveLength(2);
    expect(receipt.images).toBeTruthy();
    expect(receipt.images?.some((image) => image.sha256 === SHA)).toBe(true);
    const imageBySha = new Map(receipt.images?.map((image) => [image.sha256, PNG]));
    expect(receipt.calls?.[0]?.request.body).not.toContain(PNG);
    expect(receipt.calls?.[1]?.request.body).toContain(`«grapple-image:${SHA}»`);
    const expanded = expandBody(
      receipt.calls?.[1]?.request.body ?? "",
      (sha) => imageBySha.get(sha),
    );
    expect(expanded).toContain(PNG);
    expect(expanded).toBe(bodies[1]);
  });

  it("stores only the image media type and byte count in the chat file and re-renders on replay", async () => {
    const chat = chatFromConversation({
      id: "chat-1",
      title: "Render",
      createdAt: NOW,
      updatedAt: NOW,
      model: { provider: "anthropic", id: "claude-opus-5-5" },
      messages: [
        { id: "u1", role: "user", text: "Look", createdAt: NOW },
        {
          id: "a1",
          role: "assistant",
          text: "",
          createdAt: NOW,
          rounds: [{ text: "", calls: [renderCall()] }],
        },
      ],
      receipts: {},
    });
    const serialized = serializeChat(chat);
    expect(serialized.ok).toBe(true);
    if (!serialized.ok) return;
    expect(serialized.text).not.toContain(PNG);
    expect(serialized.text).toContain('"mediaType": "image/png"');
    expect(serialized.text).toContain('"bytes": 32');
    const parsed = parseChat(serialized.text);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.chat.messages[1]?.rounds?.[0]?.calls[0]?.images).toEqual([
      { mediaType: "image/png", bytes: 32 },
    ]);
  });

  it("counts tool images in the pre-send estimate like attached ones", () => {
    const small = bytesToBase64(pngBytes(28, 28));
    const messages: Message[] = [
      { id: "u1", role: "user", text: "Look", createdAt: NOW },
      {
        id: "a1",
        role: "assistant",
        text: "",
        createdAt: NOW,
        rounds: [
          {
            text: "",
            calls: [
              {
                id: "c1",
                name: "render_page",
                input: { path: "report.pdf", page: 2 },
                result: {
                  content: envelope(),
                  isError: false,
                  images: [{ mediaType: "image/png", base64: small }],
                },
                state: "done",
              },
            ],
          },
        ],
      },
    ];
    expect(estimateConversationImageTokens("anthropic", messages, "claude-opus-5-5")).toBe(1);
    expect(estimateConversationImageTokens("openrouter", messages)).toBeNull();
    expect(estimateConversationImageTokens("anthropic", messages.slice(0, 1))).toBe(0);
  });
});
