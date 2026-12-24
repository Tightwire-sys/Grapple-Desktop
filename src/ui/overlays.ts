import { useEffect, useSyncExternalStore } from "react";

let count = 0;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

/** One shared count of open menus, popovers, sheets, dialogs and the image viewer. */
export function useOverlayOpen(open: boolean): void {
  useEffect(() => {
    if (!open) return;
    count += 1;
    notify();
    return () => {
      count = Math.max(0, count - 1);
      notify();
    };
  }, [open]);
}

export function overlayCount(): number {
  return count;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useAnyOverlayOpen(): boolean {
  return useSyncExternalStore(subscribe, () => count > 0, () => false);
}
