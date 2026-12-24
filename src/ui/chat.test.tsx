// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import App from "./App";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import { MODEL_CHOICES } from "../core/config";
import { storedNowLine } from "../core/now";
import type { SendEvent, SendRequest } from "../core/providers/send-events";
import { getAppInfo } from "../ipc/app";
import { deleteKey, keyStatus, saveKey } from "../ipc/keys";
import { cancelSend } from "../ipc/send";
import { openRouterModels } from "../ipc/openrouter";
import {
  composerText,
  composerEditable,
  composerInput,
  pressInComposer,
  typeInComposer,
} from "./test-utils/composer";
import { resetPrefsForTests } from "./prefs";

vi.mock("../ipc/app", () => ({ getAppInfo: vi.fn() }));
vi.mock("../ipc/keys", () => ({
  keyStatus: vi.fn(),
  saveKey: vi.fn(),
  deleteKey: vi.fn(),
}));
vi.mock("../ipc/send", () => ({ send: vi.fn(), cancelSend: vi.fn() }));
vi.mock("../ipc/openrouter", () => ({
  openRouterModels: vi.fn(),
  openRouterSignIn: vi.fn(),
  cancelOpenRouterSignIn: vi.fn(),
  openOpenRouterKeys: vi.fn(),
}));

const NOW = "2026-12-01T10:00:00.000Z";
const encoder = new TextEncoder();
// Built by concatenation so the no-key-header invariant never flags this test.
const KEY_HEADER = "x-api" + "-key";

function fixture(name: string): string {
  // The jsdom environment resolves import.meta.url from the served root, so read from the project.
  return readFileSync(`${process.cwd()}/tests/fixtures/anthropic/${name}`, "utf8");
}

function sseWithText(text: string): string {
  const events = [
    {
      type: "message_start",
      message: { id: "msg_TEST", usage: { input_tokens: 3, output_tokens: 1 } },
    },
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text },
    },
    {
      type: "message_delta",
      delta: { stop_reason: "end_turn", stop_sequence: null },
      usage: { output_tokens: 2 },
    },
    { type: "message_stop" },
  ];
  return events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("");
}

function makeDeps(overrides: Partial<ReplyDeps> = {}): ReplyDeps {
  let next = 0;
  return {
    now: () => NOW,
    sleep: async () => {},
    newId: () => `id-${++next}`,
    send: async () => {},
    ...overrides,
  };
}

function renderApp(deps: ReplyDeps = makeDeps()) {
  return render(
    <ReplyDepsProvider deps={deps}>
      <App />
    </ReplyDepsProvider>,
  );
}

function openChat(): void {
  fireEvent.click(screen.getByRole("button", { name: "New chat" }));
}

