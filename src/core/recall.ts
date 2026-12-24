import { bm25Term } from "./bm25";
import {
  MEMORY_CHARS_PER_TOKEN,
  RECALL_BODY_WEIGHT,
  RECALL_KEYWORDS_WEIGHT,
  RECALL_MAX_RESULTS,
  RECALL_MAX_TOKENS,
  RECALL_STOP_WORDS,
  RECALL_TITLE_WEIGHT,
} from "./config";
import type { Note } from "./notes";

export const RECALL_NO_MATCH =
  "No notes match. The index above lists every note's title and keywords.";
export const RECALL_CUT_MARKER = "[cut at the recall limit]";

const STOP_WORDS = new Set<string>(RECALL_STOP_WORDS);

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((token) => token.length > 0 && !STOP_WORDS.has(token));
}

interface RecallMatch {
  title: string;
  keywords: string[];
  body: string;
  score: number;
}

interface IndexedNote {
  note: Note;
  frequencies: Map<string, number>;
  length: number;
}

function addTokens(
  frequencies: Map<string, number>,
  tokens: readonly string[],
  weight: number,
): number {
  for (const token of tokens) {
    frequencies.set(token, (frequencies.get(token) ?? 0) + weight);
  }
  return tokens.length * weight;
}

function search(query: string, notes: readonly Note[]): RecallMatch[] {
  const queryTokens = [...new Set(tokenize(query))];
  if (queryTokens.length === 0 || notes.length === 0) return [];
  const docs: IndexedNote[] = notes.map((note) => {
    const frequencies = new Map<string, number>();
    let length = 0;
    length += addTokens(frequencies, tokenize(note.title), RECALL_TITLE_WEIGHT);
    for (const keyword of note.keywords) {
      length += addTokens(frequencies, tokenize(keyword), RECALL_KEYWORDS_WEIGHT);
    }
    length += addTokens(frequencies, tokenize(note.body), RECALL_BODY_WEIGHT);
    return { note, frequencies, length };
  });
  const totalLength = docs.reduce((sum, doc) => sum + doc.length, 0);
  const averageLength = totalLength > 0 ? totalLength / docs.length : 1;
  const documentFrequency = new Map<string, number>();
  for (const token of queryTokens) {
    let count = 0;
    for (const doc of docs) {
      if ((doc.frequencies.get(token) ?? 0) > 0) count += 1;
    }
    documentFrequency.set(token, count);
  }
  const scores = docs.map((doc, index) => {
    let score = 0;
    for (const token of queryTokens) {
      const frequency = doc.frequencies.get(token) ?? 0;
      if (frequency === 0) continue;
      const df = documentFrequency.get(token) ?? 0;
      score += bm25Term(frequency, doc.length, averageLength, docs.length, df);
    }
    return { doc, index, score };
  });
  return scores
    .filter((item) => item.score > 0)
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .slice(0, RECALL_MAX_RESULTS)
    .map(({ doc, score }) => ({
      title: doc.note.title,
      keywords: [...doc.note.keywords],
      body: doc.note.body,
      score,
    }));
}

export function searchNotes(query: string, notes: readonly Note[]): RecallMatch[];
export function searchNotes(notes: readonly Note[], query: string): RecallMatch[];
export function searchNotes(
  first: string | readonly Note[],
  second: string | readonly Note[],
): RecallMatch[] {
  return typeof first === "string"
    ? search(first, second as readonly Note[])
    : search(second as string, first);
}

/** Format matched notes with their full bodies, capped at the recall token limit. */
export function formatRecallResults(
  matches: readonly RecallMatch[],
  maxTokens = RECALL_MAX_TOKENS,
): string {
  if (matches.length === 0) return RECALL_NO_MATCH;
  const maxChars = maxTokens * MEMORY_CHARS_PER_TOKEN;
  let out = "";
  for (const match of matches) {
    const separator = out.length === 0 ? "" : "\n\n";
    const header = `${match.title}\nKeywords: ${match.keywords.join(", ")}\n\n`;
    const full = `${separator}${header}${match.body}`;
    if (out.length + full.length <= maxChars) {
      out += full;
      continue;
    }
    const prefix = `${separator}${header}`;
    const remaining = maxChars - (out.length + prefix.length);
    if (remaining >= RECALL_CUT_MARKER.length) {
      const room = remaining - RECALL_CUT_MARKER.length;
      const body = match.body.slice(0, room).trimEnd();
      out += `${prefix}${body}${RECALL_CUT_MARKER}`;
    }
    break;
  }
  return out;
}

export function recallNotes(
  query: string,
  notes: readonly Note[],
  maxTokens = RECALL_MAX_TOKENS,
): string {
  return formatRecallResults(search(query, notes), maxTokens);
}
