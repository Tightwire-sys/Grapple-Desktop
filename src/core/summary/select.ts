/** A summary's selection-relevant shape, kept free of chat-file imports to avoid cycles. */
export interface SummaryChoice {
  id: string;
  upTo: string;
  createdAt: string;
  beforeTokens: number;
  afterTokens: number;
}

/** The newest usable summary whose upTo message is on one path. */
export function newestSummaryOnPath<T extends SummaryChoice>(
  summaries: readonly T[] | undefined,
  path: ReadonlyArray<{ id: string }>,
): T | undefined {
  if (summaries === undefined || summaries.length === 0 || path.length === 0) return undefined;
  const ids = new Set(path.map((message) => message.id));
  let best: T | undefined;
  let bestAt = -Infinity;
  for (const [index, summary] of summaries.entries()) {
    if (!ids.has(summary.upTo)) continue;
    if (summary.afterTokens >= summary.beforeTokens) continue;
    const parsed = Date.parse(summary.createdAt);
    const at = Number.isFinite(parsed) ? parsed : index;
    if (best === undefined || at >= bestAt) {
      best = summary;
      bestAt = at;
    }
  }
  return best;
}
