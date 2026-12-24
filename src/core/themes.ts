import {
  THEME_COLOR_MIN_CONTRAST,
  THEME_FILE_MAX_BYTES,
  THEME_NAME_MAX,
  THEME_TEXT_MIN_CONTRAST,
  THEMES_MAX,
} from "./config";
import grappleJson from "./themes/grapple.json";
import mossJson from "./themes/moss.json";
import duskJson from "./themes/dusk.json";
import contrastJson from "./themes/contrast.json";

export type ThemeFont = "figtree" | "plex" | "system";
export type ThemeMode = "dark" | "light";
export type ThemeColorKey =
  | "background"
  | "panel"
  | "card"
  | "line"
  | "text"
  | "textMuted"
  | "textFaint"
  | "accent"
  | "good"
  | "warning"
  | "error";

export type ThemeColors = Record<ThemeColorKey, string>;

export interface Theme {
  id: string;
  name: string;
  font: ThemeFont;
  dark: ThemeColors;
  light: ThemeColors;
}

export interface ThemeWarning {
  label: string;
  ratio: number;
  needed: number;
}

export interface ThemeModeWarning extends ThemeWarning {
  mode: ThemeMode;
}

export const THEME_FONTS: Record<ThemeFont, { label: string; css: string }> = {
  figtree: { label: "Figtree", css: '"Figtree", system-ui, sans-serif' },
  plex: { label: "IBM Plex Sans", css: '"IBM Plex Sans", system-ui, sans-serif' },
  system: { label: "Mac system font", css: "system-ui, sans-serif" },
};

export const THEME_COLOR_LABELS: ReadonlyArray<readonly [ThemeColorKey, string]> = [
  ["background", "Window"],
  ["panel", "Panels"],
  ["card", "Cards"],
  ["line", "Lines"],
  ["text", "Text"],
  ["textMuted", "Quiet text"],
  ["textFaint", "Faint text"],
  ["accent", "Accent"],
  ["good", "Good"],
  ["warning", "Warning"],
  ["error", "Error"],
];

const COLOR_KEYS = THEME_COLOR_LABELS.map(([key]) => key);
const COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;
const CONTROL_PATTERN = /[\u0000-\u001f\u007f]/g;
const INVALID_FILE = "That file isn't a Grapple theme.";
const NEWER_FILE = "This theme needs a newer Grapple.";

function readBundledColors(raw: unknown): ThemeColors {
  const source = typeof raw === "object" && raw !== null && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
  const colors = {} as ThemeColors;
  for (const key of COLOR_KEYS) {
    const value = Object.prototype.hasOwnProperty.call(source, key) ? source[key] : undefined;
    if (typeof value !== "string" || !COLOR_PATTERN.test(value)) {
      throw new Error("A bundled theme has an invalid color.");
    }
    colors[key] = value;
  }
  return colors;
}

const GRAPPLE_COLORS = {
  dark: readBundledColors(grappleJson.dark),
  light: readBundledColors(grappleJson.light),
};

function sanitizeColors(raw: unknown, fallback: ThemeColors): ThemeColors {
  const source = typeof raw === "object" && raw !== null && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
  const colors = {} as ThemeColors;
  for (const key of COLOR_KEYS) {
    const value = Object.prototype.hasOwnProperty.call(source, key) ? source[key] : undefined;
    colors[key] =
      typeof value === "string" && COLOR_PATTERN.test(value) ? value : fallback[key];
  }
  return colors;
}

function readThemeObject(raw: unknown, id: string): Theme | string {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return INVALID_FILE;
  const source = raw as Record<string, unknown>;
  if (!Object.prototype.hasOwnProperty.call(source, "grappleTheme")) return INVALID_FILE;
  const version = source.grappleTheme;
  if (typeof version !== "number") return INVALID_FILE;
  if (version > 1) return NEWER_FILE;
  if (version !== 1) return INVALID_FILE;

  const rawName = typeof source.name === "string" ? source.name : "";
  const cleaned = Array.from(rawName.replace(CONTROL_PATTERN, "").trim())
    .slice(0, THEME_NAME_MAX)
    .join("");
  const name = cleaned.length > 0 ? cleaned : "Imported theme";
  const font: ThemeFont =
    source.font === "plex" || source.font === "system" || source.font === "figtree"
      ? source.font
      : "figtree";
  return {
    id,
    name,
    font,
    dark: sanitizeColors(source.dark, GRAPPLE_COLORS.dark),
    light: sanitizeColors(source.light, GRAPPLE_COLORS.light),
  };
}

