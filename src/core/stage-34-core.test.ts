import { describe, expect, it } from "vitest";
import { parseChat, serializeChat } from "./chat-file";
import type { ChatFile } from "./chat-file";
import { claudeImageInputTokens, claudeImageTokens, estimateImageInputTokens } from "./cost";
import { parseModels } from "./openrouter-models";
import type { ImageRef } from "./types";

function ref(index: number): ImageRef {
  return {
    sha256: String(index).padStart(64, "a"),
    ext: "png",
    mediaType: "image/png",
    bytes: 1234,
    name: `shot-${index}.png`,
    width: 1000,
    height: 500,
  };
}

describe("Claude image token estimate", () => {
  it("uses ceil(width / 28) × ceil(height / 28), capped at the tier's budget", () => {
    expect(claudeImageTokens(1000, 1000)).toBe(1296);
    expect(claudeImageTokens(750, 2)).toBe(27);
    expect(claudeImageTokens(0, 0)).toBe(0);
    expect(claudeImageTokens(4000, 4000)).toBe(4784);
    expect(claudeImageTokens(4000, 4000, "claude-sonnet-4-6")).toBe(1568);
    expect(claudeImageInputTokens([ref(1), ref(2)])).toBe(1296);
  });

  it("counts other providers' images as unknown, not zero", () => {
    expect(estimateImageInputTokens("anthropic", [ref(1)])).toBe(648);
    expect(estimateImageInputTokens("openrouter", [ref(1)])).toBeNull();
    expect(estimateImageInputTokens("ollama", [ref(1)])).toBeNull();
    expect(estimateImageInputTokens("anthropic", [])).toBe(0);
  });
});

describe("OpenRouter model modalities", () => {
  it("keeps architecture.input_modalities from the models list", () => {
    const models = parseModels(
      JSON.stringify({
        data: [
          {
            id: "acme/vision",
            name: "Acme: Vision",
            pricing: { prompt: "0.000001", completion: "0.000002" },
            architecture: { input_modalities: ["text", "image"] },
          },
          {
            id: "acme/plain",
            name: "Acme: Plain",
            pricing: { prompt: "0.000001", completion: "0.000002" },
          },
        ],
      }),
    );
    expect(models.find((model) => model.id === "acme/vision")?.inputModalities).toEqual([
      "text",
      "image",
    ]);
    expect(models.find((model) => model.id === "acme/plain")?.inputModalities).toBeNull();
  });
});

function chatWithImages(): ChatFile {
  return {
    grapple: 2,
    id: "chat-1",
    title: "Images",
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:01.000Z",
    threads: [
      {
        id: "main",
        name: "main",
        head: "m1",
        forkedFrom: null,
        model: { provider: "demo", id: "grapple-demo" },
        createdAt: "2026-12-01T10:00:00.000Z",
        updatedAt: "2026-12-01T10:00:00.000Z",
      },
    ],
    messages: [
      {
        id: "m1",
        parentId: null,
        role: "user",
        text: "Look",
        createdAt: "2026-12-01T10:00:00.000Z",
        images: [ref(1), ref(2)],
      },
    ],
    receipts: {},
  };
}

describe("chat file images", () => {
  it("round-trips image references and never stores runtime base64", () => {
    const sent = {
      sha256: "b".repeat(64),
      ext: "png" as const,
      mediaType: "image/png",
      bytes: 900,
      width: 800,
      height: 600,
    };
    const chat = chatWithImages();
    const withSent = {
      ...chat,
      messages: chat.messages.map((message) => ({
        ...message,
        images: message.images?.map((image, index) =>
          index === 0 ? { ...image, sent: { "anthropic:2576x4784:10485760": sent } } : image,
        ),
      })),
    };
    const withRuntime = {
      ...withSent,
      messages: withSent.messages.map((message) => ({
        ...message,
        images: message.images?.map((image) => ({ ...image, base64: "SHOULD_NOT_BE_WRITTEN" })),
      })),
    };
    const serialized = serializeChat(withRuntime as ChatFile);
    expect(serialized.ok).toBe(true);
    if (!serialized.ok) return;
    expect(serialized.text).not.toContain("SHOULD_NOT_BE_WRITTEN");
    const parsed = parseChat(serialized.text);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.chat.messages[0]?.images).toEqual([
      { ...ref(1), sent: { "anthropic:2576x4784:10485760": sent } },
      ref(2),
    ]);
  });

  it("leaves a chat without images byte-identical to the old shape", () => {
    const chat = chatWithImages();
    const plain: ChatFile = {
      ...chat,
      messages: chat.messages.map(({ images: _images, ...message }) => message),
    };
    const serialized = serializeChat(plain);
    expect(serialized.ok).toBe(true);
    if (!serialized.ok) return;
    expect(serialized.text).not.toContain('"images"');
  });

  it("rejects a malformed image reference", () => {
    const chat = serializeChat(chatWithImages());
    if (!chat.ok) throw new Error("expected ok");
    const raw = JSON.parse(chat.text) as {
      messages: Array<{ images: Array<Record<string, unknown>> }>;
    };
    raw.messages[0]!.images[0]!.ext = "bmp";
    const parsed = parseChat(JSON.stringify(raw));
    expect(parsed.ok).toBe(false);
  });
});
