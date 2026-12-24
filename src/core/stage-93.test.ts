import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  OPENAI_CONTEXT_WINDOW,
  OPENAI_MAX_OUTPUT_TOKENS,
  OPENAI_MODELS,
  OPENAI_RESPONSES_URL,
} from "./config";
import { asideConversation } from "./asides";
import { computeReceiptCache, promptTokensForCall } from "./cache";
import { chatFromConversation, parseChat, serializeChat, threadPath } from "./chat-file";
import type { ChatFile, ChatMessage } from "./chat-file";
import { namingConversation } from "./chat-naming";
import { costFor } from "./cost";
import { describeError, describeErrorFor, describeStopForReceipt } from "./errors";
import { effortLevelsFor, effortFromBody } from "./effort";
import { researchSpentForMessage } from "./research/spend";
import { researchModelPricing, estimateReceiptCents } from "./research/spend";
import { planConversation } from "./research/plan";
import { reportConversation } from "./research/report";
import { RESEARCH_HELPER_SYSTEM_TEXT, researchHelperUserText } from "./research/texts";
import { prepareHelper } from "./helpers/run-helper";
import { conversationFromChat } from "./chat-file";
import { buildOpenAIRequest } from "./providers/openai";
import { buildAnthropicRequest } from "./providers/anthropic";
import { buildDeepSeekRequest } from "./providers/deepseek";
import type { SendRequest } from "./providers/send-events";
import { runReply } from "./run-reply";
import type { ReplyDeps } from "./run-reply";
import type { ToolHost } from "./tools/execute";
import { canUseTools } from "./tools/availability";
import { webPlan } from "./web-search";
import { canSeeImages } from "./vision";
import { fitSize, imageFitKey, fitTargetName } from "./image-fit";
import { modelLabel } from "./config";
import { summaryConversation } from "./summary";
import type { Conversation, Message, ModelRef, Receipt, ToolRound } from "./types";

const NOW = "2026-12-23T10:00:00.000Z";
const encoder = new TextEncoder();
const OPENAI: ModelRef = { provider: "openai", id: "gpt-6.2-sol" };

function fixture(path: string): string {
  return readFileSync(new URL(`../../tests/fixtures/${path}`, import.meta.url), "utf8");
}

function message(id: string, role: Message["role"], text: string, extra: Partial<Message> = {}): Message {
  return { id, role, text, createdAt: NOW, ...extra };
}

function textStream(text: string, input = 100, output = 20): string {
  return [
    `data: {"type":"response.created","response":{"id":"resp_test","model":"gpt-6.2-sol"}}\n\n`,
    `data: {"type":"response.output_text.delta","output_index":0,"content_index":0,"delta":${JSON.stringify(text)}}\n\n`,
    `data: {"type":"response.completed","response":{"id":"resp_test","model":"gpt-6.2-sol","status":"completed","usage":{"input_tokens":${input},"output_tokens":${output}}}}\n\n`,
  ].join("");
}

function host(): ToolHost {
  return {
    project: "",
    list: async () => [],
    read: async () => "# About",
    write: async () => {},
    trash: async () => "trash",
    undoPut: async () => {},
    undoGet: async () => "",
    permission: async () => "allow",
  };
}

async function drain(
  conversation: Conversation,
  streams: string[],
  options: { tools?: ToolHost; sendOverride?: ReplyDeps["send"] } = {},
): Promise<{ bodies: string[]; requests: SendRequest[]; text: string; receipt: Receipt }> {
  const bodies: string[] = [];
  const requests: SendRequest[] = [];
  let call = 0;
  let counter = 0;
  const send: ReplyDeps["send"] = async (request, onEvent) => {
    const index = call++;
    bodies.push(request.body);
    requests.push(request);
    if (options.sendOverride !== undefined) {
      await options.sendOverride(request, onEvent);
      return;
    }
    onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
    onEvent({ type: "head", status: 200, requestId: `req_${index + 1}` });
    onEvent({
      type: "chunk",
      bytes: encoder.encode(streams[index] ?? streams[streams.length - 1] ?? ""),
    });
    onEvent({ type: "end" });
  };
  let text = "";
  let counterForIds = 0;
  const generator = runReply(conversation, {
    now: () => NOW,
    sleep: async () => {},
    newId: () => `id-${++counterForIds}`,
    send,
    ...(options.tools === undefined ? {} : { tools: options.tools }),
  });
  let receipt: Receipt | undefined;
  for (;;) {
    const next = await generator.next();
    if (next.done) {
      receipt = next.value;
      break;
    }
    if (next.value.type === "text") text += next.value.text;
  }
  void counter;
  return { bodies, requests, text, receipt: receipt! };
}

