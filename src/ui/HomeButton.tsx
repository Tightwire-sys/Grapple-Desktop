import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from "react";
import { MARK_16 } from "./Logo";

/** The Home button: hook G at 2x, cropped to its 12 drawn rows, then "Home". Still. */
export default function HomeButton({
  selected,
  onActivate,
  onContextMenu,
  onKeyDown,
}: {
  selected: boolean;
  onActivate: () => void;
  onContextMenu?: (event: ReactMouseEvent<HTMLButtonElement>) => void;
  onKeyDown?: (event: ReactKeyboardEvent<HTMLButtonElement>) => void;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-label="Home"
      aria-selected={selected}
      title="Home ⌘1"
      className="rd-home"
      onClick={onActivate}
      onContextMenu={onContextMenu}
      onKeyDown={onKeyDown}
    >
      <span className="rd-home-art">
        <svg
          className="rd-home-still"
          width={32}
          height={24}
          viewBox="0 3 16 12"
          shapeRendering="crispEdges"
          aria-hidden="true"
          focusable="false"
        >
          {MARK_16}
        </svg>
      </span>
      Home
    </button>
  );
}
