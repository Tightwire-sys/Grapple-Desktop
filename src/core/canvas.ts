/**
 * The Files desktop canvas: a 3,200 × 2,000 surface with the origin at its
 * centre, and the view onto it. Screen and canvas units meet here, and only
 * here. Pure: no DOM.
 */

import type { DesktopBounds } from "./layout";

export interface Point {
  x: number;
  y: number;
}

interface Size {
  width: number;
  height: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The canvas point at the window's top-left, and the scale. */
export interface View {
  x: number;
  y: number;
  zoom: number;
}

export const CANVAS_HALF_W = 800;
export const CANVAS_HALF_H = 1200;
export const CANVAS_BOUNDS: DesktopBounds = {
  left: -CANVAS_HALF_W,
  top: -CANVAS_HALF_H,
  right: CANVAS_HALF_W,
  bottom: CANVAS_HALF_H,
};
/** The dot grid step, in canvas units. */
export const GRID = 16;
export const ZOOM_MIN = 0.4;
export const ZOOM_MAX = 2;
export const ZOOM_STEPS = [0.4, 0.5, 0.67, 0.8, 1, 1.25, 1.5, 2];
export const DEFAULT_VIEW: View = { x: 0, y: 0, zoom: 1 };
const FIT_MARGIN = 48;


function finite(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

/** The lowest zoom that still shows the whole desktop, never above 100%. */
export function zoomFloor(viewport: Size): number {
  const needed = Math.max(
    viewport.width / (2 * CANVAS_HALF_W),
    viewport.height / (2 * CANVAS_HALF_H),
  );
  return Math.min(1, Math.max(ZOOM_MIN, finite(needed, ZOOM_MIN)));
}

export function clampZoom(zoom: number, viewport?: Size): number {
  const floor = viewport ? zoomFloor(viewport) : ZOOM_MIN;
  return Math.min(ZOOM_MAX, Math.max(floor, finite(zoom, 1)));
}

export function toCanvas(point: Point, view: View): Point {
  return { x: point.x / view.zoom + view.x, y: point.y / view.zoom + view.y };
}

export function toScreen(point: Point, view: View): Point {
  return { x: (point.x - view.x) * view.zoom, y: (point.y - view.y) * view.zoom };
}

function clampAxis(value: number, viewSize: number, half: number): number {
  if (viewSize >= 2 * half) return -viewSize / 2;
  return Math.min(Math.max(value, -half), half - viewSize);
}

/**
 * Keeps the view over the canvas: no blank space past any edge. When the view
 * is bigger than the canvas on an axis, centres the canvas on that axis.
 */
export function clampView(view: View, viewport: Size): View {
  const zoom = clampZoom(view.zoom, viewport);
  return {
    x: clampAxis(finite(view.x, 0), viewport.width / zoom, CANVAS_HALF_W),
    y: clampAxis(finite(view.y, 0), viewport.height / zoom, CANVAS_HALF_H),
    zoom,
  };
}

/** `anchor` is a screen point whose canvas point must stay put. */
export function zoomAt(view: View, anchor: Point, zoom: number, viewport?: Size): View {
  const next = clampZoom(zoom, viewport);
  const point = toCanvas(anchor, view);
  const moved = { x: point.x - anchor.x / next, y: point.y - anchor.y / next, zoom: next };
  return viewport ? clampView(moved, viewport) : moved;
}

export function panBy(view: View, delta: Point, viewport: Size): View {
  return clampView(
    { x: view.x + delta.x / view.zoom, y: view.y + delta.y / view.zoom, zoom: view.zoom },
    viewport,
  );
}

/** One step up or down the zoom ladder, around the middle of the viewport. */
export function stepZoom(view: View, direction: 1 | -1, viewport: Size): View {
  const zoom =
    direction > 0
      ? (ZOOM_STEPS.find((step) => step > view.zoom + 0.001) ?? ZOOM_MAX)
      : ([...ZOOM_STEPS].reverse().find((step) => step < view.zoom - 0.001) ??
        zoomFloor(viewport));
  return zoomAt(view, { x: viewport.width / 2, y: viewport.height / 2 }, zoom, viewport);
}

/**
 * The first view of a folder: the items' centre at 100%, or the canvas origin
 * when there is nothing to frame.
 */
export function centredView(rects: Rect[], viewport: Size): View {
  const x = rects.length === 0 ? 0 : (Math.min(...rects.map((r) => r.x)) + Math.max(...rects.map((r) => r.x + r.w))) / 2;
  const y = rects.length === 0 ? 0 : (Math.min(...rects.map((r) => r.y)) + Math.max(...rects.map((r) => r.y + r.h))) / 2;
  return clampView({ x: x - viewport.width / 2, y: y - viewport.height / 2, zoom: 1 }, viewport);
}

/** A screen length in canvas units, so an 8px band stays 8px at every zoom. */
export function screenLength(px: number, view: View): number {
  return toCanvas({ x: px, y: 0 }, view).x - toCanvas({ x: 0, y: 0 }, view).x;
}

interface GridStyle {
  backgroundImage: string;
  backgroundSize: string;
  backgroundPosition: string;
}

function devicePixel(value: number, pixelRatio: number): number {
  const ratio = Number.isFinite(pixelRatio) && pixelRatio > 0 ? pixelRatio : 1;
  return Math.round(value * ratio) / ratio;
}

/**
 * The viewport's dot grid, moved and scaled to sit on the canvas. The step is
 * 16 units, doubled below 75%, quadrupled below 35% and eightfold below 20%,
 * so the dots never crowd when zoomed far out. The offset is snapped to whole
 * device pixels so the dots never shimmer while panning.
 */
export function gridStyle(view: View, pixelRatio = 1): GridStyle {
  const units =
    view.zoom < 0.2 ? GRID * 8 : view.zoom < 0.35 ? GRID * 4 : view.zoom < 0.75 ? GRID * 2 : GRID;
  const step = units * view.zoom;
  const radius = Math.min(1.5, Math.max(0.75, view.zoom));
  return {
    backgroundImage: `radial-gradient(var(--dot) ${radius}px, transparent ${radius}px)`,
    backgroundSize: `${step}px ${step}px`,
    backgroundPosition: `${devicePixel((GRID / 2 - view.x) * view.zoom, pixelRatio)}px ${devicePixel((GRID / 2 - view.y) * view.zoom, pixelRatio)}px`,
  };
}

/** The one transformed layer: canvas units become screen pixels here. */
export function layerTransform(view: View): string {
  return `translate(${-view.x * view.zoom}px, ${-view.y * view.zoom}px) scale(${view.zoom})`;
}

export function zoomPercent(view: View, floor: number): string {
  return `${Math.round((view.zoom / floor) * 100)}%`;
}

const WHEEL_ZOOM_STEP = 1.1;

/** A ctrl+wheel (a trackpad pinch) zooms around the pointer; a plain wheel pans. */
export function wheelView(
  view: View,
  wheel: { deltaX: number; deltaY: number; ctrlKey: boolean },
  point: Point,
  viewport: Size,
): View {
  if (wheel.ctrlKey) {
    const zoom =
      wheel.deltaY < 0 ? view.zoom * WHEEL_ZOOM_STEP : view.zoom / WHEEL_ZOOM_STEP;
    return zoomAt(view, point, zoom, viewport);
  }
  return panBy(view, { x: wheel.deltaX, y: wheel.deltaY }, viewport);
}

/** Fits every rect inside the window with a margin. Never magnifies past 100%. */
export function fitView(rects: Rect[], viewport: Size): View {
  if (rects.length === 0) return centredView([], viewport);
  const left = Math.min(...rects.map((rect) => rect.x));
  const top = Math.min(...rects.map((rect) => rect.y));
  const right = Math.max(...rects.map((rect) => rect.x + rect.w));
  const bottom = Math.max(...rects.map((rect) => rect.y + rect.h));
  const width = Math.max(1, viewport.width - FIT_MARGIN * 2);
  const height = Math.max(1, viewport.height - FIT_MARGIN * 2);
  const zoom = clampZoom(
    Math.min(1, width / Math.max(1, right - left), height / Math.max(1, bottom - top)),
    viewport,
  );
  return clampView(
    {
      x: (left + right) / 2 - viewport.width / (2 * zoom),
      y: (top + bottom) / 2 - viewport.height / (2 * zoom),
      zoom,
    },
    viewport,
  );
}


