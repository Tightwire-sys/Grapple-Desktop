import {
  FILE_DOC_MAX_BYTES,
  FILE_IMAGE_MAX_BYTES,
  RENDER_PAGE_MAX_PX,
} from "../../core/config";
import { bytesToBase64, imageSize, sniffImage } from "../../core/images";
import { libraryReadBytes } from "../../ipc/library";
import { linkReadBytes } from "../../ipc/links";

interface ReadDocumentResult {
  pages: string[];
  noPageBreaks?: boolean;
}

interface RenderedPage {
  mediaType: string;
  base64: string;
  width: number;
  height: number;
  pages: number;
}

function localName(element: Element): string {
  return element.localName || element.nodeName.split(":").pop() || element.nodeName;
}

async function loadPdf(bytes: ArrayBuffer) {
  const pdfjs = await import("pdfjs-dist");
  let worker: Worker | null = null;
  if (typeof Worker !== "undefined") {
    worker = new Worker(new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url), {
      type: "module",
    });
    pdfjs.GlobalWorkerOptions.workerPort = worker;
  }
  const params = {
    data: new Uint8Array(bytes).slice(),
    isEvalSupported: false,
    enableXfa: false,
    useSystemFonts: true,
    useWasm: false,
  } as Parameters<typeof pdfjs.getDocument>[0] & { isEvalSupported: boolean };
  const loadingTask = pdfjs.getDocument(params);
  const doc = await loadingTask.promise;
  return {
    doc,
    cleanup: async () => {
      try {
        await loadingTask.destroy();
      } catch {
        // Already gone.
      }
      worker?.terminate();
    },
  };
}

/** One named embedded attachment from a PDF, decoded as bytes, or null when absent. */
export async function readPdfAttachment(
  bytes: ArrayBuffer,
  name: string,
): Promise<Uint8Array | null> {
  const { doc, cleanup } = await loadPdf(bytes);
  try {
    const attachments = await doc.getAttachments();
    let id: string | null = null;
    if (attachments !== null && typeof attachments !== "object") return null;
    if (attachments instanceof Map) {
      if (attachments.has(name)) id = name;
      else {
        for (const [key, value] of attachments) {
          const entry = value as { filename?: unknown; rawFilename?: unknown };
          if (entry.filename === name || entry.rawFilename === name) {
            id = key;
            break;
          }
        }
      }
    } else if (attachments !== null) {
      const record = attachments as Record<string, unknown>;
      if (Object.prototype.hasOwnProperty.call(record, name)) id = name;
      else {
        for (const [key, value] of Object.entries(record)) {
          const entry = value as { filename?: unknown; rawFilename?: unknown };
          if (entry?.filename === name || entry?.rawFilename === name) {
            id = key;
            break;
          }
        }
      }
    }
    if (id === null) return null;
    const content = await doc.getAttachmentContent(id);
    return content === null ? null : new Uint8Array(content);
  } finally {
    await cleanup();
  }
}

async function readPdfPages(bytes: ArrayBuffer): Promise<ReadDocumentResult> {
  const { doc, cleanup } = await loadPdf(bytes);
  try {
    const pages: string[] = [];
    for (let number = 1; number <= doc.numPages; number += 1) {
      const page = await doc.getPage(number);
      const content = (await page.getTextContent()) as {
        items: Array<{ str?: string; hasEOL?: boolean }>;
      };
      let text = "";
      for (const item of content.items) {
        if (typeof item.str === "string") text += item.str;
        if (item.hasEOL === true) text += "\n";
      }
      pages.push(text);
    }
    return { pages };
  } finally {
    await cleanup();
  }
}

function isPageBreak(element: Element): boolean {
  if (localName(element) !== "br") return false;
  const type = element.getAttribute("w:type") ?? element.getAttribute("type");
  return type === "page";
}

