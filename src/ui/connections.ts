import { SETUP_OLLAMA_PROBE_MS } from "../core/config";
import { parseTags } from "../core/ollama-models";
import type { OllamaModel } from "../core/ollama-models";
import { keyStatus } from "../ipc/keys";
import { ollamaModels } from "../ipc/ollama";

export interface Connections {
  anthropic: boolean;
  openai: boolean;
  deepseek: boolean;
  openrouter: boolean;
  ollamaCloud: boolean;
  localModels: OllamaModel[] | null;
}

/** Probe the local Ollama with the short setup timeout; null when it doesn't answer. */
export async function probeLocalModels(fresh = false): Promise<OllamaModel[] | null> {
  let timer: number | undefined;
  try {
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = window.setTimeout(() => reject(new Error("timeout")), SETUP_OLLAMA_PROBE_MS);
    });
    const text = await Promise.race([
      ollamaModels("local", fresh ? { fresh: true } : undefined),
      timeout,
    ]);
    if (typeof text !== "string") return null;
    return parseTags(text);
  } catch {
    return null;
  } finally {
    if (timer !== undefined) window.clearTimeout(timer);
  }
}

/** Which providers have a key or a running local Ollama. */
export async function loadConnections(): Promise<Connections> {
  const [anthropic, openai, deepseek, openrouter, ollamaCloud, localModels] = await Promise.all([
    keyStatus("anthropic").catch(() => false),
    keyStatus("openai").catch(() => false),
    keyStatus("deepseek").catch(() => false),
    keyStatus("openrouter").catch(() => false),
    keyStatus("ollama-cloud").catch(() => false),
    probeLocalModels(),
  ]);
  return { anthropic, openai, deepseek, openrouter, ollamaCloud, localModels };
}

/** True when at least one provider can serve a model right now. */
export function hasUsableConnection(connections: Connections): boolean {
  return (
    connections.anthropic ||
    connections.openai ||
    connections.deepseek ||
    connections.openrouter ||
    connections.ollamaCloud ||
    connections.localModels !== null
  );
}
