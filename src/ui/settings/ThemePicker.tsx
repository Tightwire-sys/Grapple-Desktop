import { useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { THEMES_MAX } from "../../core/config";
import { describeKeyRejection } from "../../core/errors";
import {
  cloneTheme,
  parseThemeFile,
  serializeThemeFile,
  uniqueThemeName,
} from "../../core/themes";
import type { Theme } from "../../core/themes";
import { themeExport, themeImport } from "../../ipc/themes";
import {
  allThemes,
  applyTheme,
  effectiveMode,
  saveAccent,
  saveThemeState,
} from "../prefs";
import type { ThemeState } from "../prefs";
import ThemeMini from "./ThemeMini";

const THEME_LIMIT_MESSAGE = "You have 24 themes. Delete one to add another.";

function newThemeId(): string {
  return `own-${crypto.randomUUID()}`;
}

export default function ThemePicker({
  state,
  onStateChange,
  onSync,
  onEdit,
}: {
  state: ThemeState;
  onStateChange: (state: ThemeState) => void;
  onSync: () => void;
  onEdit: (theme: Theme) => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const cards = useRef<Array<HTMLButtonElement | null>>([]);
  const themes = allThemes(state);
  const current = themes.find((theme) => theme.id === state.current) ?? themes[0]!;
  const ownSelected = state.own.some((theme) => theme.id === current.id);
  const atLimit = state.own.length >= THEMES_MAX;
  const mode = effectiveMode();

  function pick(theme: Theme): void {
    setError(null);
    const next = { ...state, current: theme.id };
    saveThemeState(next);
    saveAccent("theme");
    applyTheme(theme, "theme");
    onStateChange(next);
    onSync();
  }

  function editCurrent(): void {
    setError(null);
    if (ownSelected) {
      onEdit(cloneTheme(current));
      return;
    }
    if (atLimit) {
      setError(THEME_LIMIT_MESSAGE);
      return;
    }
    const draft: Theme = {
      ...cloneTheme(current),
      id: newThemeId(),
      name: `My ${current.name}`,
    };
    onEdit(draft);
  }

  async function importTheme(): Promise<void> {
    if (atLimit) {
      setError(THEME_LIMIT_MESSAGE);
      return;
    }
    setError(null);
    let text: string | null;
    try {
      text = await themeImport();
    } catch (caught: unknown) {
      setError(describeKeyRejection(caught));
      return;
    }
    if (text === null) return;
    const parsed = parseThemeFile(text);
    if (typeof parsed === "string") {
      setError(parsed);
      return;
    }
    const name = uniqueThemeName(
      parsed.name,
      allThemes(state).map((theme) => theme.name),
    );
    const theme: Theme = { ...parsed, id: newThemeId(), name };
    const next = { ...state, current: theme.id, own: [...state.own, theme] };
    saveThemeState(next);
    saveAccent("theme");
    applyTheme(theme, "theme");
    onStateChange(next);
    onSync();
  }

  async function exportTheme(): Promise<void> {
    setError(null);
    try {
      await themeExport(current.name, serializeThemeFile(current));
    } catch (caught: unknown) {
      setError(describeKeyRejection(caught));
    }
  }

  function cardKey(event: KeyboardEvent<HTMLButtonElement>, index: number): void {
    let next: number | null = null;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      next = (index + 1) % themes.length;
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      next = (index - 1 + themes.length) % themes.length;
    } else if (event.key === "Home") {
      next = 0;
    } else if (event.key === "End") {
      next = themes.length - 1;
    }
    if (next === null) return;
    event.preventDefault();
    const target = themes[next];
    if (!target) return;
    cards.current[next]?.focus();
    pick(target);
  }

  return (
    <>
      <p className="rd-lede">Colors and font for this profile.</p>
      <div className="rd-group">
        <div className="rd-set rd-set--wrap">
          <div className="rd-themes" role="radiogroup" aria-label="Theme">
            {themes.map((theme, index) => (
              <button
                key={theme.id}
                ref={(element) => {
                  cards.current[index] = element;
                }}
                type="button"
                role="radio"
                className="rd-theme"
                aria-checked={theme.id === state.current}
                tabIndex={theme.id === state.current ? 0 : -1}
                onClick={() => pick(theme)}
                onKeyDown={(event) => cardKey(event, index)}
              >
                <ThemeMini theme={theme} mode={mode} />
                <span className="rd-theme-name">{theme.name}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="rd-theme-acts">
          <button type="button" className="rd-btn2" onClick={editCurrent}>
            {ownSelected ? "Edit" : "Customize"}
          </button>
          <button type="button" className="rd-btn2" onClick={() => void exportTheme()}>
            Export
          </button>
          <button type="button" className="rd-btn2" onClick={() => void importTheme()}>
            Import a theme
          </button>
        </div>
        <p className="rd-theme-tip">
          Or ask for one in a chat with Tools on: “Make me a theme like a foggy harbor.”
        </p>
        {error ? (
          <p className="error-text" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </>
  );
}
