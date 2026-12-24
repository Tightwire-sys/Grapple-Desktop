import { DEFAULT_MAX_TOKENS } from "./config";
import type { Receipt, ReceiptCall, ReceiptRequest, ReceiptResponse } from "./types";

const SENTENCES: Record<string, string> = {
  no_key: "Add your Claude key in Settings to use its models.",
  no_app:
    "This page is open outside the Grapple app, so it can't reach Claude. Use the Grapple window" +
    ".",
  internal: "Something went wrong inside Grapple. The receipt has the details.",
  host_not_allowed: "Grapple refused to send that request because the address is not allowed.",
  network: "Grapple could not reach the provider. Check your connection and try again.",
  timeout: "The provider took too long to answer. Try again.",
  cancelled: "Stopped.",
  incomplete: "The reply was cut off before it finished.",
  invalid_request: "That request was not valid.",
  authentication_error: "Claude didn't accept your key. Check it in Settings.",
  rate_limit_error: "Claude is rate limiting this key. Wait a moment and try again.",
  overloaded_error: "Claude is overloaded right now. Try again in a moment.",
  openrouter_no_key: "Sign in with OpenRouter in Settings to use its models.",
  openrouter_401: "OpenRouter didn't accept the key. Sign in again in Settings.",
  openrouter_402: "Your OpenRouter account is out of credits.",
  openrouter_429: "OpenRouter is rate limiting. Try again in a moment.",
  deepseek_no_key: "Add a DeepSeek key in Settings to use its models.",
  deepseek_401: "DeepSeek didn't accept this key. Check it in Settings.",
  deepseek_402: "Your DeepSeek balance is empty. Top up at platform.deepseek.com.",
  deepseek_429: "DeepSeek is rate-limiting you. Wait a moment and try again.",
  deepseek_500: "DeepSeek is having trouble. Try again shortly.",
  deepseek_503: "DeepSeek is having trouble. Try again shortly.",
  openai_no_key: "Add an OpenAI key in Settings to use its models.",
  openai_401: "OpenAI didn't accept this key. Check it in Settings.",
  openai_quota:
    "Your OpenAI account is out of credit or over its limit. Check billing at platform.openai.com.",
  openai_429: "OpenAI is rate-limiting you. Wait a moment and try again.",
  openai_model: "This key can't use this model. Check its project at platform.openai.com.",
  openai_down: "OpenAI is having trouble. Try again shortly.",
};

/** One plain sentence for the user. Unknown kinds keep the provider's own message. */
export function describeError(kind: string, message: string): string {
  const fixed = SENTENCES[kind];
  if (fixed) return fixed;
  const status = /^http_(\d+)$/.exec(kind);
  if (status) return `The provider returned an error (HTTP ${status[1]}).`;
  if (kind === "deepseek_400" || kind === "deepseek_422") {
    const detail = message.trim().replace(/\.$/, "");
    return detail.length > 0
      ? `DeepSeek refused the request: ${detail}.`
      : "DeepSeek refused the request.";
  }
  if (kind === "openai_400") {
    const detail = message.trim().replace(/\.$/, "");
    return detail.length > 0
      ? `OpenAI refused the request: ${detail}.`
      : "OpenAI refused the request.";
  }
  if (kind.startsWith("openrouter_")) {
    return `OpenRouter returned an error: ${message}`;
  }
  if (kind.startsWith("deepseek_")) {
    return `DeepSeek returned an error: ${message}`;
  }
  if (kind.startsWith("openai_")) {
    return `OpenAI returned an error: ${message}`;
  }
  return message;
}

/** A saved-key rejection's plain sentence. Never includes the key. */
export function describeKeyRejection(error: unknown): string {
  if (typeof error === "object" && error !== null) {
    const value = error as { kind?: unknown; message?: unknown };
    if (typeof value.kind === "string") {
      // Key validation messages are deliberate user-facing text and never hold the key.
      if (value.kind === "internal" && typeof value.message === "string" && value.message) {
        return value.message;
      }
      return describeError(value.kind, typeof value.message === "string" ? value.message : "");
    }
  }
  return describeError("internal", error instanceof Error ? error.message : String(error));
}

const SIGN_IN_SENTENCES: Record<string, string | null> = {
  sign_in_cancelled: null,
  sign_in_timed_out: "Sign-in timed out. Try again.",
  sign_in_denied: "Sign-in was cancelled in the browser.",
};

/** The OpenRouter sign-in failure sentence, or null for a quiet cancel. */
export function signInErrorText(error: unknown): string | null {
  if (typeof error === "object" && error !== null) {
    const value = error as { kind?: unknown; message?: unknown };
    if (typeof value.kind === "string") {
      if (value.kind in SIGN_IN_SENTENCES) return SIGN_IN_SENTENCES[value.kind] ?? null;
      if (value.kind === "sign_in_failed") {
        return typeof value.message === "string" && value.message
          ? value.message
          : "OpenRouter didn't accept the sign-in. Try again.";
      }
    }
  }
  return describeKeyRejection(error);
}

interface StopDetails {
  maxTokens?: number;
  toolCallDropped?: boolean;
}

