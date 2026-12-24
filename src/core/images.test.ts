import { describe, expect, it } from "vitest";
import {
  base64ToBytes,
  bytesToBase64,
  compactBody,
  expandBody,
  imageSize,
  sniffImage,
} from "./images";

function png(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  bytes.set([0x00, 0x00, 0x00, 0x0d], 8);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

function gif(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(14);
  bytes.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61], 0);
  bytes[6] = width & 0xff;
  bytes[7] = width >> 8;
  bytes[8] = height & 0xff;
  bytes[9] = height >> 8;
  return bytes;
}

function jpeg(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(20);
  bytes.set([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00], 0);
  bytes.set([0xff, 0xc0, 0x00, 0x11, 0x08], 8);
  bytes[13] = height >> 8;
  bytes[14] = height & 0xff;
  bytes[15] = width >> 8;
  bytes[16] = width & 0xff;
  return bytes;
}

function webpVp8x(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(30);
  bytes.set([0x52, 0x49, 0x46, 0x46], 0);
  bytes.set([0x16, 0x00, 0x00, 0x00], 4);
  bytes.set([0x57, 0x45, 0x42, 0x50], 8);
  bytes.set([0x56, 0x50, 0x38, 0x58], 12);
  bytes.set([0x0a, 0x00, 0x00, 0x00], 16);
  bytes[20] = 0;
  const w = width - 1;
  const h = height - 1;
  bytes[24] = w & 0xff;
  bytes[25] = (w >> 8) & 0xff;
  bytes[26] = (w >> 16) & 0xff;
  bytes[27] = h & 0xff;
  bytes[28] = (h >> 8) & 0xff;
  bytes[29] = (h >> 16) & 0xff;
  return bytes;
}

function webpVp8l(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(30);
  bytes.set([0x52, 0x49, 0x46, 0x46], 0);
  bytes.set([0x16, 0x00, 0x00, 0x00], 4);
  bytes.set([0x57, 0x45, 0x42, 0x50], 8);
  bytes.set([0x56, 0x50, 0x38, 0x4c], 12);
  bytes.set([0x0a, 0x00, 0x00, 0x00], 16);
  bytes[20] = 0x2f;
  const packed = (width - 1) | ((height - 1) << 14);
  bytes[21] = packed & 0xff;
  bytes[22] = (packed >> 8) & 0xff;
  bytes[23] = (packed >> 16) & 0xff;
  bytes[24] = (packed >> 24) & 0xff;
  return bytes;
}

function webpVp8(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(30);
  bytes.set([0x52, 0x49, 0x46, 0x46], 0);
  bytes.set([0x16, 0x00, 0x00, 0x00], 4);
  bytes.set([0x57, 0x45, 0x42, 0x50], 8);
  bytes.set([0x56, 0x50, 0x38, 0x20], 12);
  bytes.set([0x0a, 0x00, 0x00, 0x00], 16);
  bytes.set([0x9d, 0x01, 0x2a], 23);
  bytes[26] = width & 0xff;
  bytes[27] = (width >> 8) & 0x3f;
  bytes[28] = height & 0xff;
  bytes[29] = (height >> 8) & 0x3f;
  return bytes;
}

describe("imageSize", () => {
  it("reads PNG, JPEG, GIF and WebP dimensions from the header", () => {
    expect(imageSize(png(1920, 1080))).toEqual({ width: 1920, height: 1080 });
    expect(imageSize(jpeg(800, 600))).toEqual({ width: 800, height: 600 });
    expect(imageSize(gif(320, 240))).toEqual({ width: 320, height: 240 });
    expect(imageSize(webpVp8x(1024, 768))).toEqual({ width: 1024, height: 768 });
    expect(imageSize(webpVp8l(640, 480))).toEqual({ width: 640, height: 480 });
    expect(imageSize(webpVp8(500, 300))).toEqual({ width: 500, height: 300 });
  });

  it("returns null for bytes that are not a known image", () => {
    expect(imageSize(new Uint8Array([1, 2, 3, 4]))).toBeNull();
    expect(imageSize(new Uint8Array())).toBeNull();
  });
});

describe("sniffImage and base64", () => {
  it("recognises the four formats by magic bytes", () => {
    expect(sniffImage(png(1, 1))).toEqual({ ext: "png", mediaType: "image/png" });
    expect(sniffImage(jpeg(1, 1))).toEqual({ ext: "jpg", mediaType: "image/jpeg" });
    expect(sniffImage(gif(1, 1))).toEqual({ ext: "gif", mediaType: "image/gif" });
    expect(sniffImage(webpVp8x(1, 1))).toEqual({ ext: "webp", mediaType: "image/webp" });
    expect(sniffImage(new TextEncoder().encode("hello"))).toBeNull();
  });

  it("round-trips arbitrary bytes through base64", () => {
    const bytes = new Uint8Array(256);
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = i;
    const text = bytesToBase64(bytes);
    expect(Array.from(base64ToBytes(text))).toEqual(Array.from(bytes));
  });
});

function fakeBase64(index: number): string {
  const bytes = new Uint8Array(512);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  bytes.fill((index * 37) % 251, 8);
  return bytesToBase64(bytes);
}

function fakeSha(index: number): string {
  return index.toString(16).padStart(64, "0");
}

describe("compactBody and expandBody", () => {
  it("round-trips bodies with one, two and ten images and leaves no long base64 run", () => {
    for (const count of [1, 2, 10]) {
      const images = Array.from({ length: count }, (_, index) => ({
        sha256: fakeSha(index + 1),
        base64: fakeBase64(index + 1),
      }));
      const body =
        '{"model":"x","messages":[{"role":"user","content":' +
        JSON.stringify(images.map((image) => image.base64)) +
        "}]}";
      const compacted = compactBody(body, images);
      for (const image of images) {
        expect(compacted).not.toContain(image.base64);
        expect(compacted).toContain(`«grapple-image:${image.sha256}»`);
      }
      expect(compacted).not.toMatch(/[A-Za-z0-9+/]{201,}/);
      const bySha = new Map(images.map((image) => [image.sha256, image.base64]));
      expect(expandBody(compacted, (sha) => bySha.get(sha))).toBe(body);
    }
  });

  it("returns the body unchanged when there are no images", () => {
    const body = '{"model":"x","messages":[]}';
    expect(compactBody(body, [])).toBe(body);
    expect(expandBody(body, () => undefined)).toBe(body);
  });

  it("leaves a marker alone when its image cannot be loaded", () => {
    const marker = `«grapple-image:${fakeSha(1)}»`;
    expect(expandBody(`{"data":"${marker}"}`, () => undefined)).toBe(`{"data":"${marker}"}`);
  });
});
