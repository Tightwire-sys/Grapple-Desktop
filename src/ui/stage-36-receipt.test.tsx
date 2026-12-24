// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import ReceiptPanel from "./ReceiptPanel";
import type { Receipt, ReceiptStep } from "../core/types";

const START = "2026-12-15T10:00:00.000Z";
const SECOND = "2026-12-15T10:00:01.000Z";
const FINISH = "2026-12-15T10:00:04.000Z";

function baseReceipt(steps?: ReceiptStep[]): Receipt {
  return {
    id: "receipt-trajectory",
    provider: "anthropic",
    model: "claude-haiku-5-5",
    startedAt: START,
    finishedAt: FINISH,
    request: {
      url: "https://api.anthropic.com/v1/messages",
      headers: { "content-type": "application/json" },
      body: '{"model":"claude-haiku-5-5"}',
    },
    response: { status: 200, requestId: "req_1", stopReason: "end_turn" },
    usage: { inputTokens: 30, outputTokens: 12 },
    cost: { actualCents: 0.02, priceFileDate: "2026-11-03" },
    ...(steps === undefined ? {} : { steps }),
  };
}

function callsReceipt(): Receipt {
  const call = (index: number, startedAt: string, finishedAt: string) => ({
    request: {
      url: "https://api.anthropic.com/v1/messages",
      headers: { "content-type": "application/json" },
      body: `{"call":${index + 1}}`,
    },
    response: { status: 200, requestId: `req_${index + 1}`, stopReason: "end_turn" },
    usage: { inputTokens: 10, outputTokens: 4 },
    cost: { actualCents: 0.01, priceFileDate: "2026-11-03" },
    startedAt,
    finishedAt,
  });
  return {
    ...baseReceipt(),
    calls: [call(0, START, SECOND), call(1, SECOND, FINISH)],
  };
}

function trajectoryReceipt(): Receipt {
  return {
    ...baseReceipt([
      { kind: "input", at: START, chars: 12, images: 1 },
      {
        kind: "call",
        index: 0,
        startedAt: START,
        finishedAt: SECOND,
        inputTokens: 10,
        outputTokens: 4,
        stopReason: "tool_use",
      },
      {
        kind: "tool",
        callId: "toolu_1",
        name: "edit_file",
        path: "notes.md",
        startedAt: SECOND,
        finishedAt: "2026-12-15T10:00:01.500Z",
        state: "done",
      },
      {
        kind: "wait",
        callId: "toolu_1",
        startedAt: "2026-12-15T10:00:01.500Z",
        finishedAt: "2026-12-15T10:00:02.000Z",
        outcome: "allowed",
      },
      {
        kind: "call",
        index: 1,
        startedAt: "2026-12-15T10:00:02.000Z",
        finishedAt: FINISH,
        inputTokens: 20,
        outputTokens: 8,
        stopReason: "end_turn",
      },
    ]),
    calls: [
      callsReceipt().calls![0]!,
      {
        ...callsReceipt().calls![1]!,
        startedAt: "2026-12-15T10:00:02.000Z",
        finishedAt: FINISH,
      },
    ],
  };
}

let writeText = vi.fn();

beforeEach(() => {
  writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(navigator, "clipboard");
  vi.clearAllMocks();
});

