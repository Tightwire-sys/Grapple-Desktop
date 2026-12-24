import type { CSSProperties } from "react";
import { MARK_16 } from "../Logo";

/** The 16px hook G, cropped to its 12 drawn rows. */
export default function HookMark({
  className,
  style,
}: {
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <svg
      className={className}
      style={style}
      width={16}
      height={12}
      viewBox="0 3 16 12"
      shapeRendering="crispEdges"
      aria-hidden="true"
      focusable="false"
    >
      {MARK_16}
    </svg>
  );
}
