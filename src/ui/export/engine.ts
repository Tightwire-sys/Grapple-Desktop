import { threadPath } from "../../core/chat-file";
import type { ChatFile } from "../../core/chat-file";
import { buildExportData, resolveExportThreadId } from "../../core/export";
import type { ExportImageData, ExportSwitches } from "../../core/export";
import { attachmentGet } from "../../ipc/attachments";
import { renderExportPage } from "./page";

export interface BuiltExportPage {
  title: string;
  html: string;
  hiddenKeys: number;
  bytes: number;
}

export function buildExportPage(input: {
  chat: ChatFile;
  threadId?: string;
  switches: ExportSwitches;
  images?: Readonly<Record<string, ExportImageData | null | undefined>>;
}): BuiltExportPage {
  const result = buildExportData({
    chat: input.chat,
    ...(input.threadId === undefined ? {} : { threadId: input.threadId }),
    switches: input.switches,
    ...(input.images === undefined ? {} : { images: input.images }),
  });
  const html = renderExportPage(result.data);
  return {
    title: result.data.title,
    html,
    hiddenKeys: result.hiddenKeys,
    bytes: new TextEncoder().encode(html).length,
  };
}

/** Load the stored bytes of the images on the exported thread, keyed by hash. */
export async function loadExportImages(
  chat: ChatFile,
  threadId?: string,
): Promise<Record<string, ExportImageData | null>> {
  const resolved = resolveExportThreadId(chat, threadId);
  const seen = new Set<string>();
  const pending: Array<{
    sha256: string;
    ext: "png" | "jpg" | "gif" | "webp";
    mediaType: string;
  }> = [];
  for (const message of threadPath(chat, resolved)) {
    for (const image of message.images ?? []) {
      if (seen.has(image.sha256)) continue;
      seen.add(image.sha256);
      pending.push({ sha256: image.sha256, ext: image.ext, mediaType: image.mediaType });
    }
  }
  const out: Record<string, ExportImageData | null> = {};
  await Promise.all(
    pending.map(async (image) => {
      try {
        const base64 = await attachmentGet(image.sha256, image.ext);
        out[image.sha256] =
          typeof base64 === "string" && base64.length > 0
            ? { mediaType: image.mediaType, base64 }
            : null;
      } catch {
        out[image.sha256] = null;
      }
    }),
  );
  return out;
}
