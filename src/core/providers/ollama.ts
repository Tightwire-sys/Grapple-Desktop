import { fileTextPart } from "../attachments";
import { DEFAULT_MAX_TOKENS, OLLAMA_CLOUD_BASE, OLLAMA_LOCAL_BASE } from "../config";
import { applyEffort } from "../effort";
import type { EffortLevel } from "../effort";
import { base64Of } from "../images";
import { userTextForProvider } from "../now";
import { ollamaTools } from "../tools/definitions";
import type { ToolDefinition } from "../tools/definitions";
import { WEB_SEARCH_STEP_NAME } from "../web-search";
import type { LoadedFile, Message } from "../types";
import { conversationError, providerHistory } from "./anthropic";
import type { BuildAttempt } from "./run-provider";

type OllamaProvider = "ollama" | "ollama-cloud";

function isGrappleOllamaId(id: string): boolean {
  return /^ollama-\d+$/.test(id);
}

function ollamaMessages(
  messages: Message[],
  system?: string,
): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  if (typeof system === "string" && system.length > 0) {
    out.push({ role: "system", content: system });
  }
  for (const message of providerHistory(messages)) {
    if (message.role === "user") {
      const files = message.files ?? [];
      const fileText =
        files.length === 0
          ? ""
          : `${files.map((file) => fileTextPart(file as LoadedFile)).join("\n\n")}\n\n`;
      out.push({
        role: "user",
        content: `${fileText}${userTextForProvider(message)}`,
        ...(message.images && message.images.length > 0
          ? { images: message.images.map((image) => base64Of(image) ?? "") }
          : {}),
      });
      continue;
    }
    const rounds = message.rounds ?? [];
    for (const round of rounds) {
      const calls = round.calls.filter((call) => call.name !== WEB_SEARCH_STEP_NAME || call.webSearch !== undefined);
      if (round.calls.length > 0 && calls.length === 0) continue;
      if (calls.length === 0) {
        out.push({ role: "assistant", content: round.text });
        continue;
      }
      out.push({
        role: "assistant",
        content: round.text,
        tool_calls: calls.map((call) => ({
          ...(isGrappleOllamaId(call.id) ? {} : { id: call.id }),
          function: { name: call.name, arguments: call.input },
        })),
      });
      for (const call of calls) {
        out.push({ role: "tool", content: call.result.content, tool_name: call.name });
      }
      for (const call of calls) {
        const images = call.result.images ?? [];
        if (images.length === 0) continue;
        out.push({
          role: "user",
          content: `[From Grapple, not written by the person: the image for render_page call ${call.id}.]`,
          images: images.map((image) => image.base64),
        });
      }
    }
    if (message.text.length > 0) {
      out.push({ role: "assistant", content: message.text });
    }
  }
  return out;
}

/** The chat request. Rust adds the bearer for the cloud host; TypeScript never sees it. */
export function buildOllamaRequest(input: {
  provider: OllamaProvider;
  model: string;
  system?: string;
  messages: Message[];
  maxTokens?: number;
  tools?: boolean;
  vision?: boolean;
  fetchPage?: boolean;
  ownSearch?: boolean;
  delegate?: boolean;
  helperModels?: readonly string[];
  helper?: boolean;
  memoryOff?: boolean;
  skills?: boolean;
  mcp?: readonly ToolDefinition[];
  effort?: EffortLevel;
}): BuildAttempt {
  const shapeError = conversationError(input.messages, input.provider);
  if (shapeError) {
    return { ok: false, error: { kind: "invalid_request", message: shapeError } };
  }

  const tools = ollamaTools(input.vision === true, {
    helper: input.helper === true,
    delegate: input.delegate === true,
    helperModels: input.helperModels,
    memoryOff: input.memoryOff === true,
    files: input.tools === true,
    fetchPage: input.fetchPage === true,
    ownSearch: input.ownSearch === true,
    skills: input.skills === true,
    mcp: input.mcp,
  });
  // Key order is part of the contract: model, tools?, messages, stream, options.
  const body: Record<string, unknown> = {
    model: input.model,
    ...(tools.length > 0 ? { tools } : {}),
    messages: ollamaMessages(input.messages, input.system),
    stream: true,
    options: { num_predict: input.maxTokens ?? DEFAULT_MAX_TOKENS },
  };

  const base = input.provider === "ollama" ? OLLAMA_LOCAL_BASE : OLLAMA_CLOUD_BASE;
  return {
    ok: true,
    request: {
      url: `${base}/api/chat`,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(applyEffort(body, input.provider, input.effort)),
    },
  };
}
