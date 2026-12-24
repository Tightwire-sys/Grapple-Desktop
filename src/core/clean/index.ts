import {
  CLEAN_MIN_SAVED_FRACTION,
  CLEAN_MIN_SAVED_TOKENS,
  CLEAN_ORIGINAL_MAX_CHARS,
} from "../config";
import { estimateTokens } from "../memory";
import type { CleanedResult } from "../types";

export type CleanKind = "mcp" | "page";

const ESC = 0x1b;
const BEL = 0x07;
const STRING_ESCAPE_MAX = 2000;

/** End of an OSC or string escape sequence, or -1 when it doesn't close in time. */
function stringEscapeEnd(text: string, start: number, osc: boolean): number {
  const limit = Math.min(text.length, start + STRING_ESCAPE_MAX);
  for (let index = start; index < limit; index += 1) {
    const code = text.charCodeAt(index);
    if (code === 0x0a || code === 0x0d) return -1;
    if (osc && code === BEL) return index + 1;
    if (code === ESC && text[index + 1] === "\\") return index + 2;
  }
  return -1;
}

function stripControlAndEscapes(text: string): string {
  let out = "";
  for (let index = 0; index < text.length; ) {
    const code = text.charCodeAt(index);
    if (code === ESC) {
      const next = text[index + 1];
      if (next === "[") {
        index += 2;
        while (index < text.length) {
          const current = text.charCodeAt(index);
          if (current >= 0x40 && current <= 0x7e) {
            index += 1;
            break;
          }
          if (current >= 0x20 && current <= 0x3f) {
            index += 1;
            continue;
          }
          break;
        }
        continue;
      }
      if (next === "]" || next === "P" || next === "^" || next === "_") {
        const end = stringEscapeEnd(text, index + 2, next === "]");
        index = end === -1 ? index + 2 : end;
        continue;
      }
      if (next !== undefined && "()*+#%".includes(next)) {
        index += 3;
        continue;
      }
      index += 2;
      continue;
    }
    if (
      (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) ||
      code === 0x7f ||
      (code >= 0x80 && code <= 0x9f)
    ) {
      index += 1;
      continue;
    }
    out += text[index];
    index += 1;
  }
  return out;
}

function lastNonEmptyPart(line: string): string {
  if (!line.includes("\r")) return line;
  const parts = line.split("\r");
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const part = parts[index]!;
    if (part.length > 0) return part;
  }
  return "";
}

function minifyJsonWhitespace(text: string): string | null {
  const trimmed = text.trim();
  if (!(trimmed.startsWith("{") || trimmed.startsWith("["))) return null;
  if (!(trimmed.endsWith("}") || trimmed.endsWith("]"))) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (typeof parsed !== "object" || parsed === null) return null;
  } catch {
    return null;
  }
  let out = "";
  let inString = false;
  let escaped = false;
  for (let index = 0; index < trimmed.length; index += 1) {
    const char = trimmed[index]!;
    if (inString) {
      out += char;
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      out += char;
      continue;
    }
    if (char === " " || char === "\t" || char === "\n" || char === "\r") continue;
    out += char;
  }
  return out;
}

const PROGRESS_BAR = /\[[=\-#>. \u2580-\u259f]*[=\-#>.\u2580-\u259f][=\-#>. \u2580-\u259f]*\]|[\u2580-\u259f]{2,}/;
const PERCENT = /(\d+(?:\.\d+)?)\s*%/g;

function progressPercent(line: string): number | null {
  if (!PROGRESS_BAR.test(line)) return null;
  let last: number | null = null;
  PERCENT.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = PERCENT.exec(line)) !== null) {
    const value = Number(match[1]);
    if (Number.isFinite(value)) last = value;
  }
  return last;
}

function collapseProgress(lines: string[]): string[] {
  const out: string[] = [];
  let run: Array<{ line: string; percent: number }> = [];
  const flush = (): void => {
    if (run.length >= 3) {
      const last = run[run.length - 1]!;
      out.push(`[progress: ${run.length} updates, last one ${last.percent}%]`);
    } else {
      for (const item of run) out.push(item.line);
    }
    run = [];
  };
  for (const line of lines) {
    const percent = progressPercent(line);
    if (percent === null) {
      flush();
      out.push(line);
      continue;
    }
    const previous = run[run.length - 1];
    if (previous !== undefined && percent < previous.percent) flush();
    run.push({ line, percent });
  }
  flush();
  return out;
}