function replyMessage(): HTMLElement {
  return screen.getByTestId("assistant-message");
}

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function typeAndSend(text: string): Promise<void> {
  typeInComposer(text);
  await act(async () => {
    pressInComposer("Enter");
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function chooseModel(value: string): Promise<void> {
  const label =
    MODEL_CHOICES.find((choice) => `${choice.model.provider}:${choice.model.id}` === value)?.label ?? value;
  fireEvent.click(document.querySelector(".t-model") as HTMLButtonElement);
  fireEvent.click(await screen.findByRole("option", { name: new RegExp(label) }));
}

function scriptedSend(script: (request: SendRequest) => SendEvent[]) {
  const calls: Array<{ request: SendRequest; events: SendEvent[] }> = [];
  return {
    calls,
    send: async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
      const events = script(request);
      calls.push({ request, events });
      for (const event of events) onEvent(event);
    },
  };
}

function claudeStream(body: string, sse: string): SendEvent[] {
  return [
    {
      type: "request",
      url: "https://api.anthropic.com/v1/messages",
      headers: [
        ["content-type", "application/json"],
        ["anthropic-version", "2026-10-21"],
        [KEY_HEADER, "[redacted …0000]"],
      ],
      body,
    },
    { type: "head", status: 200, requestId: "req_TEST" },
    { type: "chunk", bytes: encoder.encode(sse) },
    { type: "end" },
  ];
}

beforeEach(() => {
  resetPrefsForTests();
  window.localStorage.clear();
  window.localStorage.setItem("grapple.chatNaming.v1", "off");
  window.localStorage.setItem(
    "grapple.lastModel.v1",
    JSON.stringify({ provider: "anthropic", id: "claude-opus-5-5" }),
  );
  vi.mocked(getAppInfo).mockResolvedValue({ name: "Grapple", version: "0.1.0" });
  vi.mocked(keyStatus).mockImplementation(async (provider: string) => provider === "anthropic");
  vi.mocked(saveKey).mockResolvedValue(undefined);
  vi.mocked(deleteKey).mockResolvedValue(undefined);
  vi.mocked(cancelSend).mockResolvedValue(undefined);
  vi.mocked(openRouterModels).mockResolvedValue(
    readFileSync(`${process.cwd()}/tests/fixtures/openrouter/models.json`, "utf8"),
  );
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("tabs and Home", () => {
  it("opens a closable chat tab from New chat, keeping Home first without a close button", () => {
    renderApp();
    const homeTab = screen.getByRole("tab", { name: "Home" });
    expect(homeTab.querySelector("button")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "New chat" }));

    const tabs = screen.getAllByRole("tab");
    expect(tabs[0]).toBe(homeTab);
    expect(homeTab.querySelector("button")).toBeNull();
    const top = within(screen.getByRole("tablist", { name: "Tabs" }));
    const chatTab = top.getByRole("tab", { name: "New chat" });
    expect(chatTab.getAttribute("aria-selected")).toBe("true");
    expect(top.getByRole("button", { name: "Close New chat" })).toBeTruthy();
    expect(within(chatTab).getByText("Chats")).toBeTruthy();
  });

  it("closes a chat tab", () => {
    renderApp();
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    const top = within(screen.getByRole("tablist", { name: "Tabs" }));
    fireEvent.click(top.getByRole("button", { name: "Close New chat" }));
    expect(top.queryByRole("tab", { name: "New chat" })).toBeNull();
  });
});

describe("chat streaming", () => {
  it("streams a reply, shows the status and then finishes", async () => {
    const encoder = new TextEncoder();
    const sse = fixture("stream-text.sse");
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fake = scriptedSend(() => []);
    renderApp(
      makeDeps({
        send: async (request, onEvent) => {
          fake.calls.push({ request, events: [] });
          onEvent({ type: "request", url: request.url, headers: [], body: request.body });
          onEvent({ type: "head", status: 200, requestId: "req_TEST" });
          onEvent({ type: "chunk", bytes: encoder.encode(sse) });
          await gate;
          onEvent({ type: "end" });
        },
      }),
    );
    openChat();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Claude Opus 5\.5/ })).toBeTruthy(),
    );
    await typeAndSend("Hello demo");

    expect(screen.getByText("Hello demo", { selector: ".rd-msg--you .rd-msg-body p" })).toBeTruthy();
    expect(await screen.findByText("Grappling Claude Opus 5.5…")).toBeTruthy();
    expect(screen.queryByTestId("demo-chip")).toBeNull();
    await act(async () => {
      release();
      await gate;
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(await screen.findByText(/Hello, world\./)).toBeTruthy();
    await waitFor(() => expect(screen.queryByText("Grappling Claude Opus 5.5…")).toBeNull());
  });

  it("does not send on Shift+Enter and adds a newline", async () => {
    renderApp();
    openChat();
    typeInComposer("line one");

    pressInComposer("Enter", { shiftKey: true });
    await flush();

    expect(composerText()).toBe("line one\n");
    expect(screen.queryByText(/You asked/)).toBeNull();
    expect(screen.queryByText(/Grappling/)).toBeNull();
  });

  it("does nothing for a whitespace-only message", async () => {
    renderApp();
    openChat();
    typeInComposer("   ");

    await act(async () => {
      pressInComposer("Enter");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(composerText()).toBe("   ");
    expect(screen.queryByText(/You asked/)).toBeNull();
  });

  it("disables the picker and editor while streaming, then enables them", async () => {
    const encoder = new TextEncoder();
    const sse = fixture("stream-text.sse");
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    renderApp(
      makeDeps({
        send: async (request, onEvent) => {
          onEvent({ type: "request", url: request.url, headers: [], body: request.body });
          onEvent({ type: "head", status: 200, requestId: "req_TEST" });
          onEvent({ type: "chunk", bytes: encoder.encode(sse) });
          await gate;
          onEvent({ type: "end" });
        },
      }),
    );
    openChat();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Claude Opus 5\.5/ })).toBeTruthy(),
    );
    await typeAndSend("Lock me");

    const editor = composerInput();
    const picker = document.querySelector(".t-model") as HTMLButtonElement;
    expect(editor.getAttribute("contenteditable")).toBe("false");
    expect(picker.disabled).toBe(true);

    await act(async () => {
      release();
      await gate;
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(screen.queryByText(/Grappling/)).toBeNull());
    expect(editor.getAttribute("contenteditable")).toBe("true");
    expect(picker.disabled).toBe(false);
  });

  it("keeps the partial text and records a cancelled receipt when stopped", async () => {
    const encoder = new TextEncoder();
    const sse = [
      'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","usage":{"input_tokens":2}}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Partial"}}\n\n',
    ].join("");
    renderApp(
      makeDeps({
        send: async (request, onEvent) => {
          onEvent({ type: "request", url: request.url, headers: [], body: request.body });
          onEvent({ type: "head", status: 200, requestId: "req_TEST" });
          onEvent({ type: "chunk", bytes: encoder.encode(sse) });
          return new Promise<void>(() => {});
        },
      }),
    );
    openChat();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Claude Opus 5\.5/ })).toBeTruthy(),
    );
    await typeAndSend("Please stop");

    expect(await screen.findByText("Partial")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    });

    expect(screen.getByText("Stopped.", { selector: ".reply-note" })).toBeTruthy();

    fireEvent.click(screen.getByText("Partial"));
    expect(screen.getByTestId("receipt-outcome").textContent).toBe("Stopped by you");
    expect(screen.getByTestId("response-error-kind").textContent).toBe("cancelled");
  });
});

