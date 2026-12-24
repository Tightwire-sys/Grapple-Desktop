// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import CacheReadout from "./CacheReadout";
import ReceiptPanel from "./ReceiptPanel";
import { formatCents } from "../core/cost";
import type { Receipt, ReceiptCache } from "../core/types";

const NOW = "2026-12-01T10:00:00.000Z";
const writeText = vi.fn();

const ICON = {
  tools: "M6 1.8v3M10 1.8v3M4 4.8h8v2.4a4 4 0 0 1-8 0zM8 11.2v3",
  model: "M2.5 5.5h10M10 3l2.5 2.5L10 8M13.5 10.5h-10M6 8l-2.5 2.5L6 13",
  time: "M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2M8 4.8V8l2.2 1.6",
  miss: "M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2M6.4 6.4a1.6 1.6 0 1 1 2.4 1.4c-.5.3-.8.6-.8 1.1M8 11.2v.01",
  doc: "M4 2h5l3 3v9H4zM6.3 7.5h3.4M6.3 10.3h3.4",
  memory: "M4.5 2h7v12L8 11.2 4.5 14z",
  skill: "M8 2l1.6 4.4L14 8l-4.4 1.6L8 14l-1.6-4.4L2 8l4.4-1.6z",
  edit: "M3 13l.7-2.8L10.8 3 13 5.2l-7.2 7.1z",
  effort: "M2.6 11.5a6 6 0 1 1 10.8 0M8 9.5l2.6-3",
  route: "M3.5 13V9.5A2.5 2.5 0 0 1 6 7h4a2.5 2.5 0 0 0 2.5-2.5V3M10.5 5l2-2 2 2",
};

function cache(overrides: Partial<ReceiptCache> = {}): ReceiptCache {
  return {
    promptTokens: 44_870,
    cachedTokens: 42_180,
    readAgainTokens: 0,
    state: "ok",
    causes: [],
    ...overrides,
  };
}

function receipt(overrides: Partial<Receipt> = {}): Receipt {
  return {
    id: "receipt-1",
    provider: "anthropic",
    model: "claude-sonnet-5-5",
    startedAt: NOW,
    finishedAt: "2026-12-01T10:00:02.000Z",
    request: {
      url: "https://api.anthropic.com/v1/messages",
      headers: { "content-type": "application/json", "anthropic-version": "2026-10-21" },
      body: "{}",
    },
    response: { status: 200, requestId: "req_TEST", stopReason: "end_turn" },
    usage: {
      inputTokens: 2_690,
      cacheReadTokens: 42_180,
      outputTokens: 100,
    },
    cost: { actualCents: 0.32, priceFileDate: "2026-12-01" },
    cache: cache(),
    ...overrides,
  };
}

function renderReadout(
  value: Receipt,
  options: { resetKey?: string; onShowReceipt?: () => void } = {},
) {
  const onShowReceipt = options.onShowReceipt ?? vi.fn();
  const view = render(
    <CacheReadout
      receipt={value}
      resetKey={options.resetKey ?? `${value.id}:main`}
      onShowReceipt={onShowReceipt}
    />,
  );
  return { ...view, onShowReceipt };
}

function button(): HTMLButtonElement {
  return document.querySelector(".rd-cache") as HTMLButtonElement;
}

function card(): HTMLElement | null {
  return document.querySelector(".rd-cache-card");
}

function iconPath(element: Element | null | undefined): string | null {
  return element?.querySelector("path")?.getAttribute("d") ?? null;
}

function slipRows(container: HTMLElement): Array<[string, string]> {
  return [...container.querySelectorAll<HTMLElement>(".t-slip .t-line")].map((line) => [
    line.querySelector(".k")?.textContent?.trim() ?? "",
    line.querySelector(".v")?.textContent?.trim() ?? "",
  ]);
}

beforeEach(() => {
  window.localStorage.clear();
  writeText.mockReset();
  writeText.mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
});

afterEach(() => {
  cleanup();
  writeText.mockReset();
  Reflect.deleteProperty(navigator, "clipboard");
  vi.clearAllMocks();
});

