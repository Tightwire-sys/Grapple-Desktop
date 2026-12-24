/**
 * The New tab's hanging pixel chain (row PC), pure and testable.
 * Ported literally from docs/prototypes/pixel-chain/hanging-pixel-chain.html:
 * the rotated hook bitmap, the link sprites, the Verlet step with distance
 * constraints, collisions against rectangles and edges, the pointer wake and
 * flick, the sparks and the rest test. No DOM here; the UI passes rectangles
 * and reads its numbers from config.
 */

import {
  CHAIN_DAMPING,
  CHAIN_EASE_OUT_MS,
  CHAIN_FLICK,
  CHAIN_GRAVITY,
  CHAIN_ITERATIONS,
  CHAIN_LINKS,
  CHAIN_RELEASE_KEEP,
  CHAIN_SEGMENT_LEN,
} from "./config";

export const CHAIN_FIXED_DT = 1 / 60;
const CHAIN_CONSTRAINT_RELAXATION = 1.3;
const CHAIN_REST_FRAMES = 45;
const CHAIN_SPARK_MAX_AGE = 0.13;
const CHAIN_SPARK_THROTTLE_MS = 75;
export const HOOK_SIZE = 16;
export const HOOK_PIVOT_X = 9.5;
export const HOOK_PIVOT_Y = 1.0;

/** Exact 16x16 hook bitmap from the prototype, before rotation. */
const HOOK_ROWS_RAW = [
  "................",
  "................",
  "................",
  "................",
  ".###............",
  "##.##########...",
  "##.###########..",
  ".###.........##.",
  "..............##",
  "........##....##",
  "........####..##",
  ".........##...##",
  "..........##.##.",
  "...........###..",
  "................",
  "................",
] as const;

/** Rotated 90 degrees clockwise so the eyelet ring sits at the top. */
export const HOOK_BITMAP: readonly Uint8Array[] = Array.from(
  { length: HOOK_SIZE },
  () => new Uint8Array(HOOK_SIZE),
);
for (let y = 0; y < HOOK_SIZE; y += 1) {
  for (let x = 0; x < HOOK_SIZE; x += 1) {
    if (HOOK_ROWS_RAW[y]?.[x] === "#") {
      HOOK_BITMAP[x]![HOOK_SIZE - 1 - y] = 1;
    }
  }
}

/** Alternating pixel chain link sprites (centered at origin). */
export const LINK_FRONT = [
  ".#.",
  "#.#",
  "#.#",
  "#.#",
  "#.#",
  "#.#",
  ".#.",
] as const;
export const LINK_SIDE = ["#", "#", "*", "*", "*", "#", "#"] as const;

interface ChainNode {
  x: number;
  y: number;
  oldX: number;
  oldY: number;
  pinned: boolean;
}

export interface ChainRect {
  id?: string;
  left: number;
  right: number;
  top: number;
  bottom: number;
}

interface ChainSpark {
  x: number;
  y: number;
  age: number;
  maxAge: number;
}

export interface ChainHit {
  /** Direction the UI jolts the card: the prototype's right/left/down. */
  side: "right" | "left" | "down";
  rectIndex: number;
  nodeIndex: number;
  x: number;
  y: number;
  impact: number;
  hook: boolean;
  jolt: boolean;
}

export interface ChainWorld {
  anchorX: number;
  anchorY: number;
  gridW: number;
  gridH: number;
  colliders: ChainRect[];
}

interface ChainOptions {
  links: number;
  segmentLen: number;
  gravity: number;
  damping: number;
  iterations: number;
}

interface ChainEaseMove {
  index: number;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
}

interface ChainEase {
  elapsed: number;
  moves: ChainEaseMove[];
}

export interface ChainState {
  nodes: ChainNode[];
  hookAngle: number;
  hookAngVel: number;
  sparks: ChainSpark[];
  pointerX: number;
  pointerY: number;
  draggingIndex: number;
  pointerVelHistory: Array<{ vx: number; vy: number }>;
  restFrames: number;
  lastSparkTime: number;
  options: ChainOptions;
  colliders: ChainRect[];
  ease: ChainEase | null;
}

