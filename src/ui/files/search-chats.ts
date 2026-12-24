import { titleFromFileName } from "../../core/chat-file";
import type { ChatFile } from "../../core/chat-file";
import {
  buildSearchChat,
  titleOnlySearchChat,
} from "../../core/chat-search";
import type { SearchChat, SearchChatMeta } from "../../core/chat-search";
import { baseName, edgeName } from "../../core/paths";
import { libraryList } from "../../ipc/library";
import { getCachedChat } from "./chat-facts";

export type SearchScanResult =
  | { status: "ok"; chat: SearchChat }
  | { status: "cloud"; chat: SearchChat }
  | { status: "unreadable"; chat: null };

interface IndexedChat {
  title: string;
  foldedTitle: string;
  mainThreadId: string;
  messages: SearchChat["messages"];
}

const foldedByChat = new WeakMap<ChatFile, IndexedChat>();

/** Folded text is kept beside the cached chat object, so typing never folds it again. */
function indexChat(chat: ChatFile, meta: SearchChatMeta): SearchChat {
  let cached = foldedByChat.get(chat);
  if (cached === undefined) {
    const built = buildSearchChat(chat, meta);
    cached = {
      title: built.title,
      foldedTitle: built.foldedTitle,
      mainThreadId: built.mainThreadId,
      messages: built.messages,
    };
    foldedByChat.set(chat, cached);
  }
  return {
    path: meta.path,
    id: chat.id,
    folder: meta.folder,
    updatedAt: meta.updatedAt,
    ...cached,
  };
}

interface ChatEntry {
  path: string;
  folder: string;
  modified: number;
  cloud: boolean;
}

async function collectChats(dir: string, out: ChatEntry[]): Promise<void> {
  let entries;
  try {
    entries = await libraryList(dir);
  } catch {
    return;
  }
  await Promise.all(
    entries.map(async (entry) => {
      const path = edgeName(dir, entry.name);
      if (entry.kind === "folder") {
        if (entry.name.startsWith(".")) return;
        await collectChats(path, out);
        return;
      }
      if (entry.kind !== "chat") return;
      out.push({
        path,
        folder: dir,
        modified: entry.modified,
        cloud: entry.cloud === true,
      });
    }),
  );
}

/** Walks the library on every panel open; unchanged chats come straight from the shared cache. */
export async function scanChats(
  onChat: (result: SearchScanResult) => void,
  cancelled: () => boolean,
): Promise<void> {
  const entries: ChatEntry[] = [];
  await collectChats("", entries);
  if (cancelled()) return;
  await Promise.all(
    entries.map(async (entry) => {
      if (cancelled()) return;
      const meta: SearchChatMeta = {
        path: entry.path,
        folder: entry.folder,
        updatedAt: entry.modified,
      };
      if (entry.cloud) {
        onChat({
          status: "cloud",
          chat: titleOnlySearchChat(titleFromFileName(baseName(entry.path)), meta),
        });
        return;
      }
      const cached = await getCachedChat(entry.path, entry.modified, false);
      if (cancelled()) return;
      if (cached.cloud) {
        onChat({
          status: "cloud",
          chat: titleOnlySearchChat(titleFromFileName(baseName(entry.path)), meta),
        });
        return;
      }
      if (cached.unreadable || cached.chat === null) {
        onChat({ status: "unreadable", chat: null });
        return;
      }
      onChat({ status: "ok", chat: indexChat(cached.chat, meta) });
    }),
  );
}
