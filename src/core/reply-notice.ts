import { CREDITS_URL } from "./config";

type NoticeAction = "try-again" | "open-settings" | "add-credits";

interface ReplyNotice {
  tone: "error" | "warn";
  actions: NoticeAction[];
  creditsUrl?: string;
}

const SETTINGS_KINDS = new Set([
  "no_key",
  "authentication_error",
  "openrouter_no_key",
  "openrouter_401",
  "deepseek_no_key",
  "deepseek_401",
  "openai_no_key",
  "openai_401",
  "openai_model",
  "ollama_no_key",
]);

const NO_ACTION_KINDS = new Set([
  "ollama_404",
  "host_not_allowed",
  "invalid_request",
  "deepseek_400",
  "deepseek_422",
  "openai_400",
]);

export function replyNotice(kind: string, provider: string): ReplyNotice | null {
  if (kind === "cancelled") return null;
  if (kind === "incomplete") return { tone: "warn", actions: ["try-again"] };
  if (kind === "openrouter_402") {
    return {
      tone: "error",
      actions: ["add-credits", "try-again"],
      creditsUrl: CREDITS_URL.openrouter,
    };
  }
  if (kind === "deepseek_402") {
    return {
      tone: "error",
      actions: ["add-credits", "try-again"],
      creditsUrl: CREDITS_URL.deepseek,
    };
  }
  if (kind === "ollama_401") {
    return provider === "ollama"
      ? { tone: "error", actions: [] }
      : { tone: "error", actions: ["open-settings"] };
  }
  if (SETTINGS_KINDS.has(kind)) return { tone: "error", actions: ["open-settings"] };
  if (NO_ACTION_KINDS.has(kind)) return { tone: "error", actions: [] };
  return { tone: "error", actions: ["try-again"] };
}
