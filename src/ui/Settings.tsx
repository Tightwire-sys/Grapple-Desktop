import { Fragment, useEffect, useId, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import {
  CHAT_TEXT_SIZES,
  OPENROUTER_SEARCH_ENGINES,
  OPENROUTER_SIGN_IN_TIMEOUT_MS,
  OWN_SEARCH_ENGINES,
  WEB_SEARCH_MAX_RESULTS,
  WHISPER_MODELS,
} from "../core/config";
import type {
  ChatTextSize,
  OwnSearchEngine,
  SearchChoice,
  SearchEngine,
  WhisperModelId,
} from "../core/config";
import { describeKeyRejection, signInErrorText } from "../core/errors";
import { searchPriceText } from "../core/web-search";
import { formatModelBytes } from "../core/voice";
import { bitmapToRects } from "../core/pixels/rects";
import { SPRITES } from "../core/pixels/sprites";
import type { SpriteId } from "../core/pixels/sprites";
import { DEFAULT_AVATAR_ID, PERSONAL_NAME, shortPath } from "../core/profiles";
import { deleteKey, keyStatus, saveKey } from "../ipc/keys";
import { openLink } from "../ipc/export";
import { searchKeyClear, searchKeySet, searchKeyStatus } from "../ipc/web";
import { libraryRoot } from "../ipc/library";
import { invalidateOllamaModels, ollamaModels, openOllamaKeys } from "../ipc/ollama";
import {
  cancelOpenRouterSignIn,
  openOpenRouterKeys,
  openRouterSignIn,
} from "../ipc/openrouter";
import { parseTags } from "../core/ollama-models";
import type { ModelRef } from "../core/types";
import { whisperModels, whisperRemove } from "../ipc/voice";
import MakerIcon from "./pixels/MakerIcon";
import Avatar from "./pixels/Avatar";
import { MARK_16 } from "./Logo";
import ModelPicker from "./model-picker/ModelPicker";
import { modelDisplayLabel, useOpenRouterModelCatalog } from "./model-names";
import ThemeEditor from "./settings/ThemeEditor";
import ThemePicker from "./settings/ThemePicker";
import SkillsPage from "./settings/SkillsPage";
import McpPage from "./settings/McpPage";
import AboutPage from "./settings/AboutPage";
import type { Theme } from "../core/themes";
import {
  applyTheme,
  effectiveMode,
  findTheme,
  loadAccent,
  loadAppearance,
  loadChatNaming,
  loadChatText,
  loadHelpers,
  loadSearchChoice,
  loadTheme,
  loadThemeState,
  loadVoiceModel,
  loadWallpaper,
  restoreSavedLook,
  saveAccent,
  saveAppearance,
  saveChatNaming,
  saveChatText,
  saveHelpers,
  saveSearchChoice,
  saveVoiceModel,
  saveWallpaper,
} from "./prefs";
import type {
  Accent,
  Appearance,
  ChatNaming,
  HelpersPrefs,
  ThemeState,
  WallpaperName,
} from "./prefs";

type SettingsPage = "general" | "models" | "skills" | "mcp" | "appearance" | "about";

const DEFAULT_LIBRARY = "~/Documents/Grapple";

const SEARCH_ENGINE_ORDER: SearchEngine[] = ["exa", "parallel", "perplexity", "firecrawl"];
const OWN_SEARCH_ORDER: OwnSearchEngine[] = ["brave", "tavily", "exa"];

const APPEARANCE_CHOICES: Array<{ value: Appearance; label: string }> = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "system", label: "System" },
];

const ACCENT_CHOICES: Array<{ value: Accent; label: string; className?: string }> = [
  { value: "theme", label: "Theme's own" },
  { value: "blue", label: "Blue", className: "rd-sw--blue" },
  { value: "mint", label: "Mint", className: "rd-sw--mint" },
  { value: "ember", label: "Ember", className: "rd-sw--ember" },
  { value: "grape", label: "Grape", className: "rd-sw--grape" },
  { value: "rose", label: "Rose", className: "rd-sw--rose" },
];

const CHAT_TEXT_CHOICES: Array<{ value: ChatTextSize; label: string }> = CHAT_TEXT_SIZES.map(
  (value) => ({
    value,
    label: `${value.charAt(0).toUpperCase()}${value.slice(1)}`,
  }),
);

const WALLPAPER_CHOICES: Array<{ value: WallpaperName; label: string; sprite: SpriteId }> = [
  { value: "dot", label: "Dot grid", sprite: "wallDotGrid" },
  { value: "topo", label: "Topo", sprite: "wallTopo" },
  { value: "crosshair", label: "Crosshair", sprite: "wallCrosshair" },
  { value: "rope", label: "Rope weave", sprite: "wallRopeWeave" },
];

