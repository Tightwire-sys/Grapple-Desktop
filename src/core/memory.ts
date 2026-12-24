import { MEMORY_CHARS_PER_TOKEN, MEMORY_FACT_MAX_CHARS } from "./config";

/** `<root>/.grapple/memory.md`, the one plain-text memory file per profile. */
export const MEMORY_FILE_PATH = ".grapple/memory.md";

export interface MemoryFact {
  /** 0-based line index in memory.md. */
  line: number;
  text: string;
}

interface ParsedMemory {
  facts: MemoryFact[];
}

export const MEMORY_FACT_TOO_LONG = `Keep it under ${MEMORY_FACT_MAX_CHARS} characters.`;

/** Every line that starts with `- ` is one fact; everything else stays untouched. */
export function parseMemory(text: string): ParsedMemory {
  if (text.length === 0) return { facts: [] };
  const facts: MemoryFact[] = [];
  const lines = text.split("\n");
  for (let line = 0; line < lines.length; line += 1) {
    const raw = lines[line]!;
    if (!raw.startsWith("- ")) continue;
    const fact = raw.slice(2).trim();
    if (fact.length > 0) facts.push({ line, text: fact });
  }
  return { facts };
}

/** A fact is one line: newlines become spaces and surrounding space is trimmed. */
export function foldFact(fact: string): string {
  return fact.replace(/\r\n|\r|\n/g, " ").trim();
}

export function normalizeFact(
  fact: string,
): { ok: true; text: string } | { ok: false; error: string } {
  const text = foldFact(fact);
  if (text.length > MEMORY_FACT_MAX_CHARS) {
    return { ok: false, error: MEMORY_FACT_TOO_LONG };
  }
  return { ok: true, text };
}

function factLine(fact: string): string {
  const checked = normalizeFact(fact);
  if (!checked.ok) throw new Error(checked.error);
  if (checked.text.length === 0) throw new Error("A fact can't be empty.");
  return checked.text;
}

function replaceLine(original: string, text: string): string {
  return original.endsWith("\r") ? `${text}\r` : text;
}

/** Append a `- ` line. A new, empty file starts with the Memory heading. */
export function addFact(text: string, fact: string): string {
  const line = `- ${factLine(fact)}`;
  if (text.length === 0) return `# Memory\n\n${line}\n`;
  if (text.endsWith("\n")) return `${text}${line}\n`;
  return `${text}\n${line}\n`;
}

/** Replace one fact line and leave every other line byte-identical. */
export function editFact(text: string, line: number, fact: string): string {
  const lines = text.split("\n");
  const target = lines[line];
  if (target === undefined || !target.startsWith("- ")) return text;
  lines[line] = replaceLine(target, `- ${factLine(fact)}`);
  return lines.join("\n");
}

/** Remove one fact line and leave every other line byte-identical. */
export function forgetFact(text: string, line: number): string {
  const lines = text.split("\n");
  const target = lines[line];
  if (target === undefined || !target.startsWith("- ")) return text;
  lines.splice(line, 1);
  return lines.join("\n");
}

/** The exact system text sent for these facts, or null when there are none. */
export function memoryPrompt(
  facts: ReadonlyArray<string | { text: string }>,
): string | null {
  const lines = facts
    .map((fact) => (typeof fact === "string" ? fact : fact.text))
    .filter((fact) => fact.length > 0);
  if (lines.length === 0) return null;
  return [
    "About the person you are helping (from Grapple memory):",
    ...lines.map((fact) => `- ${fact}`),
  ].join("\n");
}

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / MEMORY_CHARS_PER_TOKEN);
}

export function factCountText(count: number): string {
  return count === 1 ? "1 fact" : `${count} facts`;
}
