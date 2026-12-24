// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import GrapplingStatus from "./GrapplingStatus";
import type { SceneClock } from "./brand/ScenePlayer";
import { FRAME_MS } from "./brand/scene";

const TEST_MODEL = { provider: "demo" as const, id: "grapple-demo" };

function fakeClock() {
  let time = 0;
  let nextId = 1;
  const due = new Map<number, (time: number) => void>();
  const clock: SceneClock = {
    now: () => time,
    raf: (callback) => {
      const id = nextId++;
      due.set(id, callback);
      return id;
    },
    cancel: (id) => {
      due.delete(id);
    },
  };
  return {
    clock,
    advance(ms: number): void {
      time += ms;
      const callbacks = [...due.values()];
      due.clear();
      for (const callback of callbacks) callback(time);
    },
  };
}

function scene(container: HTMLElement): Element | null {
  return container.querySelector("svg[data-scene]");
}

function chip(): HTMLElement {
  return screen.getByTestId("model-chip");
}

afterEach(cleanup);

describe("the grappling status", () => {
  it("shows the live line and the catch scene while streaming, and nothing after", () => {
    const { container, rerender } = render(
      <GrapplingStatus model={TEST_MODEL} />,
    );

    const line = screen.getByText("Grappling Demo…");
    expect(line.closest('[aria-live="polite"]')).toBeTruthy();
    expect(screen.getByTestId("grappling-animation")).toBeTruthy();
    expect(scene(container)?.getAttribute("data-scene")).toBe("statusCatch");

    rerender(<GrapplingStatus model={null} />);

    expect(screen.queryByText("Grappling Demo…")).toBeNull();
    expect(screen.queryByTestId("grappling-animation")).toBeNull();
  });

  it("draws the catch at 2x next to a real, aria-hidden model chip", () => {
    const { container } = render(<GrapplingStatus model={TEST_MODEL} />);
    const svg = scene(container);

    expect(svg?.getAttribute("width")).toBe("112");
    expect(svg?.getAttribute("height")).toBe("32");
    expect(chip().textContent).toBe("Demo");
    expect(chip().getAttribute("aria-hidden")).toBe("true");
    expect(chip().classList.contains("chip-lit")).toBe(false);
    expect(chip().classList.contains("chip-jolt")).toBe(false);
  });

  it("lights and jolts the chip on the catch frames, then clears them", () => {
    const fake = fakeClock();
    render(<GrapplingStatus model={TEST_MODEL} clock={fake.clock} />);

    act(() => fake.advance(FRAME_MS * 11));
    expect(chip().classList.contains("chip-lit")).toBe(true);
    expect(chip().classList.contains("chip-jolt")).toBe(true);
    expect(screen.getByText("Grappling Demo…")).toBeTruthy();

    act(() => fake.advance(FRAME_MS));
    expect(chip().classList.contains("chip-lit")).toBe(true);
    expect(chip().classList.contains("chip-jolt")).toBe(true);

    act(() => fake.advance(FRAME_MS));
    expect(chip().classList.contains("chip-lit")).toBe(true);
    expect(chip().classList.contains("chip-jolt")).toBe(false);

    // The reel-in ends with an unlit chip.
    act(() => fake.advance(FRAME_MS * 20));
    expect(chip().classList.contains("chip-lit")).toBe(false);
    expect(chip().classList.contains("chip-jolt")).toBe(false);
    expect(screen.getByText("Grappling Demo…")).toBeTruthy();
  });

  it("plays statusRetry only when a retry is really happening", () => {
    const fake = fakeClock();
    const { container, rerender } = render(
      <GrapplingStatus model={TEST_MODEL} clock={fake.clock} />,
    );
    expect(scene(container)?.getAttribute("data-scene")).toBe("statusCatch");

    rerender(
      <GrapplingStatus model={TEST_MODEL} retrying clock={fake.clock} />,
    );
    expect(scene(container)?.getAttribute("data-scene")).toBe("statusRetry");
    expect(container.querySelector('[data-scene="statusCatch"]')).toBeNull();

    rerender(
      <GrapplingStatus model={TEST_MODEL} retrying={false} clock={fake.clock} />,
    );
    expect(scene(container)?.getAttribute("data-scene")).toBe("statusCatch");
    expect(container.querySelector('[data-scene="statusRetry"]')).toBeNull();
  });

  it("falls back to the plain status scene when no chip can be shown", () => {
    const { container } = render(
      <GrapplingStatus model={TEST_MODEL} showChip={false} />,
    );
    expect(scene(container)?.getAttribute("data-scene")).toBe("status");
    expect(screen.queryByTestId("model-chip")).toBeNull();
    expect(screen.getByText("Grappling Demo…")).toBeTruthy();
  });

  it("shows the still catch frame, chip lit, under reduced motion", () => {
    const original = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query.includes("prefers-reduced-motion"),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as typeof window.matchMedia;

    try {
      const { container } = render(<GrapplingStatus model={TEST_MODEL} />);
      expect(scene(container)?.getAttribute("data-scene-frame")).toBe("still");
      expect(chip().classList.contains("chip-lit")).toBe(true);
      expect(chip().classList.contains("chip-jolt")).toBe(false);
      expect(screen.getByText("Grappling Demo…")).toBeTruthy();
    } finally {
      window.matchMedia = original;
    }
  });
});

