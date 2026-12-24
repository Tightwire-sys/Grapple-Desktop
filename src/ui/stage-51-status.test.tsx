// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import GrapplingStatus from "./GrapplingStatus";
import type { SceneClock } from "./brand/ScenePlayer";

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
    pending: () => due.size,
  };
}

afterEach(cleanup);

describe("stage 51 Part D: the waiting status", () => {
  it("marks the line waiting, reads Waiting for you, and draws the still scene with an unlit chip", () => {
    const fake = fakeClock();
    const { container } = render(
      <GrapplingStatus model={TEST_MODEL} waiting clock={fake.clock} />,
    );
    const line = container.querySelector<HTMLElement>(".rd-status")!;
    expect(line.hasAttribute("data-waiting")).toBe(true);
    expect(line.textContent).toContain("Waiting for you");
    expect(line.textContent).not.toContain("Grappling");
    expect(line.querySelector(".rd-wait-why")?.textContent).toBe("Allow or Deny below");
    expect(screen.getByText("Waiting for you to allow or deny a change.")).toBeTruthy();
    expect(container.querySelector("svg[data-scene]")?.getAttribute("data-scene-frame")).toBe(
      "still",
    );
    expect(fake.pending()).toBe(0);
    act(() => fake.advance(2000));
    expect(screen.getByTestId("model-chip").classList.contains("chip-lit")).toBe(false);
    expect(screen.getByTestId("model-chip").classList.contains("chip-jolt")).toBe(false);
    const cursor = line.querySelector(".rd-cursor")!;
    expect(cursor.nextElementSibling?.className).toBe("rd-wait-why");
  });

  it("holds the timer while waiting and carries on from the same value afterwards", () => {
    const fake = fakeClock();
    const { rerender } = render(
      <GrapplingStatus model={TEST_MODEL} waiting={false} clock={fake.clock} />,
    );
    act(() => fake.advance(2000));
    expect(screen.getByTestId("status-timer").textContent).toBe("00:02.0");

    rerender(<GrapplingStatus model={TEST_MODEL} waiting clock={fake.clock} />);
    act(() => fake.advance(5000));
    expect(screen.getByTestId("status-timer").textContent).toBe("00:02.0");

    rerender(<GrapplingStatus model={TEST_MODEL} waiting={false} clock={fake.clock} />);
    act(() => fake.advance(1000));
    expect(screen.getByTestId("status-timer").textContent).toBe("00:03.0");
    expect(screen.getByText("Grappling Demo…")).toBeTruthy();
  });
});
