import { FETCH_PAGE_MAX_TOKENS } from "./config";

interface HtmlNode {
  type: "element" | "text";
  tag?: string;
  attrs?: Record<string, string>;
  text?: string;
  children: HtmlNode[];
}

const VOID_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

const RAW_SKIP_TAGS = new Set(["script", "style", "noscript", "svg", "template", "iframe"]);
const REMOVED_TAGS = new Set([
  "script",
  "style",
  "noscript",
  "svg",
  "template",
  "iframe",
  "nav",
  "header",
  "footer",
  "aside",
  "form",
]);

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  bull: "•",
  middot: "·",
  copy: "©",
  reg: "®",
  trade: "™",
  times: "×",
  divide: "÷",
  deg: "°",
  plusmn: "±",
  frac12: "½",
  frac14: "¼",
  frac34: "¾",
  sup2: "²",
  sup3: "³",
  laquo: "«",
  raquo: "»",
  larr: "←",
  rarr: "→",
  uarr: "↑",
  darr: "↓",
  pound: "£",
  euro: "€",
  yen: "¥",
  cent: "¢",
  eacute: "é",
  egrave: "è",
  agrave: "à",
  ccedil: "ç",
  uuml: "ü",
  ouml: "ö",
  auml: "ä",
  ntilde: "ñ",
  szlig: "ß",
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]+);/g, (whole, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) {
      const code = Number.parseInt(body.slice(2), 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : whole;
    }
    if (body.startsWith("#")) {
      const code = Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : whole;
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? whole;
  });
}

function parseAttributes(source: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const pattern = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source)) !== null) {
    const name = (match[1] ?? "").toLowerCase();
    if (name.length === 0) continue;
    const raw = match[2] ?? match[3] ?? match[4] ?? "";
    attrs[name] = decodeEntities(raw);
  }
  return attrs;
}

function parseHtml(html: string): HtmlNode {
  const root: HtmlNode = { type: "element", tag: "#root", children: [] };
  const stack: HtmlNode[] = [root];
  let index = 0;
  const lower = html.toLowerCase();
  while (index < html.length) {
    const parent = stack[stack.length - 1] ?? root;
    if (html[index] === "<") {
      if (html.startsWith("<!--", index)) {
        const end = html.indexOf("-->", index + 4);
        index = end === -1 ? html.length : end + 3;
        continue;
      }
      if (html.startsWith("<!", index) || html.startsWith("<?", index)) {
        const end = html.indexOf(">", index + 2);
        index = end === -1 ? html.length : end + 1;
        continue;
      }
      if (html.startsWith("</", index)) {
        const end = html.indexOf(">", index + 2);
        const name = html
          .slice(index + 2, end === -1 ? html.length : end)
          .trim()
          .toLowerCase();
        index = end === -1 ? html.length : end + 1;
        for (let at = stack.length - 1; at > 0; at -= 1) {
          if (stack[at]?.tag === name) {
            stack.length = at;
            break;
          }
        }
        continue;
      }
      const end = html.indexOf(">", index + 1);
      const rawTag = html.slice(index + 1, end === -1 ? html.length : end);
      index = end === -1 ? html.length : end + 1;
      const selfClosing = /\/\s*$/.test(rawTag);
      const trimmed = rawTag.replace(/\/\s*$/, "").trim();
      const space = trimmed.search(/\s/);
      const name = (space === -1 ? trimmed : trimmed.slice(0, space)).toLowerCase();
      if (name.length === 0) continue;
      const attrs = parseAttributes(space === -1 ? "" : trimmed.slice(space + 1));
      const node: HtmlNode = { type: "element", tag: name, attrs, children: [] };
      parent.children.push(node);
      if (RAW_SKIP_TAGS.has(name) && !selfClosing) {
        const close = `</${name}`;
        const closeAt = lower.indexOf(close, index);
        if (closeAt === -1) {
          index = html.length;
        } else {
          const closeEnd = html.indexOf(">", closeAt + close.length);
          index = closeEnd === -1 ? html.length : closeEnd + 1;
        }
        continue;
      }
      if (name === "title" && !selfClosing) {
        const closeAt = lower.indexOf("</title", index);
        if (closeAt === -1) {
          node.children.push({
            type: "text",
            text: decodeEntities(html.slice(index)),
            children: [],
          });
          index = html.length;
        } else {
          node.children.push({
            type: "text",
            text: decodeEntities(html.slice(index, closeAt)),
            children: [],
          });
          const closeEnd = html.indexOf(">", closeAt + 6);
          index = closeEnd === -1 ? html.length : closeEnd + 1;
        }
        continue;
      }
      if (!VOID_TAGS.has(name) && !selfClosing) stack.push(node);
      continue;
    }
    const next = html.indexOf("<", index);
    const text = html.slice(index, next === -1 ? html.length : next);
    if (text.length > 0) {
      parent.children.push({ type: "text", text: decodeEntities(text), children: [] });
    }
    index = next === -1 ? html.length : next;
  }
  return root;
}

