// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import PixelArt, { pixelScale } from "./PixelArt";
import { bitmapToRects } from "../../core/pixels/rects";
import { SPRITES } from "../../core/pixels/sprites";

afterEach(cleanup);

describe("PixelArt", () => {
  it("refuses a non-integer or out-of-range scale in development", () => {
    expect(() => pixelScale(1.5)).toThrow();
    expect(() => pixelScale(0)).toThrow();
    expect(() => pixelScale(5)).toThrow();
    expect(() => pixelScale(Number.NaN)).toThrow();
    expect(pixelScale(1)).toBe(1);
    expect(pixelScale(4)).toBe(4);
  });

  it("clamps instead of throwing in production", () => {
    expect(pixelScale(1.5, false)).toBe(2);
    expect(pixelScale(0, false)).toBe(1);
    expect(pixelScale(9, false)).toBe(4);
  });

  it("draws one rect per run, at whole-pixel scale, with crisp edges", () => {
    const { container } = render(<PixelArt sprite="iconThrow" scale={2} />);
    const svg = container.querySelector("svg") as SVGSVGElement;
    expect(svg.getAttribute("shape-rendering")).toBe("crispEdges");
    expect(svg.getAttribute("aria-hidden")).toBe("true");
    expect(svg.getAttribute("width")).toBe("32");
    expect(svg.getAttribute("height")).toBe("32");
    expect(svg.querySelectorAll("rect")).toHaveLength(
      bitmapToRects(SPRITES.iconThrow).length,
    );
    for (const rect of svg.querySelectorAll("rect")) {
      expect(rect.getAttribute("fill")?.startsWith("var(--px-")).toBe(true);
    }
  });

  it("uses the title as the accessible name when one is given", () => {
    const { container } = render(<PixelArt sprite="providerClaude" title="Claude" />);
    const svg = container.querySelector("svg") as SVGSVGElement;
    expect(svg.getAttribute("role")).toBe("img");
    expect(svg.getAttribute("aria-label")).toBe("Claude");
    expect(svg.hasAttribute("aria-hidden")).toBe(false);
  });
});
