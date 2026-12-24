import { invoke } from "@tauri-apps/api/core";
import type { SearchHit, ToolSearchResponse } from "../core/tools/search";

export type { SearchHit };

/** Rust walks and matches the project's files; core ranks, formats and caps the result. */
export function toolSearch(
  root: string,
  path: string,
  query: string,
  glob?: string,
  regex = false,
  words: string[] = [],
): Promise<ToolSearchResponse> {
  return invoke<ToolSearchResponse>("tool_search", {
    root,
    path,
    query,
    glob: glob ?? null,
    options: { regex, words },
  });
}
