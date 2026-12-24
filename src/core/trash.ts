import { titleFromFileName } from "./chat-file";

/** A drop-target sentinel for the dock Trash; never a real library path. */
export const TRASH_DROP = "::trash";

const DAY = 24 * 60 * 60 * 1000;
const MONTH_DAY = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });

/** A chat shows its title; every other kind shows the file name. */
export function trashDisplayName(name: string, kind: string): string {
  return kind === "chat" ? titleFromFileName(name) : name;
}

/** The original folder, `Grapple` for the root, or `Unknown` without an entry. */
export function trashFrom(originalPath: string | null): string {
  if (originalPath === null) return "Unknown";
  const index = originalPath.lastIndexOf("/");
  if (index === -1) return "Grapple";
  return originalPath.slice(0, index);
}

export function trashDeleted(trashedAt: number): string {
  return MONTH_DAY.format(trashedAt);
}

/** "30 days", "1 day" or "today", counted from the retention period. */
export function trashGoesIn(trashedAt: number, nowMs: number, retentionDays: number): string {
  const remaining = Math.ceil((trashedAt + retentionDays * DAY - nowMs) / DAY);
  if (remaining <= 0) return "today";
  return `${remaining} ${remaining === 1 ? "day" : "days"}`;
}
