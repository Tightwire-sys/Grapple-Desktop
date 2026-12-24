import { FILE_DOC_MAX_BYTES, FILE_IMAGE_MAX_BYTES, FILE_VIEW_MAX_BYTES } from "./config";
import { fileKind } from "./file-kind";
import { isHtmlName } from "./html-preview";

type FileView =
  | "markdown"
  | "editor"
  | "html"
  | "pdf"
  | "docx"
  | "image"
  | "too-large"
  | "unsupported";

/** Pick the file pane's view from its name and size, before any read. */
export function viewFor(name: string, size: number): FileView {
  const lower = name.slice(name.lastIndexOf("/") + 1).toLowerCase();
  if (isHtmlName(name)) {
    return size > FILE_VIEW_MAX_BYTES ? "too-large" : "html";
  }
  if (lower.endsWith(".pdf")) {
    return size > FILE_DOC_MAX_BYTES ? "too-large" : "pdf";
  }
  if (lower.endsWith(".docx")) {
    return size > FILE_DOC_MAX_BYTES ? "too-large" : "docx";
  }
  if ([".png", ".jpg", ".jpeg", ".gif", ".webp"].some((ext) => lower.endsWith(ext))) {
    return size > FILE_IMAGE_MAX_BYTES ? "too-large" : "image";
  }
  const kind = fileKind(name);
  if (kind === "md" || kind === "text" || kind === "code" || kind === "data") {
    return size > FILE_VIEW_MAX_BYTES ? "too-large" : kind === "md" ? "markdown" : "editor";
  }
  return "unsupported";
}
