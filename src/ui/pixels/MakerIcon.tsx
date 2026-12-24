import { ICONS_V2 } from "../../core/pixels/icons-v2";
import { MAKER_ICONS, ROUTES_ICON } from "../../core/pixels/maker-icons";
import { ICON_CHANNEL_FILL, bitmapToRects, bitmapToRectsWithMap } from "../../core/pixels/rects";

/** One maker icon, an Ollama provider mark, the routes glyph, or the chip. */
export default function MakerIcon({
  icon,
  className,
}: {
  icon: string | null;
  className?: string;
}) {
  const fromV2 =
    icon !== null && Object.prototype.hasOwnProperty.call(ICONS_V2, icon)
      ? ICONS_V2[icon as keyof typeof ICONS_V2]
      : null;
  const rows =
    icon === "routes"
      ? ROUTES_ICON
      : fromV2 ?? (icon === null ? null : MAKER_ICONS[icon]);
  if (!rows) return null;
  const rects =
    fromV2 !== null
      ? bitmapToRectsWithMap(fromV2, ICON_CHANNEL_FILL)
      : bitmapToRects(rows);
  return (
    <svg
      className={className}
      data-maker-icon={icon}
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
