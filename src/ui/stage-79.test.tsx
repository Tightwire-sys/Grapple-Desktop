// @vitest-environment jsdom
import { useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import PromptComposer from "./composer/PromptComposer";
import { composerRegistry } from "./composer/editor-registry";
import {
  editLiveInEditor,
  editorTextNodes,
  insertAtCaretInEditor,
  placeCaretInEditor,
} from "./composer/editor-api";
import {
  composerText,
  pressInComposer,
  settleComposer,
  typeInComposer,
} from "./test-utils/composer";
import { resetPrefsForTests } from "./prefs";
import type { ModelRef } from "../core/types";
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
let trackStop = vi.fn();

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

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface HarnessProps {
  initial?: string;
  onSubmit?: (text: string) => void;
  model?: ModelRef | null;
  active?: boolean;
  chatKey?: string;
  streaming?: boolean;
  onStop?: () => void;
}

function Harness(props: HarnessProps) {
  const [value, setValue] = useState(props.initial ?? "");
  const valueRef = useRef(value);
  valueRef.current = value;
  return (
    <PromptComposer
      value={value}
      onChange={setValue}
      onSubmit={() => props.onSubmit?.(valueRef.current)}
      placeholder="Message"
      model={
        props.model === undefined
          ? { provider: "anthropic", id: "claude-haiku-5-5" }
          : props.model
      }
      onModelChange={() => {}}
      onOpenSettings={() => {}}
      active={props.active}
      chatKey={props.chatKey}
      streaming={props.streaming}
      onStop={props.onStop}
    />
  );
}

function emitAudio(values: number[] | Float32Array): void {
  const processor = processors[processors.length - 1];
  if (!processor?.onaudioprocess) throw new Error("No audio processor is recording.");
  act(() => {
    processor.onaudioprocess?.({
      inputBuffer: { getChannelData: () => Float32Array.from(values) },
    });
  });
}

async function flush(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 30; index += 1) await Promise.resolve();
  });
}

async function startRecording(): Promise<HTMLElement> {
  fireEvent.click(screen.getByRole("button", { name: "Record voice memo" }));
  await flush();
  return screen.getByRole("button", { name: "Stop recording" });
}

async function startRecordingAtCursor(): Promise<HTMLElement> {
  typeInComposer("");
  return await startRecording();
}

async function feedAudio(seconds: number, amplitude = 0.25): Promise<void> {
  const quarter = 4000;
  const steps = Math.round(seconds * 4);
  for (let index = 0; index < steps; index += 1) {
    emitAudio(new Array(quarter).fill(amplitude));
    await act(async () => {
      vi.advanceTimersByTime(250);
      for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    });
  }
}

function setCaret(offset: number): void {
  act(() => placeCaretInEditor(composerRegistry().editor, offset));
}

function textNodes(): { text: string; unmergeable: boolean }[] {
  return editorTextNodes(composerRegistry().editor);
}

function insertAtCaret(text: string): void {
  act(() => insertAtCaretInEditor(composerRegistry().editor, text));
}

function editLiveWords(text: string): void {
  act(() => editLiveInEditor(composerRegistry().editor, text));
}

beforeEach(() => {
  resetPrefsForTests();
  window.localStorage.clear();
  processors = [];
  trackStop = vi.fn();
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
        getTracks: () => [{ stop: trackStop }],
      }),
    },
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  resetPrefsForTests();
  Reflect.deleteProperty(window, "AudioContext");
  Reflect.deleteProperty(navigator, "mediaDevices");
  vi.clearAllMocks();
});