describe("stage 93 config and models", () => {
  it("defines the four models, labels, URL, context and output cap", () => {
    expect(OPENAI_MODELS).toEqual([
      { id: "gpt-6.3-astra", label: "GPT-6.3 Astra" },
      { id: "gpt-6.2-sol", label: "GPT-6.2 Sol" },
      { id: "gpt-6.1-terra", label: "GPT-6.1 Terra" },
      { id: "gpt-6-luna", label: "GPT-6 Luna" },
    ]);
    expect(OPENAI_RESPONSES_URL).toBe("https://api.openai.com/v1/responses");
    expect(OPENAI_CONTEXT_WINDOW).toBe(1_050_000);
    expect(OPENAI_MAX_OUTPUT_TOKENS).toBe(128_000);
    expect(modelLabel({ provider: "openai", id: "gpt-6.1-terra" })).toBe("GPT-6.1 Terra");
    expect(canUseTools(OPENAI)).toEqual({ canUse: true, reason: null });
    expect(canSeeImages(OPENAI, {})).toEqual({ canSee: true, reason: null });
    expect(effortFromBody("openai", '{"reasoning":{"effort":"high"}}')).toBe("high");
    expect(effortFromBody("openai", "{}")).toBeNull();
  });

  it("fits images with OpenRouter's limits and names the receipt OpenAI", () => {
    expect(fitSize(4096, 2048, "openai", "gpt-6.2-sol")).toEqual({ width: 2048, height: 1024 });
    expect(fitSize(1000, 1000, "openai", "gpt-6.2-sol")).toBeNull();
    expect(fitTargetName("openai")).toBe("OpenAI");
    expect(imageFitKey("openai", "gpt-6.2-sol")).toBe("openai:2048:10485760");
  });

  it("uses OpenAI's built-in web search when Web is on, and own-key search otherwise", () => {
    expect(webPlan("exa", true, false, "openai")).toEqual({
      providerSearch: true,
      own: null,
      fetchPage: true,
    });
    expect(webPlan("own:brave", true, true, "openai")).toEqual({
      providerSearch: false,
      own: "brave",
      fetchPage: true,
    });
  });
});

