import { describe, expect, it } from "vitest";
import {
  CANVAS_BOUNDS,
  CANVAS_HALF_H,
  CANVAS_HALF_W,
  DEFAULT_VIEW,
  ZOOM_MAX,
  ZOOM_MIN,
  ZOOM_STEPS,
  centredView,
  clampView,
  clampZoom,
  fitView,
  gridStyle,
  layerTransform,
  panBy,
  screenLength,
  stepZoom,
  toCanvas,
  toScreen,
  wheelView,
  zoomAt,
  zoomFloor,
  zoomPercent,
} from "./canvas";

const VIEWPORT = { width: 800, height: 600 };

describe("screen and canvas coordinates", () => {
  it("round-trips every point through both directions", () => {
    const views = [
      DEFAULT_VIEW,
      { x: 120, y: 80, zoom: 1 },
      { x: 340, y: 1010, zoom: 0.5 },
      { x: 2000, y: 400, zoom: 2 },
    ];
    for (const view of views) {
      for (const point of [
        { x: 0, y: 0 },
        { x: 37.5, y: 812 },
        { x: 1600, y: 900 },
      ]) {
        expect(toCanvas(toScreen(point, view), view)).toEqual(point);
      }
    }
  });

  it("maps the canvas origin to the view's top-left corner", () => {
    const view = { x: 300, y: 200, zoom: 2 };
    expect(toScreen({ x: 300, y: 200 }, view)).toEqual({ x: 0, y: 0 });
    expect(toScreen({ x: 350, y: 250 }, view)).toEqual({ x: 100, y: 100 });
    expect(toCanvas({ x: 100, y: 100 }, view)).toEqual({ x: 350, y: 250 });
  });
});

describe("zooming", () => {
  it("keeps the point under the pointer fixed", () => {
    const view = { x: 120, y: 80, zoom: 1 };
    const anchor = { x: 300, y: 200 };
    const before = toCanvas(anchor, view);
    const next = zoomAt(view, anchor, 1.5);

    expect(next.zoom).toBe(1.5);
    expect(toCanvas(anchor, next)).toEqual(before);
  });

  it("clamps the zoom to 40% and 200%", () => {
    expect(clampZoom(10)).toBe(ZOOM_MAX);
    expect(clampZoom(0.01)).toBe(ZOOM_MIN);
    expect(ZOOM_MIN).toBe(0.4);
    expect(zoomAt({ x: 0, y: 0, zoom: 1 }, { x: 10, y: 10 }, 10).zoom).toBe(ZOOM_MAX);
    expect(zoomAt({ x: 0, y: 0, zoom: 1 }, { x: 10, y: 10 }, 0.01).zoom).toBe(ZOOM_MIN);
  });

  it("steps through the listed zoom levels around the viewport centre", () => {
    const one = { x: 0, y: 0, zoom: 1 };
    expect(ZOOM_STEPS).toEqual([0.4, 0.5, 0.67, 0.8, 1, 1.25, 1.5, 2]);
    // 400,300 is the centre of 800x600; 1 -> 1.25 keeps it there.
    expect(stepZoom(one, 1, VIEWPORT)).toEqual({ x: 80, y: 60, zoom: 1.25 });
    expect(stepZoom(one, -1, VIEWPORT).zoom).toBe(0.8);
  });

  it("stops at the ends of the zoom range", () => {
    const top = { x: 0, y: 0, zoom: ZOOM_MAX };
    const bottom = { x: 0, y: 0, zoom: ZOOM_MIN };
    expect(stepZoom(top, 1, VIEWPORT).zoom).toBe(ZOOM_MAX);
    expect(stepZoom(bottom, -1, VIEWPORT).zoom).toBe(zoomFloor(VIEWPORT));
  });

  it("steps all the way down to the window's floor", () => {
    let view = { x: 0, y: 0, zoom: 1 };
    for (let step = 0; step < 10; step += 1) view = stepZoom(view, -1, VIEWPORT);
    expect(view.zoom).toBe(zoomFloor(VIEWPORT));
  });

  it("uses a 1600 × 2400 canvas and a 40% zoom floor", () => {
    expect(CANVAS_HALF_W).toBe(800);
    expect(CANVAS_HALF_H).toBe(1200);
    expect(CANVAS_BOUNDS).toEqual({ left: -800, top: -1200, right: 800, bottom: 1200 });
    expect(CANVAS_BOUNDS.right - CANVAS_BOUNDS.left).toBe(1600);
    expect(CANVAS_BOUNDS.bottom - CANVAS_BOUNDS.top).toBe(2400);
    expect(ZOOM_MIN).toBe(0.4);
  });

  it("follows the window with its zoom floor, capped at 100%", () => {
    expect(zoomFloor({ width: 1200, height: 800 })).toBe(0.75);
    expect(zoomFloor({ width: 1600, height: 1000 })).toBe(1);
    expect(zoomFloor({ width: 4000, height: 2500 })).toBe(1);
  });

  it("stops stepZoom and the wheel at the window's floor", () => {
    const viewport = { width: 800, height: 600 };
    let view = { x: 0, y: 0, zoom: 1 };
    for (let step = 0; step < 10; step += 1) view = stepZoom(view, -1, viewport);
    expect(view.zoom).toBe(0.5);

    const out = wheelView(
      { x: 0, y: 0, zoom: 0.5 },
      { deltaX: 0, deltaY: 100, ctrlKey: true },
      { x: 400, y: 300 },
      viewport,
    );
    expect(out.zoom).toBe(0.5);
  });
});

