import { describe, expect, it } from "vitest";
import {
  ageLabel,
  chatFacts,
  costTotalTitle,
  costTotals,
  formatCostTotal,
  formatTokens,
  messageTime,
  todayCents,
} from "./library-view";
import type { ChatFile } from "./chat-file";
import type { Message, Receipt } from "./types";

const NOW = new Date(2026, 11, 2, 12, 0, 0).getTime();

function at(daysAgo: number, extraMs = 0): number {
  return NOW - daysAgo * 24 * 60 * 60 * 1000 + extraMs;
}

function message(id: string, role: "user" | "assistant", receiptId?: string): Message {
  return {
    id,
    role,
    text: "x",
    createdAt: "2026-12-02T10:00:00.000Z",
    ...(receiptId === undefined ? {} : { receiptId }),
  };
}

function receipt(id: string, actualCents?: number): Receipt {
  return {
    id,
    provider: "openrouter",
    model: "test/model",
    startedAt: "2026-12-02T10:00:00.000Z",
    request: { url: "", headers: {}, body: "" },
    response: {},
    ...(actualCents === undefined ? {} : { cost: { actualCents, priceFileDate: "2026-12-01" } }),
  };
}

describe("ages in the tree", () => {
  it("says now under a minute", () => {
    expect(ageLabel(NOW - 30_000, NOW)).toBe("now");
  });

  it("says Nm and Nh under a day, then Nd under a week", () => {
    expect(ageLabel(NOW - 2 * 60_000, NOW)).toBe("2m");
    expect(ageLabel(NOW - 60 * 60_000, NOW)).toBe("1h");
    expect(ageLabel(NOW - 6 * 60 * 60_000, NOW)).toBe("6h");
    expect(ageLabel(at(1), NOW)).toBe("1d");
    expect(ageLabel(at(2), NOW)).toBe("2d");
    expect(ageLabel(at(5), NOW)).toBe("5d");
  });

  it("says Mon D past a week", () => {
    expect(ageLabel(at(10), NOW)).toBe("Nov 22");
  });
});

describe("free replies count as zero", () => {
  const demoReceipt = (id: string): Receipt => ({
    id,
    provider: "demo",
    model: "grapple-demo",
    startedAt: "2026-12-02T10:00:00.000Z",
    request: { url: "demo://grapple/v1/messages", headers: {}, body: "{}" },
    response: {},
    usage: { inputTokens: 8, outputTokens: 45 },
  });
  const freeRouterReceipt = (id: string): Receipt => ({
    ...receipt(id, 0),
    model: "acme/model:free",
  });
  const localOllamaReceipt = (id: string): Receipt => ({
    ...receipt(id),
    provider: "ollama",
    model: "llama3:8b",
    usage: { inputTokens: 10, outputTokens: 5 },
  });
  const paidReceipt = (id: string, cents: number): Receipt => receipt(id, cents);

  it("a demo reply adds 0, then a paid reply adds its cost", () => {
    const messages = [
      message("u-1", "user"),
      message("a-1", "assistant", "r-demo"),
      message("u-2", "user"),
      message("a-2", "assistant", "r-paid"),
    ];
    const receipts = {
      "r-demo": demoReceipt("r-demo"),
      "r-paid": paidReceipt("r-paid", 0.42),
    };
    expect(costTotals(messages, receipts)).toEqual({ knownCents: 0.42, unknownCount: 0 });
    expect(chatFacts(chat(messages, receipts)).cents).toBe(0.42);
  });

  it("a local Ollama reply adds 0", () => {
    const messages = [message("a-1", "assistant", "r-local")];
    const receipts = { "r-local": localOllamaReceipt("r-local") };
    expect(costTotals(messages, receipts)).toEqual({ knownCents: 0, unknownCount: 0 });
  });

  it("an OpenRouter :free reply with a cost of 0 adds 0", () => {
    const messages = [message("a-1", "assistant", "r-free")];
    const receipts = { "r-free": freeRouterReceipt("r-free") };
    expect(costTotals(messages, receipts)).toEqual({ knownCents: 0, unknownCount: 0 });
  });

  it("today counts free replies as zero and an unknown reply as unknown", () => {
    const midnight = new Date(2026, 11, 2, 0, 0, 0).getTime();
    const after = new Date(2026, 11, 2, 0, 1, 0).toISOString();
    const timed = (id: string, role: "user" | "assistant", receiptId?: string): Message => ({
      id,
      role,
      text: "x",
      createdAt: after,
      ...(receiptId === undefined ? {} : { receiptId }),
    });
    const free = chat([timed("a-1", "assistant", "r-demo")], { "r-demo": demoReceipt("r-demo") });
    expect(todayCents(free, midnight)).toBe(0);
    const unknown = chat([timed("a-2", "assistant", "r-unknown")], {
      "r-unknown": receipt("r-unknown"),
    });
    expect(todayCents(unknown, midnight)).toBeNull();
  });

  it("an unknown reply still makes the total unknown", () => {
    const messages = [message("a-1", "assistant", "r-demo"), message("a-2", "assistant", "r-unknown")];
    const receipts = { "r-demo": demoReceipt("r-demo"), "r-unknown": receipt("r-unknown") };
    expect(costTotals(messages, receipts).unknownCount).toBe(1);
    expect(chatFacts(chat(messages, receipts)).cents).toBeNull();
  });
});

