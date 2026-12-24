/**
 * Recognizes sync services' conflict copies in a folder listing and remembers
 * the latest classification for row menus.
 */
import { orderConflictCopies, recognizeConflictCopy } from "../../core/sync";
import type { ConflictCopyInfo } from "../../core/sync";
import { edgeName } from "../../core/paths";
import type { Entry } from "../../ipc/library";
import { getChatId } from "./chat-facts";

export type ConflictMark = ConflictCopyInfo;

const known = new Map<string, ConflictMark>();
const marksCache = new Map<string, Promise<Map<string, ConflictMark>>>();
const ICLOUD_NUMBERED = /^(.*) (\d+)\.grapple\.json$/;

export function conflictForPath(path: string): ConflictMark | null {
  return known.get(path) ?? null;
}

export function conflictMarksForEntries(
  dir: string,
  entries: readonly Entry[],
): Promise<Map<string, ConflictMark>> {
  const cacheKey = `${dir}\0${entries
    .map((entry) => `${entry.name}:${entry.modified}:${entry.kind}:${entry.cloud === true ? 1 : 0}`)
    .join("\0")}`;
  const cached = marksCache.get(cacheKey);
  if (cached !== undefined) return cached;
  const pending = (async (): Promise<Map<string, ConflictMark>> => {
    const names = entries.map((entry) => entry.name);
    const nameSet = new Set(names);
    const chatIds = new Map<string, string | null>();
    const modifiedFor = new Map(entries.map((entry) => [entry.name, entry.modified]));
    const cloudFor = new Map(entries.map((entry) => [entry.name, entry.cloud === true]));
    const wanted = new Set<string>();
    for (const name of names) {
      const match = ICLOUD_NUMBERED.exec(name);
      if (match === null || Number(match[2]) < 2) continue;
      const original = `${match[1]}.grapple.json`;
      if (!nameSet.has(original)) continue;
      wanted.add(original);
      wanted.add(name);
    }
    await Promise.all(
      [...wanted].map(async (name) => {
        const modified = modifiedFor.get(name);
        if (modified === undefined) return;
        chatIds.set(
          name,
          await getChatId(edgeName(dir, name), modified, cloudFor.get(name) === true),
        );
      }),
    );
    const marks = new Map<string, ConflictMark>();
    for (const name of names) {
      const full = edgeName(dir, name);
      const info = recognizeConflictCopy(name, names, chatIds);
      if (info === null) {
        known.delete(full);
        continue;
      }
      marks.set(name, info);
      known.set(full, info);
    }
    return marks;
  })().catch((error: unknown) => {
    marksCache.delete(cacheKey);
    throw error;
  });
  marksCache.set(cacheKey, pending);
  return pending;
}

export function orderEntriesWithMarks(
  entries: readonly Entry[],
  marks: ReadonlyMap<string, ConflictMark>,
): Entry[] {
  return orderConflictCopies(entries, (entry) => marks.get(entry.name)?.original ?? null);
}

export function conflictOriginalPath(dir: string, mark: ConflictMark): string {
  return edgeName(dir, mark.original);
}
