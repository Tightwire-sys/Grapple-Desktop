export type ComposerFit = 0 | 1 | 2 | 3 | 4 | 5;

/** naturalWidths[i] is the row's natural width at level i. Picks the first level that fits, else 5. */
export function composerFit(available: number, naturalWidths: readonly number[]): ComposerFit {
  for (let level = 0; level < 6; level += 1) {
    const width = naturalWidths[level];
    if (width === undefined) break;
    if (Number.isFinite(width) && width <= available) return level as ComposerFit;
  }
  return 5;
}
