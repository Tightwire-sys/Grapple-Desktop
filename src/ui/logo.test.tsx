// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import App from "./App";
import Logo from "./Logo";
import type { SceneClock } from "./brand/ScenePlayer";
import { FRAME_MS } from "./brand/scene";
import { getAppInfo } from "../ipc/app";

vi.mock("../ipc/app", () => ({ getAppInfo: vi.fn() }));

function hookShapes(): string[] {
  const text = readFileSync(
    `${process.cwd()}/assets/brand-hook-g/grapple-hook-16.svg`,
    "utf8",
  );
  // The <metadata> block is C2PA manifest bytes, not art.
  const body = text.split("<metadata>")[0] ?? "";
  return [...body.matchAll(/<rect\s+x="(\d+)"\s+y="(\d+)"\s+width="(\d+)"\s+height="(\d+)"/g)]
    .map((match) => `${match[1]},${match[2]},${match[3]},${match[4]}`)
    .sort();
}

function domShapes(svg: Element): string[] {
  return [...svg.querySelectorAll("rect")]
    .map(
      (rect) =>
        `${rect.getAttribute("x")},${rect.getAttribute("y")},${rect.getAttribute("width")},${rect.getAttribute("height")}`,
    )
    .sort();
}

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

function hoverScene(logo: HTMLElement): Element | null {
  return logo.querySelector('[data-scene="logoHover"]');
}

beforeEach(() => {
  window.localStorage.clear();
  vi.mocked(getAppInfo).mockResolvedValue({ name: "Grapple", version: "0.1.0" });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("the hook G mark", () => {
  it("draws the SVG's rects exactly, at 2x and cropped to 12 rows, in Home", () => {
    render(<App />);

    const home = screen.getByRole("tab", { name: "Home" });
    const logo = home.querySelector("svg");

    expect(logo).toBeTruthy();
    expect(logo?.getAttribute("viewBox")).toBe("0 3 16 12");
    expect(logo?.getAttribute("width")).toBe("32");
    expect(logo?.getAttribute("height")).toBe("24");
    expect(logo?.getAttribute("shape-rendering")).toBe("crispEdges");
    expect(logo?.getAttribute("aria-hidden")).toBe("true");
    expect(logo?.querySelector("g")?.getAttribute("fill")).toBe("currentColor");
    expect(domShapes(logo as Element)).toEqual(hookShapes());
  });

  it("is never drawn off its 16px grid", () => {
    for (const [asked, drawn] of [
      [16, 16],
      [20, 32],
      [32, 32],
      [40, 48],
    ] as const) {
      const { container, unmount } = render(<Logo size={asked} />);
      const svg = container.querySelector("svg");
      expect(svg?.getAttribute("width"), `size ${asked}`).toBe(String(drawn));
      expect(Number(svg?.getAttribute("width")) % 16).toBe(0);
      unmount();
    }
  });
});

describe("the logo as the way home", () => {
  it("plays logoHover once on hover, ignores new hovers, then shows the mark again", () => {
    const fake = fakeClock();
    render(<Logo clock={fake.clock} />);
    const logo = screen.getByRole("tab", { name: "Files" });

    expect(hoverScene(logo)).toBeNull();
    fireEvent.mouseEnter(logo);
    expect(hoverScene(logo)).toBeTruthy();
    // The still mark stays in place, hidden by `is-throwing`, while the throw plays.
    const art = logo.querySelector(".shell-logo-art");
    expect(art?.classList.contains("is-throwing")).toBe(true);
    expect(art?.querySelector(".shell-logo-still")).toBeTruthy();
    expect(logo.querySelectorAll("svg")).toHaveLength(2);

    act(() => fake.advance(FRAME_MS * 2));
    expect(hoverScene(logo)?.getAttribute("data-scene-frame")).toBe("2");
    fireEvent.mouseEnter(logo);
    expect(hoverScene(logo)?.getAttribute("data-scene-frame")).toBe("2");

    act(() => fake.advance(FRAME_MS * 20));
    expect(hoverScene(logo)).toBeNull();
    expect(logo.querySelector(".shell-logo-art")?.classList.contains("is-throwing")).toBe(false);
    expect(logo.querySelector("svg")?.getAttribute("viewBox")).toBe("0 0 16 16");
  });

  it("plays logoHover on keyboard focus", () => {
    const fake = fakeClock();
    render(<Logo clock={fake.clock} />);
    const logo = screen.getByRole("tab", { name: "Files" });
    fireEvent.focus(logo);
    expect(hoverScene(logo)).toBeTruthy();
  });

  it("goes Home on click", () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    expect(screen.getByRole("tab", { name: "New tab" }).getAttribute("aria-selected")).toBe(
      "true",
    );

    fireEvent.click(screen.getByRole("tab", { name: "Home" }));
    expect(screen.getByRole("tab", { name: "Home" }).getAttribute("aria-selected")).toBe("true");
  });

  it("is a Home tab whose selection follows Home", () => {
    render(<App />);
    const home = screen.getByRole("tab", { name: "Home" });
    expect(home.classList.contains("rd-home")).toBe(true);
    expect(home.getAttribute("aria-selected")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    expect(home.getAttribute("aria-selected")).toBe("false");

    fireEvent.click(home);
    expect(home.getAttribute("aria-selected")).toBe("true");
  });

  it("shows Home on Cmd+1 and is the only tab named Home", async () => {
    render(<App />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    });
    expect(screen.getByRole("tab", { name: "New tab" }).getAttribute("aria-selected")).toBe(
      "true",
    );

    fireEvent.keyDown(window, { key: "1", metaKey: true });

    expect(screen.getByRole("tab", { name: "Home" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getAllByRole("tab", { name: "Home" })).toHaveLength(1);
  });

  it("has no close button", () => {
    render(<App />);
    const home = screen.getByRole("tab", { name: "Home" });
    expect(home.querySelector("button")).toBeNull();
  });

  it("keeps the still mark on hover under reduced motion", () => {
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
      const fake = fakeClock();
      render(<Logo clock={fake.clock} />);
      const logo = screen.getByRole("tab", { name: "Files" });
      fireEvent.mouseEnter(logo);
      expect(hoverScene(logo)).toBeNull();
      expect(logo.querySelector("svg")?.getAttribute("viewBox")).toBe("0 0 16 16");
      expect(fake.clock.now()).toBe(0);
    } finally {
      window.matchMedia = original;
    }
  });
});
