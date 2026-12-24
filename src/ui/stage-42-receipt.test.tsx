// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { estimateTokens } from "../core/memory";
import type { Receipt, ReceiptCall } from "../core/types";
import ReceiptPanel from "./ReceiptPanel";

const NOW = "2026-12-16T02:00:00.000Z";
const TIME = "Tue 2026-12-15, 10:24 PM, America/New_York";

function receipt(overrides: Partial<Receipt> = {}): Receipt {
  return {
    id: "r1",
    provider: "anthropic",
    model: "claude-haiku-5-5",
    startedAt: NOW,
    finishedAt: "2026-12-16T10:00:01.000Z",
    request: { url: "https://api.anthropic.com/v1/messages", headers: {}, body: "{}" },
    response: { status: 200, requestId: "req_1", stopReason: "end_turn" },
    usage: { inputTokens: 10, outputTokens: 2 },
    cost: { actualCents: 0.01, priceFileDate: "2026-11-03" },
    ...overrides,
  };
}

function thinkingReceipt(body: string, overrides: Partial<Receipt> = {}): Receipt {
  return receipt({
    provider: "deepseek",
    model: "deepseek-flash",
    request: {
      url: "https://api.deepseek.com/chat/completions",
      headers: { "content-type": "application/json" },
      body,
    },
    ...overrides,
  });
}

function call(overrides: Partial<ReceiptCall> = {}): ReceiptCall {
  return {
    request: {
      url: "https://api.deepseek.com/chat/completions",
      headers: {},
      body: '{"model":"deepseek-flash","messages":[]}',
    },
    response: { status: 200, stopReason: "stop" },
    startedAt: NOW,
    finishedAt: NOW,
    ...overrides,
  };
}

afterEach(cleanup);

describe("stage 42: receipt date and folder instructions", () => {
  it("shows the Time line from the starting message without the Now prefix", () => {
    const { container } = render(<ReceiptPanel receipt={receipt({ time: TIME })} />);
    const lines = [...container.querySelectorAll<HTMLElement>(".t-slip .t-line")];
    const timeLine = lines.find((line) => line.querySelector(".k")?.textContent === "Time");
    expect(timeLine).toBeTruthy();
    expect(timeLine?.querySelector(".v")?.textContent).toBe(TIME);
    expect(timeLine?.textContent).not.toContain("Now:");
  });

  it("reads the old and new wrapped Time forms on the slip", () => {
    for (const wrapped of [
      `Now: ${TIME}`,
      `[Local time from Grapple, not written by the person: ${TIME}]`,
    ]) {
      const view = render(<ReceiptPanel receipt={receipt({ time: wrapped })} />);
      const line = view.container.querySelector<HTMLElement>('[data-testid="receipt-time"]');
      expect(line?.querySelector(".v")?.textContent).toBe(TIME);
      view.unmount();
    }
  });

  it("shows no Time line on an old receipt", () => {
    const { container } = render(<ReceiptPanel receipt={receipt()} />);
    expect(
      [...container.querySelectorAll<HTMLElement>(".t-slip .t-line")].some(
        (line) => line.querySelector(".k")?.textContent === "Time",
      ),
    ).toBe(false);
  });

  it("shows Folder instructions sent with the path, tokens and exact text", () => {
    const text = "Instructions for this folder (from about.md):\n\nUse metric units.";
    const about = { path: "Project/about.md", text };
    const { container } = render(<ReceiptPanel receipt={receipt({ about })} />);
    const section = container.querySelector('[data-testid="about-sent"]') as HTMLDetailsElement;
    expect(section).toBeTruthy();
    expect(section.querySelector("summary")?.textContent).toBe("Folder instructions sent");
    expect(section.textContent).toContain("Project/about.md");
    expect(section.textContent).toContain(`≈${estimateTokens(text)} tok`);
    expect(section.querySelector("pre")?.textContent).toBe(text);
  });

  it("says when folder instructions were too long and not sent", () => {
    const { container } = render(
      <ReceiptPanel
        receipt={receipt({
          aboutTooLong: { path: "Project/about.md", tokens: 5000 },
        })}
      />,
    );
    const text = container.querySelector(".t-slip")?.textContent ?? "";
    expect(text).toContain("Folder instructions");
    expect(text).toContain("not sent, too long (≈5,000 tok, limit 4,000)");
    expect(container.querySelector('[data-testid="about-sent"]')).toBeNull();
  });
});

describe("stage 42: DeepSeek thinking values on the receipt", () => {
  it("reads on when no fallback and no disabled thinking", () => {
    render(<ReceiptPanel receipt={thinkingReceipt('{"model":"deepseek-flash","messages":[]}')} />);
    expect(screen.getByTestId("receipt-thinking").querySelector(".v")?.textContent).toBe("on");
  });

  it("reads off, other models replied earlier when the request disabled thinking directly", () => {
    render(
      <ReceiptPanel
        receipt={thinkingReceipt(
          '{"model":"deepseek-flash","thinking":{"type":"disabled"},"messages":[]}',
        )}
      />,
    );
    expect(screen.getByTestId("receipt-thinking").querySelector(".v")?.textContent).toBe(
      "off, other models replied earlier",
    );
  });

  it("reads off, DeepSeek refused replies from other models after a refused first try", () => {
    const refused = call({
      response: {
        status: 400,
        error: { kind: "deepseek_400", message: "Missing reasoning_content" },
        raw: '{"error":{"message":"Missing reasoning_content"}}',
      },
    });
    const fallback = call({
      request: {
        url: "https://api.deepseek.com/chat/completions",
        headers: {},
        body: '{"model":"deepseek-flash","thinking":{"type":"disabled"},"messages":[]}',
      },
      response: { status: 200, stopReason: "stop" },
    });
    render(
      <ReceiptPanel
        receipt={thinkingReceipt('{"model":"deepseek-flash","messages":[]}', {
          calls: [refused, fallback],
        })}
      />,
    );
    expect(screen.getByTestId("receipt-thinking").querySelector(".v")?.textContent).toBe(
      "off, DeepSeek refused replies from other models",
    );
  });
});
