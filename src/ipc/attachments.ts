import { invoke } from "@tauri-apps/api/core";
import type { FileExt, ImageExt } from "../core/types";
import { isTauri } from "./platform";

type AttachmentExt = ImageExt | FileExt;

export interface AttachmentPutResult {
  sha256: string;
  bytes: number;
  mediaType: string;
  ext: AttachmentExt;
}

interface AttachmentPutPathResult extends AttachmentPutResult {
  name: string;
  base64: string;
}

export interface PickedAttachment {
  name: string;
  base64: string;
  libraryPath?: string | null;
}

export interface AttachmentPickResult {
  files: PickedAttachment[];
  errors: string[];
}

function outside(): Promise<never> {
  return Promise.reject({
    kind: "no_app",
    message: "This page is open outside the Grapple app.",
  });
}

export function attachmentPut(base64: string): Promise<AttachmentPutResult & { ext: ImageExt }>;
export function attachmentPut(
  base64: string,
  ext: FileExt,
): Promise<AttachmentPutResult>;
export function attachmentPut(
  base64: string,
  ext?: FileExt,
): Promise<AttachmentPutResult> {
  if (!isTauri()) return outside();
  return invoke<AttachmentPutResult>("attachment_put", {
    base64,
    ext: ext ?? null,
  });
}

/** Reads one dropped path inside the latest native drop's roots and stores it in the attachment store. */
export function attachmentPutPath(source: string): Promise<AttachmentPutPathResult> {
  if (!isTauri()) return outside();
  return invoke<AttachmentPutPathResult>("attachment_put_path", { source });
}

export function attachmentGet(sha256: string, ext: AttachmentExt): Promise<string> {
  if (!isTauri()) return outside();
  return invoke<string>("attachment_get", { sha256, ext });
}

export function attachmentPick(fromFolder?: string): Promise<AttachmentPickResult> {
  if (!isTauri()) return outside();
  return invoke<AttachmentPickResult>("attachment_pick", {
    fromFolder: fromFolder ?? null,
  });
}