describe("stage 79: mic button and label", () => {
  it("shows the line-drawn mic, the always-present voice-at child and each phase's contents", async () => {
    const transcription = deferred<string>();
    vi.mocked(whisperTranscribe).mockReturnValue(transcription.promise);
    render(<Harness />);
    typeInComposer("");

    const composer = document.querySelector(".t-composer") as HTMLElement;
    const voiceAt = composer.firstElementChild as HTMLElement;
    expect(voiceAt.classList.contains("rd-voice-at")).toBe(true);
    expect(voiceAt.textContent).toBe("");
    expect(document.querySelector(".rd-voice-pill")).toBeNull();

    const mic = screen.getByRole("button", { name: "Record voice memo" });
    expect(mic.getAttribute("data-phase")).toBe("idle");
    expect(mic.style.getPropertyValue("--voice")).toBe("0");
    const svg = mic.querySelector('svg[data-icon="mic-16"]') as SVGElement;
    expect(svg).toBeTruthy();
    expect(svg.children).toHaveLength(2);
    expect(svg.getAttribute("fill")).toBeNull();
    expect(svg.getAttribute("stroke")).toBeNull();
    expect(svg.querySelector("rect")).toBeTruthy();
    expect(svg.querySelector("path")).toBeTruthy();
    expect(svg.querySelectorAll("[fill], [stroke]")).toHaveLength(0);

    const stop = await startRecording();
    expect(stop.getAttribute("data-phase")).toBe("recording");
    expect(stop.getAttribute("aria-pressed")).toBe("true");
    expect(stop.querySelector('[data-icon="mic-16"]')).toBeNull();
    const level = stop.querySelector(".rd-mic-level") as HTMLElement;
    expect(level).toBeTruthy();
    expect(level.querySelectorAll(".rd-mic-bar")).toHaveLength(5);
    expect(level.querySelectorAll(".rd-mic-bar[data-on]")).toHaveLength(0);
    expect(stop.querySelector(".rd-mic-stop")).toBeTruthy();
    const row = stop.parentElement as HTMLElement;
    expect(row.querySelectorAll(".rd-mic-level")).toHaveLength(1);
    expect(stop.nextElementSibling?.classList.contains("rd-mic-level")).toBe(false);

    emitAudio([0.25, 0.25, 0.25, 0.25]);
    await waitFor(() =>
      expect(stop.style.getPropertyValue("--voice")).toBe("1"),
    );

    fireEvent.click(stop);
    const transcribing = screen.getByRole("button", { name: "Transcribing…" });
    expect(transcribing.getAttribute("data-phase")).toBe("transcribing");
    expect(transcribing.querySelector('[data-icon="mic-16"]')).toBeNull();
    const dots = transcribing.querySelector(".rd-mic-dots") as HTMLElement;
    expect(dots).toBeTruthy();
    expect(dots.querySelectorAll("i")).toHaveLength(3);
    const pill = document.querySelector(".rd-voice-pill") as HTMLElement;
    expect(pill.getAttribute("role")).toBe("status");
    expect(pill.textContent).toBe("Transcribing");
    expect(pill.querySelector(".rd-mic-dots")).toBeTruthy();
    expect(pill.querySelector("button")).toBeNull();

    await act(async () => {
      transcription.resolve("hello");
      await transcription.promise;
    });
    await waitFor(() => expect(composerText()).toBe("Hello"));
    expect(document.querySelector(".rd-voice-pill")).toBeNull();
  });

  it("shows the downloading phase with its percent and no label", async () => {
    const download = deferred<void>();
    vi.mocked(whisperModels).mockResolvedValue([]);
    vi.mocked(whisperDownload).mockImplementation(async (_model, onProgress) => {
      onProgress({ received: 38, total: 100 });
      await download.promise;
    });
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Record voice memo" }));
    await flush();
    const mic = screen.getByRole("button", { name: "Record voice memo" });
    expect(mic.getAttribute("data-phase")).toBe("downloading");
    expect(mic.querySelector('[data-icon="mic-16"]')).toBeTruthy();
    expect(document.querySelector(".rd-mic-pct")?.textContent).toBe("38%");
    expect(document.querySelector(".rd-voice-pill")).toBeNull();
    await act(async () => {
      download.resolve();
      await download.promise;
    });
    await flush();
    expect(screen.getByRole("button", { name: "Stop recording" })).toBeTruthy();
  });
});

