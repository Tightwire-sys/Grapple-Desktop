import { createContext, memo, useContext, useLayoutEffect, useRef } from "react";
import type { MouseEvent as ReactMouseEvent, ReactNode, RefObject } from "react";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import type { Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import { MATH_MAX_EXPAND, MATH_MAX_SIZE } from "../core/config";
import { normalizeMath } from "../core/math";
import { isAllowedWebUrl } from "../core/web-search";
import type { WebSource } from "../core/types";
import { openLink } from "../ipc/export";
import { useContextMenu } from "./menu/ContextMenu";
import { useCopyFeedback } from "./menu/clipboard";

export interface MarkdownMark {
  id: string;
  passage: string;
  occurrence: number;
  n: number;
}

const SourceContext = createContext<readonly WebSource[]>([]);

function urlTransform(url: string): string {
  if (url.startsWith("grapple-cite:")) return url;
  return defaultUrlTransform(url);
}

interface HastNode {
  type?: string;
  value?: string;
  children?: HastNode[];
}

function textOf(node: unknown): string {
  const value = node as HastNode | undefined;
  if (!value) return "";
  if (value.type === "text") return value.value ?? "";
  return (value.children ?? []).map(textOf).join("");
}

function Link({
  href,
  children,
}: {
  href?: string;
  children?: ReactNode;
  node?: unknown;
}) {
  const target = typeof href === "string" ? href : "";
  const sources = useContext(SourceContext);
  const anchor = useRef<HTMLAnchorElement>(null);
  const { note, copy } = useCopyFeedback();
  const menu = useContextMenu(
    [
      { label: "Copy link", onSelect: () => copy(target, "Link copied") },
      {
        label: "Copy text",
        onSelect: () => copy(anchor.current?.textContent ?? "", "Copied."),
      },
    ],
    "Link menu",
  );

  function onContextMenu(event: ReactMouseEvent): void {
    event.stopPropagation();
    menu.onContextMenu(event);
  }

  if (target.startsWith("grapple-cite:")) {
    const raw = target.slice("grapple-cite:".length);
    const number = Number(raw);
    const source = Number.isInteger(number) && number >= 1 ? sources[number - 1] : undefined;
    return (
      <button
        type="button"
        className="rd-cite"
        title={source?.url}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          if (source !== undefined && isAllowedWebUrl(source.url)) {
            void openLink(source.url).catch(() => {});
          }
        }}
      >
        {raw}
      </button>
    );
  }

  return (
    <>
      <a
        href={target}
        title={target}
        className="md-link"
        ref={anchor}
        onClick={(event) => {
          event.preventDefault();
          copy(target, "Link copied");
        }}
        onContextMenu={onContextMenu}
      >
        {children}
      </a>
      {note ? <span className="md-note">{note}</span> : null}
      {menu.menu}
    </>
  );
}

function CodeBlock({
  children,
  node,
}: {
  children?: ReactNode;
  node?: unknown;
}) {
  const code = textOf(node).replace(/\n$/, "");
  const { note, copy } = useCopyFeedback();
  const menu = useContextMenu([{ label: "Copy code", onSelect: () => copy(code) }], "Code menu");

  return (
    <div className="md-code-block">
      <pre
        className="md-pre"
        onContextMenu={(event) => {
          event.stopPropagation();
          menu.onContextMenu(event);
        }}
      >
        {children}
      </pre>
      <button type="button" className="md-copy" onClick={() => copy(code)}>
        Copy
      </button>
      {note ? <span className="md-note">{note}</span> : null}
      {menu.menu}
    </div>
  );
}

function Image({ src, alt }: { src?: string; alt?: string; title?: string; node?: unknown }) {
  const label = `[image: ${alt ?? ""}]`;
  return (
    <span className="md-image" title={typeof src === "string" ? src : ""}>
      {label}
    </span>
  );
}

const COMPONENTS: Components = {
  a: Link,
  pre: CodeBlock,
  img: Image,
};

const KATEX_OPTIONS = {
  throwOnError: false,
  trust: false,
  strict: "ignore",
  maxExpand: MATH_MAX_EXPAND,
  maxSize: MATH_MAX_SIZE,
  errorColor: "var(--danger)",
  output: "htmlAndMathml",
} as const;

interface NormalizedSource {
  normalized: string;
  map: Array<{ node: Text; offset: number }>;
}

function normalizedTextNodes(root: HTMLElement): NormalizedSource {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (node.parentElement?.closest(".rd-asked-n") != null) continue;
    if (node.data.length > 0) nodes.push(node);
  }
  const chars: string[] = [];
  const map: NormalizedSource["map"] = [];
  let pendingSpace: { node: Text; offset: number } | null = null;
  for (const node of nodes) {
    const data = node.data;
    for (let offset = 0; offset < data.length; offset += 1) {
      const ch = data[offset]!;
      if (/\s/.test(ch)) {
        if (pendingSpace === null) pendingSpace = { node, offset };
      } else {
        if (pendingSpace !== null) {
          if (chars.length > 0) {
            chars.push(" ");
            map.push(pendingSpace);
          }
          pendingSpace = null;
        }
        chars.push(ch);
        map.push({ node, offset });
      }
    }
  }
  return { normalized: chars.join(""), map };
}

