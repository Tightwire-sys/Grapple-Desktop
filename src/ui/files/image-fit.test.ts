import { describe, expect, it, vi } from "vitest";
import { bytesToBase64 } from "../../core/images";
import type { ImageEncodeRequest, EncodedImage, ImageEncoder } from "./image-fit";
import { fitImageForSend } from "./image-fit";

const INPUT_BYTES = new Uint8Array(120);
const INPUT_BASE64 = bytesToBase64(INPUT_BYTES);
const OVER_LIMIT = new Uint8Array(10 * 1024 * 1024 + 1);

function encoded(
  length: number,
  format: "image/png" | "image/jpeg",
  request: ImageEncodeRequest,
): EncodedImage {
  return {
    bytes: new Uint8Array(length),
    mediaType: format,
    ext: format === "image/jpeg" ? "jpg" : "png",
    width: request.width,
    height: request.height,
  };
}

function mockEncoder(format: "image/png" | "image/jpeg" = "image/png") {
  const calls: ImageEncodeRequest[] = [];
  const encode: ImageEncoder = vi.fn(async (request: ImageEncodeRequest) => {
    calls.push(request);
    return encoded(100, format, request);
  });
  return { encode, calls };
}

describe("fitImageForSend", () => {
  it("returns original without encoding when the image already fits", async () => {
    const encode = vi.fn<ImageEncoder>();
    const result = await fitImageForSend(
      {
        base64: INPUT_BASE64,
        mediaType: "image/png",
        width: 640,
        height: 480,
        provider: "anthropic",
        model: "claude-opus-5-5",
        imagesInRequest: 1,
      },
      encode,
    );
    expect(result).toEqual({ kind: "original" });
    expect(encode).not.toHaveBeenCalled();
  });

  it("keeps PNG and WebP as PNG and JPEG as JPEG at 0.92", async () => {
    const png = mockEncoder("image/png");
    const pngResult = await fitImageForSend(
      {
        base64: INPUT_BASE64,
        mediaType: "image/png",
        width: 4000,
        height: 3000,
        provider: "openrouter",
        model: "acme/vision",
        imagesInRequest: 1,
      },
      png.encode,
    );
    expect(pngResult.kind).toBe("fitted");
    expect(png.calls[0]).toMatchObject({
      width: 2048,
      height: 1536,
      format: "image/png",
      sourceMediaType: "image/png",
    });
    expect(png.calls[0]?.quality).toBeUndefined();

    const webp = mockEncoder("image/png");
    const webpResult = await fitImageForSend(
      {
        base64: INPUT_BASE64,
        mediaType: "image/webp",
        width: 4000,
        height: 3000,
        provider: "openrouter",
        model: "acme/vision",
        imagesInRequest: 1,
      },
      webp.encode,
    );
    expect(webpResult.kind).toBe("fitted");
    expect(webp.calls[0]?.format).toBe("image/png");

    const jpeg = mockEncoder("image/jpeg");
    const jpegResult = await fitImageForSend(
      {
        base64: INPUT_BASE64,
        mediaType: "image/jpeg",
        width: 4000,
        height: 3000,
        provider: "openrouter",
        model: "acme/vision",
        imagesInRequest: 1,
      },
      jpeg.encode,
    );
    expect(jpegResult.kind).toBe("fitted");
    expect(jpeg.calls[0]).toMatchObject({ format: "image/jpeg", quality: 0.92 });
  });

  it("tries JPEG at 0.85 when the first copy is over the byte limit, then refuses", async () => {
    const calls: ImageEncodeRequest[] = [];
    let attempt = 0;
    const fallback: ImageEncoder = async (request) => {
      calls.push(request);
      attempt += 1;
      return encoded(attempt === 1 ? OVER_LIMIT.length : 200, attempt === 1 ? "image/png" : "image/jpeg", request);
    };
    const result = await fitImageForSend(
      {
        base64: INPUT_BASE64,
        mediaType: "image/png",
        width: 4000,
        height: 3000,
        provider: "openrouter",
        model: "acme/vision",
        imagesInRequest: 1,
      },
      fallback,
    );
    expect(result.kind).toBe("fitted");
    expect(calls).toHaveLength(2);
    expect(calls[1]).toMatchObject({ format: "image/jpeg", quality: 0.85 });

    const alwaysBig: ImageEncoder = async (request) => encoded(OVER_LIMIT.length, "image/png", request);
    const refused = await fitImageForSend(
      {
        base64: INPUT_BASE64,
        mediaType: "image/png",
        width: 4000,
        height: 3000,
        provider: "openrouter",
        model: "acme/vision",
        imagesInRequest: 1,
      },
      alwaysBig,
    );
    expect(refused).toEqual({
      kind: "refused",
      message: "This image is still over 10 MB after fitting it to OpenRouter's size.",
    });
  });

  it("refuses an animated GIF over the limit without resizing, and resizes a still GIF", async () => {
    const frames = (count: number): Uint8Array => {
      const bytes = [0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0, 0, 0, 0];
      for (let index = 0; index < count; index += 1) {
        bytes.push(0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x4c, 0x01, 0);
      }
      bytes.push(0x3b);
      return new Uint8Array(bytes);
    };
    const encode = vi.fn<ImageEncoder>();
    const refused = await fitImageForSend(
      {
        base64: bytesToBase64(frames(2)),
        mediaType: "image/gif",
        width: 4000,
        height: 3000,
        provider: "anthropic",
        model: "claude-opus-5-5",
        imagesInRequest: 1,
      },
      encode,
    );
    expect(refused).toEqual({
      kind: "refused",
      message: "This GIF is larger than Claude accepts. Grapple can't resize animated images.",
    });
    expect(encode).not.toHaveBeenCalled();

    const still = mockEncoder("image/png");
    const fitted = await fitImageForSend(
      {
        base64: bytesToBase64(frames(1)),
        mediaType: "image/gif",
        width: 4000,
        height: 3000,
        provider: "openrouter",
        model: "acme/vision",
        imagesInRequest: 1,
      },
      still.encode,
    );
    expect(fitted.kind).toBe("fitted");
    expect(still.calls[0]?.format).toBe("image/png");
  });
});
