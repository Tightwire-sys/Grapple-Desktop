/**
 * One in-memory copy of each chat file, shared by every tab and the sidebar.
 * Writes for a path are serialized here, and every queued write serializes the
 * store's current chat so two tabs can never overwrite each other's messages.
 */

import { useSyncExternalStore } from "react";
import {
  CHAT_FILE_SUFFIX,
  fileNameForTitle,
  parseChat,
  promoteThread as promoteChatThread,
  removeThread as removeChatThread,
  renameThread as renameChatThread,
  serializeChat,
  titleFromFileName,
  uniqueName,
} from "../../core/chat-file";
import type { ChatFile, ChatFileError } from "../../core/chat-file";
import { baseName, edgeName, parentOf } from "../../core/paths";
import * as libraryIpc from "../../ipc/library";
import {
  libraryList,
  libraryRead,
  libraryTrash,
  libraryWrite,
} from "../../ipc/library";
import { isDownloadError } from "../../core/cloud";
import { beginCloudBusy } from "./cloud";

export interface ChatStoreEntry {
  path: string | null;
  chat: ChatFile;
  loaded: boolean;
  error: ChatFileError | null;
  modified: number | null;
  version: number;
  writeChain: Promise<void>;
  loading: Promise<void> | null;
  holders: number;
  lastSyncRev: number | null;
  download: "idle" | "downloading" | "failed";
  loadGeneration: number;
}

interface ChatSaveResult {
  ok: boolean;
  path?: string;
  chat?: ChatFile;
  error?: string;
  /** The conflict copy Rust wrote; the original was reloaded into the store. */
  conflict?: string;
}

function conflictMessage(copyName: string): string {
  return `This chat changed on another device. Your version is saved as “${titleFromFileName(copyName)}”.`;
}

interface ChatActionResult {
  ok: boolean;
  changed?: boolean;
  error?: string;
}

interface RemoveThreadResult extends ChatActionResult {
  removedPath?: string;
  chat?: ChatFile;
  title?: string;
}

interface ChatActionOptions {
  trackWrite?: (promise: Promise<void>) => void;
}

type Listener = () => void;

interface WriteState {
  pending: number;
  generation: number;
}

const UNSAVED_PREFIX = "@new:";
const entries = new Map<string, ChatStoreEntry>();
const writeStates = new WeakMap<ChatStoreEntry, WriteState>();
const listeners = new Set<Listener>();
let activeHolders = 0;

function writeStateOf(entry: ChatStoreEntry): WriteState {
  let state = writeStates.get(entry);
  if (!state) {
    state = { pending: 0, generation: 0 };
    writeStates.set(entry, state);
  }
  return state;
}

export function createChatKey(panelId: string): string {
  return `${UNSAVED_PREFIX}${panelId}`;
}

function isUnsavedKey(key: string): boolean {
  return key.startsWith(UNSAVED_PREFIX);
}

function notify(): void {
  for (const listener of [...listeners]) listener();
}

function bump(entry: ChatStoreEntry): void {
  entry.version += 1;
  notify();
}

