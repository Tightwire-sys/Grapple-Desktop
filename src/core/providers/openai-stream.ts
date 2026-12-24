import type { StreamEvent, WebSourceItem } from "./anthropic-stream";
import { createLineStream, PARSE_ERROR_MESSAGE } from "./line-stream";
import { openAIStreamKind } from "./openai";
import { isRecord } from "../is-record";

interface PendingCall {
  callId: string;
  name: string;
  arguments: string;
}

function codePointIndexToUtf16(text: string, index: number): number {
  if (!Number.isInteger(index) || index <= 0) return 0;
  const chars = Array.from(text);
  let units = 0;
  for (let at = 0; at < index && at < chars.length; at += 1) {
    units += chars[at]!.length;
  }
  return units;
}

function actionQuery(action: Record<string, unknown>): string | undefined {
  if (typeof action.query === "string" && action.query.length > 0) return action.query;
  if (Array.isArray(action.queries)) {
    const joined = action.queries
      .filter((query): query is string => typeof query === "string" && query.length > 0)
      .join(", ");
    if (joined.length > 0) return joined;
  }
  return undefined;
}

function messageAnnotations(
  item: Record<string, unknown>,
  fullText: string,
  outputIndex: number,
  partStarts: Map<string, number>,
): WebSourceItem[] {
  if (item.type !== "message" || !Array.isArray(item.content)) return [];
  const items: WebSourceItem[] = [];
  const seen = new Set<string>();
  for (const [contentIndex, part] of item.content.entries()) {
    if (!isRecord(part) || !Array.isArray(part.annotations)) continue;
    const start = partStarts.get(`${outputIndex}:${contentIndex}`) ?? 0;
    const partText = typeof part.text === "string" ? part.text : fullText.slice(start);
    for (const annotation of part.annotations) {
      if (!isRecord(annotation) || annotation.type !== "url_citation") continue;
      const url = typeof annotation.url === "string" ? annotation.url : "";
      if (url.length === 0) continue;
      const rawIndex =
        typeof annotation.end_index === "number"
          ? annotation.end_index
          : typeof annotation.start_index === "number"
            ? annotation.start_index
            : undefined;
      if (rawIndex === undefined) continue;
      const at = start + codePointIndexToUtf16(partText, rawIndex);
      const key = `${url}:${at}`;
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({
        url,
        ...(typeof annotation.title === "string" && annotation.title.length > 0
          ? { title: annotation.title }
          : {}),
        at,
      });
    }
  }
  return items;
}