const DEFAULT_OPTIONS: ChainOptions = {
  links: CHAIN_LINKS,
  segmentLen: CHAIN_SEGMENT_LEN,
  gravity: CHAIN_GRAVITY,
  damping: CHAIN_DAMPING,
  iterations: CHAIN_ITERATIONS,
};

export function createChain(
  world: ChainWorld,
  options: Partial<ChainOptions> & { gentle?: boolean } = {},
): ChainState {
  const opts: ChainOptions = {
    links: options.links ?? DEFAULT_OPTIONS.links,
    segmentLen: options.segmentLen ?? DEFAULT_OPTIONS.segmentLen,
    gravity: options.gravity ?? DEFAULT_OPTIONS.gravity,
    damping: options.damping ?? DEFAULT_OPTIONS.damping,
    iterations: options.iterations ?? DEFAULT_OPTIONS.iterations,
  };
  const gentle = options.gentle === true;
  const nodes: ChainNode[] = [];
  for (let i = 0; i <= opts.links; i += 1) {
    const x = world.anchorX + (gentle ? i * 0.45 : 0);
    const y = world.anchorY + i * opts.segmentLen;
    nodes.push({
      x,
      y,
      oldX: x - (gentle ? i * 0.08 : 0),
      oldY: y,
      pinned: i === 0,
    });
  }
  return {
    nodes,
    hookAngle: 0,
    hookAngVel: 0,
    sparks: [],
    pointerX: -999,
    pointerY: -999,
    draggingIndex: -1,
    pointerVelHistory: [],
    restFrames: 0,
    lastSparkTime: 0,
    options: opts,
    colliders: world.colliders,
    ease: null,
  };
}

export function wakeChain(state: ChainState): void {
  state.restFrames = 0;
}

function spawnSpark(state: ChainState, gx: number, gy: number, now: number): void {
  if (now - state.lastSparkTime < CHAIN_SPARK_THROTTLE_MS) return;
  state.lastSparkTime = now;
  state.sparks.push({
    x: Math.round(gx),
    y: Math.round(gy),
    age: 0,
    maxAge: CHAIN_SPARK_MAX_AGE,
  });
}

export function isChainAtRest(state: ChainState): boolean {
  return state.restFrames > CHAIN_REST_FRAMES;
}

