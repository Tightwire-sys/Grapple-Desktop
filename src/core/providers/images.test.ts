import { describe, expect, it } from "vitest";
import { bytesToBase64, compactBody, expandBody } from "../images";
import type { LoadedImage, Message } from "../types";
import { buildAnthropicRequest } from "./anthropic";
import { demoRequest, runDemo } from "./demo";
import { buildOllamaRequest } from "./ollama";
import { buildOpenRouterRequest } from "./openrouter";

function pngBytes(seed: number): Uint8Array {
  const bytes = new Uint8Array(300);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  bytes.fill(seed, 8);
  return bytes;
}

function loaded(index: number): LoadedImage {
  const base64 = bytesToBase64(pngBytes(index));
  return {
    sha256: String(index).padStart(64, "0"),
    ext: "png",
    mediaType: "image/png",
    bytes: 300,
    name: `image-${index}.png`,
    width: 1000,
    height: 500,
    base64,
  };
}

function userWith(images: LoadedImage[], text = "Look at these"): Message {
  return {
    id: "m1",
    role: "user",
    text,
    createdAt: "2026-12-01T00:00:00.000Z",
    images,
  };
}

describe("provider builders with images", () => {
  it("Claude sends image blocks, then the text block", () => {
    const images = [loaded(1), loaded(2)];
    const built = buildAnthropicRequest({
      model: "claude-opus-5-5",
      messages: [userWith(images)],
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const body = JSON.parse(built.request.body) as { messages: Array<{ content: unknown }> };
    expect(body.messages[0]?.content).toEqual([
      {
        type: "image",
        source: { type: "base64", media_type: "image/png", data: images[0]?.base64 },
      },
      {
        type: "image",
        source: { type: "base64", media_type: "image/png", data: images[1]?.base64 },
      },
      { type: "text", text: "Look at these" },
    ]);
  });

  it("OpenRouter sends a text block, then image_url blocks", () => {
    const images = [loaded(1), loaded(2)];
    const built = buildOpenRouterRequest({
      model: "openai/gpt-6.2-astra-pro",
      messages: [userWith(images)],
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const body = JSON.parse(built.request.body) as { messages: Array<{ content: unknown }> };
    expect(body.messages[0]?.content).toEqual([
      { type: "text", text: "Look at these" },
      {
        type: "image_url",
        image_url: { url: `data:image/png;base64,${images[0]?.base64}` },
      },
      {
        type: "image_url",
        image_url: { url: `data:image/png;base64,${images[1]?.base64}` },
      },
    ]);
  });

  it("Ollama keeps content a string and adds an images array", () => {
    const images = [loaded(1), loaded(2)];
    const built = buildOllamaRequest({
      provider: "ollama",
      model: "llava:latest",
      messages: [userWith(images)],
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const body = JSON.parse(built.request.body) as {
      messages: Array<Record<string, unknown>>;
    };
    expect(Object.keys(body.messages[0] ?? {})).toEqual(["role", "content", "images"]);
    expect(body.messages[0]).toEqual({
      role: "user",
      content: "Look at these",
      images: [images[0]?.base64, images[1]?.base64],
    });
  });

  it("keeps messages without images exactly as they were", () => {
    const plain: Message = {
      id: "m1",
      role: "user",
      text: "Hi",
      createdAt: "2026-12-01T00:00:00.000Z",
    };
    const anthropic = buildAnthropicRequest({ model: "claude-opus-5-5", messages: [plain] });
    const openrouter = buildOpenRouterRequest({ model: "openai/gpt-6.2-astra-pro", messages: [plain] });
    const ollama = buildOllamaRequest({ provider: "ollama", model: "llava:latest", messages: [plain] });
    for (const built of [anthropic, openrouter, ollama]) {
      expect(built.ok).toBe(true);
      if (!built.ok) continue;
      expect(built.request.body).not.toContain('"images"');
      expect(built.request.body).not.toContain("image_url");
      expect(built.request.body).not.toContain('"content":[');
    }
  });

  it("refuses images without base64, or images on an assistant message", () => {
    const noBase64 = loaded(1);
    delete (noBase64 as Partial<LoadedImage>).base64;
    const missing = buildAnthropicRequest({
      model: "claude-opus-5-5",
      messages: [userWith([noBase64])],
    });
    expect(missing.ok).toBe(false);

    const onAssistant: Message = {
      id: "m2",
      role: "assistant",
      text: "Hello",
      createdAt: "2026-12-01T00:00:00.000Z",
      images: [loaded(2)],
    };
    const badShape = buildAnthropicRequest({
      model: "claude-opus-5-5",
      messages: [userWith([]), onAssistant, userWith([])],
    });
    expect(badShape.ok).toBe(false);
  });

  it("Demo includes the images in its request shape", () => {
    const image = loaded(1);
    const request = demoRequest({
      id: "c1",
      title: "Images",
      model: { provider: "demo", id: "grapple-demo" },
      messages: [userWith([image])],
    });
    const body = JSON.parse(request.body) as { messages: Array<{ content: unknown }> };
    expect(body.messages[0]?.content).toEqual([
      {
        type: "image",
        source: { type: "base64", media_type: "image/png", data: image.base64 },
      },
      { type: "text", text: "Look at these" },
    ]);
  });

  it("compacts and expands every provider's body byte for byte with 1, 2 and 10 images", () => {
    const providers: Array<{
      name: string;
      build: (images: LoadedImage[]) => string;
    }> = [
      {
        name: "anthropic",
        build: (images) => {
          const built = buildAnthropicRequest({
            model: "claude-opus-5-5",
            messages: [userWith(images)],
          });
          if (!built.ok) throw new Error(built.error.message);
          return built.request.body;
        },
      },
      {
        name: "openrouter",
        build: (images) => {
          const built = buildOpenRouterRequest({
            model: "openai/gpt-6.2-astra-pro",
            messages: [userWith(images)],
          });
          if (!built.ok) throw new Error(built.error.message);
          return built.request.body;
        },
      },
      {
        name: "ollama",
        build: (images) => {
          const built = buildOllamaRequest({
            provider: "ollama",
            model: "llava:latest",
            messages: [userWith(images)],
          });
          if (!built.ok) throw new Error(built.error.message);
          return built.request.body;
        },
      },
      {
        name: "demo",
        build: (images) =>
          demoRequest({
            id: "c1",
            title: "Images",
            model: { provider: "demo", id: "grapple-demo" },
            messages: [userWith(images)],
          }).body,
      },
    ];
    for (const provider of providers) {
      for (const count of [1, 2, 10]) {
        const images = Array.from({ length: count }, (_, index) => loaded(index + 1));
        const before = provider.build(images);
        const pairs = images.map((image) => ({ sha256: image.sha256, base64: image.base64 }));
        const compacted = compactBody(before, pairs);
        expect(compacted, `${provider.name} ${count}`).not.toMatch(/[A-Za-z0-9+/]{201,}/);
        const bySha = new Map(pairs.map((pair) => [pair.sha256, pair.base64]));
        expect(expandBody(compacted, (sha) => bySha.get(sha)), `${provider.name} ${count}`).toBe(
          before,
        );
      }
    }
  });

  it("Demo replies 'I see N images.' and costs zero", async () => {
    const conversation = {
      id: "c1",
      title: "Images",
      model: { provider: "demo" as const, id: "grapple-demo" },
      messages: [userWith([loaded(1), loaded(2)], "What is this?")],
    };
    const generator = runDemo({
      conversation,
      ids: { receiptId: "r1", messageId: "m2" },
      now: () => "2026-12-01T00:00:00.000Z",
      sleep: async () => {},
    });
    let text = "";
    let receipt;
    for (;;) {
      const next = await generator.next();
      if (next.done) {
        receipt = next.value;
        break;
      }
      if (next.value.type === "text") text += next.value.text;
    }
    expect(text).toBe("I see 2 images.");
    expect(receipt.cost?.actualCents).toBe(0);
    expect(receipt.images).toHaveLength(2);
  });
});
