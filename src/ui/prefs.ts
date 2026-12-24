/**
 * This profile's own settings: appearance, desktop background, the models you
 * use, the open tabs and the pane sizes. They live in the active profile's
 * `.grapple/settings.json` through Rust, kept in memory here, and written after
 * a short debounce. The legacy localStorage keys are migrated once on first run.
 */

import type { ModelUse } from "../core/model-rank";
import {
  CHAT_TEXT_DEFAULT,
  CHAT_TEXT_SIZES,
  HELPERS_DEFAULT_ON,
  HOME_SPLIT_DEFAULT,
  HOME_SPLIT_KEY,
  PANE_LEFT_W,
  PANE_RIGHT_W,
  SEARCH_ENGINE_DEFAULT,
  SETTINGS_WRITE_DEBOUNCE_MS,
  THEMES_MAX,
  WHISPER_DEFAULT_MODEL,
  WHISPER_MODELS,
} from "../core/config";
import type {
  ChatTextSize,
  SearchChoice,
  SearchEngine,
  WhisperModelId,
} from "../core/config";
import { isSearchChoice } from "../core/web-search";
import type { PaneSizes } from "../core/panes";
import { parseSettingsFile, serializeSettingsFile } from "../core/settings-file";
import {
  BUNDLED_THEMES,
  THEME_FONTS,
  parseThemeFile,
  serializeThemeFile,
  themeTokens,
} from "../core/themes";
import type { Theme, ThemeMode } from "../core/themes";
import type { ModelRef, ProviderId, Receipt } from "../core/types";
import { settingsWrite } from "../ipc/library";

export type Appearance = "system" | "light" | "dark";
export type Accent = "theme" | "blue" | "mint" | "ember" | "grape" | "rose";
export type WallpaperName = "dot" | "topo" | "crosshair" | "rope";

const APPEARANCE_KEY = "grapple.appearance";
const ACCENT_KEY = "grapple.accent.v1";
const THEMES_KEY = "grapple.themes.v1";
export const CHAT_TEXT_KEY = "grapple.chatText.v1";
const WALLPAPER_KEY = "grapple.wallpaper";
const USAGE_KEY = "grapple.model-usage";
const LAST_MODEL_KEY = "grapple.lastModel.v1";
const TABS_KEY = "grapple.tabs.v1";
const PANES_KEY = "grapple.panes.v1";
const VOICE_MODEL_KEY = "grapple.voiceModel.v1";
const HELPERS_KEY = "grapple.helpers.v1";
const CHAT_NAMING_KEY = "grapple.chatNaming.v1";
const SEARCH_ENGINE_KEY = "grapple.searchEngine.v1";
const SKILLS_OFF_KEY = "grapple.skillsOff.v1";
const EXPANDED_CHATS_KEY = "grapple.expandedChats.v1";
const LEGACY_DOCK_PREFIX = "grapple.dock.v1:";
const LEGACY_KEYS = [
  APPEARANCE_KEY,
  WALLPAPER_KEY,
  USAGE_KEY,
  LAST_MODEL_KEY,
  TABS_KEY,
  PANES_KEY,
  HOME_SPLIT_KEY,
  CHAT_NAMING_KEY,
];
/** The whole store, oldest first, so it cannot grow without a bound. */
const USAGE_MAX = 200;

const APPEARANCES: Appearance[] = ["system", "light", "dark"];
const ACCENTS: Accent[] = ["theme", "blue", "mint", "ember", "grape", "rose"];
const WALLPAPERS: WallpaperName[] = ["dot", "topo", "crosshair", "rope"];
const PROVIDERS: ProviderId[] = [
  "demo",
  "anthropic",
  "openai",
  "deepseek",
  "openrouter",
  "ollama",
  "ollama-cloud",
];

let values: Record<string, string> = {};
let hydrated = false;
let timer: ReturnType<typeof setTimeout> | null = null;
let writeChain: Promise<void> = Promise.resolve();
const expandedChatListeners = new Set<() => void>();

function notifyExpandedChats(): void {
  for (const listener of [...expandedChatListeners]) listener();
}

