// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import ReceiptPanel from "./ReceiptPanel";
import type { Receipt, ReceiptStep } from "../core/types";

const START = "2026-12-15T10:00:00.000Z";
const SECOND = "2026-12-15T10:00:01.000Z";
const FINISH = "2026-12-15T10:00:04.000Z";

function toolReceipt(): Receipt {
  const steps: ReceiptStep[] = [
    { kind: "input", at: START, chars: 10, images: 0 },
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
      finishedAt: FINISH,
      state: "done",
    },
  ];
  return {
    id: "receipt-stage-37",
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
    steps,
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
        startedAt: START,
        finishedAt: SECOND,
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
        startedAt: SECOND,
        finishedAt: FINISH,
      },
    ],
  };
}

afterEach(cleanup);

describe("stage 37 Part B: Trajectory has its own section after the receipt", () => {
  it("puts the trajectory section directly after the ledger, with icon and title", () => {
    const { container } = render(<ReceiptPanel receipt={toolReceipt()} />);
    const slip = container.querySelector(".t-slip") as HTMLElement;
    const calls = container.querySelector('[data-testid="receipt-calls"]') as HTMLElement;
    const ledger = container.querySelector(".rd-ledger") as HTMLElement;
    const section = container.querySelector(".rd-traj-sec") as HTMLElement;
    expect(slip).toBeTruthy();
    expect(calls).toBeTruthy();
    expect(ledger).toBeTruthy();
    expect(section).toBeTruthy();

    expect(ledger.nextElementSibling).toBe(section);
    expect(calls.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const head = section.querySelector(".rd-traj-head") as HTMLElement;
    expect(head).toBeTruthy();
    expect(head.textContent).toContain("Trajectory");
    const icon = head.querySelector('svg[data-icon="trajectory-16"]') as SVGSVGElement;
    expect(icon).toBeTruthy();
    expect(icon.getAttribute("width")).toBe("16");
    expect(icon.getAttribute("height")).toBe("16");
    const fills = new Set([...icon.querySelectorAll("rect")].map((rect) => rect.getAttribute("fill")));
    expect(fills).toEqual(
      new Set(["var(--icon-2)", "var(--px-hook-2)", "var(--px-hook-5)"]),
    );
    expect(section.querySelectorAll(".rd-traj-row")).toHaveLength(3);
  });
});
