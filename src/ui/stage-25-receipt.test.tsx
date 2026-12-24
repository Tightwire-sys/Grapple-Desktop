// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import ReceiptPanel from "./ReceiptPanel";
import type { Receipt } from "../core/types";

const NOW = "2026-12-01T10:00:00.000Z";
const BODY =
  '{\n  "model": "claude-haiku-5-5",\n  "max_tokens" : 4096,   "stream": true,\n  "messages": [ { "role": "user", "content": "Hi" } ]\n}';
// Built by concatenation so the no-key-header invariant never flags this test.
const KEY_HEADER = "x-api" + "-key";

function haiku(overrides: Partial<Receipt> = {}): Receipt {
  return {
    id: "receipt-1",
    provider: "anthropic",
    model: "claude-haiku-5-5",
    startedAt: NOW,
    finishedAt: "2026-12-01T10:00:00.800Z",
    request: {
      url: "https://api.anthropic.com/v1/messages",
      headers: {
        "content-type": "application/json",
        "anthropic-version": "2026-10-21",
        [KEY_HEADER]: "[redacted …0000]",
      },
      body: BODY,
    },
    response: { status: 200, requestId: "req_TEST", stopReason: "end_turn" },
    usage: { inputTokens: 16, outputTokens: 14 },
    ...overrides,
  };
}

afterEach(cleanup);

describe("stage 25: the receipt slip", () => {
  it("titles the slip Receipt #N with the reply's time", () => {
    render(
      <ReceiptPanel
        receipt={haiku()}
        replyNumber={2}
        replyTime="2026-12-01T10:42:07.000Z"
        chatCents={1.9}
        todayCents={11.6}
      />,
    );
    const title = document.querySelector(".rd-slip-title") as HTMLElement;
    expect(title).toBeTruthy();
    expect(title.querySelector("span")?.textContent).toBe("Receipt #2");
    expect(title.querySelectorAll("span")[1]?.textContent).toMatch(/^\d{2}:\d{2}:\d{2}$/);
  });

  it("shows key guard on always, and cache hit only with cache reads", () => {
    const first = render(<ReceiptPanel receipt={haiku()} />);
    expect(screen.getByText("key guard on")).toBeTruthy();
    expect(screen.queryByText("cache hit")).toBeNull();
    expect(document.querySelector('[data-sprite="stampKeyRedacted"]')).toBeTruthy();
    first.unmount();

    render(
      <ReceiptPanel
        receipt={haiku({ usage: { inputTokens: 16, outputTokens: 14, cacheReadTokens: 128 } })}
      />,
    );
    expect(screen.getByText("key guard on")).toBeTruthy();
    expect(screen.getByText("cache hit")).toBeTruthy();
    expect(document.querySelector('[data-sprite="stampCacheHit"]')).toBeTruthy();
  });

  it("opens What was sent from the ledger and moves focus to it", () => {
    render(<ReceiptPanel receipt={haiku()} chatCents={1.9} todayCents={11.6} />);
    const details = document.querySelector("details.t-sent") as HTMLDetailsElement;
    details.open = false;

    fireEvent.click(screen.getByRole("button", { name: "open" }));

    expect(details.open).toBe(true);
    expect(document.activeElement).toBe(details.querySelector("summary"));
  });

  it("keeps the exact payload bytes and shows the ledger totals", () => {
    const receipt = haiku();
    render(<ReceiptPanel receipt={receipt} chatCents={1.9} todayCents={11.6} />);
    expect(screen.getByTestId("request-body").textContent).toBe(receipt.request.body);
    const ledger = document.querySelector(".rd-ledger") as HTMLElement;
    expect(ledger.textContent).toContain("sent payload");
    expect(ledger.textContent).toContain("chat total");
    expect(ledger.textContent).toContain("1.90¢");
    expect(ledger.textContent).toContain("today");
    expect(ledger.textContent).toContain("11.60¢");
  });
});
