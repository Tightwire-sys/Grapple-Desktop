import type { StreamEvent } from "./anthropic-stream";
import { createLineStream, PARSE_ERROR_MESSAGE } from "./line-stream";
import { isRecord } from "../is-record";

interface RawToolCall {
  id?: unknown;
  function?: { name?: unknown; arguments?: unknown };
}

interface RawLine {
  model?: unknown;
  message?: { content?: unknown; thinking?: unknown; tool_calls?: unknown };
  done?: unknown;
  done_reason?: unknown;
  prompt_eval_count?: unknown;
  prompt_eval_cached_count?: unknown;
  eval_count?: unknown;
  error?: unknown;
}

/** Parses Ollama's NDJSON bytes into the app's stream events. */
export function createOllamaStreamParser(nextId?: () => string, providerName = "Ollama") {
  let finished = false;
  let started = false;
  let model = "";
  let localId = 0;
  const makeId = nextId ?? (() => `ollama-${++localId}`);

  function startEvent(line: RawLine): StreamEvent[] {
    if (typeof line.model !== "string") return [];
    model = line.model;
    if (started) return [];
    started = true;
    return [{ type: "start", messageId: "", model }];
  }

  function finishEvent(line: RawLine): StreamEvent[] {
    const events: StreamEvent[] = [];
    const usage: StreamEvent = {
      type: "usage",
      ...(typeof line.prompt_eval_count === "number"
        ? { inputTokens: line.prompt_eval_count }
        : {}),
      ...(typeof line.eval_count === "number" ? { outputTokens: line.eval_count } : {}),
      ...(typeof line.prompt_eval_cached_count === "number"
        ? { cacheReadTokens: line.prompt_eval_cached_count }
        : {}),
    };
    if (Object.keys(usage).length > 1) events.push(usage);
    if (typeof line.done_reason === "string" && line.done_reason.length > 0) {
      events.push({ type: "stop", stopReason: line.done_reason });
    }
    events.push({ type: "done" });
    finished = true;
    return events;
  }

  function toolCallEvents(line: RawLine): StreamEvent[] {
    const rawCalls = line.message?.tool_calls;
    if (!Array.isArray(rawCalls)) return [];
    const events: StreamEvent[] = [];
    for (const raw of rawCalls) {
      if (!isRecord(raw)) continue;
      const call = raw as RawToolCall;
      const fn = call.function;
      if (!isRecord(fn) || typeof fn.name !== "string" || fn.name.length === 0) continue;
      let input: Record<string, unknown> = {};
      if (isRecord(fn.arguments)) {
        input = fn.arguments;
      } else if (typeof fn.arguments === "string" && fn.arguments.trim().length > 0) {
        try {
          const parsed: unknown = JSON.parse(fn.arguments);
          if (!isRecord(parsed)) throw new Error("not an object");
          input = parsed;
        } catch {
          finished = true;
          return [
            {
              type: "error",
              kind: "parse_error",
              message: `${providerName}'s ${fn.name} call couldn't be read (its input wasn't valid JSON).`,
            },
          ];
        }
      }
      const id =
        typeof call.id === "string" && call.id.length > 0 ? call.id : makeId();
      events.push({ type: "tool_call", id, name: fn.name, input });
    }
    return events;
  }

  function handleLine(text: string): StreamEvent[] {
    if (text.trim() === "") return [];

    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      finished = true;
      return [{ type: "error", kind: "parse_error", message: PARSE_ERROR_MESSAGE }];
    }
    if (typeof parsed !== "object" || parsed === null) {
      finished = true;
      return [{ type: "error", kind: "parse_error", message: PARSE_ERROR_MESSAGE }];
    }

    const line = parsed as RawLine;
    if (typeof line.error === "string") {
      finished = true;
      return [{ type: "error", kind: "ollama_error", message: line.error }];
    }

    const events = startEvent(line);
    if (typeof line.message?.content === "string" && line.message.content.length > 0) {
      events.push({ type: "text", text: line.message.content });
    }
    events.push(...toolCallEvents(line));
    if (finished) return events;
    if (line.done === true) events.push(...finishEvent(line));
    return events;
  }

  return createLineStream({
    handleLine,
    isFinished: () => finished,
  });
}
