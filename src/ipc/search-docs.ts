import { invoke } from "@tauri-apps/api/core";
import type { SearchDocPending } from "../core/tools/search";

/** Rust checks the pattern compiles before any document is read. */
export function toolSearchValidate(query: string): Promise<void> {
  return invoke<void>("tool_search_validate", { query });
}

/** The PDF and Word files in this search whose text Rust doesn't have yet. */
export function toolSearchDocsPending(
  root: string,
  path: string,
  glob?: string,
): Promise<SearchDocPending[]> {
  return invoke<SearchDocPending[]>("tool_search_docs_pending", {
    root,
    path,
    glob: glob ?? null,
  });
}

export function toolSearchDocPut(
  root: string,
  path: string,
  size: number,
  modified: number,
  pages: string[],
): Promise<boolean> {
  return invoke<boolean>("tool_search_doc_put", {
    root,
    path,
    size,
    modified,
    pages,
  });
}

export function toolSearchDocUnreadable(
  root: string,
  path: string,
  size: number,
  modified: number,
): Promise<boolean> {
  return invoke<boolean>("tool_search_doc_unreadable", {
    root,
    path,
    size,
    modified,
  });
}
