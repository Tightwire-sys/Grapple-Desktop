import { OWN_SEARCH_ENGINES, OWN_SEARCH_MAX_RESULTS } from "./config";
import type { OwnSearchEngine } from "./config";
import { cleanSnippet } from "./readable";

interface OwnSearchResult {
  title: string;
  url: string;
  snippet: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function textOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function parseBrave(parsed: Record<string, unknown>): OwnSearchResult[] {
  const web = asRecord(parsed.web);
  const results = Array.isArray(web?.results) ? web.results : [];
  return results.flatMap((item) => {
    const record = asRecord(item);
    if (record === null) return [];
    const url = textOf(record.url).trim();
    if (url.length === 0) return [];
    return [
      {
        title: cleanSnippet(textOf(record.title)),
        url,
        snippet: cleanSnippet(textOf(record.description)),
      },
    ];
  });
}

function parseTavily(parsed: Record<string, unknown>): OwnSearchResult[] {
  const results = Array.isArray(parsed.results) ? parsed.results : [];
  return results.flatMap((item) => {
    const record = asRecord(item);
    if (record === null) return [];
    const url = textOf(record.url).trim();
    if (url.length === 0) return [];
    return [
      {
        title: cleanSnippet(textOf(record.title)),
        url,
        snippet: cleanSnippet(textOf(record.content)),
      },
    ];
  });
}

function parseExa(parsed: Record<string, unknown>): OwnSearchResult[] {
  const results = Array.isArray(parsed.results) ? parsed.results : [];
  return results.flatMap((item) => {
    const record = asRecord(item);
    if (record === null) return [];
    const url = textOf(record.url).trim();
    if (url.length === 0) return [];
    const highlights = Array.isArray(record.highlights)
      ? record.highlights.filter((entry): entry is string => typeof entry === "string")
      : [];
    const rawSnippet =
      textOf(record.text).length > 0
        ? textOf(record.text)
        : highlights.length > 0
          ? highlights.join(" ")
          : textOf(record.summary);
    return [
      {
        title: cleanSnippet(textOf(record.title)),
        url,
        snippet: cleanSnippet(rawSnippet),
      },
    ];
  });
}

export function parseOwnSearchResults(
  engine: OwnSearchEngine,
  body: string,
): OwnSearchResult[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return [];
  }
  const record = asRecord(parsed);
  if (record === null) return [];
  const results =
    engine === "brave"
      ? parseBrave(record)
      : engine === "tavily"
        ? parseTavily(record)
        : parseExa(record);
  return results.slice(0, OWN_SEARCH_MAX_RESULTS);
}

export function formatOwnSearchLines(results: readonly OwnSearchResult[]): string {
  return results
    .slice(0, OWN_SEARCH_MAX_RESULTS)
    .map((result, index) => {
      const parts = [result.title, result.url, result.snippet].filter((part) => part.length > 0);
      return `${index + 1}. ${parts.join(", ")}`;
    })
    .join("\n");
}

/** One plain sentence for a failed own-key search. Never includes headers or keys. */
export function ownSearchErrorText(engine: OwnSearchEngine, status: number): string {
  const label = OWN_SEARCH_ENGINES[engine].label;
  if (status === 401 || status === 403) {
    return `${label} didn't accept the key. Check it in Settings.`;
  }
  if (status === 429) {
    return `${label}'s limit is reached for now.`;
  }
  return `${label} didn't answer (${status}).`;
}
