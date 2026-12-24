import type { StreamEvent } from "./anthropic-stream";
import { createLineStream, PARSE_ERROR_MESSAGE } from "./line-stream";

interface RawUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  prompt_cache_hit_tokens?: number;
  prompt_cache_miss_tokens?: number;
  completion_tokens_details?: { reasoning_tokens?: number };
}

interface RawToolCallDelta {
  index?: number;
  id?: string;
  type?: string;
  function?: { name?: string; arguments?: string };
}

interface RawChoice {
  delta?: {
    content?: string;
    reasoning_content?: string;
    tool_calls?: RawToolCallDelta[];
  };
  finish_reason?: string | null;
}

interface RawChunk {
  id?: string;
  model?: string;
  choices?: RawChoice[];
  usage?: RawUsage;
  error?: { message?: string } | string;
}

/** Parses DeepSeek's OpenAI-shaped SSE bytes into the app's stream events. */
export function createDeepSeekStreamParser(providerName = "DeepSeek") {
  let dataLines: string[] = [];
  let finished = false;
  let sawStart = false;
  let messageId = "";
  let model: string | undefined;
  const pendingTools = new Map<number, { id: string; name: string; arguments: string }>();

  function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
  }

  function emitToolCalls(): StreamEvent[] {
    if (pendingTools.size === 0) return [];
    const calls = [...pendingTools.entries()].sort((left, right) => left[0] - right[0]);
    pendingTools.clear();
    const events: StreamEvent[] = [];
    for (const [, call] of calls) {
      let input: Record<string, unknown> = {};
      if (call.arguments.trim().length > 0) {
        try {
          const parsed: unknown = JSON.parse(call.arguments);
          if (!isRecord(parsed)) throw new Error("not an object");
          input = parsed;
        } catch {
          finished = true;
          return [
            {
              type: "error",
              kind: "parse_error",
              message: `${providerName}'s ${call.name || "tool"} call couldn't be read (its input wasn't valid JSON).`,
            },
          ];
        }
      }
      events.push({
        type: "tool_call",
        id: call.id,
        name: call.name,
        input,
        rawArguments: call.arguments,
      });
    }
    return events;
  }

  function startEvents(chunk: RawChunk): StreamEvent[] {
    const nextId = typeof chunk.id === "string" ? chunk.id : messageId;
    const nextModel = typeof chunk.model === "string" ? chunk.model : model;
    if (sawStart && nextId === messageId && nextModel === model) return [];
    sawStart = true;
    messageId = nextId;
    model = nextModel;
    return [
      {
        type: "start",
        messageId,
        ...(model === undefined ? {} : { model }),
      },
    ];
  }

  function usageEvent(usage: RawUsage): StreamEvent {
    const hit =
      typeof usage.prompt_cache_hit_tokens === "number"
        ? usage.prompt_cache_hit_tokens
        : undefined;
    const miss =
      typeof usage.prompt_cache_miss_tokens === "number"
        ? usage.prompt_cache_miss_tokens
        : undefined;
    const prompt =
      typeof usage.prompt_tokens === "number"
        ? usage.prompt_tokens
        : hit !== undefined && miss !== undefined
          ? hit + miss
          : undefined;
    return {
      type: "usage",
      ...(prompt === undefined ? {} : { inputTokens: prompt }),
      ...(typeof usage.completion_tokens === "number"
        ? { outputTokens: usage.completion_tokens }
        : {}),
      ...(hit === undefined ? {} : { cacheReadTokens: hit }),
      ...(miss === undefined ? {} : { cacheMissTokens: miss }),
      ...(typeof usage.completion_tokens_details?.reasoning_tokens === "number"
        ? { reasoningTokens: usage.completion_tokens_details.reasoning_tokens }
        : {}),
    };
  }

  function handleData(data: string): StreamEvent[] {
    if (data === "[DONE]") {
      const calls = emitToolCalls();
      if (finished) return calls;
      finished = true;
      return [...calls, { type: "done" }];
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch {
      finished = true;
      return [{ type: "error", kind: "parse_error", message: PARSE_ERROR_MESSAGE }];
    }
    if (typeof parsed !== "object" || parsed === null) {
      finished = true;
      return [{ type: "error", kind: "parse_error", message: PARSE_ERROR_MESSAGE }];
    }

    const chunk = parsed as RawChunk;
    const events: StreamEvent[] = startEvents(chunk);

    if (chunk.error !== undefined) {
      finished = true;
      const message =
        typeof chunk.error === "string"
          ? chunk.error
          : typeof chunk.error.message === "string"
            ? chunk.error.message
            : "DeepSeek reported an error.";
      events.push({ type: "error", kind: "deepseek_error", message });
      return events;
    }

    const choice = chunk.choices?.[0];
    if (
      typeof choice?.delta?.reasoning_content === "string" &&
      choice.delta.reasoning_content.length > 0
    ) {
      events.push({ type: "reasoning", text: choice.delta.reasoning_content });
    }
    if (typeof choice?.delta?.content === "string" && choice.delta.content.length > 0) {
      events.push({ type: "text", text: choice.delta.content });
    }
    if (Array.isArray(choice?.delta?.tool_calls)) {
      for (const delta of choice.delta.tool_calls) {
        const index = typeof delta.index === "number" ? delta.index : 0;
        const pending = pendingTools.get(index) ?? { id: "", name: "", arguments: "" };
        if (typeof delta.id === "string" && delta.id.length > 0) pending.id = delta.id;
        if (typeof delta.function?.name === "string" && delta.function.name.length > 0) {
          pending.name = delta.function.name;
        }
        if (typeof delta.function?.arguments === "string") {
          pending.arguments += delta.function.arguments;
        }
        pendingTools.set(index, pending);
      }
    }
    if (typeof choice?.finish_reason === "string" && choice.finish_reason.length > 0) {
      if (choice.finish_reason === "error") {
        finished = true;
        pendingTools.clear();
        events.push({
          type: "error",
          kind: "deepseek_error",
          message: "DeepSeek reported an error.",
        });
        return events;
      }
      const limit = choice.finish_reason === "length" || choice.finish_reason === "max_tokens";
      if (limit && pendingTools.size > 0) {
        pendingTools.clear();
        events.push({
          type: "stop",
          stopReason: choice.finish_reason,
          toolCallDropped: true,
        });
      } else {
        const calls = emitToolCalls();
        events.push(...calls);
        if (finished) return events;
        events.push({ type: "stop", stopReason: choice.finish_reason });
      }
    }
    if (chunk.usage) events.push(usageEvent(chunk.usage));

    return events;
  }

  function handleLine(line: string): StreamEvent[] {
    if (line === "") {
      if (dataLines.length === 0) return [];
      const data = dataLines.join("\n");
      dataLines = [];
      return handleData(data);
    }
    if (line.startsWith(":")) return [];
    if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).replace(/^ /, ""));
    }
    return [];
  }

  return createLineStream({
    handleLine,
    isFinished: () => finished,
    flush: () => {
      if (dataLines.length === 0) return [];
      const data = dataLines.join("\n");
      dataLines = [];
      return handleData(data);
    },
  });
}
