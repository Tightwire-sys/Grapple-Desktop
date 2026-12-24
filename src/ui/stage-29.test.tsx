// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import App from "./App";
import PromptComposer from "./composer/PromptComposer";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import { pressInComposer, typeInComposer } from "./test-utils/composer";
import { getAppInfo } from "../ipc/app";
import { deleteKey, keyStatus, saveKey } from "../ipc/keys";
import { cancelSend } from "../ipc/send";
import { openRouterModels } from "../ipc/openrouter";
import { parseCssRules } from "./test-utils/css";

vi.mock("../ipc/app", () => ({ getAppInfo: vi.fn() }));
vi.mock("../ipc/keys", () => ({ keyStatus: vi.fn(), saveKey: vi.fn(), deleteKey: vi.fn() }));
vi.mock("../ipc/send", () => ({ send: vi.fn(), cancelSend: vi.fn() }));
vi.mock("../ipc/openrouter", () => ({
  openRouterModels: vi.fn(),
  openRouterSignIn: vi.fn(),
  cancelOpenRouterSignIn: vi.fn(),
  openOpenRouterKeys: vi.fn(),
}));

type ComposerProps = {
  streaming?: boolean;
  throwLabel?: string;
  throwAriaLabel?: string;
  onSubmit: () => void;
  onStop: () => void;
};

function renderComposer(props: ComposerProps) {
  return render(
    <PromptComposer
      value=""
      onChange={() => {}}
      onSubmit={props.onSubmit}
      onStop={props.onStop}
      streaming={props.streaming}
      placeholder="Message"
      model={TEST_MODEL}
      onModelChange={() => {}}
      onOpenSettings={() => {}}
      throwLabel={props.throwLabel}
      throwAriaLabel={props.throwAriaLabel}
    />,
  );
}

function faces(button: HTMLElement): { throwFace: HTMLElement; stopFace: HTMLElement } {
  const all = [...button.querySelectorAll<HTMLElement>(".rd-send-face")];
  const throwFace = all.find((face) => face.querySelector('[data-icon="throw-16"]'));
  const stopFace = all.find((face) => face.textContent === "Stop");
  if (!throwFace || !stopFace) throw new Error("both send faces are not in the button");
  return { throwFace, stopFace };
}

