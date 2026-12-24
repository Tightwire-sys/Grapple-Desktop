import { describe, expect, it } from "vitest";
import { hideKeys } from "./export/keys";
import { EXPORT_DEFAULT_SWITCHES, buildExportData } from "./export";
import type { ExportSwitches } from "./export";
import { formatCents } from "./cost";
import type { ChatFile, ChatMessage } from "./chat-file";
import type { Receipt } from "./types";

const NOW = "2026-12-20T12:00:00.000Z";

function fakeSk(prefix = "ant"): string {
  return ["sk", prefix, "A".repeat(28)].join("-");
}

describe("stage 91: hiding keys in exports", () => {
  it("hides every key pattern in a sentence and returns how many it hid", () => {
    const keys = [
      fakeSk("ant"),
      fakeSk("or"),
      fakeSk("proj"),
      ["sk", "B".repeat(24)].join("-"),
      ["ghp", "C".repeat(36)].join("_"),
      ["gho", "C".repeat(36)].join("_"),
      ["ghs", "C".repeat(36)].join("_"),
      ["ghu", "C".repeat(36)].join("_"),
      ["ghr", "C".repeat(36)].join("_"),
      ["github", "pat", "D".repeat(30)].join("_"),
      ["xoxa", "1".repeat(30)].join("-"),
      ["xoxb", "1".repeat(30)].join("-"),
      ["xoxp", "1".repeat(30)].join("-"),
      ["xoxr", "1".repeat(30)].join("-"),
      ["xoxs", "1".repeat(30)].join("-"),
      ["AKIA", "ABCDEFGHIJKLMNOP"].join(""),
      ["ASIA", "ABCDEFGHIJKLMNOP"].join(""),
      ["AIza", "Sy".padEnd(35, "x")].join(""),
      ["Bea", "rer ", "e".repeat(24)].join(""),
    ];
    for (const key of keys) {
      const hidden = hideKeys(`Before ${key} after.`);
      expect(hidden.text, key).toBe("Before [key hidden] after.");
      expect(hidden.count, key).toBe(1);
    }
    const block = [
      "-----BEGIN RSA PRIVATE KEY-----",
      "MIIEowIBAAKCAQEAtest",
      "-----END RSA PRIVATE KEY-----",
    ].join("\n");
    const hiddenBlock = hideKeys(`Line one\n${block}\nLine two`);
    expect(hiddenBlock.text).toBe("Line one\n[key hidden]\nLine two");
    expect(hiddenBlock.count).toBe(1);
  });

  it("hides keys inside a code block, a title and a link", () => {
    const key = fakeSk();
    expect(hideKeys(`\`\`\`\nconst key = "${key}";\n\`\`\``).text).toBe(
      "```\nconst key = \"[key hidden]\";\n```",
    );
    expect(hideKeys(`Title: ${key}`).text).toBe("Title: [key hidden]");
    expect(hideKeys(`https://example.com/?token=${key}`).text).toBe(
      "https://example.com/?token=[key hidden]",
    );
  });

  it("leaves near misses alone", () => {
    for (const text of [
      "sk-learn",
      `task-force-${"a".repeat(40)}`,
      "a".repeat(40),
      "sk-ant-TEST-0000",
      "AKIA123",
      "xoxb-short",
    ]) {
      expect(hideKeys(text), text).toEqual({ text, count: 0 });
    }
  });

  it("handles a 200,000-character line by result", () => {
    const line = ")".repeat(200_000);
    expect(hideKeys(line)).toEqual({ text: line, count: 0 });
    const key = fakeSk();
    const withKey = `${line} ${key} ${line}`;
    const hidden = hideKeys(withKey);
    expect(hidden.count).toBe(1);
    expect(hidden.text).toBe(`${line} [key hidden] ${line}`);
    const open = `${"x".repeat(50)}-----BEGIN RSA PRIVATE KEY-----${"y".repeat(199_900)}`;
    expect(hideKeys(open)).toEqual({ text: open, count: 0 });
  });
});

function msg(
  id: string,
  parentId: string | null,
  role: "user" | "assistant",
  text: string,
  extra: Partial<ChatMessage> = {},
): ChatMessage {
  return { id, parentId, role, text, createdAt: NOW, ...extra };
}

