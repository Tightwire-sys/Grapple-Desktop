import { sha256Hex } from "./sha256";
import type {
  ImageExt,
  ImageRef,
  LoadedFile,
  LoadedImage,
  Message,
  ReceiptImage,
  SentImage,
} from "./types";

interface ImageType {
  ext: ImageExt;
  mediaType: string;
}

const BASE64_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function startsWith(bytes: Uint8Array, signature: readonly number[]): boolean {
  if (bytes.length < signature.length) return false;
  return signature.every((value, index) => bytes[index] === value);
}

function asciiAt(bytes: Uint8Array, offset: number, text: string): boolean {
  if (bytes.length < offset + text.length) return false;
  for (let index = 0; index < text.length; index += 1) {
    if (bytes[offset + index] !== text.charCodeAt(index)) return false;
  }
  return true;
}

/** Recognise PNG, JPEG, GIF and WebP from their first bytes. */
export function sniffImage(bytes: Uint8Array): ImageType | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { ext: "png", mediaType: "image/png" };
  }
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) {
    return { ext: "jpg", mediaType: "image/jpeg" };
  }
  if (asciiAt(bytes, 0, "GIF87a") || asciiAt(bytes, 0, "GIF89a")) {
    return { ext: "gif", mediaType: "image/gif" };
  }
  if (asciiAt(bytes, 0, "RIFF") && asciiAt(bytes, 8, "WEBP")) {
    return { ext: "webp", mediaType: "image/webp" };
  }
  return null;
}

function skipGifSubBlocks(bytes: Uint8Array, start: number): number {
  let index = start;
  while (index < bytes.length) {
    const size = bytes[index] ?? 0;
    index += 1;
    if (size === 0) break;
    index += size;
  }
  return index;
}

/** True when a GIF holds more than one image frame. */
export function isAnimatedGif(bytes: Uint8Array): boolean {
  if (!(asciiAt(bytes, 0, "GIF87a") || asciiAt(bytes, 0, "GIF89a"))) return false;
  if (bytes.length < 13) return false;
  const packed = bytes[10] ?? 0;
  let index = 13;
  if ((packed & 0x80) !== 0) index += 3 * (1 << ((packed & 0x07) + 1));
  let frames = 0;
  while (index < bytes.length) {
    const marker = bytes[index] ?? 0;
    if (marker === 0x3b) break;
    if (marker === 0x21) {
      index = skipGifSubBlocks(bytes, index + 2);
    } else if (marker === 0x2c) {
      frames += 1;
      if (frames > 1) return true;
      if (index + 10 > bytes.length) return false;
      const imagePacked = bytes[index + 9] ?? 0;
      index += 10;
      if ((imagePacked & 0x80) !== 0) index += 3 * (1 << ((imagePacked & 0x07) + 1));
      index = skipGifSubBlocks(bytes, index + 1);
    } else {
      break;
    }
  }
  return false;
}

/** The extension to store a receipt image with, from its media type. */
export function extForMediaType(mediaType: string): ImageExt | null {
  switch (mediaType) {
    case "image/png":
      return "png";
    case "image/jpeg":
      return "jpg";
    case "image/gif":
      return "gif";
    case "image/webp":
      return "webp";
    default:
      return null;
  }
}

function u16be(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
}

function u16le(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8);
}

function u24le(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] ?? 0) |
    ((bytes[offset + 1] ?? 0) << 8) |
    ((bytes[offset + 2] ?? 0) << 16)
  );
}

function u32be(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] ?? 0) << 24) |
    ((bytes[offset + 1] ?? 0) << 16) |
    ((bytes[offset + 2] ?? 0) << 8) |
    (bytes[offset + 3] ?? 0)
  );
}

function u32le(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] ?? 0) |
    ((bytes[offset + 1] ?? 0) << 8) |
    ((bytes[offset + 2] ?? 0) << 16) |
    ((bytes[offset + 3] ?? 0) << 24)
  );
}

