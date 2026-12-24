/** Words, never tokens. The status card says what it counted. */
export function countWords(text: string): number {
  return text.split(/\s+/).filter((word) => word.length > 0).length;
}

/** The New tab page's six greetings, in spec order. */
export const GREETINGS = [
  "What to grapple?",
  "What are we hooking today?",
  "Throw me a question.",
  "What's on the line?",
  "Where to next?",
  "Reel something in.",
] as const;

/** Pick one greeting from a random number in [0, 1), so tests can choose. */
export function pickGreeting(random: number): string {
  const clamped = Math.min(0.999999999, Math.max(0, random));
  const index = Math.floor(clamped * GREETINGS.length);
  return GREETINGS[index] ?? GREETINGS[0];
}
