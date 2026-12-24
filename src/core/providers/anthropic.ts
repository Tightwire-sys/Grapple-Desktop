import {
  ANTHROPIC_API_URL,
  ANTHROPIC_MODELS,
  ANTHROPIC_VERSION,
  CLAUDE_MAX_OUTPUT_TOKENS,
  DEFAULT_MAX_TOKENS,
} from "../config";
import { attachmentProblem, fileSentAsPdf, fileTextPart } from "../attachments";
import { applyEffort } from "../effort";
import type { EffortLevel } from "../effort";
import { base64Of } from "../images";
import { userTextForProvider } from "../now";
import { anthropicTools } from "../tools/definitions";
import type { ToolDefinition } from "../tools/definitions";
import { ANTHROPIC_WEB_SEARCH_TOOL, WEB_SEARCH_STEP_NAME } from "../web-search";
import type { LoadedFile, Message, ProviderId } from "../types";
import type { BuildAttempt } from "./run-provider";

/**
 * The conversation-shape rules the API enforces. Shared with the demo provider.
 * Returns a user-facing message, or null when the shape is valid.
 */
export function conversationError(
  messages: Message[],
  provider: ProviderId = "anthropic",
): string | null {
  if (messages.length === 0) return "A conversation needs at least one message.";
  if (messages[0]?.role !== "user") return "The first message must be from the user.";
  const last = messages[messages.length - 1];
  if (last?.role === "assistant" && (last.rounds?.length ?? 0) === 0) {
    return "The last message must be from the user; prefilling a reply is not allowed.";
  }
  for (const message of messages) {
    const images = message.images ?? [];
    if (images.length > 0) {
      if (message.role !== "user") return "Images can only be attached to user messages.";
      if (images.some((image) => base64Of(image) === null)) {
        return "An image is missing its data.";
      }
    }
    const files = message.files ?? [];
    if (files.length > 0) {
      if (message.role !== "user") return "Files can only be attached to user messages.";
      for (const file of files) {
        const loaded = file as LoadedFile;
        const needsBase64 = provider === "anthropic" && fileSentAsPdf(loaded);
        if (
          (needsBase64 && loaded.base64 === undefined) ||
          (!needsBase64 && loaded.text === undefined)
        ) {
          return "An attached file is missing its data.";
        }
        const problem = attachmentProblem(loaded, provider);
        if (problem !== null) return problem;
      }
    }
  }
  return null;
}

/** The Anthropic content shape: images, then files (PDFs as documents), then the text block. */
export function anthropicContent(message: Message): unknown {
  const images = message.images ?? [];
  const files = message.files ?? [];
  const text = userTextForProvider(message);
  if (images.length === 0 && files.length === 0) return text;
  const blocks: unknown[] = [];
  for (const image of images) {
    blocks.push({
      type: "image",
      source: {
        type: "base64",
        media_type: image.mediaType,
        data: base64Of(image) ?? "",
      },
    });
  }
  for (const file of files) {
    const loaded = file as LoadedFile;
    if (fileSentAsPdf(loaded) && loaded.base64 !== undefined) {
      blocks.push({
        type: "document",
        source: {
          type: "base64",
          media_type: "application/pdf",
          data: loaded.base64,
        },
      });
    } else {
      blocks.push({ type: "text", text: fileTextPart(loaded) });
    }
  }
  blocks.push({ type: "text", text });
  return blocks;
}

/**
 * What actually goes to a provider: empty assistant placeholders (a failed or
 * stopped-before-text reply) are dropped, so the next request stays valid.
 */
export function providerHistory(messages: Message[]): Message[] {
  return messages.filter(
    (message) =>
      message.role !== "assistant" ||
      message.text.length > 0 ||
      (message.rounds?.length ?? 0) > 0,
  );
}