describe("panning and edges", () => {
  it("moves the view by the pointer's screen delta in canvas units", () => {
    expect(panBy({ x: -100, y: -100, zoom: 1 }, { x: 30, y: -20 }, VIEWPORT)).toEqual({
      x: -70,
      y: -120,
      zoom: 1,
    });
    // Zoomed in, the same screen movement is a smaller canvas move.
    expect(panBy({ x: -100, y: -100, zoom: 2 }, { x: 30, y: -20 }, VIEWPORT)).toEqual({
      x: -85,
      y: -110,
      zoom: 2,
    });
  });

  it("stops at both canvas edges, including the negative half", () => {
    expect(panBy({ x: -40, y: -40, zoom: 1 }, { x: 40, y: 40 }, VIEWPORT)).toEqual({
      x: 0,
      y: 0,
      zoom: 1,
    });
    expect(panBy({ x: 0, y: 0, zoom: 1 }, { x: 40, y: 0 }, VIEWPORT)).toEqual({
      x: 0,
      y: 0,
      zoom: 1,
    });
    expect(clampView({ x: 99999, y: 99999, zoom: 1 }, VIEWPORT)).toEqual({
      x: CANVAS_BOUNDS.right - VIEWPORT.width,
      y: CANVAS_BOUNDS.bottom - VIEWPORT.height,
      zoom: 1,
    });
    expect(clampView({ x: -99999, y: -99999, zoom: 1 }, VIEWPORT)).toEqual({
      x: CANVAS_BOUNDS.left,
      y: CANVAS_BOUNDS.top,
      zoom: 1,
    });
  });

  it("pans across the smaller canvas and stops at its edge", () => {
    const view = panBy({ x: 0, y: 0, zoom: 1 }, { x: -400, y: -400 }, VIEWPORT);
    expect(view).toEqual({ x: -400, y: -400, zoom: 1 });
    expect(clampView(view, VIEWPORT)).toEqual(view);
    expect(panBy({ x: 0, y: 0, zoom: 1 }, { x: -20000, y: -20000 }, VIEWPORT)).toEqual({
      x: CANVAS_BOUNDS.left,
      y: CANVAS_BOUNDS.top,
      zoom: 1,
    });
  });

  it("uses the whole canvas at the current zoom when clamping", () => {
    expect(clampView({ x: 99999, y: 99999, zoom: 2 }, VIEWPORT)).toEqual({
      x: CANVAS_BOUNDS.right - VIEWPORT.width / 2,
      y: CANVAS_BOUNDS.bottom - VIEWPORT.height / 2,
      zoom: 2,
    });
  });

  it("centres the canvas on an axis where the view is bigger than the box", () => {
    const big = { width: 4000, height: 2500 };
    expect(clampView({ x: 500, y: -500, zoom: 1 }, big)).toEqual({
      x: -2000,
      y: -1250,
      zoom: 1,
    });
    expect(clampView({ x: 1600, y: 1000, zoom: 1 }, big)).toEqual({
      x: -2000,
      y: -1250,
      zoom: 1,
    });
  });

  it("keeps the view inside the canvas while zooming out", () => {
    const next = zoomAt(
      { x: CANVAS_BOUNDS.right - 800, y: CANVAS_BOUNDS.bottom - 600, zoom: 1 },
      { x: 0, y: 0 },
      0.5,
      VIEWPORT,
    );
    expect(next.x).toBeLessThanOrEqual(CANVAS_BOUNDS.right - VIEWPORT.width / 0.5);
    expect(next.y).toBeLessThanOrEqual(CANVAS_BOUNDS.bottom - VIEWPORT.height / 0.5);
  });
});

