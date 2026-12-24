// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import Scene from "./ScenePlayer";
import type { SceneClock } from "./ScenePlayer";
import { FRAME_MS, SCENE_SCALE, sceneFrameCount, sceneViewBox } from "./scene";
import type { SceneName } from "./scene";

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
    pending: () => due.size,
  };
}

function frameOf(container: HTMLElement): string | null {
  return container.querySelector("svg")?.getAttribute("data-scene-frame") ?? null;
}

function reduceMotion(): () => void {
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
  return () => {
    window.matchMedia = original;
  };
}

afterEach(cleanup);

describe("the scene clock", () => {
  it("advances one frame every 1000/12 ms, not once per tick", () => {
    const fake = fakeClock();
    const { container } = render(<Scene name="status" clock={fake.clock} />);
    expect(frameOf(container)).toBe("0");

    act(() => fake.advance(FRAME_MS / 2));
    expect(frameOf(container)).toBe("0");

    act(() => fake.advance(FRAME_MS / 2));
    expect(frameOf(container)).toBe("1");

    act(() => fake.advance(FRAME_MS));
    expect(frameOf(container)).toBe("2");
  });

  it("wraps a looping scene to its first frame", () => {
    const fake = fakeClock();
    const { container } = render(<Scene name="status" clock={fake.clock} />);
    const count = sceneFrameCount("status");

    act(() => fake.advance(FRAME_MS * (count - 1)));
    expect(frameOf(container)).toBe(String(count - 1));

    act(() => fake.advance(FRAME_MS));
    expect(frameOf(container)).toBe("0");
  });

  it("holds snag's last frame and stops its loop", () => {
    const fake = fakeClock();
    const { container } = render(<Scene name="snag" clock={fake.clock} />);
    const last = sceneFrameCount("snag") - 1;

    act(() => fake.advance(FRAME_MS * (last + 10)));
    expect(frameOf(container)).toBe(String(last));
    expect(fake.pending()).toBe(0);
  });

  it("holds logoHover's last frame and stops its loop", () => {
    const fake = fakeClock();
    const { container } = render(<Scene name="logoHover" clock={fake.clock} />);
    const last = sceneFrameCount("logoHover") - 1;

    act(() => fake.advance(FRAME_MS * (last + 10)));
    expect(frameOf(container)).toBe(String(last));
    expect(fake.pending()).toBe(0);
  });

  it("stops its loop on unmount", () => {
    const fake = fakeClock();
    const { unmount } = render(<Scene name="streaming" clock={fake.clock} />);
    expect(fake.pending()).toBe(1);
    unmount();
    expect(fake.pending()).toBe(0);
  });
});

describe("drawing a scene", () => {
  it("draws at the scene's whole-pixel scale inside its viewBox", () => {
    const fake = fakeClock();
    for (const name of ["status", "streaming", "done", "snag"] as const) {
      const { container, unmount } = render(<Scene name={name} clock={fake.clock} />);
      const svg = container.querySelector("svg");
      const [width, height] = sceneViewBox(name);
      const scale = SCENE_SCALE[name];
      expect(svg?.getAttribute("viewBox")).toBe(`0 0 ${width} ${height}`);
      expect(svg?.getAttribute("width")).toBe(String(width * scale));
      expect(svg?.getAttribute("height")).toBe(String(height * scale));
      expect(svg?.getAttribute("shape-rendering")).toBe("crispEdges");
      expect(svg?.getAttribute("aria-hidden")).toBe("true");
      unmount();
    }
  });

  it("paints accent scenes with --accent and the snag with --danger", () => {
    const fake = fakeClock();
    const accent = render(<Scene name="status" clock={fake.clock} />);
    const accentFill = accent.container.querySelector("rect")?.getAttribute("fill");
    expect(accentFill).toBe("var(--accent)");
    accent.unmount();

    const snag = render(<Scene name="snag" clock={fake.clock} />);
    const fills = new Set(
      [...snag.container.querySelectorAll("rect")].map((rect) => rect.getAttribute("fill")),
    );
    expect(fills).toEqual(new Set(["var(--danger)"]));
  });

  it("draws the unlit post in --border-strong", () => {
    const fake = fakeClock();
    const { container } = render(<Scene name="status" clock={fake.clock} />);
    const fills = [...container.querySelectorAll("rect")].map((rect) =>
      rect.getAttribute("fill"),
    );
    expect(fills).toContain("var(--border-strong)");
  });
});

describe("reduced motion", () => {
  const STILL_COUNTS: Record<Exclude<SceneName, "logoHover">, number> = {
    status: 48,
    streaming: 25,
    done: 17,
    snag: 31,
    statusCatch: 37,
    statusRetry: 37,
  };

  it("renders the still frame and schedules no loop", () => {
    const restore = reduceMotion();
    try {
      for (const [name, count] of Object.entries(STILL_COUNTS) as Array<
        [Exclude<SceneName, "logoHover">, number]
      >) {
        const fake = fakeClock();
        const { container, unmount } = render(<Scene name={name} clock={fake.clock} />);
        expect(frameOf(container), name).toBe("still");
        expect(container.querySelectorAll("rect"), name).toHaveLength(count);
        expect(fake.pending(), name).toBe(0);
        unmount();
      }
    } finally {
      restore();
    }
  });

  it("renders nothing for logoHover, which the logo skips", () => {
    const restore = reduceMotion();
    try {
      const fake = fakeClock();
      const { container } = render(<Scene name="logoHover" clock={fake.clock} />);
      expect(container.querySelector("svg")).toBeNull();
      expect(fake.pending()).toBe(0);
    } finally {
      restore();
    }
  });
});
