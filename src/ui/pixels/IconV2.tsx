import { ICON_CHANNEL_FILL, bitmapToRectsWithMap } from "../../core/pixels/rects";
import { ICONS_V2 } from "../../core/pixels/icons-v2";
import type { IconV2Id } from "../../core/pixels/icons-v2";

/** The owner's second 16px icon set, drawn at its native size. */
export default function IconV2({
  icon,
  overrides,
  className,
}: {
  icon: IconV2Id;
  overrides?: Readonly<Record<string, string>>;
  className?: string;
}) {
  const rects = bitmapToRectsWithMap(ICONS_V2[icon], {
    ...ICON_CHANNEL_FILL,
    ...overrides,
  });
  return (
    <svg
      className={className}
      data-icon={icon}
      width={16}
      height={16}
      viewBox="0 0 16 16"
      shapeRendering="crispEdges"
      aria-hidden="true"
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
