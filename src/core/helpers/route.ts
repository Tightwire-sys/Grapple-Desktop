import { isCloudModelName } from "../ollama-models";
import type { HelperRouteReason, ModelRef } from "../types";

export type { HelperRouteReason } from "../types";

export interface HelperRoute {
  model: ModelRef;
  reason: HelperRouteReason;
  asked?: string;
}

// Rigging (stage H) will add a reason "rule" and a rule name and run its rules here before rule 3.
/** The only place a helper's model is chosen. */
export function chooseHelperModel(input: {
  asked?: string;
  list: readonly ModelRef[];
  chatModel: ModelRef;
  usable: (model: ModelRef) => boolean;
}): HelperRoute {
  const usableList = input.list.filter((model) => input.usable(model));
  if (input.asked !== undefined && input.asked.length > 0) {
    const asked = usableList.find((model) => model.id === input.asked);
    if (asked !== undefined) return { model: asked, reason: "asked" };
    if (usableList.length > 0) {
      return {
        model: usableList[0]!,
        reason: "asked-unavailable",
        asked: input.asked,
      };
    }
  } else if (usableList.length > 0) {
    return { model: usableList[0]!, reason: "default" };
  }
  return { model: input.chatModel, reason: "chat-model" };
}

/** An aside's model: the first usable helper model, otherwise the chat's model. */
export function chooseAsideModel(input: {
  list: readonly ModelRef[];
  chatModel: ModelRef;
  usable: (model: ModelRef) => boolean;
}): HelperRoute {
  return chooseHelperModel({
    list: input.list,
    chatModel: input.chatModel,
    usable: input.usable,
  });
}

/** A naming request stays on the chat's own provider, and an ollama chat stays local. */
export function chooseNamingModel(input: {
  list: readonly ModelRef[];
  chatModel: ModelRef;
  usable: (model: ModelRef) => boolean;
}): ModelRef {
  const match = input.list.find(
    (model) =>
      input.usable(model) &&
      model.provider === input.chatModel.provider &&
      !(input.chatModel.provider === "ollama" && isCloudModelName(model.id)),
  );
  if (match !== undefined) return { provider: match.provider, id: match.id };
  return { provider: input.chatModel.provider, id: input.chatModel.id };
}

export function helperRouteText(route: {
  reason: HelperRouteReason;
  asked?: string;
  model?: ModelRef;
}): string {
  switch (route.reason) {
    case "asked":
      return "The main model asked for this one.";
    case "default":
      return "Your default helper model.";
    case "chat-model":
      return "Same as this chat. Add helper models in Settings.";
    case "asked-unavailable":
      return `The main model asked for ${route.asked ?? ""}, which isn't in your helper models, so your default was used.`;
  }
}
