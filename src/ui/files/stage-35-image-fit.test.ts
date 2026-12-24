import { describe, expect, it, vi } from "vitest";
import { bytesToBase64 } from "../../core/images";
import type { ImageEncodeRequest, ImageEncoder } from "./image-fit";
import { fitImageForSend } from "./image-fit";

const MAX_BASE64 = 10 * 1024 * 1024;

function base64OfSize(bytesLength: number): string {
  // Only the length matters here; the fit check decodes bytes from this base64.
  return bytesToBase64(new Uint8Array(bytesLength));
}

describe("stage 35 carry-over: Claude's 10 MB limit is on the base64 size", () => {
  it("accepts bytes whose base64 is exactly 10 MB and fits one byte more", async () => {
    const exactBytes = 7_864_320; // base64 length is exactly 10,485,760
    expect(Math.ceil(exactBytes / 3) * 4).toBe(MAX_BASE64);
    const encode = vi.fn<ImageEncoder>();
    const exact = await fitImageForSend(
      {
        base64: base64OfSize(exactBytes),
        mediaType: "image/png",
        width: 640,
        height: 480,
        provider: "anthropic",
        model: "claude-opus-5-5",
        imagesInRequest: 1,
      },
      encode,
    );
    expect(exact).toEqual({ kind: "original" });
    expect(encode).not.toHaveBeenCalled();

    const overBytes = exactBytes + 1;
    expect(Math.ceil(overBytes / 3) * 4).toBeGreaterThan(MAX_BASE64);
    const small: ImageEncoder = async (request: ImageEncodeRequest) => ({
      bytes: new Uint8Array(100),
      mediaType: request.format,
      ext: "png",
      width: request.width,
      height: request.height,
    });
    const fitted = await fitImageForSend(
      {
        base64: base64OfSize(overBytes),
        mediaType: "image/png",
        width: 640,
        height: 480,
        provider: "anthropic",
        model: "claude-opus-5-5",
        imagesInRequest: 1,
      },
      small,
    );
    expect(fitted.kind).toBe("fitted");
  });
});
