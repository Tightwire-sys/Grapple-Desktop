import { useLayoutEffect, useRef } from "react";
import type { RefObject } from "react";
import { createFrameQueue } from "../raf-queue";

function measureMeta(element: HTMLElement): void {
  element.removeAttribute("data-drop");
  if (element.scrollWidth <= element.clientWidth) return;
  let dropped = "";
  for (const fact of ["cost", "time", "model"]) {
    dropped = dropped.length === 0 ? fact : `${dropped} ${fact}`;
    element.setAttribute("data-drop", dropped);
    if (element.scrollWidth <= element.clientWidth) return;
  }
}

export function useMetaMeasure(deps: unknown[]): RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) return;
    measureMeta(element);
    if (typeof ResizeObserver === "undefined") return;
    const queue = createFrameQueue(() => measureMeta(element));
    const observer = new ResizeObserver(() => queue.schedule());
    observer.observe(element);
    return () => {
      observer.disconnect();
      queue.cancel();
    };
  }, deps);
  return ref;
}
