import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { base64ToBytes, bytesToBase64, expandBody, imageRefOf } from "./images";
import type { SendEvent, SendRequest } from "./providers/send-events";
import { runReply } from "./run-reply";
import type { ReplyDeps } from "./run-reply";
import type { Conversation, LoadedImage, Receipt } from "./types";

const NOW = "2026-12-02T10:00:00.000Z";
const encoder = new TextEncoder();

function fixture(name: string): string {
  return readFileSync(new URL(`../../tests/fixtures/${name}`, import.meta.url), "utf8");
}

function storedBytes(): Uint8Array {
  const bytes = new Uint8Array(257);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  for (let i = 8; i < bytes.length; i += 1) bytes[i] = (i * 29) % 256;
  return bytes;
}

function imageRef(bytes: Uint8Array): LoadedImage {
  // The store is content-addressed; these bytes stand in for one stored image.
  const base64 = Buffer.from(bytes).toString("base64");
  return {
    sha256: "9f".repeat(32),
    ext: "png",
    mediaType: "image/png",
    bytes: bytes.length,
    name: "shot.png",
    width: 640,
    height: 480,
    base64,
  };
}

async function drain(
  generator: AsyncGenerator<unknown, Receipt, void>,
): Promise<{ events: unknown[]; receipt: Receipt }> {
  const events: unknown[] = [];
  for (;;) {
    const next = await generator.next();
    if (next.done) return { events, receipt: next.value };
    events.push(next.value);
  }
}

const CASES: Array<{
  name: string;
  provider: Conversation["model"]["provider"];
  id: string;
  fixture: string | null;
  url: string;
}> = [
  {
    name: "Claude",
    provider: "anthropic",
    id: "claude-opus-5-5",
    fixture: "anthropic/stream-text.sse",
    url: "https://api.anthropic.com/v1/messages",
  },
  {
    name: "OpenRouter",
    provider: "openrouter",
    id: "openai/gpt-6.2-astra-pro",
    fixture: "openrouter/stream-text.sse",
    url: "https://openrouter.ai/api/v1/chat/completions",
  },
  {
    name: "Ollama",
    provider: "ollama",
    id: "llava:latest",
    fixture: "ollama/stream-text.ndjson",
    url: "http://127.0.0.1:11434/api/chat",
  },
  {
    name: "Ollama Cloud",
    provider: "ollama-cloud",
    id: "llava:cloud",
    fixture: "ollama/stream-cloud.ndjson",
    url: "https://ollama.com/api/chat",
  },
];

/** Extract every base64 image payload from a captured provider body. */
function embeddedBase64(body: string, provider: Conversation["model"]["provider"]): string[] {
  const parsed = JSON.parse(body) as {
    messages: Array<{
      content: string | Array<{ type?: string; source?: { data?: string }; image_url?: { url?: string } }>;
      images?: string[];
    }>;
  };
  if (provider === "ollama" || provider === "ollama-cloud") {
    return parsed.messages.flatMap((message) => message.images ?? []);
  }
  const out: string[] = [];
  for (const message of parsed.messages) {
    if (!Array.isArray(message.content)) continue;
    for (const block of message.content) {
      if (block.type === "image" && block.source?.data) out.push(block.source.data);
      if (block.type === "image_url" && block.image_url?.url) {
        out.push(block.image_url.url.split("base64,")[1] ?? "");
      }
    }
  }
  return out;
}

