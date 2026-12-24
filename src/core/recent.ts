import { titleFromFileName } from "./chat-file";
import { inside } from "./desktop";
import { parentOf } from "./paths";

export interface RecentItem {
  path: string;
  title: string;
  folder: string;
  lastActivity: number;
  cents: number | null;
  /** True for a sync conflict copy; its note replaces the time. */
  conflictCopy?: boolean;
  /** The original chat path when this is a conflict copy. */
  conflictOriginalPath?: string;
}

const RECENT_MAX = 30;

export function buildRecent(chats: readonly RecentItem[]): RecentItem[] {
  return [...chats].sort((left, right) => right.lastActivity - left.lastActivity).slice(0, RECENT_MAX);
}

export function touchRecent(list: readonly RecentItem[], item: RecentItem): RecentItem[] {
  return [item, ...list.filter((entry) => entry.path !== item.path)].slice(0, RECENT_MAX);
}

export function renameRecent(
  list: readonly RecentItem[],
  from: string,
  to: string,
): RecentItem[] {
  if (from === to || from.length === 0) return [...list];
  return list.map((item) => {
    if (!inside(item.path, from)) return item;
    const path = `${to}${item.path.slice(from.length)}`;
    const title =
      item.path === from ? titleFromFileName(path.slice(path.lastIndexOf("/") + 1)) : item.title;
    return { ...item, path, title, folder: parentOf(path) };
  });
}

export function removeRecent(list: readonly RecentItem[], path: string): RecentItem[] {
  if (path.length === 0) return [...list];
  return list.filter((item) => !inside(item.path, path));
}

/** The folder tag shown on a recent row when it lives outside the active folder. */
export function recentTag(item: RecentItem, activeFolder: string | null): string | null {
  if (activeFolder !== null) {
    const insideActive =
      item.folder === activeFolder ||
      (activeFolder.length > 0 && item.folder.startsWith(`${activeFolder}/`));
    if (insideActive) return null;
  }
  return item.folder.length === 0 ? "~" : `~/${item.folder}`;
}
