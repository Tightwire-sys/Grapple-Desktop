/** Shared wording and error checks for files that aren't on this Mac yet. */

export const CLOUD_LABEL = "In iCloud, not on this Mac";
export const CLOUD_BUSY_LABEL = "Downloading from iCloud";
export const CLOUD_SLOW_TEXT =
  "This is taking a while. You can keep working in other chats and files.";
export const CLOUD_ABOUT_SEND_ERROR =
  "Couldn’t download this folder’s about.md from iCloud. Nothing was sent.";
export const CLOUD_MEMORY_SEND_ERROR =
  "Couldn’t download your memory from iCloud. Nothing was sent.";
export const TOOL_NOT_DOWNLOADED_REASON =
  "This file is in iCloud and hasn't finished downloading.";
export const TOOL_NOT_DOWNLOADED_HINT =
  "Try again in a moment, or ask the person to check their internet connection.";

export function cloudFailureText(what: "file" | "chat"): string {
  return `Couldn’t download this ${what} from iCloud. Check your internet connection.`;
}

export function isDownloadErrorKind(kind: unknown): boolean {
  return kind === "not_downloaded" || kind === "download_failed";
}

export function isDownloadError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  if (!("kind" in error)) return false;
  return isDownloadErrorKind((error as { kind?: unknown }).kind);
}
