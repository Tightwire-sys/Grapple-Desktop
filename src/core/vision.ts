import type { Message, ModelRef } from "./types";

export const UNKNOWN_VISION_REASON = "Grapple can't tell if this model sees images.";

export interface VisionCatalog {
  openRouterModels?: ReadonlyArray<{
    id: string;
    inputModalities?: readonly string[] | null;
  }>;
  ollamaCapabilities?: Readonly<Record<string, readonly string[] | undefined>>;
}

interface VisionCheck {
  canSee: boolean;
  reason: string | null;
}

/** Whether a model can accept images, and the sentence to show when it can't. */
export function canSeeImages(model: ModelRef, catalog: VisionCatalog): VisionCheck {
  if (model.provider === "demo" || model.provider === "anthropic" || model.provider === "openai") {
    return { canSee: true, reason: null };
  }
  if (model.provider === "deepseek") {
    return model.id === "deepseek-flash"
      ? { canSee: true, reason: null }
      : { canSee: false, reason: "This model can't see images." };
  }
  if (model.provider === "openrouter") {
    const entry = catalog.openRouterModels?.find((item) => item.id === model.id);
    if (!entry || !entry.inputModalities) {
      return { canSee: false, reason: UNKNOWN_VISION_REASON };
    }
    return entry.inputModalities.includes("image")
      ? { canSee: true, reason: null }
      : { canSee: false, reason: "This model can't see images." };
  }
  if (model.provider === "ollama" || model.provider === "ollama-cloud") {
    const capabilities = catalog.ollamaCapabilities?.[model.id];
    if (!capabilities) return { canSee: false, reason: UNKNOWN_VISION_REASON };
    return capabilities.includes("vision")
      ? { canSee: true, reason: null }
      : { canSee: false, reason: "This model can't see images." };
  }
  return { canSee: false, reason: UNKNOWN_VISION_REASON };
}

function noteLine(name: string, modelLabel: string): string {
  return `[Image not sent: ${name}. ${modelLabel} has no image vision.]`;
}

/**
 * Replace images with plain notes for a model that has no image vision.
 * Pure: the input messages and their nested values are never mutated.
 */
export function imagesAsNotes(messages: Message[], modelLabel: string): Message[] {
  return messages.map((message) => {
    let next: Message = message;
    if (message.images !== undefined && message.images.length > 0) {
      const notes = message.images.map((image) => noteLine(image.name, modelLabel)).join("\n");
      const text = message.text.length > 0 ? `${notes}\n${message.text}` : notes;
      const { images: _images, ...rest } = message;
      next = { ...rest, text };
    }
    if (message.rounds !== undefined && message.rounds.length > 0) {
      let changed = false;
      const rounds = message.rounds.map((round) => {
        let roundChanged = false;
        const calls = round.calls.map((call) => {
          const resultImages = call.result.images ?? [];
          const storedImages = call.images ?? [];
          if (resultImages.length === 0 && storedImages.length === 0) return call;
          changed = true;
          roundChanged = true;
          const rawPath =
            typeof call.input.path === "string" && call.input.path.length > 0
              ? call.input.path
              : "image";
          const page =
            typeof call.input.page === "number" &&
            Number.isInteger(call.input.page) &&
            call.input.page > 0
              ? call.input.page
              : 1;
          const count = resultImages.length > 0 ? resultImages.length : storedImages.length;
          const notes = Array.from({ length: count }, () =>
            noteLine(`page ${page} of ${rawPath}`, modelLabel),
          ).join("\n");
          const { images: _stored, ...callRest } = call;
          const { images: _resultImages, ...resultRest } = call.result;
          return {
            ...callRest,
            result: { ...resultRest, content: `${call.result.content}\n${notes}` },
          };
        });
        return roundChanged ? { ...round, calls } : round;
      });
      if (changed) next = { ...next, rounds };
    }
    return next;
  });
}

/** True only when the model is known not to see images; unknown vision changes nothing. */
export function definitelyNoVision(model: ModelRef, catalog: VisionCatalog): boolean {
  const check = canSeeImages(model, catalog);
  return !check.canSee && check.reason !== UNKNOWN_VISION_REASON;
}

/** How many images a branch holds in messages and tool results. */
export function countBranchImages(messages: readonly Message[]): number {
  let total = 0;
  for (const message of messages) {
    total += message.images?.length ?? 0;
    for (const round of message.rounds ?? []) {
      for (const call of round.calls) {
        const resultImages = call.result.images?.length ?? 0;
        total += resultImages > 0 ? resultImages : (call.images?.length ?? 0);
      }
    }
  }
  return total;
}
