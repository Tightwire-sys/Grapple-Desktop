import {
  IDLE_TIMEOUT_MS,
  OLLAMA_LOCAL_IDLE_TIMEOUT_MS,
} from "../config";
import { conversationSystemText } from "../about";
import { receiptFilesFor } from "../attachments";
import { compactionImagesFor, receiptImagesFor } from "../images";
import { receiptTimeFromMessages } from "../now";
import type { Conversation, Receipt, ReceiptStep } from "../types";
import { prefixForConversation } from "../prefix";
import { receiptMcp } from "../mcp";
import { inputStepFor } from "../trajectory";
import { messagesForModel } from "../summary";
import type { StreamEvent } from "./anthropic-stream";
import { buildOllamaRequest } from "./ollama";
import { createOllamaStreamParser } from "./ollama-stream";
import { runProvider } from "./run-provider";
import type { SendEvent, SendRequest } from "./send-events";

const OLLAMA_STATUSES = new Set([400, 401, 404, 429, 500, 502]);

function failureFrom(error: unknown): { kind: string; message: string } {
  if (typeof error === "object" && error !== null) {
    const value = error as { kind?: unknown; message?: unknown };
    if (typeof value.kind === "string") {
      const kind =
        value.kind === "no_key"
          ? "ollama_no_key"
          : value.kind.startsWith("ollama_") ||
              value.kind === "cancelled" ||
              value.kind === "timeout" ||
              value.kind === "network"
            ? value.kind
            : `ollama_${value.kind}`;
      return {
        kind,
        message: typeof value.message === "string" ? value.message : String(error),
      };
    }
  }
  return { kind: "internal", message: error instanceof Error ? error.message : String(error) };
}

function httpError(body: string, status: number | undefined): { kind: string; message: string } {
  let message = `Ollama returned HTTP ${status ?? "an unknown status"}.`;
  try {
    const parsed: unknown = JSON.parse(body);
    const error =
      typeof parsed === "object" && parsed !== null
        ? (parsed as { error?: unknown }).error
        : undefined;
    if (typeof error === "string" && error.length > 0) message = error;
  } catch {
    // Not JSON: keep the status sentence.
  }
  return {
    kind:
      status !== undefined && OLLAMA_STATUSES.has(status) ? `ollama_${status}` : "ollama_error",
    message,
  };
}

export async function* runOllama(input: {
  conversation: Conversation;
  ids: { receiptId: string; sendId: string };
  now: () => string;
  send: (request: SendRequest, onEvent: (event: SendEvent) => void) => Promise<void>;
  tools?: boolean;
  vision?: boolean;
  fetchPage?: boolean;
  ownSearch?: boolean;
  delegate?: boolean;
  helperModels?: readonly string[];
  helper?: boolean;
  nextToolId?: () => string;
  initialSteps?: ReceiptStep[];
  callIndex?: number;
  onStep?: (step: ReceiptStep) => void;
}): AsyncGenerator<StreamEvent, Receipt, void> {
  const provider = input.conversation.model.provider === "ollama-cloud" ? "ollama-cloud" : "ollama";
  const model = input.conversation.model.id;
  const startedAt = input.now();
  return yield* runProvider({
    receiptId: input.ids.receiptId,
    sendId: input.ids.sendId,
    provider,
    model,
    startedAt,
    idleTimeoutMs: provider === "ollama" ? OLLAMA_LOCAL_IDLE_TIMEOUT_MS : IDLE_TIMEOUT_MS,
    now: input.now,
    images: receiptImagesFor(input.conversation.messages),
    files: receiptFilesFor(input.conversation.messages, provider),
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
      buildOllamaRequest({
        provider,
        model,
        system: conversationSystemText(input.conversation, input.tools === true),
        messages: messagesForModel(input.conversation),
        ...(input.conversation.maxOutputTokens === undefined
          ? {}
          : { maxTokens: input.conversation.maxOutputTokens }),
        tools: input.tools === true,
        vision: input.vision === true || input.conversation.tools?.vision === true,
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
    parser: () => createOllamaStreamParser(input.nextToolId),
    failureFrom,
    httpError,
  });
}