function receipt(
  id: string,
  overrides: Partial<Receipt> = {},
): Receipt {
  return {
    id,
    provider: "anthropic",
    model: "claude-sonnet-5-5",
    startedAt: "2026-12-20T12:00:00.000Z",
    finishedAt: "2026-12-20T12:00:04.200Z",
    request: {
      url: "https://api.anthropic.com/v1/messages",
      headers: { "x-test": "header-secret" },
      body: '{"system":"system secret"}',
    },
    response: { status: 200, stopReason: "end_turn" },
    usage: { inputTokens: 4_212, outputTokens: 318 },
    ...overrides,
  };
}

function chatOf(
  messages: ChatMessage[],
  receipts: Record<string, Receipt>,
  extras: Partial<ChatFile> = {},
): ChatFile {
  const last = messages[messages.length - 1];
  return {
    grapple: 2,
    id: "c1",
    title: "Lisbon trip budget",
    createdAt: NOW,
    updatedAt: NOW,
    threads: [
      {
        id: "main",
        name: "main",
        head: last?.id ?? null,
        forkedFrom: null,
        model: { provider: "anthropic", id: "claude-sonnet-5-5" },
        createdAt: NOW,
        updatedAt: NOW,
      },
    ],
    messages,
    receipts,
    ...extras,
  };
}

function all(overrides: Partial<ExportSwitches> = {}): ExportSwitches {
  return { receipts: true, images: true, steps: true, ...overrides };
}

