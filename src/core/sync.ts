/**
 * Sync-safe library rules: fingerprints, recognition of sync
 * services' conflict files, and three-way merges for Grapple's own small
 * JSON files. Pure: time and file names are inputs.
 */
import { parseDesktop, serializeDesktop } from "./desktop";
import type { DesktopFile, DesktopPin } from "./desktop";
import { parseLayout, serializeLayout } from "./layout";
import type { Box, FolderLayout, Layout } from "./layout";
import { parseSettingsFile, serializeSettingsFile } from "./settings-file";

export interface FileFingerprint {
  size: number;
  modifiedMs: number;
  sha256: string;
}

type ConflictKind = "grapple" | "dropbox" | "icloud";

export interface ConflictCopyInfo {
  kind: ConflictKind;
  original: string;
}

const GRAPPLE_CONFLICT = /^(.*) \(conflict \d{4}-\d{2}-\d{2} \d{2}\.\d{2}\)(?: \d+)?(\.grapple\.json|\.[^.]+)?$/;
const DROPBOX_CONFLICT = /^(.*?) \(([^)]*conflicted copy[^)]*)\)(\.grapple\.json|\.[^.]+)?$/;
const ICLOUD_NUMBERED = /^(.*) (\d+)\.grapple\.json$/;

/**
 * Classify a sync conflict copy. iCloud's numbered form counts only when its
 * original exists in the same folder and both hold the same chat id.
 */
export function recognizeConflictCopy(
  name: string,
  siblings: readonly string[],
  chatIds?: ReadonlyMap<string, string | null>,
): ConflictCopyInfo | null {
  const grapple = GRAPPLE_CONFLICT.exec(name);
  if (grapple !== null && grappledOriginal(grapple) !== null) {
    return { kind: "grapple", original: grappledOriginal(grapple)! };
  }
  const dropbox = DROPBOX_CONFLICT.exec(name);
  if (dropbox !== null && (dropbox[1] ?? "").length > 0) {
    return { kind: "dropbox", original: `${dropbox[1]}${dropbox[3] ?? ""}` };
  }
  const icloud = ICLOUD_NUMBERED.exec(name);
  if (icloud !== null && (icloud[1] ?? "").length > 0 && Number(icloud[2]) >= 2) {
    const original = `${icloud[1]}.grapple.json`;
    if (!siblings.includes(original)) return null;
    const originalId = chatIds?.get(original);
    const copyId = chatIds?.get(name);
    if (
      typeof originalId === "string" &&
      originalId.length > 0 &&
      typeof copyId === "string" &&
      copyId.length > 0 &&
      originalId === copyId
    ) {
      return { kind: "icloud", original };
    }
  }
  return null;
}

function grappledOriginal(match: RegExpExecArray): string | null {
  const stem = match[1] ?? "";
  if (stem.length === 0) return null;
  return `${stem}${match[2] ?? ""}`;
}

/** Reorders sorted items so every conflict copy sits right after its original. */
export function orderConflictCopies<T extends { name: string }>(
  items: readonly T[],
  originalFor: (item: T) => string | null,
): T[] {
  const byOriginal = new Map<string, T[]>();
  const conflicts = new Set<T>();
  for (const item of items) {
    const original = originalFor(item);
    if (original === null) continue;
    conflicts.add(item);
    const list = byOriginal.get(original);
    if (list) list.push(item);
    else byOriginal.set(original, [item]);
  }
  if (conflicts.size === 0) return [...items];
  const names = new Set(items.map((item) => item.name));
  const emitted = new Set<T>();
  const out: T[] = [];
  const emit = (item: T): void => {
    if (emitted.has(item)) return;
    emitted.add(item);
    out.push(item);
    for (const copy of byOriginal.get(item.name) ?? []) emit(copy);
  };
  for (const item of items) {
    if (conflicts.has(item)) continue;
    if (byOriginal.has(item.name)) emit(item);
    else {
      emitted.add(item);
      out.push(item);
    }
  }
  for (const item of items) {
    if (conflicts.has(item) && !emitted.has(item)) {
      const original = originalFor(item);
      if (original === null || !names.has(original)) {
        emitted.add(item);
        out.push(item);
      }
    }
  }
  return out;
}

function changed<T>(base: T | undefined, ours: T | undefined): boolean {
  return JSON.stringify(base ?? null) !== JSON.stringify(ours ?? null);
}

function mergeRecordByKey<T>(
  base: Record<string, T> | undefined,
  ours: Record<string, T> | undefined,
  disk: Record<string, T> | undefined,
): Record<string, T> | undefined {
  const baseMap = base ?? {};
  const oursMap = ours ?? {};
  const diskMap = { ...(disk ?? {}) };
  for (const key of new Set([...Object.keys(baseMap), ...Object.keys(oursMap)])) {
    if (!changed(baseMap[key], oursMap[key])) continue;
    if (oursMap[key] === undefined) delete diskMap[key];
    else diskMap[key] = oursMap[key]!;
  }
  return Object.keys(diskMap).length === 0 ? undefined : diskMap;
}

