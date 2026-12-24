import { markdownCodeRanges, mergeSources, normalizeSourceUrl } from "../web-search";
import type { CitationMark, Message, Receipt, ToolRound, WebSource } from "../types";

export { normalizeSourceUrl };

export function mergeResearchSources(
  existing: readonly WebSource[],
  incoming: readonly WebSource[],
): { sources: WebSource[]; numbers: number[] } {
  return mergeSources(existing, incoming);
}

export interface HelperResearchData {
  findings: string;
  sources: WebSource[];
  pages: string[];
  /** For each of the helper receipt's source numbers, its 1-based local index. */
  citedMap: Array<number | undefined>;
}

function titleFromFetchContent(content: string): string | undefined {
  const first = content.split(/\r?\n/, 2);
  for (const line of first) {
    if (line.startsWith("Title: ")) {
      const title = line.slice(7).trim();
      if (title.length > 0) return title;
    }
  }
  return undefined;
}

/** The pages fetch_page opened in a helper's tool rounds, and the pages the provider cited. */
export function helperResearchData(input: {
  findings: string;
  rounds: readonly ToolRound[];
  receipt?: Receipt;
}): HelperResearchData {
  const sources: WebSource[] = [];
  const keys: string[] = [];
  const pages: string[] = [];
  const add = (item: WebSource): void => {
    const key = normalizeSourceUrl(item.url);
    if (keys.includes(key)) return;
    keys.push(key);
    sources.push({ ...item });
  };
  for (const round of input.rounds) {
    for (const call of round.calls) {
      if (call.name !== "fetch_page" || call.state !== "done") continue;
      const raw = typeof call.input.url === "string" ? call.input.url.trim() : "";
      const url = call.fetch?.url ?? raw;
      if (url.length === 0) continue;
      const key = normalizeSourceUrl(url);
      if (!pages.includes(key)) pages.push(key);
      const title = titleFromFetchContent(call.result.content);
      add({ url, ...(title === undefined ? {} : { title }) });
    }
  }
  const citedMap: Array<number | undefined> = [];
  const receipt = input.receipt;
  if (receipt !== undefined && receipt.sources !== undefined) {
    const cited = new Set((receipt.citations ?? []).map((mark) => mark.source));
    if (cited.size > 0) {
      receipt.sources.forEach((source, index) => {
        if (!cited.has(index + 1)) return;
        const item = {
          url: source.url,
          ...(source.title === undefined ? {} : { title: source.title }),
          ...(source.citedText === undefined ? {} : { citedText: source.citedText }),
        };
        const key = normalizeSourceUrl(source.url);
        let local = keys.indexOf(key);
        if (local === -1) {
          local = sources.length;
          keys.push(key);
          sources.push(item);
        } else if (sources[local]!.title === undefined && item.title !== undefined) {
          sources[local] = { ...sources[local]!, title: item.title };
        }
        citedMap[index] = local + 1;
      });
    }
  }
  return { findings: input.findings, sources, pages, citedMap };
}

export interface MergedPartSources {
  sources: WebSource[];
  /** For each part, local 1-based source number to global 1-based number. */
  maps: number[][];
}

export function mergePartSources(parts: readonly HelperResearchData[]): MergedPartSources {
  let combined: WebSource[] = [];
  const maps: number[][] = [];
  for (const part of parts) {
    const merged = mergeResearchSources(combined, part.sources);
    combined = merged.sources;
    maps.push(merged.numbers);
  }
  return { sources: combined, maps };
}

interface Span {
  start: number;
  end: number;
}

function markdownLinkLabelRanges(text: string): Span[] {
  const ranges: Span[] = [];
  const regex = /!?\[([^\]\n]*)\]\([^)\n]*\)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const open = match.index + (match[0].startsWith("!") ? 1 : 0);
    const close = open + 1 + (match[1] ?? "").length;
    ranges.push({ start: open, end: close + 1 });
  }
  return ranges;
}

function inRanges(ranges: readonly Span[], start: number, end: number): boolean {
  return ranges.some((range) => start >= range.start && end <= range.end);
}

