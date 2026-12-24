import JSZip from "jszip";
import { docxParts } from "../../core/documents/docx";
import {
  EMBEDDED_PDF_ATTACHMENT,
  EMBEDDED_SOURCE_PATH,
  isEmbeddedSourceFresh,
  parseEmbeddedSource,
} from "../../core/documents/embedded";
import { parseMarkdown } from "../../core/documents/markdown";
import { typstSource } from "../../core/documents/typst";
import { pdfBuild } from "../../ipc/documents";
import { toArrayBuffer } from "./attachments";
import { readPdfAttachment } from "./doc-tools";

const FIXED_DATE = new Date(1980, 0, 1, 0, 0, 0);

/** Zip the Word package parts. Fixed dates and DEFLATE keep the same parts byte-identical. */
export async function buildDocx(parts: Record<string, string>): Promise<Uint8Array> {
  const zip = new JSZip();
  for (const name of Object.keys(parts).sort()) {
    zip.file(name, parts[name] ?? "", { date: FIXED_DATE, createFolders: false });
  }
  return zip.generateAsync({
    type: "uint8array",
    compression: "DEFLATE",
    compressionOptions: { level: 6 },
    platform: "DOS",
  });
}

/** Parse Markdown, then build a Word package or compile a PDF through Rust. */
export async function buildDocument(
  format: "docx" | "pdf",
  source: string,
  title: string,
): Promise<Uint8Array> {
  const model = parseMarkdown(source);
  if (format === "docx") return buildDocx(docxParts(model, { title, source }));
  if (format === "pdf") return pdfBuild(typstSource(model, { title, source }));
  throw new Error("That document format can't be built.");
}

/** Read the hidden Markdown source a Grapple document carries, and whether it still matches the document. */
export async function readDocumentSource(
  path: string,
  bytes: Uint8Array,
): Promise<{ source: string; fresh: boolean } | null> {
  const lower = path.toLowerCase();
  if (lower.endsWith(".docx")) {
    const zip = await JSZip.loadAsync(bytes);
    const sourcePart = zip.file(EMBEDDED_SOURCE_PATH);
    if (sourcePart === null) return null;
    const parsed = parseEmbeddedSource(await sourcePart.async("string"));
    if (parsed === null) return null;
    const documentPart = zip.file("word/document.xml");
    const documentXml = documentPart === null ? new Uint8Array() : await documentPart.async("uint8array");
    return { source: parsed.source, fresh: isEmbeddedSourceFresh(parsed, documentXml) };
  }
  if (lower.endsWith(".pdf")) {
    const attachment = await readPdfAttachment(toArrayBuffer(bytes), EMBEDDED_PDF_ATTACHMENT);
    if (attachment === null) return null;
    return { source: new TextDecoder().decode(attachment), fresh: true };
  }
  return null;
}
