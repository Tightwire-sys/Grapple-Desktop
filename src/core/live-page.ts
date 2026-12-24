import { LIVE_PAGE_LINK_MAX } from "./config";

export type SharedLibrary = "chart" | "d3" | "tailwind";

export interface SurfaceColor {
  r: number;
  g: number;
  b: number;
}

function byteOf(value: number): number {
  return Math.min(255, Math.max(0, Math.round(value)));
}

/** A computed CSS color as three whole 0–255 numbers, or null when it isn't one we know. */
export function parseSurfaceColor(raw: string): SurfaceColor | null {
  const match = /^\s*([a-z]+)\(([^)]*)\)\s*$/i.exec(raw);
  if (match === null) return null;
  const name = (match[1] ?? "").toLowerCase();
  const inner = (match[2] ?? "").trim();
  if (name === "color") {
    const parts = inner.split(/\s+/);
    if (parts.length !== 4 || parts[0]?.toLowerCase() !== "srgb") return null;
    const values = parts.slice(1).map((part) => Number(part));
    if (values.some((value) => !Number.isFinite(value))) return null;
    return {
      r: byteOf((values[0] ?? 0) * 255),
      g: byteOf((values[1] ?? 0) * 255),
      b: byteOf((values[2] ?? 0) * 255),
    };
  }
  if (name === "rgb" || name === "rgba") {
    const parts = inner.split(",").map((part) => part.trim());
    const wanted = name === "rgb" ? 3 : 4;
    if (parts.length !== wanted || parts.some((part) => part.length === 0)) return null;
    const values = parts.map((part) => Number(part));
    if (values.some((value) => !Number.isFinite(value))) return null;
    if (name === "rgba" && values[3] !== 1) return null;
    return {
      r: byteOf(values[0] ?? 0),
      g: byteOf(values[1] ?? 0),
      b: byteOf(values[2] ?? 0),
    };
  }
  return null;
}

export interface LivePageDoc {
  text: string;
  missing: string[];
}

export type PageKey =
  | "n"
  | "t"
  | "k"
  | ","
  | "w"
  | "1"
  | "2"
  | "3"
  | "4"
  | "5"
  | "6"
  | "7"
  | "8"
  | "9"
  | "["
  | "]";

const TOKEN =
  /<!--[\s\S]*?-->|<script\b([^>]*)>([\s\S]*?)<\/script\s*>|<link\b([^>]*)>/gi;

interface Attr {
  name: string;
  value: string | null;
  quote: '"' | "'" | "";
}

function parseAttributes(raw: string): Attr[] {
  const attrs: Attr[] = [];
  const seen = new Set<string>();
  const pattern = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(raw)) !== null) {
    const name = match[1] ?? "";
    const lower = name.toLowerCase();
    if (name.length === 0 || seen.has(lower)) continue;
    seen.add(lower);
    if (match[2] !== undefined) attrs.push({ name, value: match[2], quote: '"' });
    else if (match[3] !== undefined) attrs.push({ name, value: match[3], quote: "'" });
    else if (match[4] !== undefined) attrs.push({ name, value: match[4], quote: '"' });
    else attrs.push({ name, value: null, quote: "" });
  }
  return attrs;
}

function attr(attrs: Attr[], name: string): string | null {
  return attrs.find((item) => item.name.toLowerCase() === name)?.value ?? null;
}