describe("stage 89: the cache readout button and its rows", () => {
  it("shows the ok row in green with a filled ring", () => {
    renderReadout(receipt());
    const el = button();
    expect(el.getAttribute("aria-expanded")).toBe("false");
    expect(el.dataset.tone).toBeUndefined();
    expect(el.textContent).toBe("94% cached");
    expect(el.querySelector(".rd-cache-ring")).toBeTruthy();
    expect(el.querySelector(".rd-cache-ring")?.getAttribute("data-empty")).toBeNull();
    expect(el.getAttribute("aria-label")).toContain("94% cached");
    expect(el.querySelector(".rd-cache-ico")).toBeNull();
    expect(el.querySelector(".rd-cache-cost")).toBeNull();
  });

  it("shows explained with some cached in yellow with the ring and cost", () => {
    renderReadout(
      receipt({
        cache: cache({
          promptTokens: 42_000,
          cachedTokens: 16_020,
          readAgainTokens: 26_000,
          state: "explained",
          causes: ["history"],
          extraCents: 6.3,
        }),
      }),
    );
    const el = button();
    expect(el.dataset.tone).toBe("warn");
    expect(el.textContent).toBe(`38% cached≈${formatCents(6.3)}`);
    expect(el.querySelector(".rd-cache-ring")).toBeTruthy();
    expect(el.querySelector(".rd-cache-ico")).toBeNull();
    expect(el.getAttribute("aria-label")).toContain("An earlier message changed");
  });

  it("shows explained with nothing cached in yellow with the first cause's icon and words", () => {
    renderReadout(
      receipt({
        cache: cache({
          promptTokens: 42_180,
          cachedTokens: 0,
          readAgainTokens: 42_180,
          state: "explained",
          causes: ["about"],
          extraCents: 10.1,
        }),
      }),
    );
    const el = button();
    expect(el.dataset.tone).toBe("warn");
    expect(el.textContent).toBe(`Folder instructions changed≈${formatCents(10.1)}`);
    expect(iconPath(el)).toBe(ICON.doc);
    expect(el.querySelector(".rd-cache-ring")).toBeNull();
    expect(el.getAttribute("aria-label")).toContain("Folder instructions changed");
  });

  it("shows unexplained with some cached in red with the ring and cost", () => {
    renderReadout(
      receipt({
        cache: cache({
          promptTokens: 42_000,
          cachedTokens: 16_020,
          readAgainTokens: 26_000,
          state: "unexplained",
          causes: [],
          extraCents: 6.3,
        }),
      }),
    );
    const el = button();
    expect(el.dataset.tone).toBe("miss");
    expect(el.textContent).toBe(`38% cached≈${formatCents(6.3)}`);
    expect(el.querySelector(".rd-cache-ring")).toBeTruthy();
    expect(el.getAttribute("aria-label")).toContain("missed");
  });

  it("shows unexplained with nothing cached in red with the question mark", () => {
    renderReadout(
      receipt({
        cache: cache({
          promptTokens: 42_180,
          cachedTokens: 0,
          readAgainTokens: 42_180,
          state: "unexplained",
          causes: [],
          extraCents: 10.1,
        }),
      }),
    );
    const el = button();
    expect(el.dataset.tone).toBe("miss");
    expect(el.textContent).toBe(`Cache missed≈${formatCents(10.1)}`);
    expect(iconPath(el)).toBe(ICON.miss);
    expect(el.querySelector(".rd-cache-ring")).toBeNull();
    expect(el.getAttribute("aria-label")).toContain("Cache missed");
  });
});

