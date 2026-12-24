import { describe, expect, it } from "vitest";
import {
  THREAD_MAP_LABEL_MIN_PX,
  VOICE_MAX_SECONDS,
  WHISPER_DOWNLOAD_BASE,
  WHISPER_MODELS,
} from "./config";
import { base64ToBytes } from "./images";
import { threadMapLabelMaxWidth, threadMapLabelsVisible, threadMapRoom } from "./thread-map";
import {
  VOICE_MIC_DENIED,
  encodeVoiceSamples,
  formatModelBytes,
  voiceFirstUseTitle,
  voiceIsBlocked,
  voiceIsSilent,
  voiceLevelForSamples,
  voiceLimitText,
  voicePercent,
  whisperModel,
} from "./voice";

describe("stage 37: voice config", () => {
  it("pins the two Whisper models, their sizes, hashes and download base", () => {
    expect(VOICE_MAX_SECONDS).toBe(300);
    expect(WHISPER_DOWNLOAD_BASE).toBe(
      "https://huggingface.co/ggerganov/whisper.cpp/resolve/main",
    );
    expect(WHISPER_MODELS).toEqual([
      {
        id: "base",
        file: "ggml-base.bin",
        bytes: 147951465,
        sha256: "60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe",
      },
      {
        id: "small",
        file: "ggml-small.bin",
        bytes: 487601967,
        sha256: "1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b",
      },
    ]);
    expect(whisperModel("base")?.file).toBe("ggml-base.bin");
    expect(whisperModel("small")?.file).toBe("ggml-small.bin");
    expect(whisperModel("large")).toBeNull();
  });

  it("formats the sizes and the first-use, progress and limit sentences", () => {
    expect(formatModelBytes(147951465)).toBe("148 MB");
    expect(formatModelBytes(487601967)).toBe("488 MB");
    expect(voiceFirstUseTitle("base")).toBe(
      "Turn on dictation (downloads Whisper base, 148 MB, once)",
    );
    expect(voiceFirstUseTitle("small")).toBe(
      "Turn on dictation (downloads Whisper small, 488 MB, once)",
    );
    expect(voicePercent(38, 100)).toBe(38);
    expect(voicePercent(1, 0)).toBe(0);
    expect(voicePercent(2, 1)).toBe(100);
    expect(voiceLimitText()).toContain("5-minute");
    expect(VOICE_MIC_DENIED).toBe(
      "Grapple can't use the microphone. Allow it in System Settings, Privacy & Security, Microphone.",
    );
  });

  it("encodes mono float32 samples as little-endian base64", () => {
    const samples = new Float32Array([1, -1, 0.5]);
    const bytes = base64ToBytes(encodeVoiceSamples(samples));
    expect([...bytes]).toEqual([
      0x00, 0x00, 0x80, 0x3f,
      0x00, 0x00, 0x80, 0xbf,
      0x00, 0x00, 0x00, 0x3f,
    ]);
  });

  it("turns input level into 0 to 5 meter bars", () => {
    expect(voiceLevelForSamples(new Float32Array([0, 0, 0, 0]))).toBe(0);
    expect(voiceLevelForSamples(new Float32Array([0.02, 0.02]))).toBeGreaterThan(0);
    expect(voiceLevelForSamples(new Float32Array([0.5, -0.5]))).toBe(5);
  });

  it("treats audio with a peak under 0.001 as silence", () => {
    expect(voiceIsSilent(new Float32Array([0, 0.0009, -0.0009]))).toBe(true);
    expect(voiceIsSilent(new Float32Array([0, 0.001, -0.001]))).toBe(false);
    expect(voiceIsSilent(new Float32Array([]))).toBe(true);
  });

  it("treats exact zeros as a blocked microphone", () => {
    expect(voiceIsBlocked(new Float32Array([0, 0, 0]))).toBe(true);
    expect(voiceIsBlocked(new Float32Array([-0, 0]))).toBe(true);
    expect(voiceIsBlocked(new Float32Array([0, 0.0005, 0]))).toBe(false);
    expect(voiceIsBlocked(new Float32Array([0.25]))).toBe(false);
  });
});

describe("stage 37: thread map label geometry", () => {
  it("keeps the 64px label threshold and caps label width at 220px", () => {
    expect(THREAD_MAP_LABEL_MIN_PX).toBe(64);
    expect(threadMapRoom(300, 98)).toBe(202);
    expect(threadMapLabelsVisible(98 + 63, 98)).toBe(false);
    expect(threadMapLabelsVisible(98 + 64, 98)).toBe(true);
    expect(threadMapLabelMaxWidth(98 + 100, 98)).toBe(92);
    expect(threadMapLabelMaxWidth(98 + 500, 98)).toBe(220);
    expect(threadMapLabelMaxWidth(98 + 4, 98)).toBe(0);
  });
});