function escapeAttr(value: string, quote: '"' | "'"): string {
  const amp = value.replace(/&/g, "&amp;");
  if (quote === "'") return amp.replace(/'/g, "&#39;");
  return amp.replace(/"/g, "&quot;");
}

function parseHttpUrl(raw: string): URL | null {
  try {
    const url = new URL(raw.trim());
    return url.protocol === "http:" || url.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

function majorOf(version: string | null): number | null {
  if (version === null || version === "") return null;
  const match = /^(\d+)/.exec(version);
  return match ? Number(match[1]) : null;
}

function packageParts(url: URL): { pkg: string; version: string | null } | null {
  const host = url.hostname.toLowerCase();
  const decoded = decodeURIComponent(url.pathname);
  if (host === "cdn.jsdelivr.net" || host === "unpkg.com") {
    let rest = decoded;
    if (host === "cdn.jsdelivr.net") {
      if (!rest.startsWith("/npm/")) return null;
      rest = rest.slice("/npm/".length);
    } else {
      rest = rest.replace(/^\//, "");
    }
    if (rest.length === 0) return null;
    if (rest.startsWith("@")) {
      const parts = rest.split("/");
      if (parts.length < 2) return null;
      const scope = parts[0] ?? "";
      const namePart = parts[1] ?? "";
      const at = namePart.indexOf("@");
      if (at === -1) {
        return { pkg: `${scope}/${namePart}`.toLowerCase(), version: null };
      }
      return {
        pkg: `${scope}/${namePart.slice(0, at)}`.toLowerCase(),
        version: namePart.slice(at + 1),
      };
    }
    const first = rest.split("/")[0] ?? "";
    if (first.length === 0) return null;
    const at = first.indexOf("@");
    if (at === -1) return { pkg: first.toLowerCase(), version: null };
    return { pkg: first.slice(0, at).toLowerCase(), version: first.slice(at + 1) };
  }
  if (host === "cdnjs.cloudflare.com") {
    const parts = decoded.split("/").filter((part) => part.length > 0);
    if (parts.length < 3 || parts[0]?.toLowerCase() !== "ajax" || parts[1]?.toLowerCase() !== "libs") {
      return null;
    }
    return { pkg: (parts[2] ?? "").toLowerCase(), version: parts[3] ?? null };
  }
  return null;
}

function sharedLibraryFor(raw: string): SharedLibrary | null {
  const url = parseHttpUrl(raw);
  if (!url) return null;
  const host = url.hostname.toLowerCase();
  if (host === "cdn.tailwindcss.com") return "tailwind";
  if (host === "d3js.org") {
    const match = /d3(?:\.v(\d+))?/i.exec(url.pathname);
    if (!match) return null;
    const major = match[1] === undefined ? null : Number(match[1]);
    if (major !== null && major < 5) return null;
    return "d3";
  }
  const parts = packageParts(url);
  if (!parts) return null;
  if (parts.pkg === "chart.js") {
    const major = majorOf(parts.version);
    if (parts.version !== null && parts.version !== "" && (major === null || major < 3 || major > 4)) {
      return null;
    }
    return "chart";
  }
  if (parts.pkg === "d3") {
    const major = majorOf(parts.version);
    if (major !== null && major < 5) return null;
    return "d3";
  }
  if (parts.pkg === "@tailwindcss/browser") return "tailwind";
  return null;
}

const GOOGLE_FONT_HOSTS = new Set([
  ["fonts", "googleapis", "com"].join("."),
  ["fonts", "gstatic", "com"].join("."),
]);

function googleFontsHost(host: string): boolean {
  return GOOGLE_FONT_HOSTS.has(host);
}

function rewrittenScript(attrsRaw: string, library: SharedLibrary): string {
  const attrs = parseAttributes(attrsRaw).filter(
    (item) => !["integrity", "crossorigin"].includes(item.name.toLowerCase()),
  );
  const src = attrs.find((item) => item.name.toLowerCase() === "src");
  if (src) src.value = `../lib/${library}.js`;
  const rendered = attrs
    .map((item) => {
      if (item.value === null) return ` ${item.name}`;
      const quote = item.quote === "'" ? "'" : '"';
      return ` ${item.name}=${quote}${escapeAttr(item.value, quote)}${quote}`;
    })
    .join("");
  return `<script${rendered}>`;
}

export function livePageDoc(text: string): LivePageDoc {
  const missing: string[] = [];
  const addMissing = (host: string): void => {
    const lower = host.toLowerCase();
    if (lower.length === 0 || missing.includes(lower)) return;
    missing.push(lower);
  };
  const replaced = text.replace(
    TOKEN,
    (whole: string, scriptAttrs: string | undefined, body: string | undefined, linkAttrs: string | undefined) => {
      if (whole.startsWith("<!--")) return whole;
      if (scriptAttrs !== undefined) {
        const attrs = parseAttributes(scriptAttrs);
        const src = attr(attrs, "src");
        if (src === null || src.trim().length === 0) return whole;
        const library = sharedLibraryFor(src);
        if (library !== null) {
          return rewrittenScript(scriptAttrs, library) + (body ?? "") + "</script>";
        }
        const url = parseHttpUrl(src);
        if (url && !googleFontsHost(url.hostname.toLowerCase())) {
          addMissing(url.hostname);
        }
        return whole;
      }
      if (linkAttrs !== undefined) {
        const attrs = parseAttributes(linkAttrs);
        const rel = (attr(attrs, "rel") ?? "").toLowerCase().split(/\s+/);
        const href = attr(attrs, "href");
        if (rel.includes("stylesheet") && href !== null) {
          const url = parseHttpUrl(href);
          if (url && !googleFontsHost(url.hostname.toLowerCase())) addMissing(url.hostname);
        }
      }
      return whole;
    },
  );
  return { text: replaced, missing };
}

/** A long link is cut in the middle, keeping the scheme and the site's name whole. */
export function shortenAddress(raw: string, max = LIVE_PAGE_LINK_MAX): string {
  if (raw.length <= max) return raw;
  let origin = "";
  try {
    const url = new URL(raw);
    origin = `${url.protocol}//${url.host}`;
  } catch {
    origin = "";
  }
  if (origin.length === 0) {
    const head = Math.max(0, max - 1);
    return raw.slice(0, head) + "…";
  }
  if (origin.length + 1 >= max) return origin + "…";
  const rest = raw.slice(origin.length);
  const budget = max - origin.length - 1;
  const tail = Math.floor(budget / 2);
  const head = budget - tail;
  return origin + rest.slice(0, head) + "…" + (tail > 0 ? rest.slice(rest.length - tail) : "");
}

export function pageKeyAccepted(
  key: string,
  meta: boolean,
  shift: boolean,
): PageKey | null {
  if (!meta) return null;
  if (shift) {
    if (key === "[" || key === "{") return "[";
    if (key === "]" || key === "}") return "]";
    return null;
  }
  const lower = key.toLowerCase();
  if (lower === "n" || lower === "t" || lower === "k" || lower === "," || lower === "w") {
    return lower;
  }
  if (/^[1-9]$/.test(key)) return key as PageKey;
  return null;
}
