import {
  TOOL_DOC_EXTENSIONS,
  TOOL_RENDER_IMAGE_EXTENSIONS,
  TOOL_TEXT_EXTENSIONS,
} from "../config";
import { parseLinkedPath } from "../links";

const TOOL_PATH_ERROR = "Paths stay inside this project.";
export const TOOL_DOC_HINT = "Use a text file, or a PDF (.pdf) or Word (.docx) file.";

/** Drops a leading ./ and a trailing / before a tool path is checked. */
export function normalizeToolPath(path: string): string {
  let next = path;
  if (next.startsWith("./")) next = next.slice(2);
  if (next.endsWith("/")) next = next.slice(0, -1);
  return next;
}

/** A model-supplied path, checked and joined under the chat's project folder. */
export function resolveToolPath(project: string, path: string): string {
  if (path.startsWith("@")) {
    const parsed = parseLinkedPath(path);
    if (parsed === null) throw new Error(TOOL_PATH_ERROR);
    return parsed.path;
  }
  if (
    path.length === 0 ||
    path.startsWith("/") ||
    /^[A-Za-z]:/.test(path) ||
    path.includes("\\")
  ) {
    throw new Error(TOOL_PATH_ERROR);
  }
  const parts = path.split("/");
  for (const part of parts) {
    if (
      part.length === 0 ||
      part === ".." ||
      part.startsWith(".") ||
      part.startsWith("@")
    ) {
      throw new Error(TOOL_PATH_ERROR);
    }
  }
  return project.length > 0 ? `${project}/${path}` : path;
}

export function isChatToolPath(path: string): boolean {
  return path.toLowerCase().endsWith(".grapple.json");
}

function extensionOf(path: string): string | null {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return null;
  return name.slice(dot).toLowerCase();
}

export function isToolTextPath(path: string): boolean {
  const ext = extensionOf(path);
  return ext !== null && (TOOL_TEXT_EXTENSIONS as readonly string[]).includes(ext);
}

export function isToolDocumentPath(path: string): boolean {
  const ext = extensionOf(path);
  return ext !== null && (TOOL_DOC_EXTENSIONS as readonly string[]).includes(ext);
}

export function isToolRenderImagePath(path: string): boolean {
  const ext = extensionOf(path);
  return ext !== null && (TOOL_RENDER_IMAGE_EXTENSIONS as readonly string[]).includes(ext);
}

export function isToolRenderPdfPath(path: string): boolean {
  return extensionOf(path) === ".pdf";
}
