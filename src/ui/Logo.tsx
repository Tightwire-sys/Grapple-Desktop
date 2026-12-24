import { useCallback, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, ReactNode } from "react";
import Scene, { useReducedMotion } from "./brand/ScenePlayer";
import type { SceneClock } from "./brand/ScenePlayer";

/**
 * Hook G, transcribed from assets/brand-hook-g/grapple-hook-16.svg.
 * The golden tests compare these rects with the SVG and with motion.json.
 */
export const MARK_16 = (
  <g fill="currentColor">
    <rect x="1" y="4" width="3" height="1" />
    <rect x="0" y="5" width="2" height="1" />
    <rect x="3" y="5" width="10" height="1" />
    <rect x="0" y="6" width="2" height="1" />
    <rect x="3" y="6" width="11" height="1" />
    <rect x="1" y="7" width="3" height="1" />
    <rect x="13" y="7" width="2" height="1" />
    <rect x="14" y="8" width="2" height="1" />
    <rect x="8" y="9" width="2" height="1" />
    <rect x="14" y="9" width="2" height="1" />
    <rect x="8" y="10" width="4" height="1" />
    <rect x="14" y="10" width="2" height="1" />
    <rect x="9" y="11" width="2" height="1" />
    <rect x="14" y="11" width="2" height="1" />
    <rect x="10" y="12" width="2" height="1" />
    <rect x="13" y="12" width="2" height="1" />
    <rect x="11" y="13" width="3" height="1" />
  </g>
);

export default function Logo({
  size = 32,
  onActivate,
  clock,
  children,
  onContextMenu,
  onKeyDown,
  selected = false,
}: {
  size?: number;
  onActivate?: () => void;
  clock?: SceneClock;
  children?: ReactNode;
  onContextMenu?: (event: ReactMouseEvent<HTMLButtonElement>) => void;
  onKeyDown?: (event: ReactKeyboardEvent<HTMLButtonElement>) => void;
  selected?: boolean;
}) {
  const reduced = useReducedMotion();
  const [hovering, setHovering] = useState(false);
  // The hook is only ever drawn at a whole multiple of its 16px grid.
  const px = 16 * Math.max(1, Math.ceil(size / 16));
  const stopHover = useCallback(() => setHovering(false), []);

  function startHover(): void {
    if (reduced || hovering) return;
    setHovering(true);
  }

  return (
    <button
      type="button"
      role="tab"
      aria-label="Files"
      aria-selected={selected}
      className="shell-tab shell-tab--logo"
      onClick={onActivate}
      onMouseEnter={startHover}
      onFocus={startHover}
      onContextMenu={onContextMenu}
      onKeyDown={onKeyDown}
    >
      <span className={hovering ? "shell-logo-art is-throwing" : "shell-logo-art"}>
        <svg
          className="shell-logo-still"
          width={px}
          height={px}
          viewBox="0 0 16 16"
          shapeRendering="crispEdges"
          aria-hidden="true"
          focusable="false"
        >
          {MARK_16}
        </svg>
        {hovering ? (
          <Scene
            name="logoHover"
            className="shell-logo-throw"
            scale={px / 16}
            clock={clock}
            onEnd={stopHover}
          />
        ) : null}
      </span>
      {children}
    </button>
  );
}
