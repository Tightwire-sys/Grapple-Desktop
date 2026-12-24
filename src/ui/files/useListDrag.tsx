import { useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { createPortal } from "react-dom";
import { DRAG_EXPAND_MS } from "../../core/config";
import { parentOf } from "../../core/paths";

export interface DragTarget {
  kind: "folder" | "section" | "trash" | "desktop";
  path?: string;
  label: string;
  /** Opens a collapsed folder held under the pointer. */
  expand?: () => void;
}

interface DropDetails {
  clientX: number;
  clientY: number;
  target: Element | null;
}

interface ListDragOptions {
  resolve: (
    clientX: number,
    clientY: number,
    fallback: Element | null,
    sources: string[],
  ) => DragTarget | null;
  onDrop: (sources: string[], target: DragTarget | null, details: DropDetails) => void;
  onStart?: (sources: string[]) => void;
  onCancel?: () => void;
  nameFor: (path: string) => string;
}

export function elementAt(
  clientX: number,
  clientY: number,
  fallback: Element | null,
): Element | null {
  const doc = document as Document & { elementFromPoint?: (x: number, y: number) => Element | null };
  if (typeof doc.elementFromPoint === "function") {
    try {
      const found = doc.elementFromPoint(clientX, clientY);
      if (found) return found;
    } catch {
      // jsdom has no layout engine.
    }
  }
  return fallback;
}

/** A folder can't take itself, one of its descendants, or an item already inside it. */
export function canDropInto(sources: readonly string[], folder: string): boolean {
  if (sources.length === 0) return false;
  return sources.every(
    (source) =>
      source !== folder &&
      !folder.startsWith(`${source}/`) &&
      parentOf(source) !== folder,
  );
}

export function useListDrag(options: ListDragOptions) {
  const [dragging, setDragging] = useState<string[]>([]);
  const [view, setView] = useState<{
    x: number;
    y: number;
    sources: string[];
    target: DragTarget | null;
  } | null>(null);
  const optsRef = useRef(options);
  optsRef.current = options;
  const dragRef = useRef<{
    sources: string[];
    startX: number;
    startY: number;
    started: boolean;
  } | null>(null);
  const suppress = useRef(false);
  const expandKey = useRef<string | null>(null);
  const expandTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  function clearExpand(): void {
    if (expandTimer.current !== null) {
      clearTimeout(expandTimer.current);
      expandTimer.current = null;
    }
    expandKey.current = null;
  }

  function scheduleExpand(target: DragTarget | null): void {
    const key = target?.expand ? `${target.kind}:${target.path ?? ""}` : null;
    if (key === expandKey.current) return;
    if (expandTimer.current !== null) {
      clearTimeout(expandTimer.current);
      expandTimer.current = null;
    }
    expandKey.current = key;
    if (!key || !target?.expand) return;
    const expand = target.expand;
    expandTimer.current = setTimeout(() => {
      expandTimer.current = null;
      expand();
    }, DRAG_EXPAND_MS);
  }

  function finish(): void {
    dragRef.current = null;
    setDragging([]);
    setView(null);
    clearExpand();
  }

  useEffect(() => {
    function onMove(event: PointerEvent): void {
      const drag = dragRef.current;
      if (!drag) return;
      if (!drag.started) {
        if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) <= 4) return;
        drag.started = true;
        setDragging(drag.sources);
        optsRef.current.onStart?.(drag.sources);
      }
      const fallback = event.target instanceof Element ? event.target : null;
      const target = optsRef.current.resolve(
        event.clientX,
        event.clientY,
        fallback,
        drag.sources,
      );
      setView({ x: event.clientX, y: event.clientY, sources: drag.sources, target });
      scheduleExpand(target);
    }

    function onUp(event: PointerEvent): void {
      const drag = dragRef.current;
      if (!drag) return;
      dragRef.current = null;
      clearExpand();
      if (!drag.started) {
        setView(null);
        return;
      }
      const fallback = event.target instanceof Element ? event.target : null;
      const target = optsRef.current.resolve(
        event.clientX,
        event.clientY,
        fallback,
        drag.sources,
      );
      suppress.current = true;
      setTimeout(() => {
        suppress.current = false;
      }, 0);
      setDragging([]);
      setView(null);
      optsRef.current.onDrop(drag.sources, target, {
        clientX: event.clientX,
        clientY: event.clientY,
        target: fallback,
      });
    }

    function onCancel(): void {
      const drag = dragRef.current;
      if (!drag) return;
      const wasStarted = drag.started;
      finish();
      if (wasStarted) {
        suppress.current = true;
        setTimeout(() => {
          suppress.current = false;
        }, 0);
      }
      optsRef.current.onCancel?.();
    }

    function onKeyDown(event: KeyboardEvent): void {
      if (event.key !== "Escape" || !dragRef.current) return;
      event.preventDefault();
      onCancel();
    }

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKeyDown);
      clearExpand();
    };
  }, []);

  function beginDrag(event: ReactPointerEvent, sources: string[]): void {
    if (event.button !== 0) return;
    if (
      event.target instanceof Element &&
      event.target.closest("input, button, textarea, [contenteditable='true']")
    ) {
      return;
    }
    event.preventDefault();
    window.getSelection()?.removeAllRanges();
    suppress.current = false;
    dragRef.current = {
      sources,
      startX: event.clientX,
      startY: event.clientY,
      started: false,
    };
  }

  function justDragged(): boolean {
    if (!suppress.current) return false;
    suppress.current = false;
    return true;
  }

  const target = view?.target ?? null;
  const count = view?.sources.length ?? 0;
  const to =
    target?.kind === "trash"
      ? "trash"
      : target?.kind === "folder" || target?.kind === "section"
        ? "folder"
        : "none";
  let label: ReactNode = null;
  if (target && (target.kind === "folder" || target.kind === "section" || target.kind === "trash")) {
    label = (
      <>
        Move to <b>{target.label}</b>
      </>
    );
  } else if (count > 1) {
    label = `Move ${count} items`;
  } else if (view) {
    label = (
      <>
        Move <b>{options.nameFor(view.sources[0] ?? "")}</b>
      </>
    );
  }
  const chip =
    view === null
      ? null
      : createPortal(
          <div
            className="rd-drag-chip"
            data-to={to}
            style={{ left: `${view.x + 14}px`, top: `${view.y + 12}px` }}
          >
            {count > 1 ? <span className="rd-drag-count">{count}</span> : null}
            {label}
          </div>,
          document.body,
        );

  return {
    dragging,
    target,
    chip,
    beginDrag,
    justDragged,
    active: view !== null,
  };
}
