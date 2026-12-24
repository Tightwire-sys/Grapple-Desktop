import { voiceLevelForSamples } from "../../core/voice";

interface VoiceCaptureOptions {
  maxSamples: number;
  onLevel: (level: number) => void;
  onSamples: (samples: Float32Array, hitLimit: boolean) => void;
}

export interface VoiceCapture {
  stop(): void;
  cancel(): void;
  sampleCount(): number;
  /** Copy samples recorded since `start`, without stopping the recording. */
  samplesSince(start: number): Float32Array;
}

/** Captures mono 16 kHz float samples in memory. Nothing is written or sent from here. */
export async function startVoiceCapture(options: VoiceCaptureOptions): Promise<VoiceCapture> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
    throw new DOMException("Microphone unavailable.", "NotAllowedError");
  }
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const audioWindow = window as typeof window & { webkitAudioContext?: typeof AudioContext };
  const AudioCtor = audioWindow.AudioContext ?? audioWindow.webkitAudioContext;
  if (!AudioCtor) {
    for (const track of stream.getTracks()) track.stop();
    throw new DOMException("Audio is unavailable.", "NotSupportedError");
  }
  const context = new AudioCtor({ sampleRate: 16000 });
  const source = context.createMediaStreamSource(stream);
  const processor = context.createScriptProcessor(1024, 1, 1);
  const chunks: Float32Array[] = [];
  let count = 0;
  let stopped = false;

  function cleanup(): void {
    if (stopped) return;
    stopped = true;
    processor.onaudioprocess = null;
    try {
      source.disconnect();
    } catch {
      // Already disconnected.
    }
    try {
      processor.disconnect();
    } catch {
      // Already disconnected.
    }
    for (const track of stream.getTracks()) track.stop();
    try {
      void context.close();
    } catch {
      // The context may already be closed.
    }
  }

  function copyRange(start: number, end: number): Float32Array {
    const from = Math.max(0, Math.min(count, Math.floor(start)));
    const to = Math.max(from, Math.min(count, Math.floor(end)));
    const out = new Float32Array(to - from);
    let chunkStart = 0;
    let at = 0;
    for (const chunk of chunks) {
      const chunkEnd = chunkStart + chunk.length;
      if (chunkEnd <= from) {
        chunkStart = chunkEnd;
        continue;
      }
      if (chunkStart >= to) break;
      const lo = Math.max(from, chunkStart) - chunkStart;
      const hi = Math.min(to, chunkEnd) - chunkStart;
      out.set(chunk.subarray(lo, hi), at);
      at += hi - lo;
      chunkStart = chunkEnd;
    }
    return out;
  }

  function finish(hitLimit: boolean): void {
    if (stopped) return;
    const samples = copyRange(0, count);
    cleanup();
    options.onSamples(samples, hitLimit);
  }

  processor.onaudioprocess = (event) => {
    if (stopped) return;
    const input = event.inputBuffer.getChannelData(0);
    const remaining = options.maxSamples - count;
    if (remaining <= 0) return;
    const take = Math.min(input.length, remaining);
    const chunk = input.slice(0, take);
    chunks.push(chunk);
    count += take;
    options.onLevel(voiceLevelForSamples(chunk));
    if (count >= options.maxSamples) finish(true);
  };

  source.connect(processor);
  processor.connect(context.destination);
  if (context.state === "suspended" && typeof context.resume === "function") {
    void context.resume();
  }

  return {
    stop: () => finish(false),
    cancel: () => cleanup(),
    sampleCount: () => count,
    samplesSince: (start) => copyRange(start, count),
  };
}
