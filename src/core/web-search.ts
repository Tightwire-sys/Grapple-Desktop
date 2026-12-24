import {
  ANTHROPIC_WEB_SEARCH_USD,
  OPENAI_WEB_SEARCH_USD,
  LINK_MAX_CHARS,
  OPENROUTER_SEARCH_ENGINES,
  OWN_SEARCH_ENGINES,
  SEARCH_ENGINE_DEFAULT,
  WEB_SEARCH_MAX_RESULTS,
  WEB_SEARCH_MAX_USES,
} from "./config";
import type { OwnSearchEngine, SearchChoice, SearchEngine } from "./config";
import type { CitationMark, ProviderId, Receipt, WebSource } from "./types";

interface WebPlan {
  /** Send the provider's own server-side search tool. */
  providerSearch: boolean;
  /** Send the client web_search tool and run it with this own-key engine. */
  own: OwnSearchEngine | null;
  /** Send the client fetch_page tool. */
  fetchPage: boolean;
}

export function ownEngineOf(choice: SearchChoice): OwnSearchEngine | null {
  if (!choice.startsWith("own:")) return null;
  const engine = choice.slice(4);
  return Object.prototype.hasOwnProperty.call(OWN_SEARCH_ENGINES, engine)
    ? (engine as OwnSearchEngine)
    : null;
}

export function isSearchChoice(value: unknown): value is SearchChoice {
  if (typeof value !== "string") return false;
  return (
    Object.prototype.hasOwnProperty.call(OPENROUTER_SEARCH_ENGINES, value) ||
    ownEngineOf(value as SearchChoice) !== null
  );
}

export function webPlan(
  choice: SearchChoice,
  webOn: boolean,
  ownKeyPresent: boolean,
  provider: ProviderId,
): WebPlan {
  if (!webOn) return { providerSearch: false, own: null, fetchPage: false };
  const ownEngine = ownEngineOf(choice);
  if (ownEngine !== null) {
    return {
      providerSearch: false,
      own: ownKeyPresent ? ownEngine : null,
      fetchPage: true,
    };
  }
  return {
    providerSearch: provider === "anthropic" || provider === "openai" || provider === "openrouter",
    own: null,
    fetchPage: true,
  };
}

/** The step/tool name used for a server-run web search in the UI and receipt. */
export const WEB_SEARCH_STEP_NAME = "web_search";

/** The OpenRouter web search server-tool entry for one engine. */
export function openRouterWebSearchTool(engine: SearchEngine): {
  type: "openrouter:web_search";
  parameters: { engine: SearchEngine; max_results: number; mode?: string };
} {
  const info = OPENROUTER_SEARCH_ENGINES[engine];
  return {
    type: "openrouter:web_search",
    parameters: {
      engine,
      max_results: WEB_SEARCH_MAX_RESULTS,
      ...(info.mode === undefined ? {} : { mode: info.mode }),
    },
  };
}

function isSearchEngine(value: unknown): value is SearchEngine {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(OPENROUTER_SEARCH_ENGINES, value)
  );
}

/** The engine recorded in a receipt's exact request bytes; none reads as Exa. */
export function receiptSearchEngine(receipt: Pick<Receipt, "request">): SearchEngine {
  try {
    const parsed: unknown = JSON.parse(receipt.request.body);
    if (typeof parsed !== "object" || parsed === null) return SEARCH_ENGINE_DEFAULT;
    const tools = (parsed as { tools?: unknown }).tools;
    if (!Array.isArray(tools)) return SEARCH_ENGINE_DEFAULT;
    for (const tool of tools) {
      if (typeof tool !== "object" || tool === null) continue;
      const entry = tool as { type?: unknown; parameters?: unknown };
      if (entry.type !== "openrouter:web_search") continue;
      const parameters =
        typeof entry.parameters === "object" && entry.parameters !== null
          ? (entry.parameters as { engine?: unknown })
          : undefined;
      if (isSearchEngine(parameters?.engine)) return parameters.engine;
    }
  } catch {
    // Not JSON: no recorded engine.
  }
  return SEARCH_ENGINE_DEFAULT;
}

export const ANTHROPIC_WEB_SEARCH_TOOL = {
  type: "web_search_20250305",
  name: "web_search",
  max_uses: WEB_SEARCH_MAX_USES,
} as const;

/** The same http/https check Rust's open_link makes: a real host, under the length cap. */
export function isAllowedWebUrl(url: string): boolean {
  if (Array.from(url).length > LINK_MAX_CHARS) return false;
  try {
    const parsed = new URL(url);
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      parsed.hostname.length > 0
    );
  } catch {
    return false;
  }
}

