export type DocumentFormat = "docx" | "pdf";

/** The document format a file name asks for, or null for anything else. */
export function documentFormat(name: string): DocumentFormat | null {
  if (name.endsWith(".docx")) return "docx";
  if (name.endsWith(".pdf")) return "pdf";
  return null;
}

/** The Markdown source that sits beside a document: dir/name.docx → dir/name.md. */
export function sourcePathFor(docPath: string): string {
  const format = documentFormat(docPath);
  if (format === null) return docPath;
  return `${docPath.slice(0, -(format.length + 1))}.md`;
}

/** The first line of a source file, naming the document it builds. */
export function markerLine(docName: string): string {
  return `<!-- grapple: builds ${docName} -->`;
}

/**
 * The document name a source builds, only when the first line is exactly the marker,
 * the name ends in .docx or .pdf and has no slash. Otherwise null.
 */
export function readMarker(text: string): string | null {
  const first = text.replace(/\r\n|\r/g, "\n").split("\n", 1)[0] ?? "";
  const match = /^<!-- grapple: builds (.+) -->$/.exec(first);
  if (match === null) return null;
  const name = match[1] ?? "";
  const format = documentFormat(name);
  if (format === null || name.length === format.length + 1 || name.includes("/")) {
    return null;
  }
  return name;
}

/** The Markdown after a legacy stage 66 marker line. */
export function stripMarkerLine(text: string): string {
  const newline = text.indexOf("\n");
  if (newline !== -1) return text.slice(newline + 1);
  const carriage = text.indexOf("\r");
  return carriage !== -1 ? text.slice(carriage + 1) : "";
}
