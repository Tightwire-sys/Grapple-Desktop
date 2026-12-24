import { describe, expect, it, vi } from "vitest";
import {
  CHAIN_ANCHOR_AT,
  CHAIN_DAMPING,
  CHAIN_EASE_OUT_MS,
  CHAIN_FLICK,
  CHAIN_GRAVITY,
  CHAIN_ITERATIONS,
  CHAIN_LINKS,
  CHAIN_MIN_FLANK_W,
  CHAIN_PIXEL_SCALE,
  CHAIN_RELEASE_KEEP,
  CHAIN_SEGMENT_LEN,
} from "./config";
import {
  CHAIN_FIXED_DT,
  HOOK_BITMAP,
  beginDrag,
  createChain,
  dragTo,
  flickChain,
  hitTest,
  isChainAtRest,
  releaseDrag,
  stepChain,
} from "./chain";
import type { ChainWorld } from "./chain";

function world(overrides: Partial<ChainWorld> = {}): ChainWorld {
  return {
    anchorX: 100,
    anchorY: 0,
    gridW: 400,
    gridH: 400,
    colliders: [],
    ...overrides,
  };
}

describe("chain config", () => {
  it("uses the stage 64 values from config", () => {
    expect(CHAIN_LINKS).toBe(15);
    expect(CHAIN_GRAVITY).toBe(1.9);
    expect(CHAIN_PIXEL_SCALE).toBe(2);
    expect(CHAIN_SEGMENT_LEN).toBe(6.5);
    expect(CHAIN_DAMPING).toBe(0.982);
    expect(CHAIN_ITERATIONS).toBe(12);
    expect(CHAIN_MIN_FLANK_W).toBe(110);
    expect(CHAIN_ANCHOR_AT).toBe(0.52);

    const state = createChain(world());
    expect(state.nodes).toHaveLength(CHAIN_LINKS + 1);
    expect(state.options.gravity).toBe(CHAIN_GRAVITY);
    expect(state.options.links).toBe(CHAIN_LINKS);
  });
});

