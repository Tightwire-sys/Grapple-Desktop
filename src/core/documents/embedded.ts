import { sha256Hex } from "../sha256";

const encoder = new TextEncoder();

/** The hidden Word part that carries the Markdown source. */
export const EMBEDDED_SOURCE_PATH = "grapple/source.md";
/** The hidden PDF attachment name that carries the Markdown source. */
export const EMBEDDED_PDF_ATTACHMENT = "grapple-source.md";

export const DOCUMENT_FROM_SOURCE_LINE =
  "Grapple made this document from this Markdown. To change it, use edit_file or replace_file on this path.";

export const DOCUMENT_STALE_SOURCE_LINE =
  "This document was changed outside Grapple, so edit_file can't change it. To rewrite it, use replace_file with the complete Markdown.";

function documentBytes(documentXml: string | Uint8Array): Uint8Array {
  return typeof documentXml === "string" ? encoder.encode(documentXml) : documentXml;
}

/** The first line of the embedded source part, with the sha256 of the Word body XML */
export function embeddedSourceHeader(documentXml: string | Uint8Array): string {
  return `<!-- grapple: source v1 sha256=${sha256Hex(documentBytes(documentXml))} -->`;
}

/** The whole grapple/source.md part: the header line, then the exact Markdown. */
export function buildEmbeddedSource(
  source: string,
  documentXml: string | Uint8Array,
): string {
  return `${embeddedSourceHeader(documentXml)}\n${source}`;
}

/** Parse the header line and return the hash and the Markdown after that line. */
export function parseEmbeddedSource(
  text: string,
): { hash: string; source: string } | null {
  const match = /^<!-- grapple: source v1 sha256=([0-9a-f]{64}) -->(?:\r?\n|$)/.exec(text);
  if (match === null) return null;
  return { hash: match[1] ?? "", source: text.slice(match[0].length) };
}

/** True when the stored hash still matches these Word body XML bytes */
export function isEmbeddedSourceFresh(
  parsed: { hash: string },
  documentXml: string | Uint8Array,
): boolean {
  return parsed.hash === sha256Hex(documentBytes(documentXml));
}
