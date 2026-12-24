export interface OllamaModel {
  id: string;
  name: string;
  family?: string;
  parameterSize?: string;
  /** When the local copy was last changed. Local ranking is newest first. */
  modifiedAt?: string;
  /** True when the model runs on Ollama's cloud, even through the local app. */
  remote: boolean;
}

interface RawModel {
  name?: unknown;
  modified_at?: unknown;
  remote_model?: unknown;
  remote_host?: unknown;
  details?: { family?: unknown; parameter_size?: unknown };
}

/** A cloud model name ends in :cloud or -cloud when it comes through the local app. */
export function isCloudModelName(name: string): boolean {
  return name.endsWith(":cloud") || name.endsWith("-cloud");
}

/** Ollama's /api/tags list, trimmed to what the picker shows. */
export function parseTags(json: string): OllamaModel[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return [];
  }
  const models = (parsed as { models?: unknown } | null)?.models;
  if (!Array.isArray(models)) return [];

  const out: OllamaModel[] = [];
  for (const raw of models as RawModel[]) {
    const name = typeof raw?.name === "string" ? raw.name : null;
    if (name === null) continue;
    const family = typeof raw.details?.family === "string" ? raw.details.family : undefined;
    const parameterSize =
      typeof raw.details?.parameter_size === "string" ? raw.details.parameter_size : undefined;
    const modifiedAt = typeof raw.modified_at === "string" ? raw.modified_at : undefined;
    out.push({
      id: name,
      name,
      ...(family === undefined ? {} : { family }),
      ...(parameterSize === undefined ? {} : { parameterSize }),
      ...(modifiedAt === undefined ? {} : { modifiedAt }),
      remote:
        typeof raw.remote_host === "string" && raw.remote_host.length > 0
          ? true
          : isCloudModelName(name),
    });
  }
  return out;
}

const MAKER_PREFIXES: Array<[string, string]> = [
  ["gpt-oss", "openai"],
  ["gemma", "google"],
  ["llama", "meta_ai"],
  ["qwen", "qwen"],
  ["deepseek", "deepseek"],
  ["mistral", "mistral"],
  ["ministral", "mistral"],
  ["devstral", "mistral"],
  ["magistral", "mistral"],
  ["glm", "zai"],
  ["mimo", "xiaomi_mimo"],
  ["kimi", "moonshot"],
  ["minimax", "minimax"],
  ["nemotron", "nvidia"],
  ["command", "cohere"],
  ["cogito", "model-16"],
];

/** The maker icon for an Ollama model name; an unknown maker gets the chip. */
export function makerIconForOllama(name: string): string {
  const lower = name.toLowerCase();
  for (const [prefix, icon] of MAKER_PREFIXES) {
    if (lower.startsWith(prefix)) return icon;
  }
  return "model-16";
}

/** Ollama on this Mac has no popularity, so the newest local copy comes first. */
export function newestFirst(models: OllamaModel[]): OllamaModel[] {
  const time = (model: OllamaModel): number => {
    const at = model.modifiedAt === undefined ? NaN : Date.parse(model.modifiedAt);
    return Number.isFinite(at) ? at : -Infinity;
  };
  return [...models].sort((left, right) => time(right) - time(left));
}
