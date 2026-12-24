import { DEFAULT_MAX_TOKENS, DEMO_CHUNK_DELAY_MS, DEMO_MODEL, DEMO_URL } from "../config";
import { receiptFilesFor } from "../attachments";
import { compactionImagesFor, compactBody, receiptImagesFor } from "../images";
import { prefixForConversation } from "../prefix";
import { applyEvent, createReceipt, finishReceipt } from "../receipt";
import { callStepFor, inputStepFor, upsertStep } from "../trajectory";
import type { Conversation, Receipt, ReceiptRequest, ReceiptStep } from "../types";
import { countWords } from "../words";
import { anthropicContent, conversationError, providerHistory } from "./anthropic";
import { messagesForModel } from "../summary";
import type { StreamEvent } from "./anthropic-stream";

interface DemoInput {
  conversation: Conversation;
  ids: { receiptId: string; messageId: string };
  now: () => string;
  sleep: (ms: number) => Promise<void>;
  onStep?: (step: ReceiptStep) => void;
}

const REPLIES = [
  "Here is the short version: pick the smallest step you can check, do it, and keep the result. Most confusion comes from skipping a step, so when something feels off, walk the chain again from the start and the gap usually shows itself.",
  "That depends on what you already know, but the safe answer is to begin with the concrete case. Write down one example, trace what happens to it, and only then reach for the general rule. Examples are cheaper than theories.",
  "A good habit here is to write the question down before answering it. The act of writing usually exposes the part you are unsure about, and that part is the real work. Everything after it is cleanup.",
  "I would break it into three parts: what you have, what you want, and the step between them. Name all three plainly. If one of them is fuzzy, stop there and make it precise before moving on.",
];

function hash(text: string): number {
  let value = 0;
  for (const character of text) {
    value = (value * 31 + (character.codePointAt(0) ?? 0)) % 2147483647;
  }
  return value;
}

export function replyFor(text: string): string {
  // Collapse whitespace so the streamed chunks and the counted reply match.
  const excerpt = Array.from(text).slice(0, 40).join("").replace(/\s+/g, " ");
  const reply = REPLIES[hash(text) % REPLIES.length] ?? REPLIES[0] ?? "";
  return `You asked "${excerpt}". ${reply}`;
}

function chunksOf(text: string): string[] {
  const words = text.split(/\s+/).filter((word) => word.length > 0);
  const chunks: string[] = [];
  for (let start = 0; start < words.length; start += 3) {
    chunks.push(words.slice(start, start + 3).join(" "));
  }
  return chunks;
}

function withDemoCost(receipt: Receipt): Receipt {
  return {
    ...receipt,
    cost: { estimatedCents: 0, actualCents: 0, priceFileDate: "demo" },
  };
}

/** The demo request, so a stopped reply can still show what it would have sent. */
export function demoRequest(conversation: Conversation): ReceiptRequest {
  const body = JSON.stringify({
    model: DEMO_MODEL,
    max_tokens: DEFAULT_MAX_TOKENS,
    stream: true,
    messages: providerHistory(messagesForModel(conversation)).map((message) => ({
      role: message.role,
      content: anthropicContent(message),
    })),
  });
  return { url: DEMO_URL, headers: {}, body };
}

/** The stored receipt request for a demo call: images compacted to markers. */
export function compactDemoRequest(conversation: Conversation): ReceiptRequest {
  const request = demoRequest(conversation);
  const images = compactionImagesFor(conversation.messages);
  if (images.length === 0) return request;
  return { ...request, body: compactBody(request.body, images) };
}

export async function* runDemo(input: DemoInput): AsyncGenerator<StreamEvent, Receipt, void> {
  const { conversation, ids, now, sleep } = input;

  const request = compactDemoRequest(conversation);
  const startedAt = now();
  const inputStep = inputStepFor(conversation, startedAt);
  const callStart: ReceiptStep = { kind: "call", index: 0, startedAt };
  input.onStep?.(inputStep);
  input.onStep?.(callStart);

  let receipt = createReceipt({
    id: ids.receiptId,
    provider: "demo",
    model: DEMO_MODEL,
    startedAt,
    request,
    prefix: prefixForConversation(conversation, false),
    images: receiptImagesFor(conversation.messages),
    files: receiptFilesFor(conversation.messages, "demo"),
    steps: [inputStep, callStart],
  });

  const finishWithCallStep = (current: Receipt, finishedAt: string): Receipt => {
    const finished = finishReceipt(current, finishedAt);
    const step = callStepFor(finished, 0, finished.startedAt, finishedAt);
    input.onStep?.(step);
    return withDemoCost({
      ...finished,
      steps: upsertStep(finished.steps ?? [], step),
    });
  };

  const shapeError = conversationError(providerHistory(messagesForModel(conversation)), "demo");
  if (shapeError) {
    const error: StreamEvent = { type: "error", kind: "invalid_request", message: shapeError };
    yield error;
    return finishWithCallStep(applyEvent(receipt, error), now());
  }

  const lastUser =
    [...conversation.messages].reverse().find((message) => message.role === "user");
  const lastUserText = lastUser?.text ?? "";
  const imageCount = lastUser?.images?.length ?? 0;

  const start: StreamEvent = {
    type: "start",
    messageId: ids.messageId,
    inputTokens: conversation.messages.reduce((sum, message) => sum + countWords(message.text), 0),
  };
  yield start;
  receipt = applyEvent(receipt, start);

  const reply =
    imageCount > 0
      ? `I see ${imageCount} ${imageCount === 1 ? "image" : "images"}.`
      : replyFor(lastUserText);
  const chunks = chunksOf(reply);
  for (let index = 0; index < chunks.length; index++) {
    if (index > 0) await sleep(DEMO_CHUNK_DELAY_MS);
    // Chunks carry the space between words so a reader can join them directly.
    const separator = index === chunks.length - 1 ? "" : " ";
    const text: StreamEvent = { type: "text", text: (chunks[index] ?? "") + separator };
    yield text;
    receipt = applyEvent(receipt, text);
  }

  const stop: StreamEvent = {
    type: "stop",
    stopReason: "end_turn",
    outputTokens: countWords(reply),
  };
  yield stop;
  receipt = applyEvent(receipt, stop);

  const done: StreamEvent = { type: "done" };
  yield done;
  receipt = applyEvent(receipt, done);

  return finishWithCallStep(receipt, now());
}
