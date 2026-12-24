import {
  CLAUDE_HIGH_RES_MODELS,
  CLAUDE_MANY_IMAGES_COUNT,
  CLAUDE_MANY_IMAGES_EDGE,
  CLAUDE_STANDARD_MODELS,
  CLAUDE_VISION_TIERS,
  IMAGE_FIT,
} from "./config";
import type { ProviderId } from "./types";

interface ImageSize {
  width: number;
  height: number;
}

export function claudeVisualTokens(width: number, height: number): number {
  return Math.ceil(width / 28) * Math.ceil(height / 28);
}

export function claudeVisionTier(model: string): "standard" | "high" {
  if ((CLAUDE_HIGH_RES_MODELS as readonly string[]).includes(model)) return "high";
  if ((CLAUDE_STANDARD_MODELS as readonly string[]).includes(model)) return "standard";
  return "high";
}

function claudeVisionLimits(
  model: string,
  imagesInRequest = 1,
): { maxEdge: number; maxTokens: number; maxBytes: number } {
  const tier = CLAUDE_VISION_TIERS[claudeVisionTier(model)];
  const maxEdge =
    imagesInRequest > CLAUDE_MANY_IMAGES_COUNT
      ? Math.min(tier.maxEdge, CLAUDE_MANY_IMAGES_EDGE)
      : tier.maxEdge;
  const fit = IMAGE_FIT.anthropic;
  return { maxEdge, maxTokens: tier.maxTokens, maxBytes: fit?.maxBytes ?? 10 * 1024 * 1024 };
}

export function imageMaxBytes(provider: ProviderId): number | null {
  return IMAGE_FIT[provider]?.maxBytes ?? null;
}

/** The provider name shown on a fitted receipt line and in refusal sentences. */
export function fitTargetName(provider: ProviderId): string | null {
  if (provider === "anthropic") return "Claude";
  if (provider === "openai") return "OpenAI";
  if (provider === "openrouter") return "OpenRouter";
  return null;
}

function shrinkToFit(
  width: number,
  height: number,
  fits: (width: number, height: number) => boolean,
): ImageSize {
  if (fits(width, height)) return { width, height };
  const portrait = height > width;
  const longEdge = portrait ? height : width;
  const shortEdge = portrait ? width : height;
  const sizeFor = (long: number): ImageSize => {
    const short = Math.max(1, Math.floor((long * shortEdge) / longEdge));
    return portrait ? { width: short, height: long } : { width: long, height: short };
  };
  let lo = 1;
  let hi = longEdge;
  while (lo + 1 < hi) {
    const mid = Math.floor((lo + hi) / 2);
    const candidate = sizeFor(mid);
    if (fits(candidate.width, candidate.height)) lo = mid;
    else hi = mid;
  }
  return sizeFor(lo);
}

/** The target size a provider accepts, or null when the image already fits within its pixel limits. */
export function fitSize(
  width: number,
  height: number,
  provider: ProviderId,
  model: string,
  imagesInRequest = 1,
): ImageSize | null {
  if (width <= 0 || height <= 0) return null;
  const fit = IMAGE_FIT[provider];
  if (fit === null) return null;

  if (provider === "anthropic") {
    const { maxEdge, maxTokens } = claudeVisionLimits(model, imagesInRequest);
    const fits = (w: number, h: number): boolean =>
      w <= maxEdge && h <= maxEdge && claudeVisualTokens(w, h) <= maxTokens;
    if (fits(width, height)) return null;
    return shrinkToFit(width, height, fits);
  }

  if (provider === "openrouter" || provider === "openai") {
    const edge = fit?.maxLongEdge ?? 2048;
    if (width <= edge && height <= edge) return null;
    if (width >= height) {
      return { width: edge, height: Math.max(1, Math.floor((height * edge) / width)) };
    }
    return { width: Math.max(1, Math.floor((width * edge) / height)), height: edge };
  }

  return null;
}

/** The key that records a fitted copy for this provider and set of fit limits. */
export function imageFitKey(
  provider: ProviderId,
  model: string,
  imagesInRequest = 1,
): string | null {
  if (provider === "anthropic") {
    const { maxEdge, maxTokens, maxBytes } = claudeVisionLimits(model, imagesInRequest);
    return `anthropic:${maxEdge}x${maxTokens}:${maxBytes}`;
  }
  if (provider === "openrouter" || provider === "openai") {
    const fit = IMAGE_FIT[provider];
    if (!fit) return null;
    return `${provider}:${fit.maxLongEdge ?? 2048}:${fit.maxBytes}`;
  }
  return null;
}
