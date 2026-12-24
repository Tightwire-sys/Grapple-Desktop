import { useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from "react";
import MenuSurface from "../primitives/Menu";
import type { MenuItem } from "../primitives/Menu";

export type { MenuItem };

/** True for a field where the webview's own Cut/Copy/Paste menu should survive. */
export function isTextInput(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable
  );
}

/** Shift+F10 or the dedicated context-menu key. */
export function isMenuKey(event: KeyboardEvent | ReactKeyboardEvent): boolean {
  return (event.key === "F10" && event.shiftKey) || event.key === "ContextMenu";
}

/**
 * One context menu per surface. Right-click opens at the pointer; Shift+F10 or
 * the context-menu key opens at the focused element via `openForElement`.
 * The open state lives here, and Base UI owns focus, keys and roles.
 */
export function useContextMenu(items: MenuItem[], label = "Context menu") {
  const [anchor, setAnchor] = useState<{
    x: number;
    y: number;
    element: Element | null;
    opener: Element | null;
  } | null>(null);
  const itemsRef = useRef(items);
  itemsRef.current = items;

  function close(): void {
    setAnchor(null);
  }

  function openAt(x: number, y: number, element?: Element | null): void {
    setAnchor({
      x,
      y,
      element: element ?? null,
      opener: document.activeElement instanceof Element ? document.activeElement : null,
    });
  }

  function openForElement(element: HTMLElement): void {
    const rect = element.getBoundingClientRect();
    setAnchor({
      x: rect.left,
      y: rect.bottom,
      element: null,
      opener: element,
    });
  }

  /** Returns false when the native menu is kept (inside a text field). */
  function onContextMenu(event: ReactMouseEvent): boolean {
    if (isTextInput(event.target)) return false;
    event.preventDefault();
    openAt(
      event.clientX,
      event.clientY,
      event.target instanceof Element ? event.target : null,
    );
    return true;
  }

  const menu = anchor ? (
    <MenuSurface
      items={itemsRef.current}
      label={label}
      open
      x={anchor.x}
      y={anchor.y}
      anchor={anchor.element}
      returnFocusTo={anchor.opener}
      onOpenChange={(next) => {
        if (!next) setAnchor(null);
      }}
    />
  ) : null;

  return { menu, open: anchor !== null, openAt, openForElement, onContextMenu, close };
}
