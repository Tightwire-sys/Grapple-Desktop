// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import ReceiptPanel from "./ReceiptPanel";
import { estimateTokens, memoryPrompt } from "../core/memory";
import type { Receipt } from "../core/types";

const NOW = "2026-12-16T10:00:00.000Z";
const KEY_HEADER = "x-api" + "-key";

function memoryReceipt(
  facts: string[],
  overrides: Partial<Receipt> = {},
): Receipt {
  const text = memoryPrompt(facts)!;
  const body = JSON.stringify({
    model: "claude-haiku-5-5",
    max_tokens: 128000,
    stream: true,
    system: text,
    messages: [{ role: "user", content: "Hi" }],
  });
  return {
    id: "receipt-memory",
    provider: "anthropic",
    model: "claude-haiku-5-5",
    startedAt: NOW,
    finishedAt: "2026-12-16T10:00:01.000Z",
    request: {
      url: "https://api.anthropic.com/v1/messages",
      headers: {
        "content-type": "application/json",
        "anthropic-version": "2026-10-21",
        [KEY_HEADER]: "[redacted …0000]",
      },
      body,
    },
    response: { status: 200, requestId: "req_TEST", stopReason: "end_turn" },
    usage: { inputTokens: 100, outputTokens: 10 },
    cost: { actualCents: 0.03, priceFileDate: "2026-11-03" },
    memory: { facts: facts.length, text },
    ...overrides,
  };
}

afterEach(cleanup);

describe("stage 39: the receipt shows what memory went out", () => {
  it("shows the memory used stamp and the slip line with ≈ after key guard", () => {
    const facts = [
      "I write in American English.",
      "My defense is in April 2027.",
    ];
    const receipt = memoryReceipt(facts);
    const tokens = estimateTokens(receipt.memory!.text);
    const { container } = render(<ReceiptPanel receipt={receipt} />);
    const stamps = container.querySelector(".rd-stamps") as HTMLElement;
    const labels = [...stamps.querySelectorAll(".rd-stamp")].map((stamp) => stamp.textContent?.trim());
    expect(labels).toEqual(["memory used", "key guard on"]);
    expect(stamps.querySelector('[data-sprite="stampMemoryUsed"]')).toBeTruthy();

    const lines = [...container.querySelectorAll<HTMLElement>(".t-slip .t-line")];
    const memoryLine = lines.find((line) => line.querySelector(".k")?.textContent === "Memory");
    expect(memoryLine).toBeTruthy();
    expect(memoryLine?.querySelector(".v")?.textContent).toBe(
      `2 facts, ≈${tokens} tok`,
    );
    expect(memoryLine?.textContent).toContain("≈");
  });

  it("uses the singular fact wording for one fact", () => {
    const receipt = memoryReceipt(["One fact."]);
    const { container } = render(<ReceiptPanel receipt={receipt} />);
    expect(container.querySelector(".t-slip")?.textContent).toContain(
      `1 fact, ≈${estimateTokens(receipt.memory!.text)} tok`,
    );
  });

  it("shows Memory sent before What was sent with the exact text", () => {
    const facts = ["One fact.", "Two facts."];
    const receipt = memoryReceipt(facts);
    const { container } = render(<ReceiptPanel receipt={receipt} />);
    const memorySent = container.querySelector('[data-testid="memory-sent"]') as HTMLDetailsElement;
    expect(memorySent).toBeTruthy();
    expect(memorySent.querySelector("summary")?.textContent).toBe("Memory sent");
    expect(memorySent.querySelector("pre")?.textContent).toBe(receipt.memory!.text);
    const details = [...container.querySelectorAll<HTMLDetailsElement>("details.t-sent")];
    const memoryIndex = details.indexOf(memorySent);
    const sentIndex = details.findIndex(
      (item) => item.querySelector("summary")?.textContent === "What was sent",
    );
    expect(memoryIndex).toBeGreaterThanOrEqual(0);
    expect(sentIndex).toBeGreaterThan(memoryIndex);
  });

  it("renders an old receipt with no memory unchanged", () => {
    const receipt = memoryReceipt(["One fact."]);
    delete receipt.memory;
    const { container } = render(<ReceiptPanel receipt={receipt} />);
    expect(screen.queryByText("memory used")).toBeNull();
    expect(screen.queryByTestId("memory-sent")).toBeNull();
    expect(container.querySelector(".t-slip")?.textContent).not.toContain("≈");
    expect(
      [...container.querySelectorAll<HTMLElement>(".t-slip .t-line")].some(
        (line) => line.querySelector(".k")?.textContent === "Memory",
      ),
    ).toBe(false);
  });
});
