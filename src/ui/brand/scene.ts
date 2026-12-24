import motion from "./motion.json";

/**
 * The hook G motion, copied byte for byte from assets/brand-hook-g/motion.json, so the app reads no asset at runtime.
 * Every scene is a pure function from a frame index to pixel rects, so the
 * player and the tests share one source of truth.
 */

export type Tone = "accent" | "post" | "danger" | "spark";

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
  tone: Tone;
}

export type SceneName =
  | "status"
  | "streaming"
  | "done"
  | "snag"
  | "logoHover"
  | "statusCatch"
  | "statusRetry";

export const FRAME_MS = 1000 / motion.fps;

/** Whole CSS px per viewBox unit, from each scene's `drawnAt`. */
export const SCENE_SCALE: Record<SceneName, number> = {
  status: 2,
  streaming: 1,
  done: 1,
  snag: 1,
  logoHover: 2,
  statusCatch: 2,
  statusRetry: 2,
};

const VIEW_BOX: Record<SceneName, readonly [number, number]> = {
  status: motion.scenes.status.viewBox as [number, number],
  streaming: motion.scenes.streaming.viewBox as [number, number],
  done: motion.scenes.done.viewBox as [number, number],
  snag: motion.scenes.snag.viewBox as [number, number],
  logoHover: motion.scenes.logoHover.viewBox as [number, number],
  statusCatch: motion.scenesRound4.statusCatch.viewBox as [number, number],
  // statusRetry is declared `same_as` statusCatch.
  statusRetry: motion.scenesRound4.statusCatch.viewBox as [number, number],
};

const FRAME_COUNT: Record<SceneName, number> = {
  status: motion.scenes.status.frames.length,
  streaming: 8,
  done: 1,
  snag: motion.scenes.snag.frames.length,
  logoHover: motion.scenes.logoHover.frames.length,
  statusCatch: motion.scenesRound4.statusCatch.frames.length,
  statusRetry: motion.scenesRound4.statusRetry.frames.length,
};

const LOOPS: Record<SceneName, boolean> = {
  status: motion.scenes.status.loop,
  streaming: true,
  done: false,
  snag: motion.scenes.snag.loop,
  logoHover: false,
  statusCatch: motion.scenesRound4.statusCatch.loop,
  // statusRetry is declared `same_as` statusCatch, so it inherits its loop.
  statusRetry: true,
};

export function sceneFrameCount(name: SceneName): number {
  return FRAME_COUNT[name];
}

export function sceneLoops(name: SceneName): boolean {
  return LOOPS[name];
}

export function sceneViewBox(name: SceneName): readonly [number, number] {
  return VIEW_BOX[name];
}

function hook(dx: number, dy: number, tone: Tone): Rect[] {
  const rects: Rect[] = [];
  motion.hook.rows.forEach((row, y) => {
    let start = -1;
    for (let x = 0; x <= row.length; x += 1) {
      const solid = x < row.length && row.charAt(x) === "#";
      if (solid && start === -1) start = x;
      if (!solid && start !== -1) {
        rects.push({ x: start + dx, y: y + dy, w: x - start, h: 1, tone });
        start = -1;
      }
    }
  });
  return rects;
}

function rope(from: number, to: number, y: number, offset: number, tone: Tone): Rect[] {
  const rects: Rect[] = [];
  for (let x = from; x < to; x += 1) {
    if ((((x + offset) % 4) + 4) % 4 < 2) rects.push({ x, y, w: 1, h: 2, tone });
  }
  return rects;
}

function pixels(points: ReadonlyArray<readonly [number, number]>, tone: Tone): Rect[] {
  return points.map(([x, y]) => ({ x, y, w: 1, h: 1, tone }));
}

function sceneValues(name: SceneName, index: number): readonly number[] {
  const frame = Math.min(Math.max(Math.trunc(index), 0), FRAME_COUNT[name] - 1);
  switch (name) {
    case "status":
      return motion.scenes.status.frames[frame] ?? [];
    case "snag":
      return motion.scenes.snag.frames[frame] ?? [];
    case "logoHover":
      return [motion.scenes.logoHover.frames[frame] ?? 0];
    case "statusCatch":
      return motion.scenesRound4.statusCatch.frames[frame] ?? [];
    case "statusRetry":
      return motion.scenesRound4.statusRetry.frames[frame] ?? [];
    case "streaming":
    case "done":
      return [];
  }
}

