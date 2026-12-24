/**
 * `<root>/.grapple/layout.json`: the per-folder view, icon positions, sort,
 * zoom/pan and boxes. Parsing never throws; a missing or broken file means the
 * default layout.
 */

import { DEFAULT_VIEW, GRID, clampZoom } from "./canvas";
import type { View } from "./canvas";
import {
  CHAT_MIN_W,
  PANE_LEFT_MAX,
  PANE_LEFT_MIN,
  PANE_RAIL_W,
  WORK_GAP,
  WORK_PAD,
} from "./config";
import { parentOf } from "./paths";
import { isRecord } from "./is-record";

/** The input to the workspace's one layout model: preferred widths and the available width. */
interface WorkspaceInput {
  width: number;
  left: number;
  right: number;
  rightMin: number;
  rightMax: number;
  collapsed: boolean;
}

/** The exact widths to draw; whole pixels that add up to the available width. */
interface WorkspaceSolution {
  left: number;
  chat: number;
  right: number;
  leftCollapsed: boolean;
  rightCollapsed: boolean;
}

function clampWhole(value: number, min: number, max: number): number {
  return Math.round(Math.min(max, Math.max(min, value)));
}

/**
 * One layout model for the three-pane workspace. The cards never clip:
 * the chat keeps CHAT_MIN_W, the right pane shrinks first, then the left,
 * then the right collapses to its rail, then the left collapses.
 */
export function solveWorkspace(input: WorkspaceInput): WorkspaceSolution {
  const width = Math.round(input.width);
  const budget = width - 2 * WORK_PAD - 2 * WORK_GAP;
  let left = clampWhole(input.left, PANE_LEFT_MIN, PANE_LEFT_MAX);
  let rightCollapsed = input.collapsed;
  let leftCollapsed = false;
  let right = rightCollapsed
    ? PANE_RAIL_W
    : clampWhole(input.right, input.rightMin, input.rightMax);
  let chat = budget - left - right;

  if (chat < CHAT_MIN_W) {
    let deficit = CHAT_MIN_W - chat;
    if (!rightCollapsed) {
      const take = Math.min(deficit, right - input.rightMin);
      right -= take;
      deficit -= take;
    }
    if (deficit > 0) {
      const take = Math.min(deficit, left - PANE_LEFT_MIN);
      left -= take;
      deficit -= take;
    }
    if (deficit > 0 && !rightCollapsed) {
      rightCollapsed = true;
      right = PANE_RAIL_W;
      chat = budget - left - right;
      deficit = CHAT_MIN_W - chat;
    }
    if (deficit > 0) {
      leftCollapsed = true;
      left = 0;
    }
  }

  chat = budget - left - right;
  return { left, chat, right, leftCollapsed, rightCollapsed };
}

/** "desktop" is the pre-stage-24 default; the file viewer shows it as the list. */
type ViewMode = "desktop" | "list" | "icons";
export type SortKey = "name" | "kind" | "model" | "modified" | "tokens" | "cost";
type SortDirection = "asc" | "desc";

export interface SortSpec {
  key: SortKey;
  direction: SortDirection;
}

export interface FolderLayout {
  view: ViewMode;
  positions: Record<string, [number, number]>;
  sort: SortSpec | null;
  /** Where the window sat on the canvas, and at what scale. */
  viewport?: View;
  /** Purely visual grouping rectangles. Nothing about the files belongs to them. */
  boxes?: Box[];
  /** Folder colours, keyed by child path like `positions`. Absent means blue. */
  colors?: Record<string, BoxColor>;
}

/** A labelled rectangle drawn on the canvas. It never contains or moves a file. */
export interface Box {
  id: string;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Absent means blue. */
  color?: BoxColor;
}

export type BoxHandle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

/** The six box colours. Blue is what a box without one gets. */
export type BoxColor = "gray" | "blue" | "green" | "amber" | "red" | "violet";

export const BOX_COLORS: BoxColor[] = ["gray", "blue", "green", "amber", "red", "violet"];
export const DEFAULT_BOX_COLOR: BoxColor = "blue";

export const BOX_MIN_W = 120;
export const BOX_MIN_H = 80;

export interface Layout {
  version: 1;
  folders: Record<string, FolderLayout>;
}

export const TILE_W = 104;
export const TILE_H = 112;
/** Slots are whole 16px steps, so icons always land on the grid. */
export const SLOT_W = Math.ceil(TILE_W / GRID) * GRID;
const SLOT_H = Math.ceil(TILE_H / GRID) * GRID;

