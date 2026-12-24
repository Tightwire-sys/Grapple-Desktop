/** True only inside the Tauri webview, where the IPC bridge exists. */
export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}
