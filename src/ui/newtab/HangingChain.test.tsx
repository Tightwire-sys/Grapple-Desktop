// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { createChain } from "../../core/chain";
import HangingChain from "./HangingChain";

vi.mock("../../core/chain", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../core/chain")>();
  return { ...actual, createChain: vi.fn(actual.createChain) };
});

const originalRaf = globalThis.requestAnimationFrame;
const originalCancel = globalThis.cancelAnimationFrame;
const originalResizeObserver = globalThis.ResizeObserver;
const originalMatchMedia = window.matchMedia;

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

function installMatchMedia(reduced: boolean): void {
  window.matchMedia = ((query: string) => ({
    matches: query.includes("prefers-reduced-motion") ? reduced : false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })) as unknown as typeof window.matchMedia;
}

function stubGeometry(flank: number): void {
  const original = Element.prototype.getBoundingClientRect;
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    if (this.classList.contains("rd-newtab")) return rect(0, 0, 1000, 700);
    if (this.classList.contains("rd-newtab-col")) return rect(flank, 0, 680, 700);
    return original.call(this);
  });
}

function stubCanvas(): { fillRect: ReturnType<typeof vi.fn>; clearRect: ReturnType<typeof vi.fn> } {
  const ctx = {
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    fillStyle: "",
    imageSmoothingEnabled: false,
  };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
    ctx as unknown as CanvasRenderingContext2D,
  );
  return { fillRect: ctx.fillRect, clearRect: ctx.clearRect };
}

function manualFrames() {
  let nextId = 0;
  const request = vi.fn((_callback: FrameRequestCallback) => {
    nextId += 1;
    return nextId;
  });
  const cancel = vi.fn();
  globalThis.requestAnimationFrame = request as unknown as typeof requestAnimationFrame;
  globalThis.cancelAnimationFrame = cancel as unknown as typeof cancelAnimationFrame;
  return { request, cancel };
}

function Harness({
  active,
  onTileClick,
}: {
  active: boolean;
  onTileClick?: () => void;
}) {
  return (
    <div className="rd-newtab">
      <HangingChain active={active} />
      <div className="rd-newtab-col">
        <button type="button" className="rd-tile" onClick={onTileClick}>
          Thesis
        </button>
      </div>
    </div>
  );
}

afterEach(() => {
  cleanup();
  globalThis.requestAnimationFrame = originalRaf;
  globalThis.cancelAnimationFrame = originalCancel;
  globalThis.ResizeObserver = originalResizeObserver;
  window.matchMedia = originalMatchMedia;
  vi.restoreAllMocks();
});

describe("stage 63: the hanging pixel chain component", () => {
  it("draws nothing and requests no frame under reduced motion", () => {
    installMatchMedia(true);
    stubGeometry(300);
    const frames = manualFrames();
    const context = vi.spyOn(HTMLCanvasElement.prototype, "getContext");

    render(<Harness active />);

    expect(frames.request).not.toHaveBeenCalled();
    expect(context).not.toHaveBeenCalled();
  });

  it("requests no frame while the New tab is not active", () => {
    installMatchMedia(false);
    stubGeometry(300);
    const frames = manualFrames();
    const context = vi.spyOn(HTMLCanvasElement.prototype, "getContext");

    render(<Harness active={false} />);

    expect(frames.request).not.toHaveBeenCalled();
    expect(context).not.toHaveBeenCalled();
  });

  it("draws nothing and requests no frame when the flank is under 110px", () => {
    installMatchMedia(false);
    stubGeometry(80);
    const frames = manualFrames();
    const context = vi.spyOn(HTMLCanvasElement.prototype, "getContext");

    render(<Harness active />);

    expect(frames.request).not.toHaveBeenCalled();
    expect(context).not.toHaveBeenCalled();
  });

  it("cancels its frame and removes every listener and observer on unmount", () => {
    installMatchMedia(false);
    stubGeometry(300);
    stubCanvas();
    const frames = manualFrames();
    const disconnect = vi.fn();
    const observe = vi.fn();
    globalThis.ResizeObserver = class {
      observe = observe;
      unobserve = vi.fn();
      disconnect = disconnect;
    } as unknown as typeof ResizeObserver;
    const mutationDisconnect = vi.spyOn(MutationObserver.prototype, "disconnect");

    const added: Array<{ target: EventTarget; type: string; listener: unknown }> = [];
    const removed: Array<{ target: EventTarget; type: string; listener: unknown }> = [];
    const originalAdd = EventTarget.prototype.addEventListener;
    const originalRemove = EventTarget.prototype.removeEventListener;
    const watched = (target: EventTarget) =>
      target === document ||
      (target instanceof HTMLElement && target.classList.contains("rd-newtab"));
    vi.spyOn(EventTarget.prototype, "addEventListener").mockImplementation(function (
      this: EventTarget,
      ...args: Parameters<EventTarget["addEventListener"]>
    ) {
      if (watched(this)) added.push({ target: this, type: args[0], listener: args[1] });
      return originalAdd.apply(this, args);
    });
    vi.spyOn(EventTarget.prototype, "removeEventListener").mockImplementation(function (
      this: EventTarget,
      ...args: Parameters<EventTarget["removeEventListener"]>
    ) {
      if (watched(this)) removed.push({ target: this, type: args[0], listener: args[1] });
      return originalRemove.apply(this, args);
    });

    const view = render(<Harness active />);
    expect(added.length).toBeGreaterThan(0);
    expect(frames.request).toHaveBeenCalled();
    expect(observe).toHaveBeenCalled();

    const pendingId = frames.request.mock.results[0]?.value as number;
    view.unmount();

    expect(frames.cancel).toHaveBeenCalledWith(pendingId);
    expect(disconnect).toHaveBeenCalled();
    expect(mutationDisconnect).toHaveBeenCalled();
    for (const listener of added) {
      expect(
        removed.some(
          (candidate) =>
            candidate.target === listener.target &&
            candidate.type === listener.type &&
            candidate.listener === listener.listener,
        ),
        `missing removeEventListener for ${listener.type}`,
      ).toBe(true);
    }
  });

  it("plays its gentle entry once per mount and resumes when the tab returns", () => {
    installMatchMedia(false);
    stubGeometry(300);
    stubCanvas();
    manualFrames();
    vi.mocked(createChain).mockClear();

    const view = render(<Harness active />);
    expect(vi.mocked(createChain)).toHaveBeenCalledTimes(1);

    view.rerender(<Harness active={false} />);
    view.rerender(<Harness active />);

    expect(vi.mocked(createChain)).toHaveBeenCalledTimes(1);
  });

  it("does not stop a click on a tile when a pointerdown misses the chain", () => {
    installMatchMedia(false);
    stubGeometry(300);
    stubCanvas();
    manualFrames();
    const onTileClick = vi.fn();

    const view = render(<Harness active onTileClick={onTileClick} />);
    const tile = view.container.querySelector(".rd-tile") as HTMLElement;
    const card = view.container.querySelector(".rd-newtab") as HTMLElement;
    const notPrevented = fireEvent.pointerDown(tile, {
      button: 0,
      clientX: 800,
      clientY: 400,
      pointerId: 1,
    });
    expect(notPrevented).toBe(true);
    expect(card.classList.contains("is-chain-drag")).toBe(false);
    fireEvent.click(tile);
    expect(onTileClick).toHaveBeenCalledTimes(1);
  });
});
