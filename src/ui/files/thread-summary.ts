/**
 * Cached thread names and made files for the project tree. Reads each chat
 * once per library revision, keyed by path and modified time.
 */

import { chatMadeSummary, threadSummary } from "../../core/chat-file";
import type { MadeFile, ThreadSummaryItem } from "../../core/chat-file";
import { libraryRead } from "../../ipc/library";

interface CacheEntry {
  rev: number;
  modified: number;
  cloud: boolean;
  summary: ThreadSummaryItem[];
  made: MadeFile[];
}

const cache = new Map<string, CacheEntry>();

export function clearThreadSummaryCache(): void {
  cache.clear();
}

async function entryFor(
  path: string,
  modified: number,
  rev: number,
  cloud: boolean,
): Promise<CacheEntry> {
  const hit = cache.get(path);
  if (hit && hit.modified === modified && hit.rev === rev && hit.cloud === cloud) return hit;
  let summary: ThreadSummaryItem[] = [];
  let made: MadeFile[] = [];
  try {
    const text = await libraryRead(path, { download: false });
    summary = threadSummary(text);
    made = chatMadeSummary(text);
  } catch {
    summary = [];
    made = [];
  }
  const entry: CacheEntry = { rev, modified, cloud, summary, made };
  cache.set(path, entry);
  return entry;
}

export async function getThreadSummary(
  path: string,
  modified: number,
  rev: number,
  cloud = false,
): Promise<ThreadSummaryItem[]> {
  return (await entryFor(path, modified, rev, cloud)).summary;
}

export async function getChatMade(
  path: string,
  modified: number,
  rev: number,
  cloud = false,
): Promise<MadeFile[]> {
  return (await entryFor(path, modified, rev, cloud)).made;
}
