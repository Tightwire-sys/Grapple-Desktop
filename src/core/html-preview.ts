/** Added before an .html file's text inside the sandboxed Page iframe. */
import { baseName } from "./paths";

export const HTML_PREVIEW_PREFIX = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:"><base target="_blank">`;

/** True for .html and .htm files, which can open as an HTML page. */
export function isHtmlName(name: string): boolean {
  const lower = baseName(name).toLowerCase();
  return lower.endsWith(".html") || lower.endsWith(".htm");
}

export interface LocalStylesheet {
  href: string;
  path: string;
}

const LINK_TOKEN =
  /<!--[\s\S]*?-->|<script\b[^>]*>[\s\S]*?<\/script\s*>|<link\b([^>]*)>/gi;

function parseAttributes(raw: string): Map<string, string> {
  const attrs = new Map<string, string>();
  const pattern = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(raw)) !== null) {
    const name = (match[1] ?? "").toLowerCase();
    if (name.length === 0 || attrs.has(name)) continue;
    attrs.set(name, match[2] ?? match[3] ?? match[4] ?? "");
  }
  return attrs;
}

function isStylesheet(attrs: Map<string, string>): boolean {
  return (attrs.get("rel") ?? "").toLowerCase().split(/\s+/).includes("stylesheet");
}

function escapeAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function resolveStylesheetPath(href: string, pagePath: string): string | null {
  if (href.length === 0 || href.includes("\\")) return null;
  if (href.startsWith("/")) return null;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(href)) return null;
  const cut = href.search(/[?#]/);
  let pathPart = cut === -1 ? href : href.slice(0, cut);
  if (pathPart.length === 0) return null;
  try {
    pathPart = decodeURIComponent(pathPart);
  } catch {
    return null;
  }
  if (pathPart.length === 0 || pathPart.includes("\\") || pathPart.startsWith("/")) return null;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(pathPart)) return null;
  const last = pathPart.slice(pathPart.lastIndexOf("/") + 1);
  if (!last.toLowerCase().endsWith(".css")) return null;

  const pageParts = pagePath.split("/");
  const resolved = pageParts.slice(0, -1);
  const rootDepth = pagePath.startsWith("@") ? 1 : resolved.length > 0 ? 1 : 0;
  for (const part of pathPart.split("/")) {
    if (part.length === 0 || part === ".") continue;
    if (part === "..") {
      if (resolved.length <= rootDepth) return null;
      resolved.pop();
      continue;
    }
    resolved.push(part);
  }
  if (resolved.some((part) => part.toLowerCase() === ".grapple")) return null;
  return resolved.join("/");
}

/** The linked style sheets a page can load, in page order. */
export function localStylesheets(html: string, pagePath: string): LocalStylesheet[] {
  const sheets: LocalStylesheet[] = [];
  for (const match of html.matchAll(LINK_TOKEN)) {
    const attrsRaw = match[1];
    if (attrsRaw === undefined) continue;
    const attrs = parseAttributes(attrsRaw);
    if (!isStylesheet(attrs)) continue;
    const href = (attrs.get("href") ?? "").trim();
    const path = resolveStylesheetPath(href, pagePath);
    if (path !== null) sheets.push({ href, path });
  }
  return sheets;
}

/** The exact srcdoc: the preview prefix followed by the file's text, with read sheets inlined. */
export function htmlPreviewDoc(text: string, sheets?: Record<string, string>): string {
  if (sheets === undefined || Object.keys(sheets).length === 0) {
    return HTML_PREVIEW_PREFIX + text;
  }
  const replaced = text.replace(
    LINK_TOKEN,
    (whole: string, attrsRaw: string | undefined): string => {
      if (attrsRaw === undefined) return whole;
      const attrs = parseAttributes(attrsRaw);
      if (!isStylesheet(attrs)) return whole;
      const href = (attrs.get("href") ?? "").trim();
      if (!Object.prototype.hasOwnProperty.call(sheets, href)) return whole;
      const css = (sheets[href] ?? "").replace(/<\/style/gi, () => "<\\/style");
      const media = attrs.get("media");
      const mediaAttr = media === undefined ? "" : ` media="${escapeAttribute(media)}"`;
      return `<style${mediaAttr}>${css}</style>`;
    },
  );
  return HTML_PREVIEW_PREFIX + replaced;
}
