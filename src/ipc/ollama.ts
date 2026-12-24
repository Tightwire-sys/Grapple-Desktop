import { invoke } from "@tauri-apps/api/core";
import type { OllamaShowInfo } from "../core/effort";
import { isTauri } from "./platform";

type OllamaTarget = "local" | "cloud";

const cache: Partial<Record<OllamaTarget, Promise<string>>> = {};
const showCache = new Map<string, Promise<OllamaShowInfo>>();

export function ollamaModels(
  target: OllamaTarget,
  options?: { fresh?: boolean },
): Promise<string> {
  if (!isTauri()) {
    return Promise.reject({
      kind: "no_app",
      message: "This page is open outside the Grapple app.",
    });
  }
  if (options?.fresh) delete cache[target];
  const existing = cache[target];
  if (existing) return existing;
  let promise: Promise<string>;
  promise = invoke<string>("ollama_models", { target }).catch((error: unknown) => {
    if (cache[target] === promise) delete cache[target];
    throw error;
  });
  cache[target] = promise;
  return promise;
}

/** Forget a cached list when the Ollama Cloud key changes. */
export function invalidateOllamaModels(target: OllamaTarget): void {
  delete cache[target];
}

/** Tests start with no cached Ollama list; the app keeps it for the launch. */
export function resetOllamaModelsForTest(): void {
  delete cache.local;
  delete cache.cloud;
  showCache.clear();
}

/** Ollama's capabilities and thinking info for one model, cached for the session. */
export function ollamaShow(model: string): Promise<OllamaShowInfo> {
  if (!isTauri()) {
    return Promise.reject({
      kind: "no_app",
      message: "This page is open outside the Grapple app.",
    });
  }
  const existing = showCache.get(model);
  if (existing) return existing;
  let promise: Promise<OllamaShowInfo>;
  promise = invoke<OllamaShowInfo>("ollama_show", { model }).catch((error: unknown) => {
    if (showCache.get(model) === promise) showCache.delete(model);
    throw error;
  });
  showCache.set(model, promise);
  return promise;
}

export function openOllamaKeys(): Promise<void> {
  return invoke<void>("open_ollama_keys");
}

export function openOllamaDownload(): Promise<void> {
  return invoke<void>("open_ollama_download");
}
