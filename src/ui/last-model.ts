import { ANTHROPIC_MODELS, DEEPSEEK_MODELS, OPENAI_MODELS } from "../core/config";
import { parseTags } from "../core/ollama-models";
import { parseModels } from "../core/openrouter-models";
import type { ModelRef } from "../core/types";
import { ollamaModels } from "../ipc/ollama";
import { openRouterModels } from "../ipc/openrouter";
import type { Connections } from "./connections";

/**
 * Resolve the remembered model into one that can actually be used.
 * Unknown, unlisted, keyless or unreachable models give null: the user picks.
 */
export async function resolveStartingModel(
  stored: ModelRef | null,
  connections: Connections,
): Promise<ModelRef | null> {
  if (stored === null) return null;
  switch (stored.provider) {
    case "demo":
      return null;
    case "anthropic":
      if (!connections.anthropic) return null;
      return ANTHROPIC_MODELS.some((model) => model.id === stored.id) ? stored : null;
    case "deepseek":
      if (!connections.deepseek) return null;
      return DEEPSEEK_MODELS.some((model) => model.id === stored.id) ? stored : null;
    case "openai":
      if (!connections.openai) return null;
      return OPENAI_MODELS.some((model) => model.id === stored.id) ? stored : null;
    case "openrouter": {
      if (!connections.openrouter) return null;
      try {
        const models = parseModels(await openRouterModels());
        return models.some((model) => model.id === stored.id) ? stored : null;
      } catch {
        return null;
      }
    }
    case "ollama": {
      if (connections.localModels === null) return null;
      return connections.localModels.some((model) => model.name === stored.id) ? stored : null;
    }
    case "ollama-cloud": {
      if (!connections.ollamaCloud) return null;
      try {
        const models = parseTags(await ollamaModels("cloud"));
        return models.some((model) => model.name === stored.id) ? stored : null;
      } catch {
        return null;
      }
    }
  }
}
