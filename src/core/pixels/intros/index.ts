import { STARTUP_ANIM_MS } from "../../config";
import {
  STARTUP_FRAMES,
  STARTUP_VIEW_BOX,
  logoAssembleFrame,
} from "../logo-assemble";
import type { PixelRect } from "../rects";
import * as blueprintPlot from "./blueprint-plot";
import * as keyGuard from "./key-guard";
import * as modelRelay from "./model-relay";
import * as pixelSwarm from "./pixel-swarm";
import * as receiptPrintout from "./receipt-printout";
import * as sevenHook from "./seven-hook";
import * as tumbleSlam from "./tumble-slam";
import * as winchHoist from "./winch-hoist";

export interface IntroDefinition {
  id: string;
  title: string;
  frames: number;
  viewBox: { width: number; height: number };
  durationMs: number;
  draw: (frame: number) => PixelRect[];
}

/** The alpha pool: stage 14's assembly, three Standard pack intros, then the five lab intros. */
export const INTRO_POOL: readonly IntroDefinition[] = [
  {
    id: "hook-assemble",
    title: "Grapple hook assembly",
    frames: STARTUP_FRAMES,
    viewBox: STARTUP_VIEW_BOX,
    durationMs: STARTUP_ANIM_MS,
    draw: logoAssembleFrame,
  },
  {
    id: sevenHook.id,
    title: sevenHook.title,
    frames: sevenHook.frames,
    viewBox: sevenHook.viewBox,
    durationMs: STARTUP_ANIM_MS,
    draw: sevenHook.draw,
  },
  {
    id: blueprintPlot.id,
    title: blueprintPlot.title,
    frames: blueprintPlot.frames,
    viewBox: blueprintPlot.viewBox,
    durationMs: STARTUP_ANIM_MS,
    draw: blueprintPlot.draw,
  },
  {
    id: winchHoist.id,
    title: winchHoist.title,
    frames: winchHoist.frames,
    viewBox: winchHoist.viewBox,
    durationMs: STARTUP_ANIM_MS,
    draw: winchHoist.draw,
  },
  {
    id: receiptPrintout.id,
    title: receiptPrintout.title,
    frames: receiptPrintout.frames,
    viewBox: receiptPrintout.viewBox,
    durationMs: receiptPrintout.durationMs,
    draw: receiptPrintout.draw,
  },
  {
    id: tumbleSlam.id,
    title: tumbleSlam.title,
    frames: tumbleSlam.frames,
    viewBox: tumbleSlam.viewBox,
    durationMs: tumbleSlam.durationMs,
    draw: tumbleSlam.draw,
  },
  {
    id: pixelSwarm.id,
    title: pixelSwarm.title,
    frames: pixelSwarm.frames,
    viewBox: pixelSwarm.viewBox,
    durationMs: pixelSwarm.durationMs,
    draw: pixelSwarm.draw,
  },
  {
    id: modelRelay.id,
    title: modelRelay.title,
    frames: modelRelay.frames,
    viewBox: modelRelay.viewBox,
    durationMs: modelRelay.durationMs,
    draw: modelRelay.draw,
  },
  {
    id: keyGuard.id,
    title: keyGuard.title,
    frames: keyGuard.frames,
    viewBox: keyGuard.viewBox,
    durationMs: keyGuard.durationMs,
    draw: keyGuard.draw,
  },
];

/** Pick uniformly from the pool, never repeating the last id unless the pool has one intro. */
export function pickIntro<T extends { id: string }>(
  pool: readonly T[],
  random: number,
  lastId?: string | null,
): T {
  const first = pool[0];
  if (!first) throw new Error("Cannot pick an intro from an empty pool.");
  if (pool.length === 1) return first;
  const poolHasLast =
    typeof lastId === "string" && lastId.length > 0 && pool.some((intro) => intro.id === lastId);
  const candidates = poolHasLast ? pool.filter((intro) => intro.id !== lastId) : pool;
  const clamped = Number.isFinite(random)
    ? Math.min(0.999999999, Math.max(0, random))
    : 0;
  const chosen = candidates[Math.floor(clamped * candidates.length)] ?? candidates[0];
  return chosen ?? first;
}