function statusFrame(values: readonly number[]): Rect[] {
  const hookX = values[0] ?? 0;
  const postLit = values[1] ?? 0;
  const spark = values[2] ?? 0;
  const rects = [
    ...rope(0, hookX, 5, 0, "accent"),
    ...hook(hookX, 0, "accent"),
    { x: 76, y: 1, w: 3, h: 14, tone: postLit === 1 ? "accent" : "post" } as Rect,
  ];
  if (spark === 1) rects.push(...pixels([[74, 0], [74, 15]], "spark"));
  if (spark === 2) rects.push(...pixels([[75, 0], [73, 2], [73, 13]], "spark"));
  return rects;
}

function streamingFrame(index: number): Rect[] {
  // The dash phase moves on every second frame: 6 fps inside a 12 fps scene.
  const phase = Math.floor(index / 2) % 4;
  return [...rope(0, 16, 5, -phase, "accent"), ...hook(16, 0, "accent")];
}

function snagFrame(values: readonly number[]): Rect[] {
  const stage = values[0] ?? 0;
  const drop = values[1] ?? 0;
  if (stage === 0) return [...rope(0, 24, 5, 0, "danger"), ...hook(24, 0, "danger")];

  const rects = [
    ...rope(0, 10, 5, 0, "danger"),
    ...rope(16, 24, 5 + drop, 0, "danger"),
    ...hook(24, drop, "danger"),
  ];
  if (stage === 1) {
    rects.push(
      ...pixels(
        [[12, 1], [13, 10], [11, 0], [14, 11], [10, 2], [15, 9]],
        "spark",
      ),
    );
  }
  if (stage === 2) {
    rects.push(
      ...pixels([[10, 7], [11, 8], [15, 6 + drop], [14, 5 + drop]], "danger"),
    );
  }
  return rects;
}

function hoverFrame(hookX: number): Rect[] {
  return [...rope(0, hookX, 5, 0, "accent"), ...hook(hookX, 0, "accent")];
}

function throwFrame(values: readonly number[]): Rect[] {
  const hookX = values[0] ?? 0;
  const arcY = values[1] ?? 0;
  const sag = values[2] ?? 0;
  const spark = values[5] ?? 0;
  const rects: Rect[] = [];
  for (let x = 0; x < hookX; x += 1) {
    if (x % 4 >= 2) continue;
    const t = x / hookX;
    const y = Math.round(5 + arcY * t + sag * 4 * t * (1 - t));
    rects.push({ x, y, w: 1, h: 2, tone: "accent" });
  }
  rects.push(...hook(hookX, arcY, "accent"));
  if (spark === 1) rects.push(...pixels([[56, 3], [56, 13]], "spark"));
  if (spark === 2) rects.push(...pixels([[57, 1], [58, 8], [57, 15]], "spark"));
  return rects;
}

export function sceneFrame(name: SceneName, index: number): Rect[] {
  switch (name) {
    case "status":
      return statusFrame(sceneValues(name, index));
    case "streaming":
      return streamingFrame(index);
    case "done":
      return hook(0, 0, "accent");
    case "snag":
      return snagFrame(sceneValues(name, index));
    case "logoHover":
      return hoverFrame(sceneValues(name, index)[0] ?? 0);
    case "statusCatch":
    case "statusRetry":
      return throwFrame(sceneValues(name, index));
  }
}

/** The still frame the reduced-motion setting shows. logoHover has none. */
export function sceneStillFrame(name: SceneName): Rect[] | null {
  switch (name) {
    case "status":
      return statusFrame(motion.reducedMotion.status);
    case "streaming":
      return streamingFrame(0);
    case "done":
      return sceneFrame("done", 0);
    case "snag":
      return snagFrame(motion.reducedMotion.snag);
    case "logoHover":
      return null;
    case "statusCatch":
    case "statusRetry":
      return throwFrame(motion.reducedMotion.statusCatch);
  }
}

interface ChipState {
  lit: boolean;
  jolt: boolean;
}

export function sceneChipState(name: SceneName, index: number): ChipState {
  if (name !== "statusCatch" && name !== "statusRetry") return { lit: false, jolt: false };
  const values = sceneValues(name, index);
  return { lit: (values[3] ?? 0) === 1, jolt: (values[4] ?? 0) === 1 };
}

/** The chip still frame under reduced motion; it is the statusCatch held frame. */
export function sceneStillChipState(): ChipState {
  const values = motion.reducedMotion.statusCatch;
  return { lit: (values[3] ?? 0) === 1, jolt: (values[4] ?? 0) === 1 };
}