function readLegacy(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function read(key: string): string | null {
  if (Object.prototype.hasOwnProperty.call(values, key)) return values[key] ?? null;
  return hydrated ? null : readLegacy(key);
}

function clearTimer(): void {
  if (timer !== null) {
    clearTimeout(timer);
    timer = null;
  }
}

function writeNow(): Promise<boolean> {
  if (!hydrated) return Promise.resolve(true);
  const text = serializeSettingsFile({ version: 1, values: { ...values } });
  const attempt = writeChain.then(() => settingsWrite(text));
  writeChain = attempt.then(
    () => {},
    () => {
      // A failed settings write keeps the in-memory values for this session.
    },
  );
  return attempt.then(
    () => true,
    () => false,
  );
}

function scheduleWrite(): void {
  if (!hydrated) return;
  clearTimer();
  timer = setTimeout(() => {
    timer = null;
    void writeNow();
  }, SETTINGS_WRITE_DEBOUNCE_MS);
}

function write(key: string, value: string): void {
  values[key] = value;
  scheduleWrite();
}

/** Load one profile's settings into memory. Replaces anything held before. */
export function hydratePrefs(next: Record<string, string>): void {
  clearTimer();
  values = { ...next };
  hydrated = true;
  notifyExpandedChats();
}

/** Write any pending settings now, without waiting for the debounce. False when the write failed. */
export async function flushPrefs(): Promise<boolean> {
  clearTimer();
  return writeNow();
}

/** The current in-memory values, for bootstrap comparison and tests. */
export function prefsSnapshot(): Record<string, string> {
  return { ...values };
}

export function prefsAreHydrated(): boolean {
  return hydrated;
}

/** The values today's localStorage holds, keyed for settings.json. */
export function legacyPrefsSnapshot(): Record<string, string> {
  const next: Record<string, string> = {};
  for (const key of LEGACY_KEYS) {
    const value = readLegacy(key);
    if (value !== null) next[key] = value;
  }
  return next;
}

/** Remove the keys the first run moved into Personal's settings.json. */
export function removeLegacyPrefs(): void {
  try {
    const storage = window.localStorage;
    for (const key of LEGACY_KEYS) storage.removeItem(key);
  } catch {
    // Nothing to clean up when storage is unavailable.
  }
}

/** Parse settings.json text into its values map. */
export function settingsValues(text: string): Record<string, string> {
  return parseSettingsFile(text).values;
}

export function resetPrefsForTests(): void {
  clearTimer();
  values = {};
  hydrated = false;
  writeChain = Promise.resolve();
}

export function loadAppearance(): Appearance {
  const stored = read(APPEARANCE_KEY);
  return APPEARANCES.includes(stored as Appearance) ? (stored as Appearance) : "dark";
}

/** System removes data-theme, so prefers-color-scheme decides. */
export function applyAppearance(mode: Appearance): void {
  const root = document.documentElement;
  if (mode === "system") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", mode);
}

export function saveAppearance(mode: Appearance): void {
  write(APPEARANCE_KEY, mode);
  applyAppearance(mode);
}

export function loadAccent(): Accent {
  const stored = read(ACCENT_KEY);
  return ACCENTS.includes(stored as Accent) ? (stored as Accent) : "theme";
}

/** Theme's own and blue both remove data-accent, so the default tokens apply. */
export function applyAccent(accent: Accent): void {
  const root = document.documentElement;
  if (accent === "theme" || accent === "blue") root.removeAttribute("data-accent");
  else root.setAttribute("data-accent", accent);
}

export function saveAccent(accent: Accent): void {
  write(ACCENT_KEY, accent);
  applyAccent(accent);
}

export interface ThemeState {
  current: string;
  own: Theme[];
}

const DEFAULT_THEME_STATE: ThemeState = { current: "grapple", own: [] };
const THEME_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export function allThemes(state: ThemeState): Theme[] {
  return [...BUNDLED_THEMES, ...state.own];
}

export function findTheme(state: ThemeState, id: string): Theme {
  return allThemes(state).find((theme) => theme.id === id) ?? BUNDLED_THEMES[0]!;
}

/** The profile's theme setting. Bad data loads as Grapple with no own themes. */
export function loadThemeState(): ThemeState {
  const stored = read(THEMES_KEY);
  if (stored === null) return { current: "grapple", own: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(stored);
  } catch {
    return { ...DEFAULT_THEME_STATE, own: [] };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { ...DEFAULT_THEME_STATE, own: [] };
  }
  const value = parsed as { current?: unknown; own?: unknown };
  if (typeof value.current !== "string" || !Array.isArray(value.own)) {
    return { ...DEFAULT_THEME_STATE, own: [] };
  }
  if (value.own.length > THEMES_MAX) return { ...DEFAULT_THEME_STATE, own: [] };
  const seen = new Set(BUNDLED_THEMES.map((theme) => theme.id));
  const own: Theme[] = [];
  for (const entry of value.own) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      return { ...DEFAULT_THEME_STATE, own: [] };
    }
    const id = (entry as { id?: unknown }).id;
    if (typeof id !== "string" || !THEME_ID_PATTERN.test(id) || seen.has(id)) {
      return { ...DEFAULT_THEME_STATE, own: [] };
    }
    const theme = parseThemeFile(JSON.stringify(entry));
    if (typeof theme === "string") return { ...DEFAULT_THEME_STATE, own: [] };
    own.push({ ...theme, id });
    seen.add(id);
  }
  if (!seen.has(value.current)) return { ...DEFAULT_THEME_STATE, own: [] };
  return { current: value.current, own };
}