describe("stage 93 errors", () => {
  it("maps every row of the table to its own kind and sentence", () => {
    const cases: Array<[string, string, string]> = [
      ["openai_no_key", "", "Add an OpenAI key in Settings to use its models."],
      ["openai_401", "", "OpenAI didn't accept this key. Check it in Settings."],
      [
        "openai_quota",
        "",
        "Your OpenAI account is out of credit or over its limit. Check billing at platform.openai.com.",
      ],
      ["openai_429", "", "OpenAI is rate-limiting you. Wait a moment and try again."],
      ["openai_model", "", "This key can't use this model. Check its project at platform.openai.com."],
      ["openai_down", "", "OpenAI is having trouble. Try again shortly."],
      ["openai_400", "bad parameter", "OpenAI refused the request: bad parameter."],
    ];
    for (const [kind, message, sentence] of cases) {
      expect(describeError(kind, message), kind).toBe(sentence);
    }
    const receipt = (kind: string): Receipt => ({
      id: "r1",
      provider: "openai",
      model: "gpt-6.2-sol",
      startedAt: NOW,
      request: { url: OPENAI_RESPONSES_URL, headers: {}, body: "{}" },
      response: { error: { kind, message: "bad parameter" } },
    });
    for (const [kind, , sentence] of cases) {
      const error = receipt(kind).response.error!;
      expect(describeErrorFor(receipt(kind), error.kind, error.message), kind).toBe(sentence);
    }
  });

  it("maps HTTP statuses, quota codes and model_not_found through a real call", async () => {
    const cases: Array<[number, string, string, string]> = [
      [401, '{"error":{"message":"bad key"}}', "openai_401", "OpenAI didn't accept this key. Check it in Settings."],
      [
        429,
        '{"error":{"type":"insufficient_quota","message":"quota"}}',
        "openai_quota",
        "Your OpenAI account is out of credit or over its limit. Check billing at platform.openai.com.",
      ],
      [
        429,
        '{"error":{"code":"credit_balance_exhausted","message":"credit"}}',
        "openai_quota",
        "Your OpenAI account is out of credit or over its limit. Check billing at platform.openai.com.",
      ],
      [
        429,
        '{"error":{"code":"billing_not_active","message":"billing"}}',
        "openai_quota",
        "Your OpenAI account is out of credit or over its limit. Check billing at platform.openai.com.",
      ],
      [
        429,
        '{"error":{"code":"organization_usage_limit_exceeded","message":"limit"}}',
        "openai_quota",
        "Your OpenAI account is out of credit or over its limit. Check billing at platform.openai.com.",
      ],
      [
        429,
        '{"error":{"code":"project_spend_limit_exceeded","message":"limit"}}',
        "openai_quota",
        "Your OpenAI account is out of credit or over its limit. Check billing at platform.openai.com.",
      ],
      [429, '{"error":{"message":"slow"}}', "openai_429", "OpenAI is rate-limiting you. Wait a moment and try again."],
      [403, '{"error":{"message":"forbidden"}}', "openai_model", "This key can't use this model. Check its project at platform.openai.com."],
      [
        404,
        '{"error":{"code":"model_not_found","message":"missing"}}',
        "openai_model",
        "This key can't use this model. Check its project at platform.openai.com.",
      ],
      [404, '{"error":{"code":"not_found","message":"missing"}}', "openai_error", "OpenAI returned an error: missing"],
      [500, '{"error":{"message":"server"}}', "openai_down", "OpenAI is having trouble. Try again shortly."],
      [503, '{"error":{"message":"busy"}}', "openai_down", "OpenAI is having trouble. Try again shortly."],
      [400, '{"error":{"message":"bad parameter"}}', "openai_400", "OpenAI refused the request: bad parameter."],
    ];
    for (const [status, body, kind, sentence] of cases) {
      const conversation: Conversation = {
        id: "c1",
        title: "Errors",
        model: OPENAI,
        messages: [message("m1", "user", "Hi")],
      };
      const { receipt } = await drain(conversation, [""], {
        sendOverride: async (request, onEvent) => {
          onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
          onEvent({ type: "head", status, requestId: "req_err" });
          onEvent({ type: "chunk", bytes: encoder.encode(body) });
          onEvent({ type: "end" });
        },
      });
      expect(receipt.response.status).toBe(status);
      expect(receipt.response.error?.kind, `${status} ${body}`).toBe(kind);
      expect(
        describeErrorFor(receipt, receipt.response.error!.kind, receipt.response.error!.message),
        `${status} ${body}`,
      ).toBe(sentence);
    }
  });

  it("maps no key and in-stream errors by code, with no key text in receipts or messages", async () => {
    const noKeyConversation: Conversation = {
      id: "c1",
      title: "No key",
      model: OPENAI,
      messages: [message("m1", "user", "Hi")],
    };
    const noKey = await drain(noKeyConversation, [""], {
      sendOverride: async () => {
        throw { kind: "no_key", message: "No API key is saved for OpenAI." };
      },
    });
    expect(noKey.receipt.response.error?.kind).toBe("openai_no_key");
    expect(
      describeErrorFor(
        noKey.receipt,
        noKey.receipt.response.error!.kind,
        noKey.receipt.response.error!.message,
      ),
    ).toBe("Add an OpenAI key in Settings to use its models.");

    const streamCases: Array<[string, string, string]> = [
      ["stream-failed.sse", "openai_down", "OpenAI is having trouble. Try again shortly."],
      ["stream-error-event.sse", "openai_429", "OpenAI is rate-limiting you. Wait a moment and try again."],
    ];
    for (const [name, kind, sentence] of streamCases) {
      const conversation: Conversation = {
        id: "c2",
        title: "Stream error",
        model: OPENAI,
        messages: [message("m1", "user", "Hi")],
      };
      const { receipt } = await drain(conversation, [fixture(`openai/${name}`)]);
      expect(receipt.response.error?.kind, name).toBe(kind);
      expect(
        describeErrorFor(receipt, receipt.response.error!.kind, receipt.response.error!.message),
        name,
      ).toBe(sentence);
      expect(JSON.stringify(receipt)).not.toContain("sk-ant-TEST-0000");
    }
    const quotaStream = [
      'data: {"type":"response.failed","response":{"id":"r","status":"failed","error":{"code":"credit_balance_exhausted","message":"No credit"}}}\n\n',
    ].join("");
    const { receipt: quotaReceipt } = await drain(
      { id: "c3", title: "Quota", model: OPENAI, messages: [message("m1", "user", "Hi")] },
      [quotaStream],
    );
    expect(quotaReceipt.response.error?.kind).toBe("openai_quota");
  });

  it("reads max_output_tokens from the request for the length stop line", () => {
    const receipt: Receipt = {
      id: "r1",
      provider: "openai",
      model: "gpt-6.2-sol",
      startedAt: NOW,
      request: { url: OPENAI_RESPONSES_URL, headers: {}, body: '{"max_output_tokens":12345}' },
      response: { stopReason: "max_tokens" },
    };
    expect(describeStopForReceipt(receipt)).toBe(
      "The reply hit its 12345-token limit before it finished.",
    );
  });
});