export function stepChain(state: ChainState, world: ChainWorld, now = 0): ChainHit[] {
  const hits: ChainHit[] = [];
  const { nodes, options: opts } = state;
  state.colliders = world.colliders;
  if (nodes.length < 2) return hits;

  const grav = 0.24 * opts.gravity;
  const damp = opts.damping;
  const lastIdx = nodes.length - 1;
  const draggingIndex = state.draggingIndex;

  // 1. Verlet integration
  for (let i = 1; i < nodes.length; i += 1) {
    const n = nodes[i]!;
    if (i === draggingIndex) continue;
    const vx = (n.x - n.oldX) * damp;
    const vy = (n.y - n.oldY) * damp;
    n.oldX = n.x;
    n.oldY = n.y;
    const weightMult = i === lastIdx ? 1.25 : 1.0;
    n.x += vx;
    n.y += vy + grav * weightMult;
  }

  // Pin the anchor and the dragged node.
  const anchor = nodes[0]!;
  anchor.x = world.anchorX;
  anchor.y = world.anchorY;
  anchor.oldX = world.anchorX;
  anchor.oldY = world.anchorY;

  if (draggingIndex > 0 && draggingIndex < nodes.length) {
    const dn = nodes[draggingIndex]!;
    dn.oldX = dn.x;
    dn.oldY = dn.y;
    dn.x += (state.pointerX - dn.x) * 0.55;
    dn.y += (state.pointerY - dn.y) * 0.55;
  }

  // 2. Distance constraints (the prototype's fixed number of sweeps)
  const seg = opts.segmentLen;
  for (let iter = 0; iter < opts.iterations; iter += 1) {
    for (let i = 0; i < nodes.length - 1; i += 1) {
      const a = nodes[i]!;
      const b = nodes[i + 1]!;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dist = Math.hypot(dx, dy) || 0.0001;
      // Slight over-relaxation keeps the prototype's 12 sweeps stiff enough at gravity 1.9.
      const diff = ((dist - seg) / dist) * CHAIN_CONSTRAINT_RELAXATION;
      const aLocked = a.pinned || i === draggingIndex;
      const bLocked = b.pinned || i + 1 === draggingIndex;
      if (aLocked && bLocked) continue;
      if (aLocked) {
        b.x -= dx * diff;
        b.y -= dy * diff;
      } else if (bLocked) {
        a.x += dx * diff;
        a.y += dy * diff;
      } else {
        const wA = i + 1 === lastIdx ? 0.62 : 0.5;
        const wB = 1 - wA;
        a.x += dx * diff * wA;
        a.y += dy * diff * wA;
        b.x -= dx * diff * wB;
        b.y -= dy * diff * wB;
      }
    }
  }

  if (state.ease !== null) {
    const ease = state.ease;
    ease.elapsed += CHAIN_FIXED_DT * 1000;
    const t = Math.min(1, ease.elapsed / CHAIN_EASE_OUT_MS);
    const smooth = t * t * (3 - 2 * t);
    for (const move of ease.moves) {
      const n = nodes[move.index];
      if (!n) continue;
      n.x = move.fromX + (move.toX - move.fromX) * smooth;
      n.y = move.fromY + (move.toY - move.fromY) * smooth;
      n.oldX = n.x;
      n.oldY = n.y;
    }
    if (t >= 1) state.ease = null;
  }

  // 3. Collisions (viewport bounds and UI rectangles). While dragging or
  // easing out of a collider they stay off.
  const restitution = 0.42;
  const sparkThreshold = 1.65;
  const collisionsOn = draggingIndex === -1 && state.ease === null;

  for (let i = 1; collisionsOn && i < nodes.length; i += 1) {
    const n = nodes[i]!;
    if (i === draggingIndex) continue;
    const isHook = i === lastIdx;
    const radius = isHook ? 6.5 : 1.5;
    const vx = n.x - n.oldX;
    const vy = n.y - n.oldY;

    if (n.x < radius + 1) {
      n.x = radius + 1;
      n.oldX = n.x + vx * restitution;
      if (isHook && Math.abs(vx) > sparkThreshold) spawnSpark(state, 2, n.y, now);
    }
    if (n.x > world.gridW - radius - 1) {
      n.x = world.gridW - radius - 1;
      n.oldX = n.x + vx * restitution;
      if (isHook && Math.abs(vx) > sparkThreshold) {
        spawnSpark(state, world.gridW - 3, n.y, now);
      }
    }
    if (n.y > world.gridH - radius - 2) {
      n.y = world.gridH - radius - 2;
      n.oldY = n.y + vy * restitution;
      n.oldX = n.x - vx * 0.85;
      if (isHook && Math.abs(vy) > sparkThreshold) {
        spawnSpark(state, n.x, world.gridH - 3, now);
      }
    }
    if (n.y < world.anchorY + 1) {
      n.y = world.anchorY + 1;
      n.oldY = n.y + vy * 0.35;
    }

    if (i >= nodes.length - 4) {
      for (let c = 0; c < world.colliders.length; c += 1) {
        const box = world.colliders[c]!;
        const closestX = Math.max(box.left, Math.min(n.x, box.right));
        const closestY = Math.max(box.top, Math.min(n.y, box.bottom));
        const dx = n.x - closestX;
        const dy = n.y - closestY;
        const distSq = dx * dx + dy * dy;
        if (distSq >= radius * radius) continue;

        let nx: number;
        let ny: number;
        let overlap: number;
        if (distSq < 0.001) {
          const dLeft = Math.abs(n.x - box.left);
          const dRight = Math.abs(box.right - n.x);
          const dTop = Math.abs(n.y - box.top);
          const dBot = Math.abs(box.bottom - n.y);
          const m = Math.min(dLeft, dRight, dTop, dBot);
          if (m === dLeft) {
            nx = -1;
            ny = 0;
            overlap = dLeft + radius;
          } else if (m === dRight) {
            nx = 1;
            ny = 0;
            overlap = dRight + radius;
          } else if (m === dTop) {
            nx = 0;
            ny = -1;
            overlap = dTop + radius;
          } else {
            nx = 0;
            ny = 1;
            overlap = dBot + radius;
          }
        } else {
          const dist = Math.sqrt(distSq);
          nx = dx / dist;
          ny = dy / dist;
          overlap = radius - dist;
        }

        n.x += nx * overlap;
        n.y += ny * overlap;

        const side: ChainHit["side"] = nx < -0.5 ? "right" : nx > 0.5 ? "left" : "down";
        const vn = vx * nx + vy * ny;
        let impact = 0;
        let jolt = false;
        if (vn < 0) {
          impact = -vn;
          const newVx = vx - (1 + restitution) * vn * nx;
          const newVy = vy - (1 + restitution) * vn * ny;
          n.oldX = n.x - newVx;
          n.oldY = n.y - newVy;
          if (isHook && impact > sparkThreshold) {
            spawnSpark(state, closestX, closestY, now);
            jolt = true;
            state.hookAngVel += nx * 0.14 + (Math.random() - 0.5) * 0.08;
          }
        }
        hits.push({
          side,
          rectIndex: c,
          nodeIndex: i,
          x: closestX,
          y: closestY,
          impact,
          hook: isHook,
          jolt,
        });
      }
    }
  }

  // 4. Hook pendulum orientation
  const prev = nodes[lastIdx - 1]!;
  const tip = nodes[lastIdx]!;
  const targetAngle = Math.atan2(tip.y - prev.y, tip.x - prev.x) - Math.PI / 2;
  let angleDiff = targetAngle - state.hookAngle;
  while (angleDiff > Math.PI) angleDiff -= Math.PI * 2;
  while (angleDiff < -Math.PI) angleDiff += Math.PI * 2;
  state.hookAngVel = (state.hookAngVel + angleDiff * 0.28) * 0.82;
  state.hookAngle += state.hookAngVel;

  // 5. Update sparks
  for (let i = state.sparks.length - 1; i >= 0; i -= 1) {
    const spark = state.sparks[i]!;
    spark.age += CHAIN_FIXED_DT;
    if (spark.age >= spark.maxAge) state.sparks.splice(i, 1);
  }

  // 6. Auto-sleep check
  let energy = Math.abs(state.hookAngVel);
  for (let i = 1; i < nodes.length; i += 1) {
    const n = nodes[i]!;
    energy += Math.hypot(n.x - n.oldX, n.y - n.oldY);
  }
  if (draggingIndex === -1 && state.ease === null && state.sparks.length === 0 && energy < 0.045) {
    state.restFrames += 1;
  } else {
    state.restFrames = 0;
  }

  return hits;
}

