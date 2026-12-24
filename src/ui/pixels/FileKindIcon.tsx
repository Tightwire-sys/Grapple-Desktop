import { fileKind } from "../../core/file-kind";
import type { FileKind } from "../../core/file-kind";
import {
  DESK_FILE_ICON,
  FILE_ICONS,
  FILE_KIND_ICON,
  fileIconFill,
} from "../../core/pixels/file-icons";
import { bitmapToRectsWithMap } from "../../core/pixels/rects";
import { pixelScale } from "./PixelArt";

/** A 16px icon for a file's kind. Unknown names are the other kind. */
export default function FileKindIcon({
  name,
  kind,
  className,
}: {
  name?: string;
  kind?: FileKind;
  className?: string;
}) {
  const resolved = kind ?? (name === undefined ? "other" : fileKind(name));
  const icon = FILE_KIND_ICON[resolved];
  const rects = bitmapToRectsWithMap(FILE_ICONS[icon], fileIconFill(resolved));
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

/** A file kind's 32px grid for the Home desktop, at a whole-number scale. */
export function DeskFileKindIcon({
  kind,
  scale = 1,
  className,
}: {
  kind: FileKind;
  scale?: number;
  className?: string;
}) {
  const icon = DESK_FILE_ICON[kind];
  const rows = FILE_ICONS[icon];
  const width = rows[0]?.length ?? 0;
  const height = rows.length;
  const drawScale = pixelScale(scale);
  const rects = bitmapToRectsWithMap(rows, fileIconFill(kind));
  return (
    <svg
      className={className}
      data-icon={icon}
      data-sprite={icon}
      width={width * drawScale}
      height={height * drawScale}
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