/** The N sent in a request's body as its output limit, or the default when unknown. */
function requestedMaxTokens(body: string): number {
  try {
    const parsed: unknown = JSON.parse(body);
    if (typeof parsed === "object" && parsed !== null) {
      const value = parsed as {
        max_tokens?: unknown;
        max_completion_tokens?: unknown;
        max_output_tokens?: unknown;
        options?: { num_predict?: unknown };
      };
      const limit =
        value.max_tokens ??
        value.max_completion_tokens ??
        value.max_output_tokens ??
        value.options?.num_predict;
      if (typeof limit === "number" && Number.isFinite(limit) && limit > 0) {
        return Math.floor(limit);
      }
    }
  } catch {
    // A non-JSON body has no limit to read.
  }
  return DEFAULT_MAX_TOKENS;
}

/** The quiet line under a finished reply, or null when the reply ended normally. */
export function describeStop(
  stopReason: string | undefined,
  details?: StopDetails,
): string | null {
  if (stopReason === "refusal") return "Claude declined to answer this.";
  if (stopReason === "max_tokens" || stopReason === "length") {
    if (details?.maxTokens === undefined) return "The reply hit the length limit.";
    if (details.toolCallDropped === true) {
      return `The reply hit its ${details.maxTokens}-token limit while writing a tool call, so the call was dropped.`;
    }
    return `The reply hit its ${details.maxTokens}-token limit before it finished.`;
  }
  if (stopReason === "content_filter") return "The provider filtered this reply.";
  if (stopReason === "incomplete") return "The reply was cut off before it finished.";
  return null;
}

const OUTCOMES: Record<string, string> = {
  completed: "Finished",
  end_turn: "Finished",
  stop: "Finished",
  stop_sequence: "Finished",
  tool_use: "Used a tool",
  tool_calls: "Used a tool",
  pause_turn: "Paused, then went on",
  max_tokens: "Hit the length limit",
  length: "Hit the length limit",
  refusal: "Declined to answer",
  content_filter: "Filtered by the provider",
  cancelled: "Stopped by you",
  incomplete: "Cut off",
  timeout: "Took too long",
  network: "Couldn't connect",
  invalid_request: "Request refused",
  authentication_error: "Key refused",
  rate_limit_error: "Rate limited",
  overloaded_error: "Overloaded",
  openai_quota: "Out of credits",
  openai_model: "Model not available",
  openai_400: "Request refused",
  openai_down: "Overloaded",
};

/** The slip's short, plain outcome. The provider's own code stays under What came back. */
export function outcomeLabel(response: { stopReason?: string; error?: { kind: string } }): string {
  const code = response.error?.kind ?? response.stopReason;
  if (code === undefined || code === "") return "Finished";
  if (code === "no_key" || code.endsWith("_no_key")) return "No key";
  if (OUTCOMES[code] !== undefined) return OUTCOMES[code];
  if (/_402$/.test(code)) return "Out of credits";
  if (/_(401|403)$/.test(code)) return "Key refused";
  if (/_429$/.test(code)) return "Rate limited";
  return response.error === undefined ? "Finished" : "Failed";
}

/** The stop line for a receipt or one of its calls, using the request's N. */
function describeStopForRequest(
  stopReason: string | undefined,
  request: ReceiptRequest,
  response: ReceiptResponse,
): string | null {
  return describeStop(stopReason, {
    maxTokens: requestedMaxTokens(request.body),
    toolCallDropped: response.toolCallDropped === true,
  });
}

export function describeStopForReceipt(receipt: Receipt): string | null {
  return describeStopForRequest(receipt.response.stopReason, receipt.request, receipt.response);
}

export function describeStopForCall(call: ReceiptCall): string | null {
  return describeStopForRequest(call.response.stopReason, call.request, call.response);
}

/** One plain sentence for a receipt, using what the receipt knows about the call. */
export function describeErrorFor(receipt: Receipt, kind: string, message: string): string {
  const local = receipt.provider === "ollama";
  switch (kind) {
    case "ollama_not_running":
      return "Ollama isn't running on this Mac. Start it and try again.";
    case "ollama_no_key":
      return "Add an Ollama Cloud key in Settings to use its models.";
    case "ollama_401":
      return local
        ? "Sign in to Ollama on this Mac to use its cloud models. Run `ollama signin` in Terminal."
        : "Ollama didn't accept the key. Check it in Settings.";
    case "ollama_404":
      return local
        ? `This Mac doesn't have ${receipt.model}. Run \`ollama pull ${receipt.model}\`, or pick another model.`
        : `Ollama Cloud doesn't have ${receipt.model}.`;
    case "ollama_429":
      return "Ollama is busy or rate limiting. Try again in a moment.";
    case "ollama_502":
      return "Ollama couldn't reach the cloud model. Try again.";
    default:
      if (kind.startsWith("ollama_")) return `Ollama returned an error: ${message}`;
      return describeError(kind, message);
  }
}

/** The error's own message when it has one, else the caller's fallback sentence. */
export function errorText(error: unknown, fallback: string): string {
  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof (error as { message?: unknown }).message === "string"
  ) {
    return (error as { message: string }).message;
  }
  if (error instanceof Error && error.message.length > 0) return error.message;
  return fallback;
}