/** One wallpaper tile at 1x, exactly as the desktop tiles it at 100%. */
function WallpaperSwatch({ sprite }: { sprite: SpriteId }) {
  const patternId = `wall-swatch-${useId().replace(/:/g, "")}`;
  return (
    <span className="t-swatch" data-clip-ok="pattern preview">
      <svg width={48} height={32} shapeRendering="crispEdges" aria-hidden="true" focusable="false">
        <defs>
          <pattern
            id={patternId}
            patternUnits="userSpaceOnUse"
            width={32}
            height={32}
            patternTransform="translate(-4 -4)"
          >
            {bitmapToRects(SPRITES[sprite]).map((rect, index) => (
              <rect
                key={index}
                x={rect.x}
                y={rect.y}
                width={rect.w}
                height={rect.h}
                fill={rect.fill}
              />
            ))}
          </pattern>
        </defs>
        <rect width={48} height={32} fill={`url(#${patternId})`} />
      </svg>
    </span>
  );
}

function KeyRow({
  provider,
  label,
  saved,
  help,
  onSaved,
}: {
  provider: string;
  label: string;
  saved: boolean;
  help?: string;
  onSaved: (saved: boolean) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);

  async function save(): Promise<void> {
    const value = input.current?.value ?? "";
    // Clear the field before the call so the key never waits in a state or ref.
    if (input.current) input.current.value = "";
    if (value.trim().length === 0) return;
    setError(null);
    try {
      await saveKey(provider, value);
      onSaved(true);
    } catch (caught: unknown) {
      setError(describeKeyRejection(caught));
    }
  }

  async function remove(): Promise<void> {
    setError(null);
    try {
      await deleteKey(provider);
      onSaved(false);
    } catch (caught: unknown) {
      setError(describeKeyRejection(caught));
    }
  }

  return (
    <div className="rd-set">
      <div className="rd-tx">
        <b>{label}</b>
        <span>{saved ? "Saved" : (help ?? "")}</span>
        {error ? (
          <span className="error-text" role="alert">
            {error}
          </span>
        ) : null}
      </div>
      {saved ? (
        <button
          type="button"
          className="rd-btn2 rd-btn2--danger"
          onClick={() => void remove()}
        >
          Remove
        </button>
      ) : (
        <>
          <input
            ref={input}
            className="rd-field"
            aria-label={`${label} API key`}
            type="password"
            autoComplete="off"
            spellCheck={false}
            placeholder="Paste a key"
            style={{ flex: "0 1 220px" }}
          />
          <button type="button" className="rd-btn2" onClick={() => void save()}>
            Save
          </button>
        </>
      )}
    </div>
  );
}

/** The own-key search row under the chosen engine. The key goes to Rust straight from the field. */
function OwnSearchKeyRow({
  engine,
  saved,
  onSaved,
}: {
  engine: OwnSearchEngine;
  saved: boolean;
  onSaved: (saved: boolean) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const info = OWN_SEARCH_ENGINES[engine];

  async function save(): Promise<void> {
    const value = input.current?.value ?? "";
    // Clear the field before the call so the key never waits in a state or ref.
    if (input.current) input.current.value = "";
    if (value.trim().length === 0) return;
    setError(null);
    try {
      await searchKeySet(engine, value);
      onSaved(true);
    } catch (caught: unknown) {
      setError(describeKeyRejection(caught));
    }
  }

  async function remove(): Promise<void> {
    setError(null);
    try {
      await searchKeyClear(engine);
      onSaved(false);
    } catch (caught: unknown) {
      setError(describeKeyRejection(caught));
    }
  }

  async function getKey(): Promise<void> {
    setError(null);
    try {
      await openLink(info.keyPageUrl);
    } catch {
      setError("The browser could not be opened.");
    }
  }

  return (
    <>
      <div className="rd-set rd-search-key">
        {saved ? (
          <>
            <span className="rd-ok">Key saved in your keychain</span>
            <button
              type="button"
              className="rd-btn2 rd-btn2--danger"
              onClick={() => void remove()}
            >
              Remove
            </button>
          </>
        ) : (
          <>
            <input
              ref={input}
              className="rd-field"
              aria-label={`${info.label} key`}
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder={`Paste your ${info.label} key`}
            />
            <button type="button" className="rd-btn2" onClick={() => void save()}>
              Save
            </button>
            <button type="button" className="rd-btn2" onClick={() => void getKey()}>
              Get a key
            </button>
          </>
        )}
      </div>
      {error ? (
        <p className="rd-keyrow-note error-text" role="alert">
          {error}
        </p>
      ) : null}
    </>
  );
}

/** The Ollama Cloud row. The key goes to Rust straight from the field. */
function OllamaCloudRow({
  saved,
  onSaved,
}: {
  saved: boolean;
  onSaved: (saved: boolean) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(): Promise<void> {
    const value = input.current?.value ?? "";
    // Clear the field before the call so the key never waits in a state or ref.
    if (input.current) input.current.value = "";
    if (value.trim().length === 0) return;
    setError(null);
    try {
      await saveKey("ollama-cloud", value);
      invalidateOllamaModels("cloud");
      setAdding(false);
      onSaved(true);
    } catch (caught: unknown) {
      setError(describeKeyRejection(caught));
    }
  }

  async function remove(): Promise<void> {
    setError(null);
    try {
      await deleteKey("ollama-cloud");
      invalidateOllamaModels("cloud");
      onSaved(false);
    } catch (caught: unknown) {
      setError(describeKeyRejection(caught));
    }
  }

  function closeField(): void {
    if (input.current) input.current.value = "";
    setAdding(false);
  }

  return (
    <>
      <div className="rd-set">
        <span className="rd-plogo">
          <MakerIcon icon="provider-cloud-16" />
        </span>
        <div className="rd-tx">
          <b>Ollama Cloud</b>
          <span>Big open models, billed by Ollama.</span>
        </div>
        {saved ? (
          <>
            <span className="rd-ok">Key saved</span>
            <button
              type="button"
              className="rd-btn2 rd-btn2--danger"
              onClick={() => void remove()}
            >
              Remove
            </button>
          </>
        ) : adding ? null : (
          <>
            <button
              type="button"
              className="rd-btn2"
              onClick={() => void openOllamaKeys().catch(() => setError("The browser could not be opened."))}
            >
              Get a key
            </button>
            <button
              type="button"
              className="rd-btn2 rd-btn2--primary"
              onClick={() => {
                setError(null);
                setAdding(true);
              }}
            >
              Add key
            </button>
          </>
        )}
      </div>
      {adding ? (
        <div className="rd-set">
          <input
            ref={input}
            className="rd-field"
            aria-label="Ollama Cloud key"
            type="password"
            autoComplete="off"
            spellCheck={false}
            placeholder="Paste key here"
            autoFocus
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void save();
              }
              if (event.key === "Escape") {
                event.preventDefault();
                closeField();
              }
            }}
          />
          <button type="button" className="rd-btn2 rd-btn2--primary" onClick={() => void save()}>
            Save key
          </button>
          <button type="button" className="rd-btn2" onClick={closeField}>
            Cancel
          </button>
        </div>
      ) : null}
      {error ? (
        <p className="rd-keyrow-note error-text" role="alert">
          {error}
        </p>
      ) : null}
    </>
  );
}

