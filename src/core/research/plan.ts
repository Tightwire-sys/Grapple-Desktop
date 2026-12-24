import {
  RESEARCH_MAX_QUESTIONS,
  RESEARCH_PLAN_MAX_TOKENS,
  RESEARCH_QUESTION_MAX_CHARS,
} from "../config";
import { messagesForModel } from "../summary";
import { RESEARCH_PLAN_SYSTEM_TEXT } from "./texts";
import type { EffortLevel } from "../effort";
import type { Conversation, Message, ModelRef } from "../types";

export { RESEARCH_PLAN_SYSTEM_TEXT };

/** The plan call: chat's own model, no tools, fixed system, history as a normal send. */
export function planConversation(input: {
  id: string;
  title: string;
  model: ModelRef;
  messages: readonly Message[];
  summary?: Conversation["summary"];
  effort?: EffortLevel;
}): Conversation {
  const base: Conversation = {
    id: input.id,
    title: input.title,
    model: { provider: input.model.provider, id: input.model.id },
    system: RESEARCH_PLAN_SYSTEM_TEXT,
    maxOutputTokens: RESEARCH_PLAN_MAX_TOKENS,
    ...(input.effort === undefined ? {} : { effort: input.effort }),
    ...(input.summary === undefined ? {} : { summary: input.summary }),
    messages: input.messages.map((message) => ({ ...message })),
  };
  const messages = messagesForModel(base);
  const { summary: _summary, ...withoutSummary } = base;
  return { ...withoutSummary, messages };
}

/** Line-by-line plan parsing: bullets, numbers and quotes removed, repeats dropped. */
export function parsePlanQuestions(raw: string, fallbackQuestion: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const rawLine of raw.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (line.length === 0) continue;
    line = line.replace(/^(?:[-*•]|[0-9]+[.)]|\([0-9]+\))\s*/, "").trim();
    line = line.replace(/^["'“”‘’`]+|["'“”‘’`]+$/g, "").trim();
    if (line.length === 0) continue;
    const chars = Array.from(line);
    if (chars.length > RESEARCH_QUESTION_MAX_CHARS) {
      line = chars.slice(0, RESEARCH_QUESTION_MAX_CHARS).join("").trim();
    }
    if (line.length === 0 || seen.has(line)) continue;
    seen.add(line);
    out.push(line);
    if (out.length >= RESEARCH_MAX_QUESTIONS) break;
  }
  if (out.length > 0) return out;
  const fallback = fallbackQuestion.trim();
  return fallback.length > 0 ? [fallback] : [];
}