const DEFAULT_FOLDER_LAYOUT: FolderLayout = {
  view: "desktop",
  positions: {},
  sort: null,
};

export const DEFAULT_LAYOUT: Layout = { version: 1, folders: {} };

const SORT_KEYS: readonly SortKey[] = ["name", "kind", "model", "modified", "tokens", "cost"];

function isPosition(value: unknown): value is [number, number] {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    value.every((part) => typeof part === "number" && Number.isFinite(part))
  );
}

function parseSort(value: unknown): SortSpec | null {
  if (!isRecord(value)) return null;
  const key = value.key;
  const direction = value.direction;
  if (
    typeof key !== "string" ||
    !SORT_KEYS.includes(key as SortKey) ||
    (direction !== "asc" && direction !== "desc")
  ) {
    return null;
  }
  return { key: key as SortKey, direction };
}

export function parseViewport(value: unknown): View | null {
  if (!isRecord(value)) return null;
  const { x, y, zoom } = value;
  if (
    typeof x !== "number" ||
    typeof y !== "number" ||
    typeof zoom !== "number" ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(zoom)
  ) {
    return null;
  }
  return { x, y, zoom: clampZoom(zoom) };
}

export function parseBox(value: unknown): Box | null {
  if (!isRecord(value)) return null;
  const { id, name, x, y, w, h, color } = value;
  if (
    typeof id !== "string" ||
    typeof name !== "string" ||
    typeof x !== "number" ||
    typeof y !== "number" ||
    typeof w !== "number" ||
    typeof h !== "number" ||
    ![x, y, w, h].every(Number.isFinite) ||
    w <= 0 ||
    h <= 0
  ) {
    return null;
  }
  const box: Box = { id, name, x, y, w, h };
  if (typeof color === "string" && BOX_COLORS.includes(color as BoxColor)) {
    box.color = color as BoxColor;
  }
  return box;
}

function parseFolder(value: unknown): FolderLayout {
  if (!isRecord(value)) return { ...DEFAULT_FOLDER_LAYOUT, positions: {} };
  const view =
    value.view === "list" ? "list" : value.view === "icons" ? "icons" : "desktop";
  const positions: Record<string, [number, number]> = {};
  if (isRecord(value.positions)) {
    for (const [name, position] of Object.entries(value.positions)) {
      if (isPosition(position)) positions[name] = [position[0], position[1]];
    }
  }
  const folder: FolderLayout = { view, positions, sort: parseSort(value.sort) };
  if (value.viewport !== undefined) {
    folder.viewport = parseViewport(value.viewport) ?? { ...DEFAULT_VIEW };
  }
  if (Array.isArray(value.boxes)) {
    folder.boxes = value.boxes
      .map(parseBox)
      .filter((box): box is Box => box !== null);
  }
  if (isRecord(value.colors)) {
    const colors: Record<string, BoxColor> = {};
    for (const [path, color] of Object.entries(value.colors)) {
      if (typeof color === "string" && BOX_COLORS.includes(color as BoxColor)) {
        colors[path] = color as BoxColor;
      }
    }
    if (Object.keys(colors).length > 0) folder.colors = colors;
  }
  return folder;
}

/** Moves the grabbed edge of a box, keeping the opposite edge still. */
export function resizeBox(box: Box, handle: BoxHandle, dx: number, dy: number): Box {
  let { x, y, w, h } = box;
  if (handle.includes("e")) w = Math.max(BOX_MIN_W, box.w + dx);
  if (handle.includes("s")) h = Math.max(BOX_MIN_H, box.h + dy);
  if (handle.includes("w")) {
    w = Math.max(BOX_MIN_W, box.w - dx);
    x = box.x + box.w - w;
  }
  if (handle.includes("n")) {
    h = Math.max(BOX_MIN_H, box.h - dy);
    y = box.y + box.h - h;
  }
  return { ...box, x, y, w, h };
}


export function parseLayout(text: string): Layout {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return DEFAULT_LAYOUT;
  }
  if (!isRecord(value) || value.version !== 1 || !isRecord(value.folders)) {
    return DEFAULT_LAYOUT;
  }
  const folders: Record<string, FolderLayout> = {};
  for (const [path, folder] of Object.entries(value.folders)) {
    folders[path] = parseFolder(folder);
  }
  return { version: 1, folders };
}

