import { useSyncExternalStore } from "react";
import { modelLabel } from "../core/config";
import { modelButtonName } from "../core/model-display";
import type { OpenRouterModel } from "../core/openrouter-models";
import type { ProviderId } from "../core/types";

let catalog: OpenRouterModel[] | null = null;
const listeners = new Set<() => void>();

export function rememberOpenRouterModels(models: OpenRouterModel[] | null): void {
  catalog = models;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function snapshot(): OpenRouterModel[] | null {
  return catalog;
}

export function useOpenRouterModelCatalog(): OpenRouterModel[] | null {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/** The model label the composer chip uses, falling back to the raw id. */
export function modelDisplayLabel(
  provider: ProviderId,
  id: string,
  models: OpenRouterModel[] | null,
): string {
  if (provider === "openrouter") {
    return modelButtonName({ provider, id }, models);
  }
  return modelLabel({ provider, id });
}