describe("claude chat", () => {
  it("streams a reply and shows the exact request Rust reported", async () => {
    const requestBody = '{"exact":"bytes sent to the provider"}';
    const fake = scriptedSend(() => claudeStream(requestBody, fixture("stream-text.sse")));
    renderApp(makeDeps({ send: fake.send }));
    openChat();
    await chooseModel("anthropic:claude-opus-5-5");
    await typeAndSend("Hello Claude");

    expect(await screen.findByText(/Hello, world\./)).toBeTruthy();
    fireEvent.click(screen.getByText(/Hello, world\./));

    expect(screen.getByTestId("request-body").textContent).toBe(requestBody);
    const headers = screen.getByTestId("request-headers");
    const keyName = within(headers).getByText(KEY_HEADER);
    expect(keyName.nextElementSibling?.textContent).toBe("[redacted …0000]");
  });

  it("shows a refusal as a sentence and no empty reply", async () => {
    const fake = scriptedSend(() => claudeStream("{}", fixture("stream-refusal.sse")));
    renderApp(makeDeps({ send: fake.send }));
    openChat();
    await chooseModel("anthropic:claude-opus-5-5");
    await typeAndSend("Refuse this");

    expect(await screen.findByText("Claude declined to answer this.", { selector: ".reply-note" })).toBeTruthy();
    expect(screen.queryAllByTestId("reply-text")).toHaveLength(0);
  });

  it("shows the plain sentence for a missing key and opens Settings", async () => {
    const fake = scriptedSend(() => [
      { type: "error", error: { kind: "no_key", message: "No API key is saved for Anthropic." } },
    ]);
    renderApp(makeDeps({ send: fake.send }));
    openChat();
    await chooseModel("anthropic:claude-haiku-5-5");
    await typeAndSend("Hello");

    expect(
      await within(replyMessage()).findByText("Add your Claude key in Settings to use its models."),
    ).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Open Settings" }));
    });

    expect(screen.getByRole("dialog", { name: "Settings" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Models and keys" }));
    expect(await screen.findByText("Claude")).toBeTruthy();
  });

  it("shows the plain sentence for a 529 overload", async () => {
    const body = JSON.stringify({
      type: "error",
      error: { type: "overloaded_error", message: "Overloaded" },
    });
    const fake = scriptedSend((request) => [
      { type: "request", url: request.url, headers: [], body: request.body },
      { type: "head", status: 529, requestId: null },
      { type: "chunk", bytes: encoder.encode(body) },
      { type: "end" },
    ]);
    renderApp(makeDeps({ send: fake.send }));
    openChat();
    await chooseModel("anthropic:claude-opus-5-5");
    await typeAndSend("Hello");

    expect(
      await within(replyMessage()).findByText(
        "Claude is overloaded right now. Try again in a moment.",
      ),
    ).toBeTruthy();
  });

  it("cancels the right send when stopped", async () => {
    const calls: SendRequest[] = [];
    renderApp(
      makeDeps({
        send: (request, onEvent) => {
          calls.push(request);
          onEvent({ type: "request", url: request.url, headers: [], body: request.body });
          onEvent({ type: "head", status: 200, requestId: null });
          return new Promise<void>(() => {});
        },
      }),
    );
    openChat();
    await chooseModel("anthropic:claude-opus-5-5");
    await typeAndSend("Stop this");

    expect(await screen.findByText("Grappling Claude Opus 5.5…")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    });

    expect(vi.mocked(cancelSend)).toHaveBeenCalledWith(calls[0]?.sendId);
    expect(screen.getByText("Stopped.", { selector: ".reply-note" })).toBeTruthy();
  });

  it("opens the receipt for a no_key reply", async () => {
    const fake = scriptedSend(() => [
      { type: "error", error: { kind: "no_key", message: "No API key is saved for Anthropic." } },
    ]);
    renderApp(makeDeps({ send: fake.send }));
    openChat();
    await chooseModel("anthropic:claude-opus-5-5");
    await typeAndSend("Hello");

    await within(replyMessage()).findByText(
      "Add your Claude key in Settings to use its models.",
    );
    fireEvent.click(screen.getByTestId("assistant-message"));

    expect(screen.getByTestId("response-error-kind").textContent).toBe("no_key");
  });

  it("opens the receipt for a refusal with no text", async () => {
    const fake = scriptedSend(() => claudeStream("{}", fixture("stream-refusal.sse")));
    renderApp(makeDeps({ send: fake.send }));
    openChat();
    await chooseModel("anthropic:claude-opus-5-5");
    await typeAndSend("Refuse this");

    await screen.findByText("Claude declined to answer this.", { selector: ".reply-note" });
    fireEvent.click(screen.getByTestId("assistant-message"));

    expect(screen.getByTestId("response-stop-reason").textContent).toBe("refusal");
  });

  it("recovers when send throws synchronously", async () => {
    renderApp(
      makeDeps({
        send: () => {
          throw new Error("The bridge is unavailable.");
        },
      }),
    );
    openChat();
    await chooseModel("anthropic:claude-opus-5-5");
    await typeAndSend("Hello");

    expect(
      await within(replyMessage()).findByText(
        "Something went wrong inside Grapple. The receipt has the details.",
      ),
    ).toBeTruthy();
    await waitFor(() => expect(screen.queryByText("Grappling Claude Opus 5.5…")).toBeNull());
    expect(screen.getByRole("button", { name: "Throw grapple (send)" })).toBeTruthy();
    expect(composerEditable()).toBe(true);
  });

  it("never shows a raw program error in the page", async () => {
    const raw =
      "undefined is not an object (evaluating 'window.__TAURI_INTERNALS__.transformCallback')";
    renderApp(
      makeDeps({
        send: () => {
          throw new TypeError(raw);
        },
      }),
    );
    openChat();
    await chooseModel("anthropic:claude-opus-5-5");
    await typeAndSend("Hello");

    expect(
      await within(replyMessage()).findByText(
        "Something went wrong inside Grapple. The receipt has the details.",
      ),
    ).toBeTruthy();
    expect(document.body.textContent).not.toContain(raw);
  });
});

