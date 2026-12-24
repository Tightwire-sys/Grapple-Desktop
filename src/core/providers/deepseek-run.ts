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
import { receiptCall } from "../receipt";
import { inputStepFor } from "../trajectory";
import { messagesForModel } from "../summary";
import type { StreamEvent } from "./anthropic-stream";
import { buildDeepSeekRequest } from "./deepseek";
import { createDeepSeekStreamParser } from "./deepseek-stream";
import { runProvider } from "./run-provider";
import type { SendEvent, SendRequest } from "./send-events";

function failureFrom(error: unknown): { kind: string; message: string } {
  if (typeof error === "object" && error !== null) {
    const value = error as { kind?: unknown; message?: unknown };
    if (typeof value.kind === "string") {
      const kind =
        value.kind === "no_key"
          ? "deepseek_no_key"
          : value.kind.startsWith("deepseek_")
            ? value.kind
            : value.kind === "cancelled" || value.kind === "timeout" || value.kind === "network"
              ? value.kind
              : `deepseek_${value.kind}`;
      return {
        kind,
        message: typeof value.message === "string" ? value.message : String(error),
      };
    }
  }
  return { kind: "internal", message: error instanceof Error ? error.message : String(error) };
}

const DEEPSEEK_STATUSES = new Set([400, 401, 402, 422, 429, 500, 503]);

function httpError(body: string, status: number | undefined): { kind: string; message: string } {
  let message = `DeepSeek returned HTTP ${status ?? "an unknown status"}.`;
  try {
    const parsed: unknown = JSON.parse(body);
    const error =
      typeof parsed === "object" && parsed !== null
        ? (parsed as { error?: unknown }).error
        : undefined;
    if (typeof error === "string" && error.length > 0) message = error;
    else if (
      typeof error === "object" &&
      error !== null &&
      typeof (error as { message?: unknown }).message === "string"
    ) {
      message = (error as { message: string }).message;
    }
  } catch {
    // Not JSON: keep the status sentence.
  }
  return {
    kind:
      status !== undefined && DEEPSEEK_STATUSES.has(status)
        ? `deepseek_${status}`
        : "deepseek_error",
    message,
  };
}

function mentionsReasoningContent(receipt: Receipt): boolean {
  if (receipt.response.status !== 400) return false;
  const text = `${receipt.response.raw ?? ""} ${receipt.response.error?.message ?? ""}`;
  return /reasoning_content/.test(text);
}

function combineRetry(first: Receipt, second: Receipt): Receipt {
  const refused = receiptCall(first);
  refused.cost = {
    actualCents: 0,
    priceFileDate: first.cost?.priceFileDate ?? "deepseek",
  };
  return {
    ...second,
    id: first.id,
    startedAt: first.startedAt,
    request: first.request,
    calls: [refused, receiptCall(second)],
  };
}

export async function* runDeepSeek(input: {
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
  initialSteps?: ReceiptStep[];
  callIndex?: number;
  onStep?: (step: ReceiptStep) => void;
  catalog?: ContextCatalog;
}): AsyncGenerator<StreamEvent, Receipt, void> {
  const model = input.conversation.model.id;
  const startedAt = input.now();
  const time = receiptTimeFromMessages(input.conversation.messages);
  const attemptOptions = {
    receiptId: input.ids.receiptId,
    sendId: input.ids.sendId,
    provider: "deepseek" as const,
    model,
    startedAt,
    idleTimeoutMs: IDLE_TIMEOUT_MS,
    now: input.now,
    images: receiptImagesFor(input.conversation.messages),
    files: receiptFilesFor(input.conversation.messages, "deepseek"),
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
    parser: () => createDeepSeekStreamParser(),
    failureFrom,
    httpError,
  };
  const build = (thinkingOff: boolean) => () =>
    buildDeepSeekRequest({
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
      ...(thinkingOff || input.conversation.thinkingOff === true ? { thinkingOff: true } : {}),
    });

  let first: Receipt | null = null;
  let heldError: StreamEvent | null = null;
  const firstRun = runProvider({ ...attemptOptions, build: build(false) });
  for (;;) {
    const next = await firstRun.next();
    if (next.done) {
      first = next.value;
      break;
    }
    if (next.value.type === "error") {
      heldError = next.value;
      continue;
    }
    yield next.value;
  }
  if (first === null || heldError === null || !mentionsReasoningContent(first)) {
    if (heldError !== null) yield heldError;
    if (first === null) throw new Error("DeepSeek call ended without a receipt.");
    return first;
  }

  let second: Receipt | null = null;
  const fallbackRun = runProvider({
    ...attemptOptions,
    receiptId: input.ids.receiptId,
    sendId: `${input.ids.sendId}-fallback`,
    build: build(true),
  });
  for (;;) {
    const next = await fallbackRun.next();
    if (next.done) {
      second = next.value;
      break;
    }
    yield next.value;
  }
  if (second === null) throw new Error("DeepSeek fallback ended without a receipt.");
  return combineRetry(first, second);
}