describe("known and unknown totals", () => {
  const demo: Receipt = {
    id: "r-demo",
    provider: "demo",
    model: "grapple-demo",
    startedAt: "2026-12-02T10:00:00.000Z",
    request: { url: "demo://grapple/v1/messages", headers: {}, body: "{}" },
    response: {},
  };

  it("gives the known part plus ? when one reply is unknown", () => {
    const messages = [
      message("a-1", "assistant", "r-known"),
      message("a-2", "assistant", "r-unknown"),
    ];
    const receipts = {
      "r-known": receipt("r-known", 0.0034),
      "r-unknown": receipt("r-unknown"),
    };
    const total = costTotals(messages, receipts);
    expect(total).toEqual({ knownCents: 0.0034, unknownCount: 1 });
    expect(formatCostTotal(total)).toBe("0.0034¢ + ?");
  });

  it("gives ? when every reply is unknown", () => {
    const total = costTotals([message("a-1", "assistant", "r-unknown")], {
      "r-unknown": receipt("r-unknown"),
    });
    expect(total).toEqual({ knownCents: 0, unknownCount: 1 });
    expect(formatCostTotal(total)).toBe("?");
  });

  it("gives 0¢ when every reply is free", () => {
    const total = costTotals([message("a-1", "assistant", "r-demo")], { "r-demo": demo });
    expect(total).toEqual({ knownCents: 0, unknownCount: 0 });
    expect(formatCostTotal(total)).toBe("0¢");
  });

  it("names an unknown Ollama Cloud model in the title", () => {
    const ollamaCloud: Receipt = {
      id: "r-cloud",
      provider: "ollama-cloud",
      model: "mystery:7b",
      startedAt: "2026-12-02T10:00:00.000Z",
      request: { url: "", headers: {}, body: "" },
      response: {},
    };
    const messages = [message("a-1", "assistant", "r-cloud")];
    const receipts = { "r-cloud": ollamaCloud };
    expect(costTotalTitle(messages, receipts)).toBe(
      "1 reply has no known cost (Ollama Cloud mystery:7b isn't on the price list)",
    );
  });

  it("filters the helper's totals to today when given midnight", () => {
    const midnight = new Date(2026, 11, 2, 0, 0, 0).getTime();
    const before = new Date(2026, 11, 1, 23, 59, 0).toISOString();
    const after = new Date(2026, 11, 2, 0, 1, 0).toISOString();
    const messages: Message[] = [
      { id: "a-1", role: "assistant", text: "x", createdAt: before, receiptId: "r-1" },
      { id: "a-2", role: "assistant", text: "x", createdAt: after, receiptId: "r-2" },
    ];
    const receipts = { "r-1": receipt("r-1", 0.5), "r-2": receipt("r-2", 0.3) };
    expect(costTotals(messages, receipts, midnight)).toEqual({
      knownCents: 0.3,
      unknownCount: 0,
    });
  });
});

function chat(messages: Message[], receipts: Record<string, Receipt>): ChatFile {
  return {
    grapple: 2,
    id: "c",
    title: "Chat",
    createdAt: "2026-12-02T10:00:00.000Z",
    updatedAt: "2026-12-02T10:00:00.000Z",
    threads: [
      {
        id: "main",
        name: "main",
        head: messages[messages.length - 1]?.id ?? null,
        forkedFrom: null,
        model: { provider: "demo", id: "grapple-demo" },
        createdAt: "2026-12-02T10:00:00.000Z",
        updatedAt: "2026-12-02T10:00:00.000Z",
      },
    ],
    messages: messages.map((message, index) => ({
      ...message,
      parentId: index === 0 ? null : (messages[index - 1]?.id ?? null),
    })),
    receipts,
  };
}

