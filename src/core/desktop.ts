/**
 * `<root>/.grapple/desktop.json`: the curated Home desktop's pins, boxes and
 * viewport. Parsing never throws; a missing or broken file means the empty
 * desktop. Pure: pins are data and never touch files.
 */

import type { View } from "./canvas";
import { isRecord } from "./is-record";
import { parseBox, parseViewport } from "./layout";
import type { Box } from "./layout";

export interface DesktopPin {
  path: string;
  x: number;
  y: number;
}

export interface DesktopFile {
  version: 1;
  pins: DesktopPin[];
  boxes: Box[];
  viewport?: View;
}

export function emptyDesktop(): DesktopFile {
  return { version: 1, pins: [], boxes: [] };
}

function parsePin(value: unknown): DesktopPin | null {
  if (!isRecord(value)) return null;
  const { path, x, y } = value;
  if (
    typeof path !== "string" ||
    path.length === 0 ||
    typeof x !== "number" ||
    typeof y !== "number" ||
    !Number.isFinite(x) ||
    !Number.isFinite(y)
  ) {
    return null;
  }
  return { path, x, y };
}

export function parseDesktop(text: string): DesktopFile {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return emptyDesktop();
  }
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.pins)) {
    return emptyDesktop();
  }
  const pins = value.pins
    .map(parsePin)
    .filter((pin): pin is DesktopPin => pin !== null);
  const boxes = Array.isArray(value.boxes)
    ? value.boxes.map(parseBox).filter((box): box is Box => box !== null)
    : [];
  const desktop: DesktopFile = { version: 1, pins, boxes };
  if (value.viewport !== undefined) {
    const viewport = parseViewport(value.viewport);
    if (viewport) desktop.viewport = viewport;
  }
  return desktop;
}

export function serializeDesktop(desktop: DesktopFile): string {
  return `${JSON.stringify(
    {
      version: 1,
      pins: desktop.pins.map((pin) => ({ path: pin.path, x: pin.x, y: pin.y })),
      boxes: desktop.boxes,
      ...(desktop.viewport ? { viewport: desktop.viewport } : {}),
    },
    null,
    2,
  )}\n`;
}

export function addPin(desktop: DesktopFile, path: string, x: number, y: number): DesktopFile {
  const existing = desktop.pins.some((pin) => pin.path === path);
  const pins = existing
    ? desktop.pins.map((pin) => (pin.path === path ? { path, x, y } : pin))
    : [...desktop.pins, { path, x, y }];
  return { ...desktop, pins };
}

export function removePin(desktop: DesktopFile, path: string): DesktopFile {
  if (!desktop.pins.some((pin) => pin.path === path)) return desktop;
  return { ...desktop, pins: desktop.pins.filter((pin) => pin.path !== path) };
}

export function inside(path: string, base: string): boolean {
  return path === base || path.startsWith(`${base}/`);
}

export function renamePins(desktop: DesktopFile, from: string, to: string): DesktopFile {
  if (from === to || from.length === 0) return desktop;
  let changed = false;
  const pins = desktop.pins.map((pin) => {
    if (!inside(pin.path, from)) return pin;
    changed = true;
    return { ...pin, path: `${to}${pin.path.slice(from.length)}` };
  });
  return changed ? { ...desktop, pins } : desktop;
}

export function removePinsInside(desktop: DesktopFile, path: string): DesktopFile {
  if (path.length === 0) return desktop;
  const pins = desktop.pins.filter((pin) => !inside(pin.path, path));
  return pins.length === desktop.pins.length ? desktop : { ...desktop, pins };
}
