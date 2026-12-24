import type { Conversation, Receipt, ReceiptStep } from "./types";

function stepKey(step: ReceiptStep): string {
  switch (step.kind) {
    case "input":
      return "input";
    case "call":
      return `call:${step.index}`;
    case "tool":
      return `tool:${step.callId}`;
    case "wait":
      return `wait:${step.callId}`;
  }
}

/** Add a step, or replace the same step in place so its timeline position stays. */
export function upsertStep(steps: readonly ReceiptStep[], step: ReceiptStep): ReceiptStep[] {
  const key = stepKey(step);
  const index = steps.findIndex((item) => stepKey(item) === key);
  if (index === -1) return [...steps, step];
  return steps.map((item, at) => (at === index ? step : item));
}

/** What went into this reply: the user's text length and image count, never the text. */
export function inputStepFor(conversation: Conversation, at: string): ReceiptStep {
  const lastUser = [...conversation.messages].reverse().find((message) => message.role === "user");
  return {
    kind: "input",
    at,
    chars: lastUser?.text.length ?? 0,
    images: lastUser?.images?.length ?? 0,
  };
}

/** The call step for a finished (or finished-so-far) receipt. */
export function callStepFor(
  receipt: Receipt,
  callIndex: number,
  startedAt: string,
  finishedAt?: string,
): ReceiptStep {
  return {
    kind: "call",
    index: callIndex,
    startedAt,
    ...(finishedAt === undefined ? {} : { finishedAt }),
    ...(receipt.usage?.inputTokens === undefined
      ? {}
      : { inputTokens: receipt.usage.inputTokens }),
    ...(receipt.usage?.outputTokens === undefined
      ? {}
      : { outputTokens: receipt.usage.outputTokens }),
    ...(receipt.response.stopReason === undefined
      ? {}
      : { stopReason: receipt.response.stopReason }),
  };
}