function paragraphTokens(paragraph: Element): Array<{ page: true } | { text: string }> {
  const tokens: Array<{ page: true } | { text: string }> = [];
  function walk(element: Element): void {
    const name = localName(element);
    if (name === "p" && element !== paragraph) return;
    if (name === "t") {
      tokens.push({ text: element.textContent ?? "" });
      return;
    }
    if (name === "tab") {
      tokens.push({ text: "\t" });
      return;
    }
    if (name === "br") {
      tokens.push(isPageBreak(element) ? { page: true } : { text: "\n" });
      return;
    }
    if (name === "lastRenderedPageBreak") {
      tokens.push({ page: true });
      return;
    }
    for (const child of Array.from(element.childNodes)) {
      if (child.nodeType === 1) walk(child as Element);
    }
  }
  for (const child of Array.from(paragraph.childNodes)) {
    if (child.nodeType === 1) walk(child as Element);
  }
  return tokens;
}

function cellText(cell: Element): string {
  const parts: string[] = [];
  for (const child of Array.from(cell.childNodes)) {
    if (child.nodeType !== 1) continue;
    const element = child as Element;
    if (localName(element) === "p") {
      let text = "";
      for (const token of paragraphTokens(element)) {
        if ("text" in token) text += token.text;
      }
      if (text.length > 0) parts.push(text);
    }
  }
  return parts.join(" ");
}

function findBody(element: Element): Element | null {
  if (localName(element) === "body") return element;
  for (const child of Array.from(element.childNodes)) {
    if (child.nodeType !== 1) continue;
    const found = findBody(child as Element);
    if (found !== null) return found;
  }
  return null;
}

function parseDocxXml(xml: string): ReadDocumentResult {
  const parsed = new DOMParser().parseFromString(xml, "application/xml");
  const root = parsed.documentElement;
  const body = findBody(root);
  if (body === null) return { pages: [""], noPageBreaks: true };
  const pagesLines: string[][] = [[]];
  let anyMarker = false;
  const pushLine = (line: string): void => {
    if (line.length === 0) return;
    pagesLines[pagesLines.length - 1]!.push(line);
  };
  const newPage = (): void => {
    anyMarker = true;
    if (pagesLines[pagesLines.length - 1]!.length === 0) return;
    pagesLines.push([]);
  };
  for (const child of Array.from(body.childNodes)) {
    if (child.nodeType !== 1) continue;
    const element = child as Element;
    const name = localName(element);
    if (name === "p") {
      let line = "";
      for (const token of paragraphTokens(element)) {
        if ("page" in token) {
          if (line.length > 0) {
            pushLine(line);
            line = "";
          }
          newPage();
        } else {
          line += token.text;
        }
      }
      if (line.length > 0) pushLine(line);
    } else if (name === "tbl") {
      for (const row of Array.from(element.childNodes)) {
        if (row.nodeType !== 1 || localName(row as Element) !== "tr") continue;
        const cells: string[] = [];
        for (const cell of Array.from(row.childNodes)) {
          if (cell.nodeType !== 1 || localName(cell as Element) !== "tc") continue;
          cells.push(cellText(cell as Element));
        }
        pushLine(cells.join(" | "));
      }
    }
  }
  const pages = pagesLines.map((lines) => lines.join("\n"));
  return {
    pages: pages.length === 0 ? [""] : pages,
    noPageBreaks: !anyMarker,
  };
}

async function readDocxPages(bytes: ArrayBuffer): Promise<ReadDocumentResult> {
  const JSZip = (await import("jszip")).default;
  const zip = await JSZip.loadAsync(bytes);
  const documentXml = zip.file("word/document.xml");
  if (documentXml === null) throw new Error("This Word file has no document text.");
  return parseDocxXml(await documentXml.async("string"));
}

function startsWithPdf(bytes: ArrayBuffer): boolean {
  const raw = new Uint8Array(bytes);
  return (
    raw.length >= 5 &&
    raw[0] === 0x25 &&
    raw[1] === 0x50 &&
    raw[2] === 0x44 &&
    raw[3] === 0x46 &&
    raw[4] === 0x2d
  );
}

/**
 * Page text for a PDF or Word file. A string path reads through the library byte bridge;
 * ArrayBuffer bytes are used directly for stored attachments.
 */
