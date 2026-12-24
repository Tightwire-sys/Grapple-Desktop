import { useEffect, useRef, useState } from "react";
import type { CSSProperties, PointerEvent as ReactPointerEvent, RefObject } from "react";
import { boxSelect } from "../../core/list-selection";

interface MarqueeOptions {
  containerRef: RefObject<HTMLElement | null>;
  rowSelector: string;
  pathOf: (element: HTMLElement) => string | null;
  base: readonly string[];
  onSelect: (paths: string[]) => void;
  ignoreSelector?: string;
}

const START_DISTANCE = 4;
const SCROLL_EDGE = 24;

export function useListMarquee(options: MarqueeOptions) {
  const [rect, setRect] = useState<CSSProperties | null>(null);
  const [active, setActive] = useState(false);
  const optsRef = useRef(options);
  optsRef.current = options;
  const marqueeRef = useRef<{
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    base: string[];
    additive: boolean;
    active: boolean;
    cancelled: boolean;
    frame: number | null;
  } | null>(null);

  function stopFrame(): void {
    const m = marqueeRef.current;
    if (m && m.frame !== null) {
      cancelAnimationFrame(m.frame);
      m.frame = null;
    }
  }

  function update(x: number, y: number): void {
    const m = marqueeRef.current;
    const container = optsRef.current.containerRef.current;
    if (!m || !container) return;
    m.lastX = x;
    m.lastY = y;
    const opts = optsRef.current;
    const rows = [...container.querySelectorAll<HTMLElement>(opts.rowSelector)]
      .map((element) => {
        const path = opts.pathOf(element);
        if (path === null) return null;
        const bounds = element.getBoundingClientRect();
        return {
          path,
          top: bounds.top,
          bottom: bounds.bottom,
          left: bounds.left,
          right: bounds.right,
        };
      })
      .filter((row): row is NonNullable<typeof row> => row !== null);
    const paths = boxSelect(
      m.base,
      rows,
      { left: m.startX, top: m.startY, right: x, bottom: y },
      m.additive,
    );
    opts.onSelect(paths);
    const containerRect = container.getBoundingClientRect();
    const left = Math.min(m.startX, x) - containerRect.left + container.scrollLeft;
    const top = Math.min(m.startY, y) - containerRect.top + container.scrollTop;
    setRect({
      left: `${left}px`,
      top: `${top}px`,
      width: `${Math.abs(x - m.startX)}px`,
      height: `${Math.abs(y - m.startY)}px`,
    });
    scheduleScroll();
  }

  function scheduleScroll(): void {
    const m = marqueeRef.current;
    if (!m || m.frame !== null) return;
    const container = optsRef.current.containerRef.current;
    if (!container) return;
    m.frame = requestAnimationFrame(() => {
      const current = marqueeRef.current;
      if (current) current.frame = null;
      const box = optsRef.current.containerRef.current;
      if (!current || !box || current.cancelled) return;
      const bounds = box.getBoundingClientRect();
      if (bounds.height <= 0) return;
      let delta = 0;
      if (current.lastY < bounds.top + SCROLL_EDGE) {
        delta = -Math.min(12, bounds.top + SCROLL_EDGE - current.lastY);
      } else if (current.lastY > bounds.bottom - SCROLL_EDGE) {
        delta = Math.min(12, current.lastY - (bounds.bottom - SCROLL_EDGE));
      }
      if (delta === 0) return;
      box.scrollTop += delta;
      update(current.lastX, current.lastY);
    });
  }

  useEffect(() => {
    function onMove(event: PointerEvent): void {
      const m = marqueeRef.current;
      if (!m || m.cancelled) return;
      if (!m.active) {
        if (Math.hypot(event.clientX - m.startX, event.clientY - m.startY) <= START_DISTANCE) {
          return;
        }
        m.active = true;
        setActive(true);
      }
      update(event.clientX, event.clientY);
    }

    function onUp(event: PointerEvent): void {
      const m = marqueeRef.current;
      if (!m) return;
      if (m.active && !m.cancelled) update(event.clientX, event.clientY);
      stopFrame();
      marqueeRef.current = null;
      setRect(null);
      setActive(false);
    }

    function onCancel(): void {
      const m = marqueeRef.current;
      if (!m) return;
      stopFrame();
      marqueeRef.current = null;
      if (m.active && !m.cancelled) optsRef.current.onSelect(m.base);
      setRect(null);
      setActive(false);
    }

    function onKeyDown(event: KeyboardEvent): void {
      const m = marqueeRef.current;
      if (!m || event.key !== "Escape") return;
      event.preventDefault();
      m.cancelled = true;
      stopFrame();
      if (m.active) optsRef.current.onSelect(m.base);
      setRect(null);
      setActive(false);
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
      stopFrame();
    };
  }, []);

  function onPointerDown(event: ReactPointerEvent): void {
    if (event.button !== 0) return;
    const ignore =
      options.ignoreSelector ?? `${options.rowSelector}, button, input, textarea, [contenteditable="true"]`;
    if (event.target instanceof Element && event.target.closest(ignore)) return;
    const container = options.containerRef.current;
    if (!container) return;
    event.preventDefault();
    marqueeRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
      base: [...options.base],
      additive: event.shiftKey || event.metaKey || event.ctrlKey,
      active: false,
      cancelled: false,
      frame: null,
    };
  }

  return { rect, active, onPointerDown };
}
