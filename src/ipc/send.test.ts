// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Channel, invoke } from "@tauri-apps/api/core";
import type { SendEvent, SendRequest } from "../core/providers/send-events";
import { cancelSend, send } from "./send";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  Channel: class MockChannel {
    onmessage: ((event: unknown) => void) | null = null;
  },
}));

const internals = window as unknown as { __TAURI_INTERNALS__?: unknown };

beforeEach(() => {
  internals.__TAURI_INTERNALS__ = {};
});

afterEach(() => {
  delete internals.__TAURI_INTERNALS__;
  vi.clearAllMocks();
});

const request: SendRequest = {
  sendId: "send-1",
  provider: "anthropic",
  url: "https://api.anthropic.com/v1/messages",
  headers: [["content-type", "application/json"]],
  body: '{ "model" : "claude-opus-5-5" }',
  connectTimeoutMs: 15000,
  idleTimeoutMs: 60000,
};

describe("send", () => {
  it("invokes send with the request and a Channel", async () => {
    vi.mocked(invoke).mockResolvedValue(undefined);
    await send(request, () => {});
    expect(vi.mocked(invoke)).toHaveBeenCalledTimes(1);
    const call = vi.mocked(invoke).mock.calls[0];
    expect(call?.[0]).toBe("send");
    const payload = call?.[1] as { request: SendRequest; onEvent: unknown };
    expect(payload.request).toEqual(request);
    expect(payload.onEvent).toBeInstanceOf(Channel);
  });

  it("converts chunk bytes to a Uint8Array before the callback", async () => {
    vi.mocked(invoke).mockResolvedValue(undefined);
    const events: SendEvent[] = [];
    await send(request, (event) => events.push(event));

    const call = vi.mocked(invoke).mock.calls[0];
    const payload = call?.[1] as {
      onEvent: { onmessage: (event: unknown) => void } | null;
    };
    payload.onEvent?.onmessage({ type: "chunk", bytes: [104, 105] });

    expect(events).toHaveLength(1);
    expect(events[0]).toEqual({ type: "chunk", bytes: new Uint8Array([104, 105]) });
  });

  it("passes other events through unchanged", async () => {
    vi.mocked(invoke).mockResolvedValue(undefined);
    const events: SendEvent[] = [];
    await send(request, (event) => events.push(event));

    const call = vi.mocked(invoke).mock.calls[0];
    const payload = call?.[1] as {
      onEvent: { onmessage: (event: unknown) => void } | null;
    };
    payload.onEvent?.onmessage({ type: "head", status: 200, requestId: "req_1" });
    payload.onEvent?.onmessage({ type: "end" });

    expect(events).toEqual([
      { type: "head", status: 200, requestId: "req_1" },
      { type: "end" },
    ]);
  });

  it("rejects with no_app outside the Grapple window", async () => {
    delete internals.__TAURI_INTERNALS__;

    await expect(send(request, () => {})).rejects.toEqual({
      kind: "no_app",
      message: expect.any(String),
    });
    expect(vi.mocked(invoke)).not.toHaveBeenCalled();
  });
});

describe("cancelSend", () => {
  it("invokes cancel_send with the send id", async () => {
    vi.mocked(invoke).mockResolvedValue(undefined);
    await cancelSend("send-1");
    expect(vi.mocked(invoke)).toHaveBeenCalledWith("cancel_send", { sendId: "send-1" });
  });
});
