import type { StreamEvent, WebSourceItem } from "./anthropic-stream";
import { createLineStream, PARSE_ERROR_MESSAGE } from "./line-stream";

interface RawUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number };
  completion_tokens_details?: { reasoning_tokens?: number };
  cost?: number;
  server_tool_use_details?: { web_search_requests?: number };
}

interface RawToolCallDelta {
  index?: number;
  id?: string;
  type?: string;
  function?: { name?: string; arguments?: string };
}

interface RawAnnotation {
  type?: string;
  url_citation?: {
    url?: unknown;
    title?: unknown;
    content?: unknown;
    start_index?: unknown;
    end_index?: unknown;
  };
}

interface RawChoice {
  delta?: {
    content?: string;
    tool_calls?: RawToolCallDelta[];
    annotations?: unknown;
  };
  message?: { annotations?: unknown };
  finish_reason?: string | null;
}

interface RawChunk {
  id?: string;
  model?: string;
  provider?: string;
  choices?: RawChoice[];
  usage?: RawUsage;
  error?: { code?: number | string; message?: string };
}

/** Parses OpenRouter's SSE bytes into the app's stream events. */
export function createOpenRouterStreamParser(providerName = "OpenRouter") {
  let dataLines: string[] = [];
  let finished = false;
  let sawRoute = false;
  let messageId = "";
  let model: string | undefined;
  let provider: string | undefined;
  let lastAnnotations: RawAnnotation[] = [];
  const pendingTools = new Map<number, { id: string; name: string; arguments: string }>();

  function sourceItems(): WebSourceItem[] {
    const items: WebSourceItem[] = [];
    const seen = new Set<string>();
    for (const annotation of lastAnnotations) {
      if (annotation.type !== "url_citation" || annotation.url_citation === undefined) continue;
      const raw = annotation.url_citation;
      const url = typeof raw.url === "string" ? raw.url : "";
      if (url.length === 0 || seen.has(url)) continue;
      seen.add(url);
      const title = typeof raw.title === "string" ? raw.title : undefined;
      const citedText = typeof raw.content === "string" ? raw.content : undefined;
      const at = typeof raw.end_index === "number" ? raw.end_index : undefined;
      items.push({
        url,
        ...(title === undefined ? {} : { title }),
        ...(citedText === undefined ? {} : { citedText }),
        ...(at === undefined ? {} : { at }),
      });
    }
    return items;
  }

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

  function routeEvents(chunk: RawChunk): StreamEvent[] {
    const nextId = typeof chunk.id === "string" ? chunk.id : messageId;
    const nextModel = typeof chunk.model === "string" ? chunk.model : model;
    const nextProvider = typeof chunk.provider === "string" ? chunk.provider : provider;
    const changed =
      !sawRoute ||
      nextId !== messageId ||
      nextModel !== model ||
      nextProvider !== provider;
    messageId = nextId;
    model = nextModel;
    provider = nextProvider;
    if (!changed) return [];
    sawRoute = true;
    return [
      {
        type: "start",
        messageId,
        ...(model === undefined ? {} : { model }),
        ...(provider === undefined ? {} : { provider }),
      },
    ];
  }

  function usageEvents(usage: RawUsage): StreamEvent {
    const webSearchRequests = usage.server_tool_use_details?.web_search_requests;
    return {
      type: "usage",
      ...(typeof usage.prompt_tokens === "number" ? { inputTokens: usage.prompt_tokens } : {}),
      ...(typeof usage.completion_tokens === "number"
        ? { outputTokens: usage.completion_tokens }
        : {}),
      ...(typeof usage.prompt_tokens_details?.cached_tokens === "number"
        ? { cacheReadTokens: usage.prompt_tokens_details.cached_tokens }
        : {}),
      ...(typeof usage.prompt_tokens_details?.cache_write_tokens === "number"
        ? { cacheWriteTokens: usage.prompt_tokens_details.cache_write_tokens }
        : {}),
      ...(typeof usage.completion_tokens_details?.reasoning_tokens === "number"
        ? { reasoningTokens: usage.completion_tokens_details.reasoning_tokens }
        : {}),
      ...(typeof usage.cost === "number" ? { costUsd: usage.cost } : {}),
      ...(typeof webSearchRequests === "number" ? { webSearchRequests } : {}),
    };
  }

  function handleData(data: string): StreamEvent[] {
    if (data === "[DONE]") {
      const calls = emitToolCalls();
      if (finished) return calls;
      finished = true;
      const items = sourceItems();
      return [
        ...calls,
        ...(items.length > 0 ? [{ type: "web_sources", items } as StreamEvent] : []),
        { type: "done" },
      ];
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
    const events: StreamEvent[] = routeEvents(chunk);

    if (chunk.error) {
      finished = true;
      events.push({
        type: "error",
        kind: "openrouter_error",
        message: chunk.error.message ?? "OpenRouter reported an error.",
      });
      return events;
    }

    const choice = chunk.choices?.[0];
    if (Array.isArray(choice?.message?.annotations)) {
      lastAnnotations = choice.message.annotations as RawAnnotation[];
    } else if (Array.isArray(choice?.delta?.annotations)) {
      lastAnnotations = choice.delta.annotations as RawAnnotation[];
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
          kind: "openrouter_error",
          message: "OpenRouter reported an error.",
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
    if (chunk.usage) {
      events.push(usageEvents(chunk.usage));
      const searches = chunk.usage.server_tool_use_details?.web_search_requests;
      if (typeof searches === "number" && searches > 0) {
        events.push({ type: "search", id: "web-search", searches, done: true });
      }
    }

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