function clearMarks(root: HTMLElement): void {
  const marks = [...root.querySelectorAll<HTMLElement>(".rd-asked")];
  for (const mark of marks) {
    const parent = mark.parentNode;
    if (parent === null) continue;
    for (const child of [...mark.childNodes]) {
      if (child instanceof HTMLElement && child.classList.contains("rd-asked-n")) continue;
      parent.insertBefore(child, mark);
    }
    mark.remove();
  }
  for (const number of [...root.querySelectorAll<HTMLElement>(".rd-asked-n")]) number.remove();
  root.normalize();
}

function passageRange(
  normalized: string,
  passage: string,
  occurrence: number,
): { start: number; end: number } | null {
  const needle = passage.replace(/\s+/g, " ").trim();
  if (needle.length === 0) return null;
  let from = 0;
  let count = 0;
  for (;;) {
    const index = normalized.indexOf(needle, from);
    if (index === -1) return null;
    if (count === occurrence) return { start: index, end: index + needle.length };
    count += 1;
    from = index + needle.length;
  }
}

function wrapPiece(
  node: Text,
  start: number,
  end: number,
  asideId: string,
  number: number | null,
): void {
  if (start < 0 || end > node.data.length || start >= end) return;
  let target = node;
  if (end < target.data.length) target.splitText(end);
  let middle = target;
  if (start > 0) middle = target.splitText(start);
  const parent = middle.parentNode;
  if (parent === null) return;
  const span = document.createElement("span");
  span.className = "rd-asked";
  span.dataset.asideId = asideId;
  parent.insertBefore(span, middle);
  span.appendChild(middle);
  if (number !== null) {
    const label = document.createElement("span");
    label.className = "rd-asked-n";
    label.textContent = String(number);
    span.appendChild(label);
  }
}

function applyMarks(root: HTMLElement, marks: readonly MarkdownMark[]): void {
  clearMarks(root);
  if (marks.length === 0) return;
  const { normalized, map } = normalizedTextNodes(root);
  if (map.length === 0) return;
  interface PendingWrap {
    node: Text;
    start: number;
    end: number;
    id: string;
    number: number | null;
  }
  const byNode = new Map<Text, PendingWrap[]>();
  for (const mark of marks) {
    const range = passageRange(normalized, mark.passage, mark.occurrence);
    if (range === null) continue;
    const pieces = new Map<Text, { min: number; max: number }>();
    for (let index = range.start; index < range.end; index += 1) {
      const source = map[index];
      if (source === undefined) continue;
      const piece = pieces.get(source.node);
      if (piece === undefined) {
        pieces.set(source.node, { min: source.offset, max: source.offset });
      } else {
        piece.max = source.offset;
      }
    }
    const lastSource = map[range.end - 1];
    for (const [node, piece] of pieces) {
      const list = byNode.get(node) ?? [];
      list.push({
        node,
        start: piece.min,
        end: piece.max + 1,
        id: mark.id,
        number: node === lastSource?.node ? mark.n : null,
      });
      byNode.set(node, list);
    }
  }
  for (const list of byNode.values()) {
    list.sort((left, right) => right.start - left.start);
    for (const wrap of list) wrapPiece(wrap.node, wrap.start, wrap.end, wrap.id, wrap.number);
  }
}

function MarkdownText({
  text,
  bodyRef,
  sources,
  marks,
}: {
  text: string;
  bodyRef?: RefObject<HTMLDivElement | null>;
  sources?: readonly WebSource[];
  marks?: readonly MarkdownMark[];
}) {
  const container = useRef<HTMLDivElement>(null);
  const localBody = useRef<HTMLDivElement>(null);
  const body = bodyRef ?? localBody;
  const markList = marks ?? [];
  const markKey =
    markList.length === 0 ? "plain" : `${text}\u0000${JSON.stringify(markList)}`;

  useLayoutEffect(() => {
    const element = body.current;
    if (element === null) return;
    applyMarks(element, markList);
  }, [markKey]);

  return (
    <SourceContext.Provider value={sources ?? []}>
      <div className="markdown" ref={container}>
        <div className="markdown-body" ref={body}>
          <ReactMarkdown
            key={markKey}
            remarkPlugins={[
              remarkGfm,
              [remarkMath, { singleDollarTextMath: false }],
            ]}
            rehypePlugins={[[rehypeKatex, KATEX_OPTIONS]]}
            urlTransform={urlTransform}
            skipHtml
            components={COMPONENTS}
          >
            {normalizeMath(text)}
          </ReactMarkdown>
        </div>
      </div>
    </SourceContext.Provider>
  );
}

/** The one Markdown renderer. Model output is untrusted, so HTML is skipped. */
export default memo(MarkdownText);