/** Expand each stored tool round into the provider's alternating messages. */
function anthropicHistory(messages: Message[]): Array<{ role: string; content: unknown }> {
  const out: Array<{ role: string; content: unknown }> = [];
  function pushAssistant(blocks: unknown[]): void {
    const last = out[out.length - 1];
    if (
      last !== undefined &&
      last.role === "assistant" &&
      Array.isArray(last.content) &&
      Array.isArray(blocks)
    ) {
      out[out.length - 1] = { role: "assistant", content: [...last.content, ...blocks] };
      return;
    }
    out.push({ role: "assistant", content: blocks });
  }
  for (const message of providerHistory(messages)) {
    if (message.role === "user") {
      out.push({ role: "user", content: anthropicContent(message) });
      continue;
    }
    const rounds = message.rounds ?? [];
    if (rounds.length > 0) {
      for (const [roundIndex, round] of rounds.entries()) {
        const calls = round.calls.filter((call) => call.name !== WEB_SEARCH_STEP_NAME || call.webSearch !== undefined);
        const replay = message.anthropicReplay?.[roundIndex] ?? null;
        if (replay !== null) {
          pushAssistant(replay);
        } else {
          if (calls.length === 0) continue;
          const blocks: unknown[] = [];
          if (round.text.length > 0) blocks.push({ type: "text", text: round.text });
          for (const call of calls) {
            blocks.push({
              type: "tool_use",
              id: call.id,
              name: call.name,
              input: call.input,
            });
          }
          out.push({ role: "assistant", content: blocks });
        }
        if (calls.length === 0) continue;
        out.push({
          role: "user",
          content: calls.map((call) => {
            const images = call.result.images ?? [];
            const content =
              images.length === 0
                ? call.result.content
                : [
                    { type: "text", text: call.result.content },
                    ...images.map((image) => ({
                      type: "image",
                      source: {
                        type: "base64",
                        media_type: image.mediaType,
                        data: image.base64,
                      },
                    })),
                  ];
            return {
              type: "tool_result",
              tool_use_id: call.id,
              content,
              ...(call.result.isError ? { is_error: true } : {}),
            };
          }),
        });
      }
    }
    if (message.text.length > 0) {
      out.push({ role: "assistant", content: message.text });
    }
  }
  return out;
}

export function buildAnthropicRequest(input: {
  model: string;
  system?: string;
  messages: Message[];
  maxTokens?: number;
  tools?: boolean;
  vision?: boolean;
  webSearch?: boolean;
  fetchPage?: boolean;
  ownSearch?: boolean;
  delegate?: boolean;
  helperModels?: readonly string[];
  helper?: boolean;
  memoryOff?: boolean;
  skills?: boolean;
  mcp?: readonly ToolDefinition[];
  effort?: EffortLevel;
  promptCache?: { session: string };
  toolChoiceNone?: boolean;
}): BuildAttempt {
  if (!ANTHROPIC_MODELS.some((model) => model.id === input.model)) {
    return {
      ok: false,
      error: { kind: "invalid_request", message: `Unknown model "${input.model}".` },
    };
  }

  const shapeError = conversationError(input.messages, "anthropic");
  if (shapeError) {
    return { ok: false, error: { kind: "invalid_request", message: shapeError } };
  }
  for (const message of input.messages) {
    for (const file of message.files ?? []) {
      const loaded = file as LoadedFile;
      if (fileSentAsPdf(loaded) && loaded.base64 === undefined) {
        return {
          ok: false,
          error: { kind: "invalid_request", message: "An attached file is missing its data." },
        };
      }
    }
  }

  // Key order is part of the contract: model, max_tokens, stream, system?, messages.
  const body: Record<string, unknown> = {
    model: input.model,
    max_tokens:
      input.maxTokens ?? CLAUDE_MAX_OUTPUT_TOKENS[input.model] ?? DEFAULT_MAX_TOKENS,
    stream: true,
  };
  if (typeof input.system === "string" && input.system.length > 0) {
    body.system = input.system;
  }
  const tools = [
    ...anthropicTools(input.vision === true, {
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
      ? [ANTHROPIC_WEB_SEARCH_TOOL]
      : []),
  ];
  if (tools.length > 0) {
    body.tools = tools;
  }
  if (input.toolChoiceNone === true) {
    body.tool_choice = { type: "none" };
  }
  body.messages = anthropicHistory(input.messages);
  const withEffort = applyEffort(body, "anthropic", input.effort);
  const finalBody =
    input.promptCache === undefined
      ? withEffort
      : { ...withEffort, cache_control: { type: "ephemeral" } };

  return {
    ok: true,
    request: {
      url: ANTHROPIC_API_URL,
      headers: {
        "content-type": "application/json",
        "anthropic-version": ANTHROPIC_VERSION,
      },
      body: JSON.stringify(finalBody),
    },
  };
}