export function hitTest(state: ChainState, gx: number, gy: number): number {
  const { nodes } = state;
  if (nodes.length === 0) return -1;
  const tip = nodes[nodes.length - 1]!;
  const hookCenterX = tip.x - Math.sin(state.hookAngle) * 7;
  const hookCenterY = tip.y + Math.cos(state.hookAngle) * 7;
  if (Math.hypot(gx - hookCenterX, gy - hookCenterY) <= 13) {
    return nodes.length - 1;
  }
  for (let i = nodes.length - 2; i >= 2; i -= 1) {
    const node = nodes[i]!;
    if (Math.hypot(gx - node.x, gy - node.y) <= 6) return i;
  }
  return -1;
}

export function beginDrag(state: ChainState, gx: number, gy: number): number {
  const index = hitTest(state, gx, gy);
  if (index === -1) return -1;
  state.draggingIndex = index;
  state.pointerX = gx;
  state.pointerY = gy;
  state.pointerVelHistory = [];
  return index;
}

export function dragTo(
  state: ChainState,
  gx: number,
  gy: number,
  vx: number,
  vy: number,
): void {
  state.pointerX = gx;
  state.pointerY = gy;
  if (state.draggingIndex === -1) return;
  state.pointerVelHistory.push({ vx, vy });
  if (state.pointerVelHistory.length > 4) state.pointerVelHistory.shift();
}

