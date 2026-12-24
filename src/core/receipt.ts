import { costFor } from "./cost";
import { isCloudModelName } from "./ollama-models";
import { offPeakApplied } from "./prices/ollama-cloud";
import type { StreamEvent } from "./providers/anthropic-stream";
import type {
  Conversation,
  ProviderId,
  Receipt,
  ReceiptCall,
  ReceiptCost,
  ReceiptFile,
  ReceiptImage,
  ReceiptPrefix,
  ReceiptRequest,
  ReceiptSkills,
  ReceiptMcp,
  ReceiptStep,
  ReceiptUsage,
} from "./types";

function ranOnFor(provider: ProviderId, model: string): Receipt["ranOn"] {
  if (provider === "ollama-cloud") return "ollama-cloud";
  if (provider === "ollama") return isCloudModelName(model) ? "ollama-cloud" : "this-mac";
  return undefined;
}

export function createReceipt(input: {
  id: string;
  provider: ProviderId;
  model: string;
  threadId?: string;
  startedAt: string;
  request: ReceiptRequest;
  prefix?: ReceiptPrefix;
  images?: ReceiptImage[];
  files?: ReceiptFile[];
  steps?: ReceiptStep[];
  time?: string;
  aboutTooLong?: Conversation["aboutTooLong"];
  skills?: ReceiptSkills;
  mcp?: ReceiptMcp;
}): Receipt {
  const ranOn = ranOnFor(input.provider, input.model);
  return {
    id: input.id,
    provider: input.provider,
    ...(input.provider === "openrouter" ? { via: "openrouter" as const } : {}),
    model: input.model,
    ...(input.threadId === undefined ? {} : { threadId: input.threadId }),
    ...(ranOn === undefined ? {} : { ranOn }),
    startedAt: input.startedAt,
    request: input.request,
    response: {},
    ...(input.prefix === undefined ? {} : { prefix: { ...input.prefix, tools: [...input.prefix.tools] } }),
    ...(input.images === undefined || input.images.length === 0 ? {} : { images: input.images }),
    ...(input.files === undefined || input.files.length === 0 ? {} : { files: input.files }),
    ...(input.steps === undefined || input.steps.length === 0 ? {} : { steps: input.steps }),
    ...(input.time === undefined ? {} : { time: input.time }),
    ...(input.aboutTooLong === undefined ? {} : { aboutTooLong: { ...input.aboutTooLong } }),
    ...(input.skills === undefined ? {} : { skills: { ...input.skills } }),
    ...(input.mcp === undefined
      ? {}
      : {
          mcp: {
            ...input.mcp,
            sent: input.mcp.sent.map((server) => ({
              name: server.name,
              tools: [...server.tools],
              ...(server.host === undefined ? {} : { host: server.host }),
            })),
          },
        }),
  };
}

function withUsage(receipt: Receipt, patch: Partial<ReceiptUsage>): ReceiptUsage | undefined {
  const defined = Object.fromEntries(
    Object.entries(patch).filter(([, value]) => value !== undefined),
  ) as Partial<ReceiptUsage>;
  if (Object.keys(defined).length === 0) return receipt.usage;
  const base =
    receipt.usage ??
    (defined.inputTokens === undefined ? undefined : { inputTokens: defined.inputTokens });
  if (base === undefined) return receipt.usage;
  return { ...base, ...defined };
}

export function applyEvent(receipt: Receipt, event: StreamEvent): Receipt {
  switch (event.type) {
    case "start": {
      const usage = withUsage(receipt, {
        inputTokens: event.inputTokens,
        cacheReadTokens: event.cacheReadTokens,
        cacheWriteTokens: event.cacheWriteTokens,
        webSearchRequests: event.webSearchRequests,
      });
      return {
        ...receipt,
        ...(usage === undefined ? {} : { usage }),
        ...(event.model === undefined ? {} : { answeredModel: event.model }),
        ...(event.provider === undefined ? {} : { servedBy: event.provider }),
      };
    }
    case "usage": {
      const usage = withUsage(receipt, {
        inputTokens: event.inputTokens,
        outputTokens: event.outputTokens,
        cacheReadTokens: event.cacheReadTokens,
        cacheMissTokens: event.cacheMissTokens,
        cacheWriteTokens: event.cacheWriteTokens,
        reasoningTokens: event.reasoningTokens,
        webSearchRequests: event.webSearchRequests,
        ...(event.costUsd === undefined ? {} : { costUsd: event.costUsd }),
      });
      return usage === undefined ? { ...receipt } : { ...receipt, usage };
    }
    case "reasoning": {
      return {
        ...receipt,
        reasoning: `${receipt.reasoning ?? ""}${event.text}`,
      };
    }
    case "stop": {
      const response = {
        ...receipt.response,
        stopReason: event.stopReason,
        ...(event.toolCallDropped === true ? { toolCallDropped: true } : {}),
      };
      // No earlier usage means the token count was never reported; never invent one.
      if (!receipt.usage) return { ...receipt, response };
      const usage = {
        ...receipt.usage,
        ...(event.outputTokens === undefined ? {} : { outputTokens: event.outputTokens }),
        ...(event.webSearchRequests === undefined
          ? {}
          : { webSearchRequests: event.webSearchRequests }),
      };
      return { ...receipt, response, usage };
    }
    case "error":
      return {
        ...receipt,
        response: {
          ...receipt.response,
          error: { kind: event.kind, message: event.message },
        },
      };
    default:
      return { ...receipt };
  }
}

