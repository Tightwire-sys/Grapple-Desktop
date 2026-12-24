import {
  base64ToBytes,
  bytesToBase64,
  cloneSentImage,
  imageRefOf,
  isAnimatedGif,
  sniffImage,
} from "../../core/images";
import { fitSize, imageFitKey, imageMaxBytes, fitTargetName } from "../../core/image-fit";
import type { ImageExt, ImageRef, LoadedImage, Message, ModelRef, SentImage } from "../../core/types";

export interface EncodedImage {
  bytes: Uint8Array;
  mediaType: string;
  ext: ImageExt;
  width: number;
  height: number;
}

export interface ImageEncodeRequest {
  bytes: Uint8Array;
  sourceMediaType: string;
  width: number;
  height: number;
  format: "image/png" | "image/jpeg";
  quality?: number;
}

export type ImageEncoder = (request: ImageEncodeRequest) => Promise<EncodedImage>;

/** The webview's decoder and encoder. No dependency; tests mock this. */
export async function encodeImageWithCanvas(request: ImageEncodeRequest): Promise<EncodedImage> {
  const blob = new Blob([new Uint8Array(request.bytes)], { type: request.sourceMediaType });
  const bitmap = await createImageBitmap(blob, { imageOrientation: "from-image" });
  try {
    const canvas = new OffscreenCanvas(request.width, request.height);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Couldn't encode that image.");
    context.drawImage(bitmap, 0, 0, request.width, request.height);
    const output = await canvas.convertToBlob(
      request.quality === undefined
        ? { type: request.format }
        : { type: request.format, quality: request.quality },
    );
    const bytes = new Uint8Array(await output.arrayBuffer());
    const type = sniffImage(bytes) ?? {
      ext: request.format === "image/jpeg" ? ("jpg" as ImageExt) : ("png" as ImageExt),
      mediaType: request.format,
    };
    return {
      bytes,
      mediaType: type.mediaType,
      ext: type.ext,
      width: request.width,
      height: request.height,
    };
  } finally {
    bitmap.close();
  }
}

interface FitImageInput {
  base64: string;
  mediaType: string;
  width: number;
  height: number;
  provider: ModelRef["provider"];
  model: string;
  imagesInRequest: number;
}

type FitImageResult =
  | { kind: "original" }
  | { kind: "fitted"; copy: EncodedImage & { base64: string } }
  | { kind: "refused"; message: string };

/** Claude's 10 MB image limit applies to the base64 payload, not the decoded bytes. */
function sizeAtSend(provider: ModelRef["provider"], decodedBytes: number): number {
  return provider === "anthropic" ? Math.ceil(decodedBytes / 3) * 4 : decodedBytes;
}

export async function fitImageForSend(
  input: FitImageInput,
  encode: ImageEncoder = encodeImageWithCanvas,
): Promise<FitImageResult> {
  const maxBytes = imageMaxBytes(input.provider);
  const target = fitSize(
    input.width,
    input.height,
    input.provider,
    input.model,
    input.imagesInRequest,
  );
  const originalBytes = base64ToBytes(input.base64);
  const needsSize = target !== null;
  const needsBytes =
    maxBytes !== null && sizeAtSend(input.provider, originalBytes.length) > maxBytes;
  if (!needsSize && !needsBytes) return { kind: "original" };

  const providerName = fitTargetName(input.provider);
  if (maxBytes === null || providerName === null) return { kind: "original" };

  if (input.mediaType === "image/gif" && isAnimatedGif(originalBytes)) {
    return {
      kind: "refused",
      message: `This GIF is larger than ${providerName} accepts. Grapple can't resize animated images.`,
    };
  }

  const width = target?.width ?? input.width;
  const height = target?.height ?? input.height;
  const jpeg = input.mediaType === "image/jpeg";
  let encoded = await encode({
    bytes: originalBytes,
    sourceMediaType: input.mediaType,
    width,
    height,
    format: jpeg ? "image/jpeg" : "image/png",
    ...(jpeg ? { quality: 0.92 } : {}),
  });
  if (sizeAtSend(input.provider, encoded.bytes.length) > maxBytes) {
    encoded = await encode({
      bytes: originalBytes,
      sourceMediaType: input.mediaType,
      width,
      height,
      format: "image/jpeg",
      quality: 0.85,
    });
  }
  if (sizeAtSend(input.provider, encoded.bytes.length) > maxBytes) {
    const megabytes = Math.round(maxBytes / (1024 * 1024));
    return {
      kind: "refused",
      message: `This image is still over ${megabytes} MB after fitting it to ${providerName}'s size.`,
    };
  }
  return { kind: "fitted", copy: { ...encoded, base64: bytesToBase64(encoded.bytes) } };
}

