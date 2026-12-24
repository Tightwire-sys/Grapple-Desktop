import type { ReplyDeps } from "../../core/run-reply";
import type { SendRequest } from "../../core/providers/send-events";
import type { ModelRef } from "../../core/types";

/** An Anthropic model a test can start a new chat on. */
export const TEST_MODEL: ModelRef = { provider: "anthropic", id: "claude-opus-5-5" };

/** The text the shared fake Anthropic stream sends when a test does not supply one. */
export const TEST_REPLY =
  "Here is a streamed test reply with enough words to grow the thread and fill the screen with calm text.";

export const TEST_LAST_MODEL = JSON.stringify({ provider: "anthropic", id: "claude-opus-5-5" });

const encoder = new TextEncoder();

function chunksOf(text: string): string[] {
  const words = text.split(/\s+/).filter((word) => word.length > 0);
  const chunks: string[] = [];
  for (let start = 0; start < words.length; start += 3) {
    chunks.push(words.slice(start, start + 3).join(" "));
  }
  return chunks;
}

function event(name: string, data: unknown): string {
  return `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
}

/**
 * A fake Anthropic stream that behaves like the old demo provider for tests:
 * the first chunk arrives at once, and each later chunk waits on `sleep`
 * before it is sent.
 */
export function streamingAnthropicSend(options: {
  reply?: string;
  sleep?: (ms: number) => Promise<void>;
} = {}): { send: ReplyDeps["send"]; bodies: string[]; requests: SendRequest[] } {
  const reply = options.reply ?? TEST_REPLY;
  const sleep = options.sleep ?? (async () => {});
  const bodies: string[] = [];
  const requests: SendRequest[] = [];
  const send: ReplyDeps["send"] = async (request, onEvent) => {
    bodies.push(request.body);
    requests.push(request);
    onEvent({ type: "request", url: request.url, headers: [], body: request.body });
    onEvent({ type: "head", status: 200, requestId: `req_TEST_${requests.length}` });
    const chunks = chunksOf(reply);
    const opening =
      event("message_start", {
        type: "message_start",
        message: { id: `msg_TEST_${requests.length}`, usage: { input_tokens: 10 } },
      }) +
      event("content_block_start", {
        type: "content_block_start",
        index: 0,
        content_block: { type: "text", text: "" },
      });
    onEvent({ type: "chunk", bytes: encoder.encode(opening) });
    for (let index = 0; index < chunks.length; index += 1) {
      if (index > 0) await sleep(0);
      const separator = index === chunks.length - 1 ? "" : " ";
      onEvent({
        type: "chunk",
        bytes: encoder.encode(
          event("content_block_delta", {
            type: "content_block_delta",
            index: 0,
            delta: { type: "text_delta", text: (chunks[index] ?? "") + separator },
          }),
        ),
      });
    }
    onEvent({
      type: "chunk",
      bytes: encoder.encode(
        event("content_block_stop", { type: "content_block_stop", index: 0 }) +
          event("message_delta", {
            type: "message_delta",
            delta: { stop_reason: "end_turn" },
            usage: { output_tokens: chunks.length },
          }) +
          event("message_stop", { type: "message_stop" }),
      ),
    });
    onEvent({ type: "end" });
  };
  return { send, bodies, requests };
}

