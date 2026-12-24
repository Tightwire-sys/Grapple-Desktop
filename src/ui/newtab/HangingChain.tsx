import { useEffect, useRef } from "react";
import {
  CHAIN_ANCHOR_AT,
  CHAIN_MIN_FLANK_W,
  CHAIN_PIXEL_SCALE,
} from "../../core/config";
import {
  CHAIN_FIXED_DT,
  HOOK_BITMAP,
  HOOK_PIVOT_X,
  HOOK_PIVOT_Y,
  HOOK_SIZE,
  LINK_FRONT,
  LINK_SIDE,
  beginDrag,
  brushChain,
  createChain,
  dragTo,
  hitTest,
  isChainAtRest,
  releaseDrag,
  stepChain,
  wakeChain,
} from "../../core/chain";
import type { ChainHit, ChainRect, ChainState, ChainWorld } from "../../core/chain";
import { useReducedMotion } from "../brand/ScenePlayer";
import { createFrameQueue } from "../raf-queue";

interface ChainColors {
  accent: string;
  accentBright: string;
  chain: string;
  chainHi: string;
}

function readColors(card: HTMLElement): ChainColors {
  const styles = getComputedStyle(card);
  return {
    accent: styles.getPropertyValue("--accent").trim(),
    accentBright: styles.getPropertyValue("--accent-bright").trim(),
    chain: styles.getPropertyValue("--chain").trim(),
    chainHi: styles.getPropertyValue("--chain-hi").trim(),
  };
}

/**
 * The New tab's hanging pixel chain canvas. It measures the card and its left
 * flank, runs the pure core at a fixed 60 Hz, and owns only the DOM bits:
 * the canvas, the loop, the listeners, the collider jolts and the drawing.
 */