function findElement(node: HtmlNode, tag: string): HtmlNode | null {
  if (node.type === "element" && node.tag === tag) return node;
  for (const child of node.children) {
    const found = findElement(child, tag);
    if (found !== null) return found;
  }
  return null;
}

function rawText(node: HtmlNode): string {
  if (node.type === "text") return node.text ?? "";
  return node.children.map(rawText).join("");
}

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, " ");
}

function isHttpUrl(href: string): boolean {
  try {
    const parsed = new URL(href);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

function extractWithPlaceholders(root: HtmlNode): { text: string; pre: string[] } {
  const pre: string[] = [];

  function renderInline(node: HtmlNode): string {
    if (node.type === "text") return collapseWhitespace(node.text ?? "");
    const tag = node.tag ?? "";
    if (REMOVED_TAGS.has(tag)) return "";
    if (tag === "br") return "\n";
    if (tag === "pre") return renderBlock(node);
    if (tag === "a") {
      const inner = node.children.map(renderInline).join("").trim();
      const href = (node.attrs?.href ?? "").trim();
      if (inner.length === 0) return isHttpUrl(href) ? href : "";
      return isHttpUrl(href) ? `${inner} (${href})` : inner;
    }
    return node.children.map(renderInline).join("");
  }

  function renderBlock(node: HtmlNode): string {
    if (node.type === "text") return collapseWhitespace(node.text ?? "");
    const tag = node.tag ?? "";
    if (REMOVED_TAGS.has(tag)) return "";
    if (tag === "pre") {
      const text = rawText(node).replace(/\r\n?/g, "\n");
      const id = pre.length;
      pre.push(text);
      return `\n\n\u0001PRE${id}\u0001\n\n`;
    }
    const heading = /^h([1-6])$/.exec(tag);
    if (heading !== null) {
      const text = node.children.map(renderInline).join("").replace(/\s+/g, " ").trim();
      return text.length === 0 ? "" : `\n\n${"#".repeat(Number(heading[1]))} ${text}\n\n`;
    }
    if (tag === "p") {
      const text = node.children
        .map((child) =>
          child.type === "element" && ["pre", "ul", "ol", "div", "section", "article", "h1", "h2", "h3", "h4", "h5", "h6"].includes(child.tag ?? "")
            ? renderBlock(child)
            : renderInline(child),
        )
        .join("")
        .replace(/[ \t]+/g, " ")
        .replace(/ *\n */g, "\n")
        .trim();
      return text.length === 0 ? "" : `\n\n${text}\n\n`;
    }
    if (tag === "li") {
      const text = node.children.map(renderInline).join("").replace(/\s+/g, " ").trim();
      return text.length === 0 ? "" : `\n- ${text}`;
    }
    if (tag === "ul" || tag === "ol") {
      const inner = node.children.map(renderBlock).join("");
      return `\n${inner}\n`;
    }
    if (tag === "br") return "\n";
    if (tag === "a") return renderInline(node);
    if (
      tag === "div" ||
      tag === "section" ||
      tag === "article" ||
      tag === "main" ||
      tag === "body" ||
      tag === "html" ||
      tag === "#root" ||
      tag === "figure" ||
      tag === "figcaption" ||
      tag === "blockquote" ||
      tag === "dl" ||
      tag === "dt" ||
      tag === "dd" ||
      tag === "table" ||
      tag === "thead" ||
      tag === "tbody" ||
      tag === "tr" ||
      tag === "td" ||
      tag === "th"
    ) {
      const inner = node.children
        .map((child) => {
          if (child.type === "text") {
            const text = collapseWhitespace(child.text ?? "");
            return text.trim().length === 0 ? "" : text;
          }
          const childTag = child.tag ?? "";
          if (
            childTag === "div" ||
            childTag === "section" ||
            childTag === "article" ||
            childTag === "main" ||
            childTag === "p" ||
            /^h[1-6]$/.test(childTag) ||
            childTag === "pre" ||
            childTag === "ul" ||
            childTag === "ol" ||
            childTag === "li" ||
            childTag === "figure" ||
            childTag === "blockquote" ||
            childTag === "table"
          ) {
            return renderBlock(child);
          }
          return renderInline(child);
        })
        .join("");
      return `\n\n${inner}\n\n`;
    }
    return renderInline(node);
  }

  const rendered = renderBlock(root)
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .split("\n")
    .map((line) => line.trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  const withPre = rendered.replace(/\u0001PRE(\d+)\u0001/g, (_whole, index: string) => {
    return pre[Number(index)] ?? "";
  });
  return { text: withPre.trim(), pre };
}

export function capPageText(
  text: string,
  maxTokens: number = FETCH_PAGE_MAX_TOKENS,
): { text: string; cut: boolean } {
  const maxChars = maxTokens * 4;
  if (Math.ceil(text.length / 4) <= maxTokens) return { text, cut: false };
  let cutAt = Math.min(text.length, maxChars);
  const boundary = text.lastIndexOf("\n", cutAt);
  if (boundary > maxChars * 0.7) cutAt = boundary;
  const marker = `[Page cut at ${maxTokens.toLocaleString("en-US")} tokens]`;
  return {
    text: `${text.slice(0, cutAt).trimEnd()}\n${marker}`,
    cut: true,
  };
}

interface ReadablePage {
  title: string;
  text: string;
  cut: boolean;
}

function extractReadableRaw(html: string): { title: string; text: string } {
  const tree = parseHtml(html);
  const titleNode = findElement(tree, "title");
  let title = titleNode === null ? "" : collapseWhitespace(rawText(titleNode)).trim();
  const main = findElement(tree, "main");
  const article = main === null ? findElement(tree, "article") : null;
  const selected = main ?? article ?? findElement(tree, "body") ?? tree;
  if (title.length === 0) {
    const h1 = findElement(selected, "h1") ?? findElement(tree, "h1");
    if (h1 !== null) title = collapseWhitespace(rawText(h1)).trim();
  }
  const { text } = extractWithPlaceholders(selected);
  return { title, text };
}

export function readablePageRaw(body: string, contentType: string): { title: string; text: string } {
  const mime = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (mime === "text/plain") {
    const text = body.replace(/\r\n?/g, "\n").trim();
    const first = text.split("\n").find((line) => line.trim().length > 0)?.trim() ?? "";
    return { title: first.length > 200 ? first.slice(0, 200) : first, text };
  }
  if (mime === "text/html" || mime === "application/xhtml+xml" || mime === "") {
    return extractReadableRaw(body);
  }
  return { title: "", text: body.replace(/\r\n?/g, "\n").trim() };
}

export function extractReadable(html: string): ReadablePage {
  const raw = extractReadableRaw(html);
  const capped = capPageText(raw.text);
  return { title: raw.title, text: capped.text, cut: capped.cut };
}

export function readablePage(body: string, contentType: string): ReadablePage {
  const raw = readablePageRaw(body, contentType);
  const capped = capPageText(raw.text);
  return { title: raw.title, text: capped.text, cut: capped.cut };
}

/** Strip tags and decode entities for search snippets. */
export function cleanSnippet(text: string): string {
  return collapseWhitespace(decodeEntities(text.replace(/<[^>]*>/g, ""))).trim();
}