describe("stage 91: what goes in the export data", () => {
  it("builds the header line with counts, models, dates and total", () => {
    const messages = [
      msg("u1", null, "user", "One", { createdAt: "2026-12-20T12:00:00.000Z" }),
      msg("a1", "u1", "assistant", "A", { receiptId: "r1", createdAt: "2026-12-20T12:00:01.000Z" }),
      msg("u2", "a1", "user", "Two", { createdAt: "2026-12-21T12:00:00.000Z" }),
      msg("a2", "u2", "assistant", "B", { receiptId: "r2", createdAt: "2026-12-21T12:00:01.000Z" }),
      msg("u3", "a2", "user", "Three", { createdAt: "2026-12-22T12:00:00.000Z" }),
      msg("a3", "u3", "assistant", "C", { receiptId: "r3", createdAt: "2026-12-22T12:00:01.000Z" }),
    ];
    const receipts = {
      r1: receipt("r1", { usage: { inputTokens: 1_000, outputTokens: 100 } }),
      r2: receipt("r2", { usage: { inputTokens: 2_000, outputTokens: 100 } }),
      r3: receipt("r3", { usage: { inputTokens: 3_000, outputTokens: 100 } }),
    };
    const result = buildExportData({
      chat: chatOf(messages, receipts),
      switches: all(),
    });
    expect(result.data.header.sentence).toBe(
      "3 replies from Claude Sonnet 5.5, December 20 to 22, 2026.",
    );
    expect(result.data.header.totalText).toBe(formatCents(1.5));

    const oneDay = buildExportData({
      chat: chatOf(
        [
          msg("u1", null, "user", "One", { createdAt: "2026-12-20T12:00:00.000Z" }),
          msg("a1", "u1", "assistant", "A", {
            receiptId: "r1",
            createdAt: "2026-12-20T12:00:01.000Z",
          }),
        ],
        { r1: receipts.r1 },
      ),
      switches: all(),
    });
    expect(oneDay.data.header.sentence).toBe("1 reply from Claude Sonnet 5.5, December 20, 2026.");

    const twoModels = buildExportData({
      chat: chatOf(
        [
          msg("u1", null, "user", "One", { createdAt: "2026-12-20T12:00:00.000Z" }),
          msg("a1", "u1", "assistant", "A", { receiptId: "r1", createdAt: "2026-12-20T12:00:01.000Z" }),
          msg("u2", "a1", "user", "Two", { createdAt: "2026-12-21T12:00:00.000Z" }),
          msg("a2", "u2", "assistant", "B", { receiptId: "r2", createdAt: "2026-12-21T12:00:01.000Z" }),
        ],
        {
          r1: receipts.r1,
          r2: receipt("r2", { model: "claude-opus-5-5" }),
        },
      ),
      switches: all(),
    });
    expect(twoModels.data.header.modelText).toBe("Claude Sonnet 5.5 and Claude Opus 5.5");

    const four = buildExportData({
      chat: chatOf(
        ["claude-sonnet-5-5", "claude-opus-5-5", "claude-haiku-5-5", "claude-opus-5-6"].flatMap(
          (_model, index) => [
            msg(`u${index}`, index === 0 ? null : `a${index - 1}`, "user", `Q${index}`),
            msg(`a${index}`, `u${index}`, "assistant", `A${index}`, { receiptId: `r${index}` }),
          ],
        ),
        {
          r0: receipt("r0", { model: "claude-sonnet-5-5" }),
          r1: receipt("r1", { model: "claude-opus-5-5" }),
          r2: receipt("r2", { model: "claude-haiku-5-5" }),
          r3: receipt("r3", { model: "claude-opus-5-6" }),
        },
      ),
      switches: all(),
    });
    expect(four.data.header.modelText).toBe("4 models");
    expect(four.data.header.sentence.startsWith("4 replies from 4 models, ")).toBe(true);

    const unknown = buildExportData({
      chat: chatOf(
        [
          msg("u1", null, "user", "One"),
          msg("a1", "u1", "assistant", "A", { receiptId: "r1" }),
        ],
        { r1: receipt("r1", { model: "claude-unknown", usage: { inputTokens: 1 } }) },
      ),
      switches: all(),
    });
    expect(unknown.data.header.totalText).toBeUndefined();
    expect(unknown.data.header.sentence).not.toContain("in total");

    const receiptsOff = buildExportData({
      chat: chatOf(messages, receipts),
      switches: all({ receipts: false }),
    });
    expect(receiptsOff.data.header.totalText).toBeUndefined();
    expect(receiptsOff.data.entries.every((entry) => entry.kind !== "reply" || entry.receipt === undefined)).toBe(true);
  });

  it("applies the three switches", () => {
    const messages = [
      msg("u1", null, "user", "Hello", {
        images: [
          {
            sha256: "a".repeat(64),
            ext: "png",
            mediaType: "image/png",
            bytes: 10,
            name: "flat.png",
            width: 10,
            height: 10,
          },
          {
            sha256: "b".repeat(64),
            ext: "png",
            mediaType: "image/svg+xml",
            bytes: 10,
            name: "odd.svg",
            width: 10,
            height: 10,
          },
        ],
        files: [
          {
            sha256: "c".repeat(64),
            ext: "txt",
            name: "budget.csv",
            bytes: 10,
            kind: "text",
          },
        ],
      }),
      msg("a1", "u1", "assistant", "Done.", {
        receiptId: "r1",
        rounds: [
          {
            text: "",
            calls: [
              {
                id: "t1",
                name: "read_file",
                input: { path: "Thesis/budget.csv" },
                result: { content: "tool result secret", isError: false },
                state: "done",
              },
              {
                id: "t2",
                name: "fetch_page",
                input: { url: "https://example.com/a/b?x=1" },
                result: { content: "page secret", isError: false },
                state: "done",
              },
            ],
          },
        ],
      }),
    ];
    const receipts = { r1: receipt("r1") };
    const images = { ["a".repeat(64)]: { mediaType: "image/png", base64: "iVBORw0KGgo=" } };
    const withSteps = buildExportData({
      chat: chatOf(messages, receipts),
      switches: all(),
      images,
    });
    const user = withSteps.data.entries[0];
    expect(user?.kind).toBe("user");
    if (user?.kind === "user") {
      expect(user.attachments.map((item) => [item.kind, item.name])).toEqual([
        ["image", "flat.png"],
        ["image", "odd.svg"],
        ["file", "budget.csv"],
      ]);
      expect(user.attachments[0]?.dataUrl).toBe("data:image/png;base64,iVBORw0KGgo=");
      expect(user.attachments[1]?.dataUrl).toBeUndefined();
    }
    const reply = withSteps.data.entries[1];
    expect(reply?.kind).toBe("reply");
    if (reply?.kind === "reply") {
      expect(reply.steps).toEqual(["Read budget.csv", "Read example.com"]);
      expect(reply.receipt).toBeDefined();
      expect(JSON.stringify(withSteps.data)).not.toContain("tool result secret");
      expect(JSON.stringify(withSteps.data)).not.toContain("page secret");
    }
    const off = buildExportData({
      chat: chatOf(messages, receipts),
      switches: all({ receipts: false, images: false, steps: false }),
      images,
    });
    const offUser = off.data.entries[0];
    if (offUser?.kind === "user") {
      expect(offUser.attachments.every((item) => item.dataUrl === undefined)).toBe(true);
      expect(offUser.attachments.map((item) => item.name)).toEqual([
        "flat.png",
        "odd.svg",
        "budget.csv",
      ]);
    }
    const offReply = off.data.entries[1];
    if (offReply?.kind === "reply") {
      expect(offReply.steps).toEqual([]);
      expect(offReply.receipt).toBeUndefined();
    }
  });

  it("shows receipt rows with the panel's formatting and skips values that are unknown", () => {
    const messages = [
      msg("u1", null, "user", "Hi"),
      msg("a1", "u1", "assistant", "A", { receiptId: "r1" }),
      msg("u2", "a1", "user", "Hi again"),
      msg("a2", "u2", "assistant", "B", { receiptId: "r2" }),
    ];
    const receipts = {
      r1: receipt("r1", {
        usage: {
          inputTokens: 4_705,
          outputTokens: 164,
          cacheReadTokens: 4_208,
        },
        cache: {
          promptTokens: 4_705,
          cachedTokens: 4_208,
          readAgainTokens: 0,
          state: "ok",
          causes: [],
        },
      }),
      r2: receipt("r2", {
        usage: { inputTokens: 100 },
        finishedAt: undefined,
      }),
    };
    const result = buildExportData({
      chat: chatOf(messages, receipts),
      switches: all(),
    });
    const first = result.data.entries[1];
    if (first?.kind === "reply") {
      expect(first.receipt?.rows).toEqual([
        { label: "Model", value: "Claude Sonnet 5.5" },
        { label: "Tokens in", value: "4,705" },
        { label: "Cached", value: "89%, 4,208" },
        { label: "Tokens out", value: "164" },
        { label: "Time", value: "4.2 s" },
      ]);
      expect(first.receipt?.total).toBe(formatCents(1.14708));
    }
    const second = result.data.entries[3];
    if (second?.kind === "reply") {
      expect(second.receipt?.rows.map((row) => row.label)).toEqual([
        "Model",
        "Tokens in",
      ]);
      expect(second.receipt?.total).toBeUndefined();
    }
  });

  it("keeps only the viewed thread and versions, every message of a summarized chat, and skips empty replies", () => {
    const messages = [
      msg("u1", null, "user", "One"),
      msg("a1", "u1", "assistant", "First answer", {
        receiptId: "r1",
        reasoning: "reasoning-secret",
      }),
      msg("u2", "a1", "user", "Two"),
      msg("a2old", "u2", "assistant", "Old version secret", {
        receiptId: "r-old",
        versionOf: "a2",
      }),
      msg("a2", "u2", "assistant", "Viewed version", {
        receiptId: "r2",
        versionOf: "a2old",
        citations: [{ at: 14, source: 1 }],
        sources: [
          {
            url: "https://example.com/src",
            title: "Source title",
            citedText: "cited text secret",
          },
        ],
      }),
      msg("u3", "a2", "user", "Three"),
      msg("a3empty", "u3", "assistant", "", { receiptId: "r-empty" }),
      msg("u4", "a3empty", "user", "Four"),
      msg("a4", "u4", "assistant", "Stopped partial", {
        receiptId: "r-stop",
      }),
      msg("side-u", "a2", "user", "Other thread secret"),
      msg("side-a", "side-u", "assistant", "Other thread reply"),
    ];
    const receipts = {
      r1: receipt("r1"),
      "r-old": receipt("r-old"),
      r2: receipt("r2"),
      "r-empty": receipt("r-empty", { response: { status: 500, error: { kind: "x", message: "failed" } } }),
      "r-stop": receipt("r-stop", { response: { status: 200, stopReason: "cancelled" } }),
    };
    const chat = chatOf(messages, receipts, {
      summaries: [
        {
          id: "s1",
          upTo: "a1",
          text: "summary secret",
          model: { provider: "anthropic", id: "claude-sonnet-5-5" },
          receiptIds: ["r-sum"],
          beforeTokens: 100,
          afterTokens: 10,
          createdAt: NOW,
        },
      ],
      asides: [
        {
          id: "aside-1",
          messageId: "a1",
          passage: "aside passage secret",
          occurrence: 0,
          question: "aside question secret",
          answer: "aside answer secret",
          model: { provider: "anthropic", id: "claude-haiku-5-5" },
          receiptId: "r-aside",
          createdAt: NOW,
        },
      ],
    });
    chat.threads.push({
      id: "side",
      name: "side",
      head: "side-a",
      forkedFrom: "a2",
      model: { provider: "anthropic", id: "claude-sonnet-5-5" },
      createdAt: NOW,
      updatedAt: NOW,
    });
    chat.threads[0]!.head = "a2";
    chat.threads[0]!.tips = ["a4", "side-a"];
    const result = buildExportData({ chat, switches: all() });
    const json = JSON.stringify(result.data);
    expect(json).not.toContain("Old version secret");
    expect(json).not.toContain("Other thread secret");
    expect(json).not.toContain("summary secret");
    expect(json).not.toContain("aside passage secret");
    expect(json).not.toContain("reasoning-secret");
    expect(json).not.toContain("cited text secret");
    expect(json).not.toContain("header-secret");
    expect(json).not.toContain("system secret");
    expect(json).not.toContain("x-test");
    const replyTexts = result.data.entries
      .filter((entry) => entry.kind === "reply")
      .map((entry) => (entry.kind === "reply" ? entry.markdown : ""));
    expect(replyTexts).toEqual(["First answer", "Viewed version[1]"]);
    const viewed = result.data.entries[3];
    if (viewed?.kind === "reply") {
      expect(viewed.sources).toEqual([
        { number: 1, url: "https://example.com/src", title: "Source title" },
      ]);
    }

    // The side thread exports its own path, including shared history and its branch.
    const side = buildExportData({ chat, threadId: "side", switches: all() });
    expect(JSON.stringify(side.data)).not.toContain("Old version secret");
    expect(JSON.stringify(side.data)).toContain("Viewed version");
    expect(JSON.stringify(side.data)).toContain("Other thread reply");

    // A stopped reply or one that failed after text keeps its text.
    const stoppedChat = chatOf(
      [
        msg("u1", null, "user", "Go"),
        msg("a1", "u1", "assistant", "Stopped partial", { receiptId: "r1" }),
      ],
      { r1: receipt("r1", { response: { status: 200, stopReason: "cancelled" } }) },
    );
    const stopped = buildExportData({ chat: stoppedChat, switches: all() });
    expect(stopped.data.entries[1]).toMatchObject({
      kind: "reply",
      markdown: "Stopped partial",
    });
  });

  it("hides keys in titles, messages, names, steps and sources and reports the count", () => {
    const key = fakeSk();
    const block = [
      "-----BEGIN PRIVATE KEY-----",
      "secretbody",
      "-----END PRIVATE KEY-----",
    ].join("\n");
    const messages = [
      msg("u1", null, "user", `Ask ${key}`, {
        files: [
          {
            sha256: "c".repeat(64),
            ext: "txt",
            name: `notes-${key}.txt`,
            bytes: 1,
            kind: "text",
          },
        ],
      }),
      msg("a1", "u1", "assistant", `Reply\n\n\`\`\`\n${block}\n\`\`\``, {
        receiptId: "r1",
        rounds: [
          {
            text: "",
            calls: [
              {
                id: "t1",
                name: "search_files",
                input: { query: key },
                result: { content: key, isError: false },
                state: "done",
              },
            ],
          },
        ],
        sources: [{ url: `https://example.com/?k=${key}`, title: `Title ${key}` }],
      }),
    ];
    const result = buildExportData({
      chat: { ...chatOf(messages, { r1: receipt("r1") }), title: `Title ${key}` },
      switches: all(),
    });
    const json = JSON.stringify(result.data);
    expect(json).not.toContain(key);
    expect(json).not.toContain("secretbody");
    expect(json).toContain("[key hidden]");
    expect(result.hiddenKeys).toBeGreaterThanOrEqual(6);
  });

  it("has sensible defaults", () => {
    expect(EXPORT_DEFAULT_SWITCHES).toEqual({ receipts: true, images: true, steps: false });
  });
});