describe("stage 93 requests, tools and store false everywhere", () => {
  it("runs a two-round tool loop with done items and reasoning replayed unchanged, then the results", async () => {
    const conversation: Conversation = {
      id: "c1",
      title: "Tools",
      model: OPENAI,
      system: "",
      tools: { files: true },
      messages: [message("m1", "user", "Read about.md")],
    };
    const { bodies, text, receipt } = await drain(
      conversation,
      [fixture("openai/stream-tool-calls.sse"), fixture("openai/stream-text.sse")],
      { tools: host() },
    );
    expect(text).toBe("Hello there");
    expect(bodies).toHaveLength(2);
    for (const body of bodies) {
      expect(JSON.parse(body).store).toBe(false);
    }
    const body = JSON.parse(bodies[1]!) as { input: Array<Record<string, unknown>> };
    const done = [
      { id: "rs_1", type: "reasoning", encrypted_content: "ENC_REAL", summary: [] },
      {
        id: "fc_1",
        type: "function_call",
        call_id: "call_TEST_1",
        name: "read_file",
        arguments: '{"path":"about.md"}',
        status: "completed",
      },
      {
        id: "fc_2",
        type: "function_call",
        call_id: "call_TEST_2",
        name: "list_files",
        arguments: "{}",
        status: "completed",
      },
    ];
    expect(body.input.slice(0, 4)).toEqual([
      { role: "user", content: [{ type: "input_text", text: "Read about.md" }] },
      ...done,
    ]);
    expect(body.input.slice(4)).toEqual([
      {
        type: "function_call_output",
        call_id: "call_TEST_1",
        output: expect.stringContaining("# About"),
      },
      {
        type: "function_call_output",
        call_id: "call_TEST_2",
        output: expect.stringContaining("status: ok"),
      },
    ]);
    expect(bodies[1]).not.toContain("ADDED_MUST_NOT_BE_USED");
    expect(receipt.calls).toHaveLength(2);
    expect(receipt.provider).toBe("openai");
    expect(receipt.request.url).toBe("https://api.openai.com/v1/responses");
    expect(receipt.request.headers).not.toHaveProperty("authorization");
  });

  it("shows a built-in search step, citations past an emoji and a search cost", async () => {
    const conversation: Conversation = {
      id: "c1",
      title: "Search",
      model: OPENAI,
      tools: { web: true },
      messages: [message("m1", "user", "Weather?")],
    };
    const events: string[] = [];
    let toolRounds: unknown = null;
    let counter = 0;
    const generator = runReply(conversation, {
      now: () => NOW,
      sleep: async () => {},
      newId: () => `id-${++counter}`,
      send: async (request, onEvent) => {
        onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
        onEvent({ type: "head", status: 200, requestId: "req_s" });
        onEvent({ type: "chunk", bytes: encoder.encode(fixture("openai/stream-search.sse")) });
        onEvent({ type: "end" });
      },
      tools: host(),
    });
    let receipt: Receipt | undefined;
    for (;;) {
      const next = await generator.next();
      if (next.done) {
        receipt = next.value;
        break;
      }
      if (next.value.type === "text") events.push(next.value.text);
      if (next.value.type === "tool_round") toolRounds = next.value.rounds;
    }
    expect(events.join("")).toBe("😀 Sunny");
    expect(toolRounds).toBeTruthy();
    const rounds = toolRounds as Array<{ calls: Array<{ name: string; input: Record<string, unknown> }> }>;
    const search = rounds.flatMap((round) => round.calls).find((call) => call.name === "web_search");
    expect(search?.input.query).toBe("grapple weather");
    expect(receipt!.usage?.webSearchRequests).toBe(1);
    expect(receipt!.sources).toEqual([
      { url: "https://a.example/weather", title: "Weather" },
    ]);
    expect(receipt!.citations).toEqual([{ at: 8, source: 1 }]);
    const cost = costFor(receipt!);
    expect(cost.kind).toBe("known");
    if (cost.kind === "known") {
      expect(cost.webSearch).toEqual({ count: 1, unitUsd: 0.01, cents: 1 });
    }
  });

  it("keeps encrypted_content out of the saved chat file except on the receipt's request", () => {
    const assistant: ChatMessage = {
      id: "a1",
      parentId: "u1",
      role: "assistant",
      text: "Hello",
      createdAt: NOW,
      receiptId: "r1",
      openaiReplay: [[{ type: "reasoning", encrypted_content: "ENC_RUNTIME" }]],
      rounds: [
        {
          text: "",
          calls: [
            {
              id: "call_1",
              name: "read_file",
              input: { path: "about.md" },
              result: { content: "# About", isError: false },
              state: "done",
            },
          ],
        },
      ],
    };
    const chat: ChatFile = {
      grapple: 2,
      id: "c1",
      title: "Chat",
      createdAt: NOW,
      updatedAt: NOW,
      threads: [
        {
          id: "main",
          name: "main",
          head: "a1",
          forkedFrom: null,
          model: OPENAI,
          createdAt: NOW,
          updatedAt: NOW,
        },
      ],
      messages: [
        { id: "u1", parentId: null, role: "user", text: "Read", createdAt: NOW },
        assistant,
      ],
      receipts: {
        r1: {
          id: "r1",
          provider: "openai",
          model: "gpt-6.2-sol",
          startedAt: NOW,
          finishedAt: NOW,
          request: {
            url: OPENAI_RESPONSES_URL,
            headers: {},
            body: '{"input":[{"type":"reasoning","encrypted_content":"ENC_RECEIPT"}]}',
          },
          response: { status: 200 },
        },
      },
    };
    const serialized = serializeChat(chat);
    expect(serialized.ok).toBe(true);
    if (!serialized.ok) return;
    expect(serialized.text.match(/ENC_RECEIPT/g)?.length).toBe(1);
    expect(serialized.text).not.toContain("ENC_RUNTIME");
    const parsed = parseChat(serialized.text);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.chat.threads[0]?.model).toEqual(OPENAI);
    expect(parsed.chat.messages[1]?.rounds?.[0]?.calls[0]?.id).toBe("call_1");
  });

  it("sends reasoning low and store false on naming, summaries, asides and research calls", async () => {
    const naming = namingConversation({
      id: "n1",
      title: "Chat",
      model: { provider: "openai", id: "gpt-6.3-astra" },
      messageId: "m1",
      createdAt: NOW,
      messageText: "Hello",
      replyText: "Hi!",
    });
    const namingRun = await drain(
      { ...naming, model: naming.model },
      [textStream("Title")],
    );
    expect(JSON.parse(namingRun.bodies[0]!).store).toBe(false);
    expect(JSON.parse(namingRun.bodies[0]!).reasoning).toEqual({ effort: "low" });
    expect(JSON.parse(namingRun.bodies[0]!).max_output_tokens).toBe(1024);

    const summary = summaryConversation({
      id: "s1",
      title: "Chat",
      model: OPENAI,
      messageId: "m2",
      createdAt: NOW,
      text: "Person: Hello",
    });
    const summaryRun = await drain(summary, [textStream("Summary")]);
    expect(JSON.parse(summaryRun.bodies[0]!).store).toBe(false);
    expect(JSON.parse(summaryRun.bodies[0]!).reasoning).toEqual({ effort: "low" });

    const aside = asideConversation({
      id: "a1",
      title: "Chat",
      model: OPENAI,
      messageId: "m3",
      createdAt: NOW,
      replyText: "Reply",
      passage: "Passage",
      question: "Why?",
    });
    expect(aside.effort).toBe("low");
    const asideRun = await drain(aside, [textStream("Because")]);
    expect(JSON.parse(asideRun.bodies[0]!).store).toBe(false);
    expect(JSON.parse(asideRun.bodies[0]!).reasoning).toEqual({ effort: "low" });

    const plan = planConversation({
      id: "p1",
      title: "Chat",
      model: OPENAI,
      messages: [message("u1", "user", "Big question")],
    });
    const planRun = await drain(plan, [textStream("One\nTwo")]);
    expect(JSON.parse(planRun.bodies[0]!).store).toBe(false);

    const report = reportConversation({
      id: "p1",
      title: "Chat",
      model: OPENAI,
      messageId: "m4",
      createdAt: NOW,
      text: "Findings",
    });
    const reportRun = await drain(report, [textStream("Report")]);
    expect(JSON.parse(reportRun.bodies[0]!).store).toBe(false);
  });

  it("gives a research helper on OpenAI web tools only, with store false", async () => {
    const bodies: string[] = [];
    const requests: SendRequest[] = [];
    const send: ReplyDeps["send"] = async (request, onEvent) => {
      bodies.push(request.body);
      requests.push(request);
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 200, requestId: "req_h" });
      onEvent({ type: "chunk", bytes: encoder.encode(textStream("findings")) });
      onEvent({ type: "end" });
    };
    let ids = 0;
    const deps: ReplyDeps = {
      now: () => NOW,
      sleep: async () => {},
      newId: () => `id-${++ids}`,
      send,
      tools: host(),
      searchChoice: "exa",
      ownSearchKey: false,
      helpers: { on: true, models: [OPENAI], catalog: {} },
    };
    const prepared = prepareHelper({
      callId: "c1",
      task: researchHelperUserText({ date: "2026-12-23", question: "Big question", part: "Part question" }),
      parent: {
        id: "chat-1",
        title: "Test chat",
        model: OPENAI,
        projectName: "SECRET_PROJECT",
        memory: { facts: 1, text: "SECRET_MEMORY_TEXT" },
        about: { path: "Project/about.md", text: "SECRET_ABOUT_TEXT" },
        messages: [
          message("old-u", "user", "SECRET_EARLIER_USER"),
          message("old-a", "assistant", "SECRET_EARLIER_REPLY"),
        ],
      },
      deps,
      web: true,
      research: { question: "Big question", partQuestion: "Part question", date: "2026-12-23" },
    });
    const outcome = await prepared.run();
    expect(outcome.state).toBe("done");
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toBe(fixture("openai/request-helper.json").trimEnd());
    expect(bodies[0]).not.toContain("SECRET_");
    expect(bodies[0]).not.toContain("list_files");
    const body = JSON.parse(bodies[0]!) as {
      store: boolean;
      tools: Array<{ type: string; name?: string }>;
      input: Array<{ role: string; content: unknown }>;
    };
    expect(body.store).toBe(false);
    expect(body.tools.map((tool) => tool.name ?? tool.type)).toEqual(["fetch_page", "web_search"]);
    expect(body.input[0]?.role).toBe("developer");
    expect(JSON.stringify(body.input[0]?.content)).toBe(JSON.stringify(RESEARCH_HELPER_SYSTEM_TEXT));
  });

  it("moves a chat with tool rounds from Claude or DeepSeek to OpenAI and back", () => {
    const rounds: ToolRound[] = [
      {
        text: "Checking.",
        calls: [
          {
            id: "tool_1",
            name: "read_file",
            input: { path: "about.md" },
            result: { content: "# About", isError: false },
            state: "done",
          },
        ],
      },
    ];
    const messages: Message[] = [
      message("m1", "user", "Hi"),
      message("m2", "assistant", "Hi there"),
      message("m3", "user", "Read about.md"),
      message("m4", "assistant", "Done", { rounds, reasoning: "I should read it." }),
      message("m5", "user", "What did it say?"),
    ];
    const openai = buildOpenAIRequest({
      model: "gpt-6.2-sol",
      messages,
      tools: true,
      maxTokens: 2048,
    });
    expect(openai.ok).toBe(true);
    if (!openai.ok) return;
    const body = JSON.parse(openai.request.body) as {
      store: boolean;
      input: Array<Record<string, unknown>>;
    };
    expect(body.store).toBe(false);
    const assistantMessage = body.input.find(
      (item) => item.role === "assistant" && item.phase === "final_answer" && JSON.stringify(item.content).includes("Hi there"),
    );
    expect(assistantMessage).toBeTruthy();
    expect(body.input).toContainEqual({
      role: "assistant",
      content: [{ type: "output_text", text: "Checking." }],
      phase: "commentary",
    });
    expect(body.input).toContainEqual({
      type: "function_call",
      call_id: "tool_1",
      name: "read_file",
      arguments: '{"path":"about.md"}',
    });
    expect(body.input).toContainEqual({
      type: "function_call_output",
      call_id: "tool_1",
      output: "# About",
    });
    expect(body.input).toContainEqual({
      role: "assistant",
      content: [{ type: "output_text", text: "Done" }],
      phase: "final_answer",
    });

    const chat: ChatFile = {
      grapple: 2,
      id: "c1",
      title: "Moved",
      createdAt: NOW,
      updatedAt: NOW,
      threads: [
        {
          id: "main",
          name: "main",
          head: "m5",
          forkedFrom: null,
          model: OPENAI,
          createdAt: NOW,
          updatedAt: NOW,
        },
      ],
      messages: messages.map((item, index) => ({
        ...item,
        parentId: index === 0 ? null : `m${index}`,
      })),
      receipts: {},
    };
    const claudeConversation = conversationFromChat(chat, "main");
    expect(claudeConversation.model).toEqual(OPENAI);
    const backChat = {
      ...chat,
      threads: chat.threads.map((thread) => ({
        ...thread,
        model: { provider: "anthropic" as const, id: "claude-sonnet-5-5" },
      })),
    };
    const back = conversationFromChat(backChat, "main");
    expect(back.model).toEqual({ provider: "anthropic", id: "claude-sonnet-5-5" });
    const backAnthropic = buildAnthropicRequest({
      model: back.model.id,
      messages: back.messages,
      tools: true,
      maxTokens: 2048,
    });
    expect(backAnthropic.ok).toBe(true);
    if (backAnthropic.ok) {
      const body = JSON.parse(backAnthropic.request.body) as {
        messages: Array<{ role: string; content: unknown }>;
      };
      expect(JSON.stringify(body.messages)).toContain('"type":"tool_use"');
      expect(JSON.stringify(body.messages)).toContain('"tool_use_id":"tool_1"');
    }
    const deepseekChat = {
      ...chat,
      threads: chat.threads.map((thread) => ({
        ...thread,
        model: { provider: "deepseek" as const, id: "deepseek-flash" },
      })),
    };
    const deepseek = conversationFromChat(deepseekChat, "main");
    expect(deepseek.model).toEqual({ provider: "deepseek", id: "deepseek-flash" });
    const backDeepseek = buildDeepSeekRequest({
      model: deepseek.model.id,
      messages: deepseek.messages,
      tools: true,
      maxTokens: 2048,
    });
    expect(backDeepseek.ok).toBe(true);
    if (backDeepseek.ok) {
      const body = JSON.parse(backDeepseek.request.body) as {
        messages: Array<{ role: string; tool_calls?: Array<{ id: string }> }>;
      };
      expect(body.messages.some((item) => item.role === "assistant" && item.tool_calls?.[0]?.id === "tool_1")).toBe(true);
      expect(body.messages.some((item) => item.role === "tool")).toBe(true);
    }
    expect(threadPath(chat, "main").map((item) => item.id)).toEqual([
      "m1",
      "m2",
      "m3",
      "m4",
      "m5",
    ]);
  });
});

