import { invoke } from "@tauri-apps/api/core";
import { isDownloadError } from "../core/cloud";
import type { ImportNode } from "../core/import";
import {
  mergeDesktopText,
  mergeLayoutText,
  mergeSettingsText,
} from "../core/sync";
import type { FileFingerprint } from "../core/sync";

export type { FileFingerprint };

export type EntryKind = "folder" | "chat" | "about" | "other";

export interface Entry {
  name: string;
  kind: EntryKind;
  modified: number;
  cloud?: boolean;
}

export interface ReadOptions {
  download?: boolean;
}

export interface TrashItem {
  trashName: string;
  name: string;
  kind: EntryKind;
  originalPath: string | null;
  trashedAt: number;
}

export interface SyncRead {
  contents: string;
  fingerprint: FileFingerprint;
}

export interface SyncWriteResult {
  fingerprint?: FileFingerprint;
  conflict?: string;
  stale?: boolean;
  contents?: string;
}

export interface PollResult {
  path: string;
  changed: boolean;
  missing: boolean;
  fingerprint?: FileFingerprint;
}

const LAYOUT_KEY = ".grapple/layout.json";
const DESKTOP_KEY = ".grapple/desktop.json";
const SETTINGS_KEY = ".grapple/settings.json";
const MEMORY_KEY = ".grapple/memory.md";

const fingerprints = new Map<string, FileFingerprint>();
const bases = new Map<string, string>();

function noteKey(slug: string): string {
  return `.grapple/notes/${slug}.md`;
}

function storeRead(key: string, raw: SyncRead | string, rememberBase = false): string {
  if (typeof raw === "string") return raw;
  fingerprints.set(key, raw.fingerprint);
  if (rememberBase) bases.set(key, raw.contents);
  return raw.contents;
}

function storeWrite(key: string, result: SyncWriteResult | void): SyncWriteResult {
  const value = result ?? {};
  if (value.conflict !== undefined) {
    fingerprints.delete(key);
    return value;
  }
  if (value.fingerprint !== undefined) fingerprints.set(key, value.fingerprint);
  else fingerprints.delete(key);
  return value;
}

function moveMapPath(from: string, to: string): void {
  for (const [key, value] of [...fingerprints]) {
    if (key === from) {
      fingerprints.delete(key);
      fingerprints.set(to, value);
    } else if (key.startsWith(`${from}/`)) {
      fingerprints.delete(key);
      fingerprints.set(`${to}${key.slice(from.length)}`, value);
    }
  }
  for (const [key, value] of [...bases]) {
    if (key === from) {
      bases.delete(key);
      bases.set(to, value);
    } else if (key.startsWith(`${from}/`)) {
      bases.delete(key);
      bases.set(`${to}${key.slice(from.length)}`, value);
    }
  }
}

function forgetMapPath(path: string): void {
  for (const key of [...fingerprints.keys()]) {
    if (key === path || key.startsWith(`${path}/`)) fingerprints.delete(key);
  }
  for (const key of [...bases.keys()]) {
    if (key === path || key.startsWith(`${path}/`)) bases.delete(key);
  }
}

/** The absolute library root, for display only. Paths elsewhere are relative to it. */
export function libraryRoot(): Promise<string> {
  return invoke<string>("library_root");
}

export function libraryList(dir: string): Promise<Entry[]> {
  return invoke<Entry[]>("library_list", { dir });
}

const EMPTY_FINGERPRINT: FileFingerprint = { size: 0, modifiedMs: 0, sha256: "" };

export async function libraryRead(path: string, options?: ReadOptions): Promise<string> {
  const background = options?.download === false;
  try {
    const raw = await invoke<SyncRead | string>("library_read", {
      path,
      ...(options?.download === undefined ? {} : { download: options.download }),
    });
    if (background) return typeof raw === "string" ? raw : raw.contents;
    return storeRead(path, raw);
  } catch (error: unknown) {
    if (!background && !isDownloadError(error)) {
      fingerprints.set(path, EMPTY_FINGERPRINT);
    }
    throw error;
  }
}

/** Reads a file for a reload without changing the fingerprint used by the next save. */
export async function libraryReadForReload(
  path: string,
): Promise<{ contents: string; fingerprint: FileFingerprint | null }> {
  try {
    const raw = await invoke<SyncRead | string>("library_read", { path });
    if (typeof raw === "string") return { contents: raw, fingerprint: null };
    return { contents: raw.contents, fingerprint: raw.fingerprint };
  } catch (error: unknown) {
    if (!isDownloadError(error)) fingerprints.set(path, EMPTY_FINGERPRINT);
    throw error;
  }
}

