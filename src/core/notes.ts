import { NOTES_INDEX_TOKEN_BUDGET } from "./config";
import { estimateTokens } from "./memory";
import { formatTokens } from "./library-view";

const NOTES_DIR = ".grapple/notes";
export const NOTES_INDEX_HEADER =
  "Notes you can look up with recall (titles and keywords only):";

export interface Note {
  slug: string;
  title: string;
  keywords: string[];
  updated: string;
  body: string;
}

interface NoteInput {
  title: string;
  keywords: readonly string[];
  updated: string;
  body: string;
}

export function slugifyTitle(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug.length > 0 ? slug : "note";
}

export function uniqueSlug(title: string, existing: Iterable<string>): string {
  const base = slugifyTitle(title);
  const taken = new Set(existing);
  if (!taken.has(base)) return base;
  let suffix = 2;
  while (taken.has(`${base}-${suffix}`)) suffix += 1;
  return `${base}-${suffix}`;
}

export function noteFilePath(slug: string): string {
  return `${NOTES_DIR}/${slug}.md`;
}

function slugFromFileName(fileName: string): string {
  const base = fileName.split("/").pop() ?? fileName;
  return base.endsWith(".md") ? base.slice(0, -3) : base;
}

/** Parse a note file. A file without front matter uses its name as the title. */
export function parseNote(text: string, fileNameOrSlug: string): Note {
  const slug = slugFromFileName(fileNameOrSlug);
  const lines = text.split("\n");
  if (lines[0] === "---") {
    const end = lines.indexOf("---", 1);
    if (end !== -1) {
      let title = "";
      let keywords: string[] = [];
      let updated = "";
      for (let index = 1; index < end; index += 1) {
        const line = lines[index] ?? "";
        const colon = line.indexOf(":");
        if (colon === -1) continue;
        const key = line.slice(0, colon).trim();
        const value = line.slice(colon + 1).trim();
        if (key === "title") title = value;
        else if (key === "keywords") keywords = normalizeKeywords(value);
        else if (key === "updated") updated = value;
      }
      return {
        slug,
        title: title.length > 0 ? title : slug,
        keywords,
        updated,
        body: lines.slice(end + 1).join("\n"),
      };
    }
  }
  return { slug, title: slug, keywords: [], updated: "", body: text };
}

/** Write a note file byte for byte in the canonical front matter shape. */
export function writeNote(note: NoteInput): string {
  return [
    "---",
    `title: ${note.title}`,
    `keywords: ${note.keywords.join(", ")}`,
    `updated: ${note.updated}`,
    "---",
    note.body,
  ].join("\n");
}

export function normalizeKeywords(input: string | readonly string[]): string[] {
  const raw = typeof input === "string" ? [input] : input;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of raw) {
    if (typeof part !== "string") continue;
    for (const item of part.split(/[,\n]/)) {
      const keyword = item.trim();
      if (keyword.length === 0) continue;
      const key = keyword.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(keyword);
    }
  }
  return out;
}

export function noteSizeText(note: Pick<Note, "body">): string {
  return `~${formatTokens(estimateTokens(note.body))} tokens`;
}

export function noteCountText(count: number): string {
  return count === 1 ? "1 note" : `${count} notes`;
}

export function noteLine(note: Pick<Note, "title" | "keywords" | "body">): string {
  return `- ${note.title} [${note.keywords.join(", ")}] (${noteSizeText(note)})`;
}

function sortedByUpdated(notes: readonly Note[]): Note[] {
  return notes
    .map((note, index) => ({ note, index }))
    .sort(
      (left, right) =>
        right.note.updated.localeCompare(left.note.updated) || left.index - right.index,
    )
    .map((item) => item.note);
}

/** The stable notes index sent in the system text, capped by its token budget. */
export function notesIndexPrompt(notes: readonly Note[]): string | null {
  if (notes.length === 0) return null;
  const ordered = sortedByUpdated(notes);
  const lines = ordered.map(noteLine);
  const build = (kept: number): string => {
    const parts = [NOTES_INDEX_HEADER, ...lines.slice(0, kept)];
    const omitted = lines.length - kept;
    if (omitted > 0) {
      parts.push(
        `(${omitted} more notes not listed; recall searches all of them)`,
      );
    }
    return parts.join("\n");
  };
  for (let kept = lines.length; kept >= 0; kept -= 1) {
    const candidate = build(kept);
    if (estimateTokens(candidate) <= NOTES_INDEX_TOKEN_BUDGET) return candidate;
  }
  return build(0);
}

export function sortNotes(notes: readonly Note[]): Note[] {
  return sortedByUpdated(notes);
}