describe("stage 93 cache readout", () => {
  function openAIReceipt(input: {
    id: string;
    startedAt: string;
    inputTokens: number;
    cacheReadTokens: number;
    body?: string;
  }): Receipt {
    return {
      id: input.id,
      provider: "openai",
      model: "gpt-6.2-sol",
      startedAt: input.startedAt,
      finishedAt: input.startedAt,
      request: {
        url: OPENAI_RESPONSES_URL,
        headers: {},
        body:
          input.body ??
          '{"model":"gpt-6.2-sol","store":false,"input":[{"role":"developer","content":"Be brief."},{"role":"user","content":[{"type":"input_text","text":"Hi"}]}],"stream":true,"max_output_tokens":2048}',
      },
      response: { status: 200 },
      usage: {
        inputTokens: input.inputTokens,
        outputTokens: 10,
        cacheReadTokens: input.cacheReadTokens,
        cacheWriteTokens: 0,
      },
    };
  }

  it("uses the whole prompt for OpenAI and keeps 5 minutes for others, 30 for OpenAI", () => {
    expect(
      promptTokensForCall("openai", {
        inputTokens: 5000,
        cacheReadTokens: 4000,
        cacheWriteTokens: 500,
      }),
    ).toBe(5000);

    const earlier = openAIReceipt({
      id: "r1",
      startedAt: "2026-12-23T10:00:00.000Z",
      inputTokens: 10_000,
      cacheReadTokens: 0,
    });
    const laterFit = openAIReceipt({
      id: "r2",
      startedAt: "2026-12-23T10:20:00.000Z",
      inputTokens: 10_000,
      cacheReadTokens: 0,
    });
    const cacheFit = computeReceiptCache(earlier, laterFit);
    expect(cacheFit?.state).toBe("unexplained");
    expect(cacheFit?.causes).not.toContain("expired");
    expect(cacheFit?.promptTokens).toBe(10_000);
    expect(cacheFit?.readAgainTokens).toBe(10_000);
    expect(cacheFit?.extraCents).toBeCloseTo(2.4, 12);

    const laterExpired = openAIReceipt({
      id: "r2",
      startedAt: "2026-12-23T10:31:00.000Z",
      inputTokens: 10_000,
      cacheReadTokens: 0,
    });
    const cacheExpired = computeReceiptCache(earlier, laterExpired);
    expect(cacheExpired?.state).toBe("explained");
    expect(cacheExpired?.causes).toEqual(["expired"]);
    expect(cacheExpired?.gapMinutes).toBe(31);

    const laterOk = openAIReceipt({
      id: "r2",
      startedAt: "2026-12-23T10:20:00.000Z",
      inputTokens: 10_000,
      cacheReadTokens: 10_000,
    });
    expect(computeReceiptCache(earlier, laterOk)).toMatchObject({
      state: "ok",
      promptTokens: 10_000,
      cachedTokens: 10_000,
    });
  });
});