export function finishReceipt(receipt: Receipt, finishedAt: string): Receipt {
  const finished = { ...receipt, finishedAt };

  if (finished.provider === "openrouter") {
    // OpenRouter's own number. Never estimate it locally.
    const costUsd = finished.usage?.costUsd;
    if (costUsd === undefined) return finished;
    return { ...finished, cost: { actualCents: costUsd * 100, priceFileDate: "openrouter" } };
  }

  if (finished.provider === "ollama" || finished.provider === "ollama-cloud") {
    const cost = costFor(finished);
    if (cost.kind === "free") {
      return { ...finished, cost: { actualCents: 0, priceFileDate: "this-mac" } };
    }
    if (cost.kind === "known") {
      return {
        ...finished,
        cost: { estimatedCents: cost.cents, priceFileDate: cost.priceFileDate },
        estimate: {
          priceDate: cost.priceFileDate,
          offPeak: offPeakApplied(finished.model, finished.startedAt),
        },
      };
    }
    // Unknown stays unset. Unknown is never zero.
    return finished;
  }

  const cost = costFor(finished);
  if (cost.kind === "free") return { ...finished, cost: { actualCents: 0, priceFileDate: "demo" } };
  if (cost.kind === "known") {
    return { ...finished, cost: { actualCents: cost.cents, priceFileDate: cost.priceFileDate } };
  }
  // Unknown stays unset. Unknown is never zero.
  return finished;
}

export function receiptCall(receipt: Receipt): ReceiptCall {
  return {
    request: receipt.request,
    response: receipt.response,
    ...(receipt.usage === undefined ? {} : { usage: receipt.usage }),
    ...(receipt.cost === undefined ? {} : { cost: receipt.cost }),
    ...(receipt.servedBy === undefined ? {} : { servedBy: receipt.servedBy }),
    startedAt: receipt.startedAt,
    finishedAt: receipt.finishedAt ?? receipt.startedAt,
  };
}

function totalUsage(calls: ReceiptCall[]): ReceiptUsage | undefined {
  if (calls.length === 0) return undefined;
  let inputTokens = 0;
  let outputKnown = true;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let cacheMissTokens = 0;
  let cacheWriteTokens = 0;
  let reasoningTokens = 0;
  let costUsdKnown = true;
  let costUsd = 0;
  let webSearchRequests = 0;
  let hasCacheRead = false;
  let hasCacheMiss = false;
  let hasCacheWrite = false;
  let hasReasoning = false;
  let hasCostUsd = false;
  let hasWebSearch = false;
  let included = 0;
  for (const call of calls) {
    const usage = call.usage;
    if (!usage || usage.inputTokens === undefined) {
      if (
        call.usage === undefined &&
        call.response.error !== undefined &&
        call.response.status !== undefined &&
        call.response.status >= 400
      ) {
        continue;
      }
      return undefined;
    }
    included += 1;
    inputTokens += usage.inputTokens;
    if (usage.outputTokens === undefined) outputKnown = false;
    else outputTokens += usage.outputTokens;
    if (usage.cacheReadTokens !== undefined) {
      cacheReadTokens += usage.cacheReadTokens;
      hasCacheRead = true;
    }
    if (usage.cacheMissTokens !== undefined) {
      cacheMissTokens += usage.cacheMissTokens;
      hasCacheMiss = true;
    }
    if (usage.cacheWriteTokens !== undefined) {
      cacheWriteTokens += usage.cacheWriteTokens;
      hasCacheWrite = true;
    }
    if (usage.reasoningTokens !== undefined) {
      reasoningTokens += usage.reasoningTokens;
      hasReasoning = true;
    }
    if (usage.costUsd === undefined) costUsdKnown = false;
    else {
      costUsd += usage.costUsd;
      hasCostUsd = true;
    }
    if (usage.webSearchRequests !== undefined) {
      webSearchRequests += usage.webSearchRequests;
      hasWebSearch = true;
    }
  }
  if (included === 0) return undefined;
  return {
    inputTokens,
    ...(outputKnown ? { outputTokens } : {}),
    ...(hasCacheRead ? { cacheReadTokens } : {}),
    ...(hasCacheMiss ? { cacheMissTokens } : {}),
    ...(hasCacheWrite ? { cacheWriteTokens } : {}),
    ...(hasReasoning ? { reasoningTokens } : {}),
    ...(hasWebSearch ? { webSearchRequests } : {}),
    ...(costUsdKnown && hasCostUsd ? { costUsd } : {}),
  };
}