beforeEach(() => {
  window.localStorage.clear();
  vi.mocked(getAppInfo).mockResolvedValue({ name: "Grapple", version: "0.1.0" });
  vi.mocked(keyStatus).mockResolvedValue(false);
  vi.mocked(saveKey).mockResolvedValue(undefined);
  vi.mocked(deleteKey).mockResolvedValue(undefined);
  vi.mocked(cancelSend).mockResolvedValue(undefined);
  vi.mocked(openRouterModels).mockRejectedValue(new Error("offline"));
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const TEST_MODEL = { provider: "anthropic" as const, id: "claude-haiku-5-5" };

describe("stage 29: one Throw/Stop button", () => {
  it("keeps the same node through a real reply's start and end in the chat", async () => {
    const encoder = new TextEncoder();
    const sse = [
      'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","usage":{"input_tokens":2}}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"}}\n\n',
      'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":1}}\n\n',
      'event: message_stop\ndata: {"type":"message_stop"}\n\n',
    ].join("");
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const send: ReplyDeps["send"] = async (request, onEvent) => {
      onEvent({ type: "request", url: request.url, headers: [], body: request.body });
      onEvent({ type: "head", status: 200, requestId: null });
      onEvent({ type: "chunk", bytes: encoder.encode(sse) });
      await gate;
      onEvent({ type: "end" });
    };
    window.localStorage.setItem(
      "grapple.lastModel.v1",
      JSON.stringify({ provider: "anthropic", id: "claude-haiku-5-5" }),
    );
    vi.mocked(keyStatus).mockImplementation(async (provider: string) => provider === "anthropic");
    const deps: ReplyDeps = {
      now: () => "2026-12-01T10:00:00.000Z",
      sleep: async () => {},
      newId: () => "id-1",
      send,
    };
    render(
      <ReplyDepsProvider deps={deps}>
        <App />
      </ReplyDepsProvider>,
    );
    await waitFor(() => expect(screen.getByRole("tab", { name: "Home" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    const button = screen.getByRole("button", { name: "Throw grapple (send)" });
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
    typeInComposer("Hello");
    await act(async () => {
      pressInComposer("Enter");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(screen.getByRole("button", { name: "Stop" })).toBe(button);
    await act(async () => {
      release();
      await gate;
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Throw grapple (send)" })).toBe(button),
    );
  });

  it("keeps the same button node before and after streaming starts, and again after it ends", () => {
    const onSubmit = vi.fn();
    const onStop = vi.fn();
    const { container, rerender } = renderComposer({
      streaming: false,
      onSubmit,
      onStop,
    });
    const button = container.querySelector(".rd-send") as HTMLButtonElement;
    expect(button).toBeTruthy();

    rerender(
      <PromptComposer
        value=""
        onChange={() => {}}
        onSubmit={onSubmit}
        onStop={onStop}
        streaming
        placeholder="Message"
        model={TEST_MODEL}
        onModelChange={() => {}}
        onOpenSettings={() => {}}
      />,
    );
    expect(container.querySelector(".rd-send")).toBe(button);

    rerender(
      <PromptComposer
        value=""
        onChange={() => {}}
        onSubmit={onSubmit}
        onStop={onStop}
        streaming={false}
        placeholder="Message"
        model={TEST_MODEL}
        onModelChange={() => {}}
        onOpenSettings={() => {}}
      />,
    );
    expect(container.querySelector(".rd-send")).toBe(button);
  });

  it("has both faces always in one rd-send button, and swaps visibility and click by streaming state", () => {
    const onSubmit = vi.fn();
    const onStop = vi.fn();
    const { container, rerender } = renderComposer({
      streaming: false,
      onSubmit,
      onStop,
    });

    const button = container.querySelector("button.rd-send") as HTMLButtonElement;
    expect(container.querySelectorAll(".rd-send")).toHaveLength(1);
    for (const name of ["t-btn", "t-btn--primary", "t-throw", "rd-send"]) {
      expect(button.classList.contains(name), name).toBe(true);
    }
    expect(button.querySelectorAll(".rd-send-face")).toHaveLength(2);

    const idle = faces(button);
    expect(idle.throwFace.getAttribute("aria-hidden")).not.toBe("true");
    expect(idle.throwFace.textContent).toBe("Throw");
    expect(idle.stopFace.getAttribute("aria-hidden")).toBe("true");
    expect(idle.stopFace.textContent).toBe("Stop");
    expect(screen.getByRole("button", { name: "Throw grapple (send)" })).toBe(button);
    fireEvent.click(button);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onStop).not.toHaveBeenCalled();

    onSubmit.mockClear();
    rerender(
      <PromptComposer
        value=""
        onChange={() => {}}
        onSubmit={onSubmit}
        onStop={onStop}
        streaming
        placeholder="Message"
        model={TEST_MODEL}
        onModelChange={() => {}}
        onOpenSettings={() => {}}
      />,
    );

    const streamingFaces = faces(button);
    expect(streamingFaces.stopFace.getAttribute("aria-hidden")).not.toBe("true");
    expect(streamingFaces.stopFace.textContent).toBe("Stop");
    expect(streamingFaces.throwFace.getAttribute("aria-hidden")).toBe("true");
    expect(screen.getByRole("button", { name: "Stop" })).toBe(button);
    fireEvent.click(button);
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("holds the same behavior on the New tab composer (label Throw)", () => {
    const onSubmit = vi.fn();
    const onStop = vi.fn();
    const { container, rerender } = renderComposer({
      streaming: false,
      throwLabel: "Throw",
      throwAriaLabel: "Throw",
      onSubmit,
      onStop,
    });

    const button = container.querySelector("button.rd-send") as HTMLButtonElement;
    const idle = faces(button);
    expect(idle.throwFace.textContent).toBe("Throw");
    expect(idle.throwFace.getAttribute("aria-hidden")).not.toBe("true");
    expect(idle.stopFace.getAttribute("aria-hidden")).toBe("true");
    expect(idle.stopFace.textContent).toBe("Stop");
    expect(screen.getByRole("button", { name: "Throw" })).toBe(button);
    expect(button.querySelectorAll(".rd-send-face")).toHaveLength(2);
    fireEvent.click(button);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onStop).not.toHaveBeenCalled();

    onSubmit.mockClear();
    rerender(
      <PromptComposer
        value=""
        onChange={() => {}}
        onSubmit={onSubmit}
        onStop={onStop}
        streaming
        placeholder="Message"
        model={TEST_MODEL}
        onModelChange={() => {}}
        onOpenSettings={() => {}}
        throwLabel="Throw"
        throwAriaLabel="Throw"
      />,
    );

    const streamingFaces = faces(button);
    expect(streamingFaces.stopFace.getAttribute("aria-hidden")).not.toBe("true");
    expect(streamingFaces.throwFace.getAttribute("aria-hidden")).toBe("true");
    expect(streamingFaces.throwFace.textContent).toBe("Throw");
    expect(screen.getByRole("button", { name: "Stop" })).toBe(button);
    fireEvent.click(button);
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("sets no pixel width or min-width on .rd-send or .t-throw except the new look's 96px", () => {
    for (const fileName of ["readout.css"]) {
      const css = readFileSync(`${process.cwd()}/src/ui/styles/${fileName}`, "utf8");
      for (const rule of parseCssRules(css)) {
        const touches = rule.selector
          .split(",")
          .map((part) => part.trim())
          .some((selector) => /(^|[\s>+~])\.(?:rd-send|t-throw)(?:$|[\s:.[])/.test(selector));
        if (!touches) continue;
        for (const declaration of rule.declarations) {
          if (declaration.property !== "width" && declaration.property !== "min-width") continue;
          if (
            fileName === "readout.css" &&
            rule.selector.trim() === ".t-composer .rd-send" &&
            declaration.property === "min-width" &&
            declaration.value === "96px"
          ) {
            continue;
          }
          expect(
            /\d+(?:\.\d+)?px\b/.test(declaration.value),
            `${fileName}: ${rule.selector} { ${declaration.property}: ${declaration.value} }`,
          ).toBe(false);
        }
      }
    }
  });
});