function storedTheme(theme: Theme): Record<string, unknown> {
  const parsed = JSON.parse(serializeThemeFile(theme)) as Record<string, unknown>;
  return { id: theme.id, ...parsed };
}

export function saveThemeState(state: ThemeState): void {
  write(
    THEMES_KEY,
    JSON.stringify({
      current: state.current,
      own: state.own.map(storedTheme),
    }),
  );
}

export function loadTheme(): Theme {
  const state = loadThemeState();
  return findTheme(state, state.current);
}

let appliedThemeProps: string[] = [];

/** Sets a theme's inline custom properties on <html>. Grapple sets none. */
export function applyTheme(theme: Theme, accent: Accent): void {
  const root = document.documentElement;
  for (const property of appliedThemeProps) root.style.removeProperty(property);
  appliedThemeProps = [];
  root.setAttribute("data-palette", theme.id);
  if (theme.id === "grapple") return;
  const put = (property: string, value: string): void => {
    root.style.setProperty(property, value);
    appliedThemeProps.push(property);
  };
  for (const mode of ["dark", "light"] as const) {
    const tokens = themeTokens(theme[mode], mode);
    for (const [name, value] of Object.entries(tokens)) {
      if (name === "on-accent") continue;
      put(`--theme-${mode}-${name}`, value);
    }
  }
  put("--tint", "0%");
  put("--font-ui", THEME_FONTS[theme.font].css);
  if (accent === "theme") {
    put("--accent-dark-base", theme.dark.accent);
    put("--accent-light-base", theme.light.accent);
    put("--theme-dark-on-accent", themeTokens(theme.dark, "dark")["on-accent"] ?? "");
    put("--theme-light-on-accent", themeTokens(theme.light, "light")["on-accent"] ?? "");
  }
}