function looksLikeAddress(inner: string): boolean {
  const value = inner.trim();
  if (value.length === 0) return false;
  if (/^https?:\/\//i.test(value) || /^www\./i.test(value)) return true;
  if (/\s/.test(value)) return false;
  return /^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?::\d+)?(?:[/?#].*)?$/i.test(value);
}

interface Event {
  start: number;
  end: number;
  text: string;
  order: number;
}

function applyEvents(text: string, events: readonly Event[]): string {
  const sorted = [...events].sort(
    (left, right) => left.start - right.start || left.order - right.order,
  );
  let out = "";
  let pos = 0;
  for (const event of sorted) {
    if (event.start < pos) continue;
    out += text.slice(pos, event.start) + event.text;
    pos = event.end;
  }
  out += text.slice(pos);
  return out;
}

/** Rewrite helper findings: every bracketed address becomes a global mark or [no source]. */
export function rewriteHelperFindings(input: {
  findings: string;
  part: HelperResearchData;
  map: readonly number[];
  receipt?: Receipt;
}): string {
  const { findings, part, map, receipt } = input;
  const code = markdownCodeRanges(findings);
  const links = markdownLinkLabelRanges(findings);
  const skipped = [...code, ...links];
  const events: Event[] = [];
  let order = 0;
  const bracket = /\[([^\[\]\n]+)\]/g;
  let match: RegExpExecArray | null;
  while ((match = bracket.exec(findings)) !== null) {
    const start = match.index;
    const end = start + match[0].length;
    if (inRanges(skipped, start, end)) continue;
    const inner = match[1] ?? "";
    if (!looksLikeAddress(inner)) continue;
    const key = normalizeSourceUrl(inner.trim());
    const localIndex = part.sources.findIndex(
      (source) => normalizeSourceUrl(source.url) === key,
    );
    const global = localIndex === -1 ? undefined : map[localIndex];
    const replacement = global === undefined ? "[no source]" : `[${global}]`;
    events.push({ start, end, text: replacement, order: order++ });
  }
  if (receipt !== undefined) {
    for (const mark of receipt.citations ?? []) {
      if (mark.at < 0 || mark.at > findings.length) continue;
      if (inRanges(code, mark.at, mark.at)) continue;
      const local = part.citedMap[mark.source - 1];
      if (local === undefined) continue;
      const global = map[local - 1];
      if (global === undefined) continue;
      events.push({ start: mark.at, end: mark.at, text: `[${global}]`, order: order++ });
    }
  }
  return applyEvents(findings, events);
}

export interface FinalReport {
  text: string;
  citations: CitationMark[];
  sources: WebSource[];
}

/** Turn [n], [1, 3] and [1][3] into citation marks, renumbering by first appearance. */
export function finalizeReport(
  text: string,
  sources: readonly WebSource[],
): FinalReport {
  const code = markdownCodeRanges(text);
  const links = markdownLinkLabelRanges(text);
  const skipped = [...code, ...links];
  const bracket = /\[([^\[\]\n]*)\]/g;
  let out = "";
  let pos = 0;
  const oldToNew = new Map<number, number>();
  const cited: WebSource[] = [];
  const citations: CitationMark[] = [];
  const removeMark = (start: number, end: number): void => {
    out += text.slice(pos, start).replace(/[ \t]+$/, "");
    pos = end;
  };
  let match: RegExpExecArray | null;
  while ((match = bracket.exec(text)) !== null) {
    const start = match.index;
    const end = start + match[0].length;
    if (inRanges(skipped, start, end)) continue;
    const inner = (match[1] ?? "").trim();
    if (inner.toLowerCase() === "no source") {
      removeMark(start, end);
      continue;
    }
    if (!/^\d+(?:\s*,\s*\d+)*$/.test(inner)) continue;
    const numbers = inner
      .split(",")
      .map((part) => Number.parseInt(part.trim(), 10))
      .filter((value) => Number.isInteger(value) && value >= 1 && value <= sources.length);
    if (numbers.length === 0) {
      removeMark(start, end);
      continue;
    }
    out += text.slice(pos, start);
    const at = out.length;
    pos = end;
    for (const oldNumber of numbers) {
      let next = oldToNew.get(oldNumber);
      if (next === undefined) {
        const source = sources[oldNumber - 1]!;
        cited.push({ ...source });
        next = cited.length;
        oldToNew.set(oldNumber, next);
      }
      citations.push({ at, source: next });
    }
  }
  out += text.slice(pos);
  return { text: out, citations, sources: cited };
}

/** Number of distinct pages fetched by a message's finished helper threads. */
export function researchPagesRead(
  chat: {
    threads: ReadonlyArray<{ id: string; head: string | null }>;
    messages: ReadonlyArray<Pick<Message, "id" | "rounds">>;
  },
  partThreadIds: readonly (string | undefined)[],
): number {
  const keys = new Set<string>();
  for (const threadId of partThreadIds) {
    if (threadId === undefined) continue;
    const thread = chat.threads.find((item) => item.id === threadId);
    const head = thread === undefined ? undefined : chat.messages.find((m) => m.id === thread.head);
    for (const round of head?.rounds ?? []) {
      for (const call of round.calls) {
        if (call.name !== "fetch_page" || call.state !== "done") continue;
        const url = call.fetch?.url ?? (typeof call.input.url === "string" ? call.input.url : "");
        if (url.length > 0) keys.add(normalizeSourceUrl(url));
      }
    }
  }
  return keys.size;
}

/** Count pages in one helper's rounds for its part row. */
export function helperPagesFromRounds(rounds: readonly ToolRound[]): number {
  const keys = new Set<string>();
  for (const round of rounds) {
    for (const call of round.calls) {
      if (call.name !== "fetch_page" || call.state !== "done") continue;
      const url = call.fetch?.url ?? (typeof call.input.url === "string" ? call.input.url : "");
      if (url.length > 0) keys.add(normalizeSourceUrl(url));
    }
  }
  return keys.size;
}
