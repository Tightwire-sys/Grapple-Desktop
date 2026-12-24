import { getCurrentWebview } from "@tauri-apps/api/webview";

export type NativeDragDropEvent =
  | { type: "enter"; paths: string[]; position: { x: number; y: number } }
  | { type: "over"; position: { x: number; y: number } }
  | { type: "drop"; paths: string[]; position: { x: number; y: number } }
  | { type: "leave" };

/** One native Tauri drag-drop listener for Finder drops, with real paths and a physical-pixel pointer. */
export function onNativeDragDrop(
  handler: (event: NativeDragDropEvent) => void,
): Promise<() => void> {
  try {
    return getCurrentWebview()
      .onDragDropEvent((event) => {
        handler(event.payload as unknown as NativeDragDropEvent);
      })
      .then((unlisten) => () => {
        void unlisten();
      });
  } catch {
    return Promise.resolve(() => {});
  }
}