/** Makes a reloaded file's fingerprint current once its contents are kept. */
export function libraryRememberFingerprint(
  path: string,
  fingerprint: FileFingerprint | null,
): void {
  if (fingerprint === null) fingerprints.delete(path);
  else fingerprints.set(path, fingerprint);
}

/** Whether the file or folder isn't on this Mac yet (metadata only, never downloads). */
export function libraryCloud(path: string): Promise<boolean> {
  return invoke<boolean>("library_cloud", { path });
}

/** The file's size in bytes, checked before reading so large files stay unread. */
export function librarySize(path: string): Promise<number> {
  return invoke<number>("library_size", { path });
}

export async function libraryWrite(
  path: string,
  contents: string,
): Promise<SyncWriteResult | void> {
  const fingerprint = fingerprints.get(path);
  const raw = await invoke<SyncWriteResult | void>("library_write", {
    path,
    contents,
    ...(fingerprint === undefined ? {} : { fingerprint }),
  });
  return storeWrite(path, raw);
}

export async function libraryPutBytes(
  path: string,
  base64: string,
): Promise<SyncWriteResult | void> {
  const fingerprint = fingerprints.get(path);
  const raw = await invoke<SyncWriteResult | void>("library_put_bytes", {
    path,
    base64,
    ...(fingerprint === undefined ? {} : { fingerprint }),
  });
  return storeWrite(path, raw);
}

/** Lists the dropped roots' names, sizes and kinds; Rust checks them against the latest native drop. */
export function libraryImportScan(roots: string[]): Promise<ImportNode[]> {
  return invoke<ImportNode[]>("library_import_scan", { roots });
}

/** Copies one dropped file into the library without replacing anything. */
export function libraryImportCopy(source: string, dest: string): Promise<void> {
  return invoke<void>("library_import_copy", { source, dest });
}

/** Raw bytes for documents and images, returned as an ArrayBuffer. */
export async function libraryReadBytes(
  path: string,
  maxBytes: number,
  options?: ReadOptions,
): Promise<ArrayBuffer> {
  if (options?.download === false) {
    return invoke<ArrayBuffer>("library_read_bytes", {
      path,
      maxBytes,
      download: false,
    });
  }
  try {
    const fingerprint = await invoke<FileFingerprint | null>("library_fingerprint", {
      path,
    });
    if (fingerprint !== null && fingerprint !== undefined) {
      fingerprints.set(path, fingerprint);
    }
  } catch {
    // A missing fingerprint is the same as an unread file; the next write writes it.
  }
  return invoke<ArrayBuffer>("library_read_bytes", { path, maxBytes });
}

/** Tool file writes: the Rust command allows only text extensions, never a chat. */
export async function toolWrite(path: string, contents: string): Promise<SyncWriteResult | void> {
  const fingerprint = fingerprints.get(path);
  const raw = await invoke<SyncWriteResult | void>("tool_write", {
    path,
    contents,
    ...(fingerprint === undefined ? {} : { fingerprint }),
  });
  return storeWrite(path, raw);
}

export function libraryCreateFolder(path: string): Promise<void> {
  return invoke<void>("library_create_folder", { path });
}

export async function libraryRename(from: string, to: string): Promise<void> {
  await invoke<void>("library_rename", { from, to });
  moveMapPath(from, to);
}

export async function libraryTrash(path: string): Promise<string> {
  const name = await invoke<string>("library_trash", { path });
  forgetMapPath(path);
  return name;
}

export function libraryUntrash(trashName: string, toPath: string): Promise<void> {
  return invoke<void>("library_untrash", { trashName, toPath });
}

export function libraryTrashList(): Promise<TrashItem[]> {
  return invoke<TrashItem[]>("library_trash_list");
}

export function libraryTrashRestore(trashName: string): Promise<string> {
  return invoke<string>("library_trash_restore", { trashName });
}

export function libraryTrashDelete(trashName: string): Promise<void> {
  return invoke<void>("library_trash_delete", { trashName });
}

export function libraryTrashEmpty(): Promise<void> {
  return invoke<void>("library_trash_empty");
}

export function libraryTrashPurge(maxAgeDays: number): Promise<number> {
  return invoke<number>("library_trash_purge", { maxAgeDays });
}

export function undoPut(id: string, text: string): Promise<void> {
  return invoke<void>("undo_put", { id, text });
}

export function undoGet(id: string): Promise<string> {
  return invoke<string>("undo_get", { id });
}

async function readStartupFile(command: string, key: string): Promise<string> {
  try {
    const raw = await invoke<SyncRead | string>(command);
    return storeRead(key, raw, true);
  } catch (error: unknown) {
    if (!fingerprints.has(key)) fingerprints.set(key, EMPTY_FINGERPRINT);
    throw error;
  }
}

