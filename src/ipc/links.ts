import { invoke } from "@tauri-apps/api/core";
import { isDownloadError } from "../core/cloud";
import type { LinkedFolder, LinkMode } from "../core/links";
import type { Entry, FileFingerprint, ReadOptions, SyncRead, SyncWriteResult } from "./library";

const fingerprints = new Map<string, FileFingerprint>();

function linkKey(project: string, path: string): string {
  return `${project}\0${path}`;
}

function storeWrite(key: string, result: SyncWriteResult | void): SyncWriteResult {
  const value = result ?? {};
  if (value.conflict !== undefined) {
    fingerprints.delete(key);
  } else if (value.fingerprint !== undefined) {
    fingerprints.set(key, value.fingerprint);
  }
  return value;
}

export type { LinkedFolder, LinkMode };

/** The project's linked folders: names, modes and whether each folder exists. */
export function projectLinks(project: string): Promise<LinkedFolder[]> {
  return invoke<LinkedFolder[]>("project_links", { project });
}

/** The stored absolute path, only for the row menu's note. */
export function linkPath(project: string, name: string): Promise<string> {
  return invoke<string>("link_path", { project, name });
}

export function linkPickFolder(project: string): Promise<LinkedFolder | null> {
  return invoke<LinkedFolder | null>("link_pick_folder", { project });
}

export function linkRelink(project: string, name: string): Promise<LinkedFolder | null> {
  return invoke<LinkedFolder | null>("link_relink", { project, name });
}

export function linkUnlink(project: string, name: string): Promise<void> {
  return invoke<void>("link_unlink", { project, name });
}

export function linkSetMode(project: string, name: string, mode: LinkMode): Promise<void> {
  return invoke<void>("link_set_mode", { project, name, mode });
}

export function linkShowInFinder(project: string, name: string): Promise<void> {
  return invoke<void>("link_show_in_finder", { project, name });
}

export function linkList(project: string, path: string): Promise<Entry[]> {
  return invoke<Entry[]>("link_list", { project, path });
}

export async function linkRead(
  project: string,
  path: string,
  options?: ReadOptions,
): Promise<string> {
  const key = linkKey(project, path);
  const background = options?.download === false;
  try {
    const raw = await invoke<SyncRead | string>("link_read", {
      project,
      path,
      ...(options?.download === undefined ? {} : { download: options.download }),
    });
    if (typeof raw === "string") return raw;
    if (background) return raw.contents;
    fingerprints.set(key, raw.fingerprint);
    return raw.contents;
  } catch (error: unknown) {
    if (!background && !isDownloadError(error)) fingerprints.delete(key);
    throw error;
  }
}

/** Whether a linked file or folder isn't on this Mac yet (never downloads). */
export function linkCloud(project: string, path: string): Promise<boolean> {
  return invoke<boolean>("link_cloud", { project, path });
}

export function linkSize(project: string, path: string): Promise<number> {
  return invoke<number>("link_size", { project, path });
}

export async function linkReadBytes(
  project: string,
  path: string,
  maxBytes: number,
  options?: ReadOptions,
): Promise<ArrayBuffer> {
  if (options?.download === false) {
    return invoke<ArrayBuffer>("link_read_bytes", {
      project,
      path,
      maxBytes,
      download: false,
    });
  }
  const key = linkKey(project, path);
  try {
    const fingerprint = await invoke<FileFingerprint | null>("link_fingerprint", {
      project,
      path,
    });
    if (fingerprint !== null && fingerprint !== undefined) {
      fingerprints.set(key, fingerprint);
    }
  } catch {
    // Leave the map as it was; the next write writes or reports a conflict.
  }
  return invoke<ArrayBuffer>("link_read_bytes", { project, path, maxBytes });
}

export async function linkWrite(
  project: string,
  path: string,
  contents: string,
): Promise<SyncWriteResult | void> {
  const key = linkKey(project, path);
  const fingerprint = fingerprints.get(key);
  const raw = await invoke<SyncWriteResult | void>("link_write", {
    project,
    path,
    contents,
    ...(fingerprint === undefined ? {} : { fingerprint }),
  });
  return storeWrite(key, raw);
}

export async function linkPutBytes(
  project: string,
  path: string,
  base64: string,
): Promise<SyncWriteResult | void> {
  const key = linkKey(project, path);
  const fingerprint = fingerprints.get(key);
  const raw = await invoke<SyncWriteResult | void>("link_put_bytes", {
    project,
    path,
    base64,
    ...(fingerprint === undefined ? {} : { fingerprint }),
  });
  return storeWrite(key, raw);
}

export async function linkTrash(project: string, path: string): Promise<string> {
  const name = await invoke<string>("link_trash", { project, path });
  fingerprints.delete(linkKey(project, path));
  return name;
}
