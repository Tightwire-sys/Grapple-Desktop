import type { ReceiptCall, ToolRoundView } from "../types";
import { createLineStream, PARSE_ERROR_MESSAGE } from "./line-stream";
import { isRecord } from "../is-record";

export interface WebSourceItem {
  url: string;
  title?: string;
  citedText?: string;
  at?: number;
}

export type StreamEvent =
  | {
      type: "start";
      messageId: string;
      inputTokens?: number;
      cacheReadTokens?: number;
      cacheWriteTokens?: number;
      webSearchRequests?: number;
      /** The router's answer: the model that actually answered. */
      model?: string;
      /** The upstream provider that served the call. */
      provider?: string;
    }
  | {
      type: "usage";
      inputTokens?: number;
      outputTokens?: number;
      cacheReadTokens?: number;
      cacheMissTokens?: number;
      cacheWriteTokens?: number;
      reasoningTokens?: number;
      /** OpenRouter's own price for the call, in US dollars. */
      costUsd?: number;
      webSearchRequests?: number;
    }
  | { type: "text"; text: string }
  | { type: "reasoning"; text: string }
  | {
      type: "search";
      id: string;
      query?: string;
      results?: number;
      searches?: number;
      errorCode?: string;
      done?: boolean;
    }
  | { type: "web_sources"; items: WebSourceItem[] }
  | { type: "assistant_content"; blocks: unknown[] }
  | {
      type: "tool_call";
      id: string;
      name: string;
      input: Record<string, unknown>;
      rawArguments?: string;
    }
  | { type: "tool_round"; rounds: ToolRoundView[]; keepText?: boolean }
  | { type: "call_done"; call: ReceiptCall }
  | { type: "nudge"; count: number }
  | {
      type: "stop";
      stopReason: string;
      outputTokens?: number;
      webSearchRequests?: number;
      /** The output limit hit while a tool call was still being written. */
      toolCallDropped?: boolean;
    }
  | { type: "error"; kind: string; message: string }
  | { type: "done" };

interface RawUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  server_tool_use?: { web_search_requests?: number };
}

interface RawEvent {
  type?: string;
  index?: number;
  message?: { id?: string; usage?: RawUsage };
  content_block?: Record<string, unknown> & {
    type?: string;
    id?: string;
    name?: string;
    input?: unknown;
    text?: unknown;
    citations?: unknown;
  };
  delta?: {
    type?: string;
    text?: string;
    partial_json?: string;
    stop_reason?: string | null;
    citation?: unknown;
    citations?: unknown;
    thinking?: string;
    signature?: string;
  };
  usage?: RawUsage;
  error?: { type?: string; message?: string };
}

interface PendingToolBlock {
  id: string;
  name: string;
  input: Record<string, unknown>;
  partial: string;
}

interface PendingContentBlock {
  type: string;
  raw: Record<string, unknown>;
  partial: string;
  citations: unknown[];
}

function webSearchRequestsOf(usage: RawUsage | undefined): number | undefined {
  const count = usage?.server_tool_use?.web_search_requests;
  return typeof count === "number" ? count : undefined;
}

function citationItems(citations: readonly unknown[]): WebSourceItem[] {
  const items: WebSourceItem[] = [];
  for (const citation of citations) {
    if (!isRecord(citation)) continue;
    if (citation.type !== "web_search_result_location") continue;
    const url = citation.url;
    if (typeof url !== "string" || url.length === 0) continue;
    const title = typeof citation.title === "string" ? citation.title : undefined;
    const citedText = typeof citation.cited_text === "string" ? citation.cited_text : undefined;
    items.push({
      url,
      ...(title === undefined ? {} : { title }),
      ...(citedText === undefined ? {} : { citedText }),
    });
  }
  return items;
}