/** The display hostname for a source URL, or an empty string when it is not a link. */
export function sourceHost(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

/** A page's host plus path (and query), for step and receipt names. */
export function pageName(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.host}${parsed.pathname}${parsed.search}`;
  } catch {
    return url;
  }
}

/** Compare addresses without the # part and without a last /. */
export function normalizeSourceUrl(url: string): string {
  let value = url.trim();
  const hash = value.indexOf("#");
  if (hash >= 0) value = value.slice(0, hash);
  if (value.endsWith("/")) value = value.slice(0, -1);
  return value;
}

/**
 * Add incoming sources in order of first appearance, dropping duplicate URLs.
 * `numbers` gives the 1-based source number for each incoming item.
 */
export function mergeSources(
  existing: readonly WebSource[],
  incoming: readonly WebSource[],
): { sources: WebSource[]; numbers: number[] } {
  const sources: WebSource[] = existing.map((source) => ({ ...source }));
  const numbers: number[] = [];
  for (const item of incoming) {
    const key = normalizeSourceUrl(item.url);
    let index = sources.findIndex(
      (source) => normalizeSourceUrl(source.url) === key,
    );
    if (index === -1) {
      sources.push({ ...item });
      index = sources.length - 1;
    } else {
      const found = sources[index]!;
      if (found.title === undefined && item.title !== undefined) found.title = item.title;
      if (found.citedText === undefined && item.citedText !== undefined) {
        found.citedText = item.citedText;
      }
    }
    numbers.push(index + 1);
  }
  return { sources, numbers };
}

interface CodeRange {
  start: number;
  end: number;
}

export function markdownCodeRanges(text: string): CodeRange[] {
  const ranges: CodeRange[] = [];
  const lines: Array<{ start: number; end: number; text: string }> = [];
  let at = 0;
  while (at <= text.length) {
    const newline = text.indexOf("\n", at);
    const end = newline === -1 ? text.length : newline + 1;
    const lineText = text.slice(at, newline === -1 ? text.length : newline).replace(/\r$/, "");
    lines.push({ start: at, end, text: lineText });
    if (newline === -1) break;
    at = end;
  }
  let index = 0;
  while (index < lines.length) {
    const line = lines[index]!;
    const open = /^ {0,3}(`{3,}|~{3,})/.exec(line.text);
    if (!open) {
      index += 1;
      continue;
    }
    const marker = open[1]![0]!;
    const length = open[1]!.length;
    const close = new RegExp(`^ {0,3}${marker === "`" ? "`" : "~"}{${length},}\\s*$`);
    let endLine = index + 1;
    while (endLine < lines.length && !close.test(lines[endLine]!.text)) endLine += 1;
    const end = endLine < lines.length ? lines[endLine]!.end : text.length;
    ranges.push({ start: line.start, end });
    index = endLine < lines.length ? endLine + 1 : lines.length;
  }

  let pos = 0;
  while (pos < text.length) {
    const fenced = ranges.find((range) => pos >= range.start && pos < range.end);
    if (fenced) {
      pos = fenced.end;
      continue;
    }
    if (text[pos] !== "`") {
      pos += 1;
      continue;
    }
    let run = 1;
    while (text[pos + run] === "`") run += 1;
    let search = pos + run;
    let close = -1;
    while (search < text.length) {
      if (text[search] !== "`") {
        search += 1;
        continue;
      }
      let closeRun = 1;
      while (text[search + closeRun] === "`") closeRun += 1;
      if (closeRun === run) {
        close = search;
        break;
      }
      search += closeRun;
    }
    if (close === -1) {
      pos += run;
    } else {
      ranges.push({ start: pos, end: close + run });
      pos = close + run;
    }
  }
  return ranges;
}

/**
 * Insert display-only `[n](grapple-cite:n)` marks into reply text.
 * Marks inside code spans or fenced blocks and out-of-range offsets are skipped.
 */
export function insertCitationMarks(
  text: string,
  citations: readonly CitationMark[],
): string {
  const valid = citations
    .filter(
      (citation) =>
        Number.isInteger(citation.at) &&
        citation.at >= 0 &&
        citation.at <= text.length &&
        Number.isInteger(citation.source) &&
        citation.source >= 1,
    )
    .map((citation, order) => ({ ...citation, order }))
    .sort((left, right) => left.at - right.at || left.order - right.order);
  if (valid.length === 0) return text;
  const ranges = markdownCodeRanges(text);
  const inCode = (offset: number): boolean =>
    ranges.some((range) => offset > range.start && offset < range.end);
  let out = "";
  let pos = 0;
  let index = 0;
  while (index < valid.length) {
    const at = valid[index]!.at;
    if (inCode(at)) {
      index += 1;
      continue;
    }
    out += text.slice(pos, at);
    while (index < valid.length && valid[index]!.at === at) {
      const citation = valid[index]!;
      if (!inCode(at)) out += `[${citation.source}](grapple-cite:${citation.source})`;
      index += 1;
    }
    pos = at;
  }
  out += text.slice(pos);
  return out;
}

const SEARCH_ERROR_WORDS: Record<string, string> = {
  too_many_requests: "too many requests",
  invalid_tool_input: "invalid search",
  max_uses_exceeded: "max uses exceeded",
  unavailable: "unavailable",
};

/** Put a provider's web search error code in words. */
export function searchErrorText(code: string): string {
  const known = SEARCH_ERROR_WORDS[code];
  if (known !== undefined) return known;
  const words = code.replace(/[_-]+/g, " ").trim();
  return words.length > 0 ? words : "search failed";
}

/** A price in USD shown without trailing zeroes, e.g. 0.007 or 0.01. */
export function searchPriceText(usd: number): string {
  return String(usd);
}

/** Which USD price applies to a provider's web search, when it has one. */
export function searchPriceUsd(
  provider: "anthropic" | "openai" | "openrouter",
  engine: SearchEngine = SEARCH_ENGINE_DEFAULT,
): number {
  if (provider === "anthropic") return ANTHROPIC_WEB_SEARCH_USD;
  if (provider === "openai") return OPENAI_WEB_SEARCH_USD;
  return OPENROUTER_SEARCH_ENGINES[engine].usdPerSearch;
}
