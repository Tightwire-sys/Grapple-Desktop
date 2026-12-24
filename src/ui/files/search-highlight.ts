import { findHighlightRanges } from "../../core/chat-search";

interface HighlightRegistryLike {
  delete(name: string): void;
  set(name: string, value: unknown): void;
}

interface HighlightScope {
  CSS?: { highlights?: HighlightRegistryLike };
  Highlight?: new (...ranges: Range[]) => unknown;
}

const NAME = "grapple-find";
const EXCLUDED = ".md-copy, .md-note, .rd-cite, .rd-asked-n, .t-caret";
const BLOCK_TAGS = new Set([
  "P",
  "DIV",
  "LI",
  "UL",
  "OL",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "BLOCKQUOTE",
  "PRE",
  "TABLE",
  "TR",
  "TD",
  "TH",
  "THEAD",
  "TBODY",
  "SECTION",
  "ARTICLE",
  "HR",
]);

let owner: object | null = null;

export function clearFindHighlight(ownerToken?: object): void {
  const scope = globalThis as unknown as HighlightScope;
  if (ownerToken !== undefined && owner !== ownerToken) return;
  owner = null;
  try {
    scope.CSS?.highlights?.delete(NAME);
  } catch {
    // The CSS Custom Highlight API is optional.
  }
}

interface Position {
  node: Text;
  offset: number;
}

function collectRenderedText(root: Element): {
  text: string;
  map: Array<Position | null>;
} {
  let text = "";
  const map: Array<Position | null> = [];
  const pushSpace = (): void => {
    text += " ";
    map.push(null);
  };
  const visit = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      const parent = node.parentElement;
      if (parent !== null && parent.closest(EXCLUDED) !== null) return;
      const data = (node as Text).data;
      for (let offset = 0; offset < data.length; offset += 1) {
        text += data[offset]!;
        map.push({ node: node as Text, offset });
      }
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const element = node as Element;
    if (element.matches(EXCLUDED)) return;
    if (element.tagName === "BR") {
      pushSpace();
      return;
    }
    const block = BLOCK_TAGS.has(element.tagName);
    if (block) pushSpace();
    for (const child of element.childNodes) visit(child);
    if (block) pushSpace();
  };
  visit(root);
  return { text, map };
}

function renderedRanges(article: Element, query: string): Range[] {
  const body =
    article.querySelector<HTMLElement>('[data-testid="reply-text"] .markdown-body') ??
    article.querySelector<HTMLElement>(".rd-msg-body .markdown-body") ??
    article.querySelector<HTMLElement>(".rd-msg-body");
  if (body === null) return [];
  const { text, map } = collectRenderedText(body);
  const ranges = findHighlightRanges(text, query);
  const out: Range[] = [];
  for (const range of ranges) {
    let start = range.start;
    while (start < range.end && map[start] === null) start += 1;
    let end = range.end - 1;
    while (end >= start && map[end] === null) end -= 1;
    const startPosition = map[start];
    const endPosition = map[end];
    if (startPosition === undefined || startPosition === null) continue;
    if (endPosition === undefined || endPosition === null) continue;
    try {
      const domRange = document.createRange();
      domRange.setStart(startPosition.node, startPosition.offset);
      domRange.setEnd(endPosition.node, endPosition.offset + 1);
      out.push(domRange);
    } catch {
      // A detached text node cannot carry a highlight.
    }
  }
  return out;
}

/** Highlights the query inside one message body and returns the DOM ranges it used. */
export function applyFindHighlight(
  ownerToken: object,
  article: Element,
  query: string,
): Range[] {
  const ranges = renderedRanges(article, query);
  if (ranges.length === 0) {
    clearFindHighlight(ownerToken);
    return ranges;
  }
  const scope = globalThis as unknown as HighlightScope;
  const registry = scope.CSS?.highlights;
  const HighlightConstructor = scope.Highlight;
  if (!registry || typeof HighlightConstructor !== "function") {
    if (owner === ownerToken) clearFindHighlight(ownerToken);
    return ranges;
  }
  try {
    let highlight: unknown;
    try {
      highlight = new HighlightConstructor(...ranges);
    } catch {
      const fallback = new HighlightConstructor() as { add?: (range: Range) => void };
      for (const range of ranges) fallback.add?.(range);
      highlight = fallback;
    }
    registry.set(NAME, highlight);
    owner = ownerToken;
  } catch {
    clearFindHighlight(ownerToken);
  }
  return ranges;
}
