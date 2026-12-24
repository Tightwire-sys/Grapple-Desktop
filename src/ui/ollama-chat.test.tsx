// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import App from "./App";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import type { SendEvent, SendRequest } from "../core/providers/send-events";
import { getAppInfo } from "../ipc/app";
import { deleteKey, keyStatus, saveKey } from "../ipc/keys";
import { ollamaModels } from "../ipc/ollama";
import { openRouterModels } from "../ipc/openrouter";
import { cancelSend } from "../ipc/send";
import { storedNowLine } from "../core/now";
import { typeInComposer, pressInComposer } from "./test-utils/composer";
import { resetPrefsForTests } from "./prefs";

vi.mock("../ipc/app", () => ({ getAppInfo: vi.fn() }));
vi.mock("../ipc/keys", () => ({
  keyStatus: vi.fn(),
  saveKey: vi.fn(),
  deleteKey: vi.fn(),
}));
vi.mock("../ipc/ollama", () => ({
  ollamaModels: vi.fn(),
  ollamaShow: vi.fn().mockResolvedValue({ capabilities: [], thinkLevels: [], thinkDefault: null }),
  openOllamaKeys: vi.fn(),
}));
vi.mock("../ipc/send", () => ({ send: vi.fn(), cancelSend: vi.fn() }));
vi.mock("../ipc/openrouter", () => ({
  openRouterModels: vi.fn(),
  openRouterSignIn: vi.fn(),
  cancelOpenRouterSignIn: vi.fn(),
  openOpenRouterKeys: vi.fn(),
}));

const NOW = "2026-12-02T10:00:00.000Z";
const encoder = new TextEncoder();

const STREAM = readFileSync(
  `${process.cwd()}/tests/fixtures/ollama/stream-text.ndjson`,
  "utf8",
);
const CLOUD_STREAM = readFileSync(
  `${process.cwd()}/tests/fixtures/ollama/stream-cloud.ndjson`,
  "utf8",
);

const LOCAL_TAGS = JSON.stringify({
  models: [{ name: "llama3.3:70b", model: "llama3.3:70b" }],
});
const CLOUD_TAGS = JSON.stringify({
  models: [{ name: "gpt-oss:120b", model: "gpt-oss:120b" }],
});

function makeDeps(send: ReplyDeps["send"]): ReplyDeps {
  let next = 0;
  return {
    now: () => NOW,
    sleep: async () => {},
    newId: () => `id-${++next}`,
    send,
  };
}

function scriptedSend(authorization?: string, stream: string = STREAM) {
  const calls: SendRequest[] = [];
  return {
    calls,
    send: async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
      calls.push(request);
      onEvent({
        type: "request",
        url: request.url,
        headers: [
          ...request.headers,
          ...(authorization === undefined ? [] : [["authorization", authorization] as [string, string]]),
        ],
        body: request.body,
      });
      onEvent({ type: "head", status: 200, requestId: null });
      onEvent({ type: "chunk", bytes: encoder.encode(stream) });
      onEvent({ type: "end" });
    },
  };
}

function renderApp(deps: ReplyDeps) {
  return render(
    <ReplyDepsProvider deps={deps}>
      <App />
    </ReplyDepsProvider>,
  );
}

function openChat(): void {
  fireEvent.click(screen.getByRole("button", { name: "New chat" }));
}

async function choose(name: RegExp): Promise<void> {
  fireEvent.click(document.querySelector(".t-model") as HTMLButtonElement);
  fireEvent.click(await screen.findByRole("option", { name }));
}

