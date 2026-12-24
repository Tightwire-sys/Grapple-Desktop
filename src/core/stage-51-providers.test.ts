import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildDeepSeekRequest } from "./providers/deepseek";
import { buildOllamaRequest } from "./providers/ollama";
import { buildOpenRouterRequest } from "./providers/openrouter";
import { UNKNOWN_VISION_REASON, canSeeImages, imagesAsNotes } from "./vision";
import type { LoadedImage, Message } from "./types";

function fixture(path: string): string {
  return readFileSync(new URL(`../../tests/fixtures/${path}`, import.meta.url), "utf8");
}

const IMAGE: LoadedImage = {
  sha256: "1".repeat(64),
  ext: "png",
  mediaType: "image/png",
  bytes: 8,
  name: "pixel.png",
  width: 1,
  height: 1,
  base64: "iVBORw0KGgo=",
};

function history(): Message[] {
  return [
    {
      id: "m1",
      role: "user",
      text: "What is this?",
      createdAt: "2026-12-16T10:00:00.000Z",
      images: [IMAGE],
    },
  ];
}

describe("stage 51: history with one image sent to a model without vision", () => {
  it("DeepSeek matches its recorded fixture byte for byte", () => {
    const messages = imagesAsNotes(history(), "DeepSeek V4 Pro");
    const built = buildDeepSeekRequest({ model: "deepseek-v4-pro", messages });
    if (!built.ok) throw new Error(built.error.message);
    expect(built.request.body).toBe(fixture("deepseek/request-image-note.json"));
    expect(built.request.body).toContain("[Image not sent: pixel.png. DeepSeek V4 Pro has no image vision.]");
    expect(built.request.body).not.toContain("image_url");
  });

  it("OpenRouter matches its recorded fixture byte for byte", () => {
    const messages = imagesAsNotes(history(), "Acme: Text");
    const built = buildOpenRouterRequest({ model: "acme/text", messages });
    if (!built.ok) throw new Error(built.error.message);
    expect(built.request.body).toBe(fixture("openrouter/request-image-note.json"));
    expect(built.request.body).toContain("[Image not sent: pixel.png. Acme: Text has no image vision.]");
    expect(built.request.body).not.toContain("image_url");
  });

  it("Ollama matches its recorded fixture byte for byte", () => {
    const messages = imagesAsNotes(history(), "llama3.3:70b");
    const built = buildOllamaRequest({
      provider: "ollama",
      model: "llama3.3:70b",
      messages,
    });
    if (!built.ok) throw new Error(built.error.message);
    expect(built.request.body).toBe(fixture("ollama/request-image-note.json"));
    expect(built.request.body).toContain(
      "[Image not sent: pixel.png. llama3.3:70b has no image vision.]",
    );
    expect(built.request.body).not.toContain('"images"');
  });

  it("leaves an unknown model's body unchanged", () => {
    const messages = history();
    const model = { provider: "openrouter" as const, id: "missing/model" };
    const check = canSeeImages(model, {});
    expect(check.reason).toBe(UNKNOWN_VISION_REASON);
    expect(check.canSee).toBe(false);
    const built = buildOpenRouterRequest({ model: model.id, messages });
    if (!built.ok) throw new Error(built.error.message);
    const body = JSON.parse(built.request.body) as {
      messages: Array<{ content: unknown }>;
    };
    expect(body.messages[0]?.content).toEqual([
      { type: "text", text: "What is this?" },
      { type: "image_url", image_url: { url: `data:image/png;base64,${IMAGE.base64}` } },
    ]);
    expect(built.request.body).not.toContain("Image not sent");
  });
});
