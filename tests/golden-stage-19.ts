import { readFileSync } from "node:fs";
import { chatFromConversation, serializeChat } from "../src/core/chat-file";
import type { SendEvent, SendRequest } from "../src/core/providers/send-events";
import { runReply } from "../src/core/run-reply";
import type { Message, ModelRef, Receipt } from "../src/core/types";

/** One two-turn chat per provider, run through fake sends on the recorded fixtures. */

const NOW = "2026-12-02T10:00:00.000Z";
const encoder = new TextEncoder();

export interface GoldenCase {
  name: string;
  model: ModelRef;
  /** The recorded stream this provider's fake send replays, or null for the demo. */
  fixture: string | null;
}

export const GOLDEN_CASES: GoldenCase[] = [
  { name: "demo", model: { provider: "demo", id: "grapple-demo" }, fixture: null },
  { name: "anthropic", model: { provider: "anthropic", id: "claude-opus-5-5" }, fixture: "anthropic/stream-text.sse" },
  {
    name: "openrouter",
    model: { provider: "openrouter", id: "deepseek/deepseek-v4" },
    fixture: "openrouter/stream-text.sse",
  },
  { name: "ollama", model: { provider: "ollama", id: "llama3.3:70b" }, fixture: "ollama/stream-text.ndjson" },
  {
    name: "ollama-cloud",
    model: { provider: "ollama-cloud", id: "gpt-oss:120b" },
    fixture: "ollama/stream-cloud.ndjson",
  },
];

export interface Golden {
  /** The exact request bodies, one per turn. */
  requests: string[];
  receipts: Receipt[];
  /** The saved chat file, byte for byte. */
  chat: string;
}

function fixture(name: string): string {
  return readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
}

async function drain(
  generator: AsyncGenerator<unknown, Receipt, void>,
): Promise<{ text: string; receipt: Receipt }> {
  let text = "";
  for (;;) {
    const next = await generator.next();
    if (next.done) return { text, receipt: next.value };
    const event = next.value as { type: string; text?: string };
    if (event.type === "text" && typeof event.text === "string") text += event.text;
  }
}

function withoutSteps(receipt: Receipt): Receipt {
  const { steps: _steps, ...rest } = receipt;
  return rest;
}

export async function runGolden(spec: GoldenCase): Promise<Golden> {
  let counter = 0;
  const requests: string[] = [];
  const receipts: Receipt[] = [];
  let turn = 0;

  const send = async (
    request: SendRequest,
    onEvent: (event: SendEvent) => void,
  ): Promise<void> => {
    requests.push(request.body);
    turn += 1;
    const events: SendEvent[] = [
      { type: "request", url: request.url, headers: request.headers, body: request.body },
      { type: "head", status: 200, requestId: `req_GOLDEN_${turn}` },
    ];
    if (spec.fixture !== null) {
      events.push({ type: "chunk", bytes: encoder.encode(fixture(spec.fixture)) });
    }
    events.push({ type: "end" });
    for (const event of events) onEvent(event);
  };

  const deps = {
    now: () => NOW,
    sleep: async () => {},
    newId: () => {
      counter += 1;
      return `id-${counter}`;
    },
    send,
  };

  const messages: Message[] = [];
  for (const text of ["First question", "Second question"]) {
    const user: Message = {
      id: `user-${messages.length + 1}`,
      role: "user",
      text,
      createdAt: NOW,
    };
    const { text: reply, receipt } = await drain(
      runReply(
        { id: "chat-1", title: "Golden chat", model: spec.model, messages: [...messages, user] },
        deps,
      ),
    );
    const cleanReceipt = withoutSteps(receipt);
    messages.push(user);
    messages.push({
      id: `assistant-${messages.length + 1}`,
      role: "assistant",
      text: reply,
      createdAt: NOW,
      receiptId: cleanReceipt.id,
    });
    receipts.push(cleanReceipt);
  }

  const serialized = serializeChat(
    chatFromConversation({
      id: "chat-1",
      title: "Golden chat",
      createdAt: NOW,
      updatedAt: NOW,
      model: spec.model,
      messages,
      receipts: Object.fromEntries(receipts.map((receipt) => [receipt.id, receipt])),
    }),
  );
  if (!serialized.ok) throw new Error(serialized.error.message);

  return { requests, receipts, chat: serialized.text };
}

/** The fixture text exactly as it is on disk. */
export function goldenText(golden: Golden): string {
  return JSON.stringify(golden, null, 2) + "\n";
}