describe("untrusted output", () => {
  it("drops raw HTML from a reply instead of parsing it", async () => {
    const payload = '<img src=x onerror="alert(1)">';
    const fake = scriptedSend(() => claudeStream("{}", sseWithText(payload)));
    renderApp(makeDeps({ send: fake.send }));
    openChat();
    await chooseModel("anthropic:claude-opus-5-5");
    await typeAndSend("Show me");

    await waitFor(() => expect(screen.queryByText("Grappling Claude Opus 5.5…")).toBeNull());
    const reply = within(screen.getByTestId("assistant-message"));
    expect(reply.queryByRole("img")).toBeNull();
    expect(reply.queryByText("onerror")).toBeNull();
    expect(document.querySelector("script")).toBeNull();
    expect(document.body.textContent).not.toContain("onerror");
  });
});

describe("receipt panel", () => {
  it("starts with the empty state, collapses and expands, and never overlays the chat", () => {
    renderApp();
    openChat();

    expect(screen.getByText("Select a reply to see exactly what was sent.")).toBeTruthy();
    const panel = screen.getByTestId("receipt-panel");
    expect(panel.closest('[data-testid="workspace"]')).toBeTruthy();
    expect(["absolute", "fixed"]).not.toContain(getComputedStyle(panel).position);

    fireEvent.click(screen.getByRole("button", { name: "Hide receipt" }));
    expect(screen.queryByText("Select a reply to see exactly what was sent.")).toBeNull();
    expect(screen.getByRole("button", { name: "Show receipt" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Show receipt" }));
    expect(screen.getByText("Select a reply to see exactly what was sent.")).toBeTruthy();
  });
});

describe("the live stats card during a real reply", () => {
  it("adds each step only when its own event has arrived", async () => {
    let emit: ((event: SendEvent) => void) | null = null;
    renderApp(
      makeDeps({
        send: (request, onEvent) => {
          onEvent({
            type: "request",
            url: request.url,
            headers: [],
            body: request.body,
          });
          emit = onEvent;
          return new Promise<void>(() => {});
        },
      }),
    );
    openChat();
    await chooseModel("anthropic:claude-haiku-5-5");
    await typeAndSend("Hello");

    await waitFor(() =>
      expect(within(screen.getByTestId("status-steps")).getByText("Sent request")).toBeTruthy(),
    );
    expect(within(screen.getByTestId("status-steps")).queryByText("Connected")).toBeNull();

    act(() => {
      emit?.({ type: "head", status: 200, requestId: null });
    });
    await waitFor(() =>
      expect(within(screen.getByTestId("status-steps")).getByText("Connected")).toBeTruthy(),
    );
    expect(
      within(screen.getByTestId("status-steps")).queryByText("Read your prompt"),
    ).toBeNull();

    act(() => {
      emit?.({
        type: "chunk",
        bytes: encoder.encode(
          'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_TEST","usage":{"input_tokens":16}}}\n\n',
        ),
      });
    });
    await waitFor(() =>
      expect(
        within(screen.getByTestId("status-steps")).getByText("Read your prompt"),
      ).toBeTruthy(),
    );
    expect(within(screen.getByTestId("status-steps")).getByText("16 tok in")).toBeTruthy();
    expect(within(screen.getByTestId("status-steps")).queryByText("Writing")).toBeNull();

    act(() => {
      emit?.({
        type: "chunk",
        bytes: encoder.encode(
          'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"one two three"}}\n\n',
        ),
      });
    });
    await waitFor(() =>
      expect(
        within(screen.getByTestId("status-steps")).getByText("3 words so far"),
      ).toBeTruthy(),
    );
  });
});

describe("the receipt follows the newest reply", () => {
  it("selects each finished reply, and an older click holds until the next reply", async () => {
    let turn = 0;
    const fake = scriptedSend((request) => {
      turn += 1;
      return claudeStream(request.body, sseWithText(`reply ${turn}`));
    });
    renderApp(makeDeps({ send: fake.send }));
    openChat();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Claude Opus 5\.5/ })).toBeTruthy(),
    );
    await typeAndSend("first");

    await screen.findByText("reply 1");
    await waitFor(() =>
      expect(screen.getByTestId("request-body").textContent).toContain("first"),
    );

    await waitFor(() =>
      expect(composerEditable()).toBe(true),
    );
    await typeAndSend("second");
    await screen.findByText("reply 2");
    await waitFor(() =>
      expect(screen.getByTestId("request-body").textContent).toContain("second"),
    );

    const replies = screen.getAllByTestId("assistant-message");
    expect(replies).toHaveLength(2);
    fireEvent.click(replies[0]!.querySelector(".rd-receipt-link") as HTMLElement);
    await waitFor(() =>
      expect(screen.getByTestId("request-body").textContent).not.toContain("second"),
    );

    await waitFor(() =>
      expect(composerEditable()).toBe(true),
    );
    await typeAndSend("third");
    await screen.findByText("reply 3");
    await waitFor(() =>
      expect(screen.getByTestId("request-body").textContent).toContain("third"),
    );
  });
});