function collapseRepeats(lines: string[]): string[] {
  const out: string[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index]!;
    let end = index + 1;
    while (end < lines.length && lines[end] === line) end += 1;
    const count = end - index;
    if (count >= 4 && line.length > 0) {
      out.push(line);
      out.push(`[the line above came ${count - 1} more times]`);
    } else {
      for (let at = index; at < end; at += 1) out.push(line);
    }
    index = end;
  }
  return out;
}

/** Clean one tool result's text. Runs once, in time proportional to its length. */
export function cleanText(text: string, options: { keepTwoSpaces?: boolean } = {}): string {
  const noEscapes = stripControlAndEscapes(text);
  const normalizedLines = noEscapes
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map(lastNonEmptyPart);
  const normalized = normalizedLines.join("\n");

  const minified = minifyJsonWhitespace(normalized);
  if (minified !== null) return minified;

  const trimmedEnds = normalizedLines
    .map((line) => {
      const trailing = /([ \t]+)$/.exec(line)?.[1] ?? "";
      const base = trailing.length === 0 ? line : line.slice(0, -trailing.length);
      if (options.keepTwoSpaces === true && / {2,}$/.test(line)) return `${base}  `;
      return base;
    })
    .join("\n");

  const collapsedBlanks: string[] = [];
  const lines = trimmedEnds.split("\n");
  let blankRun = 0;
  for (const line of lines) {
    if (line.length === 0) {
      blankRun += 1;
      continue;
    }
    if (blankRun > 0) {
      const kept = blankRun >= 3 ? 1 : blankRun;
      for (let index = 0; index < kept; index += 1) collapsedBlanks.push("");
      blankRun = 0;
    }
    collapsedBlanks.push(line);
  }
  if (blankRun > 0) {
    const kept = blankRun >= 3 ? 1 : blankRun;
    for (let index = 0; index < kept; index += 1) collapsedBlanks.push("");
  }

  return collapseProgress(collapseRepeats(collapsedBlanks)).join("\n");
}

/** Whether cleaning saved at least the configured tokens and share of the original. */
export function cleaningQualifies(original: string, cleaned: string): boolean {
  const originalTokens = estimateTokens(original);
  const sentTokens = estimateTokens(cleaned);
  const saved = originalTokens - sentTokens;
  if (saved <= 0) return false;
  if (saved < CLEAN_MIN_SAVED_TOKENS) return false;
  return saved * 100 >= originalTokens * CLEAN_MIN_SAVED_FRACTION * 100;
}

/** The stored record for a cleaned result, with the original capped at 100,000 characters. */
export function cleanedRecord(
  original: string,
  sent: string,
  uncleanedTokens?: number,
): CleanedResult {
  const originalTokens = estimateTokens(original);
  const sentTokens = estimateTokens(sent);
  const cut = original.length > CLEAN_ORIGINAL_MAX_CHARS;
  return {
    original: cut ? original.slice(0, CLEAN_ORIGINAL_MAX_CHARS) : original,
    originalTokens,
    ...(uncleanedTokens === undefined ? {} : { uncleanedTokens }),
    sentTokens,
    ...(cut ? { cut: true as const } : {}),
  };
}

/** Clean a whole result string directly; useful for the fetch_page content path. */
export function cleanResultText(
  original: string,
  kind: CleanKind,
): { content: string; cleaned?: CleanedResult } {
  const cleaned = cleanText(original, { keepTwoSpaces: kind === "page" });
  if (!cleaningQualifies(original, cleaned)) return { content: original };
  return { content: cleaned, cleaned: cleanedRecord(original, cleaned) };
}

/** For the Original panel: show terminal escapes visibly as `\e` without acting on them. */
export function showEscapes(text: string): string {
  return text.replace(/\u001b/g, "\\e");
}
