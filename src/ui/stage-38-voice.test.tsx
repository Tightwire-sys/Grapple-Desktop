// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import PromptComposer from "./composer/PromptComposer";
import { composerText, typeInComposer } from "./test-utils/composer";
import {
  whisperDownload,
  whisperDownloadCancel,
  whisperModels,
  whisperRemove,
  whisperSetModel,
  whisperTranscribe,
} from "../ipc/voice";

vi.mock("../ipc/voice", () => ({
  whisperModels: vi.fn(),
  whisperDownload: vi.fn(),
  whisperDownloadCancel: vi.fn(),
  whisperRemove: vi.fn(),
  whisperSetModel: vi.fn(),
  whisperTranscribe: vi.fn(),
}));
vi.mock("../ipc/attachments", () => ({
  attachmentPick: vi.fn(),
  attachmentPut: vi.fn(),
  attachmentGet: vi.fn(),
}));
vi.mock("../ipc/ollama", () => ({
  ollamaShow: vi.fn(),
  ollamaModels: vi.fn(),
  invalidateOllamaModels: vi.fn(),
  openOllamaKeys: vi.fn(),
  openOllamaDownload: vi.fn(),
}));
vi.mock("./model-picker/ModelPicker", () => ({
  default: () => <button type="button">model</button>,
}));

interface FakeProcessor {
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  onaudioprocess: ((event: { inputBuffer: { getChannelData: () => Float32Array } }) => void) | null;
}

let processors: FakeProcessor[] = [];

class FakeAudioContext {
  sampleRate = 16000;
  destination = {};
  constructor(options?: AudioContextOptions) {
    this.sampleRate = options?.sampleRate ?? 16000;
  }
  createMediaStreamSource() {
    return { connect: vi.fn(), disconnect: vi.fn() };
  }
  createScriptProcessor() {
    const node: FakeProcessor = { connect: vi.fn(), disconnect: vi.fn(), onaudioprocess: null };
    processors.push(node);
    return node;
  }
  resume() {
    return Promise.resolve();
  }
  close() {
    return Promise.resolve();
  }
}

function Harness() {
  const [value, setValue] = useState("");
  return (
    <PromptComposer
      value={value}
      onChange={setValue}
      onSubmit={() => {}}
      placeholder="Message"
      model={{ provider: "anthropic", id: "claude-haiku-5-5" }}
      onModelChange={() => {}}
      onOpenSettings={() => {}}
    />
  );
}

function emitAudio(values: number[]): void {
  const processor = processors[processors.length - 1];
  if (!processor?.onaudioprocess) throw new Error("No audio processor is recording.");
  act(() => {
    processor.onaudioprocess?.({
      inputBuffer: { getChannelData: () => new Float32Array(values) },
    });
  });
}

beforeEach(() => {
  processors = [];
  vi.mocked(whisperModels).mockResolvedValue(["base"]);
  vi.mocked(whisperDownload).mockResolvedValue(undefined);
  vi.mocked(whisperDownloadCancel).mockResolvedValue(undefined);
  vi.mocked(whisperRemove).mockResolvedValue(undefined);
  vi.mocked(whisperSetModel).mockResolvedValue(undefined);
  vi.mocked(whisperTranscribe).mockResolvedValue("");
  Object.defineProperty(window, "AudioContext", {
    configurable: true,
    value: FakeAudioContext,
  });
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: vi.fn().mockResolvedValue({
        getTracks: () => [{ stop: vi.fn() }],
      }),
    },
  });
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, "AudioContext");
  Reflect.deleteProperty(navigator, "mediaDevices");
  vi.clearAllMocks();
});

describe("stage 38: level meter and joined dictation", () => {
  it("puts the meter inside the mic button, drops the microphone while recording and shows the level in --voice", async () => {
    render(<Harness />);
    typeInComposer("");
    const mic = await screen.findByRole("button", { name: "Record voice memo" });
    expect(mic.querySelector(".rd-mic-level")).toBeNull();

    fireEvent.click(mic);
    const stop = await screen.findByRole("button", { name: "Stop recording" });
    expect(stop.getAttribute("data-phase")).toBe("recording");
    expect(stop.querySelector('[data-icon="mic-16"]')).toBeNull();
    const meter = stop.querySelector(".rd-mic-level") as HTMLElement;
    expect(meter).toBeTruthy();
    expect(stop.parentElement?.contains(meter)).toBe(true);
    expect(stop.nextElementSibling?.classList.contains("rd-mic-level")).toBe(false);
    expect(meter.querySelectorAll(".rd-mic-bar")).toHaveLength(5);
    expect(meter.querySelectorAll(".rd-mic-bar[data-on]")).toHaveLength(0);
    expect(stop.querySelector(".rd-mic-stop")).toBeTruthy();

    emitAudio([0.25, 0.25, 0.25, 0.25]);
    await waitFor(() => expect(stop.style.getPropertyValue("--voice")).toBe("1"));
    fireEvent.click(screen.getByRole("button", { name: "Stop recording" }));
    await waitFor(() => expect(composerText()).toBe(""));
  });

  it("goes back to idle with no note when Whisper returns only markers", async () => {
    vi.mocked(whisperTranscribe).mockResolvedValue("[BLANK_AUDIO]\n[ Silence ]");
    render(<Harness />);
    typeInComposer("");

    fireEvent.click(await screen.findByRole("button", { name: "Record voice memo" }));
    await screen.findByRole("button", { name: "Stop recording" });
    emitAudio([0.25, 0.25, 0.25, 0.25]);
    fireEvent.click(screen.getByRole("button", { name: "Stop recording" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Record voice memo" })).toBeTruthy(),
    );
    expect(whisperTranscribe).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".rd-voice-note")).toBeNull();
    expect(composerText()).toBe("");
  });

  it("joins a second dictation to the first with a sentence break", async () => {
    vi.mocked(whisperTranscribe)
      .mockResolvedValueOnce("Hello there.")
      .mockResolvedValueOnce("and the rest");
    render(<Harness />);
    typeInComposer("");

    fireEvent.click(await screen.findByRole("button", { name: "Record voice memo" }));
    await screen.findByRole("button", { name: "Stop recording" });
    emitAudio([0.25, 0.25, 0.25, 0.25]);
    fireEvent.click(screen.getByRole("button", { name: "Stop recording" }));
    await waitFor(() => expect(composerText()).toBe("Hello there."));

    fireEvent.click(await screen.findByRole("button", { name: "Record voice memo" }));
    await screen.findByRole("button", { name: "Stop recording" });
    emitAudio([0.25, 0.25, 0.25, 0.25]);
    fireEvent.click(screen.getByRole("button", { name: "Stop recording" }));
    await waitFor(() => expect(composerText()).toBe("Hello there. And the rest"));
  });
});
