// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import App from "./App";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import type { SendEvent, SendRequest } from "../core/providers/send-events";
import { storedNowLine } from "../core/now";
import { encodeVoiceSamples } from "../core/voice";
import { getAppInfo } from "../ipc/app";
import { deleteKey, keyStatus } from "../ipc/keys";
import { cancelSend } from "../ipc/send";
import { openRouterModels } from "../ipc/openrouter";
import {
  whisperDownload,
  whisperDownloadCancel,
  whisperModels,
  whisperRemove,
  whisperSetModel,
  whisperTranscribe,
} from "../ipc/voice";
import { composerText, pressInComposer } from "./test-utils/composer";
import { resetPrefsForTests } from "./prefs";

vi.mock("../ipc/app", () => ({ getAppInfo: vi.fn() }));
vi.mock("../ipc/keys", () => ({ keyStatus: vi.fn(), saveKey: vi.fn(), deleteKey: vi.fn() }));
vi.mock("../ipc/send", () => ({ send: vi.fn(), cancelSend: vi.fn() }));
vi.mock("../ipc/openrouter", () => ({
  openRouterModels: vi.fn(),
  openRouterSignIn: vi.fn(),
  cancelOpenRouterSignIn: vi.fn(),
  openOpenRouterKeys: vi.fn(),
}));
vi.mock("../ipc/voice", () => ({
  whisperModels: vi.fn(),
  whisperDownload: vi.fn(),
  whisperDownloadCancel: vi.fn(),
  whisperRemove: vi.fn(),
  whisperSetModel: vi.fn(),
  whisperTranscribe: vi.fn(),
}));
vi.mock("../ipc/ollama", () => ({
  ollamaShow: vi.fn(),
  ollamaModels: vi.fn(),
  openOllamaKeys: vi.fn(),
  invalidateOllamaModels: vi.fn(),
}));
vi.mock("../ipc/attachments", () => ({
  attachmentPick: vi.fn(),
  attachmentPut: vi.fn(),
  attachmentGet: vi.fn(),
}));

const NOW = "2026-12-15T10:00:00.000Z";
const encoder = new TextEncoder();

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
  constructor(public options?: AudioContextOptions) {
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

function makeDeps(send: (request: SendRequest, onEvent: (event: SendEvent) => void) => Promise<void>): ReplyDeps {
  let next = 0;
  return {
    now: () => NOW,
    sleep: async () => {},
    newId: () => `id-${++next}`,
    send,
  };
}

function sseWithText(text: string): string {
  const events = [
    {
      type: "message_start",
      message: { id: "msg_TEST", usage: { input_tokens: 3, output_tokens: 1 } },
    },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
    {
      type: "message_delta",
      delta: { stop_reason: "end_turn", stop_sequence: null },
      usage: { output_tokens: 1 },
    },
    { type: "message_stop" },
  ];
  return events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("");
}

function lastUserContent(body: string): string {
  const parsed = JSON.parse(body) as { messages: Array<{ role: string; content: string }> };
  const users = parsed.messages.filter((message) => message.role === "user");
  return users[users.length - 1]?.content ?? "";
}

beforeEach(() => {
  resetPrefsForTests();
  window.localStorage.clear();
  window.localStorage.setItem("grapple.chatNaming.v1", "off");
  processors = [];
  trackStop = vi.fn();
  vi.mocked(getAppInfo).mockResolvedValue({ name: "Grapple", version: "0.1.0" });
  vi.mocked(keyStatus).mockImplementation(async (provider: string) => provider === "anthropic");
  vi.mocked(deleteKey).mockResolvedValue(undefined);
  vi.mocked(cancelSend).mockResolvedValue(undefined);
  vi.mocked(openRouterModels).mockResolvedValue('{"data":[]}');
  vi.mocked(whisperModels).mockResolvedValue(["base"]);
  vi.mocked(whisperDownload).mockResolvedValue(undefined);
  vi.mocked(whisperDownloadCancel).mockResolvedValue(undefined);
  vi.mocked(whisperRemove).mockResolvedValue(undefined);
  vi.mocked(whisperSetModel).mockResolvedValue(undefined);
  vi.mocked(whisperTranscribe).mockResolvedValue("hello from voice");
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
  Reflect.deleteProperty(window, "AudioContext");
  Reflect.deleteProperty(navigator, "mediaDevices");
  vi.clearAllMocks();
});

describe("stage 37 rule 76: audio stays on this Mac", () => {
  it("records, transcribes locally, inserts text and sends only that text in the receipt", async () => {
    const bodies: string[] = [];
    const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
      bodies.push(request.body);
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 200, requestId: "req_TEST" });
      onEvent({ type: "chunk", bytes: encoder.encode(sseWithText("ok")) });
      onEvent({ type: "end" });
    };
    render(
      <ReplyDepsProvider deps={makeDeps(send)}>
        <App />
      </ReplyDepsProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    fireEvent.click(document.querySelector(".t-model") as HTMLButtonElement);
    fireEvent.click(await screen.findByRole("option", { name: /Claude Opus 5\.5/ }));

    const mic = await screen.findByRole("button", { name: "Record voice memo" });
    fireEvent.click(mic);
    const stop = await screen.findByRole("button", { name: "Stop recording" });
    const samples = [0.25, 0.25, 0.25, 0.25];
    const audioBase64 = encodeVoiceSamples(new Float32Array(samples));
    const processor = processors[processors.length - 1];
    act(() => {
      processor?.onaudioprocess?.({
        inputBuffer: { getChannelData: () => new Float32Array(samples) },
      });
    });
    fireEvent.click(stop);
    await waitFor(() => expect(composerText()).toBe("Hello from voice"));
    expect(vi.mocked(whisperTranscribe).mock.calls[0]?.[0]).toBe(audioBase64);

    await act(async () => {
      pressInComposer("Enter");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await screen.findByText("ok");
    expect(bodies).toHaveLength(1);
    const line = storedNowLine(
      new Date(NOW),
      Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
    );
    expect(lastUserContent(bodies[0] ?? "")).toBe(`${line}\n\nHello from voice`);
    const sent = bodies[0] ?? "";
    expect(sent).not.toContain(audioBase64);
    expect(sent).not.toContain("0.25");
    const receiptBody = screen.getByTestId("request-body").textContent ?? "";
    expect(lastUserContent(receiptBody)).toBe(`${line}\n\nHello from voice`);
    expect(receiptBody).not.toContain(audioBase64);
    expect(screen.getByTestId("user-message").textContent).toContain("Hello from voice");
  });
});
