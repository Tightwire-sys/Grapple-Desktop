import type { CSSProperties } from "react";
import { bitmapToRects } from "../../core/pixels/rects";
import { SPRITES } from "../../core/pixels/sprites";
import type { SpriteId } from "../../core/pixels/sprites";

/**
 * One whole-number scale, 1 to 4. A fractional or out-of-range scale is a bug,
 * so development throws; production clamps rather than drawing a blur.
 */
export function pixelScale(scale: number, dev: boolean = import.meta.env.DEV): number {
  if (!Number.isInteger(scale) || scale < 1 || scale > 4) {
    if (dev) throw new Error(`PixelArt scale must be a whole number from 1 to 4, got ${scale}.`);
    return Math.min(4, Math.max(1, Math.round(scale) || 1));
  }
  return scale;
}

export default function PixelArt({
  sprite,
  scale = 1,
  title,
  className,
  crop = false,
  style,
}: {
  sprite: SpriteId;
  scale?: number;
  title?: string;
  className?: string;
  /** Crop the viewBox to the pixels the sprite actually draws. */
  crop?: boolean;
  style?: CSSProperties;
}) {
  const rows = SPRITES[sprite];
  const drawScale = pixelScale(scale);
  const width = rows[0]?.length ?? 0;
  const height = rows.length;
  const rects = bitmapToRects(rows);
  const left = crop && rects.length > 0 ? Math.min(...rects.map((rect) => rect.x)) : 0;
  const top = crop && rects.length > 0 ? Math.min(...rects.map((rect) => rect.y)) : 0;
  const cropWidth =
    crop && rects.length > 0
      ? Math.max(...rects.map((rect) => rect.x + rect.w)) - left
      : width;
  const cropHeight =
    crop && rects.length > 0
      ? Math.max(...rects.map((rect) => rect.y + rect.h)) - top
      : height;

  return (
    <svg
      className={className}
      style={style}
      data-sprite={sprite}
      width={cropWidth * drawScale}
      height={cropHeight * drawScale}
      viewBox={`${left} ${top} ${cropWidth} ${cropHeight}`}
      shapeRendering="crispEdges"
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : "true"}
      focusable="false"
    >
      {rects.map((rect, index) => (
        <rect
          key={index}
          x={rect.x}
          y={rect.y}
          width={rect.w}
          height={rect.h}
          fill={rect.fill}
        />
      ))}
    </svg>
  );
}