/** Parses OpenAI Responses API SSE bytes into the app's stream events. */
export function createOpenAIStreamParser(providerName = "OpenAI") {
  let dataLines: string[] = [];
  let finished = false;
  let sawStart = false;
  let messageId = "";
  let model: string | undefined;
  const pendingCalls = new Map<number, PendingCall>();
  const doneItems = new Map<number, Record<string, unknown>>();
  let doneOrder = 0;
  let searchCount = 0;
  let fullText = "";
  const partStarts = new Map<string, number>();

  function startEvents(id: string, nextModel: string | undefined): StreamEvent[] {
    const nextId = id.length > 0 ? id : messageId;
    const next = nextModel ?? model;
    if (sawStart && nextId === messageId && next === model) return [];
    sawStart = true;
    messageId = nextId;
    model = next;
    return [
      {
        type: "start",
        messageId,
        ...(model === undefined ? {} : { model }),
      },
    ];
  }

  function doneBlocks(): unknown[] {
    return [...doneItems.entries()]
      .sort((left, right) => left[0] - right[0])
      .map(([, item]) => item);
  }

  function usageEvent(
    raw: unknown,
    rawToolUsage: unknown,
    fallbackWebSearches: number | undefined,
  ): StreamEvent | null {
    if (!isRecord(raw)) return null;
    const details = isRecord(raw.input_tokens_details)
      ? raw.input_tokens_details
      : {};
    const outputDetails = isRecord(raw.output_tokens_details)
      ? raw.output_tokens_details
      : {};
    const toolUsage = isRecord(rawToolUsage) ? rawToolUsage : undefined;
    const webSearch = isRecord(toolUsage?.web_search) ? toolUsage.web_search : undefined;
    const webRequests =
      typeof webSearch?.num_requests === "number"
        ? webSearch.num_requests
        : fallbackWebSearches !== undefined && fallbackWebSearches > 0
          ? fallbackWebSearches
          : undefined;
    return {
      type: "usage",
      ...(typeof raw.input_tokens === "number" ? { inputTokens: raw.input_tokens } : {}),
      ...(typeof raw.output_tokens === "number" ? { outputTokens: raw.output_tokens } : {}),
      ...(typeof details.cached_tokens === "number"
        ? { cacheReadTokens: details.cached_tokens }
        : {}),
      ...(typeof details.cache_write_tokens === "number"
        ? { cacheWriteTokens: details.cache_write_tokens }
        : {}),
      ...(typeof outputDetails.reasoning_tokens === "number"
        ? { reasoningTokens: outputDetails.reasoning_tokens }
        : {}),
      ...(webRequests === undefined ? {} : { webSearchRequests: webRequests }),
    };
  }

  function responseEvents(
    response: unknown,
    kind: "completed" | "incomplete" | "failed",
  ): StreamEvent[] {
    const record = isRecord(response) ? response : {};
    const events: StreamEvent[] = [];
    const blocks = doneBlocks();
    if (blocks.length > 0) events.push({ type: "assistant_content", blocks });
    const usage = usageEvent(record.usage, record.tool_usage, searchCount);
    if (usage !== null) events.push(usage);
    if (kind === "failed") {
      const error = isRecord(record.error) ? record.error : {};
      events.push({
        type: "error",
        kind: openAIStreamKind({ code: error.code, type: error.type }),
        message:
          typeof error.message === "string" && error.message.length > 0
            ? error.message
            : "OpenAI reported an error.",
      });
      finished = true;
      return events;
    }
    if (kind === "incomplete") {
      const details = isRecord(record.incomplete_details) ? record.incomplete_details : {};
      const stopReason =
        details.reason === "max_output_tokens" ? "max_tokens" : "incomplete";
      events.push({ type: "stop", stopReason });
      events.push({ type: "done" });
      finished = true;
      return events;
    }
    events.push({ type: "stop", stopReason: "completed" });
    events.push({ type: "done" });
    finished = true;
    return events;
  }

  function handleData(data: string): StreamEvent[] {
    if (data === "[DONE]") return [];
    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch {
      finished = true;
      return [{ type: "error", kind: "parse_error", message: PARSE_ERROR_MESSAGE }];
    }
    if (!isRecord(parsed)) {
      finished = true;
      return [{ type: "error", kind: "parse_error", message: PARSE_ERROR_MESSAGE }];
    }
    const event =
      typeof parsed.type === "string" ? parsed.type : "";
    if (event === "response.created") {
      const response = isRecord(parsed.response) ? parsed.response : {};
      return startEvents(
        typeof response.id === "string" ? response.id : "",
        typeof response.model === "string" ? response.model : undefined,
      );
    }
    if (
      event === "response.output_text.delta" ||
      event === "response.refusal.delta"
    ) {
      if (typeof parsed.delta !== "string" || parsed.delta.length === 0) return [];
      const outputIndex = typeof parsed.output_index === "number" ? parsed.output_index : 0;
      const contentIndex = typeof parsed.content_index === "number" ? parsed.content_index : 0;
      const key = `${outputIndex}:${contentIndex}`;
      if (!partStarts.has(key)) partStarts.set(key, fullText.length);
      fullText += parsed.delta;
      return [{ type: "text", text: parsed.delta }];
    }
    if (event === "response.output_item.added") {
      const item = isRecord(parsed.item) ? parsed.item : {};
      const index =
        typeof parsed.output_index === "number" ? parsed.output_index : doneOrder;
      if (item.type === "function_call") {
        pendingCalls.set(index, {
          callId:
            typeof item.call_id === "string"
              ? item.call_id
              : typeof item.id === "string"
                ? item.id
                : "",
          name: typeof item.name === "string" ? item.name : "",
          arguments: typeof item.arguments === "string" ? item.arguments : "",
        });
        return [];
      }
      if (item.type === "web_search_call") {
        const action = isRecord(item.action) ? item.action : {};
        const query = actionQuery(action);
        return [
          {
            type: "search",
            id: typeof item.id === "string" ? item.id : "",
            ...(query === undefined ? {} : { query }),
            done: false,
          },
        ];
      }
      return [];
    }
    if (event === "response.function_call_arguments.delta") {
      if (typeof parsed.delta !== "string" || typeof parsed.output_index !== "number") {
        return [];
      }
      const pending = pendingCalls.get(parsed.output_index) ?? {
        callId: "",
        name: "",
        arguments: "",
      };
      pending.arguments += parsed.delta;
      pendingCalls.set(parsed.output_index, pending);
      return [];
    }
    if (event === "response.output_item.done") {
      if (!isRecord(parsed.item)) return [];
      const item = parsed.item;
      const index =
        typeof parsed.output_index === "number" ? parsed.output_index : doneOrder;
      doneOrder += 1;
      doneItems.set(index, item);
      const events: StreamEvent[] = [];
      if (item.type === "function_call") {
        const pending = pendingCalls.get(index) ?? { callId: "", name: "", arguments: "" };
        const callId =
          typeof item.call_id === "string"
            ? item.call_id
            : typeof item.id === "string"
              ? item.id
              : pending.callId;
        const name = typeof item.name === "string" ? item.name : pending.name;
        const rawArguments =
          typeof item.arguments === "string" ? item.arguments : pending.arguments;
        let input: Record<string, unknown> = {};
        if (rawArguments.trim().length > 0) {
          try {
            const value: unknown = JSON.parse(rawArguments);
            if (!isRecord(value)) throw new Error("not an object");
            input = value;
          } catch {
            finished = true;
            return [
              {
                type: "error",
                kind: "parse_error",
                message: `${providerName}'s ${name || "tool"} call couldn't be read (its input wasn't valid JSON).`,
              },
            ];
          }
        }
        pendingCalls.delete(index);
        events.push({
          type: "tool_call",
          id: callId,
          name,
          input,
          rawArguments,
        });
      } else if (item.type === "web_search_call") {
        const action = isRecord(item.action) ? item.action : {};
        const query = actionQuery(action);
        if (action.type === "search") searchCount += 1;
        events.push({
          type: "search",
          id: typeof item.id === "string" ? item.id : "",
          ...(query === undefined ? {} : { query }),
          done: true,
        });
      } else if (item.type === "message") {
        const items = messageAnnotations(item, fullText, index, partStarts);
        if (items.length > 0) events.push({ type: "web_sources", items });
      }
      return events;
    }
    if (event === "response.completed") {
      return responseEvents(parsed.response, "completed");
    }
    if (event === "response.incomplete") {
      return responseEvents(parsed.response, "incomplete");
    }
    if (event === "response.failed") {
      return responseEvents(parsed.response, "failed");
    }
    if (event === "error") {
      finished = true;
      return [
        {
          type: "error",
          kind: openAIStreamKind({ code: parsed.code, type: parsed.type }),
          message:
            typeof parsed.message === "string" && parsed.message.length > 0
              ? parsed.message
              : "OpenAI reported an error.",
        },
      ];
    }
    return [];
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