export default function HangingChain({ active }: { active: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stateRef = useRef<ChainState | null>(null);
  const gentledRef = useRef(false);
  const reduced = useReducedMotion();

  useEffect(() => {
    const canvas = canvasRef.current;
    const card = canvas?.parentElement;
    if (!canvas || !card || !active || reduced) return;

    let disposed = false;
    let ctx: CanvasRenderingContext2D | null = null;
    let state: ChainState | null = stateRef.current;
    let colliderEls: Element[] = [];
    let colors = readColors(card);
    let visible = false;
    let gridW = 0;
    let gridH = 0;
    let rafId: number | null = null;
    let lastTime = 0;
    let accumulator = 0;
    let hovering = false;
    let prevPointerX = -999;
    let prevPointerY = -999;
    let capturedPointerId: number | null = null;
    const joltTimers = new Map<Element, number>();
    const world: ChainWorld = { anchorX: 0, anchorY: 0, gridW: 0, gridH: 0, colliders: [] };

    function ensureContext(): CanvasRenderingContext2D | null {
      if (ctx) return ctx;
      const next = canvas!.getContext("2d");
      if (!next) return null;
      next.imageSmoothingEnabled = false;
      ctx = next;
      return ctx;
    }

    function stopLoop(): void {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    }

    function measure(): boolean {
      const cardRect = card!.getBoundingClientRect();
      const col = card!.querySelector(".rd-newtab-col");
      const colRect = col?.getBoundingClientRect();
      const flank = colRect ? colRect.left - cardRect.left : 0;
      if (cardRect.width <= 0 || cardRect.height <= 0 || flank < CHAIN_MIN_FLANK_W) {
        visible = false;
        canvas!.style.display = "none";
        stopLoop();
        return false;
      }
      const context = ensureContext();
      if (!context) {
        visible = false;
        canvas!.style.display = "none";
        stopLoop();
        return false;
      }
      visible = true;
      canvas!.style.display = "block";
      gridW = Math.max(1, Math.ceil(cardRect.width / CHAIN_PIXEL_SCALE));
      gridH = Math.max(1, Math.ceil(cardRect.height / CHAIN_PIXEL_SCALE));
      if (canvas!.width !== gridW || canvas!.height !== gridH) {
        canvas!.width = gridW;
        canvas!.height = gridH;
        context.imageSmoothingEnabled = false;
      }
      world.anchorX = Math.round(flank * CHAIN_ANCHOR_AT) / CHAIN_PIXEL_SCALE;
      world.anchorY = 0;
      world.gridW = gridW;
      world.gridH = gridH;

      const elements: Element[] = [];
      const rects: ChainRect[] = [];
      card!.querySelectorAll("[data-chain-collider]").forEach((element) => {
        const box = element.getBoundingClientRect();
        if (box.width <= 0 || box.height <= 0) return;
        elements.push(element);
        rects.push({
          left: (box.left - cardRect.left) / CHAIN_PIXEL_SCALE,
          right: (box.right - cardRect.left) / CHAIN_PIXEL_SCALE,
          top: (box.top - cardRect.top) / CHAIN_PIXEL_SCALE,
          bottom: (box.bottom - cardRect.top) / CHAIN_PIXEL_SCALE,
        });
      });
      colliderEls = elements;
      world.colliders = rects;
      colors = readColors(card!);
      return true;
    }

    function drawRotatedSprite(
      spriteRows: readonly string[],
      cx: number,
      cy: number,
      pivotX: number,
      pivotY: number,
      angle: number,
      colorMap: Record<string, string>,
    ): void {
      const context = ctx;
      if (!context) return;
      const h = spriteRows.length;
      const w = spriteRows[0]?.length ?? 0;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const corners = [
        [-pivotX, -pivotY],
        [w - pivotX, -pivotY],
        [-pivotX, h - pivotY],
        [w - pivotX, h - pivotY],
      ];
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const [dx, dy] of corners) {
        const rx = dx! * cos - dy! * sin + cx;
        const ry = dx! * sin + dy! * cos + cy;
        if (rx < minX) minX = rx;
        if (rx > maxX) maxX = rx;
        if (ry < minY) minY = ry;
        if (ry > maxY) maxY = ry;
      }
      const x0 = Math.max(0, Math.floor(minX) - 1);
      const x1 = Math.min(gridW - 1, Math.ceil(maxX) + 1);
      const y0 = Math.max(0, Math.floor(minY) - 1);
      const y1 = Math.min(gridH - 1, Math.ceil(maxY) + 1);
      for (let py = y0; py <= y1; py += 1) {
        const dy = py + 0.5 - cy;
        for (let px = x0; px <= x1; px += 1) {
          const dx = px + 0.5 - cx;
          const sx = Math.floor(dx * cos + dy * sin + pivotX);
          const sy = Math.floor(-dx * sin + dy * cos + pivotY);
          if (sx >= 0 && sx < w && sy >= 0 && sy < h) {
            const ch = spriteRows[sy]?.[sx] ?? "";
            const fill = colorMap[ch];
            if (fill) {
              context.fillStyle = fill;
              context.fillRect(px, py, 1, 1);
            }
          }
        }
      }
    }

    function drawRotatedHook(cx: number, cy: number, angle: number): void {
      const context = ctx;
      if (!context) return;
      const color =
        hovering || (state?.draggingIndex ?? -1) !== -1 ? colors.accentBright : colors.accent;
      if (!color) return;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const r = 16;
      const x0 = Math.max(0, Math.floor(cx - r));
      const x1 = Math.min(gridW - 1, Math.ceil(cx + r));
      const y0 = Math.max(0, Math.floor(cy - r));
      const y1 = Math.min(gridH - 1, Math.ceil(cy + r));
      context.fillStyle = color;
      for (let py = y0; py <= y1; py += 1) {
        const dy = py + 0.5 - cy;
        for (let px = x0; px <= x1; px += 1) {
          const dx = px + 0.5 - cx;
          const sx = Math.floor(dx * cos + dy * sin + HOOK_PIVOT_X);
          const sy = Math.floor(-dx * sin + dy * cos + HOOK_PIVOT_Y);
          if (
            sx >= 0 &&
            sx < HOOK_SIZE &&
            sy >= 0 &&
            sy < HOOK_SIZE &&
            HOOK_BITMAP[sy]?.[sx] === 1
          ) {
            context.fillRect(px, py, 1, 1);
          }
        }
      }
    }

    function drawSparks(): void {
      const context = ctx;
      if (!context || !state) return;
      for (const spark of state.sparks) {
        const frame = spark.age < spark.maxAge * 0.5 ? 1 : 2;
        const color = frame === 1 ? colors.accentBright : colors.accent;
        if (!color) continue;
        context.fillStyle = color;
        if (frame === 1) {
          context.fillRect(spark.x - 2, spark.y - 2, 1, 1);
          context.fillRect(spark.x + 2, spark.y + 2, 1, 1);
          context.fillRect(spark.x - 2, spark.y + 1, 1, 1);
        } else {
          context.fillRect(spark.x - 4, spark.y - 4, 1, 1);
          context.fillRect(spark.x + 3, spark.y - 1, 1, 1);
          context.fillRect(spark.x - 3, spark.y + 4, 1, 1);
        }
      }
    }

    function render(): void {
      const context = ctx;
      if (!context || !visible || !state) return;
      context.clearRect(0, 0, gridW, gridH);

      const ax = Math.round(world.anchorX);
      const ay = Math.round(world.anchorY);
      if (colors.chain) {
        context.fillStyle = colors.chain;
        context.fillRect(ax - 3, ay, 7, 1);
        context.fillRect(ax - 2, ay + 1, 5, 1);
      }
      if (colors.chainHi) {
        context.fillStyle = colors.chainHi;
        context.fillRect(ax - 1, ay + 2, 3, 1);
      }

      const linkColors: Record<string, string> = { "#": colors.chain, "*": colors.chainHi };
      const endLinkColors: Record<string, string> = {
        "#": colors.accent,
        "*": colors.accentBright,
      };
      for (let i = 0; i < state.nodes.length - 1; i += 1) {
        const a = state.nodes[i]!;
        const b = state.nodes[i + 1]!;
        const mx = (a.x + b.x) * 0.5;
        const my = (a.y + b.y) * 0.5;
        const ang = Math.atan2(b.y - a.y, b.x - a.x) - Math.PI / 2;
        const sprite = i % 2 === 0 ? LINK_FRONT : LINK_SIDE;
        const palette = i === state.nodes.length - 2 ? endLinkColors : linkColors;
        drawRotatedSprite(
          sprite,
          mx,
          my,
          (sprite[0]?.length ?? 0) * 0.5,
          sprite.length * 0.5,
          ang,
          palette,
        );
      }

      const tip = state.nodes[state.nodes.length - 1]!;
      drawRotatedHook(tip.x, tip.y, state.hookAngle);
      drawSparks();
    }

    function jolt(hit: ChainHit): void {
      if (!hit.jolt) return;
      const element = colliderEls[hit.rectIndex];
      if (!element) return;
      const cls =
        hit.side === "right"
          ? "is-jolt-right"
          : hit.side === "left"
            ? "is-jolt-left"
            : "is-jolt-down";
      element.classList.remove("is-jolt-right", "is-jolt-left", "is-jolt-down");
      void (element as HTMLElement).offsetWidth;
      element.classList.add(cls);
      const existing = joltTimers.get(element);
      if (existing !== undefined) window.clearTimeout(existing);
      const timer = window.setTimeout(() => {
        joltTimers.delete(element);
        element.classList.remove(cls);
      }, 115);
      joltTimers.set(element, timer);
    }

    function wake(): void {
      if (
        disposed ||
        !visible ||
        !state ||
        document.hidden ||
        card!.closest("[hidden]") !== null
      ) {
        return;
      }
      wakeChain(state);
      if (rafId === null) {
        lastTime = performance.now();
        accumulator = 0;
        rafId = requestAnimationFrame(loop);
      }
    }

    function loop(now: number): void {
      if (disposed || !state || !visible) {
        rafId = null;
        return;
      }
      const dt = Math.min(0.05, (now - lastTime) / 1000);
      lastTime = now;
      accumulator += dt;
      while (accumulator >= CHAIN_FIXED_DT) {
        const hits = stepChain(state, world, now);
        for (const hit of hits) jolt(hit);
        accumulator -= CHAIN_FIXED_DT;
      }
      render();
      if (isChainAtRest(state)) {
        rafId = null;
        return;
      }
      rafId = requestAnimationFrame(loop);
    }

    function applyLayout(_initial: boolean): void {
      if (card!.closest("[hidden]") !== null) {
        visible = false;
        canvas!.style.display = "none";
        stopLoop();
        return;
      }
      const ok = measure();
      if (!ok) return;
      if (!state || state.nodes.length === 0) {
        state = createChain(world, { gentle: !gentledRef.current });
        gentledRef.current = true;
        stateRef.current = state;
      } else {
        const dx = world.anchorX - state.nodes[0]!.x;
        const dy = world.anchorY - state.nodes[0]!.y;
        for (const node of state.nodes) {
          node.x += dx;
          node.oldX += dx;
          node.y += dy;
          node.oldY += dy;
        }
      }
      render();
      wake();
    }

    const queue = createFrameQueue(() => {
      if (!disposed) applyLayout(false);
    });
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => queue.schedule());
    observer?.observe(card);

    const themeObserver = new MutationObserver(() => {
      if (disposed) return;
      colors = readColors(card!);
      if (visible) render();
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "data-accent", "data-palette"],
    });

    const schemeQuery =
      typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-color-scheme: dark)")
        : null;
    const onSchemeChange = (): void => {
      colors = readColors(card!);
      if (visible) render();
    };
    schemeQuery?.addEventListener?.("change", onSchemeChange);

    function onVisibilityChange(): void {
      if (disposed) return;
      if (document.hidden) {
        stopLoop();
      } else {
        applyLayout(false);
      }
    }
    document.addEventListener("visibilitychange", onVisibilityChange);

    function pointerCoords(event: PointerEvent): { gx: number; gy: number } {
      const bounds = card!.getBoundingClientRect();
      return {
        gx: (event.clientX - bounds.left) / CHAIN_PIXEL_SCALE,
        gy: (event.clientY - bounds.top) / CHAIN_PIXEL_SCALE,
      };
    }

    function onPointerDown(event: PointerEvent): void {
      if (!visible || !state || event.button !== 0) return;
      if (document.hidden || card!.closest("[hidden]") !== null) return;
      const { gx, gy } = pointerCoords(event);
      const index = beginDrag(state, gx, gy);
      if (index === -1) return;
      prevPointerX = gx;
      prevPointerY = gy;
      hovering = true;
      card!.classList.add("is-chain-hover", "is-chain-drag");
      capturedPointerId = event.pointerId;
      const target = card as HTMLElement & {
        setPointerCapture?: (id: number) => void;
      };
      if (typeof target.setPointerCapture === "function") {
        try {
          target.setPointerCapture(event.pointerId);
        } catch {
          // A pointer that already ended cannot be captured.
        }
      }
      event.preventDefault();
      wake();
    }

    function onPointerMove(event: PointerEvent): void {
      if (!visible || !state) return;
      const { gx, gy } = pointerCoords(event);
      if (prevPointerX === -999) {
        prevPointerX = gx;
        prevPointerY = gy;
      }
      const vx = gx - prevPointerX;
      const vy = gy - prevPointerY;
      prevPointerX = gx;
      prevPointerY = gy;
      if (state.draggingIndex !== -1) {
        dragTo(state, gx, gy, vx, vy);
        wake();
        return;
      }
      const hit = hitTest(state, gx, gy) !== -1;
      if (hit !== hovering) {
        hovering = hit;
        card!.classList.toggle("is-chain-hover", hovering);
        render();
      }
      if (brushChain(state, gx, gy, vx, vy)) wake();
    }

    function onPointerUp(): void {
      if (!state || state.draggingIndex === -1) return;
      releaseDrag(state);
      card!.classList.remove("is-chain-drag");
      if (capturedPointerId !== null) {
        const target = card as HTMLElement & {
          releasePointerCapture?: (id: number) => void;
        };
        if (typeof target.releasePointerCapture === "function") {
          try {
            target.releasePointerCapture(capturedPointerId);
          } catch {
            // The pointer may already be released.
          }
        }
        capturedPointerId = null;
      }
      wake();
    }

    card.addEventListener("pointerdown", onPointerDown, { passive: false });
    card.addEventListener("pointermove", onPointerMove, { passive: true });
    card.addEventListener("pointerup", onPointerUp, { passive: true });
    card.addEventListener("pointercancel", onPointerUp, { passive: true });

    applyLayout(true);

    return () => {
      disposed = true;
      queue.cancel();
      stopLoop();
      observer?.disconnect();
      themeObserver.disconnect();
      schemeQuery?.removeEventListener?.("change", onSchemeChange);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      card.removeEventListener("pointerdown", onPointerDown);
      card.removeEventListener("pointermove", onPointerMove);
      card.removeEventListener("pointerup", onPointerUp);
      card.removeEventListener("pointercancel", onPointerUp);
      for (const timer of joltTimers.values()) window.clearTimeout(timer);
      joltTimers.clear();
      for (const element of colliderEls) {
        element.classList.remove("is-jolt-right", "is-jolt-left", "is-jolt-down");
      }
      card.classList.remove("is-chain-hover", "is-chain-drag");
      if (capturedPointerId !== null) {
        const target = card as HTMLElement & {
          releasePointerCapture?: (id: number) => void;
        };
        if (typeof target.releasePointerCapture === "function") {
          try {
            target.releasePointerCapture(capturedPointerId);
          } catch {
            // The pointer may already be released.
          }
        }
        capturedPointerId = null;
      }
    };
  }, [active, reduced]);

  return <canvas ref={canvasRef} className="rd-chain" aria-hidden="true" />;
}