function bundledTheme(id: string, raw: unknown): Theme {
  const theme = readThemeObject(raw, id);
  if (typeof theme === "string") throw new Error(theme);
  return theme;
}

export const BUNDLED_THEMES: readonly Theme[] = [
  bundledTheme("grapple", grappleJson),
  bundledTheme("moss", mossJson),
  bundledTheme("dusk", duskJson),
  bundledTheme("contrast", contrastJson),
];

export function parseThemeFile(text: string): Theme | string {
  if (new TextEncoder().encode(text).length > THEME_FILE_MAX_BYTES) return INVALID_FILE;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return INVALID_FILE;
  }
  return readThemeObject(parsed, "");
}

export function cloneTheme(theme: Theme): Theme {
  return {
    ...theme,
    dark: { ...theme.dark },
    light: { ...theme.light },
  };
}

export function serializeThemeFile(theme: Theme): string {
  const colors = (mode: ThemeColors) => {
    const out: Record<string, string> = {};
    for (const key of COLOR_KEYS) out[key] = mode[key];
    return out;
  };
  return (
    JSON.stringify(
      {
        grappleTheme: 1,
        name: theme.name,
        font: theme.font,
        dark: colors(theme.dark),
        light: colors(theme.light),
      },
      null,
      2,
    ) + "\n"
  );
}

function toRgb(value: string): [number, number, number] {
  return [1, 3, 5].map((index) =>
    Number.parseInt(value.slice(index, index + 2), 16),
  ) as [number, number, number];
}

function hex(channels: number[]): string {
  return (
    "#" +
    channels
      .map((value) => Math.round(value).toString(16).padStart(2, "0"))
      .join("")
  );
}

function mix(a: string, b: string | number[], p: number): string {
  const x = toRgb(a);
  const y = Array.isArray(b) ? b : toRgb(b);
  return hex(x.map((value, index) => value * p + y[index]! * (1 - p)));
}

