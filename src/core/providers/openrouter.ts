import { fileTextPart } from "../attachments";
import {
  DEFAULT_MAX_TOKENS,
  OPENROUTER_CHAT_URL,
  SEARCH_ENGINE_DEFAULT,
} from "../config";
import type { SearchEngine } from "../config";
import { applyEffort } from "../effort";
import type { EffortLevel } from "../effort";
import { base64Of } from "../images";
import { userTextForProvider } from "../now";
import { openRouterTools } from "../tools/definitions";
import type { ToolDefinition } from "../tools/definitions";
import { openRouterWebSearchTool, WEB_SEARCH_STEP_NAME } from "../web-search";
import type { LoadedFile, Message } from "../types";
import { conversationError, providerHistory } from "./anthropic";
import type { BuildAttempt } from "./run-provider";

function openRouterMessages(
  messages: Message[],
  system?: string,
): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  if (typeof system === "string" && system.length > 0) {
    out.push({ role: "system", content: system });
  }
  for (const message of providerHistory(messages)) {
    if (message.role === "user") {
      const text = userTextForProvider(message);
      const images = message.images ?? [];
      const files = message.files ?? [];
      if (images.length > 0 || files.length > 0) {
        const imageBlocks = images.map((image) => ({
          type: "image_url",
          image_url: {
            url: `data:${image.mediaType};base64,${base64Of(image) ?? ""}`,
          },
        }));
        const content =
          files.length === 0
            ? [{ type: "text", text }, ...imageBlocks]
            : [
                ...imageBlocks,
                ...files.map((file) => ({
                  type: "text",
                  text: fileTextPart(file as LoadedFile),
                })),
                { type: "text", text },
              ];
        out.push({ role: "user", content });
      } else {
        out.push({ role: "user", content: text });
      }
      continue;
    }
    const rounds = message.rounds ?? [];
    for (const round of rounds) {
      const calls = round.calls.filter((call) => call.name !== WEB_SEARCH_STEP_NAME || call.webSearch !== undefined);
      if (round.calls.length > 0 && calls.length === 0) continue;
      out.push({
        role: "assistant",
        content: round.text.length > 0 ? round.text : null,
        tool_calls: calls.map((call) => ({
          id: call.id,
          type: "function",
          function: {
            name: call.name,
            arguments: call.rawArguments ?? JSON.stringify(call.input),
          },
        })),
      });
      for (const call of calls) {
        out.push({
          role: "tool",
          tool_call_id: call.id,
          content: call.result.content,
        });
      }
      for (const call of calls) {
        const images = call.result.images ?? [];
        if (images.length === 0) continue;
        out.push({
          role: "user",
          content: [
            {
              type: "text",
              text: `[From Grapple, not written by the person: the image for render_page call ${call.id}.]`,
            },
            ...images.map((image) => ({
              type: "image_url",
              image_url: {
                url: `data:${image.mediaType};base64,${image.base64}`,
              },
            })),
          ],
        });
      }
    }
    if (message.text.length > 0) {
      out.push({ role: "assistant", content: message.text });
    }
  }
  return out;
}

/** The chat request. Rust adds the bearer key; TypeScript never sees it. */
export function buildOpenRouterRequest(input: {
  model: string;
  system?: string;
  messages: Message[];
  maxTokens?: number;
  tools?: boolean;
  vision?: boolean;
  webSearch?: boolean;
  fetchPage?: boolean;
  ownSearch?: boolean;
  searchEngine?: SearchEngine;
  delegate?: boolean;
  helperModels?: readonly string[];
  helper?: boolean;
  memoryOff?: boolean;
  skills?: boolean;
  mcp?: readonly ToolDefinition[];
  reasoningOff?: boolean;
  /** Alias used by callers that carry the shared conversation flag. */
  thinkingOff?: boolean;
  effort?: EffortLevel;
  promptCache?: { session: string };
}): BuildAttempt {
  const shapeError = conversationError(input.messages, "openrouter");
  if (shapeError) {
    return { ok: false, error: { kind: "invalid_request", message: shapeError } };
  }

  // Key order is part of the contract: model, tools?, messages, stream, max_completion_tokens.
  const tools = [
    ...openRouterTools(input.vision === true, {
      helper: input.helper === true,
      delegate: input.delegate === true,
      helperModels: input.helperModels,
      web: input.webSearch === true,
      memoryOff: input.memoryOff === true,
      files: input.tools === true,
      fetchPage: input.fetchPage === true,
      ownSearch: input.ownSearch === true,
      skills: input.skills === true,
      mcp: input.mcp,
    }),
    ...(input.webSearch === true && input.ownSearch !== true
      ? [openRouterWebSearchTool(input.searchEngine ?? SEARCH_ENGINE_DEFAULT)]
      : []),
  ];
  const body: Record<string, unknown> = {
    model: input.model,
    ...(tools.length > 0 ? { tools } : {}),
    messages: openRouterMessages(input.messages, input.system),
    stream: true,
    max_completion_tokens: input.maxTokens ?? DEFAULT_MAX_TOKENS,
  };
  const withEffort = applyEffort(body, "openrouter", input.effort);
  const reasoningOff = input.reasoningOff === true || input.thinkingOff === true;
  const finalBody = reasoningOff
    ? {
        ...withEffort,
        reasoning: {
          ...(typeof withEffort.reasoning === "object" && withEffort.reasoning !== null
            ? (withEffort.reasoning as Record<string, unknown>)
            : {}),
          enabled: false,
        },
      }
    : withEffort;
  const withCache =
    input.promptCache === undefined
      ? finalBody
      : {
          ...finalBody,
          ...(input.model.startsWith("anthropic/")
            ? { cache_control: { type: "ephemeral" } }
            : {}),
          session_id: input.promptCache.session.slice(0, 256),
        };

  return {
    ok: true,
    request: {
      url: OPENROUTER_CHAT_URL,
      headers: {
        "content-type": "application/json",
        "x-openrouter-title": "Grapple",
      },
      body: JSON.stringify(withCache),
    },
  };
}
