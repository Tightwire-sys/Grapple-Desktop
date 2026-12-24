// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { buildExportData } from "../core/export";
import type { ExportSwitches } from "../core/export";
import { renderExportPage } from "./export/page";
import type { ChatFile, ChatMessage } from "../core/chat-file";
import type { Receipt } from "../core/types";

const NOW = "2026-12-20T12:00:00.000Z";

function msg(
  id: string,
  parentId: string | null,
  role: "user" | "assistant",
  text: string,
  extra: Partial<ChatMessage> = {},
): ChatMessage {
  return { id, parentId, role, text, createdAt: NOW, ...extra };
}

function receipt(overrides: Partial<Receipt> = {}): Receipt {
  return {
    id: "r1",
    provider: "anthropic",
    model: "claude-sonnet-5-5",
    startedAt: NOW,
    finishedAt: "2026-12-20T12:00:04.200Z",
    request: {
      url: "https://api.anthropic.com/v1/messages",
      headers: { "x-test": "HEADER_SECRET_MARKER" },
      body: '{"system":"SYSTEM_SECRET_MARKER"}',
    },
    response: { status: 200, stopReason: "end_turn" },
    usage: { inputTokens: 4_705, outputTokens: 164, cacheReadTokens: 4_208 },
    memory: { facts: 1, text: "MEMORY_SECRET_MARKER" },
    about: { path: "Thesis/about.md", text: "ABOUT_SECRET_MARKER" },
    skills: { listed: 1, cloud: 0, text: "SKILLS_SECRET_MARKER" },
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

function pageOf(
  chat: ChatFile,
  switches: ExportSwitches = all(),
  images?: Parameters<typeof buildExportData>[0]["images"],
): { html: string; hiddenKeys: number } {
  const result = buildExportData({
    chat,
    switches,
    ...(images === undefined ? {} : { images }),
  });
  return { html: renderExportPage(result.data), hiddenKeys: result.hiddenKeys };
}

describe("stage 91: the exported page", () => {
  it("never includes private request data, tool data, asides, helpers, other versions or full paths", () => {
    const messages = [
      msg("u1", null, "user", "Help with my thesis"),
      msg("a1", "u1", "assistant", "Here is the answer.", {
        receiptId: "r1",
        reasoning: "REASONING_SECRET_MARKER",
        rounds: [
          {
            text: "",
            calls: [
              {
                id: "t1",
                name: "read_file",
                input: { path: "Thesis/secret-file.md", content: "TOOL_INPUT_SECRET_MARKER" },
                result: { content: "TOOL_RESULT_SECRET_MARKER", isError: false },
                state: "done",
                cleaned: {
                  original: "CLEANED_ORIGINAL_SECRET_MARKER",
                  originalTokens: 100,
                  sentTokens: 10,
                },
              },
              {
                id: "t2",
                name: "fetch_page",
                input: { url: "https://example.com/private/path?x=1" },
                result: { content: "FETCH_RESULT_SECRET_MARKER", isError: false },
                state: "done",
              },
            ],
          },
        ],
      }),
    ];
    const chat = chatOf(messages, { r1: receipt() }, {
      asides: [
        {
          id: "aside-1",
          messageId: "a1",
          passage: "ASIDE_PASSAGE_SECRET_MARKER",
          occurrence: 0,
          question: "ASIDE_QUESTION_SECRET_MARKER",
          answer: "ASIDE_ANSWER_SECRET_MARKER",
          model: { provider: "anthropic", id: "claude-haiku-5-5" },
          receiptId: "r-aside",
          createdAt: NOW,
        },
      ],
    });
    chat.messages.push(
      msg("a-old", "u1", "assistant", "OTHER_VERSION_SECRET_MARKER", {
        receiptId: "r-old",
        versionOf: "a1",
      }),
      msg("side-u", "a1", "user", "OTHER_THREAD_SECRET_MARKER"),
      msg("side-a", "side-u", "assistant", "HELPER_SECRET_MARKER"),
    );
    chat.threads.push(
      {
        id: "side",
        name: "side",
        head: "side-a",
        forkedFrom: "a1",
        model: { provider: "anthropic", id: "claude-sonnet-5-5" },
        createdAt: NOW,
        updatedAt: NOW,
      },
      {
        id: "helper",
        name: "helper",
        head: "side-a",
        forkedFrom: null,
        helperOf: { threadId: "main", messageId: "a1" },
        model: { provider: "anthropic", id: "claude-haiku-5-5" },
        createdAt: NOW,
        updatedAt: NOW,
      },
    );
    const { html } = pageOf(chat);
    for (const marker of [
      "HEADER_SECRET_MARKER",
      "SYSTEM_SECRET_MARKER",
      "MEMORY_SECRET_MARKER",
      "ABOUT_SECRET_MARKER",
      "SKILLS_SECRET_MARKER",
      "REASONING_SECRET_MARKER",
      "TOOL_INPUT_SECRET_MARKER",
      "TOOL_RESULT_SECRET_MARKER",
      "CLEANED_ORIGINAL_SECRET_MARKER",
      "FETCH_RESULT_SECRET_MARKER",
      "ASIDE_PASSAGE_SECRET_MARKER",
      "ASIDE_QUESTION_SECRET_MARKER",
      "ASIDE_ANSWER_SECRET_MARKER",
      "OTHER_VERSION_SECRET_MARKER",
      "OTHER_THREAD_SECRET_MARKER",
      "HELPER_SECRET_MARKER",
    ]) {
      expect(html, marker).not.toContain(marker);
    }
    expect(html).not.toContain("Thesis/");
    expect(html).not.toContain("/private/path");
    expect(html).toContain("secret-file.md");
    expect(html).toContain("example.com");
  });

  it("hides keys everywhere in the HTML", () => {
    const key = ["sk", "ant", "A".repeat(28)].join("-");
    const chat = chatOf(
      [
        msg("u1", null, "user", `Tell me about ${key}`),
        msg("a1", "u1", "assistant", `Reply ${key}`, {
          receiptId: "r1",
          rounds: [
            {
              text: "",
              calls: [
                {
                  id: "t1",
                  name: "search_files",
                  input: { query: key },
                  result: { content: "x", isError: false },
                  state: "done",
                },
              ],
            },
          ],
          sources: [{ url: `https://example.com/?k=${key}`, title: `Source ${key}` }],
        }),
      ],
      { r1: receipt() },
    );
    chat.title = `Chat ${key}`;
    const { html, hiddenKeys } = pageOf(chat);
    expect(html).not.toContain(key);
    expect(html).toContain("[key hidden]");
    expect(hiddenKeys).toBeGreaterThanOrEqual(5);
  });

  it("keeps untrusted text as text: no scripts, no event handlers, no unsafe links or images", () => {
    const title = `"Quoted" <script>alert('title')</script> & more`;
    const chat = chatOf(
      [
        msg("u1", null, "user", `<script>alert("user")</script>`),
        msg(
          "a1",
          "u1",
          "assistant",
          [
            "<style>body { color: red; }</style>",
            '<img src="https://evil.example/x.png" onerror="alert(1)">',
            "[bad link](javascript:alert(1))",
            "[data link](data:text/html,<script>alert(1)</script>)",
            "[good link](https://example.com/ok)",
            "[mail link](mailto:someone@example.com)",
            "![remote picture](https://evil.example/pic.png)",
          ].join("\n\n"),
          { receiptId: "r1" },
        ),
      ],
      { r1: receipt() },
    );
    chat.title = title;
    const { html } = pageOf(chat, all({ steps: false }));
    expect(html).not.toMatch(/<script\b/i);
    expect(html).not.toMatch(/<img\b/i);
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
    expect(html).not.toMatch(/javascript:/i);
    expect(html).not.toMatch(/data:text\/html/i);
    expect(html).not.toContain("https://evil.example/pic.png");
    const doc = new DOMParser().parseFromString(html, "text/html");
    expect(doc.querySelectorAll("script").length).toBe(0);
    expect(doc.querySelectorAll("img").length).toBe(0);
    expect(doc.querySelectorAll("style").length).toBe(1);
    expect(doc.title).toBe(title);
    for (const element of [...doc.querySelectorAll("*")]) {
      for (const attribute of [...element.attributes]) {
        expect(attribute.name.toLowerCase().startsWith("on")).toBe(false);
        if (attribute.name === "src" || attribute.name === "href") {
          const value = attribute.value;
          const ok =
            value.startsWith("data:image/png;base64,") ||
            value.startsWith("https://example.com/") ||
            value.startsWith("mailto:");
          expect(ok, `${attribute.name}=${value}`).toBe(true);
        }
      }
    }
    const links = [...doc.querySelectorAll("a")];
    expect(links.length).toBe(2);
    for (const link of links) expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(doc.body.textContent).toContain("bad link");
    expect(doc.body.textContent).toContain("data link");
    expect(doc.body.textContent).toContain("remote picture");
  });

  it("renders tables, code, lists and math", () => {
    const reply = [
      "| Item | For two |",
      "|---|---|",
      "| Flights | $684 |",
      "",
      "```ts",
      "const x = 1;",
      "```",
      "",
      "- one",
      "- two",
      "",
      "$$\\frac{1}{2}$$",
    ].join("\n");
    const chat = chatOf(
      [
        msg("u1", null, "user", "Show me"),
        msg("a1", "u1", "assistant", reply, { receiptId: "r1" }),
      ],
      { r1: receipt() },
    );
    const { html } = pageOf(chat, all({ steps: false }));
    const doc = new DOMParser().parseFromString(html, "text/html");
    expect(doc.querySelector(".table table")).not.toBeNull();
    expect(doc.querySelector("pre code")?.textContent).toContain("const x = 1;");
    expect(doc.querySelectorAll("ul li").length).toBe(2);
    expect(doc.querySelector("math")).not.toBeNull();
  });

  it("applies the switches to the page", () => {
    const imageSha = "a".repeat(64);
    const messages = [
      msg("u1", null, "user", "Look at this", {
        images: [
          {
            sha256: imageSha,
            ext: "png",
            mediaType: "image/png",
            bytes: 10,
            name: "flat.png",
            width: 10,
            height: 10,
          },
        ],
      }),
      msg("a1", "u1", "assistant", "Answer", {
        receiptId: "r1",
        rounds: [
          {
            text: "",
            calls: [
              {
                id: "t1",
                name: "read_file",
                input: { path: "budget.csv" },
                result: { content: "x", isError: false },
                state: "done",
              },
            ],
          },
        ],
      }),
    ];
    const chat = chatOf(messages, { r1: receipt() });
    const images = { [imageSha]: { mediaType: "image/png", base64: "iVBORw0KGgo=" } };
    const on = pageOf(chat, all(), images);
    const docOn = new DOMParser().parseFromString(on.html, "text/html");
    expect(docOn.querySelector("details summary")?.textContent).toBe("Inspect receipt");
    expect(docOn.querySelector(".cost")?.textContent).toBe(" 1.15¢ in total.");
    expect(docOn.querySelector(".slip")?.textContent).toContain("Claude Sonnet 5.5");
    expect(docOn.querySelector(".slip")?.textContent).toContain("Cached");
    expect(docOn.querySelector(".steps li")?.textContent).toBe("Read budget.csv");
    expect(docOn.querySelector(".att img")?.getAttribute("src")).toBe(
      "data:image/png;base64,iVBORw0KGgo=",
    );
    expect(docOn.body.getAttribute("data-receipts")).toBe("on");
    expect(docOn.body.getAttribute("data-steps")).toBe("on");
    expect(docOn.body.getAttribute("data-images")).toBe("on");

    const off = pageOf(chat, all({ receipts: false, steps: false, images: false }), images);
    const docOff = new DOMParser().parseFromString(off.html, "text/html");
    expect(docOff.querySelector("details")).toBeNull();
    expect(docOff.querySelector(".cost")).toBeNull();
    expect(docOff.querySelector(".steps")).toBeNull();
    expect(docOff.querySelector(".att img")).toBeNull();
    expect(docOff.querySelector(".att")?.textContent).toBe("flat.png");
    expect(docOff.body.getAttribute("data-receipts")).toBe("off");
    expect(docOff.body.getAttribute("data-steps")).toBe("off");
    expect(docOff.body.getAttribute("data-images")).toBe("off");
  });

  it("keeps user messages as plain text and turns citations and sources into numbered links", () => {
    const chat = chatOf(
      [
        msg("u1", null, "user", "**Not bold** and a <tag>"),
        msg("a1", "u1", "assistant", "Fact.", {
          receiptId: "r1",
          citations: [{ at: 5, source: 1 }],
          sources: [
            { url: "https://example.com/a", title: "Example" },
            { url: "javascript:alert(1)", title: "Bad source" },
          ],
        }),
      ],
      { r1: receipt() },
    );
    const { html } = pageOf(chat, all({ steps: false }));
    const doc = new DOMParser().parseFromString(html, "text/html");
    const userArticle = doc.querySelector("main article");
    expect(userArticle?.querySelector(".you")?.textContent).toBe("**Not bold** and a <tag>");
    expect(userArticle?.querySelector("strong")).toBeNull();
    const replyArticle = doc.querySelector("main article.reply");
    expect(replyArticle?.querySelector("p")?.textContent).toBe("Fact.[1]");
    expect(replyArticle?.querySelector("p a")).toBeNull();
    const sources = [...(replyArticle?.querySelectorAll("ol.sources li") ?? [])];
    expect(sources.map((item) => item.textContent)).toEqual(["Example", "Bad source"]);
    const link = sources[0]?.querySelector("a");
    expect(link?.getAttribute("href")).toBe("https://example.com/a");
    expect(link?.getAttribute("rel")).toBe("noopener noreferrer");
    expect(sources[1]?.querySelector("a")).toBeNull();
  });

  it("has the exact CSP, no network, and the footer mark", () => {
    const chat = chatOf(
      [
        msg("u1", null, "user", "Hi"),
        msg("a1", "u1", "assistant", "Hello", { receiptId: "r1" }),
      ],
      { r1: receipt() },
    );
    const { html } = pageOf(chat);
    const doc = new DOMParser().parseFromString(html, "text/html");
    const csp = doc
      .querySelector('meta[http-equiv="Content-Security-Policy"]')
      ?.getAttribute("content");
    expect(csp).toBe(
      "default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'",
    );
    expect(doc.querySelector('meta[name="referrer"]')?.getAttribute("content")).toBe(
      "no-referrer",
    );
    expect(doc.querySelector('meta[name="color-scheme"]')?.getAttribute("content")).toBe(
      "light dark",
    );
    expect(html).toContain("data:font/woff2;base64,");
    const footer = doc.querySelector("footer");
    expect(footer?.textContent).toBe("Exported from Grapple");
    expect(footer?.querySelector("a")).toBeNull();
    expect(footer?.querySelector("svg")?.getAttribute("viewBox")).toBe("0 0 16 16");
    expect(footer?.querySelectorAll("rect").length).toBe(17);
    expect(doc.querySelector("header h1")?.textContent).toBe("Lisbon trip budget");
    expect(doc.querySelector("header p")?.textContent).toBe(
      "1 reply from Claude Sonnet 5.5, December 20, 2026. 1.15¢ in total.",
    );
  });
});
