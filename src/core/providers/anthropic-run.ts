import { IDLE_TIMEOUT_MS } from "../config";
import { conversationSystemText } from "../about";
import { receiptFilesFor } from "../attachments";
import { compactionImagesFor, receiptImagesFor } from "../images";
import { receiptTimeFromMessages } from "../now";
import type { Receipt, ReceiptStep } from "../types";
import type { Conversation } from "../types";
import { prefixForConversation } from "../prefix";
import { receiptMcp } from "../mcp";
import { inputStepFor } from "../trajectory";
import { effectiveMaxTokens } from "../model-limits";
import type { ContextCatalog } from "../model-limits";
import { CLAUDE_MAX_OUTPUT_TOKENS } from "../config";
import { buildAnthropicRequest } from "./anthropic";
import { messagesForModel } from "../summary";
import { createAnthropicStreamParser } from "./anthropic-stream";
import type { StreamEvent } from "./anthropic-stream";
import { runProvider } from "./run-provider";
import type { SendEvent, SendRequest } from "./send-events";

function failureFrom(error: unknown): { kind: string; message: string } {
  if (typeof error === "object" && error !== null) {
    const value = error as { kind?: unknown; message?: unknown };
    if (typeof value.kind === "string") {
      return {
        kind: value.kind,
        message: typeof value.message === "string" ? value.message : String(error),
      };
    }
  }
  return { kind: "internal", message: error instanceof Error ? error.message : String(error) };
}

function httpError(body: string, status: number | undefined): { kind: string; message: string } {
  try {
    const parsed: unknown = JSON.parse(body);
    const error =
      typeof parsed === "object" && parsed !== null
        ? (parsed as { error?: { type?: unknown; message?: unknown } }).error
        : undefined;
    if (typeof error?.type === "string" && typeof error.message === "string") {
      return { kind: error.type, message: error.message };
    }
  } catch {
    // Not JSON: fall through to the status-kind error.
  }
  return {
    kind: `http_${status ?? 0}`,
    message: `The provider returned HTTP ${status ?? "an unknown status"}.`,
  };
}

export async function* runAnthropic(input: {
  conversation: Conversation;
  system?: string;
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
  toolChoiceNone?: boolean;
  initialSteps?: ReceiptStep[];
  callIndex?: number;
  onStep?: (step: ReceiptStep) => void;
  catalog?: ContextCatalog;
}): AsyncGenerator<StreamEvent, Receipt, void> {
  const model = input.conversation.model.id;
  const startedAt = input.now();
  return yield* runProvider({
    receiptId: input.ids.receiptId,
    sendId: input.ids.sendId,
    provider: "anthropic",
    model,
    startedAt,
    idleTimeoutMs: IDLE_TIMEOUT_MS,
    now: input.now,
    images: receiptImagesFor(input.conversation.messages),
    files: receiptFilesFor(input.conversation.messages, "anthropic"),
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
    ...(receiptTimeFromMessages(input.conversation.messages) === undefined
      ? {}
      : { time: receiptTimeFromMessages(input.conversation.messages) }),
    prefix: prefixForConversation(input.conversation, input.tools === true),
    compactionImages: compactionImagesFor(input.conversation.messages),
    initialSteps: input.initialSteps ?? [inputStepFor(input.conversation, startedAt)],
    callIndex: input.callIndex ?? 0,
    onStep: input.onStep,
    send: input.send,
    build: () =>
      buildAnthropicRequest({
        model,
        maxTokens: effectiveMaxTokens(
          input.conversation,
          input.catalog,
          input.conversation.maxOutputTokens ??
            CLAUDE_MAX_OUTPUT_TOKENS[model] ??
            16_384,
          input.tools === true,
        ),
        system:
          input.system ??
          conversationSystemText(input.conversation, input.tools === true) ??
          undefined,
        messages: messagesForModel(input.conversation),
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
        ...(input.conversation.promptCache === undefined
          ? {}
          : { promptCache: input.conversation.promptCache }),
        ...(input.toolChoiceNone === true ? { toolChoiceNone: true } : {}),
      }),
    parser: createAnthropicStreamParser,
    failureFrom,
    httpError,
  });
}
