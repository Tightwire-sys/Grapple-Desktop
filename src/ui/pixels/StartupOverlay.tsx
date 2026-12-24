import { useCallback, useEffect, useRef, useState } from "react";
import { APP_VERSION, SPLASH_BY_AT, STARTUP_SCALE, STARTUP_STILL_MS } from "../../core/config";
import {
  INTRO_POOL,
  pickIntro,
} from "../../core/pixels/intros";
import type { IntroDefinition } from "../../core/pixels/intros";
import { splashLine } from "../../core/splash";
import { browserClock, useReducedMotion } from "../brand/ScenePlayer";
import type { SceneClock } from "../brand/ScenePlayer";

/** "Once per app launch" survives a re-render and a tab switch, until the process ends. */
let played = false;
let chosen: IntroDefinition | null = null;

export function resetStartupForTest(): void {
  played = false;
  chosen = null;
}

export function markStartupPlayedForTest(): void {
  played = true;
  chosen = null;
}

export default function StartupOverlay({
  ready = true,
  clock = browserClock,
  random = Math.random,
  lastIntro = null,
  onIntroPicked,
  pool = INTRO_POOL,
}: {
  ready?: boolean;
  clock?: SceneClock;
  random?: () => number;
  lastIntro?: string | null;
  onIntroPicked?: (introId: string) => void;
  pool?: readonly IntroDefinition[];
}) {
  const reduced = useReducedMotion();
  const intro = chosen ?? (chosen = pickIntro(pool, random(), lastIntro));
  const [visible, setVisible] = useState(!played);
  const [frame, setFrame] = useState(reduced ? intro.frames - 1 : 0);
  const [elapsed, setElapsed] = useState(reduced ? intro.durationMs : 0);
  const reported = useRef(false);

  const dismiss = useCallback(() => {
    played = true;
    setVisible(false);
  }, []);

  useEffect(() => {
    if (!visible || !ready || reported.current) return;
    reported.current = true;
    onIntroPicked?.(intro.id);
  }, [intro.id, onIntroPicked, ready, visible]);

  useEffect(() => {
    if (!visible || !ready) return;
    played = true;
    if (reduced) {
      setFrame(intro.frames - 1);
      setElapsed(intro.durationMs);
      const timer = window.setTimeout(dismiss, STARTUP_STILL_MS);
      return () => window.clearTimeout(timer);
    }
    const duration = intro.durationMs;
    const start = clock.now();
    let handle = 0;
    let stopped = false;
    const tick = (time: number): void => {
      if (stopped) return;
      const elapsedNow = Math.max(0, time - start);
      if (elapsedNow >= duration) {
        setFrame(intro.frames - 1);
        setElapsed(duration);
        dismiss();
        return;
      }
      setElapsed(elapsedNow);
      setFrame(Math.min(intro.frames - 1, Math.floor((elapsedNow / duration) * intro.frames)));
      handle = clock.raf(tick);
    };
    handle = clock.raf(tick);
    return () => {
      stopped = true;
      clock.cancel(handle);
    };
  }, [clock, dismiss, intro.durationMs, intro.frames, ready, reduced, visible]);

  if (!visible) return null;
  if (!ready) {
    return (
      <div
        className="startup-overlay"
        data-testid="startup-overlay"
        data-cover="true"
        role="presentation"
      />
    );
  }

  const progress = reduced ? 1 : elapsed / intro.durationMs;
  const onCells = reduced
    ? 20
    : Math.min(20, Math.max(0, Math.ceil((20 * elapsed) / intro.durationMs)));
  const byOn = reduced || progress >= SPLASH_BY_AT;

  return (
    <div
      className="startup-overlay"
      data-testid="startup-overlay"
      data-intro={intro.id}
      data-frame={frame}
      role="presentation"
    >
      <svg
        width={intro.viewBox.width * STARTUP_SCALE}
        height={intro.viewBox.height * STARTUP_SCALE}
        viewBox={`0 0 ${intro.viewBox.width} ${intro.viewBox.height}`}
        shapeRendering="crispEdges"
        aria-hidden="true"
        focusable="false"
      >
        {intro.draw(frame).map((rect, index) => (
          <rect
            key={index}
            x={rect.x}
            y={rect.y}
            width={rect.w}
            height={rect.h}
            fill={rect.fill}
          />
        ))}
      </svg>
      <span className="rd-splash-by" data-on={byOn ? "true" : "false"} aria-hidden="true">
        by Tightwire Systems
      </span>
      <div className="rd-splash-foot" aria-hidden="true">
        <div className="rd-splash-bar">
          {Array.from({ length: 20 }, (_, index) => (
            <span
              key={index}
              className="rd-splash-cell"
              data-on={index < onCells ? "true" : "false"}
            />
          ))}
        </div>
        <span className="rd-splash-line">{splashLine(progress)}</span>
        <span className="rd-splash-ver">{`Grapple ${APP_VERSION}`}</span>
      </div>
    </div>
  );
}
