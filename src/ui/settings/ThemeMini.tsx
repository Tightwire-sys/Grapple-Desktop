import type { CSSProperties } from "react";
import { themeTokens } from "../../core/themes";
import type { Theme, ThemeMode } from "../../core/themes";

export default function ThemeMini({ theme, mode }: { theme: Theme; mode: ThemeMode }) {
  const colors = theme[mode];
  const style = {} as Record<string, string>;
  for (const [name, value] of Object.entries(themeTokens(colors, mode))) {
    style[`--${name}`] = value;
  }
  style["--accent"] = colors.accent;
  return (
    <div className="rd-theme-mini" aria-hidden="true" style={style as CSSProperties}>
      <span>
        <i data-w="m" data-c="text" />
        <i data-w="s" />
        <i data-w="m" />
        <i data-w="s" data-c="accent" />
      </span>
      <span>
        <i data-c="bubble" />
        <i data-c="text" />
        <i data-w="m" data-c="text" />
        <i data-c="box" />
      </span>
      <span className="rd-theme-slip">
        <i data-w="m" />
        <i />
        <i data-w="s" />
        <i />
      </span>
    </div>
  );
}
