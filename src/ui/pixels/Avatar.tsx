import { avatarById, GRAPPLE_AVATARS } from "../../core/pixels/avatars";
import { pixelScale } from "./PixelArt";

/** One profile avatar at a whole-number scale, drawn as React rects. */
export default function Avatar({
  id,
  scale = 1,
  className,
}: {
  id: string;
  scale?: number;
  className?: string;
}) {
  const avatar = avatarById(id) ?? GRAPPLE_AVATARS[0];
  if (!avatar) return null;
  const drawScale = pixelScale(scale);
  return (
    <svg
      className={className}
      data-avatar={avatar.id}
      width={24 * drawScale}
      height={24 * drawScale}
      viewBox="0 0 24 24"
      shapeRendering="crispEdges"
      aria-hidden="true"
      focusable="false"
    >
      {avatar.rects.map((rect, index) => (
        <rect
          key={index}
          x={rect[0]}
          y={rect[1]}
          width={rect[2]}
          height={rect[3]}
          fill={rect[4]}
        />
      ))}
    </svg>
  );
}