describe("stage 93 research spending and pricing", () => {
  function openAIReceipt(id: string, cents: number): Receipt {
    return {
      id,
      provider: "openai",
      model: "gpt-6.3-astra",
      startedAt: NOW,
      finishedAt: NOW,
      request: { url: OPENAI_RESPONSES_URL, headers: {}, body: "{}" },
      response: { status: 200 },
      usage: { inputTokens: cents * 1_250, outputTokens: 0 },
    };
  }

  it("knows OpenAI prices and estimates OpenAI receipts", () => {
    expect(researchModelPricing({ provider: "openai", id: "gpt-6.2-sol" })).toBe("known");
    expect(researchModelPricing({ provider: "openai", id: "missing" })).toBe("none");
    const receipt = openAIReceipt("r1", 20);
    expect(estimateReceiptCents(receipt)).toBeCloseTo(
      costFor(receipt).kind === "known" ? (costFor(receipt) as { cents: number }).cents : -1,
      10,
    );
    expect(estimateReceiptCents({ ...receipt, usage: undefined })).toBeNull();
  });

  it("follows the whole Continue chain back to the plan and counts every receipt once", () => {
    const receipt = (id: string, cents: number) => openAIReceipt(id, cents);
    const chat: ChatFile = {
      grapple: 2,
      id: "c1",
      title: "Three rounds",
      createdAt: NOW,
      updatedAt: NOW,
      threads: [
        {
          id: "main",
          name: "main",
          head: "a3",
          forkedFrom: null,
          model: OPENAI,
          createdAt: NOW,
          updatedAt: NOW,
        },
        ...["th1", "th2", "th3"].map((id, index) => ({
          id,
          name: `helper ${index + 1}`,
          head: `h${index + 1}`,
          forkedFrom: null,
          model: OPENAI,
          createdAt: NOW,
          updatedAt: NOW,
        })),
      ],
      messages: [
        { id: "u1", parentId: null, role: "user", text: "Big question", createdAt: NOW },
        {
          id: "a1",
          parentId: "u1",
          role: "assistant",
          text: "Report one",
          createdAt: NOW,
          receiptId: "r1",
          research: {
            question: "Big question",
            state: "done",
            limitCents: 100,
            hitLimit: true,
            planReceiptId: "rp",
            parts: [{ id: "p1", question: "Q1", state: "unfinished", pages: 1, threadId: "th1" }],
          },
        },
        { id: "u2", parentId: "a1", role: "user", text: "Continue the research with $1.00 more.", createdAt: NOW },
        {
          id: "a2",
          parentId: "u2",
          role: "assistant",
          text: "Report two",
          createdAt: NOW,
          receiptId: "r2",
          research: {
            question: "Big question",
            state: "done",
            limitCents: 200,
            hitLimit: true,
            earlierReceiptIds: ["r1"],
            parts: [{ id: "p2", question: "Q1", state: "unfinished", pages: 1, threadId: "th2" }],
          },
        },
        { id: "u3", parentId: "a2", role: "user", text: "Continue the research with $1.00 more.", createdAt: NOW },
        {
          id: "a3",
          parentId: "u3",
          role: "assistant",
          text: "Report three",
          createdAt: NOW,
          receiptId: "r3",
          research: {
            question: "Big question",
            state: "done",
            limitCents: 300,
            parts: [{ id: "p3", question: "Q1", state: "done", pages: 2, threadId: "th3" }],
          },
        },
        { id: "h1", parentId: null, role: "assistant", text: "H1", createdAt: NOW, receiptId: "h1" },
        { id: "h2", parentId: null, role: "assistant", text: "H2", createdAt: NOW, receiptId: "h2" },
        { id: "h3", parentId: null, role: "assistant", text: "H3", createdAt: NOW, receiptId: "h3" },
      ],
      receipts: {
        rp: receipt("rp", 10),
        r1: receipt("r1", 30),
        h1: receipt("h1", 20),
        h2: receipt("h2", 40),
        r2: receipt("r2", 50),
        h3: receipt("h3", 60),
        r3: receipt("r3", 70),
      },
    };
    const third = chat.messages.find((item) => item.id === "a3")!;
    const spent = researchSpentForMessage(chat, third);
    const every = Object.values(chat.receipts).reduce((sum, item) => {
      const cost = costFor(item);
      return sum + (cost.kind === "known" ? cost.cents : 0);
    }, 0);
    expect(every).toBe(280);
    expect(spent.cents).toBeCloseTo(every, 9);
    expect(spent.atLeast).toBe(false);
    // Continue's $1.00 more raises the limit by 100 cents each time.
    expect(
      chat.messages
        .filter((item) => item.role === "assistant" && item.research !== undefined)
        .map((item) => item.research!.limitCents),
    ).toEqual([100, 200, 300]);
  });
});

