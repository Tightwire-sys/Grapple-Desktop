import { RESEARCH_REPORT_MAX_TOKENS } from "../config";
import { estimateTokens } from "../memory";
import { contextWindowFor } from "../model-limits";
import type { ContextCatalog } from "../model-limits";
import type { EffortLevel } from "../effort";
import type { Conversation, ModelRef, WebSource } from "../types";
import { RESEARCH_REPORT_SYSTEM_TEXT } from "./texts";

export { RESEARCH_REPORT_SYSTEM_TEXT };

export function reportConversation(input: {
  id: string;
  title: string;
  model: ModelRef;
  messageId: string;
  createdAt: string;
  text: string;
  effort?: EffortLevel;
}): Conversation {
  return {
    id: input.id,
    title: input.title,
    model: { provider: input.model.provider, id: input.model.id },
    system: RESEARCH_REPORT_SYSTEM_TEXT,
    maxOutputTokens: RESEARCH_REPORT_MAX_TOKENS,
    ...(input.effort === undefined ? {} : { effort: input.effort }),
    messages: [
      {
        id: input.messageId,
        role: "user",
        text: input.text,
        createdAt: input.createdAt,
      },
    ],
  };
}

function sourceLine(source: WebSource, index: number): string {
  const title = source.title !== undefined && source.title.length > 0 ? source.title : source.url;
  return `${index + 1}. ${title} — ${source.url}`;
}

function buildReportText(input: {
  question: string;
  parts: ReadonlyArray<{ question: string; findings: string }>;
  sources: readonly WebSource[];
}): string {
  const chunks: string[] = [
    "The person's question:",
    input.question,
    "",
    "Findings for each question:",
  ];
  for (const part of input.parts) {
    chunks.push("", `## ${part.question}`, part.findings);
  }
  chunks.push("", "Sources:");
  if (input.sources.length === 0) chunks.push("(none)");
  else input.sources.forEach((source, index) => chunks.push(sourceLine(source, index)));
  return chunks.join("\n");
}

function cutAtLine(text: string, maxChars: number): string {
  if (maxChars <= 0) return "";
  if (text.length <= maxChars) return text;
  const slice = text.slice(0, maxChars);
  const lastNewline = slice.lastIndexOf("\n");
  if (lastNewline > 0) return slice.slice(0, lastNewline);
  return slice;
}

/** The report's one user message, cutting every part's findings equally to fit the context limit. */
export function buildReportInput(input: {
  question: string;
  parts: ReadonlyArray<{ question: string; findings: string }>;
  sources: readonly WebSource[];
  model: ModelRef;
  catalog?: ContextCatalog;
}): string {
  let parts = input.parts.map((part) => ({ ...part }));
  const limit = contextWindowFor(input.model, input.catalog);
  if (limit !== null) {
    const totalFindings = parts.reduce((sum, part) => sum + part.findings.length, 0);
    if (totalFindings > 0) {
      const base = buildReportText({
        question: input.question,
        parts: parts.map((part) => ({ ...part, findings: "" })),
        sources: input.sources,
      });
      const reserved =
        estimateTokens(RESEARCH_REPORT_SYSTEM_TEXT) +
        estimateTokens(base) +
        RESEARCH_REPORT_MAX_TOKENS +
        200;
      const availableChars = Math.max(0, (limit - reserved) * 4);
      if (totalFindings > availableChars) {
        const share = availableChars / totalFindings;
        parts = parts.map((part) => ({
          ...part,
          findings: cutAtLine(part.findings, Math.floor(part.findings.length * share)),
        }));
      }
    }
  }
  return buildReportText({
    question: input.question,
    parts,
    sources: input.sources,
  });
}
