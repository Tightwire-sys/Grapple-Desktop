import { useEffect, useRef, useState } from "react";
import { DOC_RELAYOUT_MS, PANE_FILE_W } from "../../core/config";
import { createFrameQueue } from "../raf-queue";

export function defaultPaneWidth(width: number): number {
  return width > 0 ? width : PANE_FILE_W;
}

/** Measures a scroll root's width, coalesced per frame and debounced while the pane resizes. */
export function usePaneWidth(
  scrollRef: { readonly current: HTMLElement | null },
  onResize?: () => void,
): number {
  const [paneWidth, setPaneWidth] = useState(0);
  const onResizeRef = useRef(onResize);
  onResizeRef.current = onResize;

  useEffect(() => {
    const root = scrollRef.current;
    if (!root) return;
    const initial = root.clientWidth;
    if (initial > 0) setPaneWidth(initial);
    if (typeof ResizeObserver === "undefined" || typeof document === "undefined") return;
    let lastWidth = initial;
    let pendingWidth = initial;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let writeQueue: ReturnType<typeof createFrameQueue> | null = null;
    const commit = (): void => {
      writeQueue = null;
      setPaneWidth(pendingWidth);
      onResizeRef.current?.();
    };
    const queue = createFrameQueue(() => {
      const next = root.clientWidth;
      if (next <= 0 || Math.abs(next - lastWidth) < 1) return;
      lastWidth = next;
      pendingWidth = next;
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        if (writeQueue === null) writeQueue = createFrameQueue(commit);
        writeQueue.schedule();
      }, DOC_RELAYOUT_MS);
    });
    const observer = new ResizeObserver(() => queue.schedule());
    observer.observe(root);
    return () => {
      observer.disconnect();
      queue.cancel();
      if (timer !== null) clearTimeout(timer);
      writeQueue?.cancel();
    };
  }, [scrollRef]);

  return paneWidth;
}