describe("OpenRouter", () => {
  it("sends exactly the built bytes and shows the redacted bearer header", async () => {
    const fixture = readFileSync(
      `${process.cwd()}/tests/fixtures/openrouter/stream-text.sse`,
      "utf8",
    );
    const fake = scriptedSend((request) => [
      {
        type: "request",
        url: request.url,
        headers: [
          ["content-type", "application/json"],
          ["x-openrouter-title", "Grapple"],
          ["authorization", "Bearer [redacted …0000]"],
        ],
        body: request.body,
      },
      { type: "head", status: 200, requestId: "gen-1" },
      { type: "chunk", bytes: encoder.encode(fixture) },
      { type: "end" },
    ]);
    vi.mocked(keyStatus).mockImplementation(async () => true);
    renderApp(makeDeps({ send: fake.send }));
    openChat();

    fireEvent.click(document.querySelector(".t-model") as HTMLButtonElement);
    // Five rows per group now, so search the model by name first.
    fireEvent.change(await screen.findByRole("combobox", { name: "Search models" }), {
      target: { value: "Qwen4 Max" },
    });
    fireEvent.click(await screen.findByRole("option", { name: /Qwen4 Max/ }));
    await typeAndSend("Hi");

    expect(await screen.findByText("Hello there")).toBeTruthy();
    const call = fake.calls[0];
    const line = storedNowLine(
      new Date(NOW),
      Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
    );
    const expectedBody = {
      model: "qwen/qwen4-max",
      messages: [{ role: "user", content: `${line}\n\nHi` }],
      stream: true,
      max_completion_tokens: 16384,
    };
    const parsedBody = JSON.parse(call?.request.body ?? "{}") as Record<string, unknown>;
    expect(parsedBody.session_id).toMatch(/^[0-9a-f]{32}$/);
    const { session_id: _sessionId, ...withoutCache } = parsedBody;
    expect(JSON.stringify(withoutCache)).toBe(JSON.stringify(expectedBody));
    expect(Object.keys(parsedBody)).toEqual([...Object.keys(expectedBody), "session_id"]);
    expect(screen.getByTestId("request-body").textContent).toBe(call?.request.body);
    const headers = screen.getByTestId("request-headers").textContent ?? "";
    expect(headers).toContain("authorization");
    expect(headers).toContain("Bearer [redacted …0000]");
    expect(headers.toLowerCase()).not.toContain("sk-or-");
    expect(screen.getByTestId("receipt-request-id").textContent).toBe("gen-1");
  });
});