function subscribeChatStore(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function resetChatStore(): void {
  entries.clear();
  activeHolders = 0;
}

export function getChatEntry(path: string): ChatStoreEntry | undefined {
  return entries.get(path);
}

function getOrCreateChatEntry(
  key: string,
  create: () => ChatFile,
): ChatStoreEntry {
  const existing = entries.get(key);
  if (existing) return existing;
  const unsaved = isUnsavedKey(key);
  const entry: ChatStoreEntry = {
    path: unsaved ? null : key,
    chat: create(),
    loaded: unsaved,
    error: null,
    modified: null,
    version: 0,
    writeChain: Promise.resolve(),
    loading: null,
    holders: 0,
    lastSyncRev: null,
    download: "idle",
    loadGeneration: 0,
  };
  entries.set(key, entry);
  return entry;
}

export function useChatEntry(key: string, create: () => ChatFile): ChatStoreEntry {
  const entry = getOrCreateChatEntry(key, create);
  useSyncExternalStore(
    subscribeChatStore,
    () => entry.version,
    () => entry.version,
  );
  return entry;
}

export function retainChatEntry(entry: ChatStoreEntry): void {
  entry.holders += 1;
  activeHolders += 1;
}

export function releaseChatEntry(entry: ChatStoreEntry): void {
  entry.holders = Math.max(0, entry.holders - 1);
  activeHolders = Math.max(0, activeHolders - 1);
  if (activeHolders === 0) {
    queueMicrotask(() => {
      if (activeHolders === 0) entries.clear();
    });
  }
}

export function setChatEntry(entry: ChatStoreEntry, next: ChatFile): void {
  if (entry.chat === next) return;
  entry.chat = next;
  bump(entry);
}

async function modifiedAt(path: string): Promise<number | null> {
  try {
    const dir = parentOf(path);
    const list = await libraryList(dir);
    return list.find((entry) => entry.name === baseName(path))?.modified ?? null;
  } catch {
    return null;
  }
}

function placeholderChat(path: string): ChatFile {
  const title = titleFromFileName(baseName(path));
  return {
    grapple: 2,
    id: path,
    title,
    createdAt: "",
    updatedAt: "",
    threads: [
      {
        id: "main",
        name: "main",
        head: null,
        forkedFrom: null,
        model: { provider: "demo", id: "grapple-demo" },
        createdAt: "",
        updatedAt: "",
      },
    ],
    messages: [],
    receipts: {},
  };
}

export function loadChatEntry(
  entry: ChatStoreEntry,
  path: string,
  options: { onCloudResolved?: () => void } = {},
): Promise<void> {
  if (entry.loaded) return Promise.resolve();
  if (entry.loading) return entry.loading;
  const generation = entry.loadGeneration + 1;
  entry.loadGeneration = generation;
  entry.loading = (async () => {
    let wasCloud = false;
    let releaseBusy: (() => void) | null = null;
    let cloud = false;
    try {
      const fn = (libraryIpc as unknown as Record<string, unknown>).libraryCloud;
      if (typeof fn === "function") {
        cloud = (await (fn as (value: string) => Promise<boolean>)(path)) === true;
      }
    } catch {
      cloud = false;
    }
    if (entry.loadGeneration !== generation) return;
    if (cloud) {
      wasCloud = true;
      entry.download = "downloading";
      releaseBusy = beginCloudBusy(path);
      bump(entry);
    }
    try {
      const [text, modified] = await Promise.all([libraryRead(path), modifiedAt(path)]);
      if (entry.loadGeneration !== generation) return;
      const parsed = parseChat(text);
      if (!parsed.ok) {
        entry.error = parsed.error;
      } else {
        entry.chat = parsed.chat;
        entry.error = null;
        entry.modified = modified;
      }
      entry.download = "idle";
      releaseBusy?.();
      releaseBusy = null;
      if (wasCloud) {
        try {
          options.onCloudResolved?.();
        } catch {
          // Refreshing the rows is best effort.
        }
      }
    } catch (error) {
      if (entry.loadGeneration !== generation) return;
      if (isDownloadError(error)) {
        entry.download = "failed";
        entry.error = null;
      } else {
        if (wasCloud) {
          entry.download = "idle";
          try {
            options.onCloudResolved?.();
          } catch {
            // Refreshing the rows is best effort.
          }
        }
        entry.error = { kind: "bad_file", message: "This chat could not be read." };
      }
    } finally {
      releaseBusy?.();
      if (entry.loadGeneration === generation) {
        if (entry.download !== "failed") entry.loaded = true;
        entry.loading = null;
        bump(entry);
      }
    }
  })();
  return entry.loading;
}

/** Starts a fresh read after a cloud download failed or timed out. */
export function retryChatDownload(
  entry: ChatStoreEntry,
  path: string,
  options: { onCloudResolved?: () => void } = {},
): Promise<void> {
  entry.loadGeneration += 1;
  entry.loading = null;
  entry.loaded = false;
  entry.error = null;
  entry.download = "downloading";
  bump(entry);
  return loadChatEntry(entry, path, options);
}

function placeEntryAtPath(entry: ChatStoreEntry, path: string): void {
  if (entry.path === path) {
    entries.set(path, entry);
    return;
  }
  if (entry.path !== null && entries.get(entry.path) === entry) {
    entries.delete(entry.path);
  } else {
    for (const [key, candidate] of entries) {
      if (candidate === entry) {
        entries.delete(key);
        break;
      }
    }
  }
  entry.path = path;
  entries.set(path, entry);
}

/** Called when a chat file is renamed or moved, so every tab follows the new path. */
export function moveStoredChatPath(from: string, to: string, title?: string): void {
  if (from === to) {
    const entry = entries.get(from);
    if (entry && title !== undefined && entry.chat.title !== title) {
      entry.chat = { ...entry.chat, title };
      bump(entry);
    }
    return;
  }
  const entry = entries.get(from);
  if (!entry) return;
  entries.delete(from);
  entry.path = to;
  if (title !== undefined) entry.chat = { ...entry.chat, title };
  entries.set(to, entry);
}

/** Write a chat's new title through the store's shared copy and write chain. */
export async function writeStoredChatTitle(
  entry: ChatStoreEntry,
  title: string,
  options: ChatActionOptions = {},
): Promise<{ ok: boolean; message?: string }> {
  return enqueue(
    entry,
    async () => {
      const path = entry.path;
      if (path === null) return { ok: false, message: "Couldn't save this chat." };
      const current = entry.chat;
      const next = { ...current, title };
      entry.chat = next;
      const serialized = serializeChat(entry.chat);
      if (!serialized.ok) {
        if (entry.chat === next) entry.chat = current;
        return { ok: false, message: serialized.error.message };
      }
      try {
        const write = await libraryWrite(path, serialized.text);
        if (write?.conflict !== undefined) {
          if (entry.chat === next) entry.chat = current;
          return { ok: false, message: conflictMessage(write.conflict) };
        }
      } catch {
        if (entry.chat === next) entry.chat = current;
        return { ok: false, message: "Couldn't save this chat." };
      }
      const modified = await modifiedAt(path);
      if (modified !== null) entry.modified = modified;
      bump(entry);
      return { ok: true };
    },
    options.trackWrite,
  ).then(
    (result) => result,
    () => ({ ok: false, message: "That name could not be saved." }),
  );
}

/** Renaming or moving a made file updates every loaded chat that recorded it. */
export async function updateMadePathsInStoredChats(
  from: string,
  to: string,
  options: ChatActionOptions = {},
): Promise<void> {
  if (from === to) return;
  const targets = [...new Set(entries.values())].filter((entry) =>
    entry.chat.made?.some((item) => item.path === from || item.path.startsWith(`${from}/`)),
  );
  for (const entry of targets) {
    await enqueue(
      entry,
      async () => {
        const current = entry.chat;
        if (current.made === undefined) return;
        const made = current.made.map((item) =>
          item.path === from
            ? { ...item, path: to }
            : item.path.startsWith(`${from}/`)
              ? { ...item, path: `${to}${item.path.slice(from.length)}` }
              : item,
        );
        const next: ChatFile = { ...current, made };
        const serialized = serializeChat(next);
        if (!serialized.ok) return;
        entry.chat = next;
        const path = entry.path;
        if (path === null) {
          bump(entry);
          return;
        }
        try {
          const write = await libraryWrite(path, serialized.text);
          if (write?.conflict !== undefined) {
            if (entry.chat === next) entry.chat = current;
            return;
          }
        } catch {
          if (entry.chat === next) entry.chat = current;
          return;
        }
        const modified = await modifiedAt(path);
        if (modified !== null) entry.modified = modified;
        bump(entry);
      },
      options.trackWrite,
    ).catch(() => {});
  }
}

export function moveStoredChatPrefix(from: string, to: string): void {
  if (from === to) return;
  const moves: Array<[string, ChatStoreEntry]> = [];
  for (const [key, entry] of entries) {
    const path = entry.path;
    if (path === null) continue;
    if (path === from || path.startsWith(`${from}/`)) {
      moves.push([to + path.slice(from.length), entry]);
      entries.delete(key);
    }
  }
  for (const [path, entry] of moves) {
    entry.path = path;
    entries.set(path, entry);
  }
}

export function forgetStoredChatPath(path: string): void {
  for (const [key, entry] of [...entries]) {
    const stored = entry.path;
    if (stored === null) continue;
    if (stored === path || stored.startsWith(`${path}/`)) entries.delete(key);
  }
}

function removeEntry(entry: ChatStoreEntry): void {
  for (const [key, candidate] of [...entries]) {
    if (candidate === entry) entries.delete(key);
  }
}

function enqueue<T>(
  entry: ChatStoreEntry,
  task: () => Promise<T>,
  trackWrite?: (promise: Promise<void>) => void,
): Promise<T> {
  const state = writeStateOf(entry);
  state.pending += 1;
  state.generation += 1;
  const run = entry.writeChain.then(task);
  entry.writeChain = run.then(
    () => {},
    () => {},
  );
  const settle = (): void => {
    state.pending = Math.max(0, state.pending - 1);
  };
  run.then(settle, settle);
  if (trackWrite) trackWrite(run.then(() => {}, () => {}));
  return run;
}

export function saveChatEntry(
  entry: ChatStoreEntry,
  options: { dir: string; trackWrite?: (promise: Promise<void>) => void },
): Promise<ChatSaveResult> {
  return enqueue(
    entry,
    async (): Promise<ChatSaveResult> => {
      let path = entry.path;
      const chat = entry.chat;
      const serialized = serializeChat(chat);
      if (!serialized.ok) return { ok: false, error: serialized.error.message };
      const text = serialized.text;
      if (path === null) {
        let list;
        try {
          list = await libraryList(options.dir);
        } catch {
          return { ok: false, error: "Couldn't save this chat." };
        }
        const taken = list
          .filter((item) => item.kind === "chat")
          .map((item) => titleFromFileName(item.name));
        const name = uniqueName(taken, fileNameForTitle(chat.title)) + CHAT_FILE_SUFFIX;
        path = edgeName(options.dir, name);
        try {
          await libraryWrite(path, text);
        } catch {
          return { ok: false, error: "Couldn't save this chat." };
        }
        placeEntryAtPath(entry, path);
      } else {
        try {
          const write = await libraryWrite(path, text);
          if (write?.conflict !== undefined) {
            const copyName = write.conflict;
            let originalText = "";
            try {
              originalText = await libraryRead(path);
            } catch {
              originalText = "";
            }
            const parsed = parseChat(originalText);
            if (parsed.ok) {
              entry.chat = parsed.chat;
              entry.error = null;
            } else {
              entry.error = parsed.error;
            }
            entry.loaded = true;
            const modified = await modifiedAt(path);
            if (modified !== null) entry.modified = modified;
            bump(entry);
            return {
              ok: true,
              path,
              chat: parsed.ok ? parsed.chat : entry.chat,
              conflict: copyName,
            };
          }
        } catch {
          return { ok: false, error: "Couldn't save this chat." };
        }
      }
      const modified = await modifiedAt(path);
      if (modified !== null) entry.modified = modified;
      return { ok: true, path, chat };
    },
    options.trackWrite,
  ).then(
    (result) => result,
    () => ({ ok: false, error: "Couldn't save this chat." }),
  );
}

/** Reload entries after a library revision, unless a tab holds the file and it did not change. */
export async function syncChatStore(libraryRev: number): Promise<void> {
  const targets = [...entries.values()].filter(
    (entry) => entry.path !== null && entry.lastSyncRev !== libraryRev,
  );
  await Promise.all(
    targets.map(async (entry) => {
      const path = entry.path;
      if (path === null) return;
      entry.lastSyncRev = libraryRev;
      if (entry.loading) await entry.loading;
      if (!entry.loaded) return;
      if (entry.holders === 0) {
        await reloadEntry(entry, path, true);
      }
      // Open tabs follow outside changes through their own poll, so a revision
      // from another write never overwrites a reply or unsaved edits in place.
    }),
  );
}

export async function reloadChatEntry(
  entry: ChatStoreEntry,
  path: string,
): Promise<void> {
  await reloadEntry(entry, path, false);
}

async function reloadEntry(
  entry: ChatStoreEntry,
  path: string,
  dropIfMissing: boolean,
): Promise<void> {
  const state = writeStateOf(entry);
  const chatBefore = entry.chat;
  const generationBefore = state.generation;
  const pendingBefore = state.pending;
  const api = libraryIpc as unknown as {
    libraryReadForReload?: (
      path: string,
    ) => Promise<{ contents: string; fingerprint: unknown }>;
    libraryRememberFingerprint?: (path: string, fingerprint: unknown) => void;
  };
  let readForReload: typeof api.libraryReadForReload;
  let rememberFingerprint: typeof api.libraryRememberFingerprint;
  try {
    readForReload = api.libraryReadForReload;
    rememberFingerprint = api.libraryRememberFingerprint;
  } catch {
    readForReload = undefined;
    rememberFingerprint = undefined;
  }
  let text: string;
  let reloadFingerprint: unknown = undefined;
  let hasReloadFingerprint = false;
  try {
    if (typeof readForReload === "function") {
      const read = await readForReload(path);
      text = read.contents;
      reloadFingerprint = read.fingerprint;
      hasReloadFingerprint = true;
    } else {
      text = await libraryRead(path);
    }
  } catch {
    if (dropIfMissing) removeEntry(entry);
    return;
  }
  const modified = await modifiedAt(path);
  if (
    entry.chat !== chatBefore ||
    state.generation !== generationBefore ||
    state.pending > 0 ||
    pendingBefore > 0
  ) {
    return;
  }
  if (hasReloadFingerprint && typeof rememberFingerprint === "function") {
    rememberFingerprint(path, reloadFingerprint);
  }
  const parsed = parseChat(text);
  if (!parsed.ok) {
    entry.error = parsed.error;
    entry.loaded = true;
    bump(entry);
    return;
  }
  entry.chat = parsed.chat;
  entry.error = null;
  entry.loaded = true;
  entry.modified = modified;
  bump(entry);
}

async function loadForAction(path: string): Promise<ChatStoreEntry | string> {
  const entry = getOrCreateChatEntry(path, () => placeholderChat(path));
  if (!entry.loaded) await loadChatEntry(entry, path);
  else if (entry.loading) await entry.loading;
  if (entry.error) return entry.error.message;
  if (entry.download === "failed") {
    return "Couldn’t download this chat from iCloud. Check your internet connection.";
  }
  if (!entry.loaded) return "This chat could not be read.";
  return entry;
}

export async function promoteThreadAtPath(
  path: string,
  threadId: string,
  options: ChatActionOptions = {},
): Promise<ChatActionResult> {
  const loaded = await loadForAction(path);
  if (typeof loaded === "string") return { ok: false, error: loaded };
  const entry = loaded;
  return enqueue(
    entry,
    async (): Promise<ChatActionResult> => {
      const current = entry.chat;
      if (threadId === current.threads[0]?.id) return { ok: true, changed: false };
      let next: ChatFile;
      try {
        next = promoteChatThread(current, threadId);
      } catch {
        return { ok: false, error: "That thread could not be promoted." };
      }
      const check = serializeChat(next);
      if (!check.ok) return { ok: false, error: check.error.message };
      const writePath = entry.path;
      if (writePath === null) return { ok: false, error: "Couldn't save this chat." };
      entry.chat = next;
      const serialized = serializeChat(entry.chat);
      if (!serialized.ok) {
        if (entry.chat === next) entry.chat = current;
        return { ok: false, error: serialized.error.message };
      }
      try {
        const write = await libraryWrite(writePath, serialized.text);
        if (write?.conflict !== undefined) {
          if (entry.chat === next) entry.chat = current;
          return { ok: false, error: conflictMessage(write.conflict) };
        }
      } catch {
        if (entry.chat === next) entry.chat = current;
        return { ok: false, error: "Couldn't save this chat." };
      }
      const modified = await modifiedAt(writePath);
      if (modified !== null) entry.modified = modified;
      bump(entry);
      return { ok: true, changed: true };
    },
    options.trackWrite,
  ).then(
    (result) => result,
    () => ({ ok: false, error: "Couldn't save this chat." }),
  );
}

export async function renameThreadAtPath(
  path: string,
  threadId: string,
  name: string,
  options: ChatActionOptions = {},
): Promise<ChatActionResult> {
  const loaded = await loadForAction(path);
  if (typeof loaded === "string") return { ok: false, error: loaded };
  const entry = loaded;
  return enqueue(
    entry,
    async (): Promise<ChatActionResult> => {
      const current = entry.chat;
      let next: ChatFile;
      try {
        next = renameChatThread(current, threadId, name);
      } catch {
        return { ok: false, error: "That thread could not be renamed." };
      }
      if (next === current) return { ok: true, changed: false };
      const check = serializeChat(next);
      if (!check.ok) return { ok: false, error: check.error.message };
      const writePath = entry.path;
      if (writePath === null) return { ok: false, error: "Couldn't save this chat." };
      entry.chat = next;
      const serialized = serializeChat(entry.chat);
      if (!serialized.ok) {
        if (entry.chat === next) entry.chat = current;
        return { ok: false, error: serialized.error.message };
      }
      try {
        const write = await libraryWrite(writePath, serialized.text);
        if (write?.conflict !== undefined) {
          if (entry.chat === next) entry.chat = current;
          return { ok: false, error: conflictMessage(write.conflict) };
        }
      } catch {
        if (entry.chat === next) entry.chat = current;
        return { ok: false, error: "Couldn't save this chat." };
      }
      const modified = await modifiedAt(writePath);
      if (modified !== null) entry.modified = modified;
      bump(entry);
      return { ok: true, changed: true };
    },
    options.trackWrite,
  ).then(
    (result) => result,
    () => ({ ok: false, error: "Couldn't save this chat." }),
  );
}

export async function removeThreadAtPath(
  path: string,
  threadId: string,
  options: ChatActionOptions = {},
): Promise<RemoveThreadResult> {
  const loaded = await loadForAction(path);
  if (typeof loaded === "string") return { ok: false, error: loaded };
  const entry = loaded;
  return enqueue(
    entry,
    async (): Promise<RemoveThreadResult> => {
      const current = entry.chat;
      if (threadId === current.threads[0]?.id) {
        return {
          ok: false,
          error: "The main thread can't be deleted. Promote another thread first.",
        };
      }
      let result: { chat: ChatFile; removed: ChatFile };
      try {
        result = removeChatThread(current, threadId);
      } catch {
        return { ok: false, error: "That thread could not be deleted." };
      }
      const removedSerialized = serializeChat(result.removed);
      if (!removedSerialized.ok) return { ok: false, error: removedSerialized.error.message };
      const nextCheck = serializeChat(result.chat);
      if (!nextCheck.ok) return { ok: false, error: nextCheck.error.message };
      const chatPath = entry.path;
      if (chatPath === null) return { ok: false, error: "Couldn't save this chat." };
      const dir = parentOf(chatPath);
      let taken: string[];
      try {
        const list = await libraryList(dir);
        taken = list
          .filter((item) => item.kind === "chat")
          .map((item) => titleFromFileName(item.name));
      } catch {
        return { ok: false, error: "That thread could not be deleted." };
      }
      const removedPath = edgeName(
        dir,
        uniqueName(taken, fileNameForTitle(result.removed.title)) + CHAT_FILE_SUFFIX,
      );
      try {
        const write = await libraryWrite(removedPath, removedSerialized.text);
        if (write?.conflict !== undefined) {
          return { ok: false, error: conflictMessage(write.conflict) };
        }
      } catch {
        return { ok: false, error: "Couldn't write the deleted thread." };
      }
      try {
        await libraryTrash(removedPath);
      } catch {
        return { ok: false, error: "Couldn't move the deleted thread to Trash." };
      }
      entry.chat = result.chat;
      const serialized = serializeChat(entry.chat);
      if (!serialized.ok) {
        if (entry.chat === result.chat) entry.chat = current;
        return { ok: false, error: serialized.error.message };
      }
      try {
        const write = await libraryWrite(chatPath, serialized.text);
        if (write?.conflict !== undefined) {
          if (entry.chat === result.chat) entry.chat = current;
          return { ok: false, error: conflictMessage(write.conflict) };
        }
      } catch {
        if (entry.chat === result.chat) entry.chat = current;
        return { ok: false, error: "Couldn't save this chat." };
      }
      const modified = await modifiedAt(chatPath);
      if (modified !== null) entry.modified = modified;
      bump(entry);
      return {
        ok: true,
        changed: true,
        removedPath,
        chat: result.chat,
        title: result.chat.title,
      };
    },
    options.trackWrite,
  ).then(
    (result) => result,
    () => ({ ok: false, error: "Couldn't save this chat." }),
  );
}
