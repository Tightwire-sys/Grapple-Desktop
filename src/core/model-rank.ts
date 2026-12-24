/** One successful send, kept on this Mac so the picker can rank your own habits. */
export interface ModelUse {
  provider: string;
  id: string;
  at: string;
}

/** Used within this many days. */
const USE_WINDOW_DAYS = 30;
/** Each send is worth half as much after this many days. */
const DECAY_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;

function scoreFor(
  uses: readonly ModelUse[],
  provider: string,
  id: string,
  nowMs: number,
): number {
  let score = 0;
  for (const use of uses) {
    if (use.provider !== provider || use.id !== id) continue;
    const at = Date.parse(use.at);
    if (!Number.isFinite(at)) continue;
    // A clock that jumped back must not make a send worth more than a fresh one.
    const ageDays = Math.max(0, (nowMs - at) / DAY_MS);
    if (ageDays > USE_WINDOW_DAYS) continue;
    score += 0.5 ** (ageDays / DECAY_DAYS);
  }
  return score;
}

/**
 * Sorts one group: your own recent use, then the provider's popularity order
 * (the model's place in `models`), then the name.
 */
export function rankModels<T extends { provider: string; id: string; name: string }>(
  models: T[],
  usage: readonly ModelUse[],
  now: string,
): T[] {
  const nowMs = Date.parse(now);
  const safeNow = Number.isFinite(nowMs) ? nowMs : 0;
  const scores = new Map(models.map((model) => [model, scoreFor(usage, model.provider, model.id, safeNow)]));
  return models
    .map((model, index) => ({ model, index }))
    .sort((left, right) => {
      const byScore = (scores.get(right.model) ?? 0) - (scores.get(left.model) ?? 0);
      if (byScore !== 0) return byScore;
      if (left.index !== right.index) return left.index - right.index;
      return left.model.name < right.model.name ? -1 : left.model.name > right.model.name ? 1 : 0;
    })
    .map((entry) => entry.model);
}
