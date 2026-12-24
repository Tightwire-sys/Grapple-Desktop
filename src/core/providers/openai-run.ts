import { IDLE_TIMEOUT_MS } from "../config";
import { conversationSystemText } from "../about";
import { receiptFilesFor } from "../attachments";
import { compactionImagesFor, receiptImagesFor } from "../images";
import { receiptTimeFromMessages } from "../now";
import { effectiveMaxTokens, maxOutputTokensFor } from "../model-limits";
import type { ContextCatalog } from "../model-limits";
import type { Conversation, Receipt, ReceiptStep } from "../types";
import { prefixForConversation } from "../prefix";
import { receiptMcp } from "../mcp";
import { inputStepFor } from "../trajectory";
import { messagesForModel } from "../summary";
import type { StreamEvent } from "./anthropic-stream";
import { buildOpenAIRequest } from "./openai";
import { openAIHttpKind } from "./openai";
import { createOpenAIStreamParser } from "./openai-stream";
import { runProvider } from "./run-provider";
import type { SendEvent, SendRequest } from "./send-events";

function failureFrom(error: unknown): { kind: string; message: string } {
  if (typeof error === "object" && error !== null) {
    const value = error as { kind?: unknown; message?: unknown };
    if (typeof value.kind === "string") {
      const kind =
        value.kind === "no_key"
          ? "openai_no_key"
          : value.kind.startsWith("openai_")
            ? value.kind
            : value.kind === "cancelled" || value.kind === "timeout" || value.kind === "network"
              ? value.kind
              : `openai_${value.kind}`;
      return {
        kind,
        message: typeof value.message === "string" ? value.message : String(error),
      };
    }
  }
  return { kind: "internal", message: error instanceof Error ? error.message : String(error) };
}

function httpError(body: string, status: number | undefined): { kind: string; message: string } {
  let message = `OpenAI returned HTTP ${status ?? "an unknown status"}.`;
  let error: { code?: unknown; type?: unknown; message?: unknown } = {};
  try {
    const parsed: unknown = JSON.parse(body);
    const found =
      typeof parsed === "object" && parsed !== null
        ? (parsed as { error?: unknown }).error
        : undefined;
    if (typeof found === "object" && found !== null) {
      error = found as { code?: unknown; type?: unknown; message?: unknown };
      if (typeof error.message === "string" && error.message.length > 0) {
        message = error.message;
      }
    } else if (typeof found === "string" && found.length > 0) {
      message = found;
    }
  } catch {
    // Not JSON: keep the status sentence.
  }
  return { kind: openAIHttpKind(status, error), message };
}

export async function* runOpenAI(input: {
  conversation: Conversation;
  ids: { receiptId: string; sendId: string };
  now: () => string;
  send: (request: SendRequest, onEvent: (event: SendEvent) => void) => Promise<void>;
  tools?: boolean;
  vision?: boolean;
  webSearch?: boolean;
  fetchPage?: boolean;
  ownSearch?: boolean;
  delegate?: boolean;
  helperModels?: readonly string[];
  helper?: boolean;
  initialSteps?: ReceiptStep[];
  callIndex?: number;
  onStep?: (step: ReceiptStep) => void;
  catalog?: ContextCatalog;
}): AsyncGenerator<StreamEvent, Receipt, void> {
  const model = input.conversation.model.id;
  const startedAt = input.now();
  const time = receiptTimeFromMessages(input.conversation.messages);
  return yield* runProvider({
    receiptId: input.ids.receiptId,
    sendId: input.ids.sendId,
    provider: "openai",
    model,
    startedAt,
    idleTimeoutMs: IDLE_TIMEOUT_MS,
    now: input.now,
    images: receiptImagesFor(input.conversation.messages),
    files: receiptFilesFor(input.conversation.messages, "openai"),
    memory: input.conversation.memory,
    about: input.conversation.about,
    ...(input.conversation.aboutTooLong === undefined
      ? {}
      : { aboutTooLong: input.conversation.aboutTooLong }),
    ...(input.conversation.skills === undefined
      ? {}
      : {
          skills: {
            listed: input.conversation.skills.listed,
            cloud: input.conversation.skills.cloud,
            text: input.conversation.skills.text,
          },
        }),
    mcp: receiptMcp(
      input.conversation.mcp,
      input.tools === true,
      input.conversation.helper === true,
    ),
    ...(time === undefined ? {} : { time }),
    prefix: prefixForConversation(input.conversation, input.tools === true),
    compactionImages: compactionImagesFor(input.conversation.messages),
    initialSteps: input.initialSteps ?? [inputStepFor(input.conversation, startedAt)],
    callIndex: input.callIndex ?? 0,
    onStep: input.onStep,
    send: input.send,
    build: () =>
      buildOpenAIRequest({
        model,
        system: conversationSystemText(input.conversation, input.tools === true),
        messages: messagesForModel(input.conversation),
        maxTokens: effectiveMaxTokens(
          input.conversation,
          input.catalog,
          input.conversation.maxOutputTokens ?? maxOutputTokensFor(input.conversation.model),
          input.tools === true,
        ),
        tools: input.tools === true,
        vision: input.vision === true || input.conversation.tools?.vision === true,
        webSearch: input.webSearch === true,
        fetchPage: input.fetchPage === true,
        ownSearch: input.ownSearch === true,
        delegate: input.delegate === true,
        helperModels: input.helperModels,
        helper: input.helper === true,
        memoryOff: input.conversation.memoryOff === true,
        skills: input.tools === true && input.conversation.skills !== undefined,
        mcp: input.tools === true ? input.conversation.mcp?.definitions : undefined,
        ...(input.conversation.effort === undefined
          ? {}
          : { effort: input.conversation.effort }),
      }),
    parser: () => createOpenAIStreamParser(),
    failureFrom,
    httpError,
  });
}
