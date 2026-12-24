import { useEffect, useRef, useState } from "react";
import {
  THEME_COLOR_LABELS,
  THEME_FONTS,
  cloneTheme,
  parseThemeFile,
  serializeThemeFile,
  themeWarnings,
} from "../../core/themes";
import type {
  Theme,
  ThemeColorKey,
  ThemeFont,
  ThemeMode,
} from "../../core/themes";
import Confirm from "../primitives/Confirm";
import {
  applyAppearance,
  applyTheme,
  effectiveMode,
  previewTheme,
  restoreSavedLook,
  saveAccent,
  saveThemeState,
} from "../prefs";
import type { ThemeState } from "../prefs";

function normalizeHex(raw: string): string | null {
  if (!/^#?[0-9a-fA-F]{6}$/.test(raw)) return null;
  return `#${raw.replace("#", "").toLowerCase()}`;
}

function ColorRow({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const [text, setText] = useState(value);
  const textInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (document.activeElement !== textInput.current) setText(value);
  }, [value]);

  return (
    <div className="rd-theme-color">
      <span>{label}</span>
      <input
        ref={textInput}
        type="text"
        aria-label={`${label} hex`}
        maxLength={7}
        spellCheck={false}
        value={text}
        onChange={(event) => {
          const raw = event.target.value;
          setText(raw);
          const normalized = normalizeHex(raw);
          if (normalized !== null) onChange(normalized);
        }}
        onBlur={() => setText(value)}
      />
      <input
        type="color"
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value.toLowerCase())}
      />
    </div>
  );
}

export default function ThemeEditor({
  initial,
  state,
  onStateChange,
  onSync,
  onExit,
}: {
  initial: Theme;
  state: ThemeState;
  onStateChange: (state: ThemeState) => void;
  onSync: () => void;
  onExit: () => void;
}) {
  const [draft, setDraft] = useState<Theme>(() => cloneTheme(initial));
  const opening = useRef(draft);
  const [mode, setMode] = useState<ThemeMode>(() => effectiveMode());
  const [confirmDelete, setConfirmDelete] = useState(false);
  const savedOwn = state.own.some((theme) => theme.id === initial.id);
  const colors = draft[mode];
  const warnings = themeWarnings(colors);
  const worst = warnings[0];
  const saveDisabled = draft.name.trim().length === 0;

  useEffect(() => {
    previewTheme(opening.current);
    return () => {
      restoreSavedLook();
    };
  }, []);

  function change(next: Theme): void {
    setDraft(next);
    applyTheme(next, "theme");
  }

  function updateColor(key: ThemeColorKey, value: string): void {
    const next: Theme =
      mode === "dark"
        ? { ...draft, dark: { ...draft.dark, [key]: value } }
        : { ...draft, light: { ...draft.light, [key]: value } };
    change(next);
  }

  function switchMode(next: ThemeMode): void {
    setMode(next);
    applyAppearance(next);
  }

  function save(): void {
    if (saveDisabled) return;
    const parsed = parseThemeFile(serializeThemeFile(draft));
    const cleaned = typeof parsed === "string" ? draft : parsed;
    const theme: Theme = { ...cleaned, id: draft.id };
    const exists = state.own.some((item) => item.id === theme.id);
    const own = exists
      ? state.own.map((item) => (item.id === theme.id ? theme : item))
      : [...state.own, theme];
    const next: ThemeState = { current: theme.id, own };
    saveThemeState(next);
    saveAccent("theme");
    restoreSavedLook();
    onStateChange(next);
    onSync();
    onExit();
  }

  function cancel(): void {
    restoreSavedLook();
    onSync();
    onExit();
  }

  function deleteTheme(): void {
    const next: ThemeState = {
      current: "grapple",
      own: state.own.filter((theme) => theme.id !== draft.id),
    };
    setConfirmDelete(false);
    saveThemeState(next);
    saveAccent("theme");
    restoreSavedLook();
    onStateChange(next);
    onSync();
    onExit();
  }

  return (
    <>
      <p className="rd-lede">Changes show right away. They're kept when you save.</p>
      <div className="rd-group">
        <div className="rd-set">
          <div className="rd-tx">
            <b>Name</b>
            <span>Shown in the theme list</span>
          </div>
          <input
            className="rd-field"
            aria-label="Theme name"
            style={{ flex: "0 1 220px" }}
            value={draft.name}
            onChange={(event) => change({ ...draft, name: event.target.value })}
          />
        </div>
        <div className="rd-set">
          <div className="rd-tx">
            <b>Font</b>
            <span>Code keeps its own</span>
          </div>
          <div className="rd-miniseg" role="group" aria-label="Font">
            {(Object.entries(THEME_FONTS) as Array<[ThemeFont, { label: string }]>).map(
              ([id, font]) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={draft.font === id}
                  onClick={() => change({ ...draft, font: id })}
                >
                  {font.label}
                </button>
              ),
            )}
          </div>
        </div>
        <div className="rd-set">
          <div className="rd-tx">
            <b>Colors for</b>
            <span>Each theme has a dark and a light set</span>
          </div>
          <div className="rd-miniseg" role="group" aria-label="Colors for">
            {(["dark", "light"] as const).map((value) => (
              <button
                key={value}
                type="button"
                aria-pressed={mode === value}
                onClick={() => switchMode(value)}
              >
                {value === "dark" ? "Dark" : "Light"}
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="rd-group">
        <div className="rd-theme-colors">
          {THEME_COLOR_LABELS.map(([key, label]) => (
            <ColorRow
              key={`${mode}-${key}`}
              label={label}
              value={colors[key]}
              onChange={(value) => updateColor(key, value)}
            />
          ))}
        </div>
        <p className="rd-theme-warn" role="status" hidden={!worst}>
          {worst
            ? `${worst.label} is hard to read. Contrast is ${worst.ratio.toFixed(1)}; aim for ${worst.needed}.`
            : ""}
        </p>
      </div>
      <div className="rd-theme-foot">
        {savedOwn ? (
          <button
            type="button"
            className="rd-btn2 rd-btn2--danger"
            onClick={() => setConfirmDelete(true)}
          >
            Delete theme
          </button>
        ) : (
          <span style={{ marginRight: "auto" }} />
        )}
        <button type="button" className="rd-btn2" onClick={cancel}>
          Cancel
        </button>
        <button
          type="button"
          className="rd-btn2 rd-btn2--primary"
          disabled={saveDisabled}
          onClick={save}
        >
          Save
        </button>
      </div>
      {confirmDelete ? (
        <Confirm
          title="Delete theme?"
          confirmLabel="Delete theme"
          onCancel={() => setConfirmDelete(false)}
          onConfirm={deleteTheme}
        />
      ) : null}
    </>
  );
}
