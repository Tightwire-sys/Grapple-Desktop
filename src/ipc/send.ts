import { Channel, invoke } from "@tauri-apps/api/core";
import type { SendEvent, SendRequest } from "../core/providers/send-events";
import { isTauri } from "./platform";

interface WireChunk {
  type: "chunk";
  bytes: number[];
}

export function send(
  request: SendRequest,
  onEvent: (event: SendEvent) => void,
): Promise<void> {
  if (!isTauri()) {
    return Promise.reject({
      kind: "no_app",
      message: "This page is open outside the Grapple app, so it can't reach Claude.",
    });
  }
  const channel = new Channel<SendEvent>();
  channel.onmessage = (event) => {
    if (event.type === "chunk") {
      const wire = event as unknown as WireChunk;
      onEvent({ type: "chunk", bytes: new Uint8Array(wire.bytes) });
      return;
    }
    onEvent(event);
  };
  return invoke<void>("send", { request, onEvent: channel });
}

export function cancelSend(sendId: string): Promise<void> {
  return invoke<void>("cancel_send", { sendId });
}
