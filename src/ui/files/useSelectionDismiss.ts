import { useEffect, useRef } from "react";
import type { RefObject } from "react";

const MENU_SELECTOR = [
  ".context-menu",
  ".context-menu-positioner",
  "[role='menu']",
  ".t-popover",
  ".t-popover-positioner",
  ".rd-sheet",
  ".rd-sheet-scrim",
  ".rd-ask",
].join(",");

interface SelectionDismissOptions {
  active: boolean;
  onClear: () => void;
  containerRef: RefObject<Element | null>;
  /** Elements inside the container that own their pointer-down. */
  insideSelector?: string;
}

/** Clears a selection on an empty pointer-down, on any outside pointer-down that isn't a menu, or on Escape. */
export function useSelectionDismiss(options: SelectionDismissOptions): void {
  const ref = useRef(options);
  ref.current = options;
  useEffect(() => {
    function onPointerDown(event: PointerEvent): void {
      const current = ref.current;
      if (!current.active || event.button !== 0) return;
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      if (target.closest(MENU_SELECTOR)) return;
      const container = current.containerRef.current;
      if (container && container.contains(target)) {
        const ignore =
          current.insideSelector ?? "button, input, textarea, a, [contenteditable='true']";
        if (target.closest(ignore)) return;
        current.onClear();
        return;
      }
      current.onClear();
    }

    function onKeyDown(event: KeyboardEvent): void {
      if (event.key !== "Escape") return;
      const current = ref.current;
      if (!current.active) return;
      if (event.target instanceof HTMLElement) {
        if (
          event.target.tagName === "INPUT" ||
          event.target.tagName === "TEXTAREA" ||
          event.target.isContentEditable
        ) {
          return;
        }
      }
      if (document.querySelector(".rd-drag-chip, .selection-rect")) return;
      current.onClear();
    }

    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);
}