export async function readDocument(
  pathOrBytes: string | ArrayBuffer,
  kind?: "pdf" | "docx",
  project?: string,
  options?: { download?: boolean },
): Promise<ReadDocumentResult> {
  if (typeof pathOrBytes === "string") {
    const noDownload = options?.download === false ? { download: false } : undefined;
    const bytes = pathOrBytes.startsWith("@")
      ? noDownload === undefined
        ? await linkReadBytes(project ?? "", pathOrBytes, FILE_DOC_MAX_BYTES)
        : await linkReadBytes(project ?? "", pathOrBytes, FILE_DOC_MAX_BYTES, noDownload)
      : noDownload === undefined
        ? await libraryReadBytes(pathOrBytes, FILE_DOC_MAX_BYTES)
        : await libraryReadBytes(pathOrBytes, FILE_DOC_MAX_BYTES, noDownload);
    const lower = pathOrBytes.toLowerCase();
    if (lower.endsWith(".pdf")) return readPdfPages(bytes);
    return readDocxPages(bytes);
  }
  const resolved = kind ?? (startsWithPdf(pathOrBytes) ? "pdf" : "docx");
  if (resolved === "pdf") return readPdfPages(pathOrBytes);
  return readDocxPages(pathOrBytes);
}

function canvasPng(
  width: number,
  height: number,
): { canvas: HTMLCanvasElement; context: CanvasRenderingContext2D } {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  const context = canvas.getContext("2d");
  if (context === null) throw new Error("Couldn't prepare the page image.");
  return { canvas, context };
}

async function renderPdfPage(bytes: ArrayBuffer, page: number): Promise<RenderedPage> {
  const { doc, cleanup } = await loadPdf(bytes);
  try {
    const pages = doc.numPages;
    if (!Number.isInteger(page) || page < 1 || page > pages) {
      throw { kind: "bad_range", pages };
    }
    const pdfPage = await doc.getPage(page);
    const base = pdfPage.getViewport({ scale: 1 });
    const longSide = Math.max(base.width, base.height);
    const scale = longSide > RENDER_PAGE_MAX_PX ? RENDER_PAGE_MAX_PX / longSide : 1;
    const viewport = pdfPage.getViewport({ scale });
    const { canvas } = canvasPng(viewport.width, viewport.height);
    await pdfPage.render({ canvas, viewport } as Parameters<typeof pdfPage.render>[0]).promise;
    const dataUrl = canvas.toDataURL("image/png");
    const base64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
    return {
      mediaType: "image/png",
      base64,
      width: canvas.width,
      height: canvas.height,
      pages,
    };
  } finally {
    await cleanup();
  }
}

async function renderImageFile(bytes: ArrayBuffer): Promise<RenderedPage> {
  const raw = new Uint8Array(bytes);
  const type = sniffImage(raw);
  if (type === null) throw { kind: "not_text" };
  const known = imageSize(raw);
  if (known !== null && Math.max(known.width, known.height) <= RENDER_PAGE_MAX_PX) {
    return {
      mediaType: type.mediaType,
      base64: bytesToBase64(raw),
      width: known.width,
      height: known.height,
      pages: 1,
    };
  }
  const blob = new Blob([raw], { type: type.mediaType });
  const bitmap = await createImageBitmap(blob, { imageOrientation: "from-image" });
  try {
    const longSide = Math.max(bitmap.width, bitmap.height);
    const scale = longSide > RENDER_PAGE_MAX_PX ? RENDER_PAGE_MAX_PX / longSide : 1;
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    if (scale === 1 && known === null) {
      return {
        mediaType: type.mediaType,
        base64: bytesToBase64(raw),
        width: bitmap.width,
        height: bitmap.height,
        pages: 1,
      };
    }
    const { canvas, context } = canvasPng(width, height);
    context.drawImage(bitmap, 0, 0, width, height);
    const dataUrl = canvas.toDataURL("image/png");
    return {
      mediaType: "image/png",
      base64: dataUrl.slice(dataUrl.indexOf(",") + 1),
      width: canvas.width,
      height: canvas.height,
      pages: 1,
    };
  } finally {
    bitmap.close();
  }
}

/** Render one PDF page or image file for render_page. */
export async function renderPage(path: string, page: number): Promise<RenderedPage> {
  const lower = path.toLowerCase();
  if (lower.endsWith(".pdf")) {
    const bytes = await libraryReadBytes(path, FILE_DOC_MAX_BYTES);
    return renderPdfPage(bytes, page);
  }
  const bytes = await libraryReadBytes(path, FILE_IMAGE_MAX_BYTES);
  return renderImageFile(bytes);
}
