import { isCloudModelName } from "./ollama-models";
import type { ModelRef, ProviderId } from "./types";

export type EffortLevel = "low" | "medium" | "high";

export interface OllamaShowInfo {
  capabilities: string[];
  thinkLevels: string[];
  thinkDefault: string | null;
}

interface EffortOllamaInfo {
  thinkLevels?: readonly string[] | null;
  thinkDefault?: string | null;
}

interface EffortOpenRouterModel {
  id: string;
  supportedParameters?: readonly string[] | null;
  reasoning?: {
    supportedEfforts?: readonly string[] | null;
    defaultEffort?: string | null;
    mandatory?: boolean | null;
  } | null;
}

export interface EffortCatalog {
  openRouterModels?: ReadonlyArray<EffortOpenRouterModel>;
  ollama?: Readonly<Record<string, EffortOllamaInfo | undefined>>;
}

interface EffortInfo {
  levels: EffortLevel[];
  defaultLabel: string | null;
}

const EFFORT_LEVELS: EffortLevel[] = ["low", "medium", "high"];

const CLAUDE_DEFAULTS: Record<string, EffortLevel> = {
  "claude-opus-5-6": "medium",
  "claude-sonnet-5-6": "medium",
  "claude-opus-5-5": "medium",
  "claude-sonnet-5-5": "high",
  "claude-haiku-5-5": "medium",
};

export function isEffortLevel(value: unknown): value is EffortLevel {
  return value === "low" || value === "medium" || value === "high";
}

/** True when an OpenRouter model's catalog entry says reasoning cannot be disabled. */
export function reasoningMandatory(
  model: ModelRef,
  catalog: EffortCatalog = {},
): boolean {
  if (model.provider !== "openrouter") return false;
  const entry = catalog.openRouterModels?.find((item) => item.id === model.id);
  return entry?.reasoning?.mandatory === true;
}

function offeredLevels(values: readonly string[]): EffortLevel[] {
  return EFFORT_LEVELS.filter((level) => values.includes(level));
}

/** The levels a model accepts, its default label, or null when it has no effort setting. */
export function effortLevelsFor(
  model: ModelRef,
  catalog: EffortCatalog = {},
): EffortInfo | null {
  if (model.provider === "anthropic") {
    const defaultLevel = CLAUDE_DEFAULTS[model.id];
    if (defaultLevel === undefined) return null;
    return { levels: [...EFFORT_LEVELS], defaultLabel: defaultLevel };
  }
  if (model.provider === "deepseek") {
    return { levels: ["low", "high"], defaultLabel: "high" };
  }
  if (model.provider === "openai") {
    return { levels: [...EFFORT_LEVELS], defaultLabel: "medium" };
  }
  if (model.provider === "openrouter") {
    const entry = catalog.openRouterModels?.find((item) => item.id === model.id);
    if (!entry || !entry.supportedParameters?.includes("reasoning")) return null;
    if (entry.reasoning === undefined || entry.reasoning === null) return null;
    const supported = entry.reasoning.supportedEfforts;
    if (supported === undefined) return null;
    const levels = supported === null ? [...EFFORT_LEVELS] : offeredLevels(supported);
    if (levels.length === 0) return null;
    const defaultEffort = entry.reasoning.defaultEffort;
    return {
      levels,
      defaultLabel:
        typeof defaultEffort === "string" && defaultEffort.length > 0 ? defaultEffort : null,
    };
  }
  if (model.provider === "ollama") {
    if (isCloudModelName(model.id)) return null;
    const info = catalog.ollama?.[model.id];
    const values = info?.thinkLevels;
    if (!Array.isArray(values)) return null;
    const levels = offeredLevels(values);
    if (levels.length === 0) return null;
    const defaultLevel = info?.thinkDefault;
    return {
      levels,
      defaultLabel:
        typeof defaultLevel === "string" && defaultLevel.length > 0 ? defaultLevel : null,
    };
  }
  return null;
}

/** True when the model list already tells us whether this model offers effort. */
export function effortModelKnown(
  model: ModelRef,
  catalog: EffortCatalog = {},
): boolean {
  if (model.provider === "openrouter") {
    return catalog.openRouterModels?.some((item) => item.id === model.id) === true;
  }
  if (model.provider === "ollama" || model.provider === "ollama-cloud") {
    return catalog.ollama?.[model.id] !== undefined;
  }
  return true;
}

/** Keep `current` only when the new model offers it; otherwise reset to Default. */
export function effortForModelChange(
  current: EffortLevel | undefined,
  model: ModelRef,
  catalog: EffortCatalog = {},
): EffortLevel | undefined {
  if (current === undefined) return undefined;
  const info = effortLevelsFor(model, catalog);
  return info !== null && info.levels.includes(current) ? current : undefined;
}

/** Add the provider's own effort field to a request body; Default adds nothing. */
export function applyEffort(
  body: Record<string, unknown>,
  provider: ProviderId,
  level: EffortLevel | null | undefined,
): Record<string, unknown> {
  if (level === null || level === undefined) return body;
  switch (provider) {
    case "anthropic":
      return { ...body, output_config: { effort: level } };
    case "deepseek":
      return { ...body, reasoning_effort: level };
    case "openrouter":
    case "openai":
      return { ...body, reasoning: { effort: level } };
    case "ollama":
      return { ...body, think: level };
    default:
      return body;
  }
}

/** The effort recorded in a receipt's exact request bytes, if any. */
export function effortFromBody(provider: ProviderId, body: string): EffortLevel | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  let value: unknown;
  switch (provider) {
    case "anthropic": {
      const output = record.output_config;
      value =
        typeof output === "object" && output !== null
          ? (output as { effort?: unknown }).effort
          : undefined;
      break;
    }
    case "deepseek":
      value = record.reasoning_effort;
      break;
    case "openrouter":
    case "openai": {
      const reasoning = record.reasoning;
      value =
        typeof reasoning === "object" && reasoning !== null
          ? (reasoning as { effort?: unknown }).effort
          : undefined;
      break;
    }
    case "ollama":
      value = record.think;
      break;
    default:
      return null;
  }
  return isEffortLevel(value) ? value : null;
}

export function effortLabel(level: EffortLevel): string {
  return level.charAt(0).toUpperCase() + level.slice(1);
}
