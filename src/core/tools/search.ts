import {
  LINK_SEARCH_MAX_FILES,
  TOOL_SEARCH_FILE_HITS,
  TOOL_SEARCH_LINE_MAX,
  TOOL_SEARCH_MAX_HITS,
  TOOL_SEARCH_SCAN_MAX,
} from "../config";
import { bm25Term } from "../bm25";
import { formatResult } from "./envelope";

const SEARCH_CUT_HINT = "Narrow it with path or glob, or use read_file to see more of a file.";

export interface SearchHit {
  path: string;
  line: number;
  text: string;
}

export interface SearchFileMatch {
  path: string;
  length: number;
  counts: number[];
  hasQuery: boolean;
  matchingLines: number;
  lines: SearchHit[];
}

export interface SearchDocPending {
  path: string;
  size: number;
  modified: number;
}

export interface ToolSearchResponse {
  /** Older responses and pattern searches only carry hits. */
  hits?: SearchHit[];
  stopped?: boolean;
  capped?: boolean;
  files?: SearchFileMatch[];
  filesSearched?: number;
  totalWords?: number;
  missedTime?: number;
  noText?: number;
  unreadable?: number;
  cloud?: number;
}

function hitText(text: string): string {
  const trimmed = text.trim();
  const chars = Array.from(trimmed);
  return chars.length > TOOL_SEARCH_LINE_MAX
    ? `${chars.slice(0, TOOL_SEARCH_LINE_MAX).join("")}…`
    : trimmed;
}

function isDocumentPath(path: string): boolean {
  const lower = path.toLowerCase();
  return lower.endsWith(".pdf") || lower.endsWith(".docx");
}

function hitLine(hit: SearchHit): string {
  const location = isDocumentPath(hit.path) ? `p${hit.line}` : String(hit.line);
  return `${hit.path}:${location}: ${hitText(hit.text)}`;
}

function folderOf(path: string): string {
  const slash = path.indexOf("/");
  return slash === -1 ? "./" : `${path.slice(0, slash)}/`;
}

function docNote(count: number | undefined, one: string, many: string): string | null {
  if (count === undefined || count <= 0) return null;
  return count === 1 ? one : many;
}

function searchHeaders(response: ToolSearchResponse): Record<string, string> | undefined {
  const parts: string[] = [];
  if (response.capped === true) {
    parts.push(`Stopped at ${LINK_SEARCH_MAX_FILES} files in a linked folder.`);
  }
  const cloud = docNote(
    response.cloud,
    "1 item is in iCloud and not on this Mac, so it wasn't searched. Use read_file on it to download it.",
    `${response.cloud} items are in iCloud and not on this Mac, so they weren't searched. Use read_file on one to download it.`,
  );
  if (cloud !== null) parts.push(cloud);
  const missed = docNote(
    response.missedTime,
    "1 PDF or Word file wasn't read in time. Search again to include it.",
    `${response.missedTime} PDF or Word files weren't read in time. Search again to include them.`,
  );
  if (missed !== null) parts.push(missed);
  const noText = docNote(
    response.noText,
    "1 PDF or Word file has no text to search.",
    `${response.noText} PDF or Word files have no text to search.`,
  );
  if (noText !== null) parts.push(noText);
  const unreadable = docNote(
    response.unreadable,
    "1 PDF or Word file couldn't be read.",
    `${response.unreadable} PDF or Word files couldn't be read.`,
  );
  if (unreadable !== null) parts.push(unreadable);
  return parts.length === 0 ? undefined : { note: parts.join(" ") };
}

function withHint(
  headers: Record<string, string> | undefined,
  cut: boolean,
): Record<string, string> | undefined {
  if (!cut) return headers;
  return { ...(headers ?? {}), hint: SEARCH_CUT_HINT };
}

function rankedFiles(response: ToolSearchResponse): SearchFileMatch[] {
  const files = response.files ?? [];
  const searched = response.filesSearched ?? files.length;
  const totalWords =
    response.totalWords ?? files.reduce((sum, file) => sum + file.length, 0);
  const averageLength = searched > 0 && totalWords > 0 ? totalWords / searched : 1;
  const wordCount = files.reduce((max, file) => Math.max(max, file.counts.length), 0);
  const documentFrequency = Array.from({ length: wordCount }, (_, index) =>
    files.filter((file) => (file.counts[index] ?? 0) > 0).length,
  );
  const scored = files.map((file) => {
    let score = 0;
    for (let index = 0; index < wordCount; index += 1) {
      const frequency = file.counts[index] ?? 0;
      if (frequency === 0) continue;
      score += bm25Term(
        frequency,
        file.length,
        averageLength,
        searched,
        documentFrequency[index] ?? 0,
      );
    }
    return { file, score };
  });
  return scored
    .sort((left, right) => {
      if (left.file.hasQuery !== right.file.hasQuery) {
        return left.file.hasQuery ? -1 : 1;
      }
      if (left.score !== right.score) return right.score - left.score;
      return left.file.path < right.file.path
        ? -1
        : left.file.path > right.file.path
          ? 1
          : 0;
    })
    .map(({ file }) => file);
}