describe("rule 73: what's recorded is what's sent", () => {
  for (const spec of CASES) {
    it(`${spec.name} sends the exact stored bytes`, async () => {
      const bytes = storedBytes();
      const image = imageRef(bytes);
      const conversation: Conversation = {
        id: "c1",
        title: "Rule 73",
        model: { provider: spec.provider, id: spec.id },
        messages: [
          {
            id: "m1",
            role: "user",
            text: "What is in this image?",
            createdAt: NOW,
            images: [image],
          },
        ],
      };
      let captured: SendRequest | null = null;
      const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
        captured = request;
        onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
        onEvent({ type: "head", status: 200, requestId: "req_1" });
        if (spec.fixture) {
          onEvent({ type: "chunk", bytes: encoder.encode(fixture(spec.fixture)) });
        }
        onEvent({ type: "end" });
      };
      const deps: ReplyDeps = {
        now: () => NOW,
        sleep: async () => {},
        newId: () => "id-1",
        send,
      };
      const { receipt } = await drain(runReply(conversation, deps));
      expect(captured).not.toBeNull();
      const body = (captured as SendRequest | null)?.body ?? "";
      const embedded = embeddedBase64(body, spec.provider);
      expect(embedded).toHaveLength(1);
      expect(Array.from(base64ToBytes(embedded[0] ?? ""))).toEqual(Array.from(bytes));
      const exactBody = (captured as SendRequest | null)?.body ?? "";
      expect(receipt.request.body).not.toContain(image.base64);
      expect(receipt.request.body).toContain(`«grapple-image:${image.sha256}»`);
      expect(
        expandBody(receipt.request.body, (sha) => (sha === image.sha256 ? image.base64 : undefined)),
      ).toBe(exactBody);
      expect(receipt.images).toEqual([
        {
          sha256: image.sha256,
          mediaType: image.mediaType,
          bytes: image.bytes,
          width: image.width,
          height: image.height,
          name: image.name,
        },
      ]);
    });
  }

  it("sends the recorded fitted copy and records both the original and the fit", async () => {
    const bytes = storedBytes();
    const fittedBytes = new Uint8Array(bytes);
    fittedBytes[100] = (fittedBytes[100]! + 1) % 256;
    const fittedSha = "7e".repeat(32);
    const original = imageRef(bytes);
    const key = "anthropic:2576x4784:10485760";
    const fitted = {
      sha256: fittedSha,
      ext: "png" as const,
      mediaType: "image/png",
      bytes: fittedBytes.length,
      width: 1456,
      height: 819,
    };
    const image: LoadedImage = {
      ...fitted,
      name: original.name,
      base64: bytesToBase64(fittedBytes),
      original: {
        ...imageRefOf(original),
        sent: { [key]: fitted },
      },
      fitTo: "Claude",
    };
    const conversation: Conversation = {
      id: "c1",
      title: "Rule 73 fitted",
      model: { provider: "anthropic", id: "claude-opus-5-5" },
      messages: [{ id: "m1", role: "user", text: "Look", createdAt: NOW, images: [image] }],
    };
    const bodies: string[] = [];
    const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
      bodies.push(request.body);
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 200, requestId: "req_1" });
      onEvent({ type: "chunk", bytes: encoder.encode(fixture("anthropic/stream-text.sse")) });
      onEvent({ type: "end" });
    };
    const deps: ReplyDeps = { now: () => NOW, sleep: async () => {}, newId: () => "id-1", send };
    const first = await drain(runReply(conversation, deps));
    const second = await drain(runReply(conversation, deps));
    expect(bodies).toHaveLength(2);
    expect(embeddedBase64(bodies[0] ?? "", "anthropic")).toEqual([bytesToBase64(fittedBytes)]);
    expect(bodies[1]).toBe(bodies[0]);
    expect(first.receipt.request.body).toContain(`«grapple-image:${fittedSha}»`);
    expect(first.receipt.request.body).not.toContain(`«grapple-image:${original.sha256}»`);
    expect(
      expandBody(first.receipt.request.body, (sha) =>
        sha === fittedSha
          ? bytesToBase64(fittedBytes)
          : sha === original.sha256
            ? original.base64
            : undefined,
      ),
    ).toBe(bodies[0]);
    expect(first.receipt.images).toEqual([
      {
        sha256: original.sha256,
        mediaType: original.mediaType,
        bytes: original.bytes,
        width: original.width,
        height: original.height,
        name: original.name,
        sent: fitted,
        fitTo: "Claude",
      },
    ]);
    expect(second.receipt.images).toEqual(first.receipt.images);
  });

  it("Demo expands its request body back to the original base64 bytes", async () => {
    const bytes = storedBytes();
    const image = imageRef(bytes);
    const conversation: Conversation = {
      id: "c1",
      title: "Rule 73 demo",
      model: { provider: "demo", id: "grapple-demo" },
      messages: [
        { id: "m1", role: "user", text: "Look", createdAt: NOW, images: [image] },
      ],
    };
    const { receipt } = await drain(
      runReply(conversation, {
        now: () => NOW,
        sleep: async () => {},
        newId: () => "id-1",
        send: async () => {},
      }),
    );
    const expanded = expandBody(receipt.request.body, (sha) =>
      sha === image.sha256 ? image.base64 : undefined,
    );
    const embedded = embeddedBase64(expanded, "anthropic");
    expect(embedded).toHaveLength(1);
    expect(Array.from(base64ToBytes(embedded[0] ?? ""))).toEqual(Array.from(bytes));
  });
});