/** Read width and height from the image header. Pure; returns null when unreadable. */
export function imageSize(bytes: Uint8Array): { width: number; height: number } | null {
  const type = sniffImage(bytes);
  if (!type) return null;
  if (type.ext === "png") {
    if (bytes.length < 24) return null;
    return { width: u32be(bytes, 16), height: u32be(bytes, 20) };
  }
  if (type.ext === "gif") {
    if (bytes.length < 10) return null;
    return { width: u16le(bytes, 6), height: u16le(bytes, 8) };
  }
  if (type.ext === "webp") {
    if (bytes.length < 16) return null;
    const chunk = String.fromCharCode(...bytes.slice(12, 16));
    if (chunk === "VP8 " && bytes.length >= 30) {
      return { width: u16le(bytes, 26) & 0x3fff, height: u16le(bytes, 28) & 0x3fff };
    }
    if (chunk === "VP8L" && bytes.length >= 25) {
      if (bytes[20] !== 0x2f) return null;
      const packed = u32le(bytes, 21);
      return { width: (packed & 0x3fff) + 1, height: ((packed >> 14) & 0x3fff) + 1 };
    }
    if (chunk === "VP8X" && bytes.length >= 30) {
      return { width: u24le(bytes, 24) + 1, height: u24le(bytes, 27) + 1 };
    }
    return null;
  }
  // JPEG: walk the marker segments to the first SOF marker.
  if (bytes.length < 4) return null;
  let index = 2;
  while (index + 1 < bytes.length) {
    if (bytes[index] !== 0xff) {
      index += 1;
      continue;
    }
    while (index < bytes.length && bytes[index] === 0xff) index += 1;
    if (index >= bytes.length) break;
    const marker = bytes[index] ?? 0;
    index += 1;
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }
    if (index + 1 >= bytes.length) break;
    const length = u16be(bytes, index);
    if (length < 2) return null;
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof) {
      if (index + 6 >= bytes.length) return null;
      return { width: u16be(bytes, index + 5), height: u16be(bytes, index + 3) };
    }
    index += length;
  }
  return null;
}

const BASE64_CODES = Uint8Array.from(BASE64_ALPHABET, (character) => character.charCodeAt(0));
// Chunks keep String.fromCharCode well under engine argument limits.
const BASE64_CHUNK = 3 * 4096;

export function bytesToBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let start = 0; start < bytes.length; start += BASE64_CHUNK) {
    const end = Math.min(start + BASE64_CHUNK, bytes.length);
    const codes: number[] = [];
    for (let index = start; index < end; index += 3) {
      const first = bytes[index] ?? 0;
      const second = bytes[index + 1];
      const third = bytes[index + 2];
      codes.push(BASE64_CODES[first >> 2] ?? 0);
      const secondIndex =
        second === undefined ? (first & 0x03) << 4 : ((first & 0x03) << 4) | (second >> 4);
      codes.push(BASE64_CODES[secondIndex] ?? 0);
      if (second === undefined) {
        codes.push(61, 61);
        break;
      }
      const thirdIndex =
        third === undefined ? (second & 0x0f) << 2 : ((second & 0x0f) << 2) | (third >> 6);
      codes.push(BASE64_CODES[thirdIndex] ?? 0);
      if (third === undefined) {
        codes.push(61);
        break;
      }
      codes.push(BASE64_CODES[third & 0x3f] ?? 0);
    }
    parts.push(String.fromCharCode(...codes));
  }
  return parts.join("");
}

const BASE64_LOOKUP: Record<string, number> = Object.fromEntries(
  [...BASE64_ALPHABET].map((character, index) => [character, index]),
);

export function base64ToBytes(base64: string): Uint8Array {
  const clean = base64.replace(/\s+/g, "");
  if (clean.length % 4 !== 0) throw new Error("Invalid base64.");
  const padding = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
  const out = new Uint8Array((clean.length / 4) * 3 - padding);
  let at = 0;
  for (let index = 0; index < clean.length; index += 4) {
    const a = BASE64_LOOKUP[clean[index] ?? ""];
    const b = BASE64_LOOKUP[clean[index + 1] ?? ""];
    const c = clean[index + 2] === "=" ? 0 : BASE64_LOOKUP[clean[index + 2] ?? ""];
    const d = clean[index + 3] === "=" ? 0 : BASE64_LOOKUP[clean[index + 3] ?? ""];
    if (a === undefined || b === undefined || c === undefined || d === undefined) {
      throw new Error("Invalid base64.");
    }
    const value = (a << 18) | (b << 12) | (c << 6) | d;
    if (at < out.length) out[at++] = (value >> 16) & 0xff;
    if (at < out.length) out[at++] = (value >> 8) & 0xff;
    if (at < out.length) out[at++] = value & 0xff;
  }
  return out;
}

export interface CompactionImage {
  sha256: string;
  base64: string;
}

