import {
  VOICE_LEVEL_THRESHOLDS,
  VOICE_MAX_SECONDS,
  VOICE_SILENCE_PEAK,
  WHISPER_MODELS,
} from "./config";
import type { WhisperModelId } from "./config";
import { bytesToBase64 } from "./images";

type WhisperModelInfo = (typeof WHISPER_MODELS)[number];

export const VOICE_MIC_DENIED =
  "Grapple can't use the microphone. Allow it in System Settings, Privacy & Security, Microphone.";

const TRANSCRIPT_MARKER = /^\s*[\[(][^\])]*[\])]\s*$/;

/** Keep spoken segments and drop lines that are only a Whisper marker like [BLANK_AUDIO]. */
export function cleanTranscript(text: string): string {
  return text
    .split(/\r?\n/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && !TRANSCRIPT_MARKER.test(part))
    .join(" ");
}

export function whisperModel(id: string): WhisperModelInfo | null {
  return WHISPER_MODELS.find((model) => model.id === id) ?? null;
}

export function formatModelBytes(bytes: number): string {
  return `${Math.round(bytes / 1_000_000)} MB`;
}

export function voiceFirstUseTitle(id: WhisperModelId): string {
  const model = whisperModel(id);
  const size = formatModelBytes(model?.bytes ?? 0);
  return `Turn on dictation (downloads Whisper ${id}, ${size}, once)`;
}

export function voicePercent(received: number, total: number): number {
  if (total <= 0 || received <= 0) return 0;
  return Math.min(100, Math.floor((received / total) * 100));
}

export function voiceLimitText(seconds: number = VOICE_MAX_SECONDS): string {
  return `Recording stopped at the ${Math.round(seconds / 60)}-minute limit.`;
}

export function voiceLevelForSamples(samples: ArrayLike<number>): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let index = 0; index < samples.length; index += 1) {
    const value = samples[index] ?? 0;
    sum += value * value;
  }
  const rms = Math.sqrt(sum / samples.length);
  return VOICE_LEVEL_THRESHOLDS.filter((threshold) => rms >= threshold).length;
}

/**
 * Join a dictated transcript to the text around the cursor in its paragraph.
 * Never lowercases, and only adds spaces or a leading capital where a sentence needs them.
 */
export function joinDictation(before: string, text: string, after: string): string {
  if (text.length === 0) return before + after;
  let insert = text;
  const lineTail = before.replace(/[ \t\r]+$/, "");
  if (lineTail.length === 0 || /[.!?]$/.test(lineTail) || lineTail.endsWith("\n")) {
    insert = insert.replace(/^(\p{Ll})/u, (letter) => letter.toLocaleUpperCase());
  }
  const needsBefore =
    before.length > 0 && !/\s$/.test(before) && !/^[.,!?;:)\]]/.test(insert);
  const needsAfter = /^[\p{L}\p{N}]/u.test(after);
  return `${before}${needsBefore ? " " : ""}${insert}${needsAfter ? " " : ""}${after}`;
}

export function voiceIsSilent(samples: ArrayLike<number>): boolean {
  let peak = 0;
  for (let index = 0; index < samples.length; index += 1) {
    const magnitude = Math.abs(samples[index] ?? 0);
    if (magnitude > peak) peak = magnitude;
  }
  return peak < VOICE_SILENCE_PEAK;
}

/** WebKit records exact zeros when macOS blocks the microphone. */
export function voiceIsBlocked(samples: ArrayLike<number>): boolean {
  for (let index = 0; index < samples.length; index += 1) {
    if ((samples[index] ?? 0) !== 0) return false;
  }
  return true;
}

/** Mono float32 samples as little-endian bytes, base64 encoded for the Rust command. */
export function encodeVoiceSamples(samples: Float32Array): string {
  const buffer = new ArrayBuffer(samples.length * 4);
  const view = new DataView(buffer);
  for (let index = 0; index < samples.length; index += 1) {
    view.setFloat32(index * 4, samples[index] ?? 0, true);
  }
  return bytesToBase64(new Uint8Array(buffer));
}
