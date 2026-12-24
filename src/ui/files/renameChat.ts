import { parseChat, serializeChat } from "../../core/chat-file";
import { libraryRead, libraryRename, libraryWrite } from "../../ipc/library";

type RenameResult = { ok: true } | { ok: false; message: string };

/**
 * Renames a chat: the title inside the file first, then the file name. Both the
 * Files tile and the workspace tree go through here, so a new rule lands once.
 */
export async function renameChat(
  path: string,
  nextPath: string,
  title: string,
): Promise<RenameResult> {
  const parsed = parseChat(await libraryRead(path));
  if (!parsed.ok) return { ok: false, message: parsed.error.message };
  const serialized = serializeChat({ ...parsed.chat, title });
  if (!serialized.ok) return { ok: false, message: serialized.error.message };
  const write = await libraryWrite(path, serialized.text);
  if (write?.conflict !== undefined) {
    const name = write.conflict.endsWith(".grapple.json")
      ? write.conflict.slice(0, -".grapple.json".length)
      : write.conflict;
    return {
      ok: false,
      message: `This chat changed on another device. Your version is saved as “${name}”.`,
    };
  }
  if (nextPath !== path) await libraryRename(path, nextPath);
  return { ok: true };
}