describe("stage 79: Throw during dictation", () => {
  it("stops recording, waits, and sends the final text once after the parent receives it", async () => {
    const final = deferred<string>();
    vi.mocked(whisperTranscribe).mockReturnValue(final.promise);
    const submitted: string[] = [];
    render(<Harness onSubmit={(text) => submitted.push(text)} />);
    await startRecordingAtCursor();
    emitAudio([0.25, 0.25, 0.25, 0.25]);

    fireEvent.click(screen.getByRole("button", { name: "Throw grapple (send)" }));
    expect(trackStop).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Transcribing…" }).getAttribute("data-phase")).toBe(
      "transcribing",
    );
    const pill = document.querySelector(".rd-voice-pill") as HTMLElement;
    expect(pill.textContent).toContain("Transcribing, then sending");
    const noSend = screen.getByRole("button", { name: "Don’t send" });
    expect(noSend).toBeTruthy();
    const throwButton = screen.getByRole("button", { name: "Throw grapple (send)" }) as HTMLButtonElement;
    expect(throwButton.disabled).toBe(true);
    expect(vi.mocked(whisperTranscribe).mock.calls).toHaveLength(1);

    await act(async () => {
      final.resolve("Final words.");
      await final.promise;
    });
    await waitFor(() => expect(submitted).toEqual(["Final words."]));
    expect(composerText()).toBe("Final words.");
    expect(submitted).toHaveLength(1);
    expect(vi.mocked(whisperTranscribe).mock.calls).toHaveLength(1);
    expect(document.querySelector(".rd-voice-pill")).toBeNull();
  });

  it("Return while recording stops, transcribes and sends, and a click does not send twice", async () => {
    const final = deferred<string>();
    vi.mocked(whisperTranscribe).mockReturnValue(final.promise);
    const submitted: string[] = [];
    render(<Harness onSubmit={(text) => submitted.push(text)} />);
    await startRecordingAtCursor();
    emitAudio([0.25, 0.25, 0.25, 0.25]);

    pressInComposer("Enter");
    await flush();
    expect(document.querySelector(".rd-voice-pill")?.textContent).toContain(
      "Transcribing, then sending",
    );
    fireEvent.click(screen.getByRole("button", { name: "Throw grapple (send)" }));
    pressInComposer("Enter");
    await flush();
    expect(vi.mocked(whisperTranscribe).mock.calls).toHaveLength(1);

    await act(async () => {
      final.resolve("Only once.");
      await final.promise;
    });
    await waitFor(() => expect(submitted).toEqual(["Only once."]));
    expect(submitted).toHaveLength(1);
    expect(vi.mocked(whisperTranscribe).mock.calls).toHaveLength(1);
  });

  it("waits to send while transcribing and Don’t send cancels only the send", async () => {
    const transcription = deferred<string>();
    vi.mocked(whisperTranscribe).mockReturnValue(transcription.promise);
    const submitted: string[] = [];
    render(<Harness onSubmit={(text) => submitted.push(text)} />);
    await startRecordingAtCursor();
    emitAudio([0.25, 0.25, 0.25, 0.25]);
    fireEvent.click(screen.getByRole("button", { name: "Stop recording" }));
    expect(document.querySelector(".rd-voice-pill")?.textContent).toBe("Transcribing");
    expect(screen.queryByRole("button", { name: "Don’t send" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Throw grapple (send)" }));
    expect(document.querySelector(".rd-voice-pill")?.textContent).toContain(
      "Transcribing, then sending",
    );
    fireEvent.click(screen.getByRole("button", { name: "Don’t send" }));
    const pill = document.querySelector(".rd-voice-pill") as HTMLElement;
    expect(pill.textContent).toBe("Transcribing");
    expect(screen.queryByRole("button", { name: "Don’t send" })).toBeNull();
    expect(
      (screen.getByRole("button", { name: "Throw grapple (send)" }) as HTMLButtonElement).disabled,
    ).toBe(false);

    await act(async () => {
      transcription.resolve("Not sent.");
      await transcription.promise;
    });
    await waitFor(() => expect(composerText()).toBe("Not sent."));
    await flush();
    expect(submitted).toEqual([]);
    expect(document.querySelector(".rd-voice-pill")).toBeNull();
  });

  it("keeps a blocked Throw blocked while recording continues", async () => {
    render(<Harness model={null} />);
    await startRecordingAtCursor();
    emitAudio([0.25, 0.25, 0.25, 0.25]);
    pressInComposer("Enter");
    await flush();
    expect(screen.getByRole("button", { name: "Stop recording" })).toBeTruthy();
    expect(trackStop).not.toHaveBeenCalled();
    expect(vi.mocked(whisperTranscribe).mock.calls).toHaveLength(0);
    expect(document.querySelector(".rd-voice-pill")).toBeNull();
  });

  it("keeps the Stop button for a streaming reply", () => {
    const onStop = vi.fn();
    const submitted: string[] = [];
    render(
      <Harness
        streaming
        onStop={onStop}
        onSubmit={(text) => submitted.push(text)}
      />,
    );
    const stop = screen.getByRole("button", { name: "Stop" });
    fireEvent.click(stop);
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(submitted).toEqual([]);
  });
});

describe("stage 79: failures, silence and chat ownership", () => {
  it("a failed Throw sends nothing and keeps the box", async () => {
    const transcription = deferred<string>();
    vi.mocked(whisperTranscribe).mockReturnValue(transcription.promise);
    const submitted: string[] = [];
    render(
      <Harness initial="keep me" onSubmit={(text) => submitted.push(text)} />,
    );
    await startRecording();
    emitAudio([0.25, 0.25, 0.25, 0.25]);
    fireEvent.click(screen.getByRole("button", { name: "Throw grapple (send)" }));
    await act(async () => {
      transcription.reject({ kind: "voice", message: "Whisper failed." });
      await transcription.promise.catch(() => {});
    });
    await flush();
    expect(submitted).toEqual([]);
    expect(composerText()).toBe("keep me");
    const pill = document.querySelector(".rd-voice-pill") as HTMLElement;
    expect(pill.textContent).toBe("Couldn’t finish transcribing. Nothing was sent.");
    expect(pill.getAttribute("data-tone")).toBe("problem");
    expect(screen.getByRole("button", { name: "Record voice memo" }).getAttribute("title")).toBe(
      "Whisper failed.",
    );
  });

  it("shows the try-again failure without live words and clears it when typing", async () => {
    vi.mocked(whisperTranscribe).mockRejectedValueOnce({
      kind: "voice",
      message: "Whisper failed.",
    });
    render(<Harness />);
    await startRecordingAtCursor();
    emitAudio([0.25, 0.25, 0.25, 0.25]);
    fireEvent.click(screen.getByRole("button", { name: "Stop recording" }));
    await waitFor(() =>
      expect(document.querySelector(".rd-voice-pill")?.textContent).toBe(
        "Couldn’t transcribe that. Press the mic to try again.",
      ),
    );
    expect(document.querySelector(".rd-voice-pill")?.getAttribute("data-tone")).toBe("problem");
    typeInComposer("typing");
    expect(document.querySelector(".rd-voice-pill")).toBeNull();
    expect(screen.getByRole("button", { name: "Record voice memo" }).getAttribute("title")).toBe(
      "Whisper failed.",
    );
  });

  it("shows the check-last-words failure when live words are in the box", async () => {
    vi.useFakeTimers();
    const failure = deferred<string>();
    vi.mocked(whisperTranscribe)
      .mockResolvedValueOnce("hello there")
      .mockReturnValueOnce(failure.promise);
    render(<Harness />);
    await startRecordingAtCursor();
    await feedAudio(1);
    expect(composerText()).toBe("Hello there");
    fireEvent.click(screen.getByRole("button", { name: "Stop recording" }));
    await act(async () => {
      vi.advanceTimersByTime(10);
      for (let index = 0; index < 10; index += 1) await Promise.resolve();
    });
    await act(async () => {
      failure.reject({ kind: "voice", message: "Whisper failed." });
      await failure.promise.catch(() => {});
    });
    await act(async () => {
      for (let index = 0; index < 10; index += 1) await Promise.resolve();
    });
    expect(composerText()).toBe("Hello there");
    expect(document.querySelector(".rd-voice-pill")?.textContent).toBe(
      "Couldn’t finish transcribing. Check the last words.",
    );
  });

  it("keeps denied, blocked and download failures without a label unless a Throw waited", async () => {
    vi.mocked(navigator.mediaDevices.getUserMedia).mockRejectedValueOnce(
      new DOMException("denied", "NotAllowedError"),
    );
    const first = render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Record voice memo" }));
    await flush();
    expect(document.querySelector(".rd-voice-pill")).toBeNull();
    first.unmount();

    render(<Harness />);
    await startRecordingAtCursor();
    emitAudio([0, 0, 0, 0]);
    fireEvent.click(screen.getByRole("button", { name: "Stop recording" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Record voice memo" }).getAttribute("title")).toContain(
        "can't use the microphone",
      ),
    );
    expect(document.querySelector(".rd-voice-pill")).toBeNull();
    cleanup();

    vi.mocked(whisperModels).mockResolvedValue([]);
    vi.mocked(whisperDownload).mockRejectedValueOnce({
      kind: "voice",
      message: "The Whisper download failed.",
    });
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Record voice memo" }));
    await flush();
    expect(document.querySelector(".rd-voice-pill")).toBeNull();
    expect(screen.getByRole("button", { name: "Record voice memo" }).getAttribute("title")).toBe(
      "The Whisper download failed.",
    );
    cleanup();

    const submitted: string[] = [];
    render(<Harness onSubmit={(text) => submitted.push(text)} />);
    await startRecordingAtCursor();
    emitAudio([0, 0, 0, 0]);
    fireEvent.click(screen.getByRole("button", { name: "Throw grapple (send)" }));
    await flush();
    expect(document.querySelector(".rd-voice-pill")?.textContent).toBe(
      "Couldn’t finish transcribing. Nothing was sent.",
    );
    expect(submitted).toEqual([]);
  });

  it("treats silence as no failure and sends typed text, or nothing when empty", async () => {
    const submitted: string[] = [];
    const first = render(
      <Harness initial="typed only" onSubmit={(text) => submitted.push(text)} />,
    );
    await startRecording();
    emitAudio([0.0005, 0.0005, 0.0005, 0.0005]);
    fireEvent.click(screen.getByRole("button", { name: "Throw grapple (send)" }));
    await waitFor(() => expect(submitted).toEqual(["typed only"]));
    expect(vi.mocked(whisperTranscribe).mock.calls).toHaveLength(0);
    expect(document.querySelector(".rd-voice-pill")).toBeNull();
    first.unmount();

    const secondSubmitted: string[] = [];
    render(<Harness onSubmit={(text) => secondSubmitted.push(text)} />);
    await startRecordingAtCursor();
    emitAudio([0.0005, 0.0005, 0.0005, 0.0005]);
    fireEvent.click(screen.getByRole("button", { name: "Throw grapple (send)" }));
    await flush();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Record voice memo" })).toBeTruthy(),
    );
    expect(secondSubmitted).toEqual([]);
    expect(composerText()).toBe("");
    expect(document.querySelector(".rd-voice-pill")).toBeNull();
  });

  it("sends typed text when the final transcription has no words", async () => {
    vi.mocked(whisperTranscribe).mockResolvedValueOnce("[BLANK_AUDIO]");
    const submitted: string[] = [];
    render(
      <Harness initial="typed only" onSubmit={(text) => submitted.push(text)} />,
    );
    await startRecording();
    emitAudio([0.25, 0.25, 0.25, 0.25]);
    fireEvent.click(screen.getByRole("button", { name: "Throw grapple (send)" }));
    await waitFor(() => expect(submitted).toEqual(["typed only"]));
    expect(composerText()).toBe("typed only");
  });

  it("drops the recording and waiting send when another chat opens", async () => {
    const transcription = deferred<string>();
    vi.mocked(whisperTranscribe).mockReturnValue(transcription.promise);
    const submitted: string[] = [];
    const { rerender } = render(
      <Harness chatKey="a" onSubmit={(text) => submitted.push(text)} />,
    );
    await startRecordingAtCursor();
    emitAudio([0.25, 0.25, 0.25, 0.25]);
    fireEvent.click(screen.getByRole("button", { name: "Throw grapple (send)" }));
    expect(trackStop).toHaveBeenCalled();

    rerender(<Harness chatKey="b" onSubmit={(text) => submitted.push(text)} />);
    await flush();
    expect(screen.getByRole("button", { name: "Record voice memo" })).toBeTruthy();
    expect(document.querySelector(".rd-voice-pill")).toBeNull();
    await act(async () => {
      transcription.resolve("Wrong chat.");
      await transcription.promise;
    });
    await flush();
    expect(submitted).toEqual([]);
  });

  it("drops a recording when another chat opens", async () => {
    const { rerender } = render(<Harness chatKey="a" />);
    await startRecordingAtCursor();
    emitAudio([0.25, 0.25, 0.25, 0.25]);
    rerender(<Harness chatKey="b" />);
    await flush();
    expect(trackStop).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Record voice memo" })).toBeTruthy();
    expect(vi.mocked(whisperTranscribe).mock.calls).toHaveLength(0);
  });

  it("drops a waiting send when the prompt bar closes", async () => {
    const transcription = deferred<string>();
    vi.mocked(whisperTranscribe).mockReturnValue(transcription.promise);
    const submitted: string[] = [];
    const view = render(
      <Harness onSubmit={(text) => submitted.push(text)} />,
    );
    await startRecordingAtCursor();
    emitAudio([0.25, 0.25, 0.25, 0.25]);
    fireEvent.click(screen.getByRole("button", { name: "Throw grapple (send)" }));
    view.unmount();
    await act(async () => {
      transcription.resolve("After close.");
      await transcription.promise;
    });
    await flush();
    expect(submitted).toEqual([]);
  });
});

describe("stage 79: live words and the editor", () => {
  it("shows one unmergeable live node, replaces it with the final text and undoes as one step", async () => {
    vi.useFakeTimers();
    vi.mocked(whisperTranscribe)
      .mockResolvedValueOnce("hello there")
      .mockResolvedValueOnce("hello there friend.");
    render(<Harness />);
    await startRecordingAtCursor();
    await feedAudio(1);
    expect(composerText()).toBe("Hello there");
    const live = textNodes();
    expect(live).toHaveLength(1);
    expect(live[0]?.text).toBe("Hello there");
    expect(live[0]?.unmergeable).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Stop recording" }));
    await act(async () => {
      for (let index = 0; index < 12; index += 1) await Promise.resolve();
    });
    expect(composerText()).toBe("Hello there friend.");
    expect(vi.mocked(whisperTranscribe).mock.calls).toHaveLength(2);

    vi.useRealTimers();
    pressInComposer("z", { metaKey: true });
    await settleComposer();
    expect(composerText()).toBe("");
  });

  it("keeps text before and after the cursor and lets typing elsewhere stay", async () => {
    vi.useFakeTimers();
    vi.mocked(whisperTranscribe)
      .mockResolvedValueOnce("there")
      .mockResolvedValueOnce("there friend");
    render(<Harness initial="Hello world" />);
    setCaret(6);
    await startRecording();
    await feedAudio(1);
    expect(composerText()).toBe("Hello there world");

    setCaret(0);
    insertAtCaret("Intro. ");
    await act(async () => {
      for (let index = 0; index < 5; index += 1) await Promise.resolve();
    });
    expect(composerText()).toBe("Intro. Hello there world");
    expect(screen.getByRole("button", { name: "Stop recording" })).toBeTruthy();

    await feedAudio(1);
    expect(composerText()).toBe("Intro. Hello there friend world");
  });

  it("shows the gray tail with the dictation-tail highlight when the API exists, and works without it", async () => {
    vi.useFakeTimers();
    const originalCss = Object.getOwnPropertyDescriptor(globalThis, "CSS");
    const originalHighlight = Object.getOwnPropertyDescriptor(globalThis, "Highlight");
    const highlights = new Map<string, unknown>();
    class FakeHighlight {
      constructor(...ranges: Range[]) {
        this.ranges = ranges;
      }
      ranges: Range[];
    }
    Object.defineProperty(globalThis, "CSS", {
      configurable: true,
      value: {
        highlights: {
          set: (name: string, value: unknown) => highlights.set(name, value),
          delete: (name: string) => highlights.delete(name),
        },
      },
    });
    Object.defineProperty(globalThis, "Highlight", {
      configurable: true,
      value: FakeHighlight,
    });
    try {
      vi.mocked(whisperTranscribe)
        .mockResolvedValueOnce("hello there")
        .mockResolvedValueOnce("hello there friend");
      render(<Harness />);
      await startRecordingAtCursor();
      await feedAudio(1);
      await feedAudio(1);
      expect(composerText()).toBe("Hello there friend");
      const highlight = highlights.get("dictation-tail") as FakeHighlight | undefined;
      expect(highlight).toBeTruthy();
      expect(highlight?.ranges.map((range) => range.toString()).join("")).toBe("friend");
    } finally {
      cleanup();
      vi.useRealTimers();
      if (originalCss) Object.defineProperty(globalThis, "CSS", originalCss);
      else Reflect.deleteProperty(globalThis, "CSS");
      if (originalHighlight) Object.defineProperty(globalThis, "Highlight", originalHighlight);
      else Reflect.deleteProperty(globalThis, "Highlight");
    }

    if (originalCss) Object.defineProperty(globalThis, "CSS", originalCss);
    else Reflect.deleteProperty(globalThis, "CSS");
    if (originalHighlight) Object.defineProperty(globalThis, "Highlight", originalHighlight);
    else Reflect.deleteProperty(globalThis, "Highlight");
    vi.useFakeTimers();
    vi.mocked(whisperTranscribe).mockReset().mockResolvedValueOnce("no highlights");
    render(<Harness />);
    await startRecordingAtCursor();
    await feedAudio(1);
    expect(composerText()).toBe("No highlights");
    expect(document.querySelector(".t-composer-input mark")).toBeNull();
  });

  it("stops recording and skips the final pass when the person edits the live words", async () => {
    vi.useFakeTimers();
    vi.mocked(whisperTranscribe).mockResolvedValueOnce("hello there");
    render(<Harness />);
    await startRecordingAtCursor();
    await feedAudio(1);
    expect(composerText()).toBe("Hello there");
    expect(vi.mocked(whisperTranscribe).mock.calls).toHaveLength(1);

    editLiveWords("hello there!");
    await act(async () => {
      for (let index = 0; index < 8; index += 1) await Promise.resolve();
    });
    expect(trackStop).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Record voice memo" })).toBeTruthy();
    expect(composerText()).toBe("hello there!");
    await act(async () => {
      vi.advanceTimersByTime(1500);
      for (let index = 0; index < 8; index += 1) await Promise.resolve();
    });
    expect(vi.mocked(whisperTranscribe).mock.calls).toHaveLength(1);
  });

  it("drops a waiting send when the person edits the live words during the final pass", async () => {
    vi.useFakeTimers();
    const final = deferred<string>();
    vi.mocked(whisperTranscribe)
      .mockResolvedValueOnce("hello there")
      .mockReturnValueOnce(final.promise);
    const submitted: string[] = [];
    render(<Harness onSubmit={(text) => submitted.push(text)} />);
    await startRecordingAtCursor();
    await feedAudio(1);
    fireEvent.click(screen.getByRole("button", { name: "Throw grapple (send)" }));
    await act(async () => {
      for (let index = 0; index < 8; index += 1) await Promise.resolve();
    });
    expect(vi.mocked(whisperTranscribe).mock.calls).toHaveLength(2);

    editLiveWords("hello there!");
    await act(async () => {
      for (let index = 0; index < 8; index += 1) await Promise.resolve();
    });
    expect(document.querySelector(".rd-voice-pill")).toBeNull();
    await act(async () => {
      final.resolve("Old final.");
      await final.promise;
    });
    await act(async () => {
      for (let index = 0; index < 8; index += 1) await Promise.resolve();
    });
    expect(submitted).toEqual([]);
    expect(composerText()).toBe("hello there!");
  });

  it("waits for a running pass after stopping and never lets it replace the final text", async () => {
    vi.useFakeTimers();
    const live = deferred<string>();
    vi.mocked(whisperTranscribe)
      .mockReturnValueOnce(live.promise)
      .mockResolvedValueOnce("Final words.");
    render(<Harness />);
    await startRecordingAtCursor();
    await feedAudio(1);
    expect(vi.mocked(whisperTranscribe).mock.calls).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Stop recording" }));
    await act(async () => {
      for (let index = 0; index < 8; index += 1) await Promise.resolve();
    });
    expect(vi.mocked(whisperTranscribe).mock.calls).toHaveLength(1);

    await act(async () => {
      live.resolve("Late live words");
      await live.promise;
    });
    await act(async () => {
      for (let index = 0; index < 12; index += 1) await Promise.resolve();
    });
    expect(vi.mocked(whisperTranscribe).mock.calls).toHaveLength(2);
    expect(composerText()).toBe("Final words.");
  });

  it("removes the live words when the final pass finds no words", async () => {
    vi.useFakeTimers();
    vi.mocked(whisperTranscribe)
      .mockResolvedValueOnce("hallucination")
      .mockResolvedValueOnce("[BLANK_AUDIO]");
    render(<Harness />);
    await startRecordingAtCursor();
    await feedAudio(1);
    expect(composerText()).toBe("Hallucination");
    fireEvent.click(screen.getByRole("button", { name: "Stop recording" }));
    await act(async () => {
      for (let index = 0; index < 12; index += 1) await Promise.resolve();
    });
    expect(composerText()).toBe("");
    expect(screen.getByRole("button", { name: "Record voice memo" })).toBeTruthy();
  });
});
