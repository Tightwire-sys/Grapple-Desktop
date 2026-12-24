// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import ReceiptPanel from "./ReceiptPanel";
import type { Receipt } from "../core/types";

const NOW = "2026-12-01T10:00:00.000Z";
const writeText = vi.fn();

function receiptWithCalls(): Receipt {
  return {
    id: "receipt-1",
    provider: "anthropic",
    model: "claude-opus-5-5",
    startedAt: NOW,
    finishedAt: "2026-12-01T10:00:02.000Z",
    request: {
      url: "https://api.anthropic.com/v1/messages",
      headers: { "content-type": "application/json" },
      body: '{"call":1}',
    },
    response: { status: 200, requestId: "req_1", stopReason: "tool_use" },
    usage: { inputTokens: 30, outputTokens: 12 },
    cost: { actualCents: 0.02, priceFileDate: "2026-11-03" },
    calls: [
      {
        request: {
          url: "https://api.anthropic.com/v1/messages",
          headers: { "content-type": "application/json" },
          body: '{"call":1}',
        },
        response: { status: 200, requestId: "req_1", stopReason: "tool_use" },
        usage: { inputTokens: 10, outputTokens: 4 },
        cost: { actualCents: 0.01, priceFileDate: "2026-11-03" },
        startedAt: NOW,
        finishedAt: "2026-12-01T10:00:00.500Z",
      },
      {
        request: {
          url: "https://api.anthropic.com/v1/messages",
          headers: { "content-type": "application/json" },
          body: '{"call":2}',
        },
        response: { status: 200, requestId: "req_2", stopReason: "end_turn" },
        usage: { inputTokens: 20, outputTokens: 8 },
        cost: { actualCents: 0.01, priceFileDate: "2026-11-03" },
        startedAt: "2026-12-01T10:00:01.000Z",
        finishedAt: "2026-12-01T10:00:02.000Z",
      },
    ],
  };
}

beforeEach(() => {
  writeText.mockReset();
  writeText.mockResolvedValue(undefined);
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

describe("stage 35: one receipt with every call", () => {
  it("shows totals first, then a Calls list with tokens and cost per call", () => {
    render(<ReceiptPanel receipt={receiptWithCalls()} />);
    expect(screen.getByTestId("cost-amount").textContent).toBe("0.036¢");
    const calls = screen.getByText("Calls").closest("details") as HTMLElement;
    expect(calls).toBeTruthy();
    const rows = calls.querySelectorAll(".rd-call");
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain("#1");
    expect(rows[0]?.textContent).toContain("10 in");
    expect(rows[0]?.textContent).toContain("4 out");
    expect(rows[0]?.textContent).toContain("0.01¢");
    expect(rows[1]?.textContent).toContain("#2");
    expect(rows[1]?.textContent).toContain("20 in");
    expect(rows[1]?.textContent).toContain("8 out");
  });

  it("opens each call's own request and response and copies that call's exact body", async () => {
    render(<ReceiptPanel receipt={receiptWithCalls()} />);
    const calls = screen.getByText("Calls").closest("details") as HTMLElement;
    const second = calls.querySelectorAll(".rd-call")[1] as HTMLElement;
    expect(within(second).getByText('{"call":2}')).toBeTruthy();
    fireEvent.click(within(second).getByTestId("copy-call-1"));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('{"call":2}'));
  });

  it("keeps a one-call receipt byte-identical with no calls list", () => {
    const receipt = { ...receiptWithCalls(), calls: undefined };
    render(<ReceiptPanel receipt={receipt} />);
    expect(screen.queryByText("Calls")).toBeNull();
  });
});
