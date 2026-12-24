export interface AppKeyLike {
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  key: string;
  preventDefault: () => void;
  target?: EventTarget | null;
}

let handler: ((event: AppKeyLike) => void) | null = null;

export function registerAppKeyHandler(next: (event: AppKeyLike) => void): () => void {
  handler = next;
  return () => {
    if (handler === next) handler = null;
  };
}

/** Runs the same app shortcut the main view runs, when a live page had the keyboard. */
export function runPageKey(key: string): void {
  if (handler === null) return;
  const shift = key === "[" || key === "]";
  handler({
    metaKey: true,
    ctrlKey: false,
    shiftKey: shift,
    key,
    preventDefault: () => {},
  });
}
