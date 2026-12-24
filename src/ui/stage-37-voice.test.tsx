// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import PromptComposer from "./composer/PromptComposer";
import Settings from "./Settings";
import { startVoiceCapture } from "./composer/voice-capture";
import { composerInput, composerText, typeInComposer } from "./test-utils/composer";
import { loadVoiceModel, resetPrefsForTests, saveVoiceModel } from "./prefs";
import {
  whisperDownload,
  whisperDownloadCancel,
  whisperModels,
  whisperRemove,
  whisperSetModel,
  whisperTranscribe,
} from "../ipc/voice";
import { keyStatus, saveKey, deleteKey } from "../ipc/keys";
import { libraryRoot } from "../ipc/library";
import { ollamaModels, openOllamaKeys } from "../ipc/ollama";
import { cancelOpenRouterSignIn, openOpenRouterKeys } from "../ipc/openrouter";

vi.mock("../ipc/voice", () => ({
  whisperModels: vi.fn(),
  whisperDownload: vi.fn(),
  whisperDownloadCancel: vi.fn(),
  whisperRemove: vi.fn(),
  whisperSetModel: vi.fn(),
  whisperTranscribe: vi.fn(),
}));
vi.mock("../ipc/keys", () => ({
  keyStatus: vi.fn(),
  saveKey: vi.fn(),
  deleteKey: vi.fn(),
}));
vi.mock("../ipc/library", () => ({ libraryRoot: vi.fn() }));
vi.mock("../ipc/ollama", () => ({
  ollamaShow: vi.fn(),
  ollamaModels: vi.fn(),
  invalidateOllamaModels: vi.fn(),
  openOllamaKeys: vi.fn(),
}));
vi.mock("../ipc/openrouter", () => ({
  openRouterSignIn: vi.fn(),
  cancelOpenRouterSignIn: vi.fn(),
  openOpenRouterKeys: vi.fn(),
  openRouterModels: vi.fn(),
}));
vi.mock("../ipc/attachments", () => ({
  attachmentPick: vi.fn(),
  attachmentPut: vi.fn(),
  attachmentGet: vi.fn(),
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
let contextOptions: AudioContextOptions[] = [];
let trackStop = vi.fn();

class FakeAudioContext {
  sampleRate: number;
  destination = {};
  constructor(options?: AudioContextOptions) {
    contextOptions.push(options ?? {});
    this.sampleRate = options?.sampleRate ?? 16000;
  }
  createMediaStreamSource() {
    return { connect: vi.fn(), disconnect: vi.fn() };
  }
  createScriptProcessor() {
    const node: FakeProcessor = {
      connect: vi.fn(),
      disconnect: vi.fn(),
      onaudioprocess: null,
    };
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

function emitAudio(values: number[]): void {
  const processor = processors[processors.length - 1];
  if (!processor?.onaudioprocess) throw new Error("No audio processor is recording.");
  act(() => {
    processor.onaudioprocess?.({
      inputBuffer: { getChannelData: () => new Float32Array(values) },
    });
  });
}

function Harness() {
  const [value, setValue] = useState("");
  return (
    <PromptComposer
      value={value}
      onChange={setValue}
      onSubmit={() => {}}
      placeholder="Message"
      model={{ provider: "demo", id: "grapple-demo" }}
      onModelChange={() => {}}
      onOpenSettings={() => {}}
    />
  );
}

function focusComposer(): void {
  typeInComposer("");
}

async function readyMic(): Promise<HTMLElement> {
  focusComposer();
  return await screen.findByRole("button", { name: "Record voice memo" });
}

beforeEach(() => {
  resetPrefsForTests();
  window.localStorage.clear();
  processors = [];
  contextOptions = [];
  trackStop = vi.fn();
  vi.mocked(whisperModels).mockResolvedValue([]);
  vi.mocked(whisperDownload).mockResolvedValue(undefined);
  vi.mocked(whisperDownloadCancel).mockResolvedValue(undefined);
  vi.mocked(whisperRemove).mockResolvedValue(undefined);
  vi.mocked(whisperSetModel).mockResolvedValue(undefined);
  vi.mocked(whisperTranscribe).mockResolvedValue("");
  vi.mocked(keyStatus).mockResolvedValue(false);
  vi.mocked(saveKey).mockResolvedValue(undefined);
  vi.mocked(deleteKey).mockResolvedValue(undefined);
  vi.mocked(libraryRoot).mockResolvedValue("/Users/test/Documents/Grapple");
  vi.mocked(ollamaModels).mockResolvedValue(JSON.stringify({ models: [] }));
  vi.mocked(openOllamaKeys).mockResolvedValue(undefined);
  vi.mocked(cancelOpenRouterSignIn).mockResolvedValue(undefined);
  vi.mocked(openOpenRouterKeys).mockResolvedValue(undefined);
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
  resetPrefsForTests();
  Reflect.deleteProperty(window, "AudioContext");
  Reflect.deleteProperty(navigator, "mediaDevices");
  vi.clearAllMocks();
});

describe("stage 37: voice in the composer", () => {
  it("starts the first download on the first press, shows the percent, records and inserts at the cursor", async () => {
    const download = deferred<void>();
    let progress: ((value: { received: number; total: number }) => void) | null = null;
    vi.mocked(whisperDownload).mockImplementation(async (_model, onProgress) => {
      progress = onProgress;
      onProgress({ received: 38, total: 100 });
      await download.promise;
    });
    const transcription = deferred<string>();
    vi.mocked(whisperTranscribe).mockReturnValue(transcription.promise);

    render(<Harness />);
    const mic = await readyMic();
    expect(mic.className).toContain("t-rt-tool");
    expect(mic.className).toContain("rd-mic");
    expect(mic.getAttribute("title")).toBe(
      "Turn on dictation (downloads Whisper base, 148 MB, once)",
    );

    fireEvent.click(mic);
    await waitFor(() =>
      expect(whisperDownload).toHaveBeenCalledWith("base", expect.any(Function)),
    );
    await waitFor(() => expect(document.querySelector(".rd-mic-pct")?.textContent).toBe("38%"));
    expect(document.querySelector(".rd-voice-note")).toBeNull();
    expect(screen.queryByRole("button", { name: "Download" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Not now" })).toBeNull();
    expect((screen.getByRole("button", { name: "Record voice memo" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(progress).toBeTruthy();

    await act(async () => {
      download.resolve();
      await download.promise;
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const stop = await screen.findByRole("button", { name: "Stop recording" });
    expect(stop.getAttribute("aria-pressed")).toBe("true");
    expect(stop.getAttribute("title")).toBe("Stop recording");
    expect(document.querySelector(".rd-mic-pct")).toBeNull();
    expect(contextOptions).toContainEqual({ sampleRate: 16000 });
    expect(screen.getAllByRole("button", { name: "Stop recording" })).toHaveLength(1);

    expect(document.querySelectorAll(".rd-mic-level .rd-mic-bar")).toHaveLength(5);
    emitAudio([0.25, 0.25, 0.25, 0.25]);
    await waitFor(() =>
      expect(
        (document.querySelector(".rd-mic") as HTMLElement).style.getPropertyValue("--voice"),
      ).toBe("1"),
    );

    fireEvent.click(stop);
    await waitFor(() => expect(whisperTranscribe).toHaveBeenCalledTimes(1));
    expect(trackStop).toHaveBeenCalled();
    expect(String(vi.mocked(whisperTranscribe).mock.calls[0]?.[0]).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Transcribing…" }).getAttribute("title")).toBe(
      "Transcribing…",
    );

    await act(async () => {
      transcription.resolve("hello from voice");
      await transcription.promise;
    });
    await waitFor(() => expect(composerText()).toBe("Hello from voice"));
    expect(document.querySelector(".rd-voice-note")).toBeNull();
  });

  it("uses the chosen model's size and name in the mic title for a first use", async () => {
    saveVoiceModel("small");
    render(<Harness />);
    const mic = await readyMic();
    expect(mic.getAttribute("title")).toBe(
      "Turn on dictation (downloads Whisper small, 488 MB, once)",
    );
    fireEvent.click(mic);
    await waitFor(() =>
      expect(whisperDownload).toHaveBeenCalledWith("small", expect.any(Function)),
    );
    expect(document.querySelector(".rd-voice-note")).toBeNull();
  });

  it("puts a download error in the mic title with no note and the next press downloads again", async () => {
    vi.mocked(whisperModels).mockResolvedValue([]);
    vi.mocked(whisperDownload).mockRejectedValueOnce({
      kind: "voice",
      message: "The Whisper download didn't match its checksum. Try again.",
    });
    render(<Harness />);
    const mic = await readyMic();
    fireEvent.click(mic);
    await waitFor(() => expect(whisperDownload).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Record voice memo" }).getAttribute("title")).toBe(
        "The Whisper download didn't match its checksum. Try again.",
      ),
    );
    expect(document.querySelector(".rd-voice-note")).toBeNull();
    expect(document.querySelector(".rd-mic-pct")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Download" })).toBeNull();
    const second = deferred<void>();
    vi.mocked(whisperDownload).mockImplementation(async () => {
      await second.promise;
    });
    fireEvent.click(screen.getByRole("button", { name: "Record voice memo" }));
    await waitFor(() => expect(whisperDownload).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("button", { name: "Record voice memo" }).getAttribute("title")).toBe(
      "Downloading Whisper base",
    );
    expect(document.querySelector(".rd-mic-pct")).toBeTruthy();
    expect(document.querySelector(".rd-voice-note")).toBeNull();
    await act(async () => {
      second.resolve();
      await second.promise;
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await screen.findByRole("button", { name: "Stop recording" });
  });

  it("puts the denied microphone sentence in the mic title with no note", async () => {
    vi.mocked(whisperModels).mockResolvedValue(["base"]);
    vi.mocked(navigator.mediaDevices.getUserMedia).mockRejectedValue(
      new DOMException("denied", "NotAllowedError"),
    );
    render(<Harness />);
    fireEvent.click(await readyMic());
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Record voice memo" }).getAttribute("title")).toBe(
        "Grapple can't use the microphone. Allow it in System Settings, Privacy & Security, Microphone.",
      ),
    );
    expect(document.querySelector(".rd-voice-note")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("stops by itself at the sample limit", async () => {
    const onSamples = vi.fn();
    const onLevel = vi.fn();
    const capture = await startVoiceCapture({
      maxSamples: 4,
      onLevel,
      onSamples,
    });
    emitAudio([0.1, 0.2, 0.3, 0.4, 0.5, 0.6]);
    expect(onSamples).toHaveBeenCalledTimes(1);
    const [samples, hitLimit] = onSamples.mock.calls[0] as [Float32Array, boolean];
    expect(samples.length).toBe(4);
    [0.1, 0.2, 0.3, 0.4].forEach((value, index) => {
      expect(samples[index]).toBeCloseTo(value, 5);
    });
    expect(hitLimit).toBe(true);
    expect(trackStop).toHaveBeenCalled();
    capture.cancel();
  });

  it("goes back to idle with no note when the recording is all near zero", async () => {
    vi.mocked(whisperModels).mockResolvedValue(["base"]);
    render(<Harness />);
    fireEvent.click(await readyMic());
    const stop = await screen.findByRole("button", { name: "Stop recording" });
    emitAudio([0, 0.0005, -0.0005, 0]);
    fireEvent.click(stop);
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Stop recording" })).toBeNull(),
    );
    expect(document.querySelector(".rd-voice-note")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(whisperTranscribe).not.toHaveBeenCalled();
    expect(composerText()).toBe("");
  });

  it("goes back to idle with no note and nothing inserted when Whisper returns no words", async () => {
    vi.mocked(whisperModels).mockResolvedValue(["base"]);
    vi.mocked(whisperTranscribe).mockResolvedValue("   ");
    render(<Harness />);
    fireEvent.click(await readyMic());
    const stop = await screen.findByRole("button", { name: "Stop recording" });
    emitAudio([0.25, 0.25, 0.25, 0.25]);
    fireEvent.click(stop);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Record voice memo" })).toBeTruthy(),
    );
    expect(whisperTranscribe).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".rd-voice-note")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(composerText()).toBe("");
  });

  it("puts the denied title with no note when the samples are all exact zeros", async () => {
    vi.mocked(whisperModels).mockResolvedValue(["base"]);
    render(<Harness />);
    fireEvent.click(await readyMic());
    const stop = await screen.findByRole("button", { name: "Stop recording" });
    emitAudio([0, 0, 0, 0]);
    fireEvent.click(stop);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Record voice memo" }).getAttribute("title")).toBe(
        "Grapple can't use the microphone. Allow it in System Settings, Privacy & Security, Microphone.",
      ),
    );
    expect(document.querySelector(".rd-voice-note")).toBeNull();
    expect(document.querySelector(".rd-voice-note button")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(whisperTranscribe).not.toHaveBeenCalled();
  });

  it("clears the failure title on the next mic press", async () => {
    vi.mocked(whisperModels).mockResolvedValue(["base"]);
    vi.mocked(whisperTranscribe).mockRejectedValueOnce({ kind: "voice", message: "Whisper failed." });
    render(<Harness />);
    fireEvent.click(await readyMic());
    let stop = await screen.findByRole("button", { name: "Stop recording" });
    emitAudio([0.25, 0.25, 0.25, 0.25]);
    fireEvent.click(stop);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Record voice memo" }).getAttribute("title")).toBe(
        "Whisper failed.",
      ),
    );
    expect(document.querySelector(".rd-voice-note")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Record voice memo" }));
    stop = await screen.findByRole("button", { name: "Stop recording" });
    expect(stop.getAttribute("title")).toBe("Stop recording");
    expect(document.querySelector(".rd-voice-note")).toBeNull();
    fireEvent.click(stop);
  });

  it("keeps a failure title when typing in the prompt", async () => {
    vi.mocked(whisperModels).mockResolvedValue(["base"]);
    vi.mocked(whisperTranscribe).mockRejectedValueOnce({ kind: "voice", message: "Whisper failed." });
    render(<Harness />);
    fireEvent.click(await readyMic());
    const stop = await screen.findByRole("button", { name: "Stop recording" });
    emitAudio([0.25, 0.25, 0.25, 0.25]);
    fireEvent.click(stop);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Record voice memo" }).getAttribute("title")).toBe(
        "Whisper failed.",
      ),
    );
    typeInComposer("typing");
    expect(screen.getByRole("button", { name: "Record voice memo" }).getAttribute("title")).toBe(
      "Whisper failed.",
    );
    expect(document.querySelector(".rd-voice-note")).toBeNull();
  });

  it("keeps a failure title until the next press with no note timer", async () => {
    vi.mocked(whisperModels).mockResolvedValue(["base"]);
    vi.mocked(whisperTranscribe).mockRejectedValueOnce({ kind: "voice", message: "Whisper failed." });
    render(<Harness />);
    fireEvent.click(await readyMic());
    const stop = await screen.findByRole("button", { name: "Stop recording" });
    emitAudio([0.25, 0.25, 0.25, 0.25]);
    fireEvent.click(stop);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Record voice memo" }).getAttribute("title")).toBe(
        "Whisper failed.",
      ),
    );
    vi.useFakeTimers();
    try {
      act(() => {
        vi.advanceTimersByTime(60_000);
      });
      expect(screen.getByRole("button", { name: "Record voice memo" }).getAttribute("title")).toBe(
        "Whisper failed.",
      );
      expect(document.querySelector(".rd-voice-note")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("has no element named Retry in the composer", async () => {
    vi.mocked(whisperModels).mockResolvedValue(["base"]);
    vi.mocked(whisperTranscribe).mockRejectedValueOnce({ kind: "voice", message: "Whisper failed." });
    render(<Harness />);
    fireEvent.click(await readyMic());
    const stop = await screen.findByRole("button", { name: "Stop recording" });
    emitAudio([0.25, 0.25, 0.25, 0.25]);
    fireEvent.click(stop);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Record voice memo" }).getAttribute("title")).toBe(
        "Whisper failed.",
      ),
    );
    const composer = document.querySelector(".t-composer") as HTMLElement;
    for (const button of composer.querySelectorAll("button")) {
      expect(button.getAttribute("aria-label")).not.toBe("Retry");
      expect(button.textContent).not.toBe("Retry");
    }
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(document.querySelector(".rd-voice-note")).toBeNull();
  });

  it("puts .t-rt-tools in the header only while expanded, and keeps formatting out of the bottom row", async () => {
    function ToolsHarness() {
      const [value, setValue] = useState("");
      return (
        <PromptComposer
          value={value}
          onChange={setValue}
          onSubmit={() => {}}
          placeholder="Message"
          model={{ provider: "demo", id: "grapple-demo" }}
          onModelChange={() => {}}
          onOpenSettings={() => {}}
          onToolsChange={() => {}}
        />
      );
    }
    render(<ToolsHarness />);
    const composer = document.querySelector(".t-composer") as HTMLElement;
    expect(document.querySelector(".t-composer-head")).toBeNull();
    await readyMic();
    const head = document.querySelector(".t-composer-head") as HTMLElement;
    const field = document.querySelector(".t-composer-field") as HTMLElement;
    const row = document.querySelector(".t-composer-row") as HTMLElement;
    expect(head).toBeTruthy();
    expect(composer.querySelector(":scope > :not(.rd-voice-at)")).toBe(head);
    expect(head.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(head.querySelector(".t-rt-tools")).toBeTruthy();
    expect(row.querySelector(".t-rt-tools")).toBeNull();
    expect(row.querySelector(".rd-attach-plus")).toBeTruthy();
    expect(row.querySelector(".rd-mic")).toBeTruthy();
    expect(head.querySelector(".rd-attach-plus")).toBeNull();
    expect(head.querySelector(".rd-mic")).toBeNull();
    for (const name of ["Bold", "Italic", "Bulleted list", "Code block"]) {
      expect(head.querySelector(`button[aria-label="${name}"]`)).toBeTruthy();
      expect(row.querySelector(`button[aria-label="${name}"]`)).toBeNull();
    }
    for (const name of ["Add files", "Record voice memo"]) {
      expect(row.querySelector(`button[aria-label="${name}"]`)).toBeTruthy();
      expect(head.querySelector(`button[aria-label="${name}"]`)).toBeNull();
    }
    const children = [...row.children];
    const tools = [...row.querySelectorAll("button")].find(
      (button) => button.textContent === "Tools",
    ) as HTMLElement;
    const model = [...row.querySelectorAll("button")].find(
      (button) => button.textContent === "model",
    ) as HTMLElement;
    const grow = row.querySelector(".t-grow") as HTMLElement;
    const throwButton = row.querySelector(".t-throw") as HTMLElement;
    expect(tools).toBeTruthy();
    expect(model).toBeTruthy();
    expect(grow).toBeTruthy();
    expect(throwButton).toBeTruthy();
    expect(children.indexOf(row.querySelector(".rd-attach-plus") as HTMLElement)).toBe(0);
    expect(children.indexOf(row.querySelector(".rd-mic") as HTMLElement)).toBe(1);
    expect(children.indexOf(row.querySelector(".rd-mic") as HTMLElement)).toBeLessThan(
      children.indexOf(tools),
    );
    expect(children.indexOf(tools)).toBeLessThan(children.indexOf(model));
    expect(children.indexOf(model)).toBeLessThan(children.indexOf(grow));
    expect(children.indexOf(grow)).toBeLessThan(children.indexOf(throwButton));
    fireEvent.blur(composerInput(), { relatedTarget: document.body });
    expect(document.querySelector(".t-composer-head")).toBeNull();
  });

  it("keeps focus in the editor when clicking each header button or its empty space", async () => {
    render(<Harness />);
    await readyMic();
    const editor = composerInput();
    const head = document.querySelector(".t-composer-head") as HTMLElement;
    const row = document.querySelector(".t-composer-row") as HTMLElement;
    expect(head).toBeTruthy();
    const headButtons = [...head.querySelectorAll("button")];
    expect(headButtons.map((button) => button.getAttribute("aria-label"))).toEqual([
      "Bold",
      "Italic",
      "Bulleted list",
      "Code block",
    ]);
    const rowButtons = [...row.querySelectorAll("button")].filter((button) =>
      ["Add files", "Record voice memo"].includes(button.getAttribute("aria-label") ?? ""),
    );
    expect(rowButtons.map((button) => button.getAttribute("aria-label"))).toEqual([
      "Add files",
      "Record voice memo",
    ]);
    for (const button of [...headButtons, ...rowButtons]) {
      editor.focus();
      expect(document.activeElement).toBe(editor);
      expect(fireEvent.mouseDown(button, { button: 0 })).toBe(false);
      expect(document.activeElement).toBe(editor);
    }
    editor.focus();
    expect(fireEvent.mouseDown(head, { button: 0 })).toBe(false);
    expect(document.activeElement).toBe(editor);
  });

  it("keeps the editor focused after clicking B in the header", async () => {
    render(<Harness />);
    await readyMic();
    const editor = composerInput();
    typeInComposer("bold");
    expect(document.activeElement).toBe(editor);
    const bold = screen.getByRole("button", { name: "Bold" });
    expect(fireEvent.mouseDown(bold, { button: 0 })).toBe(false);
    fireEvent.click(bold);
    expect(document.activeElement).toBe(editor);
  });

  it("leaves Escape and Tab to the browser when a header button has keyboard focus", async () => {
    render(<Harness />);
    await readyMic();
    const bold = screen.getByRole("button", { name: "Bold" });
    act(() => bold.focus());
    expect(document.activeElement).toBe(bold);
    expect(screen.getByRole("toolbar", { name: "Formatting" })).toBeTruthy();
    expect(fireEvent.keyDown(bold, { key: "Escape" })).toBe(true);
    expect(document.activeElement).toBe(bold);
    expect(fireEvent.keyDown(bold, { key: "Tab" })).toBe(true);
    expect(screen.getByRole("toolbar", { name: "Formatting" })).toBeTruthy();
  });

  it("puts the 5-minute limit sentence in the mic title", async () => {
    vi.mocked(whisperModels).mockResolvedValue(["base"]);
    vi.mocked(whisperTranscribe).mockResolvedValue("ok");
    render(<Harness />);
    fireEvent.click(await readyMic());
    await screen.findByRole("button", { name: "Stop recording" });
    const long = new Float32Array(300 * 16000 + 1);
    const processor = processors[processors.length - 1];
    act(() => {
      processor?.onaudioprocess?.({
        inputBuffer: { getChannelData: () => long },
      });
    });
    const mic = document.querySelector(".rd-mic") as HTMLElement;
    await waitFor(() => expect(String(mic.getAttribute("title"))).toContain("5-minute"));
    expect(screen.getByRole("button", { name: /Transcribing|Record voice memo/ })).toBeTruthy();
    expect(document.querySelector(".rd-voice-note")).toBeNull();
  });
});

describe("stage 37: Voice in Settings", () => {
  it("offers base and small with their sizes, saves the choice, and removes a downloaded model", async () => {
    vi.mocked(whisperModels).mockResolvedValue(["base"]);
    render(<Settings version="0.1.0" />);
    fireEvent.click(screen.getByRole("button", { name: "Models and keys" }));
    const base = await screen.findByRole("button", { name: "Base, 148 MB" });
    const small = screen.getByRole("button", { name: "Small, 488 MB" });
    expect(base.getAttribute("aria-pressed")).toBe("true");
    expect(small.getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(small);
    expect(loadVoiceModel()).toBe("small");
    expect(small.getAttribute("aria-pressed")).toBe("true");
    expect(whisperDownload).not.toHaveBeenCalled();

    const remove = await screen.findByRole("button", { name: "Remove Whisper base" });
    expect(remove.textContent).toBe("Remove");
    fireEvent.click(remove);
    await waitFor(() => expect(whisperRemove).toHaveBeenCalledWith("base"));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Remove Whisper base" })).toBeNull(),
    );
  });
});
