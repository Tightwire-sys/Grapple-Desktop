import { uniqueName } from "./chat-file";

export interface ChatMovePlan {
  kind: "new" | "migrate";
  /** The top-level folder the chat will live in. */
  folder: string;
  /** The old filesDir for a stage 43 chat. */
  filesDir?: string;
  filesDirName?: string;
}

const FORBIDDEN_IN_NAME = /[/\\:*?"<>|]/g;
const CONTROL_IN_NAME = /[\u0000-\u001f\u007f]/g;

/** A short folder name from the chat title: 5 words, at most 40 characters, on a word boundary. */
export function folderNameForChat(title: string): string {
  const cleaned = title.replace(FORBIDDEN_IN_NAME, "").replace(CONTROL_IN_NAME, "").trim();
  const words = cleaned.split(/\s+/).filter((word) => word.length > 0);
  if (words.length === 0) return "Chat";
  let name = words.slice(0, 5).join(" ");
  if (name.length > 40) {
    let cut = name.slice(0, 40);
    if (name[40] !== " " && name[40] !== undefined) {
      const space = cut.lastIndexOf(" ");
      if (space > 0) cut = cut.slice(0, space);
    }
    name = cut;
  }
  name = name.replace(/^\.+/, "").trim();
  return name.length > 0 ? name : "Chat";
}

export function moveFolderName(topNames: readonly string[], title: string): string {
  return uniqueName(topNames, folderNameForChat(title));
}

export function legacyFolderName(topNames: readonly string[], filesDir: string): string {
  const parts = filesDir.split("/").filter((part) => part.length > 0);
  const name = parts[parts.length - 1] ?? filesDir;
  return uniqueName(topNames, name || "Chat");
}

export function chatMoveNotice(plan: ChatMovePlan, file: string): string {
  if (plan.kind === "migrate") {
    return `Grapple will move this chat and its folder "${plan.filesDirName ?? plan.folder}" to the top of your library, and save ${file} there.`;
  }
  return `Grapple will make this folder in your library, move this chat into it, and save ${file} there. Files this chat makes from now on go in this folder too.`;
}