export default function Settings({
  version,
  wallpaper: initialWallpaper,
  onWallpaperChange,
  open,
  startPage = "general",
  navTitle,
  closeButton,
  profileName = PERSONAL_NAME,
  profileAvatar = DEFAULT_AVATAR_ID,
  onEditProfile,
  onRestartUpdate,
}: {
  version?: string | null;
  wallpaper?: WallpaperName;
  onWallpaperChange?: (name: WallpaperName) => void;
  open?: boolean;
  startPage?: SettingsPage;
  navTitle?: ReactNode;
  closeButton?: ReactNode;
  profileName?: string;
  profileAvatar?: string;
  onEditProfile?: () => void;
  onRestartUpdate?: () => void;
}) {
  const [page, setPage] = useState<SettingsPage>("general");
  const [hasAnthropic, setHasAnthropic] = useState(false);
  const [hasOpenAI, setHasOpenAI] = useState(false);
  const [hasDeepSeek, setHasDeepSeek] = useState(false);
  const [hasOpenRouter, setHasOpenRouter] = useState(false);
  const [hasOllamaCloud, setHasOllamaCloud] = useState(false);
  const [ollamaLocal, setOllamaLocal] = useState<"checking" | "running" | "not-running">(
    "checking",
  );
  const [ollamaCount, setOllamaCount] = useState(0);
  const [signIn, setSignIn] = useState<"signed-out" | "waiting" | "signed-in">("signed-out");
  const [signInError, setSignInError] = useState<string | null>(null);
  const [revokeNotice, setRevokeNotice] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [library, setLibrary] = useState(DEFAULT_LIBRARY);
  const [appearance, setAppearance] = useState<Appearance>(() => loadAppearance());
  const [accent, setAccent] = useState<Accent>(() => loadAccent());
  const [themeState, setThemeState] = useState<ThemeState>(() => loadThemeState());
  const [editingTheme, setEditingTheme] = useState<Theme | null>(null);
  const [chatText, setChatText] = useState<ChatTextSize>(() => loadChatText());
  const [wallpaper, setWallpaper] = useState<WallpaperName>(
    () => initialWallpaper ?? loadWallpaper(),
  );
  const [voiceModel, setVoiceModel] = useState<WhisperModelId>(() => loadVoiceModel());
  const [downloadedVoice, setDownloadedVoice] = useState<string[]>([]);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [helpers, setHelpers] = useState<HelpersPrefs>(() => loadHelpers());
  const [chatNaming, setChatNaming] = useState<ChatNaming>(() => loadChatNaming());
  const [addingHelper, setAddingHelper] = useState(false);
  const [searchChoice, setSearchChoice] = useState<SearchChoice>(() => loadSearchChoice());
  const [ownKeys, setOwnKeys] = useState<Record<OwnSearchEngine, boolean>>({
    brave: false,
    tavily: false,
    exa: false,
  });
  const searchEngineGroup = useId();
  const catalog = useOpenRouterModelCatalog();
  const active = useRef(true);

  async function probeLocal(): Promise<void> {
    setOllamaLocal("checking");
    try {
      const models = parseTags(await ollamaModels("local", { fresh: true }));
      if (!active.current) return;
      setOllamaCount(models.length);
      setOllamaLocal("running");
    } catch {
      if (!active.current) return;
      setOllamaLocal("not-running");
    }
  }

  useEffect(() => {
    if (open) {
      setPage(startPage);
      syncLook();
    }
  }, [open, startPage]);

  function syncLook(): void {
    setAccent(loadAccent());
    setAppearance(loadAppearance());
    setThemeState(loadThemeState());
  }

  useEffect(() => {
    if (open === false && editingTheme !== null) {
      restoreSavedLook();
      setEditingTheme(null);
      syncLook();
    }
  }, [open, editingTheme]);

  function goPage(next: SettingsPage): void {
    if (next !== "appearance" && editingTheme !== null) {
      restoreSavedLook();
      setEditingTheme(null);
      syncLook();
    }
    setPage(next);
  }

  useEffect(() => {
    active.current = true;
    void (async () => {
      const [anthropic, openai, deepseek, openrouter, ollamaCloud] = await Promise.all([
        keyStatus("anthropic").catch(() => false),
        keyStatus("openai").catch(() => false),
        keyStatus("deepseek").catch(() => false),
        keyStatus("openrouter").catch(() => false),
        keyStatus("ollama-cloud").catch(() => false),
      ]);
      if (!active.current) return;
      setHasAnthropic(anthropic);
      setHasOpenAI(openai);
      setHasDeepSeek(deepseek);
      setHasOpenRouter(openrouter);
      setHasOllamaCloud(ollamaCloud);
      setSignIn(openrouter ? "signed-in" : "signed-out");
      setAdvancedOpen(anthropic || openai || deepseek || openrouter);
    })();
    void Promise.all([
      searchKeyStatus("brave").catch(() => false),
      searchKeyStatus("tavily").catch(() => false),
      searchKeyStatus("exa").catch(() => false),
    ]).then(([brave, tavily, exa]) => {
      if (active.current) setOwnKeys({ brave, tavily, exa });
    });
    void probeLocal();
    void whisperModels().then(
      (ids) => {
        if (active.current) setDownloadedVoice(ids);
      },
      () => {
        // No models downloaded yet.
      },
    );
    void libraryRoot()
      .then((path) => {
        if (active.current) setLibrary(path);
      })
      .catch(() => {
        // The default path is the honest fallback.
      });
    return () => {
      active.current = false;
    };
  }, []);

  async function startSignIn(): Promise<void> {
    setSignInError(null);
    setSignIn("waiting");
    try {
      await openRouterSignIn(OPENROUTER_SIGN_IN_TIMEOUT_MS);
      setHasOpenRouter(true);
      setAdvancedOpen(true);
      setRevokeNotice(false);
      setSignIn("signed-in");
    } catch (caught: unknown) {
      setSignIn("signed-out");
      setSignInError(signInErrorText(caught));
    }
  }

  async function cancel(): Promise<void> {
    try {
      await cancelOpenRouterSignIn();
    } catch {
      // The wait already ended.
    }
    setSignIn("signed-out");
  }

  async function signOut(): Promise<void> {
    setError(null);
    try {
      await deleteKey("openrouter");
      setHasOpenRouter(false);
      setSignIn("signed-out");
      setRevokeNotice(true);
    } catch (caught: unknown) {
      setError(describeKeyRejection(caught));
    }
  }

  async function removeVoiceModel(id: WhisperModelId): Promise<void> {
    setVoiceError(null);
    try {
      await whisperRemove(id);
      setDownloadedVoice((current) => current.filter((item) => item !== id));
    } catch (caught: unknown) {
      setVoiceError(describeKeyRejection(caught));
    }
  }

  function updateHelpers(next: HelpersPrefs): void {
    setHelpers(next);
    saveHelpers(next);
  }

  function addHelperModel(model: ModelRef): void {
    if (
      helpers.models.some(
        (item) => item.provider === model.provider && item.id === model.id,
      )
    ) {
      return;
    }
    updateHelpers({
      ...helpers,
      models: [...helpers.models, { provider: model.provider, id: model.id }],
    });
  }

  function moveHelperUp(index: number): void {
    if (index <= 0) return;
    const models = [...helpers.models];
    const previous = models[index - 1]!;
    models[index - 1] = models[index]!;
    models[index] = previous;
    updateHelpers({ ...helpers, models });
  }

  function removeHelperModel(index: number): void {
    updateHelpers({
      ...helpers,
      models: helpers.models.filter((_, at) => at !== index),
    });
  }

  const ollamaStatus =
    ollamaLocal === "checking"
      ? "Checking…"
      : ollamaLocal === "running"
        ? `${ollamaCount} local ${ollamaCount === 1 ? "model" : "models"}`
        : "Not running";

  const currentTheme = findTheme(themeState, themeState.current);
  const mode = effectiveMode();
  const accentChoices = ACCENT_CHOICES.filter(
    (choice) => !(choice.value === "blue" && currentTheme.id === "grapple"),
  ).map((choice) =>
    choice.value === "theme"
      ? { ...choice, color: currentTheme[mode].accent }
      : choice,
  );

  return (
    <>
      <nav className="rd-snav" aria-label="Settings sections">
        {navTitle ?? <h2 className="rd-snav-title">Settings</h2>}
      <button
        type="button"
        className="rd-snav-row"
        data-page="general"
        aria-current={page === "general" ? "page" : undefined}
        onClick={() => goPage("general")}
      >
        General
      </button>
      <button
        type="button"
        className="rd-snav-row"
        data-page="models"
        aria-current={page === "models" ? "page" : undefined}
        onClick={() => goPage("models")}
      >
        Models and keys
      </button>
      <button
        type="button"
        className="rd-snav-row"
        data-page="skills"
        aria-current={page === "skills" ? "page" : undefined}
        onClick={() => goPage("skills")}
      >
        Skills
      </button>
      <button
        type="button"
        className="rd-snav-row"
        data-page="mcp"
        aria-current={page === "mcp" ? "page" : undefined}
        onClick={() => goPage("mcp")}
      >
        MCP servers
      </button>
      <button
        type="button"
        className="rd-snav-row"
        data-page="appearance"
        aria-current={page === "appearance" ? "page" : undefined}
        onClick={() => goPage("appearance")}
      >
        Appearance
      </button>
      <button
        type="button"
        className="rd-snav-row"
        data-page="about"
        aria-current={page === "about" ? "page" : undefined}
        onClick={() => goPage("about")}
      >
        About
      </button>
      <p className="rd-snav-foot">
        <svg
          width={16}
          height={16}
          viewBox="0 0 16 16"
          shapeRendering="crispEdges"
          aria-hidden="true"
          focusable="false"
        >
          {MARK_16}
        </svg>
        {version ? <span className="rd-mono">{`Grapple v${version}`}</span> : null}
      </p>
      </nav>
      {page === "general" ? (
        <section className="rd-sbody" data-page="general">
          {closeButton ?? (
            <button type="button" className="rd-sx" aria-label="Close settings">
              ×
            </button>
          )}
          <h2>General</h2>
          <p className="rd-lede">How Grapple looks and behaves on this Mac.</p>
          <div className="rd-group">
            <div className="rd-set">
              <span
                className="rd-plogo"
                style={{ borderRadius: "50%", width: 36, height: 36 }}
              >
                <Avatar id={profileAvatar} scale={1} />
              </span>
              <div className="rd-tx">
                <b>{profileName}</b>
                <span>{`Library in ${shortPath(library)}`}</span>
              </div>
              <button
                type="button"
                className="rd-btn2"
                onClick={() => onEditProfile?.()}
              >
                Change
              </button>
            </div>
            <div className="rd-set">
              <div className="rd-tx">
                <b>Light or dark</b>
                <span>Dark is the default</span>
              </div>
              <div className="rd-miniseg" role="group" aria-label="Light or dark">
                {APPEARANCE_CHOICES.map((choice) => (
                  <button
                    key={choice.value}
                    type="button"
                    aria-pressed={appearance === choice.value}
                    onClick={() => {
                      setAppearance(choice.value);
                      saveAppearance(choice.value);
                    }}
                  >
                    {choice.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="rd-set">
              <div className="rd-tx">
                <b>Accent</b>
                <span>Recolors the pixel icons too</span>
              </div>
              <div className="rd-swatches" role="radiogroup" aria-label="Accent">
                {accentChoices.map((choice) => {
                  const checked =
                    accent === choice.value ||
                    (choice.value === "theme" &&
                      currentTheme.id === "grapple" &&
                      accent === "blue");
                  const style =
                    "color" in choice && choice.color
                      ? ({ "--sw": choice.color } as CSSProperties)
                      : undefined;
                  return (
                    <button
                      key={choice.value}
                      type="button"
                      role="radio"
                      className={`rd-sw${choice.className ? ` ${choice.className}` : ""}`}
                      style={style}
                      aria-checked={checked}
                      aria-label={choice.label}
                      onClick={() => {
                        setAccent(choice.value);
                        saveAccent(choice.value);
                        applyTheme(loadTheme(), choice.value);
                      }}
                    />
                  );
                })}
              </div>
            </div>
            <div className="rd-set">
              <div className="rd-tx">
                <b>Chat text size</b>
                <span>In every chat</span>
              </div>
              <div className="rd-miniseg" role="group" aria-label="Chat text size">
                {CHAT_TEXT_CHOICES.map((choice) => (
                  <button
                    key={choice.value}
                    type="button"
                    aria-pressed={chatText === choice.value}
                    onClick={() => {
                      setChatText(choice.value);
                      saveChatText(choice.value);
                    }}
                  >
                    {choice.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
          <div className="rd-group">
            <div className="rd-set">
              <div className="rd-tx">
                <b>Name chats for me</b>
                <span>
                  After the first reply, the chat's own model writes a short name. Its
                  cost is part of that reply.
                </span>
              </div>
              <button
                type="button"
                className="rd-tog"
                role="switch"
                aria-checked={chatNaming === "auto"}
                aria-label="Name chats for me"
                onClick={() => {
                  const next: ChatNaming = chatNaming === "auto" ? "off" : "auto";
                  setChatNaming(next);
                  saveChatNaming(next);
                }}
              />
            </div>
            <div className="rd-set">
              <div className="rd-tx">
                <b>Let the model use helpers</b>
                <span>
                  Helpers look, search and read, never change files. Up to 4 per reply,
                  20 steps each.
                </span>
              </div>
              <button
                type="button"
                className="rd-tog"
                role="switch"
                aria-checked={helpers.on}
                aria-label="Let the model use helpers"
                onClick={() => updateHelpers({ ...helpers, on: !helpers.on })}
              />
            </div>
          </div>
          <div className="rd-group">
            <div className="rd-set">
              <span className="rd-plogo">
                <MakerIcon icon="routes" />
              </span>
              <div className="rd-tx">
                <b>OpenRouter</b>
                {signIn === "signed-in" ? (
                  <span className="rd-ok">Connected</span>
                ) : signIn === "waiting" ? (
                  <span>Finish in your browser</span>
                ) : (
                  <span>Not connected</span>
                )}
              </div>
              <button type="button" className="rd-btn2" onClick={() => setPage("models")}>
                Manage
              </button>
            </div>
            <div className="rd-set">
              <span className="rd-plogo">
                <MakerIcon icon="provider-local-16" />
              </span>
              <div className="rd-tx">
                <b>Ollama</b>
                <span>{ollamaStatus}</span>
              </div>
              <button type="button" className="rd-btn2" onClick={() => setPage("models")}>
                Manage
              </button>
            </div>
          </div>
        </section>
      ) : null}

      {page === "models" ? (
        <section className="rd-sbody" data-page="models">
          {closeButton ?? (
            <button type="button" className="rd-sx" aria-label="Close settings">
              ×
            </button>
          )}
          <h2>Models and keys</h2>
          <p className="rd-lede">
            Where your models come from. Keys stay in your Mac's keychain.
          </p>
          <div className="rd-group">
            <div className="rd-set">
              <span className="rd-plogo">
                <MakerIcon icon="routes" />
              </span>
              <div className="rd-tx">
                <b>OpenRouter</b>
                <span>Recommended. Hundreds of models, one account.</span>
              </div>
              {signIn === "waiting" ? (
                <>
                  <span className="rd-keyrow-note">Finish in your browser</span>
                  <button type="button" className="rd-btn2" onClick={() => void cancel()}>
                    Cancel
                  </button>
                </>
              ) : signIn === "signed-in" ? (
                <>
                  <span className="rd-ok">Signed in</span>
                  <button type="button" className="rd-btn2" onClick={() => void signOut()}>
                    Sign out
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="rd-btn2 rd-btn2--primary"
                  onClick={() => void startSignIn()}
                >
                  Sign in with OpenRouter
                </button>
              )}
            </div>
            {signInError ? (
              <p className="error-text" role="alert">
                {signInError}
              </p>
            ) : null}
            {revokeNotice && signIn === "signed-out" ? (
              <div className="rd-set">
                <div className="rd-tx">
                  <span>
                    Signed out on this Mac. To cancel the key everywhere, revoke it in
                    OpenRouter.
                  </span>
                </div>
                <button
                  type="button"
                  className="rd-btn2"
                  onClick={() =>
                    void openOpenRouterKeys().catch(() =>
                      setError("The browser could not be opened."),
                    )
                  }
                >
                  Open OpenRouter keys
                </button>
              </div>
            ) : null}
            <div className="rd-set">
              <span className="rd-plogo">
                <MakerIcon icon="provider-local-16" />
              </span>
              <div className="rd-tx">
                <b>Ollama on this Mac</b>
                {ollamaLocal === "checking" ? (
                  <span>Checking…</span>
                ) : ollamaLocal === "running" ? (
                  <span className="rd-ok">
                    {`Running, ${ollamaCount} ${ollamaCount === 1 ? "model" : "models"}`}
                  </span>
                ) : (
                  <span>Not running</span>
                )}
              </div>
              {ollamaLocal === "not-running" ? (
                <button type="button" className="rd-btn2" onClick={() => void probeLocal()}>
                  Check again
                </button>
              ) : null}
            </div>
            <OllamaCloudRow saved={hasOllamaCloud} onSaved={setHasOllamaCloud} />
          </div>
          <button
            type="button"
            className="rd-disc"
            aria-expanded={advancedOpen}
            onClick={() => setAdvancedOpen((open) => !open)}
          >
            <i>▶</i>Use your own API keys
          </button>
          {advancedOpen ? (
            <div className="rd-group">
              <KeyRow
                provider="anthropic"
                label="Claude"
                saved={hasAnthropic}
                help="Get a key at platform.claude.com"
                onSaved={setHasAnthropic}
              />
              <KeyRow
                provider="openai"
                label="OpenAI"
                saved={hasOpenAI}
                help="Get a key at platform.openai.com/api-keys. It's billed separately from a ChatGPT plan."
                onSaved={setHasOpenAI}
              />
              <KeyRow
                provider="deepseek"
                label="DeepSeek"
                saved={hasDeepSeek}
                help="Get a key at platform.deepseek.com/api_keys"
                onSaved={setHasDeepSeek}
              />
              <KeyRow
                provider="openrouter"
                label="OpenRouter"
                saved={hasOpenRouter}
                onSaved={(saved) => {
                  setHasOpenRouter(saved);
                  if (saved) {
                    setSignIn("signed-in");
                    setRevokeNotice(false);
                  } else {
                    setSignIn("signed-out");
                  }
                }}
              />
            </div>
          ) : null}

          <h3 className="rd-group-label">Helper models</h3>
          <div className="rd-group" data-testid="helper-settings">
            {helpers.models.map((model, index) => (
              <div className="rd-set" key={`${model.provider}:${model.id}`}>
                <div className="rd-tx">
                  <b>{modelDisplayLabel(model.provider, model.id, catalog)}</b>
                  {index === 0 ? <span>Default</span> : null}
                </div>
                {index > 0 ? (
                  <button
                    type="button"
                    className="rd-btn2"
                    onClick={() => moveHelperUp(index)}
                  >
                    Move up
                  </button>
                ) : null}
                <button
                  type="button"
                  className="rd-btn2"
                  onClick={() => removeHelperModel(index)}
                >
                  Remove
                </button>
              </div>
            ))}
            <div className="rd-set">
              <div className="rd-tx">
                <span>Helpers use these in order. With none, they use the chat's model.</span>
              </div>
              {addingHelper ? (
                <ModelPicker
                  value={null}
                  triggerLabel="Add model"
                  triggerClassName="rd-btn2"
                  onChoose={(model) => {
                    addHelperModel(model);
                    setAddingHelper(false);
                  }}
                  onOpenSettings={() => {}}
                  openRequest={{
                    token: 1,
                    onChoose: (model) => {
                      addHelperModel(model);
                      setAddingHelper(false);
                    },
                  }}
                />
              ) : (
                <button
                  type="button"
                  className="rd-btn2"
                  onClick={() => setAddingHelper(true)}
                >
                  Add model
                </button>
              )}
            </div>
          </div>

          <h3 className="rd-group-label">Web search</h3>
          <div className="rd-group" role="radiogroup" aria-label="Search engine">
            {SEARCH_ENGINE_ORDER.map((engine) => {
              const info = OPENROUTER_SEARCH_ENGINES[engine];
              const price = info.usdPerSearch + info.usdPerResult * WEB_SEARCH_MAX_RESULTS;
              return (
                <label className="rd-radio-row" key={engine}>
                  <input
                    type="radio"
                    name={`${searchEngineGroup}-engine`}
                    value={engine}
                    checked={searchChoice === engine}
                    onChange={() => {
                      setSearchChoice(engine);
                      saveSearchChoice(engine);
                    }}
                  />
                  <span className="rd-tx">
                    <b>{info.label}</b>
                    <span>{info.sub}</span>
                  </span>
                  <span className="rd-price">{`$${searchPriceText(price)}`}</span>
                </label>
              );
            })}
            <div className="rd-search-sep">With your own key</div>
            {OWN_SEARCH_ORDER.map((engine) => {
              const info = OWN_SEARCH_ENGINES[engine];
              const choice: SearchChoice = `own:${engine}`;
              const checked = searchChoice === choice;
              return (
                <Fragment key={engine}>
                  <label className="rd-radio-row">
                    <input
                      type="radio"
                      name={`${searchEngineGroup}-engine`}
                      value={choice}
                      checked={checked}
                      onChange={() => {
                        setSearchChoice(choice);
                        saveSearchChoice(choice);
                      }}
                    />
                    <span className="rd-tx">
                      <b>{info.label}</b>
                      <span>{info.sub}</span>
                    </span>
                    <span className="rd-price rd-price--plan">on your plan</span>
                  </label>
                  {checked ? (
                    <OwnSearchKeyRow
                      engine={engine}
                      saved={ownKeys[engine]}
                      onSaved={(saved) =>
                        setOwnKeys((current) => ({ ...current, [engine]: saved }))
                      }
                    />
                  ) : null}
                  {checked && !ownKeys[engine] ? (
                    <p className="rd-keyrow-note">{`Add a key to search with ${info.label}.`}</p>
                  ) : null}
                </Fragment>
              );
            })}
          </div>

          <div className="rd-group" data-testid="opening-links">
            <div className="rd-set">
              <div className="rd-tx">
                <b>Opening links</b>
                <span>With Web on, the model can open a link. Grapple reads the page on this Mac and sends only its text. It's free.</span>
              </div>
            </div>
          </div>

          <h3 className="rd-group-label">Voice</h3>
          <div className="rd-group" data-testid="voice-settings">
            <div className="rd-set">
              <div className="rd-tx">
                <b>Whisper model</b>
                <span>Runs on this Mac. Audio never leaves your Mac.</span>
              </div>
              <div className="rd-miniseg" role="group" aria-label="Voice model">
                {WHISPER_MODELS.map((model) => (
                  <button
                    key={model.id}
                    type="button"
                    aria-pressed={voiceModel === model.id}
                    onClick={() => {
                      setVoiceModel(model.id);
                      saveVoiceModel(model.id);
                    }}
                  >
                    {`${model.id.charAt(0).toUpperCase()}${model.id.slice(1)}, ${formatModelBytes(model.bytes)}`}
                  </button>
                ))}
              </div>
            </div>
            {WHISPER_MODELS.filter((model) => downloadedVoice.includes(model.id)).map((model) => (
              <div className="rd-set" key={model.id}>
                <div className="rd-tx">
                  <b>{`Whisper ${model.id}`}</b>
                  <span>{`Downloaded, ${formatModelBytes(model.bytes)}`}</span>
                </div>
                <button
                  type="button"
                  className="rd-btn2"
                  aria-label={`Remove Whisper ${model.id}`}
                  onClick={() => void removeVoiceModel(model.id)}
                >
                  Remove
                </button>
              </div>
            ))}
            {voiceError ? <p className="error-text">{voiceError}</p> : null}
          </div>
          {error ? <p className="error-text">{error}</p> : null}
        </section>
      ) : null}

      {page === "skills" ? (
        <section className="rd-sbody" data-page="skills">
          {closeButton ?? (
            <button type="button" className="rd-sx" aria-label="Close settings">
              ×
            </button>
          )}
          <SkillsPage />
        </section>
      ) : null}

      {page === "mcp" ? (
        <section className="rd-sbody" data-page="mcp">
          {closeButton ?? (
            <button type="button" className="rd-sx" aria-label="Close settings">
              ×
            </button>
          )}
          <McpPage />
        </section>
      ) : null}

      {page === "about" ? (
        <section className="rd-sbody" data-page="about">
          {closeButton ?? (
            <button type="button" className="rd-sx" aria-label="Close settings">
              ×
            </button>
          )}
          <AboutPage version={version} onRestartUpdate={onRestartUpdate} />
        </section>
      ) : null}

      {page === "appearance" ? (
        <section className="rd-sbody" data-page="appearance">
          {closeButton ?? (
            <button type="button" className="rd-sx" aria-label="Close settings">
              ×
            </button>
          )}
          <h2>{editingTheme ? "Edit theme" : "Appearance"}</h2>
          {editingTheme ? (
            <ThemeEditor
              initial={editingTheme}
              state={themeState}
              onStateChange={setThemeState}
              onSync={syncLook}
              onExit={() => setEditingTheme(null)}
            />
          ) : (
            <>
              <ThemePicker
                state={themeState}
                onStateChange={setThemeState}
                onSync={syncLook}
                onEdit={setEditingTheme}
              />
              <h3 className="rd-group-label">Desktop behind your folders on Home</h3>
              <div className="rd-group">
                <div className="rd-set rd-set--wrap">
                  <div className="rd-walls" role="group" aria-label="Desktop background">
                    {WALLPAPER_CHOICES.map((choice) => (
                      <button
                        key={choice.value}
                        type="button"
                        className="rd-wall"
                        aria-pressed={wallpaper === choice.value}
                        onClick={() => {
                          setWallpaper(choice.value);
                          saveWallpaper(choice.value);
                          onWallpaperChange?.(choice.value);
                        }}
                      >
                        <WallpaperSwatch sprite={choice.sprite} />
                        <span>{choice.label}</span>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </>
          )}
        </section>
      ) : null}
    </>
  );
}