describe("stage 89: the cache card's causes", () => {
  const causes: Array<{
    cause: ReceiptCache["causes"][number];
    heading: string;
    text: string;
    icon: string;
    provider?: Receipt["provider"];
  }> = [
    {
      cause: "model",
      heading: "Model switched",
      text: "Each model keeps its own cache, so this one read the whole chat for the first time.",
      icon: ICON.model,
    },
    {
      cause: "mcp",
      heading: "MCP tools changed",
      text: "The tools come first in every prompt, so the model read the whole chat again.",
      icon: ICON.tools,
    },
    {
      cause: "tools",
      heading: "Tools changed",
      text: "The tools come first in every prompt, so the model read the whole chat again.",
      icon: ICON.tools,
    },
    {
      cause: "memory",
      heading: "Memory changed",
      text: "It comes before the chat, so the model read the whole chat again.",
      icon: ICON.memory,
    },
    {
      cause: "about",
      heading: "Folder instructions changed",
      text: "They come before the chat, so the model read the whole chat again.",
      icon: ICON.doc,
    },
    {
      cause: "skills",
      heading: "Skills changed",
      text: "They come before the chat, so the model read the whole chat again.",
      icon: ICON.skill,
    },
    {
      cause: "system",
      heading: "Grapple's instructions changed",
      text: "They come before the chat, so the model read the whole chat again.",
      icon: ICON.doc,
    },
    {
      cause: "effort",
      heading: "Effort changed",
      text: "Changing the effort starts a new cache.",
      icon: ICON.effort,
    },
    {
      cause: "history",
      heading: "An earlier message changed",
      text: "The model reused everything before that message and read the rest again.",
      icon: ICON.edit,
    },
    {
      cause: "route",
      heading: "Another provider answered",
      text: "OpenRouter used a different provider, which didn't have this chat ready.",
      icon: ICON.route,
    },
  ];

  for (const item of causes) {
    it(`shows ${item.cause}'s heading, text and icon`, () => {
      renderReadout(
        receipt({
          cache: cache({
            promptTokens: 42_180,
            cachedTokens: 0,
            readAgainTokens: 42_180,
            state: "explained",
            causes: [item.cause],
            extraCents: 10.1,
          }),
        }),
      );
      expect(iconPath(button())).toBe(item.icon);
      fireEvent.click(button());
      const box = card();
      expect(box).toBeTruthy();
      expect(box?.querySelector("b")?.textContent).toBe(item.heading);
      expect(box?.querySelector(".rd-cache-top p")?.textContent).toBe(item.text);
      expect(box?.dataset.tone).toBe("warn");
      const labels = [...(box?.querySelectorAll("dt") ?? [])].map((dt) => dt.textContent);
      expect(labels).toEqual(["Read again", "Extra cost, estimated"]);
      expect([...(box?.querySelectorAll("dd") ?? [])].map((dd) => dd.textContent)).toEqual([
        "42,180 tok",
        `≈${formatCents(10.1)}`,
      ]);
    });
  }

  it("shows the Claude expired card with the minutes and time icon", () => {
    renderReadout(
      receipt({
        provider: "anthropic",
        cache: cache({
          promptTokens: 42_180,
          cachedTokens: 0,
          readAgainTokens: 42_180,
          state: "explained",
          causes: ["expired"],
          extraCents: 10.1,
          gapMinutes: 22,
        }),
      }),
    );
    expect(iconPath(button())).toBe(ICON.time);
    fireEvent.click(button());
    const box = card();
    expect(box?.querySelector("b")?.textContent).toBe("The cache expired");
    expect(box?.querySelector(".rd-cache-top p")?.textContent).toBe(
      "Claude keeps a chat ready for 5 minutes. Your last message was 22 minutes ago.",
    );
  });

  it("shows the other providers' probable expired card", () => {
    renderReadout(
      receipt({
        provider: "openrouter",
        model: "deepseek/deepseek-v4",
        cache: cache({
          promptTokens: 42_180,
          cachedTokens: 0,
          readAgainTokens: 42_180,
          state: "explained",
          causes: ["expired"],
          extraCents: 10.1,
          gapMinutes: 22,
        }),
      }),
    );
    fireEvent.click(button());
    const box = card();
    expect(box?.querySelector("b")?.textContent).toBe("The cache probably expired");
    expect(box?.querySelector(".rd-cache-top p")?.textContent).toBe(
      "This provider doesn't promise how long it keeps a chat ready. Your last message was 22 minutes ago.",
    );
  });

  it("says when expiry was between two calls of this reply", () => {
    renderReadout(
      receipt({
        cache: cache({
          promptTokens: 22_000,
          cachedTokens: 0,
          readAgainTokens: 22_000,
          state: "explained",
          causes: ["expired"],
          extraCents: 5,
          gapMinutes: 22,
        }),
        calls: [
          {
            request: { url: "", headers: {}, body: "{}" },
            response: { status: 200 },
            usage: { inputTokens: 10_000, cacheReadTokens: 0, outputTokens: 5 },
            startedAt: "2026-12-07T10:00:00.000Z",
            finishedAt: "2026-12-07T10:00:05.000Z",
          },
          {
            request: { url: "", headers: {}, body: "{}" },
            response: { status: 200 },
            usage: { inputTokens: 12_000, cacheReadTokens: 0, outputTokens: 5 },
            startedAt: "2026-12-07T10:22:00.000Z",
            finishedAt: "2026-12-07T10:22:05.000Z",
          },
        ],
      }),
    );
    fireEvent.click(button());
    expect(card()?.querySelector(".rd-cache-top p")?.textContent).toBe(
      "Claude keeps a chat ready for 5 minutes. 22 minutes passed between two calls in this reply.",
    );
  });

  it("shows unexplained card, the ok card, multiple causes and the ok rows", () => {
    const view = renderReadout(
      receipt({
        cache: cache({
          promptTokens: 42_180,
          cachedTokens: 0,
          readAgainTokens: 42_180,
          state: "unexplained",
          causes: [],
          extraCents: 10.1,
        }),
      }),
    );
    expect(iconPath(button())).toBe(ICON.miss);
    fireEvent.click(button());
    expect(card()?.querySelector("b")?.textContent).toBe("The provider missed its cache");
    expect(card()?.querySelector(".rd-cache-top p")?.textContent).toBe(
      "Nothing earlier in the prompt changed, and the cache should still have been there.",
    );
    view.unmount();

    const okView = renderReadout(receipt());
    fireEvent.click(button());
    const okCard = card();
    expect(okCard?.querySelector(".rd-cache-dial span")?.textContent).toBe("94%");
    expect(okCard?.querySelector(".rd-cache-dial .rd-cache-ring")).toBeTruthy();
    expect(okCard?.querySelector("b")?.textContent).toBe("94% of this prompt was cached");
    expect(okCard?.querySelector(".rd-cache-top p")?.textContent).toBe(
      "The model reused what it read last time.",
    );
    expect([...(okCard?.querySelectorAll("dt") ?? [])].map((dt) => dt.textContent)).toEqual([
      "Cached",
      "New",
    ]);
    expect([...(okCard?.querySelectorAll("dd") ?? [])].map((dd) => dd.textContent)).toEqual([
      "42,180 tok",
      "2,690 tok",
    ]);
    expect(okCard?.querySelector(".rd-cache-card > p")).toBeNull();
    okView.unmount();

    const partialView = renderReadout(
      receipt({
        cache: cache({
          promptTokens: 42_000,
          cachedTokens: 16_020,
          readAgainTokens: 26_000,
          state: "explained",
          causes: ["memory", "skills"],
          extraCents: 6.3,
        }),
      }),
    );
    fireEvent.click(button());
    const partial = card();
    expect(partial?.querySelector("b")?.textContent).toBe("Memory changed");
    expect(partial?.textContent).toContain("Also changed: skills.");
    expect([...(partial?.querySelectorAll("dt") ?? [])].map((dt) => dt.textContent)).toEqual([
      "Cached",
      "Read again",
      "Extra cost, estimated",
    ]);
    expect([...(partial?.querySelectorAll("dd") ?? [])].map((dd) => dd.textContent)).toEqual([
      "16,020 tok",
      "26,000 tok",
      `≈${formatCents(6.3)}`,
    ]);
    expect(partial?.textContent).toContain(
      "Compared with a cache hit. The receipt has what you were charged.",
    );
    partialView.unmount();
  });
});

