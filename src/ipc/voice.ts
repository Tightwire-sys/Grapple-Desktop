import { Channel, invoke } from "@tauri-apps/api/core";
import type { WhisperModelId } from "../core/config";
import { isTauri } from "./platform";

interface VoiceProgress {
  received: number;
  total: number;
}

interface WireProgress {
  type: "progress";
  received: number;
  total: number;
}

function noApp(): Promise<never> {
  return Promise.reject({
    kind: "no_app",
    message: "This page is open outside the Grapple app, so it can't reach Whisper.",
  });
}

export function whisperModels(): Promise<string[]> {
  if (!isTauri()) return Promise.resolve([]);
  return invoke<string[]>("whisper_models");
}

export function whisperDownload(
  model: WhisperModelId,
  onProgress: (progress: VoiceProgress) => void,
): Promise<void> {
  if (!isTauri()) return noApp();
  const channel = new Channel<WireProgress>();
  channel.onmessage = (event) => {
    if (event.type === "progress") {
      onProgress({ received: event.received, total: event.total });
    }
  };
  return invoke<void>("whisper_download", { model, onProgress: channel });
}

export function whisperDownloadCancel(model: WhisperModelId): Promise<void> {
  if (!isTauri()) return Promise.resolve();
  return invoke<void>("whisper_download_cancel", { model });
}

export function whisperRemove(model: WhisperModelId): Promise<void> {
  if (!isTauri()) return noApp();
  return invoke<void>("whisper_remove", { model });
}

export function whisperSetModel(model: WhisperModelId): Promise<void> {
  if (!isTauri()) return noApp();
  return invoke<void>("whisper_set_model", { model });
}

export function whisperTranscribe(samples: string): Promise<string> {
  if (!isTauri()) return noApp();
  return invoke<string>("whisper_transcribe", { samples });
}