function totalCost(calls: ReceiptCall[]): ReceiptCost | undefined {
  if (calls.length === 0) return undefined;
  if (calls.some((call) => call.cost === undefined)) return undefined;
  const costs = calls.map((call) => call.cost as ReceiptCost);
  const first = costs[0]!;
  if (costs.every((cost) => cost.actualCents !== undefined)) {
    return {
      actualCents: costs.reduce((sum, cost) => sum + (cost.actualCents ?? 0), 0),
      priceFileDate: first.priceFileDate,
    };
  }
  if (costs.every((cost) => cost.estimatedCents !== undefined)) {
    return {
      estimatedCents: costs.reduce((sum, cost) => sum + (cost.estimatedCents ?? 0), 0),
      priceFileDate: first.priceFileDate,
    };
  }
  return undefined;
}

/** Combine a base receipt with every call already recorded for one reply. */
export function combineReceiptCalls(
  base: Receipt,
  calls: ReceiptCall[],
  finishedAt?: string,
): Receipt {
  if (calls.length === 0) return base;
  const first = calls[0]!;
  const usage = totalUsage(calls);
  const cost = totalCost(calls);
  const {
    usage: _usage,
    cost: _cost,
    finishedAt: _finishedAt,
    calls: _calls,
    ...rest
  } = base;
  return {
    ...rest,
    request: first.request,
    response: base.response,
    ...(usage === undefined ? {} : { usage }),
    ...(cost === undefined ? {} : { cost }),
    finishedAt: finishedAt ?? calls[calls.length - 1]?.finishedAt ?? base.finishedAt,
    ...(calls.length > 1 ? { calls } : {}),
  };
}

function mergeImages(receipts: Receipt[]): ReceiptImage[] | undefined {
  const seen = new Set<string>();
  const out: ReceiptImage[] = [];
  for (const receipt of receipts) {
    for (const image of receipt.images ?? []) {
      const key = `${image.sha256}:${image.name}:${image.mediaType}:${image.bytes}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(image);
    }
  }
  return out.length === 0 ? undefined : out;
}

/** One receipt for a multi-call reply: first call as the top level, totals across all calls. */
export function mergeReceipts(receipts: Receipt[]): Receipt {
  if (receipts.length === 0) throw new Error("A reply needs at least one model call.");
  if (receipts.length === 1) return receipts[0]!;
  const first = receipts[0]!;
  const last = receipts[receipts.length - 1]!;
  const calls = receipts.flatMap((receipt) =>
    receipt.calls !== undefined && receipt.calls.length > 0
      ? receipt.calls
      : [receiptCall(receipt)],
  );
  const errorCall = receipts.find((receipt) => receipt.response.error !== undefined);
  const limitStopped =
    last.response.stopReason === "max_tokens" ||
    last.response.stopReason === "length" ||
    last.response.toolCallDropped === true;
  let response =
    errorCall === undefined || first.response.error !== undefined
      ? first.response
      : {
          ...first.response,
          error: errorCall.response.error,
          ...(errorCall.response.raw === undefined ? {} : { raw: errorCall.response.raw }),
          ...(errorCall.response.rawTruncated === true ? { rawTruncated: true } : {}),
        };
  if (limitStopped) {
    response = {
      ...response,
      stopReason: last.response.stopReason ?? response.stopReason,
      ...(last.response.toolCallDropped === true ? { toolCallDropped: true } : {}),
    };
  }
  const images = mergeImages(receipts);
  return combineReceiptCalls(
    { ...first, response, ...(images === undefined ? {} : { images }) },
    calls,
    last.finishedAt ?? first.finishedAt,
  );
}

/** How long the call took, from the receipt's own timestamps. */
export function durationText(receipt: Receipt): string | null {
  if (!receipt.finishedAt) return null;
  const milliseconds = Date.parse(receipt.finishedAt) - Date.parse(receipt.startedAt);
  if (!Number.isFinite(milliseconds) || milliseconds < 0) return null;
  return `${(milliseconds / 1000).toFixed(1)} s`;
}