function folderCountsFromFiles(files: readonly SearchFileMatch[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const file of files) {
    const folder = folderOf(file.path);
    counts.set(folder, (counts.get(folder) ?? 0) + file.matchingLines);
  }
  return counts;
}

function formatFolders(counts: Map<string, number>): string[] {
  return [...counts.entries()]
    .sort(
      ([leftName, leftCount], [rightName, rightCount]) =>
        rightCount - leftCount ||
        (leftName < rightName ? -1 : leftName > rightName ? 1 : 0),
    )
    .map(([folder, count]) => `${folder}  ${count}`);
}

function orderedLines(file: SearchFileMatch): SearchHit[] {
  return [...file.lines].sort((left, right) => left.line - right.line);
}

interface WordPicks {
  file: SearchFileMatch;
  all: SearchHit[];
  lines: SearchHit[];
  next: number;
}

function selectWordLines(files: readonly SearchFileMatch[], total: number): WordPicks[] {
  if (total <= TOOL_SEARCH_MAX_HITS) {
    return files
      .map((file) => {
        const all = orderedLines(file);
        return { file, all, lines: [...all], next: all.length };
      })
      .filter((pick) => pick.lines.length > 0);
  }
  let shown = 0;
  const picks = files.map((file) => {
    const all = orderedLines(file);
    const take = Math.min(
      all.length,
      TOOL_SEARCH_FILE_HITS,
      TOOL_SEARCH_MAX_HITS - shown,
    );
    shown += take;
    return { file, all, lines: all.slice(0, take), next: take };
  });
  for (const pick of picks) {
    while (shown < TOOL_SEARCH_MAX_HITS && pick.next < pick.all.length) {
      const hit = pick.all[pick.next];
      pick.next += 1;
      if (hit === undefined) break;
      pick.lines.push(hit);
      shown += 1;
    }
  }
  return picks.filter((pick) => pick.lines.length > 0);
}

function formatWordSearch(
  response: ToolSearchResponse,
  headers: Record<string, string> | undefined,
): string {
  const files = rankedFiles(response);
  const total = files.reduce((sum, file) => sum + file.matchingLines, 0);
  if (total === 0) {
    return formatResult({
      status: "ok",
      meta: "hits=0",
      ...(headers === undefined ? {} : { headers }),
      payload: "",
    });
  }
  const picks = selectWordLines(files, total);
  const shown = picks.reduce((sum, pick) => sum + pick.lines.length, 0);
  const truncated = shown < total;
  const meta = truncated
    ? `hits=${shown}/${total}`
    : `hits=${total}/${total}`;
  const finalHeaders = withHint(headers, truncated);
  const lines = picks.flatMap((pick) => pick.lines);
  if (!truncated) {
    return formatResult({
      status: "ok",
      meta,
      ...(finalHeaders === undefined ? {} : { headers: finalHeaders }),
      payload: lines.map(hitLine).join("\n"),
    });
  }
  const payload = [
    ...lines.map(hitLine),
    "",
    "Hits by folder:",
    ...formatFolders(folderCountsFromFiles(files)),
  ].join("\n");
  return formatResult({
    status: "truncated",
    meta,
    ...(finalHeaders === undefined ? {} : { headers: finalHeaders }),
    payload,
  });
}

/** Core owns the caps, ranking and the payload shape; Rust only walks and matches. */
export function formatSearchResult(response: ToolSearchResponse): string {
  const headers = searchHeaders(response);
  if (response.files !== undefined) {
    return formatWordSearch(response, headers);
  }
  const hits = response.hits ?? [];
  const total = hits.length;
  if (total === 0 && !response.stopped) {
    return formatResult({
      status: "ok",
      meta: "hits=0",
      ...(headers === undefined ? {} : { headers }),
      payload: "",
    });
  }
  const shownHits = hits.slice(0, TOOL_SEARCH_MAX_HITS);
  const shown = shownHits.length;
  const truncated = response.stopped || shown < total;
  const meta = response.stopped
    ? `hits=${TOOL_SEARCH_SCAN_MAX}+/…`
    : truncated
      ? `hits=${shown}/${total}`
      : `hits=${total}/${total}`;
  const finalHeaders = withHint(headers, truncated);
  if (!truncated) {
    return formatResult({
      status: "ok",
      meta,
      ...(finalHeaders === undefined ? {} : { headers: finalHeaders }),
      payload: hits.map(hitLine).join("\n"),
    });
  }
  const counts = new Map<string, number>();
  for (const hit of hits) {
    const folder = folderOf(hit.path);
    counts.set(folder, (counts.get(folder) ?? 0) + 1);
  }
  const payload = [
    ...shownHits.map(hitLine),
    "",
    "Hits by folder:",
    ...formatFolders(counts),
  ].join("\n");
  return formatResult({
    status: "truncated",
    meta,
    ...(finalHeaders === undefined ? {} : { headers: finalHeaders }),
    payload,
  });
}
