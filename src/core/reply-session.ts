import { receiptFilesFor } from "./attachments";
import {
  compactBody,
  compactionImagesFor,
  receiptImagesFor,
} from "./images";
import { compactDemoRequest } from "./providers/demo";
import type { StreamEvent } from "./providers/anthropic-stream";
import { createRawCapture } from "./providers/raw-capture";
import type {
  SendEvent,
  SendRequest,
} from "./providers/send-events";
import { receiptTimeFromMessages } from "./now";
import { prefixForConversation } from "./prefix";
import {
  applyEvent,
  combineReceiptCalls,
  createReceipt,
  finishReceipt,
  receiptCall,
} from "./receipt";
import { runReply } from "./run-reply";
import type { ReplyDeps } from "./run-reply";
import { errorText } from "./errors";
import {
  inputStepFor,
  upsertStep,
} from "./trajectory";
import type {
  Conversation,
  Receipt,
  ReceiptCall,
} from "./types";

export interface ReplyStats {
  /** The bytes of the request Rust reported sending, or null before it reports. */
  requestBytes: number | null;
  /** Time from Rust's `Request` event to its `Head` event, or null. */
  headMs: number | null;
}

export interface ReplySession {
  next(): Promise<IteratorResult<StreamEvent, Receipt>>;
  sendId(): string | null;
  stats(): ReplyStats;
  stop(finishedAt: string): Receipt;
  fail(error: unknown, finishedAt: string): Receipt;
}

/**
 * Wraps one reply: owns the live receipt, follows the same events the UI sees,
 * and turns a stop or a crash into the receipt for that reply.
 */