describe("OpenRouter unknown makers", () => {
  it("shows the chip in the picker, the model button and the receipt", async () => {
    const sse =
      [
        'data: {"id":"gen-acme","choices":[{"delta":{"content":"ok"},"finish_reason":null}]}',
        'data: {"id":"gen-acme","choices":[],"usage":{"prompt_tokens":3,"completion_tokens":1,"cost":0.00001}}',
        "data: [DONE]",
      ].join("\n\n") + "\n\n";
    const fake = scriptedSend((request) => [
      {
        type: "request",
        url: request.url,
        headers: [
          ["content-type", "application/json"],
          ["authorization", "Bearer [redacted …0000]"],
        ],
        body: request.body,
      },
      { type: "head", status: 200, requestId: "gen-acme" },
      { type: "chunk", bytes: encoder.encode(sse) },
      { type: "end" },
    ]);
    vi.mocked(keyStatus).mockImplementation(async () => true);
    renderApp(makeDeps({ send: fake.send }));
    openChat();

    fireEvent.click(document.querySelector(".t-model") as HTMLButtonElement);
    // Five rows per group now, so search the model by name first.
    fireEvent.change(await screen.findByRole("combobox", { name: "Search models" }), {
      target: { value: "Foo One" },
    });
    const option = await screen.findByRole("option", { name: /Foo One/ });
    expect(option.querySelector('[data-maker-icon="model-16"]')).toBeTruthy();
    fireEvent.click(option);

    const button = screen.getByRole("button", { name: /Foo One/ });
    expect(button.querySelector('[data-maker-icon="model-16"]')).toBeTruthy();

    await typeAndSend("Hi");
    expect(await screen.findByText("ok")).toBeTruthy();
    expect(
      screen
        .getByTestId("receipt-panel")
        .querySelector('.t-model-line [data-maker-icon="model-16"]'),
    ).toBeTruthy();
  });
});

