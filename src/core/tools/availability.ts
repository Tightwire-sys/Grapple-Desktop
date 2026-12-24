import type { ModelRef } from "../types";

export const TOOLS_UNAVAILABLE_REASON = "This model can't use tools.";
export const UNKNOWN_TOOLS_REASON = "Grapple can't tell if this model uses tools.";

export interface ToolCatalog {
  openRouterModels?: ReadonlyArray<{
    id: string;
    supportedParameters?: readonly string[] | null;
  }>;
  ollamaCapabilities?: Readonly<Record<string, readonly string[] | undefined>>;
}

interface ToolAvailability {
  canUse: boolean;
  reason: string | null;
}

/** Claude models all support tools; OpenRouter and Ollama only when their lists say so. */
export function canUseTools(model: ModelRef, catalog: ToolCatalog = {}): ToolAvailability {
  if (model.provider === "anthropic" || model.provider === "openai" || model.provider === "deepseek") {
    return { canUse: true, reason: null };
  }
  if (model.provider === "openrouter") {
    const entry = catalog.openRouterModels?.find((item) => item.id === model.id);
    if (entry?.supportedParameters?.includes("tools")) {
      return { canUse: true, reason: null };
    }
  }
  if (model.provider === "ollama" || model.provider === "ollama-cloud") {
    const capabilities = catalog.ollamaCapabilities?.[model.id];
    if (!capabilities) return { canUse: false, reason: UNKNOWN_TOOLS_REASON };
    if (capabilities.includes("tools")) return { canUse: true, reason: null };
  }
  return { canUse: false, reason: TOOLS_UNAVAILABLE_REASON };
}

/**
 * Any model that takes tools can use Web now: fetch_page always works, and an
 * own search key works with every model. Provider search stays on Claude and OpenRouter.
 */
export function canUseWebSearch(
  model: ModelRef | null,
  catalog: ToolCatalog = {},
): ToolAvailability {
  if (model === null) return { canUse: false, reason: "Pick a model to search the web." };
  return canUseTools(model, catalog);
}
