// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import ReceiptPanel from "./ReceiptPanel";
import CacheReadout from "./CacheReadout";
import type { Receipt, ReceiptCall } from "../core/types";

const NOW = "2026-12-23T10:00:00.000Z";
const BODY =
  '{"model":"gpt-6.2-sol","store":false,"input":[{"role":"user","content":[{"type":"input_text","text":"Hi"}]}],"stream":true,"max_output_tokens":128000}';

function receipt(overrides: Partial<Receipt> = {}): Receipt {
  return {
    id: "r1",
    provider: "openai",
    model: "gpt-6.2-sol",
    startedAt: NOW,
    finishedAt: NOW,
    request: { url: "https://api.openai.com/v1/responses", headers: {}, body: BODY },
    response: { status: 200, stopReason: "completed" },
    usage: {
      inputTokens: 19_300,
      cacheReadTokens: 14_000,
      cacheWriteTokens: 2_100,
      outputTokens: 900,
      webSearchRequests: 1,
    },
    ...overrides,
  };
}

function lineRows(container: HTMLElement): Array<[string, string, string]> {
  return [...container.querySelectorAll<HTMLElement>(".t-slip .t-line")].map((line) => [
    line.querySelector(".k")?.firstChild?.textContent?.trim() ?? "",
    line.querySelector(".k small")?.textContent ?? "",
    line.querySelector(".v")?.textContent ?? "",
  ]);
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
});

describe("stage 93: the OpenAI receipt", () => {
  it("shows the preview's Input, Cache read, Cache write, Output and Web search lines and total", () => {
    const { container } = render(<ReceiptPanel receipt={receipt()} />);
    const modelLine = container.querySelector(".t-model-line");
    expect(modelLine?.querySelector('[data-maker-icon="openai"]')).toBeTruthy();
    const rows = lineRows(container);
    const cost = Object.fromEntries(rows.map(([label, small, value]) => [label, [small, value]]));
    expect(cost.Input).toEqual(["3,200 tok × $2.00", "0.64¢"]);
    expect(cost["Cache read"]).toEqual(["14,000 tok × $0.10", "0.14¢"]);
    expect(cost["Cache write"]).toEqual(["2,100 tok × $2.50", "0.53¢"]);
    expect(cost.Output).toEqual(["900 tok × $10.00", "0.9¢"]);
    expect(cost["Web search"]).toEqual(["1 × $0.01", "1.00¢"]);
    expect(screen.getByTestId("cost-amount").textContent).toBe("3.21¢");
    expect(container.querySelector(".t-slip-foot")?.textContent).toBe(
      "List prices as of 2026-12-23.",
    );
    expect(screen.getByTestId("usage-input").textContent).toBe("3,200");
    const search = screen.getByTestId("web-search-cost");
    expect(within(search).getByText("1 × $0.01")).toBeTruthy();
    expect(within(search).getByText("1.00¢")).toBeTruthy();
  });

  it("shows the long prompt footer and doubled rates", () => {
    const { container } = render(
      <ReceiptPanel
        receipt={receipt({
          usage: {
            inputTokens: 310_000,
            cacheReadTokens: 300_000,
            cacheWriteTokens: 4_000,
            outputTokens: 1_200,
          },
        })}
      />,
    );
    const rows = lineRows(container);
    const cost = Object.fromEntries(rows.map(([label, small, value]) => [label, [small, value]]));
    expect(cost.Input).toEqual(["6,000 tok × $4.00", "2.40¢"]);
    expect(cost["Cache read"]).toEqual(["300,000 tok × $0.20", "6.00¢"]);
    expect(cost["Cache write"]).toEqual(["4,000 tok × $5.00", "2.00¢"]);
    expect(cost.Output).toEqual(["1,200 tok × $15.00", "1.80¢"]);
    expect(screen.getByTestId("cost-amount").textContent).toBe("12.20¢");
    expect(container.querySelector(".t-slip-foot")?.textContent).toBe(
      "List prices as of 2026-12-23, long prompt rate",
    );
    expect(container.textContent).toContain(
      "OpenAI charges more for the whole call when a prompt passes 272,000 tokens.",
    );
  });

  it("prices several calls call by call and drops × rate when their rates differed", () => {
    const call = (usage: ReceiptCall["usage"], index: number): ReceiptCall => ({
      request: { url: "https://api.openai.com/v1/responses", headers: {}, body: BODY },
      response: { status: 200 },
      usage,
      startedAt: NOW,
      finishedAt: NOW,
      cost: { actualCents: index === 0 ? 20.1 : 120.15, priceFileDate: "2026-12-23" },
    });
    const { container } = render(
      <ReceiptPanel
        receipt={receipt({
          usage: { inputTokens: 400_000, outputTokens: 200 },
          calls: [
            call({ inputTokens: 100_000, outputTokens: 100 }, 0),
            call({ inputTokens: 300_000, outputTokens: 100 }, 1),
          ],
        })}
      />,
    );
    const rows = lineRows(container);
    const input = rows.find(([label]) => label === "Input");
    expect(input?.[1]).toBe("400,000 tok");
    expect(input?.[1]).not.toContain("×");
    const output = rows.find(([label]) => label === "Output");
    expect(output?.[1]).toBe("200 tok");
    expect(output?.[1]).not.toContain("×");
    expect(screen.getByTestId("cost-amount").textContent).toBe("140.25¢");
    expect(container.querySelector(".t-slip-foot")?.textContent).toBe(
      "List prices as of 2026-12-23, long prompt rate for some calls",
    );
  });

  it("says the cache expired after 30 minutes for OpenAI", () => {
    const cachedReceipt = receipt({
      cache: {
        promptTokens: 10_000,
        cachedTokens: 0,
        readAgainTokens: 10_000,
        state: "explained",
        causes: ["expired"],
        gapMinutes: 31,
        extraCents: 2.4,
      },
    });
    const { container } = render(<ReceiptPanel receipt={cachedReceipt} />);
    const cacheRows = Object.fromEntries(
      [...container.querySelectorAll<HTMLElement>('[data-testid="receipt-cache-row"]')].map(
        (row) => [row.querySelector(".k")?.textContent ?? "", row.querySelector(".v")?.textContent ?? ""],
      ),
    );
    expect(cacheRows["Cache expired"]).toBe("after 30 minutes");
    cleanup();
    render(
      <CacheReadout receipt={cachedReceipt} onShowReceipt={() => {}} />,
    );
    fireEvent.click(screen.getByRole("button", { name: /cache/i }));
    expect(screen.getByText(/OpenAI keeps a chat ready for 30 minutes\./)).toBeTruthy();
  });
});
