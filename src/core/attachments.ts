import { ANTHROPIC_PDF_MAX_PAGES, ATTACH_TEXT_EXTENSIONS } from "./config";
import { estimateFileTokens } from "./cost";
import type {
  FileExt,
  FileKind,
  FileRef,
  LoadedFile,
  Message,
  ProviderId,
  ReceiptFile,
} from "./types";

export const SCANNED_PDF_REASON =
  "This PDF has no text layer. Claude can read it; this model can't.";

export interface PendingFile {
  name: string;
  bytes: number;
  /** Lowercase extension without the dot, for the tile and error text (e.g. "csv", "zip"). */
  ext: string;
  /** The store extension once the file is sendable: pdf, docx or txt. */
  storedExt?: FileExt;
  kind: FileKind | "bad";
  pages?: number;
  lines?: number;
  libraryPath?: string;
  pasted?: boolean;
  sha256?: string;
  base64?: string;
  text?: string;
  hasText?: boolean;
  /** Intrinsic reason the file can't be sent (unsupported kind or too long). */
  reason?: string;
}

export function extensionOf(name: string): string {
  const base = name.split("/").pop() ?? name;
  const dot = base.lastIndexOf(".");
  return dot > 0 && dot < base.length - 1 ? base.slice(dot + 1).toLowerCase() : "";
}

export function isImageExtensionName(name: string): boolean {
  return ["png", "jpg", "jpeg", "gif", "webp"].includes(extensionOf(name));
}

export function isAttachTextExtension(extOrName: string): boolean {
  const lower = extOrName.toLowerCase();
  const ext = lower.includes(".") && !lower.startsWith(".")
    ? `.${extensionOf(lower)}`
    : lower.startsWith(".")
      ? lower
      : `.${lower}`;
  return (ATTACH_TEXT_EXTENSIONS as readonly string[]).includes(ext);
}

/** `--- page N of T ---` markers matching read_file's document format. */
export function pageMarkedText(pages: readonly string[]): string {
  return pages
    .map((page, index) => `--- page ${index + 1} of ${pages.length} ---\n${page}`)
    .join("\n");
}

export function lineCount(text: string): number {
  if (text.length === 0) return 0;
  const lines = text.split(/\r\n|\r|\n/);
  if (text.endsWith("\n") || text.endsWith("\r")) lines.pop();
  return lines.length;
}

function pageWord(count: number): string {
  return count === 1 ? "page" : "pages";
}

function lineWord(count: number): string {
  return count === 1 ? "line" : "lines";
}

export function fileMetaLine(
  file: Pick<FileRef, "kind" | "pages" | "lines">,
): string {
  if (file.kind === "text") {
    const lines = file.lines ?? 0;
    return `${lines} ${lineWord(lines)}`;
  }
  const pages = file.pages ?? 0;
  return `${pages} ${pageWord(pages)}`;
}

function fileHasText(file: Pick<LoadedFile, "text" | "hasText">): boolean {
  return file.hasText ?? (file.text ?? "").trim().length > 0;
}

/** The exact text content part for a PDF (as text), Word file or text/code file. */
export function fileTextPart(file: LoadedFile): string {
  const meta =
    file.kind === "text"
      ? `${file.lines ?? 0} ${lineWord(file.lines ?? 0)}`
      : `${file.pages ?? 0} ${pageWord(file.pages ?? 0)}`;
  return `[Attached file: ${file.name}, ${meta}]\n${file.text ?? ""}`;
}

export function fileSentAsPdf(file: Pick<FileRef, "kind" | "pages">): boolean {
  return file.kind === "pdf" && (file.pages ?? 0) <= ANTHROPIC_PDF_MAX_PAGES;
}

function fileSentAs(
  file: Pick<FileRef, "kind" | "pages">,
  provider: ProviderId,
): "pdf" | "text" {
  return provider === "anthropic" && fileSentAsPdf(file) ? "pdf" : "text";
}

/** A scanned PDF is fine for Claude as a document, refused when it would be sent as text. */
export function attachmentProblem(
  file: LoadedFile,
  provider: ProviderId,
): string | null {
  if (file.kind !== "pdf") return null;
  const asPdf = provider === "anthropic" && fileSentAsPdf(file);
  if (!asPdf && !fileHasText(file)) return SCANNED_PDF_REASON;
  return null;
}

export function pendingFileLoaded(file: PendingFile): LoadedFile {
  return {
    sha256: file.sha256 ?? "",
    ext: file.storedExt ?? "txt",
    name: file.name,
    bytes: file.bytes,
    kind: file.kind === "bad" ? "text" : file.kind,
    ...(file.pages === undefined ? {} : { pages: file.pages }),
    ...(file.lines === undefined ? {} : { lines: file.lines }),
    ...(file.libraryPath === undefined ? {} : { libraryPath: file.libraryPath }),
    ...(file.base64 === undefined ? {} : { base64: file.base64 }),
    ...(file.text === undefined ? {} : { text: file.text }),
    ...(file.hasText === undefined ? {} : { hasText: file.hasText }),
  };
}

/** The intrinsic reason a pending file can't be sent, including model-dependent scanned PDFs. */
export function pendingFileProblem(
  file: PendingFile,
  provider: ProviderId | null,
): string | null {
  if (file.reason !== undefined) return file.reason;
  if (file.kind === "bad") {
    return `Grapple can't read .${file.ext || "file"}`;
  }
  if (provider === null) return null;
  return attachmentProblem(pendingFileLoaded(file), provider);
}

export function pendingFileRef(file: PendingFile): FileRef | null {
  if (
    file.kind === "bad" ||
    file.reason !== undefined ||
    file.sha256 === undefined ||
    file.storedExt === undefined
  ) {
    return null;
  }
  return {
    sha256: file.sha256,
    ext: file.storedExt,
    name: file.name,
    bytes: file.bytes,
    kind: file.kind,
    ...(file.pages === undefined ? {} : { pages: file.pages }),
    ...(file.lines === undefined ? {} : { lines: file.lines }),
    ...(file.libraryPath === undefined ? {} : { libraryPath: file.libraryPath }),
    ...(file.pasted === true ? { pasted: true } : {}),
  };
}

/** Metadata only: drops runtime base64, extracted text and any unknown fields. */
export function storedFileRef(file: FileRef): FileRef {
  return {
    sha256: file.sha256,
    ext: file.ext,
    name: file.name,
    bytes: file.bytes,
    kind: file.kind,
    ...(file.pages === undefined ? {} : { pages: file.pages }),
    ...(file.lines === undefined ? {} : { lines: file.lines }),
    ...(file.libraryPath === undefined ? {} : { libraryPath: file.libraryPath }),
    ...(file.notSaved === true ? { notSaved: true } : {}),
  };
}

export function receiptFilesFor(
  messages: readonly Message[],
  provider: ProviderId,
): ReceiptFile[] {
  const out: ReceiptFile[] = [];
  for (const message of messages) {
    for (const file of message.files ?? []) {
      const loaded = file as LoadedFile;
      out.push({
        sha256: loaded.sha256,
        ext: loaded.ext,
        name: loaded.name,
        bytes: loaded.bytes,
        kind: loaded.kind,
        ...(loaded.pages === undefined ? {} : { pages: loaded.pages }),
        ...(loaded.lines === undefined ? {} : { lines: loaded.lines }),
        ...(loaded.text === undefined
          ? {}
          : { tokens: estimateFileTokens(loaded, provider) }),
        sentAs: fileSentAs(loaded, provider),
      });
    }
  }
  return out;
}