export function releaseDrag(state: ChainState): void {
  const index = state.draggingIndex;
  if (index === -1) return;
  state.draggingIndex = -1;
  const history = state.pointerVelHistory;
  const node = state.nodes[index];
  if (history.length > 0 && node) {
    let avgVx = 0;
    let avgVy = 0;
    for (const entry of history) {
      avgVx += entry.vx;
      avgVy += entry.vy;
    }
    avgVx /= history.length;
    avgVy /= history.length;
    const cap = 7.5;
    const mag = Math.hypot(avgVx, avgVy);
    if (mag > cap) {
      avgVx = (avgVx / mag) * cap;
      avgVy = (avgVy / mag) * cap;
    }
    node.oldX = node.x - avgVx * CHAIN_RELEASE_KEEP;
    node.oldY = node.y - avgVy * CHAIN_RELEASE_KEEP;
  }
  const moves: ChainEaseMove[] = [];
  const last = state.nodes.length - 1;
  for (let i = 1; i < state.nodes.length; i += 1) {
    const n = state.nodes[i]!;
    const radius = i === last ? 6.5 : 1.5;
    let best: ChainEaseMove | null = null;
    let bestDistance = Infinity;
    for (const box of state.colliders) {
      if (n.x < box.left || n.x > box.right || n.y < box.top || n.y > box.bottom) continue;
      const edges = [
        { distance: n.x - box.left, x: box.left - radius, y: n.y },
        { distance: box.right - n.x, x: box.right + radius, y: n.y },
        { distance: n.y - box.top, x: n.x, y: box.top - radius },
        { distance: box.bottom - n.y, x: n.x, y: box.bottom + radius },
      ];
      for (const edge of edges) {
        if (edge.distance < bestDistance) {
          bestDistance = edge.distance;
          best = {
            index: i,
            fromX: n.x,
            fromY: n.y,
            toX: edge.x,
            toY: edge.y,
          };
        }
      }
    }
    if (best) moves.push(best);
  }
  state.ease = moves.length > 0 ? { elapsed: 0, moves } : null;
  state.pointerVelHistory = [];
  wakeChain(state);
}

/** Brush the chain gently when the pointer sweeps across it. Returns whether it touched. */
export function brushChain(
  state: ChainState,
  gx: number,
  gy: number,
  vx: number,
  vy: number,
): boolean {
  const speed = Math.hypot(vx, vy);
  if (speed <= 0.6) return false;
  let brushed = false;
  const wakeRadius = 11;
  for (let i = 2; i < state.nodes.length; i += 1) {
    const n = state.nodes[i]!;
    const d = Math.hypot(gx - n.x, gy - n.y);
    if (d < wakeRadius) {
      const falloff = 1 - d / wakeRadius;
      const pushX = Math.max(-2.6, Math.min(2.6, vx * 0.22 * falloff));
      const pushY = Math.max(-1.6, Math.min(1.6, vy * 0.14 * falloff));
      n.oldX -= pushX;
      n.oldY -= pushY;
      brushed = true;
    }
  }
  return brushed;
}

export function flickChain(state: ChainState, strength = CHAIN_FLICK): void {
  if (state.nodes.length < 2) return;
  const tip = state.nodes[state.nodes.length - 1]!;
  tip.oldX = tip.x - strength;
  tip.oldY = tip.y + strength * 0.28;
  state.hookAngVel += 0.25;
  wakeChain(state);
}
