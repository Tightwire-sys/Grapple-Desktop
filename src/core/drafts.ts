import { DRAFTS_MAX_BYTES, DRAFTS_MAX_COUNT } from "./config";
import { isRecord } from "./is-record";

export interface DraftEntry {
  text: string;
  quotes: string[];
  at: number;
}

export type DraftsMap = Record<string, DraftEntry>;

export interface ParsedDrafts {
  valid: boolean;
  drafts: DraftsMap;
}

export const NEW_TAB_DRAFT_KEY = "new-tab";

export function chatDraftKey(chatId: string, threadId: string): string {
  return `chat:${chatId}:${threadId}`;
}

export function folderDraftKey(folder: string): string {
  return `folder:${folder}`;
}

function parseEntry(value: unknown): DraftEntry | null {
  if (!isRecord(value)) return null;
  const { text, quotes, at } = value;
  if (typeof text !== "string") return null;
  if (!Array.isArray(quotes) || quotes.some((quote) => typeof quote !== "string")) return null;
  if (typeof at !== "number" || !Number.isFinite(at)) return null;
  return { text, quotes: [...quotes], at };
}

/** Parses a drafts file. Invalid top levels are reported; bad entries are skipped. */
export function parseDrafts(text: string): ParsedDrafts {
  if (text.length === 0) return { valid: true, drafts: {} };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { valid: false, drafts: {} };
  }
  if (!isRecord(value) || value.version !== 1 || !isRecord(value.drafts)) {
    return { valid: false, drafts: {} };
  }
  const drafts: DraftsMap = {};
  for (const [key, raw] of Object.entries(value.drafts)) {
    if (key.length === 0) continue;
    const entry = parseEntry(raw);
    if (entry !== null) drafts[key] = entry;
  }
  return { valid: true, drafts };
}

export function serializeDrafts(drafts: DraftsMap): string {
  return JSON.stringify({ version: 1, drafts });
}

function bytesOf(text: string): number {
  return new TextEncoder().encode(text).length;
}

/**
 * Enforces the count and byte caps, dropping the oldest entries first and
 * never dropping `keepKey`. The caller leaves out a keepKey that can't fit.
 */
export function fitDraftsForSave(
  drafts: DraftsMap,
  keepKey: string | null,
  maxCount: number = DRAFTS_MAX_COUNT,
  maxBytes: number = DRAFTS_MAX_BYTES,
): DraftsMap {
  const next: DraftsMap = { ...drafts };
  const others = Object.keys(next)
    .filter((key) => key !== keepKey)
    .sort((left, right) => next[left]!.at - next[right]!.at || left.localeCompare(right));
  let count = Object.keys(next).length;
  let size = bytesOf(serializeDrafts(next));
  while ((count > maxCount || size > maxBytes) && others.length > 0) {
    const victim = others.shift()!;
    delete next[victim];
    count -= 1;
    size = bytesOf(serializeDrafts(next));
  }
  return next;
}