export function createAnthropicStreamParser() {
  let dataLines: string[] = [];
  let finished = false;
  const toolBlocks = new Map<number, PendingToolBlock>();
  const contentBlocks = new Map<number, PendingContentBlock>();
  const finalizedBlocks = new Map<number, Record<string, unknown>>();
  let textLength = 0;
  let hasSearchBlocks = false;
  let hasThinkingBlocks = false;
  let malformedTool = false;
  let malformedToolName = "tool";

  function isLimitStop(stopReason: string): boolean {
    return stopReason === "max_tokens" || stopReason === "length";
  }

  function rawContentBlocks(): unknown[] {
    return [...finalizedBlocks.entries()]
      .sort((left, right) => left[0] - right[0])
      .map(([, block]) => block);
  }

  function handleData(data: string): StreamEvent[] {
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

    const event = parsed as RawEvent;
    switch (event.type) {
      case "message_start": {
        const usage = event.message?.usage ?? {};
        const webSearchRequests = webSearchRequestsOf(usage);
        return [
          {
            type: "start",
            messageId: event.message?.id ?? "",
            inputTokens: usage.input_tokens ?? 0,
            ...(usage.cache_read_input_tokens === undefined
              ? {}
              : { cacheReadTokens: usage.cache_read_input_tokens }),
            ...(usage.cache_creation_input_tokens === undefined
              ? {}
              : { cacheWriteTokens: usage.cache_creation_input_tokens }),
            ...(webSearchRequests === undefined ? {} : { webSearchRequests }),
          },
        ];
      }
      case "content_block_start": {
        const block = event.content_block;
        if (typeof event.index === "number" && block !== undefined) {
          const raw: Record<string, unknown> = { ...block };
          const citations = Array.isArray(block.citations) ? [...block.citations] : [];
          if (block.citations !== undefined) raw.citations = [...citations];
          contentBlocks.set(event.index, {
            type: typeof block.type === "string" ? block.type : "unknown",
            raw,
            partial: "",
            citations,
          });
        }
        if (block?.type === "tool_use" && typeof event.index === "number") {
          toolBlocks.set(event.index, {
            id: typeof block.id === "string" ? block.id : "",
            name: typeof block.name === "string" ? block.name : "",
            input: isRecord(block.input) ? block.input : {},
            partial: "",
          });
        }
        return [];
      }
      case "content_block_delta": {
        const pendingBlock =
          typeof event.index === "number" ? contentBlocks.get(event.index) : undefined;
        if (
          event.delta?.type === "input_json_delta" &&
          typeof event.delta.partial_json === "string" &&
          typeof event.index === "number"
        ) {
          const pending = toolBlocks.get(event.index);
          if (pending) pending.partial += event.delta.partial_json;
          if (pendingBlock) pendingBlock.partial += event.delta.partial_json;
          return [];
        }
        if (event.delta?.type === "text_delta" && typeof event.delta.text === "string") {
          if (pendingBlock) {
            const previous = typeof pendingBlock.raw.text === "string" ? pendingBlock.raw.text : "";
            pendingBlock.raw.text = previous + event.delta.text;
            textLength += event.delta.text.length;
          }
          return [{ type: "text", text: event.delta.text }];
        }
        if (event.delta?.type === "citations_delta") {
          const incoming =
            event.delta.citation !== undefined
              ? [event.delta.citation]
              : Array.isArray(event.delta.citations)
                ? event.delta.citations
                : [];
          if (pendingBlock && incoming.length > 0) {
            pendingBlock.citations.push(...incoming);
            const rawCitations = Array.isArray(pendingBlock.raw.citations)
              ? [...(pendingBlock.raw.citations as unknown[])]
              : [];
            pendingBlock.raw.citations = [...rawCitations, ...incoming];
          }
          return [];
        }
        if (
          event.delta?.type === "thinking_delta" &&
          typeof event.delta.thinking === "string" &&
          pendingBlock
        ) {
          const previous =
            typeof pendingBlock.raw.thinking === "string" ? pendingBlock.raw.thinking : "";
          pendingBlock.raw.thinking = previous + event.delta.thinking;
        }
        if (
          event.delta?.type === "signature_delta" &&
          typeof event.delta.signature === "string" &&
          pendingBlock
        ) {
          const previous =
            typeof pendingBlock.raw.signature === "string" ? pendingBlock.raw.signature : "";
          pendingBlock.raw.signature = previous + event.delta.signature;
        }
        return [];
      }
      case "content_block_stop": {
        if (typeof event.index !== "number") return [];
        const events: StreamEvent[] = [];
        const pending = toolBlocks.get(event.index);
        if (pending) {
          toolBlocks.delete(event.index);
          let input = pending.input;
          if (pending.partial.trim().length > 0) {
            try {
              const parsed: unknown = JSON.parse(pending.partial);
              if (!isRecord(parsed)) {
                malformedTool = true;
                malformedToolName = pending.name || "tool";
                return [];
              }
              input = parsed;
            } catch {
              malformedTool = true;
              malformedToolName = pending.name || "tool";
              return [];
            }
          }
          const block = contentBlocks.get(event.index);
          if (block) block.raw.input = input;
          events.push({
            type: "tool_call",
            id: pending.id,
            name: pending.name,
            input,
          });
        }
        const content = contentBlocks.get(event.index);
        if (!content) return events;
        contentBlocks.delete(event.index);
        if (content.type === "server_tool_use") {
          let input = isRecord(content.raw.input) ? content.raw.input : {};
          if (content.partial.trim().length > 0) {
            try {
              const parsed: unknown = JSON.parse(content.partial);
              if (isRecord(parsed)) input = parsed;
            } catch {
              // Keep the start input when the partial input is not valid JSON.
            }
          }
          content.raw.input = input;
          if (content.raw.name === "web_search") {
            hasSearchBlocks = true;
            const id = typeof content.raw.id === "string" ? content.raw.id : "";
            const query = typeof input.query === "string" ? input.query : undefined;
            events.push({
              type: "search",
              id,
              ...(query === undefined ? {} : { query }),
              done: false,
            });
          }
        } else if (content.type === "web_search_tool_result") {
          hasSearchBlocks = true;
          const id = typeof content.raw.tool_use_id === "string" ? content.raw.tool_use_id : "";
          const result = content.raw.content;
          if (Array.isArray(result)) {
            const results = result.filter(
              (item) => isRecord(item) && item.type === "web_search_result",
            ).length;
            events.push({ type: "search", id, results, done: true });
          } else if (
            isRecord(result) &&
            result.type === "web_search_tool_result_error"
          ) {
            const errorCode =
              typeof result.error_code === "string" ? result.error_code : "search_error";
            events.push({ type: "search", id, errorCode, done: true });
          } else {
            events.push({ type: "search", id, results: 0, done: true });
          }
        } else if (content.type === "text") {
          const items = citationItems(content.citations).map((item) => ({
            ...item,
            at: textLength,
          }));
          if (items.length > 0) events.push({ type: "web_sources", items });
        }
        if (content.type === "thinking" || content.type === "redacted_thinking") {
          hasThinkingBlocks = true;
        }
        finalizedBlocks.set(event.index, content.raw);
        return events;
      }
      case "message_delta": {
        const stopReason = event.delta?.stop_reason ?? "";
        const dropped = (toolBlocks.size > 0 || malformedTool) && isLimitStop(stopReason);
        const malformed = malformedTool && !dropped;
        const toolName = malformedToolName;
        toolBlocks.clear();
        malformedTool = false;
        malformedToolName = "tool";
        if (malformed) {
          finished = true;
          return [
            {
              type: "error",
              kind: "parse_error",
              message: `Claude's ${toolName} call couldn't be read (its input wasn't valid JSON).`,
            },
          ];
        }
        const webSearchRequests = webSearchRequestsOf(event.usage);
        const events: StreamEvent[] = [];
        if (hasSearchBlocks || hasThinkingBlocks) {
          events.push({ type: "assistant_content", blocks: rawContentBlocks() });
        }
        events.push({
          type: "stop",
          stopReason,
          ...(typeof event.usage?.output_tokens === "number"
            ? { outputTokens: event.usage.output_tokens }
            : {}),
          ...(webSearchRequests === undefined ? {} : { webSearchRequests }),
          ...(dropped ? { toolCallDropped: true } : {}),
        });
        return events;
      }
      case "message_stop":
        finished = true;
        return [{ type: "done" }];
      case "error":
        finished = true;
        return [
          {
            type: "error",
            kind: event.error?.type ?? "error",
            message: event.error?.message ?? "The provider reported an error.",
          },
        ];
      default:
        return [];
    }
  }

  function handleLine(line: string): StreamEvent[] {
    if (line === "") {
      if (dataLines.length === 0) return [];
      const data = dataLines.join("\n");
      dataLines = [];
      return handleData(data);
    }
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