describe("stage 89: closing the card", () => {
  it("closes on Escape and puts focus back on the button", () => {
    renderReadout(receipt());
    const el = button();
    fireEvent.click(el);
    expect(el.getAttribute("aria-expanded")).toBe("true");
    expect(card()).toBeTruthy();
    el.focus();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(card()).toBeNull();
    expect(el.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(el);
  });

  it("closes on a click outside but not inside the card", () => {
    renderReadout(receipt());
    const el = button();
    fireEvent.click(el);
    fireEvent.pointerDown(card()!);
    expect(card()).toBeTruthy();
    fireEvent.pointerDown(document.body);
    expect(card()).toBeNull();
  });

  it("Show receipt calls the door and closes the card", () => {
    const onShowReceipt = vi.fn();
    renderReadout(receipt(), { onShowReceipt });
    fireEvent.click(button());
    const show = screen.getByRole("button", { name: "Show receipt" });
    fireEvent.click(show);
    expect(onShowReceipt).toHaveBeenCalledTimes(1);
    expect(card()).toBeNull();
  });

  it("closes when another chat or thread opens", () => {
    const view = renderReadout(receipt(), { resetKey: "c1:main" });
    fireEvent.click(button());
    expect(card()).toBeTruthy();
    view.rerender(
      <CacheReadout receipt={receipt()} resetKey="c2:main" onShowReceipt={() => {}} />,
    );
    expect(card()).toBeNull();
  });
});

describe("stage 89: the receipt's cache rows", () => {
  it("shows the cached percentage and New when ok, and replaces Prefix", () => {
    const { container } = render(
      <ReceiptPanel receipt={receipt()} prefixReasons={["tools changed"]} />,
    );
    const rows = slipRows(container);
    expect(rows).toContainEqual(["Cached", "94%, 42,180"]);
    expect(rows).toContainEqual(["New", "2,690"]);
    expect(rows.some(([label]) => label === "Prefix")).toBe(false);
    expect(rows.some(([label]) => label === "Read again")).toBe(false);
  });

  it("shows 0%, rebuilt causes, Read again and estimated extra on a miss", () => {
    const value = receipt({
      usage: { inputTokens: 0, cacheReadTokens: 0, outputTokens: 100 },
      cache: cache({
        promptTokens: 42_180,
        cachedTokens: 0,
        readAgainTokens: 42_180,
        state: "explained",
        causes: ["memory", "skills"],
        extraCents: 10.1,
      }),
      cost: { actualCents: 0.32, priceFileDate: "2026-12-01" },
    });
    const { container } = render(<ReceiptPanel receipt={value} prefixReasons={["skills changed"]} />);
    const rows = slipRows(container);
    expect(rows).toContainEqual(["Cached", "0%"]);
    expect(rows).toContainEqual(["Cache rebuilt", "memory, skills"]);
    expect(rows).toContainEqual(["Read again", "42,180"]);
    expect(rows).toContainEqual(["Extra, estimated", `≈${formatCents(10.1)}`]);
    expect(rows.some(([label]) => label === "Prefix")).toBe(false);
    // The extra cost is already in the charge and is never added to the total.
    expect(screen.getByTestId("cost-amount").textContent).toBe(formatCents(0.1));
  });

  it("shows partial cached, expired for Claude and others, and unexplained", () => {
    const partial = receipt({
      cache: cache({
        promptTokens: 42_000,
        cachedTokens: 16_020,
        readAgainTokens: 26_000,
        state: "explained",
        causes: ["history"],
        extraCents: 6.3,
      }),
    });
    const first = render(<ReceiptPanel receipt={partial} />);
    let rows = slipRows(first.container);
    expect(rows).toContainEqual(["Cached", "38%, 16,020"]);
    expect(rows).toContainEqual(["Cache rebuilt", "an earlier message"]);
    expect(rows).toContainEqual(["Read again", "26,000"]);
    expect(rows).toContainEqual(["Extra, estimated", `≈${formatCents(6.3)}`]);
    first.unmount();

    const claudeExpired = receipt({
      cache: cache({
        promptTokens: 42_180,
        cachedTokens: 0,
        readAgainTokens: 42_180,
        state: "explained",
        causes: ["expired"],
        extraCents: 10.1,
        gapMinutes: 22,
      }),
    });
    const second = render(<ReceiptPanel receipt={claudeExpired} />);
    rows = slipRows(second.container);
    expect(rows).toContainEqual(["Cache expired", "after 5 minutes"]);
    second.unmount();

    const otherExpired = receipt({
      provider: "openrouter",
      model: "deepseek/deepseek-v4",
      cache: claudeExpired.cache,
      cost: { actualCents: 0.32, priceFileDate: "openrouter" },
    });
    const third = render(<ReceiptPanel receipt={otherExpired} />);
    rows = slipRows(third.container);
    expect(rows).toContainEqual(["Cache expired", "probably"]);
    third.unmount();

    const unexplained = receipt({
      cache: cache({
        promptTokens: 42_180,
        cachedTokens: 0,
        readAgainTokens: 42_180,
        state: "unexplained",
        causes: [],
        extraCents: 10.1,
      }),
    });
    const fourth = render(<ReceiptPanel receipt={unexplained} />);
    rows = slipRows(fourth.container);
    expect(rows).toContainEqual(["Cache missed", "cause unknown"]);
  });

  it("leaves a receipt from before this stage the same as today", () => {
    const old = receipt({ cache: undefined });
    const { container } = render(
      <ReceiptPanel receipt={old} prefixReasons={["tools changed"]} />,
    );
    const rows = slipRows(container);
    expect(rows).toContainEqual(["Prefix", "tools changed"]);
    expect(rows.some(([label]) => label === "New")).toBe(false);
    expect(rows.some(([label]) => label === "Read again")).toBe(false);
  });
});