describe("fit", () => {
  it("centres the origin at 100% when there is nothing to fit", () => {
    expect(fitView([], VIEWPORT)).toEqual({ x: -400, y: -300, zoom: 1 });
  });

  it("centres a single item without magnifying it", () => {
    expect(fitView([{ x: 300, y: 500, w: 104, h: 112 }], VIEWPORT)).toEqual({
      x: -48,
      y: 256,
      zoom: 1,
    });
  });

  it("centres several items that fit at 100%", () => {
    const rects = [
      { x: 0, y: 500, w: 104, h: 112 },
      { x: 300, y: 500, w: 104, h: 112 },
    ];
    expect(fitView(rects, VIEWPORT)).toEqual({ x: -198, y: 256, zoom: 1 });
  });

  it("zooms out for items far apart, down to the window's floor", () => {
    const rects = [
      { x: 0, y: 0, w: 104, h: 112 },
      { x: 1400, y: 900, w: 104, h: 112 },
    ];
    const fit = fitView(rects, VIEWPORT);
    expect(fit.zoom).toBeGreaterThanOrEqual(ZOOM_MIN);
    expect(fit.zoom).toBeGreaterThanOrEqual(zoomFloor(VIEWPORT));
    expect(fit.zoom).toBe(Math.max(zoomFloor(VIEWPORT), 704 / 1504));
  });

  it("clamps fit to the 40% zoom floor", () => {
    const rects = [
      { x: 0, y: 0, w: 104, h: 112 },
      { x: 5000, y: 3000, w: 104, h: 112 },
    ];
    expect(fitView(rects, { width: 400, height: 300 }).zoom).toBe(ZOOM_MIN);
  });

  it("keeps every item inside the viewport with a margin", () => {
    const rects = [
      { x: -400, y: 0, w: 104, h: 112 },
      { x: -100, y: 200, w: 320, h: 200 },
      { x: 0, y: -100, w: 104, h: 112 },
    ];
    const view = fitView(rects, VIEWPORT);
    for (const rect of rects) {
      const topLeft = toScreen(rect, view);
      expect(topLeft.x).toBeGreaterThanOrEqual(0);
      expect(topLeft.y).toBeGreaterThanOrEqual(0);
      expect(topLeft.x + rect.w * view.zoom).toBeLessThanOrEqual(VIEWPORT.width);
      expect(topLeft.y + rect.h * view.zoom).toBeLessThanOrEqual(VIEWPORT.height);
    }
  });
});


describe("the layer and the readout", () => {
  it("draws one transform in screen pixels", () => {
    expect(layerTransform({ x: 60, y: 120, zoom: 1 })).toBe("translate(-60px, -120px) scale(1)");
    expect(layerTransform({ x: 10, y: 20, zoom: 2 })).toBe("translate(-20px, -40px) scale(2)");
  });

  it("shows the zoom relative to the floor as a whole percent", () => {
    expect(zoomPercent({ x: 0, y: 0, zoom: 1 }, 1)).toBe("100%");
    expect(zoomPercent({ x: 0, y: 0, zoom: 0.67 }, 1)).toBe("67%");
    expect(zoomPercent({ x: 0, y: 0, zoom: 0.4 }, 0.4)).toBe("100%");
    expect(zoomPercent({ x: 0, y: 0, zoom: 0.8 }, 0.4)).toBe("200%");
  });

  it("zooms around the pointer with ctrl+wheel, and pans otherwise", () => {
    const view = { x: -100, y: -100, zoom: 1 };
    const anchor = { x: 200, y: 100 };
    const zoomed = wheelView(view, { deltaX: 0, deltaY: -100, ctrlKey: true }, anchor, VIEWPORT);

    expect(zoomed.zoom).toBeGreaterThan(1);
    expect(toCanvas(anchor, zoomed)).toEqual(toCanvas(anchor, view));
    expect(wheelView(view, { deltaX: 20, deltaY: 30, ctrlKey: false }, anchor, VIEWPORT)).toEqual({
      x: -80,
      y: -70,
      zoom: 1,
    });
  });
});

