import { fileTextPart } from "../attachments";
import {
  OPENAI_MAX_OUTPUT_TOKENS,
  OPENAI_RESPONSES_URL,
  WEB_SEARCH_MAX_USES,
} from "../config";
import type { EffortLevel } from "../effort";
import { base64Of } from "../images";
import { userTextForProvider } from "../now";
import { openaiTools } from "../tools/definitions";
import type { ToolDefinition } from "../tools/definitions";
import { WEB_SEARCH_STEP_NAME } from "../web-search";
import type { LoadedFile, Message } from "../types";
import { conversationError, providerHistory } from "./anthropic";
import type { BuildAttempt } from "./run-provider";

export interface OpenAIErrorInfo {
  code?: unknown;
  type?: unknown;
  message?: unknown;
}

/** True for the OpenAI quota and billing error codes from the stage 93 brief. */
export function isOpenAIQuotaError(error: OpenAIErrorInfo): boolean {
  const type = typeof error.type === "string" ? error.type : "";
  const code = typeof error.code === "string" ? error.code : "";
  if (type === "insufficient_quota" || code === "insufficient_quota") return true;
  return (
    code === "credit_balance_exhausted" ||
    code === "billing_not_active" ||
    code === "organization_usage_limit_exceeded" ||
    code.endsWith("_spend_limit_exceeded")
  );
}

/** The app's error kind for one non-2xx OpenAI answer. */
export function openAIHttpKind(status: number | undefined, error: OpenAIErrorInfo): string {
  if (status === 401) return "openai_401";
  if (status === 429) return isOpenAIQuotaError(error) ? "openai_quota" : "openai_429";
  if (status === 403) return "openai_model";
  if (status === 404 && error.code === "model_not_found") return "openai_model";
  if (status === 500 || status === 503) return "openai_down";
  if (status === 400) return "openai_400";
  return "openai_error";
}

/** The same rules for an error that arrives inside the stream, by its code. */
export function openAIStreamKind(error: OpenAIErrorInfo): string {
  if (isOpenAIQuotaError(error)) return "openai_quota";
  const code = typeof error.code === "string" ? error.code : "";
  const type = typeof error.type === "string" ? error.type : "";
  if (
    code === "invalid_api_key" ||
    code === "authentication_error" ||
    code === "invalid_authentication" ||
    type === "authentication_error"
  ) {
    return "openai_401";
  }
  if (
    code === "rate_limit_exceeded" ||
    code === "rate_limit_error" ||
    type === "rate_limit_exceeded"
  ) {
    return "openai_429";
  }
  if (
    code === "model_not_found" ||
    code === "permission_denied" ||
    code === "model_not_available"
  ) {
    return "openai_model";
  }
  if (
    code === "server_error" ||
    code === "internal_error" ||
    code === "service_unavailable" ||
    type === "server_error"
  ) {
    return "openai_down";
  }
  if (code === "invalid_request_error" || code === "bad_request") return "openai_400";
  return "openai_error";
}

function openAIInputContent(message: Message): unknown[] {
  const items: unknown[] = [
    { type: "input_text", text: userTextForProvider(message) },
  ];
  for (const image of message.images ?? []) {
    items.push({
      type: "input_image",
      image_url: `data:${image.mediaType};base64,${base64Of(image) ?? ""}`,
    });
  }
  for (const file of message.files ?? []) {
    items.push({ type: "input_text", text: fileTextPart(file as LoadedFile) });
  }
  return items;
}

function openAIMessages(messages: Message[]): unknown[] {
  const out: unknown[] = [];
  for (const message of providerHistory(messages)) {
    if (message.role === "user") {
      out.push({ role: "user", content: openAIInputContent(message) });
      continue;
    }
    const rounds = message.rounds ?? [];
    for (const [roundIndex, round] of rounds.entries()) {
      const calls = round.calls.filter(
        (call) => call.name !== WEB_SEARCH_STEP_NAME || call.webSearch !== undefined,
      );
      if (round.calls.length > 0 && calls.length === 0) continue;
      const replay = message.openaiReplay?.[roundIndex] ?? null;
      if (replay !== null) {
        for (const item of replay) out.push(item);
      } else {
        if (round.text.length > 0) {
          out.push({
            role: "assistant",
            content: [{ type: "output_text", text: round.text }],
            phase: "commentary",
          });
        }
        for (const call of calls) {
          out.push({
            type: "function_call",
            call_id: call.id,
            name: call.name,
            arguments: call.rawArguments ?? JSON.stringify(call.input),
          });
        }
      }
      for (const call of calls) {
        const images = call.result.images ?? [];
        out.push({
          type: "function_call_output",
          call_id: call.id,
          ...(images.length === 0
            ? { output: call.result.content }
            : {
                output: [
                  { type: "input_text", text: call.result.content },
                  ...images.map((image) => ({
                    type: "input_image",
                    image_url: `data:${image.mediaType};base64,${image.base64}`,
                  })),
                ],
              }),
        });
      }
    }
    if (message.text.length > 0) {
      out.push({
        role: "assistant",
        content: [{ type: "output_text", text: message.text }],
        phase: "final_answer",
      });
    }
  }
  return out;
}

/** The OpenAI Responses API request. Rust adds the bearer key; TypeScript never sees it. */
export function buildOpenAIRequest(input: {
  model: string;
  system?: string;
  messages: Message[];
  maxTokens?: number;
  tools?: boolean;
  vision?: boolean;
  webSearch?: boolean;
  fetchPage?: boolean;
  ownSearch?: boolean;
  delegate?: boolean;
  helperModels?: readonly string[];
  helper?: boolean;
  memoryOff?: boolean;
  skills?: boolean;
  mcp?: readonly ToolDefinition[];
  effort?: EffortLevel;
}): BuildAttempt {
  const shapeError = conversationError(input.messages, "openai");
  if (shapeError) {
    return { ok: false, error: { kind: "invalid_request", message: shapeError } };
  }

  const inputItems: unknown[] = [];
  if (typeof input.system === "string" && input.system.length > 0) {
    inputItems.push({ role: "developer", content: input.system });
  }
  inputItems.push(...openAIMessages(input.messages));

  const tools: unknown[] = [
    ...openaiTools(input.vision === true, {
      helper: input.helper === true,
      delegate: input.delegate === true,
      helperModels: input.helperModels,
      web: input.webSearch === true,
      memoryOff: input.memoryOff === true,
      files: input.tools === true,
      fetchPage: input.fetchPage === true,
      ownSearch: input.ownSearch === true,
      skills: input.skills === true,
      mcp: input.mcp,
    }),
  ];
  const builtInSearch = input.webSearch === true && input.ownSearch !== true;
  if (builtInSearch) tools.push({ type: "web_search" });

  // Key order is part of the contract: model, store, reasoning?, tools?, input,
  // stream, max_output_tokens, max_tool_calls?.
  const body: Record<string, unknown> = {
    model: input.model,
    store: false,
    ...(input.effort === undefined ? {} : { reasoning: { effort: input.effort } }),
    ...(tools.length > 0 ? { tools } : {}),
    input: inputItems,
    stream: true,
    max_output_tokens: input.maxTokens ?? OPENAI_MAX_OUTPUT_TOKENS,
    ...(builtInSearch ? { max_tool_calls: WEB_SEARCH_MAX_USES } : {}),
  };

  return {
    ok: true,
    request: {
      url: OPENAI_RESPONSES_URL,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    },
  };
}
