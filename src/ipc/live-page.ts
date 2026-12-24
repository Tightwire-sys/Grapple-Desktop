import { Channel, invoke } from "@tauri-apps/api/core";
import type { SurfaceColor } from "../core/live-page";
import { isTauri } from "./platform";

export interface LiveBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type LivePageEvent =
  | { type: "link"; url: string }
  | { type: "key"; key: string }
  | { type: "stuck" }
  | { type: "alive" };

export interface LivePageStartInput {
  path: string;
  text: string;
  bounds: LiveBounds;
  project?: string;
  surface: SurfaceColor | null;
}

/** Starts one isolated page web view; false means the static fallback should show. */
export async function livePageStart(
  input: LivePageStartInput,
  onEvent: (event: LivePageEvent) => void,
): Promise<boolean> {
  if (!isTauri()) return false;
  try {
    const channel = new Channel<LivePageEvent>();
    channel.onmessage = (event) => onEvent(event);
    await invoke<void>("live_page_start", {
      input: {
        pagePath: input.path,
        pageText: input.text,
        bounds: input.bounds,
        project: input.project ?? null,
        surface: input.surface,
      },
      onEvent: channel,
    });
    return true;
  } catch {
    return false;
  }
}

export function livePageBounds(bounds: LiveBounds): Promise<void> {
  if (!isTauri()) return Promise.resolve();
  return invoke<void>("live_page_bounds", { bounds }).catch(() => {});
}

export function livePageShow(show: boolean): Promise<void> {
  if (!isTauri()) return Promise.resolve();
  return invoke<void>("live_page_show", { show }).catch(() => {});
}

export function livePageSurface(surface: SurfaceColor | null): Promise<void> {
  if (!isTauri()) return Promise.resolve();
  return invoke<void>("live_page_surface", { surface }).catch(() => {});
}

export function livePageStop(): Promise<void> {
  if (!isTauri()) return Promise.resolve();
  return invoke<void>("live_page_stop").catch(() => {});
}