/** The mode the app is showing now, following System when no data-theme is set. */
export function effectiveMode(): ThemeMode {
  const attr = document.documentElement.getAttribute("data-theme");
  if (attr === "light" || attr === "dark") return attr;
  if (typeof window.matchMedia === "function") {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  return "dark";
}

/** Shows a draft theme with its own accent while editing. */
export function previewTheme(theme: Theme): void {
  applyAccent("theme");
  applyTheme(theme, "theme");
}

/** Puts back this profile's saved appearance, accent and theme. */
export function restoreSavedLook(): void {
  const accent = loadAccent();
  applyAppearance(loadAppearance());
  applyAccent(accent);
  applyTheme(loadTheme(), accent);
}

export function loadChatText(): ChatTextSize {
  const stored = read(CHAT_TEXT_KEY);
  return CHAT_TEXT_SIZES.includes(stored as ChatTextSize)
    ? (stored as ChatTextSize)
    : CHAT_TEXT_DEFAULT;
}

/** Default removes data-chat-text, so --chat-text stays at today's size. */
export function applyChatText(size: ChatTextSize): void {
  const root = document.documentElement;
  if (size === "default") root.removeAttribute("data-chat-text");
  else root.setAttribute("data-chat-text", size);
}

export function saveChatText(size: ChatTextSize): void {
  write(CHAT_TEXT_KEY, size);
  applyChatText(size);
}

export function loadWallpaper(): WallpaperName {
  const stored = read(WALLPAPER_KEY);
  return WALLPAPERS.includes(stored as WallpaperName) ? (stored as WallpaperName) : "dot";
}

export function saveWallpaper(name: WallpaperName): void {
  write(WALLPAPER_KEY, name);
}

/** The last sends, oldest first. A value this module does not understand is ignored. */
export function loadModelUsage(): ModelUse[] {
  const stored = read(USAGE_KEY);
  if (stored === null) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(stored);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(
    (entry): entry is ModelUse =>
      typeof entry === "object" &&
      entry !== null &&
      typeof (entry as ModelUse).provider === "string" &&
      typeof (entry as ModelUse).id === "string" &&
      typeof (entry as ModelUse).at === "string",
  );
}

/** A successful reply is one send. A failed or cancelled one is not. */
export function recordModelUse(model: ModelRef, receipt: Receipt): void {
  if (receipt.response.error !== undefined || receipt.finishedAt === undefined) return;
  const usage = loadModelUsage();
  usage.push({ provider: model.provider, id: model.id, at: receipt.finishedAt });
  write(USAGE_KEY, JSON.stringify(usage.slice(-USAGE_MAX)));
}

/** The last model picked in any chat or New tab, or null when none is stored. */
export function loadLastModel(): ModelRef | null {
  const stored = read(LAST_MODEL_KEY);
  if (stored === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(stored);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const value = parsed as { provider?: unknown; id?: unknown };
  if (typeof value.provider !== "string" || !PROVIDERS.includes(value.provider as ProviderId)) {
    return null;
  }
  if (typeof value.id !== "string" || value.id.length === 0) return null;
  return { provider: value.provider as ProviderId, id: value.id };
}

export function saveLastModel(model: ModelRef): void {
  write(LAST_MODEL_KEY, JSON.stringify({ provider: model.provider, id: model.id }));
}

export function loadVoiceModel(): WhisperModelId {
  const stored = read(VOICE_MODEL_KEY);
  return WHISPER_MODELS.some((model) => model.id === stored)
    ? (stored as WhisperModelId)
    : WHISPER_DEFAULT_MODEL;
}

export function saveVoiceModel(model: WhisperModelId): void {
  write(VOICE_MODEL_KEY, model);
}

export interface HelpersPrefs {
  on: boolean;
  models: ModelRef[];
}

export type ChatNaming = "auto" | "off";

/** Settings → Helpers → Name new chats. Anything except "off" reads as "auto". */
export function loadChatNaming(): ChatNaming {
  return read(CHAT_NAMING_KEY) === "off" ? "off" : "auto";
}

export function saveChatNaming(mode: ChatNaming): void {
  write(CHAT_NAMING_KEY, mode);
}

/** Settings → Helpers. Missing or malformed storage falls back to on with no models. */
export function loadHelpers(): HelpersPrefs {
  const fallback: HelpersPrefs = { on: HELPERS_DEFAULT_ON, models: [] };
  const stored = read(HELPERS_KEY);
  if (stored === null) return fallback;
  let parsed: unknown;
  try {
    parsed = JSON.parse(stored);
  } catch {
    return fallback;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return fallback;
  const value = parsed as { on?: unknown; models?: unknown };
  const on = typeof value.on === "boolean" ? value.on : HELPERS_DEFAULT_ON;
  const models: ModelRef[] = [];
  const seen = new Set<string>();
  if (Array.isArray(value.models)) {
    for (const item of value.models) {
      if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
      const candidate = item as { provider?: unknown; id?: unknown };
      if (
        typeof candidate.provider !== "string" ||
        !PROVIDERS.includes(candidate.provider as ProviderId) ||
        typeof candidate.id !== "string" ||
        candidate.id.length === 0
      ) {
        continue;
      }
      const key = `${candidate.provider}:${candidate.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      models.push({
        provider: candidate.provider as ProviderId,
        id: candidate.id,
      });
    }
  }
  return { on, models };
}

export function saveHelpers(settings: HelpersPrefs): void {
  write(
    HELPERS_KEY,
    JSON.stringify({
      on: settings.on,
      models: settings.models.map((model) => ({ provider: model.provider, id: model.id })),
    }),
  );
}

/** Settings → Web search, including own-key engines. Anything else reads as Exa. */
export function loadSearchChoice(): SearchChoice {
  const stored = read(SEARCH_ENGINE_KEY);
  return stored !== null && isSearchChoice(stored) ? stored : SEARCH_ENGINE_DEFAULT;
}

export function saveSearchChoice(choice: SearchChoice): void {
  write(SEARCH_ENGINE_KEY, choice);
}

/** The OpenRouter engine only; an own-key choice reads as the default Exa. */
export function loadSearchEngine(): SearchEngine {
  const choice = loadSearchChoice();
  return choice.startsWith("own:") ? SEARCH_ENGINE_DEFAULT : (choice as SearchEngine);
}

export function saveSearchEngine(engine: SearchEngine): void {
  saveSearchChoice(engine);
}

/** The folder names of skills turned off in Settings > Skills. A new skill is on by default. */
export function loadSkillsOff(): string[] {
  const stored = read(SKILLS_OFF_KEY);
  if (stored === null) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(stored);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((item): item is string => typeof item === "string");
}

export function saveSkillsOff(folders: readonly string[]): void {
  write(SKILLS_OFF_KEY, JSON.stringify([...new Set(folders)]));
}

/** The open tabs and the active one, as `core/tabs` serializes them. */
export function loadTabsText(): string | null {
  return read(TABS_KEY);
}

export function saveTabsText(text: string): void {
  write(TABS_KEY, text);
}

const DEFAULT_PANES: PaneSizes = {
  left: PANE_LEFT_W,
  right: PANE_RIGHT_W,
  open: true,
};

export function loadPaneSizes(): PaneSizes {
  const stored = read(PANES_KEY);
  if (stored === null) return { ...DEFAULT_PANES };
  let parsed: unknown;
  try {
    parsed = JSON.parse(stored);
  } catch {
    return { ...DEFAULT_PANES };
  }
  if (typeof parsed !== "object" || parsed === null) return { ...DEFAULT_PANES };
  const value = parsed as Partial<PaneSizes>;
  const left = typeof value.left === "number" ? value.left : DEFAULT_PANES.left;
  const right = typeof value.right === "number" ? value.right : DEFAULT_PANES.right;
  const fileRight =
    typeof value.fileRight === "number" && Number.isFinite(value.fileRight)
      ? value.fileRight
      : undefined;
  const open = typeof value.open === "boolean" ? value.open : DEFAULT_PANES.open;
  const tab =
    value.tab === "threads" ||
    value.tab === "memory" ||
    value.tab === "receipt" ||
    value.tab === "file"
      ? value.tab
      : undefined;
  return {
    left,
    right,
    open,
    ...(tab === undefined || tab === "receipt" ? {} : { tab }),
    ...(fileRight === undefined ? {} : { fileRight }),
  };
}

export function savePaneSizes(sizes: PaneSizes): void {
  const saved: Record<string, unknown> = {
    left: sizes.left,
    right: sizes.right,
    open: sizes.open,
  };
  if (sizes.tab === "threads" || sizes.tab === "memory" || sizes.tab === "file") {
    saved.tab = sizes.tab;
  }
  if (typeof sizes.fileRight === "number" && Number.isFinite(sizes.fileRight)) {
    saved.fileRight = sizes.fileRight;
  }
  write(PANES_KEY, JSON.stringify(saved));
}

/** Home's desktop/file-viewer split share, in percent. */
export function loadHomeSplit(): number {
  const stored = read(HOME_SPLIT_KEY);
  if (stored === null) return HOME_SPLIT_DEFAULT;
  const value = Number(stored);
  if (!Number.isFinite(value) || value <= 0 || value >= 100) return HOME_SPLIT_DEFAULT;
  return value;
}

export function saveHomeSplit(percent: number): void {
  write(HOME_SPLIT_KEY, String(percent));
}

/** Chats whose side threads are expanded in the project tree. */
export function loadExpandedChats(): string[] {
  const stored = read(EXPANDED_CHATS_KEY);
  if (stored === null) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(stored);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((item): item is string => typeof item === "string");
}

export function saveExpandedChats(paths: Iterable<string>): void {
  write(EXPANDED_CHATS_KEY, JSON.stringify([...paths].sort()));
  notifyExpandedChats();
}

export function subscribeExpandedChats(listener: () => void): () => void {
  expandedChatListeners.add(listener);
  return () => {
    expandedChatListeners.delete(listener);
  };
}

/** Stage 21's per-project dock layouts are gone; delete their keys once. */
export function removeLegacyDockLayouts(): void {
  try {
    const storage = window.localStorage;
    const doomed: string[] = [];
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key !== null && key.startsWith(LEGACY_DOCK_PREFIX)) doomed.push(key);
    }
    for (const key of doomed) storage.removeItem(key);
  } catch {
    // Nothing to clean up when storage is unavailable.
  }
}