describe("stage 93 model display and chat files", () => {
  it("opens a chat saved with an OpenAI model", () => {
    const chat: ChatFile = {
      grapple: 2,
      id: "c1",
      title: "OpenAI chat",
      createdAt: NOW,
      updatedAt: NOW,
      threads: [
        {
          id: "main",
          name: "main",
          head: "a1",
          forkedFrom: null,
          model: OPENAI,
          createdAt: NOW,
          updatedAt: NOW,
        },
      ],
      messages: [
        { id: "u1", parentId: null, role: "user", text: "Hi", createdAt: NOW },
        { id: "a1", parentId: "u1", role: "assistant", text: "Hello", createdAt: NOW },
      ],
      receipts: {},
    };
    const parsed = parseChat(JSON.stringify(chat));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.chat.threads[0]?.model).toEqual(OPENAI);
    }
    const fromConversation = chatFromConversation({
      id: "c2",
      title: "OpenAI",
      model: OPENAI,
      createdAt: NOW,
      updatedAt: NOW,
      messages: [message("u1", "user", "Hi")],
      receipts: {},
    });
    expect(fromConversation.threads[0]?.model).toEqual(OPENAI);
    expect(effortLevelsFor(OPENAI)).toEqual({
      levels: ["low", "medium", "high"],
      defaultLabel: "medium",
    });
  });
});
