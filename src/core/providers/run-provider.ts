import { CONNECT_TIMEOUT_MS, STREAM_END_GRACE_MS } from "../config";
import { compactBody } from "../images";
import type { CompactionImage } from "../images";
import { applyEvent, createReceipt, finishReceipt } from "../receipt";
import { INCOMPLETE_MESSAGE } from "./line-stream";
import { callStepFor, upsertStep } from "../trajectory";
import { createRawCapture } from "./raw-capture";
import type {
  AboutTooLong,
  ProviderId,
  Receipt,
  ReceiptAbout,
  ReceiptFile,
  ReceiptImage,
  ReceiptMemory,
  ReceiptPrefix,
  ReceiptSkills,
  ReceiptMcp,
  ReceiptStep,
} from "../types";
import type { StreamEvent } from "./anthropic-stream";
import type { SendEvent, SendRequest } from "./send-events";

interface StreamParser {
  push(chunk: Uint8Array): StreamEvent[];
  end(): StreamEvent[];
}

/** What a provider's request builder returns: the exact request, or a refusal. */
export type BuildAttempt =
  | { ok: true; request: { url: string; headers: Record<string, string>; body: string } }
  | { ok: false; error: { kind: "invalid_request"; message: string } };

interface RunProviderInput {
  receiptId: string;
  sendId: string;
  provider: ProviderId;
  model: string;
  startedAt: string;
  idleTimeoutMs: number;
  now: () => string;
  images?: ReceiptImage[];
  files?: ReceiptFile[];
  memory?: ReceiptMemory;
  about?: ReceiptAbout;
  aboutTooLong?: AboutTooLong;
  skills?: ReceiptSkills;
  mcp?: ReceiptMcp;
  time?: string;
  prefix?: ReceiptPrefix;
  compactionImages?: CompactionImage[];
  /** Steps already recorded before this call (the input step on a single call). */
  initialSteps?: ReceiptStep[];
  /** 0-based position of this call in the reply. */
  callIndex?: number;
  /** Receives each step as it is recorded, including updates to the active call. */
  onStep?: (step: ReceiptStep) => void;
  send: (request: SendRequest, onEvent: (event: SendEvent) => void) => Promise<void>;
  build: () => BuildAttempt;
  parser: () => StreamParser;
  /** The provider's own error kind for a failed send. */
  failureFrom: (error: unknown) => { kind: string; message: string };
  /** The provider's own sentence and kind for a non-2xx answer. */
  httpError: (body: string, status: number | undefined) => { kind: string; message: string };
}

function isSuccess(status: number | undefined): boolean {
  return status !== undefined && status >= 200 && status < 300;
}

/**
 * The one send, receipt, cancel and error loop. A provider supplies only what
 * differs: its builder, its parser and its two error mappers.
 */
