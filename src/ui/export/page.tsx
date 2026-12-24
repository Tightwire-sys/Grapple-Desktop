import { Fragment } from "react";
import type { ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import type { Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import figtree400 from "@fontsource/figtree/files/figtree-latin-400-normal.woff2?inline";
import figtree500 from "@fontsource/figtree/files/figtree-latin-500-normal.woff2?inline";
import figtree600 from "@fontsource/figtree/files/figtree-latin-600-normal.woff2?inline";
import plexMono400 from "@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2?inline";
import { MATH_MAX_EXPAND, MATH_MAX_SIZE } from "../../core/config";
import { normalizeMath } from "../../core/math";
import type {
  ExportData,
  ExportEntry,
  ExportReceipt,
  ExportSource,
} from "../../core/export";
import { MARK_16 } from "../Logo";
import pageCss from "./page.css?raw";

/** Escape text placed into the page by hand. React elements escape their own text. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const MARK_RECTS = (
  MARK_16 as ReactElement<{ children?: ReactNode }>
).props.children;

const FONT_FACES = [
  ["Figtree", 400, figtree400],
  ["Figtree", 500, figtree500],
  ["Figtree", 600, figtree600],
  ["IBM Plex Mono", 400, plexMono400],
]
  .map(
    ([family, weight, source]) =>
      `@font-face { font-family: "${String(family)}"; font-weight: ${String(weight)}; font-display: swap; src: url(${String(source)}) format("woff2"); }`,
  )
  .join("\n");

function allowedHref(href: string | undefined): string | null {
  if (typeof href !== "string" || href.length === 0) return null;
  try {
    const parsed = new URL(href);
    if (parsed.protocol === "http:" || parsed.protocol === "https:" || parsed.protocol === "mailto:") {
      return href;
    }
  } catch {
    // Relative or malformed links become their text.
  }
  return null;
}

function ExportLink({
  href,
  children,
}: {
  href?: string;
  children?: ReactNode;
  node?: unknown;
}) {
  const safe = allowedHref(href);
  if (safe === null) return <span>{children}</span>;
  return (
    <a href={safe} rel="noopener noreferrer">
      {children}
    </a>
  );
}

const COMPONENTS: Components = {
  a: ExportLink,
  img: ({ alt }) => <>{alt ?? ""}</>,
  table: ({ children }) => (
    <div className="table">
      <table>{children}</table>
    </div>
  ),
};

const KATEX_OPTIONS = {
  throwOnError: false,
  trust: false,
  strict: "ignore",
  maxExpand: MATH_MAX_EXPAND,
  maxSize: MATH_MAX_SIZE,
  output: "mathml",
} as const;

function ExportMarkdown({ text }: { text: string }) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm, [remarkMath, { singleDollarTextMath: false }]]}
      rehypePlugins={[[rehypeKatex, KATEX_OPTIONS]]}
      skipHtml
      components={COMPONENTS}
    >
      {normalizeMath(text)}
    </ReactMarkdown>
  );
}

function ReceiptSlip({ receipt }: { receipt: ExportReceipt }) {
  return (
    <details>
      <summary>Inspect receipt</summary>
      <div className="slip">
        <dl>
          {receipt.rows.map((row) => (
            <div key={row.label}>
              <dt>{row.label}</dt>
              <dd>{row.value}</dd>
            </div>
          ))}
        </dl>
        {receipt.total === undefined ? null : (
          <div className="sum">
            Total <b>{receipt.total}</b>
          </div>
        )}
      </div>
    </details>
  );
}

function SourceList({ sources }: { sources: ExportSource[] }) {
  return (
    <ol className="sources">
      {sources.map((source) => {
        const label = source.title !== undefined && source.title.length > 0 ? source.title : source.url;
        const safe = allowedHref(source.url);
        return (
          <li key={source.number}>
            {safe === null ? label : (
              <a href={safe} rel="noopener noreferrer">
                {label}
              </a>
            )}
          </li>
        );
      })}
    </ol>
  );
}

function Entry({ entry }: { entry: ExportEntry }) {
  if (entry.kind === "user") {
    return (
      <article>
        {entry.attachments.length > 0 ? (
          <div className="att">
            {entry.attachments.map((attachment, index) =>
              attachment.kind === "image" && attachment.dataUrl !== undefined ? (
                <Fragment key={`${attachment.name}-${index}`}>
                  <img alt={attachment.name} src={attachment.dataUrl} />
                  <span className="noimg">{attachment.name}</span>
                </Fragment>
              ) : (
                <span key={`${attachment.name}-${index}`}>{attachment.name}</span>
              ),
            )}
          </div>
        ) : null}
        {entry.text.length > 0 ? <div className="you">{entry.text}</div> : null}
      </article>
    );
  }
  return (
    <article className="reply">
      {entry.steps.length > 0 ? (
        <ul className="steps">
          {entry.steps.map((step, index) => (
            <li key={index}>{step}</li>
          ))}
        </ul>
      ) : null}
      <ExportMarkdown text={entry.markdown} />
      {entry.sources.length > 0 ? <SourceList sources={entry.sources} /> : null}
      {entry.receipt !== undefined ? <ReceiptSlip receipt={entry.receipt} /> : null}
    </article>
  );
}

function ExportBody({ data }: { data: ExportData }) {
  return (
    <>
      <header>
        <h1>{data.title}</h1>
        {data.header.sentence.length > 0 ? (
          <p>
            {data.header.sentence}
            {data.header.totalText === undefined ? null : (
              <span className="cost">{` ${data.header.totalText} in total.`}</span>
            )}
          </p>
        ) : null}
      </header>
      <main>
        {data.entries.map((entry, index) => (
          <Entry key={index} entry={entry} />
        ))}
      </main>
      <footer>
        <svg
          viewBox="0 0 16 16"
          aria-hidden="true"
          shapeRendering="crispEdges"
          fill="currentColor"
        >
          {MARK_RECTS}
        </svg>
        <span>Exported from Grapple</span>
      </footer>
    </>
  );
}

/** Turn export data into one offline HTML page. */
export function renderExportPage(data: ExportData): string {
  const body = renderToStaticMarkup(<ExportBody data={data} />);
  const css = pageCss.replace("/*FONTS*/", () => FONT_FACES);
  const flags = `data-receipts="${data.switches.receipts ? "on" : "off"}" data-steps="${data.switches.steps ? "on" : "off"}" data-images="${data.switches.images ? "on" : "off"}"`;
  return (
    "<!doctype html>\n" +
    '<html lang="en">\n' +
    "<head>\n" +
    '<meta charset="utf-8">\n' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; font-src data:; style-src \'unsafe-inline\'">\n' +
    '<meta name="referrer" content="no-referrer">\n' +
    '<meta name="color-scheme" content="light dark">\n' +
    `<title>${escapeHtml(data.title)}</title>\n` +
    "<style>\n" +
    css +
    "\n</style>\n" +
    "</head>\n" +
    `<body ${flags}>\n` +
    body +
    "\n</body>\n" +
    "</html>\n"
  );
}
