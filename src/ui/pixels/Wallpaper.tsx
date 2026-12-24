import { useId } from "react";
import { bitmapToRects } from "../../core/pixels/rects";
import { SPRITES } from "../../core/pixels/sprites";
import type { View } from "../../core/canvas";
import type { WallpaperName } from "../prefs";

const TILE = {
  dot: null,
  topo: "wallTopo",
  crosshair: "wallCrosshair",
  rope: "wallRopeWeave",
} as const;

/** Where the tiled sprite sits for a view: the same pan and zoom as the canvas. */
export function wallpaperPattern(view: View): {
  width: number;
  height: number;
  transform: string;
} {
  return {
    width: 32,
    height: 32,
    transform: `translate(${-view.x * view.zoom} ${-view.y * view.zoom}) scale(${view.zoom})`,
  };
}

export default function WallpaperLayer({
  wallpaper,
  view,
}: {
  wallpaper: WallpaperName;
  view: View;
}) {
  const patternId = `t-wallpaper-${useId().replace(/:/g, "")}`;
  const sprite = TILE[wallpaper];
  if (sprite === null) return null;
  const pattern = wallpaperPattern(view);
  return (
    <svg className="t-wallpaper" aria-hidden="true" focusable="false">
      <defs>
        <pattern
          id={patternId}
          patternUnits="userSpaceOnUse"
          width={pattern.width}
          height={pattern.height}
          patternTransform={pattern.transform}
        >
          {bitmapToRects(SPRITES[sprite]).map((rect, index) => (
            <rect
              key={index}
              x={rect.x}
              y={rect.y}
              width={rect.w}
              height={rect.h}
              fill={rect.fill}
            />
          ))}
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill={`url(#${patternId})`} />
    </svg>
  );
}