describe("the first view of a folder", () => {
  it("centres on the items at 100%", () => {
    expect(centredView([{ x: 300, y: 500, w: 104, h: 112 }], VIEWPORT)).toEqual({
      x: -48,
      y: 256,
      zoom: 1,
    });
  });

  it("centres on the origin when there is nothing", () => {
    expect(centredView([], VIEWPORT)).toEqual({ x: -400, y: -300, zoom: 1 });
  });

  it("centres on a group of items, not on the first one", () => {
    const view = centredView(
      [
        { x: 0, y: 0, w: 104, h: 112 },
        { x: 400, y: 400, w: 104, h: 112 },
      ],
      VIEWPORT,
    );
    expect(view).toEqual({ x: -148, y: -44, zoom: 1 });
  });

  it("allows the negative coordinates a centre origin needs", () => {
    expect(centredView([{ x: -300, y: -500, w: 104, h: 112 }], VIEWPORT)).toEqual({
      x: -648,
      y: -744,
      zoom: 1,
    });
  });
});

describe("the dot grid and screen lengths", () => {
  it("moves the grid with the pan", () => {
    expect(gridStyle({ x: 0, y: 0, zoom: 1 })).toEqual({
      backgroundImage: "radial-gradient(var(--dot) 1px, transparent 1px)",
      backgroundSize: "16px 16px",
      backgroundPosition: "8px 8px",
    });
    expect(gridStyle({ x: 100, y: 50, zoom: 1 })).toEqual({
      backgroundImage: "radial-gradient(var(--dot) 1px, transparent 1px)",
      backgroundSize: "16px 16px",
      backgroundPosition: "-92px -42px",
    });
  });

  it("scales the grid with the zoom", () => {
    expect(gridStyle({ x: 100, y: 50, zoom: 2 })).toEqual({
      backgroundImage: "radial-gradient(var(--dot) 1.5px, transparent 1.5px)",
      backgroundSize: "32px 32px",
      backgroundPosition: "-184px -84px",
    });
    // Below 75% the grid skips every second dot, so the screen step stays 16px.
    expect(gridStyle({ x: 0, y: 0, zoom: 0.5 }).backgroundSize).toBe("16px 16px");
  });

  it("rounds the grid offset to whole device pixels", () => {
    const view = { x: 0.3, y: 0.3, zoom: 1 };
    expect(gridStyle(view, 1).backgroundPosition).toBe("8px 8px");
    expect(gridStyle(view, 2).backgroundPosition).toBe("7.5px 7.5px");
  });

  it("shows every second dot below 75% and every dot at 75%", () => {
    expect(gridStyle({ x: 0, y: 0, zoom: 0.74 }).backgroundSize).toBe("23.68px 23.68px");
    expect(gridStyle({ x: 0, y: 0, zoom: 0.75 }).backgroundSize).toBe("12px 12px");
  });

  it("opens the dot step to 64 units below 35% and 128 below 20%", () => {
    // 16 units at 100%, 32 below 75%, 64 below 35%, 128 below 20%.
    expect(gridStyle({ x: 0, y: 0, zoom: 0.5 }).backgroundSize).toBe("16px 16px");
    expect(gridStyle({ x: 0, y: 0, zoom: 0.3 }).backgroundSize).toBe("19.2px 19.2px");
    expect(gridStyle({ x: 0, y: 0, zoom: 0.35 }).backgroundSize).toBe("11.2px 11.2px");
    expect(gridStyle({ x: 0, y: 0, zoom: 0.15 }).backgroundSize).toBe("19.2px 19.2px");
    expect(gridStyle({ x: 0, y: 0, zoom: 0.2 }).backgroundSize).toBe("12.8px 12.8px");
  });

  it("clamps the dot radius between 0.75px and 1.5px", () => {
    expect(gridStyle({ x: 0, y: 0, zoom: 0.5 }).backgroundImage).toContain("0.75px");
    expect(gridStyle({ x: 0, y: 0, zoom: 1 }).backgroundImage).toContain("1px");
    expect(gridStyle({ x: 0, y: 0, zoom: 2 }).backgroundImage).toContain("1.5px");
  });

  it("keeps a screen length the same on screen at any zoom", () => {
    expect(screenLength(8, { x: 0, y: 0, zoom: 1 })).toBe(8);
    expect(screenLength(8, { x: 0, y: 0, zoom: 0.5 })).toBe(16);
    expect(screenLength(8, { x: 0, y: 0, zoom: 2 })).toBe(4);
  });
});
