import {
  ANTHROPIC_MODELS,
  CLAUDE_CONTEXT_WINDOW,
  CLAUDE_MAX_OUTPUT_TOKENS,
  DEEPSEEK_CONTEXT_WINDOW,
  DEEPSEEK_MODELS,
  DEFAULT_MAX_TOKENS,
  MIN_OUTPUT_TOKENS,
  OPENAI_CONTEXT_WINDOW,
  OPENAI_MAX_OUTPUT_TOKENS,
  OPENAI_MODELS,
} from "./config";
import { conversationSystemText } from "./about";
import { promptTokensForCall } from "./cache";
import { estimateConversationAttachmentTokens } from "./cost";
import { estimateTokens } from "./memory";
import { userTextForProvider } from "./now";
import type { OpenRouterModel } from "./openrouter-models";
import { receiptCall } from "./receipt";
import { messagesForModel } from "./summary/messages";
import type { Conversation, Message, ModelRef, Receipt } from "./types";

/** Each model's own maximum output, or DEFAULT_MAX_TOKENS when unknown. */
export function maxOutputTokensFor(
  model: ModelRef,
  openRouterModels?: ReadonlyArray<Pick<OpenRouterModel, "id" | "maxCompletionTokens">>,
): number {
  if (model.provider === "anthropic") {
    return CLAUDE_MAX_OUTPUT_TOKENS[model.id] ?? DEFAULT_MAX_TOKENS;
  }
  if (model.provider === "openai") {
    return (OPENAI_MODELS as ReadonlyArray<{ id: string }>).some((item) => item.id === model.id)
      ? OPENAI_MAX_OUTPUT_TOKENS
      : DEFAULT_MAX_TOKENS;
  }
  if (model.provider === "openrouter") {
    const entry = openRouterModels?.find((item) => item.id === model.id);
    if (
      entry !== undefined &&
      typeof entry.maxCompletionTokens === "number" &&
      Number.isFinite(entry.maxCompletionTokens) &&
      entry.maxCompletionTokens > 0
    ) {
      return Math.floor(entry.maxCompletionTokens);
    }
  }
  return DEFAULT_MAX_TOKENS;
}

export type ContextModel = Pick<OpenRouterModel, "id" | "contextLength">;
export type ContextCatalog =
  | ReadonlyArray<ContextModel>
  | { openRouterModels?: ReadonlyArray<ContextModel> | null }
  | null
  | undefined;

function openRouterEntries(catalog: ContextCatalog): ReadonlyArray<ContextModel> | null {
  if (catalog === null || catalog === undefined) return null;
  if (Array.isArray(catalog)) return catalog;
  return (catalog as { openRouterModels?: ReadonlyArray<ContextModel> | null }).openRouterModels ?? null;
}

/** The model's context window in tokens, or null when it isn't known. */
export function contextWindowFor(model: ModelRef, catalog?: ContextCatalog): number | null {
  if (model.provider === "anthropic") {
    return (ANTHROPIC_MODELS as ReadonlyArray<{ id: string }>).some((item) => item.id === model.id)
      ? CLAUDE_CONTEXT_WINDOW
      : null;
  }
  if (model.provider === "deepseek") {
    return (DEEPSEEK_MODELS as ReadonlyArray<{ id: string }>).some((item) => item.id === model.id)
      ? DEEPSEEK_CONTEXT_WINDOW
      : null;
  }
  if (model.provider === "openai") {
    return (OPENAI_MODELS as ReadonlyArray<{ id: string }>).some((item) => item.id === model.id)
      ? OPENAI_CONTEXT_WINDOW
      : null;
  }
  if (model.provider === "openrouter") {
    const entry = openRouterEntries(catalog)?.find((item) => item.id === model.id);
    const value = entry?.contextLength;
    return typeof value === "number" && Number.isFinite(value) && value > 0
      ? Math.floor(value)
      : null;
  }
  return null;
}

/** Chat size: the prompt tokens plus the output tokens of the newest reply's last call. */
export function chatSizeTokensForReceipt(receipt: Receipt): number | null {
  const call =
    receipt.calls !== undefined && receipt.calls.length > 0
      ? receipt.calls[receipt.calls.length - 1]
      : receiptCall(receipt);
  const usage = call?.usage;
  if (usage === undefined || typeof usage.inputTokens !== "number") return null;
  return promptTokensForCall(receipt.provider, usage) + (usage.outputTokens ?? 0);
}

/** Lower the output cap only when the estimated prompt plus it would pass the limit. */
export function fitOutputTokens(input: {
  limit: number | null;
  promptTokens: number;
  maxOutputTokens: number;
}): number {
  const { limit, promptTokens, maxOutputTokens } = input;
  if (limit === null) return maxOutputTokens;
  if (promptTokens + maxOutputTokens <= limit) return maxOutputTokens;
  return Math.max(MIN_OUTPUT_TOKENS, limit - promptTokens);
}

function messageTokens(message: Message, conversation: Conversation): number {
  let tokens = 0;
  if (message.role === "user") tokens += estimateTokens(userTextForProvider(message));
  else {
    tokens += estimateTokens(message.text);
    if (message.reasoning !== undefined) tokens += estimateTokens(message.reasoning);
    for (const round of message.rounds ?? []) {
      tokens += estimateTokens(round.text);
      for (const call of round.calls) {
        tokens += estimateTokens(JSON.stringify(call.input));
        tokens += estimateTokens(call.result.content);
      }
    }
  }
  const attachments = estimateConversationAttachmentTokens(
    conversation.model.provider,
    [message],
    conversation.model.id,
  );
  tokens += attachments ?? (message.images?.length ?? 0) * 1_600;
  return tokens;
}

/** Rough pre-send prompt tokens for a conversation, before provider counting. */
export function estimatePromptTokens(
  conversation: Conversation,
  toolsSent = conversation.tools?.files === true,
): number {
  const system = conversationSystemText(conversation, toolsSent);
  let total = system === undefined ? 0 : estimateTokens(system);
  for (const message of messagesForModel(conversation)) {
    total += messageTokens(message, conversation);
  }
  return total;
}

/** The max output for one call, leaving room for the answer when the limit is known. */
export function effectiveMaxTokens(
  conversation: Conversation,
  catalog: ContextCatalog,
  maxOutputTokens: number,
  toolsSent = conversation.tools?.files === true,
): number {
  return fitOutputTokens({
    limit: contextWindowFor(conversation.model, catalog),
    promptTokens: estimatePromptTokens(conversation, toolsSent),
    maxOutputTokens,
  });
}