function receiptWithUsage(
  id: string,
  inputTokens: number,
  outputTokens: number | undefined,
  actualCents: number | undefined,
): Receipt {
  return {
    ...receipt(id, actualCents),
    usage: {
      inputTokens,
      ...(outputTokens === undefined ? {} : { outputTokens }),
    },
  };
}

describe("chat facts for the file viewer", () => {
  it("sums a free chat to zero cents and its tokens", () => {
    const facts = chatFacts(
      chat(
        [message("u-1", "user"), message("a-1", "assistant", "r-1")],
        { "r-1": receiptWithUsage("r-1", 8, 45, 0) },
      ),
    );
    expect(facts).toEqual({ tokens: 53, cents: 0 });
  });

  it("sums a paid chat's tokens and cents across replies", () => {
    const facts = chatFacts(
      chat(
        [
          message("u-1", "user"),
          message("a-1", "assistant", "r-1"),
          message("a-2", "assistant", "r-2"),
        ],
        {
          "r-1": receiptWithUsage("r-1", 100, 50, 0.1),
          "r-2": receiptWithUsage("r-2", 200, 25, 0.3),
        },
      ),
    );
    expect(facts).toEqual({ tokens: 375, cents: 0.4 });
  });

  it("returns unknown tokens when a reply has no output count", () => {
    const facts = chatFacts(
      chat(
        [message("u-1", "user"), message("a-1", "assistant", "r-1")],
        { "r-1": receiptWithUsage("r-1", 100, undefined, 0.3) },
      ),
    );
    expect(facts).toEqual({ tokens: null, cents: 0.3 });
  });

  it("formats token counts in three bands", () => {
    expect(formatTokens(940)).toBe("940");
    expect(formatTokens(18_200)).toBe("18.2k");
    expect(formatTokens(1_200_000)).toBe("1.2M");
  });
});

describe("message times", () => {
  const local = (year: number, month: number, date: number, hours: number, minutes: number): number =>
    new Date(year, month, date, hours, minutes).getTime();

  it("shows a clock time for today", () => {
    expect(messageTime(local(2026, 11, 2, 10, 42), local(2026, 11, 2, 15, 0))).toBe("10:42");
  });

  it("adds the date for an earlier day", () => {
    expect(messageTime(local(2026, 11, 7, 10, 42), local(2026, 11, 9, 15, 0))).toBe(
      "Dec 7 10:42",
    );
  });
});

describe("today's cost", () => {
  function timed(id: string, role: "user" | "assistant", iso: string, receiptId?: string): Message {
    return {
      id,
      role,
      text: "x",
      createdAt: iso,
      ...(receiptId === undefined ? {} : { receiptId }),
    };
  }

  it("sums replies on both sides of local midnight, only counting today's", () => {
    const midnight = new Date(2026, 11, 2, 0, 0, 0).getTime();
    const before = new Date(2026, 11, 1, 23, 59, 0).toISOString();
    const after = new Date(2026, 11, 2, 0, 1, 0).toISOString();
    const file = chat(
      [
        timed("u-1", "user", before),
        timed("a-1", "assistant", before, "r-1"),
        timed("u-2", "user", after),
        timed("a-2", "assistant", after, "r-2"),
      ],
      { "r-1": receipt("r-1", 0.5), "r-2": receipt("r-2", 0.3) },
    );

    expect(todayCents(file, midnight)).toBe(0.3);
  });

  it("returns unknown when a reply since midnight has no known cost", () => {
    const midnight = new Date(2026, 11, 2, 0, 0, 0).getTime();
    const after = new Date(2026, 11, 2, 0, 1, 0).toISOString();
    const file = chat(
      [
        timed("u-1", "user", after),
        timed("a-1", "assistant", after, "r-1"),
        timed("u-2", "user", after),
        timed("a-2", "assistant", after, "r-2"),
      ],
      { "r-1": receipt("r-1", 0.3), "r-2": receipt("r-2") },
    );

    expect(todayCents(file, midnight)).toBeNull();
  });
});