describe("the live stats card", () => {
  it("shows a Claude step only once its event's figure exists", () => {
    const { rerender } = render(
      <GrapplingStatus
        model={{ provider: "anthropic", id: "claude-haiku-5-5" }}
        stats={{ provider: "anthropic" }}
      />,
    );

    expect(screen.queryByText("Sent request")).toBeNull();
    expect(screen.queryByText("Connected")).toBeNull();
    expect(screen.queryByText("Read your prompt")).toBeNull();
    expect(screen.queryByText("Writing")).toBeNull();

    rerender(
      <GrapplingStatus
        model={{ provider: "anthropic", id: "claude-haiku-5-5" }}
        stats={{ provider: "anthropic", requestBytes: 1229 }}
      />,
    );
    expect(screen.getByText("Sent request")).toBeTruthy();
    expect(screen.getByText("1.2 KB")).toBeTruthy();
    expect(screen.queryByText("Connected")).toBeNull();

    rerender(
      <GrapplingStatus
        model={{ provider: "anthropic", id: "claude-haiku-5-5" }}
        stats={{ provider: "anthropic", requestBytes: 1229, headMs: 400 }}
      />,
    );
    expect(screen.getByText("Connected")).toBeTruthy();
    expect(screen.getByText("0.4 s")).toBeTruthy();
    expect(screen.queryByText("Read your prompt")).toBeNull();

    rerender(
      <GrapplingStatus
        model={{ provider: "anthropic", id: "claude-haiku-5-5" }}
        stats={{
          provider: "anthropic",
          requestBytes: 1229,
          headMs: 400,
          inputTokens: 16,
          cacheReadTokens: 0,
        }}
      />,
    );
    expect(screen.getByText("Read your prompt")).toBeTruthy();
    expect(screen.getByText("16 tok in · 0 cached")).toBeTruthy();
    expect(screen.queryByText("Writing")).toBeNull();

    rerender(
      <GrapplingStatus
        model={{ provider: "anthropic", id: "claude-haiku-5-5" }}
        stats={{
          provider: "anthropic",
          requestBytes: 1229,
          headMs: 400,
          inputTokens: 16,
          cacheReadTokens: 0,
          wordCount: 42,
        }}
      />,
    );
    expect(screen.getByText("Writing")).toBeTruthy();
    expect(screen.getByText("42 words so far")).toBeTruthy();
  });

  it("shows the demo's built-on-this-computer step and its word count", () => {
    render(
      <GrapplingStatus
        model={TEST_MODEL}
        stats={{ provider: "demo", wordCount: 7 }}
      />,
    );

    expect(screen.getByText("Built on this computer")).toBeTruthy();
    expect(screen.getByText("Writing")).toBeTruthy();
    expect(screen.getByText("7 words so far")).toBeTruthy();
    expect(screen.queryByText("Sent request")).toBeNull();
  });

  it("marks done steps ✓ and the current step ›", () => {
    render(
      <GrapplingStatus
        model={{ provider: "anthropic", id: "claude-haiku-5-5" }}
        stats={{
          provider: "anthropic",
          requestBytes: 1229,
          headMs: 400,
          inputTokens: 16,
          wordCount: 2,
        }}
      />,
    );

    const rows = screen.getByTestId("status-steps").querySelectorAll("li");
    expect(rows).toHaveLength(4);
    expect(rows[0]?.querySelector(".status-mark")?.textContent).toBe("✓");
    expect(rows[1]?.querySelector(".status-mark")?.textContent).toBe("✓");
    expect(rows[3]?.querySelector(".status-mark")?.textContent).toBe("›");
  });

  it("drives the timer from the same scene clock", () => {
    const fake = fakeClock();
    render(<GrapplingStatus model={TEST_MODEL} clock={fake.clock} />);

    expect(screen.getByTestId("status-timer").textContent).toBe("00:00.0");
    act(() => fake.advance(2100));
    expect(screen.getByTestId("status-timer").textContent).toBe("00:02.1");
  });
});
