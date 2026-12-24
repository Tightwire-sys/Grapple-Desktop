import type { CSSProperties } from "react";
import { REDRAW_ICONS } from "../../core/pixels/file-icons";
import type { RedrawIconId } from "../../core/pixels/file-icons";
import { ICON_CHANNEL_FILL, bitmapToRectsWithMap } from "../../core/pixels/rects";

/** The five stage 53 redraws, drawn from their grids with the pack's channels. */
export default function RedrawIcon({
  icon,
  className,
  style,
  folderColor,
}: {
  icon: RedrawIconId;
  className?: string;
  style?: CSSProperties;
  folderColor?: string;
}) {
  const rows = REDRAW_ICONS[icon];
  const width = rows[0]?.length ?? 0;
  const height = rows.length;
  const rects = bitmapToRectsWithMap(rows, ICON_CHANNEL_FILL);
  return (
    <svg
      className={className}
      style={style}
      data-icon={icon}
      data-folder-color={folderColor}
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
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