interface SendImageStore {
  load: (sha256: string, ext: ImageExt) => Promise<string>;
  put: (base64: string) => Promise<{
    sha256: string;
    bytes: number;
    mediaType: string;
    ext: ImageExt;
  }>;
}

export interface PreparedImages {
  messages: Message[];
  refsById: Map<string, ImageRef[]>;
}

function sentImageFor(image: ImageRef, key: string): SentImage | null {
  const sent = image.sent?.[key];
  return sent === undefined ? null : cloneSentImage(sent);
}

function withSentImage(image: ImageRef, key: string, sent: SentImage): ImageRef {
  return {
    ...imageRefOf(image),
    sent: { ...(image.sent ?? {}), [key]: cloneSentImage(sent) },
  };
}

/**
 * Resolve every image in a request to the exact bytes it should send:
 * reuse a recorded fitted copy when the key matches, fit and store once otherwise.
 */
export async function prepareImagesForSend(
  messages: readonly Message[],
  model: ModelRef,
  store: SendImageStore,
  encode: ImageEncoder = encodeImageWithCanvas,
): Promise<PreparedImages> {
  const totalImages = messages.reduce((sum, message) => sum + (message.images?.length ?? 0), 0);
  const refsById = new Map<string, ImageRef[]>();
  const prepared: Message[] = [];

  for (const message of messages) {
    if (!message.images || message.images.length === 0) {
      prepared.push(message);
      continue;
    }
    const key = imageFitKey(model.provider, model.id, totalImages);
    const outImages: LoadedImage[] = [];
    const storedImages: ImageRef[] = [];
    for (const image of message.images) {
      const original = imageRefOf(image);
      const loaded = image as LoadedImage;
      if (key === null) {
        outImages.push(loaded);
        storedImages.push(original);
        continue;
      }
      const existing = sentImageFor(original, key);
      if (existing !== null) {
        let base64: string;
        try {
          base64 = await store.load(existing.sha256, existing.ext);
        } catch {
          throw new Error("Missing image");
        }
        const fitted: LoadedImage = {
          ...existing,
          name: original.name,
          base64,
          original,
          fitTo: fitTargetName(model.provider) ?? model.provider,
        };
        outImages.push(fitted);
        storedImages.push(original);
        continue;
      }
      const result = await fitImageForSend(
        {
          base64: loaded.base64,
          mediaType: original.mediaType,
          width: original.width,
          height: original.height,
          provider: model.provider,
          model: model.id,
          imagesInRequest: totalImages,
        },
        encode,
      );
      if (result.kind === "refused") throw new Error(result.message);
      if (result.kind === "original") {
        outImages.push(loaded);
        storedImages.push(original);
        continue;
      }
      const put = await store.put(result.copy.base64);
      const sent: SentImage = {
        sha256: put.sha256,
        ext: put.ext,
        mediaType: put.mediaType,
        bytes: put.bytes,
        width: result.copy.width,
        height: result.copy.height,
      };
      const updatedOriginal = withSentImage(original, key, sent);
      outImages.push({
        ...sent,
        name: original.name,
        base64: result.copy.base64,
        original: updatedOriginal,
        fitTo: fitTargetName(model.provider) ?? model.provider,
      });
      storedImages.push(updatedOriginal);
    }
    refsById.set(message.id, storedImages);
    prepared.push({ ...message, images: outImages });
  }

  return { messages: prepared, refsById };
}
