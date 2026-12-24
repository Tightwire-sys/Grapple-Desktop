import { useId } from "react";
import { SPRITES } from "../../core/pixels/sprites";

const EDGE_FILL: Record<string, string> = {
  w: "var(--slip-paper)",
  "-": "var(--slip-rule-strong)",
};

/** The pixel pack's sawtooth receipt edge, drawn at 2x and tiled. */
export default function SlipEdge({ where }: { where: "top" | "bottom" }) {
  const patternId = `t-slip-edge-${useId().replace(/:/g, "")}`;
  const rows = SPRITES.decorReceiptEdge;
  return (
    <svg
      className={`t-slip-edge t-slip-edge--${where}`}
      width="100%"
      height="12"
      shapeRendering="crispEdges"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <pattern id={patternId} width="32" height="12" patternUnits="userSpaceOnUse">
          {rows.flatMap((row, y) =>
            [...row].map((channel, x) => {
              const fill = EDGE_FILL[channel];
              if (!fill) return null;
              return (
                <rect
                  key={`${x}-${y}`}
                  x={x * 2}
                  y={y * 2}
                  width="2"
                  height="2"
                  fill={fill}
                />
              );
            }),
          )}
        </pattern>
      </defs>
      <rect width="100%" height="12" fill={`url(#${patternId})`} />
    </svg>
  );
}