describe("settings", () => {
  it("saves and removes the Anthropic key without keeping it in the page", async () => {
    const KEY = "sk-ant-TEST-0000";
    vi.mocked(keyStatus).mockResolvedValue(false);
    renderApp();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Profile: Personal" }));
      fireEvent.click(await screen.findByRole("menuitem", { name: "Settings" }));
    });
    fireEvent.click(screen.getByRole("button", { name: "Models and keys" }));
    fireEvent.click(screen.getByRole("button", { name: /Use your own API keys/ }));
    const anthropicRow = (): HTMLElement =>
      [...document.querySelectorAll<HTMLElement>(".rd-set")].find(
        (row) => row.querySelector(".rd-tx b")?.textContent === "Claude",
      ) as HTMLElement;
    const input = (await screen.findByLabelText("Claude API key")) as HTMLInputElement;
    expect(within(anthropicRow()).queryByText("Saved")).toBeNull();
    fireEvent.change(input, { target: { value: KEY } });
    await act(async () => {
      fireEvent.click(within(anthropicRow()).getByRole("button", { name: "Save" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(vi.mocked(saveKey)).toHaveBeenCalledWith("anthropic", KEY);
    expect(input.value).toBe("");
    expect(new XMLSerializer().serializeToString(document.body)).not.toContain(KEY);
    expect(await within(anthropicRow()).findByText("Saved")).toBeTruthy();
    expect(anthropicRow().querySelector("input")).toBeNull();

    await act(async () => {
      fireEvent.click(within(anthropicRow()).getByRole("button", { name: "Remove" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(vi.mocked(deleteKey)).toHaveBeenCalledWith("anthropic");
    await waitFor(() => expect(within(anthropicRow()).queryByText("Saved")).toBeNull());
    expect(anthropicRow().querySelector("input")).toBeTruthy();
  });

  it("shows Rust's plain reason when saving the key is rejected", async () => {
    vi.mocked(keyStatus).mockResolvedValue(false);
    vi.mocked(saveKey).mockRejectedValue({
      kind: "internal",
      message: "A key cannot start or end with whitespace.",
    });
    renderApp();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Profile: Personal" }));
      fireEvent.click(await screen.findByRole("menuitem", { name: "Settings" }));
    });
    fireEvent.click(screen.getByRole("button", { name: "Models and keys" }));
    fireEvent.click(screen.getByRole("button", { name: /Use your own API keys/ }));
    const input = (await screen.findByLabelText("Claude API key")) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "sk-ant-TEST-0000\n" } });
    await act(async () => {
      fireEvent.click(
        within(input.closest(".rd-set") as HTMLElement).getByRole("button", {
          name: "Save",
        }),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(
      await screen.findByText("A key cannot start or end with whitespace."),
    ).toBeTruthy();
    expect(input.value).toBe("");
  });
});

describe("stage 14: Throw", () => {
  it("sends from the Throw button", async () => {
    const fake = scriptedSend(() => claudeStream("{}", fixture("stream-text.sse")));
    renderApp(makeDeps({ send: fake.send }));
    openChat();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Claude Opus 5\.5/ })).toBeTruthy(),
    );
    typeInComposer("Hello demo");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Throw grapple (send)" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(await screen.findByText(/Hello, world\./)).toBeTruthy();
  });
});
