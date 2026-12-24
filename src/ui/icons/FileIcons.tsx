/**
 * Pixel icons for folders, chats and about.md, drawn from the grids in
 * core/pixels/file-icons. A golden test compares them with
 * docs/prototypes/file-icons/redraw.json.
 */

import type { CSSProperties } from "react";
import type { BoxColor } from "../../core/layout";
import RedrawIcon from "../pixels/RedrawIcon";

/** A folder takes its accent from the parent's layout colour, or the theme blue. */
function folderTint(color?: BoxColor): CSSProperties | undefined {
  if (!color) return undefined;
  return {
    "--icon-2": `var(--px-folder-${color})`,
    "--icon-1": `color-mix(in srgb, var(--px-folder-${color}) 62%, var(--px-paper))`,
    "--icon-hi": `color-mix(in srgb, var(--px-folder-${color}) 64%, var(--px-paper))`,
  } as CSSProperties;
}

export function FolderSmallIcon({
  className,
  color,
}: { className?: string; color?: BoxColor } = {}) {
  return (
    <RedrawIcon
      icon="folder-16"
      className={className}
      style={folderTint(color)}
      folderColor={color}
    />
  );
}

/** The 16px speech-bubble glyph for chats in the tree. */
export function ChatGlyph({ className }: { className?: string } = {}) {
  return <RedrawIcon icon="chat-16" className={className} />;
}

/** The 16px paper-with-fold glyph for about.md. */
export function NoteGlyph({ className }: { className?: string } = {}) {
  return <RedrawIcon icon="about-16" className={className} />;
}

/** The folder-and-link mark shared by Linked rows and the toolbar's Link a folder button. */
export function LinkedFolderIcon() {
  return (
    <span className="rd-link-ico">
      <FolderSmallIcon />
      <span className="rd-link-mark">
        <svg
          viewBox="0 0 10 10"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <path d="M4.2 5.8 5.8 4.2M3.6 4.4 2.6 5.4a1.6 1.6 0 0 0 2.2 2.2l1-1M6.4 5.6l1-1a1.6 1.6 0 0 0-2.2-2.2l-1 1" />
        </svg>
      </span>
    </span>
  );
}
