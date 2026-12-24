/**
 * Every rename, move, trash, folder creation and pin write goes through here,
 * so tabs, desktop pins, folder colours and the one library revision always
 * change together. Pins are only data: they never move a file.
 */

import {
  ABOUT_FILE,
  CHAT_FILE_SUFFIX,
  titleFromFileName,
} from "../../core/chat-file";
import {
  parseDesktop,
  removePinsInside,
  renamePins,
  serializeDesktop,
} from "../../core/desktop";
import {
  moveFolderColor,
  parseLayout,
  serializeLayout,
} from "../../core/layout";
import {
  libraryCreateFolder,
  libraryDesktopRead,
  libraryDesktopWrite,
  libraryLayoutRead,
  libraryLayoutWrite,
  libraryList,
  libraryRename,
  libraryTrash,
  libraryUntrash,
  libraryWrite,
} from "../../ipc/library";
import type { Entry } from "../../ipc/library";
import {
  baseName,
  edgeName,
  folderLabel,
} from "../../core/paths";
import { renameChat } from "./renameChat";
import {
  forgetStoredChatPath,
  getChatEntry,
  moveStoredChatPath,
  moveStoredChatPrefix,
  updateMadePathsInStoredChats,
  writeStoredChatTitle,
} from "./chat-store";

export interface TrashCloser {
  closedTabIds: string[];
  refused: string | null;
}

export interface LibraryOpsContext {
  bumpLibrary: () => void;
  renameTabs: (from: string, to: string) => void;
  renameRecent?: (from: string, to: string) => void;
  removeRecent?: (path: string) => void;
  closeTabsForTrash: (paths: string[]) => TrashCloser;
  waitForWrites: (tabIds: string[]) => Promise<void>;
  /** True when any of `paths` holds a tab whose reply is still streaming. */
  hasStreamingChat?: (paths: string[]) => boolean;
}

interface TrashOutcome {
  moved: Array<{ path: string; trashName: string }>;
  refused: string | null;
  error: string | null;
}

type RenameOutcome = { ok: true } | { ok: false; message: string };

interface MoveOutcome {
  moved: Array<{ from: string; to: string }>;
  refused: string | null;
  notice: string | null;
  error: string | null;
}

/**
 * Moves paths into a folder one by one through moveEntry. A name already in
 * the folder stops the move with a notice; items already moved stay moved.
 */
export async function moveEntries(
  paths: string[],
  folder: string,
  ctx: LibraryOpsContext,
): Promise<MoveOutcome> {
  const moved: Array<{ from: string; to: string }> = [];
  if (paths.length === 0) return { moved, refused: null, notice: null, error: null };
  if (ctx.hasStreamingChat?.(paths)) {
    return {
      moved,
      refused: "Wait for the reply to finish before moving this chat.",
      notice: null,
      error: null,
    };
  }
  let folderEntries: Entry[];
  try {
    folderEntries = await libraryList(folder);
  } catch {
    folderEntries = [];
  }
  for (const source of paths) {
    if (source === folder || folder.startsWith(`${source}/`)) continue;
    const name = baseName(source);
    if (folderEntries.some((entry) => entry.name === name)) {
      const label = source.endsWith(CHAT_FILE_SUFFIX) ? titleFromFileName(name) : name;
      return {
        moved,
        refused: null,
        notice: `There's already an item named "${label}" in ${folderLabel(folder)}.`,
        error: null,
      };
    }
    const to = edgeName(folder, name);
    try {
      await moveEntry(source, to, ctx);
      moved.push({ from: source, to });
      folderEntries.push({ name, kind: "other", modified: 0 });
    } catch (error: unknown) {
      return {
        moved,
        refused: null,
        notice: null,
        error: error instanceof Error ? error.message : "That item could not be moved.",
      };
    }
  }
  return { moved, refused: null, notice: null, error: null };
}

async function updatePinsForRename(from: string, to: string): Promise<void> {
  let text = "";
  try {
    text = await libraryDesktopRead();
  } catch {
    return;
  }
  if (!text) return;
  const desktop = parseDesktop(text);
  const next = renamePins(desktop, from, to);
  if (next !== desktop) {
    await libraryDesktopWrite(serializeDesktop(next)).catch(() => {});
  }
}

async function updatePinsForTrash(path: string): Promise<void> {
  let text = "";
  try {
    text = await libraryDesktopRead();
  } catch {
    return;
  }
  if (!text) return;
  const desktop = parseDesktop(text);
  const next = removePinsInside(desktop, path);
  if (next !== desktop) {
    await libraryDesktopWrite(serializeDesktop(next)).catch(() => {});
  }
}

async function updateColorsForRename(from: string, to: string): Promise<void> {
  let text = "";
  try {
    text = await libraryLayoutRead();
  } catch {
    return;
  }
  if (!text) return;
  const layout = parseLayout(text);
  const next = moveFolderColor(layout, from, to);
  if (next !== layout) {
    await libraryLayoutWrite(serializeLayout(next)).catch(() => {});
  }
}