export function createReplySession(
  conversation: Conversation,
  deps: ReplyDeps,
  onStats?: (stats: ReplyStats) => void,
): ReplySession {
  const model = conversation.model;
  const compaction = compactionImagesFor(conversation.messages);
  const startedAt = deps.now();
  const time = receiptTimeFromMessages(conversation.messages);
  let live = createReceipt({
    id: deps.newId(),
    provider: model.provider,
    model: model.id,
    ...(conversation.threadId === undefined ? {} : { threadId: conversation.threadId }),
    startedAt,
    request:
      model.provider === "demo"
        ? compactDemoRequest(conversation)
        : { url: "", headers: {}, body: "" },
    images: receiptImagesFor(conversation.messages),
    files: receiptFilesFor(conversation.messages, model.provider),
    steps: [inputStepFor(conversation, startedAt)],
    ...(time === undefined ? {} : { time }),
    ...(conversation.aboutTooLong === undefined
      ? {}
      : { aboutTooLong: conversation.aboutTooLong }),
    ...(conversation.skills === undefined
      ? {}
      : {
          skills: {
            listed: conversation.skills.listed,
            cloud: conversation.skills.cloud,
            text: conversation.skills.text,
          },
        }),
    ...(conversation.mcp === undefined || conversation.helper === true
      ? {}
      : {
          mcp: {
            count: conversation.mcp.count,
            servers: conversation.mcp.servers.length,
            tokens: conversation.mcp.tokens,
            sent: conversation.mcp.servers.map((server) => ({
              name: server.name,
              tools: [...server.tools],
              ...(server.host === undefined ? {} : { host: server.host }),
            })),
          },
        }),
  });
  const toolsSent = conversation.tools?.files === true && deps.tools !== undefined;
  const prefix = prefixForConversation(conversation, toolsSent);
  let currentSendId: string | null = null;
  let requestBytes: number | null = null;
  let requestAtMs: number | null = null;
  let headMs: number | null = null;
  let cancelled = false;
  const cancelListeners = new Set<() => void>();
  const markCancelled = (): void => {
    if (cancelled) return;
    cancelled = true;
    for (const listener of [...cancelListeners]) listener();
  };
  let currentCallActive = false;
  const completedCalls: ReceiptCall[] = [];
  const raw = createRawCapture();
  let responseStarted = false;

  function attachRaw(receipt: Receipt): Receipt {
    if (receipt.response.error === undefined || !responseStarted) return receipt;
    return {
      ...receipt,
      response: {
        ...receipt.response,
        raw: raw.text(),
        ...(raw.truncated ? { rawTruncated: true } : {}),
      },
    };
  }

  const generator = runReply(conversation, {
    ...deps,
    isCancelled: () => cancelled || deps.isCancelled?.() === true,
    subscribeCancel: (listener) => {
      if (cancelled) {
        listener();
        return () => {};
      }
      cancelListeners.add(listener);
      return () => {
        cancelListeners.delete(listener);
      };
    },
    onStep: (step) => {
      live = { ...live, steps: upsertStep(live.steps ?? [], step) };
      deps.onStep?.(step);
    },
    send: (request: SendRequest, onEvent: (event: SendEvent) => void) => {
      currentSendId = request.sendId;
      return deps.send(request, (event) => {
        if (event.type === "request") {
          if (!currentCallActive) {
            const { usage: _usage, cost: _cost, ...clean } = live;
            live = {
              ...clean,
              ...(completedCalls.length === 0 ? {} : { startedAt: deps.now() }),
              request: { url: "", headers: {}, body: "" },
              response: {},
            };
            currentCallActive = true;
            raw.reset();
            responseStarted = false;
          }
          live = {
            ...live,
            ...(conversation.memory === undefined
              ? {}
              : { memory: { ...conversation.memory } }),
            ...(conversation.about === undefined
              ? {}
              : { about: { ...conversation.about } }),
            ...(conversation.skills === undefined
              ? {}
              : {
                  skills: {
                    listed: conversation.skills.listed,
                    cloud: conversation.skills.cloud,
                    text: conversation.skills.text,
                  },
                }),
            prefix: { ...prefix, tools: [...prefix.tools] },
            request: {
              url: event.url,
              headers: Object.fromEntries(event.headers),
              body: compactBody(event.body, compaction),
            },
          };
          requestBytes = new TextEncoder().encode(event.body).length;
          requestAtMs = Date.parse(deps.now());
          headMs = null;
          onStats?.({ requestBytes, headMs });
        }
        if (event.type === "head") {
          responseStarted = true;
          if (requestAtMs !== null) {
            const at = Date.parse(deps.now());
            headMs = Number.isNaN(at) ? null : Math.max(0, at - requestAtMs);
            onStats?.({ requestBytes, headMs });
          }
        }
        if (event.type === "chunk") raw.push(event.bytes);
        onEvent(event);
      });
    },
  });

  function combineStopped(
    finishedAt: string,
    error: { kind: string; message: string },
  ): Receipt {
    if (completedCalls.length === 0) {
      const failed = applyEvent(live, { type: "error", ...error });
      return finishReceipt(attachRaw(failed), finishedAt);
    }
    const calls = [...completedCalls];
    if (currentCallActive) {
      const current = finishReceipt(
        attachRaw(applyEvent(live, { type: "error", ...error })),
        finishedAt,
      );
      calls.push(receiptCall(current));
    }
    const firstCall = calls[0]!;
    const base: Receipt = {
      ...live,
      request: firstCall.request,
      response: { ...firstCall.response },
      finishedAt,
    };
    const combined = combineReceiptCalls(base, calls, finishedAt);
    return attachRaw({
      ...combined,
      response: { ...combined.response, error },
    });
  }

  function errorTextOf(error: unknown): string {
    return errorText(error, String(error));
  }

  return {
    async next() {
      const result = await generator.next();
      if (!result.done) {
        if (result.value.type === "call_done") {
          completedCalls.push(result.value.call);
          currentCallActive = false;
          raw.reset();
          responseStarted = false;
        }
        live = applyEvent(live, result.value);
        if (result.value.type === "error") live = attachRaw(live);
        return result;
      }
      const receipt =
        conversation.threadId !== undefined && result.value.threadId === undefined
          ? { ...result.value, threadId: conversation.threadId }
          : result.value;
      live = receipt;
      return { done: true, value: receipt };
    },
    sendId: () => currentSendId,
    stats: () => ({ requestBytes, headMs }),
    stop: (finishedAt) => {
      markCancelled();
      return combineStopped(finishedAt, { kind: "cancelled", message: "Stopped." });
    },
    fail: (error, finishedAt) => {
      markCancelled();
      return combineStopped(finishedAt, { kind: "internal", message: errorTextOf(error) });
    },
  };
}