describe("stage 36: trajectory view", () => {
  it("shows one row per step with names and durations in separate cells", () => {
    const { container } = render(<ReceiptPanel receipt={trajectoryReceipt()} />);
    const rows = [...container.querySelectorAll<HTMLElement>(".rd-traj-row")];
    expect(rows.map((row) => row.querySelector(".rd-traj-name")?.textContent)).toEqual([
      "Your message, 1 image",
      "Call 1, Claude Haiku 5.5",
      "edit_file notes.md",
      "Waited for you, allowed",
      "Call 2, Claude Haiku 5.5",
    ]);
    expect(rows.map((row) => row.querySelector(".rd-traj-time")?.textContent)).toEqual([
      "",
      "1.0 s",
      "0.5 s",
      "0.5 s",
      "2.0 s",
    ]);
    expect(rows[3]?.getAttribute("data-kind")).toBe("wait");
    for (const row of rows) {
      expect(row.querySelector(".rd-traj-ico svg")).toBeTruthy();
    }
  });

  it("draws each step's share of the reply's total time, adding up within rounding", () => {
    const { container } = render(<ReceiptPanel receipt={trajectoryReceipt()} />);
    const rows = [...container.querySelectorAll<HTMLElement>(".rd-traj-row")];
    const shares = rows.map((row) => {
      const fill = row.querySelector<HTMLElement>(".rd-traj-fill");
      return fill ? Number.parseFloat(fill.style.width || "0") : 0;
    });
    expect(rows[0]?.querySelector(".rd-traj-fill")).toBeNull();
    expect(shares[1]).toBeCloseTo(25, 5);
    expect(shares[2]).toBeCloseTo(12.5, 5);
    expect(shares[3]).toBeCloseTo(12.5, 5);
    expect(shares[4]).toBeCloseTo(50, 5);
    expect(shares.reduce((sum, share) => sum + share, 0)).toBeCloseTo(100, 5);
  });

  it("marks denied and error rows with data-state", () => {
    const receipt = baseReceipt([
      { kind: "input", at: START, chars: 4, images: 0 },
      {
        kind: "tool",
        callId: "c1",
        name: "edit_file",
        path: "a.md",
        startedAt: SECOND,
        finishedAt: FINISH,
        state: "denied",
      },
      {
        kind: "tool",
        callId: "c2",
        name: "read_file",
        path: "b.md",
        startedAt: SECOND,
        finishedAt: FINISH,
        state: "error",
      },
    ]);
    const { container } = render(<ReceiptPanel receipt={receipt} />);
    const toolRows = [...container.querySelectorAll<HTMLElement>('.rd-traj-row[data-kind="tool"]')];
    expect(toolRows[0]?.getAttribute("data-state")).toBe("denied");
    expect(toolRows[1]?.getAttribute("data-state")).toBe("error");
  });

  it("opens the Calls list and scrolls to the clicked call", () => {
    const scroll = vi.fn();
    const original = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = scroll;
    try {
      render(<ReceiptPanel receipt={trajectoryReceipt()} />);
      const callRow = screen.getByRole("button", { name: "Call 2, Claude Haiku 5.5" });
      fireEvent.click(callRow);
      const calls = screen.getByTestId("receipt-calls") as HTMLDetailsElement;
      expect(calls.open).toBe(true);
      const callDetails = calls.querySelectorAll<HTMLDetailsElement>(".rd-call");
      expect(callDetails[1]?.open).toBe(true);
      expect(scroll).toHaveBeenCalled();
    } finally {
      HTMLElement.prototype.scrollIntoView = original;
    }
  });

  it("shows stopped and an empty bar when a call has no finish timestamp", () => {
    const receipt = baseReceipt([
      { kind: "input", at: START, chars: 4, images: 0 },
      {
        kind: "call",
        index: 0,
        startedAt: SECOND,
        stopReason: undefined,
      },
    ]);
    const { container } = render(<ReceiptPanel receipt={receipt} />);
    const callRow = container.querySelector<HTMLElement>('.rd-traj-row[data-kind="call"]');
    expect(callRow?.querySelector(".rd-traj-time")?.textContent).toBe("stopped");
    expect(callRow?.querySelector(".rd-traj-fill")).toBeNull();
  });

  it("shows no trajectory section for an old receipt without steps", () => {
    const { container } = render(<ReceiptPanel receipt={baseReceipt()} />);
    expect(container.querySelector(".rd-traj")).toBeNull();
    expect(screen.getByTestId("cost-amount")).toBeTruthy();
  });
});