export async function libraryLayoutRead(): Promise<string> {
  return readStartupFile("library_layout_read", LAYOUT_KEY);
}

async function writeMergeable(
  command: string,
  key: string,
  merge: (base: string, ours: string, disk: string) => string,
  contents: string,
): Promise<SyncWriteResult | void> {
  let ours = contents;
  let fingerprint = fingerprints.get(key);
  let last: SyncWriteResult | void = undefined;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    last = await invoke<SyncWriteResult | void>(command, {
      contents: ours,
      ...(fingerprint === undefined ? {} : { fingerprint }),
    });
    if (last?.stale === true && last.contents !== undefined && last.fingerprint !== undefined) {
      ours = merge(bases.get(key) ?? "", ours, last.contents);
      fingerprint = last.fingerprint;
      continue;
    }
    if (last !== undefined && last.conflict === undefined && last.fingerprint !== undefined) {
      fingerprints.set(key, last.fingerprint);
      bases.set(key, ours);
    }
    return last;
  }
  return last;
}

const mergeChains = new Map<string, Promise<unknown>>();

function inOrder<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = mergeChains.get(key) ?? Promise.resolve();
  const run = previous.then(task, task);
  mergeChains.set(
    key,
    run.then(
      () => {},
      () => {},
    ),
  );
  return run;
}

export function libraryLayoutWrite(contents: string): Promise<SyncWriteResult | void> {
  return inOrder("layout", () =>
    writeMergeable("library_layout_write", LAYOUT_KEY, mergeLayoutText, contents),
  );
}

export async function libraryDesktopRead(): Promise<string> {
  return readStartupFile("library_desktop_read", DESKTOP_KEY);
}

export function libraryDesktopWrite(contents: string): Promise<SyncWriteResult | void> {
  return inOrder("desktop", () =>
    writeMergeable("library_desktop_write", DESKTOP_KEY, mergeDesktopText, contents),
  );
}

export function profilesRead(): Promise<string> {
  return invoke<string>("profiles_read");
}

export function profilesWrite(contents: string): Promise<void> {
  return invoke<void>("profiles_write", { contents });
}

export function profilePickFolder(suggested: string): Promise<string | null> {
  return invoke<string | null>("profile_pick_folder", { suggested });
}

export function draftsRead(profile: string): Promise<string> {
  return invoke<string>("drafts_read", { profile });
}

export function draftsWrite(profile: string, contents: string): Promise<void> {
  return invoke<void>("drafts_write", { profile, contents });
}

export async function settingsRead(): Promise<string> {
  return readStartupFile("settings_read", SETTINGS_KEY);
}

export function settingsWrite(contents: string): Promise<SyncWriteResult | void> {
  return inOrder("settings", () =>
    writeMergeable("settings_write", SETTINGS_KEY, mergeSettingsText, contents),
  );
}

export async function memoryRead(): Promise<string> {
  const raw = await invoke<SyncRead | string>("memory_read");
  return storeRead(MEMORY_KEY, raw);
}

export async function memoryWrite(contents: string): Promise<SyncWriteResult | void> {
  const fingerprint = fingerprints.get(MEMORY_KEY);
  const raw = await invoke<SyncWriteResult | void>("memory_write", {
    contents,
    ...(fingerprint === undefined ? {} : { fingerprint }),
  });
  return storeWrite(MEMORY_KEY, raw);
}

interface NoteEntry {
  slug: string;
  text: string;
}

export function notesList(): Promise<NoteEntry[]> {
  return invoke<NoteEntry[]>("notes_list");
}

export async function notesRead(slug: string): Promise<string> {
  const raw = await invoke<SyncRead | string>("notes_read", { slug });
  return storeRead(noteKey(slug), raw);
}

export async function notesWrite(
  slug: string,
  contents: string,
): Promise<SyncWriteResult | void> {
  const key = noteKey(slug);
  const fingerprint = fingerprints.get(key);
  const raw = await invoke<SyncWriteResult | void>("notes_write", {
    slug,
    contents,
    ...(fingerprint === undefined ? {} : { fingerprint }),
  });
  return storeWrite(key, raw);
}

export function notesTrash(slug: string): Promise<string> {
  return invoke<string>("notes_trash", { slug });
}

/** Checks open paths for outside changes; metadata first, hashing only on a difference. */
export async function libraryPoll(paths: string[]): Promise<PollResult[]> {
  const items = paths.flatMap((path) => {
    const fingerprint = fingerprints.get(path);
    return fingerprint === undefined ? [] : [{ path, fingerprint }];
  });
  if (items.length === 0) return [];
  return invoke<PollResult[]>("library_poll", { items });
}
