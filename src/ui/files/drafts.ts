/**
 * The profile's saved drafts in memory, backed by `<app data>/drafts/<id>.json`.
 * Message boxes read and write here so opening a chat never waits for the disk.
 */

import { useSyncExternalStore } from "react";
import { DRAFT_SAVE_DEBOUNCE_MS, DRAFTS_MAX_BYTES } from "../../core/config";
import { fitDraftsForSave, parseDrafts, serializeDrafts } from "../../core/drafts";
import type { DraftEntry, DraftsMap } from "../../core/drafts";
import * as libraryIpc from "../../ipc/library";

interface DraftsIpc {
  draftsRead?: (profile: string) => Promise<string>;
  draftsWrite?: (profile: string, contents: string) => Promise<void>;
}

interface ClaimEntry {
  owner: number;
  waiters: Array<{ token: number; onGranted: () => void }>;
}

export interface DraftClaim {
  granted: boolean;
  release: () => void;
}

let profileId: string | null = null;
let entries: DraftsMap = {};
let ready = false;
let writable = false;
let dirty = false;
let activeKey: string | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let writeChain: Promise<void> = Promise.resolve();
let lastWriteOk = true;
let nextToken = 0;
const claims = new Map<string, ClaimEntry>();
const readyListeners = new Set<() => void>();

function notifyReady(): void {
  for (const listener of [...readyListeners]) listener();
}

function subscribeReady(listener: () => void): () => void {
  readyListeners.add(listener);
  return () => {
    readyListeners.delete(listener);
  };
}

function snapshotReady(): boolean {
  return ready;
}

/** True once the profile's drafts have been read (or the read failed). */
export function useDraftsReady(): boolean {
  return useSyncExternalStore(subscribeReady, snapshotReady, snapshotReady);
}

function ipc(): DraftsIpc {
  return libraryIpc as unknown as DraftsIpc;
}

function clearTimer(): void {
  if (timer !== null) {
    clearTimeout(timer);
    timer = null;
  }
}

function bytesOf(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** Loads one profile's drafts into memory. A failed read leaves writes off for this run. */
export async function loadProfileDrafts(profile: string): Promise<void> {
  let read: DraftsIpc["draftsRead"];
  try {
    read = ipc().draftsRead;
  } catch {
    hydrateDrafts(profile, "", true);
    return;
  }
  if (typeof read !== "function") {
    hydrateDrafts(profile, "", true);
    return;
  }
  try {
    const text = await read(profile);
    if (typeof text !== "string") {
      hydrateDrafts(profile, "", true);
      return;
    }
    hydrateDrafts(profile, text);
  } catch {
    hydrateDrafts(profile, "", true);
  }
}

export function hydrateDrafts(profile: string, text: string, failed = false): void {
  clearTimer();
  profileId = profile;
  dirty = false;
  lastWriteOk = true;
  activeKey = null;
  claims.clear();
  if (failed) {
    entries = {};
    writable = false;
  } else {
    const parsed = parseDrafts(text);
    entries = parsed.valid ? parsed.drafts : {};
    writable = true;
  }
  ready = true;
  notifyReady();
}

export function resetDraftsForTests(): void {
  clearTimer();
  profileId = null;
  entries = {};
  ready = false;
  writable = false;
  dirty = false;
  lastWriteOk = true;
  activeKey = null;
  writeChain = Promise.resolve();
  nextToken = 0;
  claims.clear();
  notifyReady();
}

export function getDraft(key: string): DraftEntry | null {
  const found = entries[key];
  if (found === undefined) return null;
  return { text: found.text, quotes: [...found.quotes], at: found.at };
}

function schedule(): void {
  if (profileId === null || !writable) return;
  clearTimer();
  timer = setTimeout(() => {
    timer = null;
    void flushDrafts();
  }, DRAFT_SAVE_DEBOUNCE_MS);
}

export function putDraft(key: string, text: string, quotes: readonly string[]): void {
  const empty = text.trim().length === 0 && quotes.length === 0;
  if (empty) {
    const had = Object.prototype.hasOwnProperty.call(entries, key);
    activeKey = key;
    if (!had) return;
    delete entries[key];
    dirty = true;
    schedule();
    return;
  }
  entries[key] = { text, quotes: [...quotes], at: Date.now() };
  activeKey = key;
  dirty = true;
  schedule();
}

function payloadForSave(): string {
  const keep = activeKey !== null && entries[activeKey] !== undefined ? activeKey : null;
  let toSave: DraftsMap = { ...entries };
  if (keep !== null) {
    const alone = serializeDrafts({ [keep]: toSave[keep]! });
    if (bytesOf(alone) > DRAFTS_MAX_BYTES) {
      delete toSave[keep];
      toSave = fitDraftsForSave(toSave, null);
      return serializeDrafts(toSave);
    }
    toSave = fitDraftsForSave(toSave, keep);
  } else {
    toSave = fitDraftsForSave(toSave, null);
  }
  return serializeDrafts(toSave);
}

/** Writes any pending change now. False when the write failed. */
export function flushDrafts(): Promise<boolean> {
  clearTimer();
  if (profileId === null || !writable || !dirty) {
    return writeChain.then(() => lastWriteOk);
  }
  const id = profileId;
  const contents = payloadForSave();
  dirty = false;
  let write: DraftsIpc["draftsWrite"];
  try {
    write = ipc().draftsWrite;
  } catch {
    return writeChain.then(() => lastWriteOk);
  }
  const attempt = writeChain.then(async () => {
    if (typeof write !== "function") {
      dirty = true;
      lastWriteOk = false;
      return;
    }
    try {
      await write(id, contents);
      lastWriteOk = true;
    } catch {
      dirty = true;
      lastWriteOk = false;
    }
  });
  writeChain = attempt;
  return attempt.then(
    () => lastWriteOk,
    () => {
      lastWriteOk = false;
      return false;
    },
  );
}

/** One owner per ephemeral key; waiters learn when the previous owner closes. */
export function claimDraftKey(key: string, onGranted: () => void): DraftClaim {
  const token = ++nextToken;
  const existing = claims.get(key);
  if (existing === undefined) {
    claims.set(key, { owner: token, waiters: [] });
    return { granted: true, release: () => releaseClaim(key, token) };
  }
  existing.waiters.push({ token, onGranted });
  return { granted: false, release: () => releaseClaim(key, token) };
}

function releaseClaim(key: string, token: number): void {
  const claim = claims.get(key);
  if (claim === undefined) return;
  if (claim.owner === token) {
    const next = claim.waiters.shift();
    if (next !== undefined) {
      claim.owner = next.token;
      next.onGranted();
    } else {
      claims.delete(key);
    }
    return;
  }
  const index = claim.waiters.findIndex((waiter) => waiter.token === token);
  if (index !== -1) claim.waiters.splice(index, 1);
}
