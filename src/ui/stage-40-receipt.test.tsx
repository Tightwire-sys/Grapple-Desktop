// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import ReceiptPanel from "./ReceiptPanel";
import type { Receipt } from "../core/types";

const PEAK = "2026-12-16T02:00:00.000Z";
const OFF_PEAK = "2026-12-16T05:00:00.000Z";

function deepseek(overrides: Partial<Receipt> = {}): Receipt {
  return {
    id: "receipt-deepseek",
    provider: "deepseek",
    model: "deepseek-flash",
    startedAt: PEAK,
    finishedAt: "2026-12-16T02:00:04.000Z",
    request: {
      url: "https://api.deepseek.com/chat/completions",
      headers: { "content-type": "application/json" },
      body: '{"model":"deepseek-flash","messages":[{"role":"user","content":"Hi"}],"stream":true,"stream_options":{"include_usage":true},"max_tokens":16384}',
    },
    response: { status: 200, requestId: "req_1", stopReason: "stop" },
    usage: {
      inputTokens: 1204,
      cacheReadTokens: 512,
      cacheMissTokens: 692,
      outputTokens: 388,
      reasoningTokens: 96,
    },
    ...overrides,
  };
}

afterEach(cleanup);

describe("stage 40: DeepSeek receipt", () => {
  it("splits cache hit and cache miss lines and shows the peak footer and holiday note", () => {
    const { container } = render(<ReceiptPanel receipt={deepseek({ reasoning: "Let me think." })} />);
    const lines = screen.getByTestId("cost-lines").textContent ?? "";
    expect(lines).toContain("Cache hit");
    expect(lines).toContain("Cache miss");
    expect(lines).toContain("Output");
    expect(lines).toContain("512 tok × $0.006 / MTok");
    expect(lines).toContain("692 tok × $0.30 / MTok");
    expect(lines).toContain("388 tok × $1.20 / MTok");
    const thinking = screen.getByTestId("receipt-thinking");
    expect(within(thinking).getByText("Thinking")).toBeTruthy();
    expect(thinking.querySelector(".v")?.textContent).toBe("on");
    expect(screen.getByText("List prices as of 2026-12-16, peak rate")).toBeTruthy();
    expect(
      screen.getByText("Off-peak on Chinese public holidays, which Grapple can't see."),
    ).toBeTruthy();
    expect(container.querySelector('[data-maker-icon="deepseek"]')).toBeTruthy();
  });

  it("uses the off-peak footer and hides the holiday note off-peak", () => {
    render(<ReceiptPanel receipt={deepseek({ startedAt: OFF_PEAK })} />);
    expect(screen.getByText("List prices as of 2026-12-16, off-peak rate")).toBeTruthy();
    expect(
      screen.queryByText("Off-peak on Chinese public holidays, which Grapple can't see."),
    ).toBeNull();
  });

  it("shows the thinking-off sentence when the request disabled thinking", () => {
    const receipt = deepseek({
      request: {
        url: "https://api.deepseek.com/chat/completions",
        headers: { "content-type": "application/json" },
        body: '{"model":"deepseek-flash","thinking":{"type":"disabled"},"messages":[],"stream":true,"stream_options":{"include_usage":true},"max_tokens":16384}',
      },
    });
    render(<ReceiptPanel receipt={receipt} />);
    const thinking = screen.getByTestId("receipt-thinking");
    expect(within(thinking).getByText("Thinking")).toBeTruthy();
    expect(thinking.querySelector(".v")?.textContent).toBe(
      "off, other models replied earlier",
    );
  });

  it("shows reasoning only inside What came back", () => {
    const reasoning = "Let me think about this carefully.";
    const { container } = render(<ReceiptPanel receipt={deepseek({ reasoning })} />);
    const cameBack = screen.getByText("What came back").closest("details") as HTMLElement;
    const pre = cameBack.querySelector('[data-testid="response-reasoning"]') as HTMLElement;
    expect(pre).toBeTruthy();
    expect(pre.textContent).toBe(reasoning);
    expect(container.querySelector(".t-slip")?.textContent).not.toContain(reasoning);
  });

  it("shows Unknown when a count is missing", () => {
    const receipt = deepseek();
    delete receipt.usage?.cacheMissTokens;
    render(<ReceiptPanel receipt={receipt} />);
    expect(screen.getByTestId("cost-amount").textContent).toBe("Unknown");
    expect(screen.queryByText(/List prices as of/)).toBeNull();
  });
});
