import { invoke } from "@tauri-apps/api/core";

/** Saves a copy of one library file through the Mac Save dialog. Rust checks the path. */
export function fileExport(path: string): Promise<void> {
  return invoke<void>("file_export", { path });
}

/** Reveals one library file in Finder. */
export function fileReveal(path: string): Promise<void> {
  return invoke<void>("file_reveal", { path });
}

/** Saves an exported chat page through the Mac Save dialog. False when cancelled. */
export function chatExport(name: string, text: string): Promise<boolean> {
  return invoke<boolean>("chat_export", { name, text });
}

/** Opens an http or https link in the default browser; Rust checks the URL. */
export function openLink(url: string): Promise<void> {
  return invoke<void>("open_link", { url });
}

/** Opens the person's mail app on the feedback draft; Rust builds the address. */
export function feedbackEmail(): Promise<void> {
  return invoke<void>("feedback_email");
}