describe("chain physics", () => {
  it("hangs from its anchor with links within 6% of CHAIN_SEGMENT_LEN after 600 steps", () => {
    const w = world();
    const state = createChain(w);
    for (let step = 0; step < 600; step += 1) {
      stepChain(state, w, step * 16.7);
    }
    for (let i = 1; i < state.nodes.length; i += 1) {
      const a = state.nodes[i - 1]!;
      const b = state.nodes[i]!;
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      expect(Math.abs(length - CHAIN_SEGMENT_LEN) / CHAIN_SEGMENT_LEN).toBeLessThan(0.06);
    }
    const tip = state.nodes[state.nodes.length - 1]!;
    expect(tip.y).toBeGreaterThan(w.anchorY);
  });

  it("runs the constraint pass exactly CHAIN_ITERATIONS times a step", () => {
    const w = world();
    const state = createChain(w, { links: 2 });
    const hypot = vi.spyOn(Math, "hypot");
    try {
      stepChain(state, w, 0);
      const links = state.nodes.length - 1;
      // Each pass measures every link; the auto-sleep energy check measures each node.
      expect(hypot).toHaveBeenCalledTimes(links * CHAIN_ITERATIONS + links);
    } finally {
      hypot.mockRestore();
    }
  });

  it("does not push any node out of a collider while dragging", () => {
    const collider = { id: "card", left: 40, right: 100, top: 60, bottom: 140 };
    const w = world({ anchorX: 50, anchorY: 0, colliders: [collider] });
    const state = createChain(w);
    const tip = state.nodes[state.nodes.length - 1]!;
    const hookX = tip.x - Math.sin(state.hookAngle) * 7;
    const hookY = tip.y + Math.cos(state.hookAngle) * 7;
    expect(beginDrag(state, hookX, hookY)).toBe(state.nodes.length - 1);
    dragTo(state, 60, 90, 1, 0);
    for (let step = 0; step < 5; step += 1) {
      const hits = stepChain(state, w, step * 16.7);
      expect(hits.some((hit) => hit.rectIndex === 0)).toBe(false);
    }
    expect(tip.x).toBeGreaterThan(collider.left);
    expect(tip.x).toBeLessThan(collider.right);
    expect(tip.y).toBeGreaterThan(collider.top);
    expect(tip.y).toBeLessThan(collider.bottom);
  });

  it("eases a released node out of a collider over CHAIN_EASE_OUT_MS without a jolt", () => {
    const collider = { id: "card", left: 45, right: 100, top: 80, bottom: 120 };
    const w = world({ anchorX: 50, anchorY: 0, colliders: [collider] });
    const state = createChain(w);
    const tip = state.nodes[state.nodes.length - 1]!;
    const hookX = tip.x - Math.sin(state.hookAngle) * 7;
    const hookY = tip.y + Math.cos(state.hookAngle) * 7;
    expect(beginDrag(state, hookX, hookY)).toBe(state.nodes.length - 1);
    releaseDrag(state);
    const inside = () =>
      tip.x > collider.left &&
      tip.x < collider.right &&
      tip.y > collider.top &&
      tip.y < collider.bottom;
    expect(inside()).toBe(true);

    const steps = Math.ceil(CHAIN_EASE_OUT_MS / (CHAIN_FIXED_DT * 1000));
    for (let step = 0; step < steps; step += 1) {
      const hits = stepChain(state, w, step * 16.7);
      expect(hits.some((hit) => hit.jolt)).toBe(false);
    }
    expect(inside()).toBe(false);
  });

  it("keeps CHAIN_RELEASE_KEEP of the drag velocity when letting go", () => {
    const w = world();
    const state = createChain(w);
    const tip = state.nodes[state.nodes.length - 1]!;
    const hookX = tip.x - Math.sin(state.hookAngle) * 7;
    const hookY = tip.y + Math.cos(state.hookAngle) * 7;
    expect(beginDrag(state, hookX, hookY)).toBe(state.nodes.length - 1);
    dragTo(state, tip.x + 2, tip.y - 1, 2, -1);
    releaseDrag(state);
    expect(tip.x - tip.oldX).toBeCloseTo(2 * CHAIN_RELEASE_KEEP);
    expect(tip.y - tip.oldY).toBeCloseTo(-1 * CHAIN_RELEASE_KEEP);
  });

  it("uses CHAIN_FLICK as the default flick strength", () => {
    const state = createChain(world());
    const tip = state.nodes[state.nodes.length - 1]!;
    const before = tip.x;
    flickChain(state);
    expect(tip.x - tip.oldX).toBeCloseTo(CHAIN_FLICK);
    expect(before).toBe(tip.x);
  });

  it("moves a node out of a rectangle and reports the side it hit", () => {
    const collider = { id: "card", left: 45, right: 100, top: 80, bottom: 120 };
    const w = world({
      anchorX: 50,
      anchorY: 0,
      colliders: [collider],
    });
    const state = createChain(w);
    const tip = state.nodes[state.nodes.length - 1]!;
    expect(tip.x).toBeGreaterThan(collider.left);
    expect(tip.x).toBeLessThan(collider.right);
    expect(tip.y).toBeGreaterThan(collider.top);
    expect(tip.y).toBeLessThan(collider.bottom);

    const hits = stepChain(state, w, 16.7);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.some((hit) => hit.side === "right")).toBe(true);
    const inside = (node: { x: number; y: number }) =>
      node.x > collider.left &&
      node.x < collider.right &&
      node.y > collider.top &&
      node.y < collider.bottom;
    expect(inside(tip)).toBe(false);
  });

  it("turns the rest test true after settling and false after a flick", () => {
    const w = world();
    const state = createChain(w);
    for (let step = 0; step < 4000 && !isChainAtRest(state); step += 1) {
      stepChain(state, w, step * 16.7);
    }
    expect(isChainAtRest(state)).toBe(true);
    flickChain(state);
    expect(isChainAtRest(state)).toBe(false);
    stepChain(state, w, 2000);
    expect(isChainAtRest(state)).toBe(false);
  });

  it("hits the hook when the pointer is on it and starts a drag", () => {
    const state = createChain(world(), { gentle: false });
    const tip = state.nodes[state.nodes.length - 1]!;
    const hookX = tip.x - Math.sin(state.hookAngle) * 7;
    const hookY = tip.y + Math.cos(state.hookAngle) * 7;
    expect(hitTest(state, hookX, hookY)).toBe(state.nodes.length - 1);
    expect(beginDrag(state, hookX, hookY)).toBe(state.nodes.length - 1);
    expect(state.draggingIndex).toBe(state.nodes.length - 1);
  });
});

describe("the hook bitmap", () => {
  it("is the prototype's rows rotated 90 degrees clockwise (newX = 15 - y, newY = x)", () => {
    // Row 4 is ".###............": x = 1,2,3 -> newX = 11, newY = 1,2,3.
    expect(HOOK_BITMAP[1]?.[11]).toBe(1);
    expect(HOOK_BITMAP[2]?.[11]).toBe(1);
    expect(HOOK_BITMAP[3]?.[11]).toBe(1);
    // Row 5 is "##.##########...": x = 0,1,3..12 -> newX = 10, newY = 0,1,3..12.
    expect(HOOK_BITMAP[0]?.[10]).toBe(1);
    expect(HOOK_BITMAP[1]?.[10]).toBe(1);
    expect(HOOK_BITMAP[3]?.[10]).toBe(1);
    expect(HOOK_BITMAP[12]?.[10]).toBe(1);
    expect(HOOK_BITMAP[2]?.[10]).toBe(0);
    // Row 13 is "...........###..": x = 11,12,13 -> newX = 2, newY = 11,12,13.
    expect(HOOK_BITMAP[11]?.[2]).toBe(1);
    expect(HOOK_BITMAP[12]?.[2]).toBe(1);
    expect(HOOK_BITMAP[13]?.[2]).toBe(1);
    // Row 0 is empty, so the rightmost column (newX = 15) is empty.
    for (let y = 0; y < 16; y += 1) {
      expect(HOOK_BITMAP[y]?.[15]).toBe(0);
    }
  });
});