async function send(text: string): Promise<void> {
  typeInComposer(text);
  await act(async () => {
    pressInComposer("Enter");
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  resetPrefsForTests();
  window.localStorage.clear();
  window.localStorage.setItem("grapple.chatNaming.v1", "off");
  vi.mocked(getAppInfo).mockResolvedValue({ name: "Grapple", version: "0.1.0" });
  vi.mocked(keyStatus).mockResolvedValue(true);
  vi.mocked(saveKey).mockResolvedValue(undefined);
  vi.mocked(deleteKey).mockResolvedValue(undefined);
  vi.mocked(cancelSend).mockResolvedValue(undefined);
  vi.mocked(ollamaModels).mockImplementation(async (target: "local" | "cloud") =>
    target === "local" ? LOCAL_TAGS : CLOUD_TAGS,
  );
  vi.mocked(openRouterModels).mockResolvedValue('{"data":[]}');
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const LINE = storedNowLine(
  new Date(NOW),
  Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
);
const LOCAL_BODY = JSON.stringify({
  model: "llama3.3:70b",
  messages: [{ role: "user", content: `${LINE}\n\nHi` }],
  stream: true,
  options: { num_predict: 16384 },
});
const CLOUD_BODY = JSON.stringify({
  model: "gpt-oss:120b",
  messages: [{ role: "user", content: `${LINE}\n\nHi` }],
  stream: true,
  options: { num_predict: 16384 },
});

describe("Ollama on this Mac", () => {
  it("sends exactly the built bytes, with no authorization header", async () => {
    const fake = scriptedSend();
    renderApp(makeDeps(fake.send));
    openChat();

    await choose(/llama3.3:70b/);
    await send("Hi");

    expect(await screen.findByText("Hello there")).toBeTruthy();
    expect(fake.calls[0]?.url).toBe("http://127.0.0.1:11434/api/chat");
    expect(fake.calls[0]?.body).toBe(LOCAL_BODY);
    expect(screen.getByTestId("request-body").textContent).toBe(fake.calls[0]?.body);
    const headers = (screen.getByTestId("request-headers").textContent ?? "").toLowerCase();
    expect(headers).not.toContain("authorization");

    expect(screen.getByTestId("cost-amount").textContent).toBe("Free");
    expect(screen.getByText("Ran on this Mac")).toBeTruthy();
    expect(screen.getByText("Ollama on this Mac")).toBeTruthy();
    const tokenRows = [...document.querySelectorAll<HTMLElement>(".t-slip .t-line")]
      .map(
        (line) =>
          [line.querySelector(".k")?.textContent ?? "", line.querySelector(".v")?.textContent ?? ""] as [
            string,
            string,
          ],
      )
      .filter(([label]) => ["Tokens in", "Cached", "Cache write", "Tokens out", "Reasoning"].includes(label));
    expect(tokenRows).toEqual([
      ["Tokens in", "1,204"],
      ["Cached", "512"],
      ["Tokens out", "388"],
    ]);
  });
});

describe("Ollama Cloud", () => {
  it("sends exactly the built bytes and shows the redacted bearer", async () => {
    const fake = scriptedSend("Bearer [redacted …0000]", CLOUD_STREAM);
    renderApp(makeDeps(fake.send));
    openChat();

    await choose(/gpt-oss:120b/);
    await send("Hi");

    await screen.findByText("Hello there");
    expect(fake.calls[0]?.url).toBe("https://ollama.com/api/chat");
    expect(fake.calls[0]?.body).toBe(CLOUD_BODY);
    expect(screen.getByTestId("request-body").textContent).toBe(fake.calls[0]?.body);
    const headers = screen.getByTestId("request-headers").textContent ?? "";
    expect(headers).toContain("authorization");
    expect(headers).toContain("Bearer [redacted …0000]");

    expect(screen.getByText("Ollama Cloud")).toBeTruthy();
    expect(screen.getByTestId("cost-amount").textContent).toBe("≈ 0.04¢");
    expect(document.body.textContent).toContain("Estimated");
    expect(document.body.textContent).toContain("of Dec 2, 2026");
  });
});

describe("the prompt bar names the model", () => {
  it("changes the placeholder when the model changes", async () => {
    renderApp(makeDeps(async () => {}));
    openChat();

    const placeholder = () => document.querySelector(".t-composer-placeholder")?.textContent;
    expect(placeholder()).toBe("Message…");

    await choose(/llama3.3:70b/);
    await waitFor(() => expect(placeholder()).toBe("Message llama3.3:70b…"));

    await send("Hi");
    await waitFor(() => expect(placeholder()).toBe("Reply to llama3.3:70b…"));
  });
});
