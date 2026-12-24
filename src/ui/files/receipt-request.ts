import { expandBody, extForMediaType } from "../../core/images";
import type { Receipt } from "../../core/types";
import { attachmentGet } from "../../ipc/attachments";

/** The exact body that was sent: expand the receipt's image markers from the store. */
export async function exactRequestBody(
  receipt: Pick<Receipt, "request" | "images" | "files">,
): Promise<string> {
  const images = receipt.images ?? [];
  const files = receipt.files ?? [];
  if (images.length === 0 && files.length === 0) return receipt.request.body;
  const base64BySha: Record<string, string> = {};
  const targets = images.flatMap((image) => (image.sent ? [image, image.sent] : [image]));
  for (const image of targets) {
    const ext = extForMediaType(image.mediaType);
    if (!ext) continue;
    try {
      base64BySha[image.sha256] = await attachmentGet(image.sha256, ext);
    } catch {
      // A missing image stays as its marker instead of breaking the copy.
    }
  }
  for (const file of files) {
    if (file.ext !== "pdf") continue;
    try {
      base64BySha[file.sha256] = await attachmentGet(file.sha256, file.ext);
    } catch {
      // A missing PDF stays as its marker instead of breaking the copy.
    }
  }
  return expandBody(receipt.request.body, (base64Sha) => base64BySha[base64Sha]);
}
