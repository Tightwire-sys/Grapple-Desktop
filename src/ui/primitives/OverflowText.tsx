import { useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties, Ref } from "react";
import { OVF_SLIDE_FACTOR, OVF_SPEED_PX_S } from "../../core/config";

const OVF_PARENTS =
  ".rd-row, .rd-frow, .rd-gitem, .rd-tile, .t-icon, .rd-tab, .rd-note-row, .rd-attach, .t-chat-head";

interface OverflowTextProps {
  text: string;
  className?: string;
  ref?: Ref<HTMLSpanElement>;
  onDoubleClick?: () => void;
}

interface OverflowState {
  shift: number;
  duration: number;
}

export default function OverflowText(props: OverflowTextProps) {
  const localRef = useRef<HTMLSpanElement | null>(null);
  const { ref } = props;
  const setRef = useCallback(
    (node: HTMLSpanElement | null) => {
      localRef.current = node;
      if (typeof ref === "function") ref(node);
      else if (ref !== null && ref !== undefined) {
        (ref as { current: HTMLSpanElement | null }).current = node;
      }
    },
    [ref],
  );
  const [overflow, setOverflow] = useState<OverflowState | null>(null);

  const measure = useCallback(() => {
    const element = localRef.current;
    if (!element) return;
    const shift = element.scrollWidth - element.clientWidth;
    if (shift > 1) {
      const duration = Math.max(3, shift / (OVF_SLIDE_FACTOR * OVF_SPEED_PX_S));
      setOverflow((current) =>
        current !== null && current.shift === shift && current.duration === duration
          ? current
          : { shift, duration },
      );
    } else {
      setOverflow((current) => (current === null ? current : null));
    }
  }, []);

  useEffect(() => {
    measure();
    const element = localRef.current;
    if (!element) return;
    const inner = element.querySelector<HTMLElement>(".rd-ovf-in");
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => measure());
      observer.observe(element);
      if (inner !== null) observer.observe(inner);
    }
    const host = element.closest<HTMLElement>(OVF_PARENTS);
    const targets: HTMLElement[] = host === null || host === element ? [element] : [element, host];
    for (const target of targets) {
      target.addEventListener("pointerenter", measure);
      target.addEventListener("focus", measure, true);
    }
    let cancelled = false;
    if (typeof document !== "undefined" && document.fonts !== undefined) {
      void document.fonts.ready.then(() => {
        if (!cancelled) measure();
      });
    }
    return () => {
      cancelled = true;
      observer?.disconnect();
      for (const target of targets) {
        target.removeEventListener("pointerenter", measure);
        target.removeEventListener("focus", measure, true);
      }
    };
  }, [measure, props.text]);

  const classes = props.className ? `${props.className} rd-ovf` : "rd-ovf";
  return (
    <span
      ref={setRef}
      className={classes}
      data-ovf={overflow === null ? undefined : "true"}
      style={
        overflow === null
          ? undefined
          : ({
              "--ovf-shift": `${overflow.shift}px`,
              "--ovf-dur": `${overflow.duration}s`,
            } as CSSProperties)
      }
      title={overflow === null ? undefined : props.text}
      onDoubleClick={props.onDoubleClick}
    >
      <span className="rd-ovf-in">{props.text}</span>
    </span>
  );
}

export { OverflowText };