function mergeBoxList(
  base: readonly Box[] | undefined,
  ours: readonly Box[] | undefined,
  disk: readonly Box[] | undefined,
): Box[] | undefined {
  const baseMap = new Map((base ?? []).map((box) => [box.id, box]));
  const oursMap = new Map((ours ?? []).map((box) => [box.id, box]));
  const diskMap = new Map((disk ?? []).map((box) => [box.id, box]));
  for (const id of new Set([...baseMap.keys(), ...oursMap.keys()])) {
    if (!changed(baseMap.get(id), oursMap.get(id))) continue;
    const next = oursMap.get(id);
    if (next === undefined) diskMap.delete(id);
    else diskMap.set(id, next);
  }
  const out = [...diskMap.values()];
  return out.length === 0 ? undefined : out;
}

function mergeFolder(
  base: FolderLayout | undefined,
  ours: FolderLayout | undefined,
  disk: FolderLayout | undefined,
): FolderLayout | undefined {
  if (ours === undefined) {
    if (base === undefined) return disk;
    return undefined;
  }
  const target: FolderLayout = disk ?? { view: "desktop", positions: {}, sort: null };
  const next: FolderLayout = { ...target, positions: { ...target.positions } };
  if (changed(base?.view, ours.view)) next.view = ours.view;
  if (changed(base?.sort ?? null, ours.sort ?? null)) {
    if (ours.sort) next.sort = ours.sort;
    else next.sort = null;
  }
  if (changed(base?.positions ?? {}, ours.positions ?? {})) {
    const positions = mergeRecordByKey(base?.positions, ours.positions, target.positions);
    next.positions = positions ?? {};
  }
  if (changed(base?.viewport, ours.viewport)) {
    if (ours.viewport) next.viewport = ours.viewport;
    else delete next.viewport;
  }
  if (changed(base?.boxes, ours.boxes)) {
    const boxes = mergeBoxList(base?.boxes, ours.boxes, target.boxes);
    if (boxes) next.boxes = boxes;
    else delete next.boxes;
  }
  if (changed(base?.colors, ours.colors)) {
    const colors = mergeRecordByKey(base?.colors, ours.colors, target.colors);
    if (colors) next.colors = colors;
    else delete next.colors;
  }
  return next;
}

/** Re-reads disk and applies our layout changes from base to ours. */
export function mergeLayoutText(baseText: string, oursText: string, diskText: string): string {
  const base = parseLayout(baseText);
  const ours = parseLayout(oursText);
  const disk = parseLayout(diskText);
  const folders: Record<string, FolderLayout> = { ...disk.folders };
  for (const path of new Set([...Object.keys(base.folders), ...Object.keys(ours.folders)])) {
    if (!changed(base.folders[path], ours.folders[path])) continue;
    const merged = mergeFolder(base.folders[path], ours.folders[path], disk.folders[path]);
    if (merged === undefined) delete folders[path];
    else folders[path] = merged;
  }
  const next: Layout = { version: 1, folders };
  return serializeLayout(next);
}

function mergePins(
  base: readonly DesktopPin[],
  ours: readonly DesktopPin[],
  disk: readonly DesktopPin[],
): DesktopPin[] {
  const baseMap = new Map(base.map((pin) => [pin.path, pin]));
  const oursMap = new Map(ours.map((pin) => [pin.path, pin]));
  const diskMap = new Map(disk.map((pin) => [pin.path, pin]));
  for (const path of new Set([...baseMap.keys(), ...oursMap.keys()])) {
    if (!changed(baseMap.get(path), oursMap.get(path))) continue;
    const next = oursMap.get(path);
    if (next === undefined) diskMap.delete(path);
    else diskMap.set(path, next);
  }
  return [...diskMap.values()];
}

/** Re-reads disk and applies our desktop changes from base to ours. */
export function mergeDesktopText(baseText: string, oursText: string, diskText: string): string {
  const base = parseDesktop(baseText);
  const ours = parseDesktop(oursText);
  const disk = parseDesktop(diskText);
  const next: DesktopFile = {
    version: 1,
    pins: mergePins(base.pins, ours.pins, disk.pins),
    boxes: mergeBoxList(base.boxes, ours.boxes, disk.boxes) ?? [],
  };
  if (changed(base.viewport, ours.viewport)) {
    if (ours.viewport) next.viewport = ours.viewport;
  } else if (disk.viewport) {
    next.viewport = disk.viewport;
  }
  return serializeDesktop(next);
}

/** Re-reads disk and applies our settings values from base to ours. */
export function mergeSettingsText(baseText: string, oursText: string, diskText: string): string {
  const base = parseSettingsFile(baseText).values;
  const ours = parseSettingsFile(oursText).values;
  const disk = parseSettingsFile(diskText).values;
  const merged = mergeRecordByKey(base, ours, disk) ?? {};
  return serializeSettingsFile({ version: 1, values: merged });
}
