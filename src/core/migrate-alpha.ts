/**
 * The first-launch alpha migration: loose root chats move into Chats/, and the
 * stage 12 desktop becomes desktop.json with top-level folders as pins. Pure;
 * every step checks before it acts so a crash halfway is safe to re-run.
 */

import { CHAT_FILE_SUFFIX, titleFromFileName, uniqueName } from "./chat-file";
import { CHATS_FOLDER, HOME_MIGRATION_COLUMNS } from "./config";
import { emptyDesktop } from "./desktop";
import type { DesktopFile, DesktopPin } from "./desktop";
import { firstFreeSlot, folderLayout } from "./layout";
import type { Layout } from "./layout";

export interface MigrationEntry {
  name: string;
  kind: string;
  /** The root-relative folder holding the entry; absent or "" means the root. */
  dir?: string;
}

interface MigrationPlan {
  createChats: boolean;
  moves: Array<{ from: string; to: string }>;
  desktop: DesktopFile;
}

function dirOf(entry: MigrationEntry): string {
  return entry.dir ?? "";
}

export function planMigration(
  rootEntries: readonly MigrationEntry[],
  layout: Layout,
): MigrationPlan {
  const root = rootEntries.filter((entry) => dirOf(entry) === "");
  const insideChats = rootEntries.filter(
    (entry) => dirOf(entry) === CHATS_FOLDER && entry.kind === "chat",
  );
  const hasChats = root.some((entry) => entry.kind === "folder" && entry.name === CHATS_FOLDER);

  const takenTitles = insideChats.map((entry) => titleFromFileName(entry.name));
  const moves: Array<{ from: string; to: string }> = [];
  for (const entry of root) {
    if (entry.kind !== "chat") continue;
    const title = uniqueName(takenTitles, titleFromFileName(entry.name));
    takenTitles.push(title);
    moves.push({
      from: entry.name,
      to: `${CHATS_FOLDER}/${title}${CHAT_FILE_SUFFIX}`,
    });
  }

  const rootLayout = folderLayout(layout, "");
  const saved = rootLayout.positions;
  const folders = root
    .filter((entry) => entry.kind === "folder" && entry.name !== CHATS_FOLDER)
    .map((entry) => entry.name)
    .sort((left, right) => left.localeCompare(right));
  folders.push(CHATS_FOLDER);

  const taken: Array<[number, number]> = [];
  for (const name of folders) {
    const position = saved[name];
    if (position) taken.push([position[0], position[1]]);
  }

  const pins: DesktopPin[] = [];
  for (const name of folders) {
    const position = saved[name];
    const slot = position
      ? ([position[0], position[1]] as [number, number])
      : firstFreeSlot(taken, HOME_MIGRATION_COLUMNS);
    if (!position) taken.push(slot);
    pins.push({ path: name, x: slot[0], y: slot[1] });
  }

  const desktop = emptyDesktop();
  desktop.pins = pins;
  desktop.boxes = (rootLayout.boxes ?? []).map((box) => ({ ...box }));
  if (rootLayout.viewport) desktop.viewport = { ...rootLayout.viewport };

  return { createChats: !hasChats, moves, desktop };
}
