/** The splash's one themed line, chosen from the intro's progress alone. */
export function splashLine(progress: number): string {
  if (progress < 0.4) return "Coiling rope…";
  if (progress < 0.8) return "Checking the knots…";
  return "Ready to throw";
}
