import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTauri } from "./platform";

/** The current window's full-screen state. False outside the Tauri webview. */
export async function isFullscreen(): Promise<boolean> {
  if (!isTauri()) return false;
  try {
    return await getCurrentWindow().isFullscreen();
  } catch {
    return false;
  }
}

/** Call `listener` whenever the window resizes; returns an unlisten function. */
export async function onResized(listener: () => void): Promise<() => void> {
  if (!isTauri()) return () => {};
  try {
    return await getCurrentWindow().onResized(() => listener());
  } catch {
    return () => {};
  }
}
