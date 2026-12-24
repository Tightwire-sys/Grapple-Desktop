import { fileTextPart } from "../attachments";
import { DEEPSEEK_CHAT_URL, DEFAULT_MAX_TOKENS } from "../config";
import { applyEffort } from "../effort";
import type { EffortLevel } from "../effort";
import { base64Of } from "../images";
import { userTextForProvider } from "../now";
import { deepseekTools } from "../tools/definitions";
import type { ToolDefinition } from "../tools/definitions";
import { WEB_SEARCH_STEP_NAME } from "../web-search";
import type { LoadedFile, Message } from "../types";
import { conversationError, providerHistory } from "./anthropic";
import type { BuildAttempt } from "./run-provider";

function hasStoredReasoning(message: Message): boolean {
  return typeof message.reasoning === "string" && message.reasoning.length > 0;
}

function deepSeekMessages(
  messages: Message[],
  withTools: boolean,
  thinkingOff: boolean,
): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  for (const message of providerHistory(messages)) {
    if (message.role === "user") {
      const text = userTextForProvider(message);
      const images = message.images ?? [];
      const files = message.files ?? [];
      if (images.length > 0 || files.length > 0) {
        const imageBlocks = images.map((image) => ({
          type: "image_url",
          image_url: {
            url: `data:${image.mediaType};base64,${base64Of(image) ?? ""}`,
          },
        }));
        const content =
          files.length === 0
            ? [{ type: "text", text }, ...imageBlocks]
            : [
                ...imageBlocks,
                ...files.map((file) => ({
                  type: "text",
                  text: fileTextPart(file as LoadedFile),
                })),
                { type: "text", text },
              ];
        out.push({ role: "user", content });
      } else {
        out.push({ role: "user", content: text });
      }
      continue;
    }

    const reasoning = hasStoredReasoning(message)
      ? { reasoning_content: message.reasoning }
      : thinkingOff
        ? {}
        : { reasoning_content: "" };
    const rounds = message.rounds ?? [];
    for (const round of rounds) {
      const calls = round.calls.filter((call) => call.name !== WEB_SEARCH_STEP_NAME || call.webSearch !== undefined);
      if (round.calls.length > 0 && calls.length === 0) continue;
      out.push({
        role: "assistant",
        content: round.text.length > 0 ? round.text : null,
        ...(withTools ? reasoning : {}),
        tool_calls: calls.map((call) => ({
          id: call.id,
          type: "function",
          function: {
            name: call.name,
            arguments: call.rawArguments ?? JSON.stringify(call.input),
          },
        })),
      });
      for (const call of calls) {
        const images = call.result.images ?? [];
        out.push({
          role: "tool",
          tool_call_id: call.id,
          content:
            images.length === 0
              ? call.result.content
              : [
                  { type: "text", text: call.result.content },
                  ...images.map((image) => ({
                    type: "image_url",
                    image_url: {
                      url: `data:${image.mediaType};base64,${image.base64}`,
                    },
                  })),
                ],
        });
      }
    }
    if (message.text.length > 0) {
      out.push({
        role: "assistant",
        content: message.text,
        ...(withTools ? reasoning : {}),
      });
    }
  }
  return out;
}

/** The DeepSeek chat request. Rust adds the bearer key; TypeScript never sees it. */
export function buildDeepSeekRequest(input: {
  model: string;
  system?: string;
  messages: Message[];
  maxTokens?: number;
  tools?: boolean;
  vision?: boolean;
  fetchPage?: boolean;
  ownSearch?: boolean;
  delegate?: boolean;
  helperModels?: readonly string[];
  helper?: boolean;
  memoryOff?: boolean;
  skills?: boolean;
  mcp?: readonly ToolDefinition[];
  /** Build today's thinking-off request directly (the stage 42 fallback body). */
  thinkingOff?: boolean;
  effort?: EffortLevel;
}): BuildAttempt {
  const shapeError = conversationError(input.messages, "deepseek");
  if (shapeError) {
    return { ok: false, error: { kind: "invalid_request", message: shapeError } };
  }
  if (
    input.model !== "deepseek-flash" &&
    providerHistory(input.messages).some((message) => (message.images?.length ?? 0) > 0)
  ) {
    return {
      ok: false,
      error: { kind: "invalid_request", message: "This model can't see images." },
    };
  }

  const thinkingOff = input.thinkingOff === true;
  const messages =
    typeof input.system === "string" && input.system.length > 0
      ? [
          { role: "system", content: input.system },
          ...deepSeekMessages(input.messages, input.tools === true, thinkingOff),
        ]
      : deepSeekMessages(input.messages, input.tools === true, thinkingOff);

  const tools = deepseekTools(input.vision === true, {
    helper: input.helper === true,
    delegate: input.delegate === true,
    helperModels: input.helperModels,
    memoryOff: input.memoryOff === true,
    files: input.tools === true,
    fetchPage: input.fetchPage === true,
    ownSearch: input.ownSearch === true,
    skills: input.skills === true,
    mcp: input.mcp,
  });
  // Key order is part of the contract: model, thinking?, tools?, messages,
  // stream, stream_options, max_tokens.
  const body: Record<string, unknown> = {
    model: input.model,
    ...(thinkingOff ? { thinking: { type: "disabled" } } : {}),
    ...(tools.length > 0 ? { tools } : {}),
    messages,
    stream: true,
    stream_options: { include_usage: true },
    max_tokens: input.maxTokens ?? DEFAULT_MAX_TOKENS,
  };

  return {
    ok: true,
    request: {
      url: DEEPSEEK_CHAT_URL,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(applyEffort(body, "deepseek", input.effort)),
    },
  };
}

/** True when a DeepSeek request body turned thinking off. */
export function deepSeekThinkingOff(body: string): boolean {
  try {
    const parsed: unknown = JSON.parse(body);
    if (typeof parsed !== "object" || parsed === null) return false;
    const thinking = (parsed as { thinking?: unknown }).thinking;
    return (
      typeof thinking === "object" &&
      thinking !== null &&
      (thinking as { type?: unknown }).type === "disabled"
    );
  } catch {
    return false;
  }
}
