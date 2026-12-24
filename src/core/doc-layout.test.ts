import { describe, expect, it } from "vitest";
import {
  DOC_PAGE_PADDING,
  DOC_ZOOM_STEPS,
  canStepZoom,
  docFitPercent,
  docScale,
  fitScale,
  keptPages,
  layoutPages,
  scrollAnchor,
  scrollForAnchor,
  stepZoom,
  visiblePages,
  zoomLabel,
} from "./doc-layout";

describe("document layout math", () => {
  it("fits a page to the pane width minus padding", () => {
    expect(fitScale(600, 600 + DOC_PAGE_PADDING * 2)).toBe(1);
    expect(fitScale(600, 632)).toBe(1);
    expect(fitScale(600, 332)).toBe(0.5);
    expect(docScale("fit", 600, 332)).toBe(0.5);
    expect(docScale(150, 600, 332)).toBe(1.5);
    expect(docFitPercent(600, 632)).toBe(100);
    expect(fitScale(0, 400)).toBe(1);
  });

  it("steps through 50, 75, 100, 125, 150 and 200 percent from Fit", () => {
    expect(DOC_ZOOM_STEPS).toEqual([50, 75, 100, 125, 150, 200]);
    expect(zoomLabel("fit")).toBe("Fit");
    expect(zoomLabel(125)).toBe("125%");
    expect(stepZoom("fit", 100, 1)).toBe(125);
    expect(stepZoom("fit", 100, -1)).toBe(75);
    expect(stepZoom(75, 100, 1)).toBe(100);
    expect(stepZoom(200, 100, 1)).toBe(200);
    expect(stepZoom(50, 100, -1)).toBe(50);
    expect(canStepZoom(50, 100, -1)).toBe(false);
    expect(canStepZoom(200, 100, 1)).toBe(false);
    expect(canStepZoom("fit", 100, 1)).toBe(true);
    expect(stepZoom("fit", 30, -1)).toBe("fit");
    expect(stepZoom("fit", 30, 1)).toBe(50);
    expect(stepZoom("fit", 220, 1)).toBe("fit");
    expect(stepZoom("fit", 220, -1)).toBe(200);
  });

  it("lays pages out in order with real proportions and page gaps", () => {
    const boxes = layoutPages(
      [
        { width: 400, height: 600 },
        { width: 400, height: 300 },
      ],
      0.5,
    );
    expect(boxes).toHaveLength(2);
    expect(boxes[0]).toMatchObject({ width: 200, height: 300 });
    expect(boxes[1]).toMatchObject({ width: 200, height: 150 });
    expect(boxes[1]!.top).toBeGreaterThan(boxes[0]!.top + boxes[0]!.height);
  });

  it("draws pages within a screen of the viewport and releases those far away", () => {
    const pages = layoutPages(
      Array.from({ length: 8 }, () => ({ width: 400, height: 600 })),
      0.5,
    );
    const visible = visiblePages(pages, 0, 400);
    expect(visible).toContain(0);
    expect(visible).toContain(2);
    expect(visible).not.toContain(7);
    const kept = keptPages(pages, 0, 400);
    expect(kept[kept.length - 1]).toBeGreaterThan(visible[visible.length - 1]!);
    expect(kept).not.toContain(7);
    expect(keptPages(pages, 0, 400)).toEqual([0, 1, 2, 3, 4]);
  });

  it("keeps the same page and fraction after a relayout", () => {
    const dims = [
      { width: 400, height: 600 },
      { width: 400, height: 600 },
    ];
    const before = layoutPages(dims, 0.5);
    const anchor = scrollAnchor(before, before[1]!.top + before[1]!.height * 0.4);
    expect(anchor).toEqual({ page: 1, fraction: 0.4 });
    const after = layoutPages(dims, 0.75);
    const restored = scrollForAnchor(after, anchor);
    expect(restored).toBeCloseTo(after[1]!.top + after[1]!.height * 0.4, 5);
  });
});
