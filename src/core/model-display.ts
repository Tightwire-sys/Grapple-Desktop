import { modelLabel } from "./config";
import type { OpenRouterModel } from "./openrouter-models";
import type { ModelRef } from "./types";

/** The name the model button shows. The prompt bar's placeholder uses the same one. */
export function modelButtonName(
  model: ModelRef | null,
  openRouterModels: OpenRouterModel[] | null,
): string {
  if (model === null) return "Pick a model";
  if (model.provider === "demo") return "Demo (removed)";
  if (model.provider === "openrouter") {
    return openRouterModels?.find((entry) => entry.id === model.id)?.name ?? model.id;
  }
  return modelLabel(model);
}

/** The first line the prompt shows, named for the chat's model. */
export function composerPlaceholder(name: string, hasMessages: boolean): string {
  if (name === "Pick a model") return hasMessages ? "Reply…" : "Message…";
  return `${hasMessages ? "Reply to" : "Message"} ${name}…`;
}

/** A model id split after each slash, so a piece can wrap to the next line whole. */
export function idParts(id: string): string[] {
  const parts = id.split(/(?<=\/)/);
  return parts.length === 0 ? [id] : parts;
}
