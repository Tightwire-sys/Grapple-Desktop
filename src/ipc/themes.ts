import { invoke } from "@tauri-apps/api/core";

/** Opens a Mac file dialog and reads one theme file. Cancel returns null. */
export function themeImport(): Promise<string | null> {
  return invoke<string | null>("theme_import");
}

/** Saves one theme file through a Mac save dialog. Rust checks the size and name. */
export function themeExport(name: string, text: string): Promise<void> {
  return invoke<void>("theme_export", { name, text });
}
