import { describe, expect, it } from "vitest";
import { DEMO_CHUNK_DELAY_MS, DEMO_MODEL, DEMO_URL } from "../config";
import type { Conversation, Message, Receipt } from "../types";
import { runDemo, replyFor } from "./demo";
import type { StreamEvent } from "./anthropic-stream";

function message(role: Message["role"], text: string, n: number): Message {
  return { id: `m${n}`, role, text, createdAt: "2026-12-01T00:00:00.000Z" };
}

function user(text: string, n = 1): Message {
  return message("user", text, n);
}

function assistant(text: string, n = 1): Message {
  return message("assistant", text, n);
}

function conversation(messages: Message[]): Conversation {
  return { id: "c1", title: "Test", model: { provider: "demo", id: DEMO_MODEL }, messages };
}

const NOW = "2026-12-01T10:00:00.000Z";

interface DrainResult {
  events: StreamEvent[];
  receipt: Receipt;
}

async function drain(
  messages: Message[],
  sleep: (ms: number) => Promise<void> = async () => {},
): Promise<DrainResult> {
  const generator = runDemo({
    conversation: conversation(messages),
    ids: { receiptId: "receipt-demo", messageId: "message-demo" },
    now: () => NOW,
    sleep,
  });
  const events: StreamEvent[] = [];
  let step = await generator.next();
  while (!step.done) {
    events.push(step.value);
    step = await generator.next();
  }
  return { events, receipt: step.value };
}

function words(text: string): number {
  return text.split(/\s+/).filter((word) => word.length > 0).length;
}

function textEvents(events: StreamEvent[]): string[] {
  return events.flatMap((event) => (event.type === "text" ? [event.text] : []));
}

describe("runDemo", () => {
  const prompt = "How do I start with Grapple?";

  it("gives the same events and receipt every time", async () => {
    const first = await drain([user(prompt)]);
    const second = await drain([user(prompt)]);
    expect(second.events).toEqual(first.events);
    expect(second.receipt).toEqual(first.receipt);
  });

  it("sleeps DEMO_CHUNK_DELAY_MS between text chunks", async () => {
    const sleeps: number[] = [];
    const { events } = await drain([user(prompt)], async (ms) => {
      sleeps.push(ms);
    });
    const chunks = textEvents(events);
    expect(chunks.length).toBeGreaterThan(1);
    expect(sleeps).toEqual(Array(chunks.length - 1).fill(DEMO_CHUNK_DELAY_MS));
  });

  it("streams 1 to 3 words per text event", async () => {
    const { events } = await drain([user(prompt)]);
    for (const chunk of textEvents(events)) {
      expect(words(chunk)).toBeGreaterThanOrEqual(1);
      expect(words(chunk)).toBeLessThanOrEqual(3);
    }
  });

  it("streams one reply that quotes the first 40 characters of the prompt", async () => {
    const longPrompt = "What is the difference between a receipt and a log file in Grapple?";
    const { events } = await drain([user(longPrompt)]);
    const joined = textEvents(events).join("");
    expect(joined.startsWith(`You asked "${longPrompt.slice(0, 40)}"`)).toBe(true);
  });

  it("collapses whitespace in the quoted excerpt and counts the streamed reply", async () => {
    const messyPrompt = "First line\nsecond  line with a few more words to pass forty";
    const { events } = await drain([user(messyPrompt)]);
    const joined = textEvents(events).join("");
    const reply = replyFor(messyPrompt);
    expect(joined).toBe(reply);
    expect(joined).not.toContain("\n");
    expect(joined).not.toContain("  ");
    const stop = events.find((event) => event.type === "stop");
    if (stop?.type !== "stop") throw new Error("expected a stop event");
    expect(stop.outputTokens).toBe(words(reply));
  });

  it("starts, stops at end_turn and finishes with done", async () => {
    const { events } = await drain([user(prompt)]);
    expect(events[0]).toEqual({
      type: "start",
      messageId: "message-demo",
      inputTokens: words(prompt),
    });
    expect(events).toContainEqual({
      type: "stop",
      stopReason: "end_turn",
      outputTokens: words(textEvents(events).join("")),
    });
    expect(events[events.length - 1]).toEqual({ type: "done" });
  });

  it("returns a demo receipt with the demo body and zero cost", async () => {
    const { events, receipt } = await drain([user(prompt), assistant("Hello."), user("More.")]);
    expect(receipt.provider).toBe("demo");
    expect(receipt.model).toBe(DEMO_MODEL);
    expect(receipt.id).toBe("receipt-demo");
    expect(receipt.startedAt).toBe(NOW);
    expect(receipt.finishedAt).toBe(NOW);
    expect(receipt.request.url).toBe(DEMO_URL);
    expect(receipt.request.headers).toEqual({});
    expect(Object.keys(JSON.parse(receipt.request.body))).toEqual([
      "model",
      "max_tokens",
      "stream",
      "messages",
    ]);
    expect(receipt.usage).toEqual({
      inputTokens: words(prompt) + words("Hello.") + words("More."),
      outputTokens: words(textEvents(events).join("")),
    });
    expect(receipt.cost).toEqual({ estimatedCents: 0, actualCents: 0, priceFileDate: "demo" });
  });

  it("rejects a conversation that ends in an assistant message", async () => {
    const { events, receipt } = await drain([user(prompt), assistant("Hello.")]);
    expect(events).toEqual([
      { type: "error", kind: "invalid_request", message: expect.any(String) },
    ]);
    expect(receipt.response.error?.kind).toBe("invalid_request");
    expect(receipt.provider).toBe("demo");
  });

  it("rejects an empty conversation", async () => {
    const { events, receipt } = await drain([]);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "error", kind: "invalid_request" });
    expect(receipt.response.error?.kind).toBe("invalid_request");
  });
});