export function serializeLayout(layout: Layout): string {
  return `${JSON.stringify(
    {
      version: 1,
      folders: Object.fromEntries(
        Object.entries(layout.folders).map(([path, folder]) => [
          path,
          {
            view: folder.view,
            positions: folder.positions,
            ...(folder.sort ? { sort: folder.sort } : {}),
            ...(folder.viewport ? { viewport: folder.viewport } : {}),
            ...(folder.boxes ? { boxes: folder.boxes } : {}),
            ...(folder.colors ? { colors: folder.colors } : {}),
          },
        ]),
      ),
    },
    null,
    2,
  )}\n`;
}

export function folderLayout(layout: Layout, path: string): FolderLayout {
  return (
    layout.folders[path] ?? {
      view: DEFAULT_FOLDER_LAYOUT.view,
      positions: {},
      sort: null,
    }
  );
}

/**
 * Carries a folder's colour to its new path when it is renamed or moved. The
 * colour lives in the parent folder's layout, keyed like `positions`.
 */
export function moveFolderColor(layout: Layout, from: string, to: string): Layout {
  if (from === to) return layout;
  const fromParent = parentOf(from);
  const toParent = parentOf(to);
  const source = folderLayout(layout, fromParent);
  const color = source.colors?.[from];
  if (!color) return layout;

  const folders = { ...layout.folders };
  const sourceColors = { ...(source.colors ?? {}) };
  delete sourceColors[from];

  if (fromParent === toParent) {
    sourceColors[to] = color;
    folders[fromParent] = { ...source, colors: sourceColors };
    return { ...layout, folders };
  }

  folders[fromParent] = { ...source, colors: sourceColors };
  const target = folderLayout(layout, toParent);
  folders[toParent] = { ...target, colors: { ...(target.colors ?? {}), [to]: color } };
  return { ...layout, folders };
}

/** The part of the canvas a dragged tile stays inside. */
export interface DesktopBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * Where dragged tiles land: each origin plus the same whole-pixel delta, so a
 * group keeps its arrangement and the grab point is honest. There is no grid
 * and no snapping. With bounds, a tile stays fully inside them.
 */
export function dropPositions(
  origins: ReadonlyArray<readonly [number, number]>,
  delta: { dx: number; dy: number },
  bounds?: DesktopBounds,
): Array<[number, number]> {
  const dx = Math.round(delta.dx);
  const dy = Math.round(delta.dy);
  return origins.map(([x, y]) => {
    const nextX = Math.round(x + dx);
    const nextY = Math.round(y + dy);
    if (!bounds) return [nextX, nextY];
    return [
      Math.min(Math.max(nextX, bounds.left), bounds.right - TILE_W),
      Math.min(Math.max(nextY, bounds.top), bounds.bottom - TILE_H),
    ];
  });
}

/** The first grid slot that no icon overlaps, in reading order (left to right, then down). */
export function firstFreeSlot(
  taken: ReadonlyArray<readonly [number, number]>,
  columns: number,
): [number, number] {
  const width = Math.max(1, Math.floor(columns));
  for (let index = 0; ; index += 1) {
    const slot: [number, number] = [
      (index % width) * SLOT_W,
      Math.floor(index / width) * SLOT_H,
    ];
    if (!overlapsTile(taken, slot)) return slot;
  }
}

function overlapsTile(
  taken: ReadonlyArray<readonly [number, number]>,
  slot: readonly [number, number],
): boolean {
  return taken.some(
    (position) =>
      slot[0] < position[0] + TILE_W &&
      slot[0] + TILE_W > position[0] &&
      slot[1] < position[1] + TILE_H &&
      slot[1] + TILE_H > position[1],
  );
}

/**
 * The free grid slot nearest a point in canvas units, so a new item lands where
 * the user is looking. Rounds outward ring by ring and breaks ties top-left
 * first. `columns` is part of the slot-grid contract; a ring scan needs no wrap.
 */
