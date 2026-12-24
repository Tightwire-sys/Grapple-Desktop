import {
  extensionOf,
  isAttachTextExtension,
  lineCount,
  pageMarkedText,
  type PendingFile,
} from "../../core/attachments";
import {
  ATTACH_FILE_MAX_BYTES,
  ATTACH_TEXT_MAX_TOKENS,
} from "../../core/config";
import { formatTokenEstimate, estimateTextTokens } from "../../core/cost";
import { base64ToBytes, sniffImage } from "../../core/images";
import type { FileRef, LoadedFile } from "../../core/types";
import { readDocument } from "./doc-tools";

interface PendingInput {
  name: string;
  base64: string;
  libraryPath?: string;
  pasted?: boolean;
}

export const MISSING_FILE_DATA = "An attached file is missing its data.";

export function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function startsWithPdf(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 5 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46 &&
    bytes[4] === 0x2d
  );
}

function decodeText(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function tooLongReason(text: string): string | null {
  const tokens = estimateTextTokens(text);
  if (tokens <= ATTACH_TEXT_MAX_TOKENS) return null;
  return `Too long to send: ${formatTokenEstimate(tokens)} tokens`;
}

interface ClassifiedFile {
  file: PendingFile;
  /** True when the bytes passed basic validation and belong in the attachment store. */
  sendable: boolean;
}

/** Classify and extract a non-image attachment; images are recognized by sniffImage first. */
export async function classifyAttachmentFile(input: PendingInput): Promise<ClassifiedFile> {
  const bytes = base64ToBytes(input.base64);
  const ext = extensionOf(input.name);
  const base: Pick<PendingFile, "name" | "bytes" | "ext" | "libraryPath" | "pasted" | "base64"> = {
    name: input.name,
    bytes: bytes.length,
    ext: ext || "file",
    ...(input.libraryPath === undefined ? {} : { libraryPath: input.libraryPath }),
    ...(input.pasted === true ? { pasted: true } : {}),
    base64: input.base64,
  };

  const bad = (reason: string): ClassifiedFile => ({
    file: { ...base, kind: "bad", reason },
    sendable: false,
  });

  if (bytes.length > ATTACH_FILE_MAX_BYTES) {
    return bad("This file is over 20 MB.");
  }
  if (sniffImage(bytes) !== null) {
    // Callers route images before this point.
    return bad("This image is over 20 MB.");
  }

  const lowerExt = ext.toLowerCase();
  if (startsWithPdf(bytes)) {
    let pages: string[];
    try {
      ({ pages } = await readDocument(toArrayBuffer(bytes), "pdf"));
    } catch {
      return bad("Grapple can't read .pdf");
    }
    const text = pageMarkedText(pages);
    const reason = tooLongReason(text);
    const file: PendingFile = {
      ...base,
      ext: "pdf",
      storedExt: "pdf",
      kind: "pdf",
      pages: pages.length,
      text,
      hasText: pages.some((page) => page.trim().length > 0),
      ...(reason === null ? {} : { reason }),
    };
    return { file, sendable: reason === null };
  }

  if (lowerExt === "docx") {
    let pages: string[];
    try {
      ({ pages } = await readDocument(toArrayBuffer(bytes), "docx"));
    } catch {
      return bad("Grapple can't read .docx");
    }
    const text = pageMarkedText(pages);
    const reason = tooLongReason(text);
    const file: PendingFile = {
      ...base,
      storedExt: "docx",
      kind: "docx",
      pages: pages.length,
      text,
      hasText: pages.some((page) => page.trim().length > 0),
      ...(reason === null ? {} : { reason }),
    };
    return { file, sendable: reason === null };
  }

  if (isAttachTextExtension(lowerExt)) {
    const text = decodeText(bytes);
    if (text === null) return bad(`Grapple can't read .${lowerExt || "file"}`);
    const reason = tooLongReason(text);
    const file: PendingFile = {
      ...base,
      storedExt: "txt",
      kind: "text",
      lines: lineCount(text),
      text,
      hasText: text.trim().length > 0,
      ...(reason === null ? {} : { reason }),
    };
    return { file, sendable: reason === null };
  }

  return bad(`Grapple can't read .${lowerExt || "file"}`);
}

/** Rebuild a stored file's loaded bytes and extracted text before every send. */
export async function loadStoredFile(
  file: FileRef,
  base64: string,
): Promise<LoadedFile> {
  const bytes = base64ToBytes(base64);
  if (file.kind === "text" || file.ext === "txt") {
    const text = decodeText(bytes);
    if (text === null) throw new Error(MISSING_FILE_DATA);
    return { ...file, base64, text, lines: lineCount(text), hasText: text.trim().length > 0 };
  }
  let pages: string[];
  try {
    ({ pages } = await readDocument(
      toArrayBuffer(bytes),
      file.kind === "pdf" || file.ext === "pdf" ? "pdf" : "docx",
    ));
  } catch {
    throw new Error(MISSING_FILE_DATA);
  }
  return {
    ...file,
    base64,
    text: pageMarkedText(pages),
    hasText: pages.some((page) => page.trim().length > 0),
    pages: pages.length,
  };
}

