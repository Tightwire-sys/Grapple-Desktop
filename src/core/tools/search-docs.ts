import { TOOL_SEARCH_DOC_TIME_MS } from "../config";
import { isDownloadError } from "../cloud";
import type { SearchDocPending, ToolSearchResponse } from "./search";

export interface SearchDocumentDeps {
  /** Rust checks the pattern before any document is read. */
  validatePattern?: (query: string) => Promise<void>;
  pendingDocs: (
    root: string,
    path: string,
    glob: string | undefined,
  ) => Promise<SearchDocPending[]>;
  putDoc: (
    root: string,
    path: string,
    size: number,
    modified: number,
    pages: string[],
  ) => Promise<boolean>;
  unreadableDoc: (
    root: string,
    path: string,
    size: number,
    modified: number,
  ) => Promise<boolean>;
  readDocument: (path: string) => Promise<{ pages: string[] }>;
  now: () => number;
  toolSearch: (
    root: string,
    path: string,
    query: string,
    glob: string | undefined,
    options: { regex: boolean; words: string[] },
  ) => Promise<ToolSearchResponse>;
}

function libraryPathFor(root: string, docPath: string): string {
  if (docPath.startsWith("@")) return docPath;
  return root.length > 0 ? `${root}/${docPath}` : docPath;
}

/**
 * Reads the PDF and Word files Rust doesn't have yet, spending at most 10 seconds
 * starting them, then asks Rust for the combined search result. The next search
 * asks for whatever this one didn't start.
 */
export async function searchWithDocuments(
  root: string,
  path: string,
  query: string,
  glob: string | undefined,
  options: { regex: boolean; words: string[] },
  deps: SearchDocumentDeps,
): Promise<ToolSearchResponse> {
  if (options.regex) {
    await deps.validatePattern?.(query);
  }
  const pending = await deps.pendingDocs(root, path, glob);
  const started = deps.now();
  for (const doc of pending) {
    if (deps.now() - started >= TOOL_SEARCH_DOC_TIME_MS) break;
    let pages: string[];
    try {
      pages = (await deps.readDocument(libraryPathFor(root, doc.path))).pages;
    } catch (error: unknown) {
      if (isDownloadError(error)) continue;
      try {
        await deps.unreadableDoc(root, doc.path, doc.size, doc.modified);
      } catch {
        // The next search will try the file again.
      }
      continue;
    }
    try {
      await deps.putDoc(root, doc.path, doc.size, doc.modified, pages);
    } catch {
      // Leave it pending so the next search tries again.
    }
  }
  return deps.toolSearch(root, path, query, glob, options);
}
