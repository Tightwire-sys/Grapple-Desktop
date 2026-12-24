// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import WallpaperLayer, { wallpaperPattern } from "./Wallpaper";
import { DEFAULT_VIEW } from "../../core/canvas";

afterEach(cleanup);

describe("the desktop wallpaper", () => {
  it("tiles the sprite on the canvas, scaled and moved by the view", () => {
    expect(wallpaperPattern(DEFAULT_VIEW)).toEqual({
      width: 32,
      height: 32,
      transform: "translate(0 0) scale(1)",
    });
    expect(wallpaperPattern({ x: 60, y: 120, zoom: 0.5 })).toEqual({
      width: 32,
      height: 32,
      transform: "translate(-30 -60) scale(0.5)",
    });
  });

  it("draws only line and line2, never a colour", () => {
    const { container } = render(<WallpaperLayer wallpaper="topo" view={DEFAULT_VIEW} />);
    const rects = container.querySelectorAll("pattern rect");
    expect(rects.length).toBeGreaterThan(0);
    for (const rect of rects) {
      expect(["var(--px-line)", "var(--px-line2)"]).toContain(rect.getAttribute("fill"));
    }
  });

  it("follows a pan and a zoom", () => {
    const first = render(<WallpaperLayer wallpaper="crosshair" view={DEFAULT_VIEW} />);
    const pattern = (): Element => first.container.querySelector("pattern") as Element;
    expect(pattern().getAttribute("patternTransform")).toBe("translate(0 0) scale(1)");

    first.rerender(<WallpaperLayer wallpaper="crosshair" view={{ x: 64, y: 32, zoom: 2 }} />);
    expect(pattern().getAttribute("patternTransform")).toBe("translate(-128 -64) scale(2)");
  });

  it("draws nothing for the dot grid, which keeps its own crisp layer", () => {
    const { container } = render(<WallpaperLayer wallpaper="dot" view={DEFAULT_VIEW} />);
    expect(container.querySelector("svg")).toBeNull();
  });
});
