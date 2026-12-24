import { configure } from "@testing-library/react";
import { beforeEach } from "vitest";

beforeEach(async () => {
  if (typeof window === "undefined") return;
  const { resetPrefsForTests } = await import("../prefs");
  resetPrefsForTests();
});

// jsdom has no layout, and CodeMirror measures through a few APIs it lacks.
// These stubs return empty geometry; the editor still tracks text and keys.

// Grapple is a macOS app, and CodeMirror maps Mod to Cmd on a Mac.
if (typeof navigator !== "undefined") {
  Object.defineProperty(navigator, "platform", { value: "MacIntel", configurable: true });
}

if (typeof Range !== "undefined") {
  if (!Range.prototype.getClientRects) {
    Range.prototype.getClientRects = () =>
      Object.assign([], { item: () => null }) as unknown as DOMRectList;
  }
  if (!Range.prototype.getBoundingClientRect) {
    Range.prototype.getBoundingClientRect = () =>
      ({ x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, bottom: 0, right: 0 }) as DOMRect;
  }
}

if (!globalThis.ResizeObserver) {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

if (!globalThis.requestAnimationFrame) {
  // A microtask, not a timer: a panel's overlay is visible by the time an act() returns.
  let nextFrame = 0;
  const frames = new Map<number, () => void>();
  globalThis.requestAnimationFrame = ((callback: FrameRequestCallback) => {
    const id = ++nextFrame;
    frames.set(id, () => {
      frames.delete(id);
      callback(Date.now());
    });
    queueMicrotask(() => frames.get(id)?.());
    return id;
  }) as unknown as typeof requestAnimationFrame;
  globalThis.cancelAnimationFrame = ((id: number) => {
    frames.delete(id);
  }) as typeof cancelAnimationFrame;
}

if (typeof Element !== "undefined" && !Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => {};
}

configure({ asyncUtilTimeout: 15_000 });
