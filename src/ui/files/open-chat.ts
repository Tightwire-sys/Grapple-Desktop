/**
 * The one door for opening a chat or starting one. The tree, Home, New tab
 * pages and the tab menu all come through these two functions.
 */

import type { ChatFile } from "../../core/chat-file";
import type { PendingFile } from "../../core/attachments";
import type { EffortLevel } from "../../core/effort";
import type { LoadedImage } from "../../core/types";

export interface TabOpener {
  /** Open a saved chat; `newTab` keeps the active tab. */
  openChat: (path: string, newTab: boolean, thread?: string) => void;
  /** Open a non-chat file in a workspace tab's right pane. */
  openFile: (path: string, fromHome: boolean) => void;
  /** Start an unsaved chat in `dir`, in a new tab, optionally sending prompt, images and files. */
  newChat: (
    dir: string,
    prompt?: string,
    images?: LoadedImage[],
    files?: PendingFile[],
    tools?: ChatFile["tools"],
    effort?: EffortLevel | null,
    research?: boolean,
  ) => void;
}

export function openChatPath(
  opener: TabOpener,
  path: string,
  newTab: boolean,
  thread?: string,
): void {
  opener.openChat(path, newTab, thread);
}

export function newChatIn(
  opener: TabOpener,
  dir: string,
  prompt?: string,
  images?: LoadedImage[],
  files?: PendingFile[],
  tools?: ChatFile["tools"],
  effort?: EffortLevel | null,
  research?: boolean,
): void {
  if (
    prompt === undefined &&
    images === undefined &&
    files === undefined &&
    tools === undefined &&
    effort === undefined &&
    research === undefined
  ) {
    opener.newChat(dir);
  } else {
    opener.newChat(
      dir,
      prompt,
      images,
      files,
      tools,
      effort,
      research,
    );
  }
}
