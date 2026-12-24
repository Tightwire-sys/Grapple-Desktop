/**
 * The one shared cache of chat facts (tokens and cents) for Home and every
 * tree. It reads at most CHAT_FACTS_CONCURRENCY files at once, keyed by path
 * and modified time, and returns null facts for a file that will not parse.
 */

import { isDownloadError } from "../../core/cloud";
import { CHAT_FACTS_CONCURRENCY } from "../../core/config";
import { parseChat } from "../../core/chat-file";
import type { ChatFile } from "../../core/chat-file";
import {
  chatFacts,
  costTotalTitle,
  costTotals,
  unknownCostDescriptions,
} from "../../core/library-view";
import type { CostTotal } from "../../core/library-view";
import { edgeName } from "../../core/paths";
import { libraryList, libraryRead } from "../../ipc/library";

export interface CachedChatFacts {
  tokens: number | null;
  total: CostTotal;
  unknownTitle: string | null;
}

interface Loaded {
  facts: CachedChatFacts;
  chat: ChatFile | null;
  status: "ok" | "cloud" | "unreadable";
}

interface CacheEntry {
  modified: number;
  cloud: boolean;
  loaded: Promise<Loaded>;
  facts: Promise<CachedChatFacts>;
}

const cache = new Map<string, CacheEntry>();
let active = 0;
const queue: Array<() => void> = [];

function pump(): void {
  while (active < CHAT_FACTS_CONCURRENCY && queue.length > 0) {
    const run = queue.shift();
    if (!run) break;
    active += 1;
    run();
  }
}

function limited<T>(task: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    queue.push(() => {
      task()
        .then(resolve, reject)
        .finally(() => {
          active -= 1;
          pump();
        });
    });
    pump();
  });
}

async function readLoaded(path: string): Promise<Loaded> {
  try {
    const parsed = parseChat(await libraryRead(path, { download: false }));
    if (!parsed.ok) {
      return {
        facts: {
          tokens: null,
          total: { knownCents: 0, unknownCount: 1 },
          unknownTitle: null,
        },
        chat: null,
        status: "unreadable",
      };
    }
    return {
      facts: {
        tokens: chatFacts(parsed.chat).tokens,
        total: costTotals(parsed.chat.messages, parsed.chat.receipts),
        unknownTitle: costTotalTitle(parsed.chat.messages, parsed.chat.receipts),
      },
      chat: parsed.chat,
      status: "ok",
    };
  } catch (error: unknown) {
    return {
      facts: {
        tokens: null,
        total: { knownCents: 0, unknownCount: 1 },
        unknownTitle: null,
      },
      chat: null,
      status: isDownloadError(error) ? "cloud" : "unreadable",
    };
  }
}

function entryFor(path: string, modified: number, cloud: boolean): CacheEntry {
  const existing = cache.get(path);
  if (existing && existing.modified === modified && existing.cloud === cloud) return existing;
  const loaded = limited(() => readLoaded(path));
  const entry: CacheEntry = {
    modified,
    cloud,
    loaded,
    facts: loaded.then((value) => value.facts),
  };
  cache.set(path, entry);
  return entry;
}

export function getChatFacts(
  path: string,
  modified: number,
  cloud = false,
): Promise<CachedChatFacts> {
  return entryFor(path, modified, cloud).facts;
}

export interface CachedChat {
  chat: ChatFile | null;
  cloud: boolean;
  unreadable: boolean;
}

/** The parsed chat from the shared cache, or why it could not be read. */
export async function getCachedChat(
  path: string,
  modified: number,
  cloud = false,
): Promise<CachedChat> {
  const loaded = await entryFor(path, modified, cloud).loaded;
  return {
    chat: loaded.chat,
    cloud: loaded.status === "cloud",
    unreadable: loaded.status === "unreadable",
  };
}

/** The chat id from the same shared cache, for iCloud's numbered conflict check. */
export async function getChatId(
  path: string,
  modified: number,
  cloud = false,
): Promise<string | null> {
  const loaded = await entryFor(path, modified, cloud).loaded;
  return loaded.chat?.id ?? null;
}

export interface TodayCost {
  total: CostTotal;
  title: string | null;
}

/** Every reply's cost since local midnight across the library, with unknown count and title. */
export async function libraryTodayCost(midnightMs: number): Promise<TodayCost> {
  let knownCents = 0;
  let unknownCount = 0;
  const descriptions = new Set<string>();
  let failed = false;
  async function walk(dir: string): Promise<void> {
    let entries;
    try {
      entries = await libraryList(dir);
    } catch {
      failed = true;
      return;
    }
    await Promise.all(
      entries.map(async (entry) => {
        const path = edgeName(dir, entry.name);
        if (entry.kind === "folder") {
          await walk(path);
          return;
        }
        if (entry.kind !== "chat" || entry.modified < midnightMs) return;
        const loaded = await entryFor(path, entry.modified, entry.cloud === true).loaded;
        if (loaded.chat === null) {
          unknownCount += 1;
          return;
        }
        const total = costTotals(loaded.chat.messages, loaded.chat.receipts, midnightMs);
        knownCents += total.knownCents;
        unknownCount += total.unknownCount;
        for (const description of unknownCostDescriptions(
          loaded.chat.messages,
          loaded.chat.receipts,
          midnightMs,
        )) {
          descriptions.add(description);
        }
      }),
    );
  }
  await walk("");
  if (failed || unknownCount > 0) {
    return {
      total: {
        knownCents: failed ? 0 : knownCents,
        unknownCount: failed ? Math.max(1, unknownCount) : unknownCount,
      },
      title:
        unknownCount === 0
          ? null
          : (() => {
              const count =
                unknownCount === 1
                  ? "1 reply has no known cost"
                  : `${unknownCount} replies have no known cost`;
              const detail = [...descriptions].join("; ");
              return detail.length > 0 ? `${count} (${detail})` : count;
            })(),
    };
  }
  return { total: { knownCents, unknownCount: 0 }, title: null };
}

export function clearChatFactsCache(): void {
  cache.clear();
}
