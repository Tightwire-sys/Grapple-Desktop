import type { CSSProperties } from "react";

export const CACHE_ICON_PATHS = {
  tools: "M6 1.8v3M10 1.8v3M4 4.8h8v2.4a4 4 0 0 1-8 0zM8 11.2v3",
  model: "M2.5 5.5h10M10 3l2.5 2.5L10 8M13.5 10.5h-10M6 8l-2.5 2.5L6 13",
  time: "M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2M8 4.8V8l2.2 1.6",
  miss: "M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2M6.4 6.4a1.6 1.6 0 1 1 2.4 1.4c-.5.3-.8.6-.8 1.1M8 11.2v.01",
  doc: "M4 2h5l3 3v9H4zM6.3 7.5h3.4M6.3 10.3h3.4",
  memory: "M4.5 2h7v12L8 11.2 4.5 14z",
  skill: "M8 2l1.6 4.4L14 8l-4.4 1.6L8 14l-1.6-4.4L2 8l4.4-1.6z",
  edit: "M3 13l.7-2.8L10.8 3 13 5.2l-7.2 7.1z",
  effort: "M2.6 11.5a6 6 0 1 1 10.8 0M8 9.5l2.6-3",
  route: "M3.5 13V9.5A2.5 2.5 0 0 1 6 7h4a2.5 2.5 0 0 0 2.5-2.5V3M10.5 5l2-2 2 2",
  kept: "M3 8.5l3.2 3.2L13 4.8",
  fresh: "M8 3v10M3 8h10",
  again: "M13 8a5 5 0 1 1-1.6-3.7M13.2 2.2v2.9h-2.9",
  cost: "M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2M9.8 6.1C9.4 5.5 8.8 5.3 8 5.3c-1 0-1.8.5-1.8 1.3C6.2 8.5 9.9 7.5 9.9 9.4c0 .8-.8 1.3-1.9 1.3-.9 0-1.6-.3-2-1M8 4.2v1.1M8 10.7v1.1",
} as const;

export type CacheIconName = keyof typeof CACHE_ICON_PATHS;

export function CacheIcon({ name }: { name: CacheIconName }) {
  return (
    <svg className="rd-cache-ico" viewBox="0 0 16 16" aria-hidden="true">
      <path d={CACHE_ICON_PATHS[name]} />
    </svg>
  );
}

export function CacheRing({ rate, size }: { rate: number; size: number }) {
  const style = { "--cache-fill": rate } as CSSProperties;
  return (
    <svg
      viewBox="0 0 20 20"
      width={size}
      height={size}
      className="rd-cache-ring"
      aria-hidden="true"
      data-empty={rate === 0 ? "" : undefined}
      style={style}
    >
      <circle cx={10} cy={10} r={8} pathLength={100} />
      <circle cx={10} cy={10} r={8} pathLength={100} />
    </svg>
  );
}
