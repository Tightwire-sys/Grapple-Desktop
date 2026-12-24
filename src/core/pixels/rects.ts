/**
 * Turns a sprite's text rows into rectangles. Pure: the pack's DOM helpers
 * (`toSvgString`, `renderPixelSvg`, the splash and logo mounts) stay out.
 */

export type PixelChannel = "h" | "^" | "#" | "d" | "s" | "w" | "@" | "~" | "-" | "=" | "+" | "!";

export interface PixelRect {
  x: number;
  y: number;
  w: number;
  h: number;
  fill: string;
}

/** Each channel's token name, exactly as the pack writes it. */
export const CHANNEL_FILL: Record<PixelChannel, string> = {
  h: "var(--px-accent-hi)",
  "^": "var(--px-accent-hi)",
  "#": "var(--px-accent)",
  d: "var(--px-accent-lo)",
  s: "var(--px-accent-soft)",
  w: "var(--px-surface)",
  "@": "var(--px-fg)",
  "~": "var(--px-mute)",
  "-": "var(--px-line2)",
  "=": "var(--px-line)",
  "+": "var(--px-ok)",
  "!": "var(--px-warn)",
};

/** The owner's second icon set: one letter per token, next to the pack's map. */
export const ICON_CHANNEL_FILL: Record<string, string> = {
  A: "var(--accent)",
  "1": "var(--icon-1)",
  "2": "var(--icon-2)",
  H: "var(--icon-hi)",
  P: "var(--icon-paper)",
  K: "var(--icon-ink)",
  F: "var(--text-faint)",
  G: "var(--ok)",
};

/** One rect per horizontal run, filled from `map`; anything unknown is empty. */export function bitmapToRectsWithMap(
  rows: readonly string[],
  map: Readonly<Record<string, string>>,
): PixelRect[] {
  const rects: PixelRect[] = [];
  for (let y = 0; y < rows.length; y += 1) {
    const row = rows[y] ?? "";
    let x = 0;
    while (x < row.length) {
      const ch = row.charAt(x);
      const fill = map[ch];
      if (fill === undefined) {
        x += 1;
        continue;
      }
      let w = 1;
      while (x + w < row.length && row.charAt(x + w) === ch) w += 1;
      rects.push({ x, y, w, h: 1, fill });
      x += w;
    }
  }
  return rects;
}

/** One rect per horizontal run; a dot, a space or an unknown letter is empty. */
export function bitmapToRects(
  rows: readonly string[],
  overrides?: Partial<Record<PixelChannel, string>>,
): PixelRect[] {
  return bitmapToRectsWithMap(rows, { ...CHANNEL_FILL, ...overrides });
}