/** Renames a chat's title and file, carrying tabs, pins and colours along. */
export async function renameChatEntry(
  from: string,
  to: string,
  title: string,
  ctx: LibraryOpsContext,
): Promise<RenameOutcome> {
  const entry = getChatEntry(from);
  let renamed: RenameOutcome;
  if (entry && entry.loaded) {
    const result = await writeStoredChatTitle(entry, title);
    if (!result.ok) {
      return { ok: false, message: result.message ?? "That name could not be saved." };
    }
    if (to !== from) {
      await libraryRename(from, to);
      moveStoredChatPath(from, to);
    }
    renamed = { ok: true };
  } else {
    renamed = await renameChat(from, to, title);
    if (renamed.ok) moveStoredChatPath(from, to, title);
  }
  if (!renamed.ok) return renamed;
  if (to !== from) {
    ctx.renameTabs(from, to);
    ctx.renameRecent?.(from, to);
    await updatePinsForRename(from, to);
    await updateColorsForRename(from, to);
  }
  ctx.bumpLibrary();
  return { ok: true };
}

/** The one-time migration moves a loose chat into Chats through the same door. */
export async function migrationRename(from: string, to: string): Promise<void> {
  await libraryRename(from, to);
}

/** Renames or moves a folder or note; tabs, pins and colours follow it. */
export async function moveEntry(from: string, to: string, ctx: LibraryOpsContext): Promise<void> {
  if (from === to) return;
  await libraryRename(from, to);
  moveStoredChatPrefix(from, to);
  await updateMadePathsInStoredChats(from, to);
  ctx.renameTabs(from, to);
  ctx.renameRecent?.(from, to);
  await updatePinsForRename(from, to);
  await updateColorsForRename(from, to);
  ctx.bumpLibrary();
}

/** Creates a folder (with its about.md) in the library and bumps the revision. */
export async function createFolderEntry(path: string, ctx: LibraryOpsContext): Promise<void> {
  await libraryCreateFolder(path);
  await libraryWrite(`${path}/${ABOUT_FILE}`, "").catch(() => {});
  ctx.bumpLibrary();
}

/** Trashes paths: refuses a streaming open chat, closes idle tabs, waits for saves, removes pins. */
export async function trashEntries(
  paths: string[],
  ctx: LibraryOpsContext,
): Promise<TrashOutcome> {
  if (paths.length === 0) return { moved: [], refused: null, error: null };
  const closer = ctx.closeTabsForTrash(paths);
  if (closer.refused !== null) {
    return { moved: [], refused: closer.refused, error: null };
  }
  await ctx.waitForWrites(closer.closedTabIds);
  const moved: Array<{ path: string; trashName: string }> = [];
  let error: string | null = null;
  for (const path of paths) {
    try {
      const trashName = await libraryTrash(path);
      forgetStoredChatPath(path);
      ctx.removeRecent?.(path);
      await updatePinsForTrash(path);
      moved.push({ path, trashName });
    } catch (caught: unknown) {
      error = caught instanceof Error ? caught.message : "That item could not be moved to Trash.";
    }
  }
  if (moved.length > 0) ctx.bumpLibrary();
  return { moved, refused: null, error };
}

function opError(error: unknown, fallback: string): string {
  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof (error as { message?: unknown }).message === "string"
  ) {
    return (error as { message: string }).message;
  }
  return error instanceof Error && error.message.length > 0 ? error.message : fallback;
}

/** Replaces the original with a conflict copy, moving the original to Trash. */
export async function keepConflictVersion(
  originalPath: string,
  copyPath: string,
  ctx: LibraryOpsContext,
): Promise<RenameOutcome> {
  if (originalPath === copyPath) return { ok: false, message: "That copy cannot replace itself." };
  let trashed: string;
  try {
    trashed = await libraryTrash(originalPath);
  } catch (error: unknown) {
    return { ok: false, message: opError(error, "The original could not be moved to Trash.") };
  }
  try {
    await libraryRename(copyPath, originalPath);
  } catch (error: unknown) {
    await libraryUntrash(trashed, originalPath).catch(() => {});
    return { ok: false, message: opError(error, "That copy could not replace the original.") };
  }
  forgetStoredChatPath(copyPath);
  ctx.removeRecent?.(copyPath);
  ctx.bumpLibrary();
  return { ok: true };
}

/** Deletes a conflict copy by moving it to Trash. */
export async function deleteConflictCopy(
  copyPath: string,
  ctx: LibraryOpsContext,
): Promise<RenameOutcome> {
  try {
    await libraryTrash(copyPath);
    forgetStoredChatPath(copyPath);
    ctx.removeRecent?.(copyPath);
    ctx.bumpLibrary();
    return { ok: true };
  } catch (error: unknown) {
    return { ok: false, message: opError(error, "That copy could not be moved to Trash.") };
  }
}
