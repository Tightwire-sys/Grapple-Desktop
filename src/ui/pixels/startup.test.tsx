// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import StartupOverlay, { resetStartupForTest } from "./StartupOverlay";
import type { SceneClock } from "../brand/ScenePlayer";
import { SPLASH_BY_AT, STARTUP_ANIM_MS, STARTUP_STILL_MS } from "../../core/config";
import { INTRO_POOL } from "../../core/pixels/intros";

function fakeClock() {
  let time = 0;
  let nextId = 1;
  let rafCalls = 0;
  const due = new Map<number, (time: number) => void>();
  const clock: SceneClock = {
    now: () => time,
    raf: (callback) => {
      rafCalls += 1;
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
    rafCalls: () => rafCalls,
    advance(ms: number): void {
      time = ms;
      const callbacks = [...due.values()];
      due.clear();
      for (const callback of callbacks) callback(time);
    },
  };
}

function noMotion(): void {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
}

function reducedMotion(): void {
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
}

const originalMatchMedia = window.matchMedia;

beforeEach(() => {
  resetStartupForTest();
  noMotion();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.matchMedia = originalMatchMedia;
});

const firstIntro = () => () => 0;

describe("the startup overlay", () => {
  it("shows on mount and is gone after STARTUP_ANIM_MS", () => {
    const fake = fakeClock();
    render(<StartupOverlay clock={fake.clock} random={firstIntro()} />);

    const overlay = screen.getByTestId("startup-overlay");
    expect(overlay.getAttribute("data-frame")).toBe("0");

    act(() => fake.advance(STARTUP_ANIM_MS / 2));
    expect(screen.getByTestId("startup-overlay").getAttribute("data-frame")).not.toBe("0");

    act(() => fake.advance(STARTUP_ANIM_MS));
    expect(screen.queryByTestId("startup-overlay")).toBeNull();
  });

  it("a click or any key leaves the splash up", () => {
    const fake = fakeClock();
    render(<StartupOverlay clock={fake.clock} random={firstIntro()} />);
    fireEvent.click(screen.getByTestId("startup-overlay"));
    expect(screen.getByTestId("startup-overlay")).toBeTruthy();
    fireEvent.keyDown(window, { key: "a" });
    expect(screen.getByTestId("startup-overlay")).toBeTruthy();
    act(() => fake.advance(STARTUP_ANIM_MS));
    expect(screen.queryByTestId("startup-overlay")).toBeNull();
  });

  it("shows only once per launch", () => {
    const fake = fakeClock();
    const first = render(<StartupOverlay clock={fake.clock} random={firstIntro()} />);
    act(() => fake.advance(STARTUP_ANIM_MS));
    expect(screen.queryByTestId("startup-overlay")).toBeNull();
    first.unmount();

    render(<StartupOverlay clock={fake.clock} random={firstIntro()} />);
    expect(screen.queryByTestId("startup-overlay")).toBeNull();
  });

  it("shows the final frame for STARTUP_STILL_MS under reduced motion, with no rAF loop", () => {
    reducedMotion();
    vi.useFakeTimers();
    const fake = fakeClock();
    render(<StartupOverlay clock={fake.clock} random={firstIntro()} />);

    expect(screen.getByTestId("startup-overlay").getAttribute("data-frame")).toBe("91");
    expect(fake.rafCalls()).toBe(0);
    const cells = document.querySelectorAll(".rd-splash-cell");
    expect(cells).toHaveLength(20);
    expect([...cells].every((cell) => cell.getAttribute("data-on") === "true")).toBe(true);
    expect(document.querySelector(".rd-splash-line")?.textContent).toBe("Ready to throw");
    expect(document.querySelector(".rd-splash-ver")?.textContent).toBe("Grapple 0.1.1");

    act(() => vi.advanceTimersByTime(STARTUP_STILL_MS));
    expect(screen.queryByTestId("startup-overlay")).toBeNull();
  });

  it("plays for its intro's durationMs, not the old fixed length", () => {
    const relay = INTRO_POOL.find((intro) => intro.id === "model-relay");
    expect(relay).toBeTruthy();
    const fake = fakeClock();
    render(
      <StartupOverlay
        clock={fake.clock}
        random={firstIntro()}
        pool={[relay as (typeof INTRO_POOL)[number]]}
      />,
    );
    act(() => fake.advance(2000));
    expect(screen.getByTestId("startup-overlay")).toBeTruthy();
    act(() => fake.advance(2699));
    expect(screen.getByTestId("startup-overlay")).toBeTruthy();
    act(() => fake.advance(2700));
    expect(screen.queryByTestId("startup-overlay")).toBeNull();
  });

  it("steps the foot bar, line and version with the intro", () => {
    const fake = fakeClock();
    render(<StartupOverlay clock={fake.clock} random={firstIntro()} />);

    const onCount = () =>
      document.querySelectorAll('.rd-splash-cell[data-on="true"]').length;
    expect(document.querySelectorAll(".rd-splash-cell")).toHaveLength(20);
    expect(onCount()).toBe(0);
    expect(document.querySelector(".rd-splash-line")?.textContent).toBe("Coiling rope…");
    expect(document.querySelector(".rd-splash-ver")?.textContent).toBe("Grapple 0.1.1");

    act(() => fake.advance(1000));
    expect(onCount()).toBe(10);
    expect(document.querySelector(".rd-splash-line")?.textContent).toBe("Checking the knots…");

    act(() => fake.advance(1600));
    expect(onCount()).toBe(16);
    expect(document.querySelector(".rd-splash-line")?.textContent).toBe("Ready to throw");

    act(() => fake.advance(1999));
    expect(onCount()).toBe(20);

    act(() => fake.advance(2000));
    expect(screen.queryByTestId("startup-overlay")).toBeNull();
  });

  it("picks from the alpha pool, avoids the last intro, and reports the pick", () => {
    const fake = fakeClock();
    const picked = vi.fn();
    render(
      <StartupOverlay
        clock={fake.clock}
        random={() => 0}
        lastIntro="hook-assemble"
        onIntroPicked={picked}
      />,
    );
    const overlay = screen.getByTestId("startup-overlay");
    expect(overlay.getAttribute("data-intro")).toBe("seven-hook");
    expect(picked).toHaveBeenCalledWith("seven-hook");
  });

  it("shows the Tightwire byline off before 0.7, on from 0.7, and from the start under reduced motion", () => {
    expect(SPLASH_BY_AT).toBe(0.7);
    const intro = INTRO_POOL[0]!;
    const by = () => document.querySelector(".rd-splash-by") as HTMLElement;
    const fake = fakeClock();
    render(<StartupOverlay clock={fake.clock} random={firstIntro()} />);
    const threshold = Math.round(intro.durationMs * SPLASH_BY_AT);
    expect(by().textContent).toBe("by Tightwire Systems");
    expect(by().getAttribute("aria-hidden")).toBe("true");
    expect(by().getAttribute("data-on")).toBe("false");
    act(() => fake.advance(threshold - 1));
    expect(by().getAttribute("data-on")).toBe("false");
    act(() => fake.advance(threshold));
    expect(by().getAttribute("data-on")).toBe("true");
    cleanup();

    reducedMotion();
    resetStartupForTest();
    const still = fakeClock();
    render(<StartupOverlay clock={still.clock} random={firstIntro()} />);
    expect(by().getAttribute("data-on")).toBe("true");
  });

  it("plays any pool intro across STARTUP_ANIM_MS, using its own frame count", () => {
    const fake = fakeClock();
    const winch = INTRO_POOL[3];
    expect(winch?.id).toBe("winch-hoist");
    const picked = vi.fn();
    render(
      <StartupOverlay
        clock={fake.clock}
        random={() => 0.4}
        onIntroPicked={picked}
      />,
    );
    expect(screen.getByTestId("startup-overlay").getAttribute("data-intro")).toBe("winch-hoist");
    act(() => fake.advance(STARTUP_ANIM_MS / 2));
    expect(screen.getByTestId("startup-overlay").getAttribute("data-frame")).toBe(
      String(Math.floor(0.5 * (winch?.frames ?? 0))),
    );
    act(() => fake.advance(STARTUP_ANIM_MS));
    expect(screen.queryByTestId("startup-overlay")).toBeNull();
  });
});