function luminance(value: string): number {
  const [r, g, b] = toRgb(value).map((channel) => {
    const v = channel / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x! + 0.05) / (y! + 0.05);
}

const BLACK = [0, 0, 0];
const WHITE = hex([255, 255, 255]);

function onAccent(accent: string): string {
  const dark = mix(accent, BLACK, 0.14);
  return contrast(dark, accent) >= contrast(WHITE, accent) ? dark : WHITE;
}

/** Every token a theme sets, for one mode, without its --theme-<mode>- prefix. */
export function themeTokens(
  c: ThemeColors,
  mode: ThemeMode,
): Record<string, string> {
  const d = mode === "dark";
  const a = (p: number) => `color-mix(in srgb, ${c.text} ${p}%, transparent)`;
  const lift = (p: number) => mix(c.text, c.card, p);
  return {
    bg: c.background,
    surface: c.panel,
    "surface-2": d ? c.card : mix(c.background, c.panel, 0.5),
    sunk: d ? mix(c.background, c.panel, 0.85) : mix(c.background, c.text, 0.96),
    border: c.line,
    "border-strong": mix(c.line, c.text, 0.88),
    text: c.text,
    "text-muted": c.textMuted,
    "text-faint": c.textFaint,
    "on-accent": onAccent(c.accent),
    ok: c.good,
    danger: c.error,
    warn: c.warning,
    dot: a(d ? 6 : 8),
    hover: a(d ? 5.5 : 5),
    press: a(d ? 9 : 8.5),
    raised: c.card,
    user: d ? lift(0.03) : mix(c.background, c.panel, 0.7),
    sheet: d ? mix(c.panel, c.card, 0.65) : c.panel,
    group: c.card,
    "nav-sel": d ? lift(0.03) : c.card,
    thumb: d ? lift(0.1) : c.card,
    "seg-thumb": d ? lift(0.07) : c.card,
    composer: c.card,
    tile: d ? mix(c.panel, c.card, 0.5) : c.card,
    selbar: c.card,
    pop: c.card,
    "map-node": d ? mix(c.panel, c.card, 0.5) : c.card,
    "px-line": c.line,
    "px-line2": mix(c.line, c.text, 0.88),
    "px-fg": c.text,
    "px-mute": c.textMuted,
    "px-faint": c.textFaint,
    chain: mix(c.text, c.background, 0.24),
    "chain-hi": mix(c.text, c.background, 0.38),
  };
}

function readabilityPairs(c: ThemeColors): Array<[string, string, string, number]> {
  return [
    ["Text", c.text, c.panel, 7],
    ["Text on the window", c.text, c.background, 7],
    ["Text on cards", c.text, c.card, 7],
    ["Quiet text", c.textMuted, c.panel, 4.5],
    ["Quiet text on the window", c.textMuted, c.background, 4.5],
    ["Quiet text on cards", c.textMuted, c.card, 4.5],
    ["Faint text", c.textFaint, c.panel, 4.5],
    ["Faint text on the window", c.textFaint, c.background, 4.5],
    ["Faint text on cards", c.textFaint, c.card, 4.5],
    ["Accent", c.accent, c.panel, 4.5],
    ["Accent button text", onAccent(c.accent), c.accent, 4.5],
    ["Good", c.good, c.panel, 4.5],
    ["Warning", c.warning, c.panel, 4.5],
    ["Error", c.error, c.panel, 4.5],
  ];
}

/** Failed readability pairs, worst first. */
export function themeWarnings(colors: ThemeColors): ThemeWarning[] {
  return readabilityPairs(colors)
    .map(([label, foreground, background, needed]) => ({
      label,
      ratio: contrast(foreground, background),
      needed,
    }))
    .filter((warning) => warning.ratio < warning.needed)
    .sort(
      (left, right) =>
        left.ratio / left.needed - right.ratio / right.needed,
    );
}

/** `name` if free, otherwise `name 2`, `name 3`, … */
export function uniqueThemeName(name: string, existing: Iterable<string>): string {
  const taken = new Set(existing);
  if (!taken.has(name)) return name;
  let counter = 2;
  while (taken.has(`${name} ${counter}`)) counter += 1;
  return `${name} ${counter}`;
}

function modeWarnings(colors: ThemeColors, mode: ThemeMode): ThemeModeWarning[] {
  return readabilityPairs(colors)
    .map(([label, foreground, background, needed]) => ({
      mode,
      label,
      ratio: contrast(foreground, background),
      needed,
    }))
    .filter((warning) => warning.ratio < warning.needed);
}

/** Failed readability pairs in both modes, worst first. */
export function themeModeWarnings(theme: Theme): ThemeModeWarning[] {
  return [...modeWarnings(theme.dark, "dark"), ...modeWarnings(theme.light, "light")].sort(
    (left, right) => left.ratio / left.needed - right.ratio / right.needed,
  );
}

export function themeWarningText(warning: ThemeModeWarning): string {
  return `${warning.label} is hard to read in ${warning.mode}. Contrast is ${warning.ratio.toFixed(1)}; aim for ${warning.needed}.`;
}

function cleanToolName(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return Array.from(raw.replace(CONTROL_PATTERN, "").trim())
    .slice(0, THEME_NAME_MAX)
    .join("");
}

function parseToolColors(raw: unknown, mode: ThemeMode, errors: string[]): ThemeColors {
  const text = typeof raw === "string" ? raw : "";
  const colors = {} as ThemeColors;
  const seen = new Set<string>();
  for (const piece of text.split(/[,\r\n]+/)) {
    const segment = piece.trim();
    if (segment.length === 0) continue;
    const match = /^([A-Za-z_][A-Za-z0-9_-]*)\s*(?:[:=]\s*)?(.*)$/.exec(segment);
    if (match === null) {
      errors.push(`${mode} has an unknown color pair: ${segment}`);
      continue;
    }
    const key = match[1]!;
    const value = (match[2] ?? "").trim();
    if (seen.has(key)) {
      errors.push(`${mode}.${key} is given twice.`);
      continue;
    }
    seen.add(key);
    if (!(COLOR_KEYS as readonly string[]).includes(key)) continue;
    if (!COLOR_PATTERN.test(value)) {
      errors.push(`${mode}.${key} must be # and six hex digits.`);
      continue;
    }
    colors[key as ThemeColorKey] = value;
  }
  for (const key of COLOR_KEYS) {
    if (!seen.has(key)) errors.push(`${mode}.${key} must be # and six hex digits.`);
  }
  return colors;
}

export type ThemeToolOutcome =
  | { ok: true; theme: Theme; warnings: ThemeModeWarning[]; replacing: boolean }
  | { ok: false; error: string };

/** Validates a create_theme call before the person sees its card. */
export function themeFromToolInput(
  input: Record<string, unknown>,
  own: readonly Theme[],
): ThemeToolOutcome {
  const ownValue = (key: string): unknown =>
    Object.prototype.hasOwnProperty.call(input, key) ? input[key] : undefined;
  const errors: string[] = [];
  const name = cleanToolName(ownValue("name"));
  if (name.length === 0) {
    errors.push("A theme needs a name.");
  } else if (BUNDLED_THEMES.some((theme) => theme.name.toLowerCase() === name.toLowerCase())) {
    errors.push("That name is a built-in theme's name. Pick another.");
  }
  const rawFont = ownValue("font");
  let font: ThemeFont = "figtree";
  if (rawFont !== undefined) {
    if (rawFont === "figtree" || rawFont === "plex" || rawFont === "system") {
      font = rawFont;
    } else {
      errors.push(
        `Unknown font "${typeof rawFont === "string" ? rawFont : "invalid"}". Use figtree, plex or system.`,
      );
    }
  }
  const dark = parseToolColors(ownValue("dark"), "dark", errors);
  const light = parseToolColors(ownValue("light"), "light", errors);
  if (errors.length > 0) return { ok: false, error: errors.join("\n") };

  const theme: Theme = { id: "", name, font, dark, light };
  const hardErrors: string[] = [];
  for (const mode of ["dark", "light"] as const) {
    for (const [label, foreground, background] of readabilityPairs(theme[mode])) {
      const needed = label.startsWith("Text")
        ? THEME_TEXT_MIN_CONTRAST
        : THEME_COLOR_MIN_CONTRAST;
      const ratio = contrast(foreground, background);
      if (ratio < needed) {
        hardErrors.push(
          `${mode} ${label}: contrast is ${ratio.toFixed(1)}; aim for ${needed}.`,
        );
      }
    }
  }
  if (hardErrors.length > 0) return { ok: false, error: hardErrors.join("\n") };

  const replacing = own.some((existing) => existing.name === name);
  if (!replacing && own.length >= THEMES_MAX) {
    return { ok: false, error: `You have ${THEMES_MAX} themes. Delete one to add another.` };
  }
  return { ok: true, theme, warnings: themeModeWarnings(theme), replacing };
}

export interface ThemeUndoPayload {
  kind: "theme";
  themeId: string;
  saved: Theme;
  previousTheme: Theme | null;
  previousCurrent: string;
  previousAccent: string;
}

/** Restores the theme collection after a create_theme; null for bad stored data. */
export function parseThemeUndo(text: string): ThemeUndoPayload | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const value = parsed as Record<string, unknown>;
  if (
    value.kind !== "theme" ||
    typeof value.themeId !== "string" ||
    typeof value.previousCurrent !== "string" ||
    typeof value.previousAccent !== "string"
  ) {
    return null;
  }
  const checkTheme = (raw: unknown): Theme | null => {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
    const source = raw as Record<string, unknown>;
    if (typeof source.id !== "string" || typeof source.name !== "string") return null;
    const file = parseThemeFile(
      JSON.stringify({
        grappleTheme: 1,
        name: source.name,
        font: source.font,
        dark: source.dark,
        light: source.light,
      }),
    );
    if (typeof file === "string") return null;
    return { ...file, id: source.id };
  };
  const saved = checkTheme(value.saved);
  if (saved === null) return null;
  let previousTheme: Theme | null = null;
  if (value.previousTheme !== null && value.previousTheme !== undefined) {
    previousTheme = checkTheme(value.previousTheme);
    if (previousTheme === null) return null;
  }
  return {
    kind: "theme",
    themeId: value.themeId,
    saved,
    previousTheme,
    previousCurrent: value.previousCurrent,
    previousAccent: value.previousAccent,
  };
}