export async function* runProvider(
  input: RunProviderInput,
): AsyncGenerator<StreamEvent, Receipt, void> {
  const callIndex = input.callIndex ?? 0;
  const initialSteps = input.initialSteps ?? [];
  const callStart: ReceiptStep = {
    kind: "call",
    index: callIndex,
    startedAt: input.startedAt,
  };
  let receipt = createReceipt({
    id: input.receiptId,
    provider: input.provider,
    model: input.model,
    startedAt: input.startedAt,
    request: { url: "", headers: {}, body: "" },
    images: input.images,
    files: input.files,
    steps: [...initialSteps, callStart],
    ...(input.time === undefined ? {} : { time: input.time }),
    ...(input.aboutTooLong === undefined ? {} : { aboutTooLong: input.aboutTooLong }),
    ...(input.skills === undefined ? {} : { skills: input.skills }),
    ...(input.mcp === undefined ? {} : { mcp: input.mcp }),
  });
  for (const step of initialSteps) input.onStep?.(step);
  input.onStep?.(callStart);

  const raw = createRawCapture();
  let responseStarted = false;
  const finishWithCallStep = (current: Receipt, finishedAt: string): Receipt => {
    const withRaw: Receipt =
      current.response.error !== undefined && responseStarted
        ? {
            ...current,
            response: {
              ...current.response,
              raw: raw.text(),
              ...(raw.truncated ? { rawTruncated: true } : {}),
            },
          }
        : current;
    const finished = finishReceipt(withRaw, finishedAt);
    const step = callStepFor(finished, callIndex, finished.startedAt, finishedAt);
    input.onStep?.(step);
    return { ...finished, steps: upsertStep(finished.steps ?? [], step) };
  };

  const built = input.build();
  if (!built.ok) {
    const error: StreamEvent = { type: "error", ...built.error };
    yield error;
    return finishWithCallStep(applyEvent(receipt, error), input.now());
  }

  const request: SendRequest = {
    sendId: input.sendId,
    provider: input.provider,
    url: built.request.url,
    headers: Object.entries(built.request.headers),
    body: built.request.body,
    connectTimeoutMs: CONNECT_TIMEOUT_MS,
    idleTimeoutMs: input.idleTimeoutMs,
  };

  const parser = input.parser();
  const bodyDecoder = new TextDecoder("utf-8");
  const queued: SendEvent[] = [];
  let wake: (() => void) | null = null;
  let sendFailure: { kind: string; message: string } | undefined;
  let timedOut = false;
  let graceTimer: ReturnType<typeof setTimeout> | undefined;
  let finished = false;
  let status: number | undefined;
  let errorBody = "";

  const notify = () => {
    const resume = wake;
    wake = null;
    resume?.();
  };

  const clearGrace = () => {
    if (graceTimer !== undefined) {
      clearTimeout(graceTimer);
      graceTimer = undefined;
    }
  };

  const startGrace = () => {
    if (finished || graceTimer !== undefined) return;
    graceTimer = setTimeout(() => {
      graceTimer = undefined;
      timedOut = true;
      notify();
    }, STREAM_END_GRACE_MS);
  };

  const httpFailure = () => {
    const { kind, message } = input.httpError(errorBody + bodyDecoder.decode(), status);
    return { type: "error", kind, message } as StreamEvent;
  };

  try {
    void input
      .send(request, (event) => {
        queued.push(event);
        notify();
      })
      .then(() => {
        // The invoke reply and Channel messages travel separately; only the channel ends the stream.
        startGrace();
        notify();
      })
      .catch((error: unknown) => {
        sendFailure = input.failureFrom(error);
        notify();
      });
  } catch (error: unknown) {
    // A synchronous throw from send must still end the reply with an error event.
    sendFailure = input.failureFrom(error);
  }

  let terminal = false;
  try {
    while (!terminal) {
      if (queued.length === 0) {
        if (sendFailure) {
          terminal = true;
          const failure: StreamEvent = {
            type: "error",
            kind: sendFailure.kind,
            message: sendFailure.message,
          };
          receipt = applyEvent(receipt, failure);
          yield failure;
          break;
        }
        if (timedOut) {
          terminal = true;
          const failure: StreamEvent = {
            type: "error",
            kind: "incomplete",
            message: INCOMPLETE_MESSAGE,
          };
          receipt = applyEvent(receipt, failure);
          yield failure;
          break;
        }
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
        continue;
      }

      const event = queued.shift();
      if (!event) continue;

      switch (event.type) {
        case "request":
          receipt = {
            ...receipt,
            ...(input.memory === undefined ? {} : { memory: { ...input.memory } }),
            ...(input.about === undefined ? {} : { about: { ...input.about } }),
            ...(input.prefix === undefined
              ? {}
              : { prefix: { ...input.prefix, tools: [...input.prefix.tools] } }),
            request: {
              url: event.url,
              headers: Object.fromEntries(event.headers),
              body: compactBody(event.body, input.compactionImages ?? []),
            },
          };
          break;

        case "head":
          status = event.status;
          responseStarted = true;
          receipt = {
            ...receipt,
            response: {
              ...receipt.response,
              status: event.status,
              ...(event.requestId === null ? {} : { requestId: event.requestId }),
            },
          };
          break;

        case "chunk":
          raw.push(event.bytes);
          if (isSuccess(status)) {
            for (const parsed of parser.push(event.bytes)) {
              receipt = applyEvent(receipt, parsed);
              yield parsed;
            }
          } else {
            errorBody += bodyDecoder.decode(event.bytes, { stream: true });
          }
          break;

        case "end":
          terminal = true;
          clearGrace();
          if (isSuccess(status)) {
            for (const parsed of parser.end()) {
              receipt = applyEvent(receipt, parsed);
              yield parsed;
            }
          } else {
            const failure = httpFailure();
            receipt = applyEvent(receipt, failure);
            yield failure;
          }
          break;

        case "error": {
          terminal = true;
          clearGrace();
          const failure: StreamEvent = {
            type: "error",
            kind: input.failureFrom(event.error).kind,
            message: event.error.message,
          };
          receipt = applyEvent(receipt, failure);
          yield failure;
          break;
        }
      }
    }
  } finally {
    finished = true;
    clearGrace();
  }

  return finishWithCallStep(receipt, input.now());
}
