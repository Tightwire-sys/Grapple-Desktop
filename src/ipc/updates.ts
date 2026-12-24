import { Channel, invoke } from "@tauri-apps/api/core";
import type { UpdateState } from "../core/updates";

/** The update state as Rust last recorded it. */
export function updateState(): Promise<UpdateState> {
  return invoke<UpdateState>("update_state");
}

/** Starts or joins an update check. State changes arrive over the channel, then the promise. */
export async function updateCheck(
  onState: (state: UpdateState) => void,
): Promise<UpdateState> {
  const channel = new Channel<UpdateState>();
  channel.onmessage = (state) => onState(state);
  return invoke<UpdateState>("update_check", { onEvent: channel });
}

/** Restarts into the installed update. Rust refuses unless one is ready. */
export function updateRestart(): Promise<void> {
  return invoke<void>("update_restart");
}