/** Replace each image's exact base64 run with a stable marker. */
export function compactBody(body: string, images: readonly CompactionImage[]): string {
  if (images.length === 0) return body;
  let compacted = body;
  const ordered = [...images].sort((left, right) => right.base64.length - left.base64.length);
  for (const image of ordered) {
    if (image.base64.length === 0) continue;
    compacted = compacted
      .split(image.base64)
      .join(`«grapple-image:${image.sha256}»`);
  }
  return compacted;
}

/** Put the exact base64 strings back, leaving unknown markers untouched. */
export function expandBody(
  compacted: string,
  load: (sha256: string) => string | undefined,
): string {
  return compacted.replace(/«grapple-image:([0-9a-f]{64})»/g, (match, sha256: string) => {
    const base64 = load(sha256);
    return base64 === undefined ? match : base64;
  });
}

export function cloneSentImage(sent: SentImage): SentImage {
  return {
    sha256: sent.sha256,
    ext: sent.ext,
    mediaType: sent.mediaType,
    bytes: sent.bytes,
    width: sent.width,
    height: sent.height,
  };
}

/** Strip runtime-only base64 from an image before storing it in a chat file. */
export function imageRefOf(image: ImageRef): ImageRef {
  return {
    sha256: image.sha256,
    ext: image.ext,
    mediaType: image.mediaType,
    bytes: image.bytes,
    name: image.name,
    width: image.width,
    height: image.height,
    ...(image.libraryPath === undefined ? {} : { libraryPath: image.libraryPath }),
    ...(image.sent === undefined || Object.keys(image.sent).length === 0
      ? {}
      : {
          sent: Object.fromEntries(
            Object.entries(image.sent).map(([key, value]) => [key, cloneSentImage(value)]),
          ),
        }),
  };
}

export function base64Of(image: ImageRef): string | null {
  const value = (image as Partial<LoadedImage>).base64;
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** The loaded base64 pairs for every image in a sent message list. */
export function compactionImagesFor(messages: readonly Message[]): CompactionImage[] {
  const out: CompactionImage[] = [];
  for (const message of messages) {
    for (const image of message.images ?? []) {
      const base64 = base64Of(image);
      if (base64 !== null) out.push({ sha256: image.sha256, base64 });
    }
    for (const file of message.files ?? []) {
      const base64 = (file as LoadedFile).base64;
      if (file.kind === "pdf" && typeof base64 === "string" && base64.length > 0) {
        out.push({ sha256: file.sha256, base64 });
      }
    }
    for (const round of message.rounds ?? []) {
      for (const call of round.calls) {
        for (const image of call.result.images ?? []) {
          if (image.base64.length === 0) continue;
          out.push({
            sha256: sha256Hex(base64ToBytes(image.base64)),
            base64: image.base64,
          });
        }
      }
    }
  }
  return out;
}

function toolImageName(call: { input: Record<string, unknown> }): string {
  const path = typeof call.input.path === "string" ? call.input.path : "image";
  const page = typeof call.input.page === "number" && Number.isInteger(call.input.page)
    ? call.input.page
    : 1;
  return `${path} page ${page}`;
}

/** The receipt's lightweight image list for every image in a sent message list. */
export function receiptImagesFor(messages: readonly Message[]): ReceiptImage[] {
  const out: ReceiptImage[] = [];
  for (const message of messages) {
    for (const image of message.images ?? []) {
      const loaded = image as LoadedImage;
      const original = loaded.original ?? image;
      out.push({
        sha256: original.sha256,
        mediaType: original.mediaType,
        bytes: original.bytes,
        width: original.width,
        height: original.height,
        name: original.name,
        ...(loaded.original === undefined
          ? {}
          : {
              sent: {
                sha256: image.sha256,
                ext: image.ext,
                mediaType: image.mediaType,
                bytes: image.bytes,
                width: image.width,
                height: image.height,
              },
              ...(loaded.fitTo === undefined ? {} : { fitTo: loaded.fitTo }),
            }),
      });
    }
    for (const round of message.rounds ?? []) {
      for (const call of round.calls) {
        for (const image of call.result.images ?? []) {
          const bytes = base64ToBytes(image.base64);
          const size = imageSize(bytes);
          out.push({
            sha256: sha256Hex(bytes),
            mediaType: image.mediaType,
            bytes: bytes.length,
            width: size?.width ?? 0,
            height: size?.height ?? 0,
            name: toolImageName(call),
          });
        }
      }
    }
  }
  return out;
}
