import { useEffect, useRef, useState } from "react";
import {
  FRAME_MS,
  SCENE_SCALE,
  sceneFrame,
  sceneFrameCount,
  sceneLoops,
  sceneStillFrame,
  sceneViewBox,
} from "./scene";
import type { SceneName, Tone } from "./scene";

export interface SceneClock {
  now: () => number;
  raf: (callback: (time: number) => void) => number;
  cancel: (handle: number) => void;
}

/** The real clock. Tests inject a fake one. */
export const browserClock: SceneClock = {
  now: () => performance.now(),
  raf: (callback) => requestAnimationFrame(callback),
  cancel: (handle) => cancelAnimationFrame(handle),
};

export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
      : false,
  );

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(query.matches);
    update();
    query.addEventListener?.("change", update);
    return () => query.removeEventListener?.("change", update);
  }, []);

  return reduced;
}

function toneFill(tone: Tone, name: SceneName): string {
  if (tone === "post") return "var(--border-strong)";
  if (tone === "danger") return "var(--danger)";
  if (tone === "spark") return name === "snag" ? "var(--danger)" : "var(--accent)";
  return name === "snag" ? "var(--danger)" : "var(--accent)";
}

/**
 * Plays one hook G scene. One rAF loop advances the frame by elapsed time, so
 * holds and uneven timelines are exact; a play-once scene stops on its last
 * frame. Under reduced motion it draws the still frame and runs no loop.
 */
export default function Scene({
  name,
  clock = browserClock,
  scale: askedScale,
  onFrame,
  onElapsed,
  onEnd,
  className,
  still = false,
}: {
  name: SceneName;
  clock?: SceneClock;
  scale?: number;
  /** Called with the frame index, or null while frozen. */
  onFrame?: (index: number | null) => void;
  /** Called with the elapsed time on the same scene clock, or null under reduced motion. */
  onElapsed?: (elapsedMs: number | null) => void;
  /** Called once when a play-once scene reaches its last frame. */
  onEnd?: () => void;
  className?: string;
  /** Hold the still frame with no loop; elapsed time stops and resumes after. */
  still?: boolean;
}) {
  const reduced = useReducedMotion();
  const frozen = reduced || still;
  const count = sceneFrameCount(name);
  const loops = sceneLoops(name);
  const [index, setIndex] = useState(0);
  const stillRects = frozen ? sceneStillFrame(name) : null;
  const scale = askedScale ?? SCENE_SCALE[name];
  const viewBox = sceneViewBox(name);
  const accumulated = useRef(0);
  const sceneRef = useRef<{ name: SceneName; clock: SceneClock } | null>(null);

  useEffect(() => {
    onFrame?.(frozen ? null : index);
  }, [onFrame, frozen, index]);

  useEffect(() => {
    if (reduced) {
      onElapsed?.(null);
      return;
    }
    if (sceneRef.current?.name !== name || sceneRef.current.clock !== clock) {
      sceneRef.current = { name, clock };
      accumulated.current = 0;
    }
    if (still) {
      onElapsed?.(accumulated.current);
      return;
    }
    const start = clock.now() - accumulated.current;
    onElapsed?.(accumulated.current);
    let handle = 0;
    let stopped = false;
    const tick = (time: number) => {
      if (stopped) return;
      const elapsed = Math.max(0, time - start);
      accumulated.current = elapsed;
      onElapsed?.(elapsed);
      const raw = Math.max(0, Math.floor(elapsed / FRAME_MS));
      if (loops) {
        setIndex(raw % count);
        handle = clock.raf(tick);
        return;
      }
      const last = count - 1;
      if (raw >= last) {
        setIndex(last);
        onEnd?.();
        return;
      }
      setIndex(raw);
      handle = clock.raf(tick);
    };
    handle = clock.raf(tick);
    return () => {
      stopped = true;
      clock.cancel(handle);
    };
  }, [clock, count, loops, name, onElapsed, onEnd, reduced, still]);

  if (frozen && stillRects === null) return null;
  const rects = stillRects ?? sceneFrame(name, index);

  return (
    <svg
      className={className ? `scene ${className}` : "scene"}
      width={viewBox[0] * scale}
      height={viewBox[1] * scale}
      viewBox={`0 0 ${viewBox[0]} ${viewBox[1]}`}
      shapeRendering="crispEdges"
      aria-hidden="true"
      focusable="false"
      data-scene={name}
      data-scene-frame={frozen ? "still" : index}
      style={{ overflow: "visible" }}
    >
      {rects.map((rect, key) => (
        <rect
          key={key}
          x={rect.x}
          y={rect.y}
          width={rect.w}
          height={rect.h}
          fill={toneFill(rect.tone, name)}
        />
      ))}
    </svg>
  );
}