export function nearestFreeSlot(
  taken: ReadonlyArray<readonly [number, number]>,
  center: readonly [number, number],
  _columns: number,
  bounds?: DesktopBounds,
): [number, number] {
  if (bounds) return boundedFreeSlot(taken, center, bounds);
  const centreCol = Math.floor(center[0] / SLOT_W);
  const centreRow = Math.floor(center[1] / SLOT_H);
  for (let ring = 0; ; ring += 1) {
    const candidates: Array<{ slot: [number, number]; distance: number; row: number; col: number }> =
      [];
    for (let row = centreRow - ring; row <= centreRow + ring; row += 1) {
      for (let col = centreCol - ring; col <= centreCol + ring; col += 1) {
        if (Math.max(Math.abs(row - centreRow), Math.abs(col - centreCol)) !== ring) continue;
        const slot: [number, number] = [col * SLOT_W, row * SLOT_H];
        const dx = slot[0] + TILE_W / 2 - center[0];
        const dy = slot[1] + TILE_H / 2 - center[1];
        candidates.push({ slot, distance: dx * dx + dy * dy, row, col });
      }
    }
    candidates.sort(
      (left, right) =>
        left.distance - right.distance || left.row - right.row || left.col - right.col,
    );
    for (const candidate of candidates) {
      if (!overlapsTile(taken, candidate.slot)) return candidate.slot;
    }
  }
}


function tileInside(position: readonly [number, number], bounds: DesktopBounds): boolean {
  return (
    position[0] >= bounds.left &&
    position[1] >= bounds.top &&
    position[0] + TILE_W <= bounds.right &&
    position[1] + TILE_H <= bounds.bottom
  );
}

/** The free grid slot nearest a point, keeping the whole tile inside the bounds. */
function boundedFreeSlot(
  taken: ReadonlyArray<readonly [number, number]>,
  center: readonly [number, number],
  bounds: DesktopBounds,
): [number, number] {
  const minCol = Math.ceil(bounds.left / SLOT_W);
  const maxCol = Math.floor((bounds.right - TILE_W) / SLOT_W);
  const minRow = Math.ceil(bounds.top / SLOT_H);
  const maxRow = Math.floor((bounds.bottom - TILE_H) / SLOT_H);
  const centreCol = Math.floor(center[0] / SLOT_W);
  const centreRow = Math.floor(center[1] / SLOT_H);
  const maxRing = Math.max(maxCol - minCol, maxRow - minRow) + 2;
  for (let ring = 0; ring <= maxRing; ring += 1) {
    const candidates: Array<{ slot: [number, number]; distance: number; row: number; col: number }> =
      [];
    for (let row = centreRow - ring; row <= centreRow + ring; row += 1) {
      if (row < minRow || row > maxRow) continue;
      for (let col = centreCol - ring; col <= centreCol + ring; col += 1) {
        if (col < minCol || col > maxCol) continue;
        if (Math.max(Math.abs(row - centreRow), Math.abs(col - centreCol)) !== ring) continue;
        const slot: [number, number] = [col * SLOT_W, row * SLOT_H];
        if (overlapsTile(taken, slot)) continue;
        const dx = slot[0] + TILE_W / 2 - center[0];
        const dy = slot[1] + TILE_H / 2 - center[1];
        candidates.push({ slot, distance: dx * dx + dy * dy, row, col });
      }
    }
    candidates.sort(
      (left, right) =>
        left.distance - right.distance || left.row - right.row || left.col - right.col,
    );
    if (candidates[0]) return candidates[0].slot;
  }
  return [Math.max(bounds.left, Math.min(center[0], bounds.right - TILE_W)), Math.max(bounds.top, Math.min(center[1], bounds.bottom - TILE_H))];
}

/**
 * Pulls every saved icon position that lies outside `bounds` onto the nearest
 * free slot inside them. Positions already inside stay put. Returns the same
 * layout when nothing needed moving.
 */
export function pullInside(layout: Layout, bounds: DesktopBounds): Layout {
  let changed = false;
  const folders: Record<string, FolderLayout> = { ...layout.folders };
  for (const [path, folder] of Object.entries(layout.folders)) {
    const entries = Object.entries(folder.positions);
    if (entries.length === 0) continue;
    const taken: Array<[number, number]> = [];
    const positions: Record<string, [number, number]> = {};
    let folderChanged = false;
    for (const [name, position] of entries) {
      if (tileInside(position, bounds)) {
        positions[name] = position;
        taken.push(position);
        continue;
      }
      folderChanged = true;
      changed = true;
      const center: [number, number] = [
        Math.min(Math.max(position[0], bounds.left), bounds.right - TILE_W),
        Math.min(Math.max(position[1], bounds.top), bounds.bottom - TILE_H),
      ];
      const slot = nearestFreeSlot(taken, center, 1, bounds);
      positions[name] = slot;
      taken.push(slot);
    }
    if (folderChanged) folders[path] = { ...folder, positions };
  }
  return changed ? { ...layout, folders } : layout;
}
