// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import Trajectory from "./Trajectory";
import ModelPicker, { clearModelCache } from "./model-picker/ModelPicker";
import type { Receipt } from "../core/types";
import { ICON_CHANNEL_FILL, bitmapToRectsWithMap } from "../core/pixels/rects";
import { keyStatus } from "../ipc/keys";
import { openRouterModels } from "../ipc/openrouter";

vi.mock("../ipc/keys", () => ({
  keyStatus: vi.fn(),
  saveKey: vi.fn(),
  deleteKey: vi.fn(),
}));
vi.mock("../ipc/openrouter", () => ({
  openRouterModels: vi.fn(),
  openRouterSignIn: vi.fn(),
  cancelOpenRouterSignIn: vi.fn(),
  openOpenRouterKeys: vi.fn(),
}));

const REDRAWS = JSON.parse(
  readFileSync(`${process.cwd()}/docs/prototypes/file-icons/redraw.json`, "utf8"),
) as Record<string, string[]>;
const MODELS = readFileSync(
  `${process.cwd()}/tests/fixtures/openrouter/models.json`,
  "utf8",
);
const NOW = "2026-12-16T10:00:00.000Z";

function domRects(svg: Element) {
  return [...svg.children].map((element) => ({
    x: Number(element.getAttribute("x")),
    y: Number(element.getAttribute("y")),
    w: Number(element.getAttribute("width")),
    h: Number(element.getAttribute("height")),
    fill: element.getAttribute("fill"),
  }));
}

beforeEach(() => {
  clearModelCache();
  vi.mocked(keyStatus).mockResolvedValue(false);
  vi.mocked(openRouterModels).mockResolvedValue(MODELS);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("stage 53: wait and search redraws", () => {
  it("draws wait-16 for a waiting step", () => {
    const receipt: Receipt = {
      id: "receipt-stage-53",
      provider: "anthropic",
      model: "claude-haiku-5-5",
      startedAt: NOW,
      finishedAt: NOW,
      request: {
        url: "https://api.anthropic.com/v1/messages",
        headers: { "content-type": "application/json" },
        body: "{}",
      },
      response: { status: 200 },
    };
    const { container } = render(
      <Trajectory
        receipt={receipt}
        steps={[
          {
            kind: "wait",
            callId: "call_1",
            startedAt: NOW,
            finishedAt: NOW,
            outcome: "allowed",
          },
        ]}
      />,
    );
    const icon = container.querySelector('svg[data-icon="wait-16"]');
    expect(icon).toBeTruthy();
    expect(domRects(icon as Element)).toEqual(
      bitmapToRectsWithMap(REDRAWS["wait-16"] ?? [], ICON_CHANNEL_FILL),
    );
    expect(icon?.getAttribute("width")).toBe("16");
    expect(icon?.getAttribute("height")).toBe("16");
    expect(icon?.getAttribute("shape-rendering")).toBe("crispEdges");
    expect(icon?.getAttribute("aria-hidden")).toBe("true");
  });

  it("draws search-16 in the model picker's search field at 16px", async () => {
    render(
      <ModelPicker
        value={{ provider: "demo", id: "grapple-demo" }}
        onChoose={vi.fn()}
        onOpenSettings={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Demo/ }));
    const search = await screen.findByRole("combobox", { name: "Search models" });
    const field = search.closest(".t-picker-search");
    const icon = field?.querySelector('svg[data-icon="search-16"]');
    expect(icon).toBeTruthy();
    expect(domRects(icon as Element)).toEqual(
      bitmapToRectsWithMap(REDRAWS["search-16"] ?? [], ICON_CHANNEL_FILL),
    );
    expect(icon?.getAttribute("width")).toBe("16");
    expect(icon?.getAttribute("height")).toBe("16");
    expect(icon?.getAttribute("shape-rendering")).toBe("crispEdges");
    expect(icon?.getAttribute("aria-hidden")).toBe("true");
  });
});
