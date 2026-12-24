import {
  CHAT_MIN_W,
  PANE_FILE_MAX,
  PANE_FILE_MIN,
  PANE_FILE_W,
  PANE_LEFT_MAX,
  PANE_LEFT_MIN,
  PANE_RAIL_W,
  PANE_RIGHT_MAX,
  PANE_RIGHT_MIN,
} from "./config";

export type PaneTab = "receipt" | "threads" | "memory" | "file";

/** What the user chose and Grapple saved. */
export interface PaneSizes {
  left: number;
  right: number;
  open: boolean;
  tab?: PaneTab;
  fileRight?: number;
}

/** The widths to draw; the rail replaces the right pane's own width. */
export interface PaneFit {
  left: number;
  right: number;
  rail: boolean;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function paneWidthFor(tab: PaneTab | undefined, sizes: PaneSizes): number {
  if (tab === "file") return sizes.fileRight ?? PANE_FILE_W;
  return sizes.right;
}

export function paneLimitsFor(tab: PaneTab | undefined): { min: number; max: number } {
  if (tab === "file") return { min: PANE_FILE_MIN, max: PANE_FILE_MAX };
  return { min: PANE_RIGHT_MIN, max: PANE_RIGHT_MAX };
}

/**
 * Fit the fixed three panes to a window; when the chat would be narrower than
 * its minimum, shrink the left column first, then the right pane, then collapse
 * the right pane to its rail. Fitting is never saved.
 */
export function fitPanes(windowWidth: number, wanted: PaneSizes): PaneFit {
  let left = clamp(wanted.left, PANE_LEFT_MIN, PANE_LEFT_MAX);
  if (!wanted.open) return { left, right: PANE_RAIL_W, rail: true };

  const limits = paneLimitsFor(wanted.tab);
  let right = clamp(paneWidthFor(wanted.tab, wanted), limits.min, limits.max);
  let deficit = CHAT_MIN_W - (windowWidth - left - right);

  if (deficit > 0) {
    const take = Math.min(deficit, left - PANE_LEFT_MIN);
    left -= take;
    deficit -= take;
  }
  if (deficit > 0) {
    const take = Math.min(deficit, right - limits.min);
    right -= take;
    deficit -= take;
  }
  if (deficit > 0) return { left, right: PANE_RAIL_W, rail: true };

  return { left, right, rail: false };
}

/**
 * The live width a pane may take during a sash drag: its own limits, and never
 * so wide that the chat column drops below its minimum.
 */
export function dragLimit(
  windowWidth: number,
  otherPane: number,
  min: number,
  max: number,
  wanted: number,
): number {
  const room = windowWidth - otherPane - CHAT_MIN_W;
  return Math.max(min, Math.min(max, wanted, room));
}