export interface ThemeCollection {
  current: string;
  own: Theme[];
}

export type ThemeUndoOutcome =
  | { ok: true; state: ThemeCollection; restoreAccent: string | null }
  | { ok: false; error: string };

/** Applies an undo copy to the profile's current theme collection. */
export function undoTheme(
  payload: ThemeUndoPayload,
  current: ThemeCollection,
): ThemeUndoOutcome {
  const found = current.own.find((theme) => theme.id === payload.themeId);
  if (
    found === undefined ||
    serializeThemeFile(found) !== serializeThemeFile(payload.saved)
  ) {
    return {
      ok: false,
      error: "This theme changed after it was made. Undo would lose those changes.",
    };
  }
  const own =
    payload.previousTheme === null
      ? current.own.filter((theme) => theme.id !== payload.themeId)
      : current.own.map((theme) =>
          theme.id === payload.themeId ? payload.previousTheme! : theme,
        );
  if (current.current !== payload.themeId) {
    return { ok: true, state: { current: current.current, own }, restoreAccent: null };
  }
  const available = [...BUNDLED_THEMES, ...own];
  const previous = available.find((theme) => theme.id === payload.previousCurrent);
  return {
    ok: true,
    state: { current: previous?.id ?? BUNDLED_THEMES[0]!.id, own },
    restoreAccent: payload.previousAccent,
  };
}
