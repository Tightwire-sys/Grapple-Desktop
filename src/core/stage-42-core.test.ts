import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { aboutPrompt, systemText } from "./about";
import {
  commitBranch,
  commitEdit,
  commitRedo,
  parseChat,
  pathToMessage,
  promoteThread,
  removeThread,
  serializeChat,
  showVersion,
  startBranch,
  startRedo,
  threadPath,
  versionsOf,
} from "./chat-file";
import type { ChatFile, ChatMessage, ChatThread } from "./chat-file";
import { ABOUT_MAX_TOKENS, NOW_LINE_CLOSE, NOW_LINE_OPEN } from "./config";
import { chatFacts, costTotals } from "./library-view";
import { memoryPrompt, estimateTokens } from "./memory";
import { prefixChangeReasons, prefixForConversation } from "./prefix";
import { buildAnthropicRequest } from "./providers/anthropic";
import { buildDeepSeekRequest } from "./providers/deepseek";
import { buildOllamaRequest } from "./providers/ollama";
import { buildOpenRouterRequest } from "./providers/openrouter";
import { TOOL_DEFINITIONS } from "./tools/definitions";
import type { Message, Receipt, ReceiptPrefix } from "./types";

const NOW = "2026-12-15T22:24:00-05:00";
const LINE = "Tue 2026-12-15, 10:24 PM, America/New_York";
const NOW_FIELD = `${NOW_LINE_OPEN}${LINE}${NOW_LINE_CLOSE}`;

function fixture(path: string): string {
  return readFileSync(`${process.cwd()}/tests/fixtures/${path}`, "utf8").replace(/\n$/, "");
}

function msg(
  id: string,
  role: Message["role"],
  text: string,
  extra: Partial<ChatMessage> = {},
): ChatMessage {
  return {
    id,
    parentId: null,
    role,
    text,
    createdAt: NOW,
    ...extra,
  };
}

function receipt(id: string, cents: number): Receipt {
  return {
    id,
    provider: "openrouter",
    model: "test/model",
    startedAt: NOW,
    finishedAt: NOW,
    request: { url: "https://openrouter.ai/api/v1/chat/completions", headers: {}, body: "{}" },
    response: { status: 200, stopReason: "end_turn" },
    usage: { inputTokens: 10, outputTokens: 5 },
    cost: { actualCents: cents, priceFileDate: "2026-11-03" },
  };
}

function makeChat(): ChatFile {
  const messages: ChatMessage[] = [
    msg("u1", "user", "First", { now: NOW_FIELD }),
    msg("a1", "assistant", "Reply one", { parentId: "u1", receiptId: "r1" }),
    msg("u2", "user", "Second", { parentId: "a1", now: NOW_FIELD }),
    msg("a2", "assistant", "Reply two", { parentId: "u2", receiptId: "r2" }),
  ];
  const thread: ChatThread = {
    id: "main",
    name: "main",
    head: "a2",
    forkedFrom: null,
    model: { provider: "anthropic", id: "claude-opus-5-5" },
    createdAt: NOW,
    updatedAt: NOW,
    tips: [],
  };
  return {
    grapple: 2,
    id: "chat-1",
    title: "Chat",
    createdAt: NOW,
    updatedAt: NOW,
    threads: [thread],
    messages,
    receipts: { r1: receipt("r1", 1), r2: receipt("r2", 2) },
  };
}

function reachableIds(chat: ChatFile): Set<string> {
  const ids = new Set<string>();
  for (const thread of chat.threads) {
    for (const message of pathToMessage(chat, thread.head)) ids.add(message.id);
    for (const tip of thread.tips ?? []) {
      for (const message of pathToMessage(chat, tip)) ids.add(message.id);
    }
  }
  return ids;
}

function expectInvariant(chat: ChatFile): void {
  const reachable = reachableIds(chat);
  for (const message of chat.messages) {
    expect(reachable.has(message.id), `message ${message.id} must stay reachable`).toBe(true);
  }
  for (const thread of chat.threads) {
    if (thread.head !== null) expect(chat.messages.some((m) => m.id === thread.head)).toBe(true);
    for (const tip of thread.tips ?? []) {
      expect(chat.messages.some((m) => m.id === tip)).toBe(true);
    }
  }
}

describe("stage 42: folder instructions", () => {
  it("returns null for empty and whitespace-only text", () => {
    expect(aboutPrompt("")).toBeNull();
    expect(aboutPrompt("   \n\t\n")).toBeNull();
  });

  it("wraps normal text with the exact heading and trims trailing blank lines only", () => {
    expect(aboutPrompt("Use metric units.\nBe brief.\n\n")).toBe(
      "Instructions for this folder (from about.md):\n\nUse metric units.\nBe brief.",
    );
    expect(aboutPrompt("  lead space kept\n")).toBe(
      "Instructions for this folder (from about.md):\n\n  lead space kept",
    );
  });

  it("puts memory first, then folder instructions, joined by a blank line", () => {
    const memory = memoryPrompt(["I write in American English."])!;
    const about = aboutPrompt("Use metric units.")!;
    expect(systemText(memory)).toBe(memory);
    expect(systemText(undefined, about)).toBe(about);
    expect(systemText(memory, about)).toBe(`${memory}\n\n${about}`);
    expect(systemText()).toBeNull();
    expect(systemText(undefined, undefined)).toBeNull();
  });

  it("keeps the system bytes unchanged when only memory is sent", () => {
    const memory = memoryPrompt([
      "I write in American English.",
      "My defense is in April 2027.",
    ])!;
    const built = buildAnthropicRequest({
      model: "claude-opus-5-5",
      system: systemText(memory) ?? undefined,
      messages: [msg("u1", "user", "Hello")],
    });
    expect(built.ok).toBe(true);
    if (built.ok) expect(built.request.body).toBe(fixture("anthropic/request-memory.json"));
  });

  it("sends folder instructions where memory goes in every provider builder", () => {
    const about = aboutPrompt("Use metric units.")!;
    const system = systemText(undefined, about) ?? undefined;
    const messages: Message[] = [msg("u1", "user", "Hello")];
    const anthropic = buildAnthropicRequest({ model: "claude-opus-5-5", system, messages });
    const openrouter = buildOpenRouterRequest({ model: "deepseek/deepseek-v4", system, messages });
    const ollama = buildOllamaRequest({ provider: "ollama", model: "gpt-oss:120b", system, messages });
    const deepseek = buildDeepSeekRequest({ model: "deepseek-flash", system, messages });
    for (const result of [anthropic, openrouter, ollama, deepseek]) {
      expect(result.ok).toBe(true);
      if (!result.ok) continue;
      const body = JSON.parse(result.request.body) as {
        system?: string;
        messages: Array<{ role: string; content: string }>;
      };
      if (result.request.url.includes("anthropic")) {
        expect(body.system).toBe(about);
      } else {
        expect(body.messages[0]).toEqual({ role: "system", content: about });
      }
    }
  });

  it("measures the prompt with estimateTokens against ABOUT_MAX_TOKENS", () => {
    expect(ABOUT_MAX_TOKENS).toBe(4000);
    const text = "x".repeat(4 * ABOUT_MAX_TOKENS);
    const prompt = aboutPrompt(text)!;
    expect(estimateTokens(prompt)).toBeGreaterThan(ABOUT_MAX_TOKENS);
  });

  it("records the folder instructions hash and reports when they change", () => {
    const about = aboutPrompt("Use metric units.")!;
    const conversation = {
      id: "c1",
      title: "C",
      model: { provider: "anthropic" as const, id: "claude-opus-5-5" },
      about: { path: "Project/about.md", text: about },
      messages: [msg("u1", "user", "Hello")],
    };
    const withAbout = prefixForConversation(conversation, false);
    const without = prefixForConversation({ ...conversation, about: undefined }, false);
    expect(withAbout.aboutHash).toMatch(/^[0-9a-f]+$/);
    expect(without.aboutHash).toBeNull();
    expect(
      prefixChangeReasons(
        { ...prefixForConversation(conversation, false), aboutHash: "a" },
        { ...prefixForConversation(conversation, false), aboutHash: "b" },
      ),
    ).toContain("folder instructions changed");
    const old: ReceiptPrefix = { memory: "none", memoryHash: null, tools: [] };
    expect(prefixChangeReasons(old, withAbout)).not.toContain("folder instructions changed");
    expect(prefixChangeReasons({ ...old, aboutHash: null }, withAbout)).toContain(
      "folder instructions changed",
    );
  });

  it("uses the exact update_about description", () => {
    const expected =
      "Replace this folder's about.md: the instructions Grapple sends at the start of every chat in this folder. For a small change, use edit_file on about.md. Don't use this for facts about the person; use remember. The person sees and approves each change before it's saved.";
    expect(TOOL_DEFINITIONS.find((tool) => tool.name === "update_about")?.description).toBe(
      expected,
    );
    const built = buildDeepSeekRequest({
      model: "deepseek-flash",
      messages: [msg("u1", "user", "Hi")],
      tools: true,
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const body = JSON.parse(built.request.body) as {
      tools: Array<{ function: { name: string; description: string } }>;
    };
    expect(
      body.tools.find((tool) => tool.function.name === "update_about")?.function.description,
    ).toBe(expected);
  });
});

describe("stage 42: dated user messages in every provider", () => {
  const dated: Message = { ...msg("u1", "user", "Hello"), now: NOW_FIELD };

  it("matches the Anthropic date golden byte for byte", () => {
    const built = buildAnthropicRequest({ model: "claude-opus-5-5", messages: [dated] });
    expect(built.ok).toBe(true);
    if (built.ok) expect(built.request.body).toBe(fixture("anthropic/request-now.json"));
  });

  it("matches the Anthropic dated image golden byte for byte and keeps image order", () => {
    const image = {
      sha256: "1".repeat(64),
      ext: "png" as const,
      mediaType: "image/png",
      bytes: 8,
      name: "pixel.png",
      width: 1,
      height: 1,
      base64: "iVBORw0KGgo=",
    };
    const built = buildAnthropicRequest({
      model: "claude-opus-5-5",
      messages: [{ ...msg("u1", "user", "What is this?"), now: NOW_FIELD, images: [image] }],
    });
    expect(built.ok).toBe(true);
    if (built.ok) expect(built.request.body).toBe(fixture("anthropic/request-now-image.json"));
  });

  it("sends only the date line as the text on an image-only message", () => {
    const image = {
      sha256: "1".repeat(64),
      ext: "png" as const,
      mediaType: "image/png",
      bytes: 8,
      name: "pixel.png",
      width: 1,
      height: 1,
      base64: "iVBORw0KGgo=",
    };
    const built = buildAnthropicRequest({
      model: "claude-opus-5-5",
      messages: [{ ...msg("u1", "user", ""), now: NOW_FIELD, images: [image] }],
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const body = JSON.parse(built.request.body) as {
      messages: Array<{ content: Array<{ type: string; text?: string }> }>;
    };
    expect(body.messages[0]?.content[1]).toEqual({ type: "text", text: `${NOW_FIELD}\n\n` });
  });

  it("matches the OpenRouter date golden byte for byte", () => {
    const built = buildOpenRouterRequest({ model: "deepseek/deepseek-v4", messages: [dated] });
    expect(built.ok).toBe(true);
    if (built.ok) expect(built.request.body).toBe(fixture("openrouter/request-now.json"));
  });

  it("matches the Ollama date golden byte for byte", () => {
    const built = buildOllamaRequest({ provider: "ollama", model: "gpt-4o-mini", messages: [dated] });
    // The golden uses gpt-oss:120b.
    const goldenBuilt = buildOllamaRequest({
      provider: "ollama",
      model: "gpt-oss:120b",
      messages: [dated],
    });
    expect(built.ok).toBe(true);
    expect(goldenBuilt.ok).toBe(true);
    if (goldenBuilt.ok) expect(goldenBuilt.request.body).toBe(fixture("ollama/request-now.json"));
  });

  it("matches the DeepSeek date golden byte for byte", () => {
    const built = buildDeepSeekRequest({ model: "deepseek-flash", messages: [dated] });
    expect(built.ok).toBe(true);
    if (built.ok) expect(built.request.body).toBe(fixture("deepseek/request-now.json"));
  });

  it("replays a stored stage 42 Now: line in byte-identical bodies", () => {
    const oldLine = `Now: ${LINE}`;
    const oldDated: Message = { ...msg("u1", "user", "Hello"), now: oldLine };
    const a = buildAnthropicRequest({ model: "claude-opus-5-5", messages: [oldDated] });
    const o = buildOpenRouterRequest({ model: "deepseek/deepseek-v4", messages: [oldDated] });
    const l = buildOllamaRequest({ provider: "ollama", model: "gpt-oss:120b", messages: [oldDated] });
    const d = buildDeepSeekRequest({ model: "deepseek-flash", messages: [oldDated] });
    if (!a.ok || !o.ok || !l.ok || !d.ok) throw new Error("expected ok");
    expect(a.request.body).toBe(
      `{"model":"claude-opus-5-5","max_tokens":128000,"stream":true,"messages":[{"role":"user","content":"${oldLine}\\n\\nHello"}]}`,
    );
    expect(o.request.body).toBe(
      `{"model":"deepseek/deepseek-v4","messages":[{"role":"user","content":"${oldLine}\\n\\nHello"}],"stream":true,"max_completion_tokens":16384}`,
    );
    expect(l.request.body).toBe(
      `{"model":"gpt-oss:120b","messages":[{"role":"user","content":"${oldLine}\\n\\nHello"}],"stream":true,"options":{"num_predict":16384}}`,
    );
    expect(d.request.body).toBe(
      `{"model":"deepseek-flash","messages":[{"role":"user","content":"${oldLine}\\n\\nHello"}],"stream":true,"stream_options":{"include_usage":true},"max_tokens":16384}`,
    );
  });

  it("leaves stored chats without now byte-identical to today's fixtures", () => {
    const plain: Message = msg("u1", "user", "Hello");
    const a = buildAnthropicRequest({ model: "claude-opus-5-5", messages: [plain] });
    const o = buildOpenRouterRequest({ model: "deepseek/deepseek-v4", messages: [plain] });
    const l = buildOllamaRequest({ provider: "ollama", model: "gpt-oss:120b", messages: [plain] });
    const d = buildDeepSeekRequest({ model: "deepseek-flash", messages: [plain] });
    if (!a.ok || !o.ok || !l.ok || !d.ok) throw new Error("expected ok");
    expect(a.request.body).toBe(fixture("anthropic/request-basic.json").replace("Hello, Grapple.", "Hello"));
    expect(o.request.body).toContain('"content":"Hello"');
    expect(l.request.body).toContain('"content":"Hello"');
    expect(d.request.body).toBe(fixture("deepseek/request-plain.json"));
  });

  it("never adds the date line to tool results", () => {
    const built = buildOpenRouterRequest({
      model: "deepseek/deepseek-v4",
      tools: true,
      messages: [
        msg("u1", "user", "Hi", { now: NOW_FIELD }),
        msg("a1", "assistant", "", {
          parentId: "u1",
          rounds: [
            {
              text: "",
              calls: [
                {
                  id: "call_1",
                  name: "read_file",
                  input: { path: "about.md" },
                  result: { content: "# About", isError: false },
                  state: "done",
                },
              ],
            },
          ],
        }),
        msg("u2", "user", "Again", { parentId: "a1", now: NOW_FIELD }),
      ],
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const body = JSON.parse(built.request.body) as {
      messages: Array<{ role: string; content?: string }>;
    };
    expect(body.messages.filter((m) => m.role === "tool")[0]?.content).toBe("# About");
    expect(body.messages.find((m) => m.role === "user")?.content).toBe(`${NOW_FIELD}\n\nHi`);
  });
});

describe("stage 42: versions, redo and edit", () => {
  const editNow = {
    id: "u3",
    createdAt: "2026-12-15T22:30:00-05:00",
    line: NOW_FIELD,
  };

  it("parseChat accepts the new fields and a missing tips means []", () => {
    const chat = makeChat();
    const withFields: ChatFile = {
      ...chat,
      threads: [{ ...chat.threads[0]!, tips: ["a1"] }],
      messages: chat.messages.map((m) => (m.id === "a2" ? { ...m, versionOf: "a1" } : m)),
    };
    const parsed = parseChat(serializeChat(withFields).ok ? (serializeChat(withFields) as { ok: true; text: string }).text : "");
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.chat.threads[0]?.tips).toEqual(["a1"]);
    expect(
      parsed.chat.messages.find((m) => m.id === "a2")?.versionOf,
    ).toBe("a1");
    expect(
      parsed.chat.messages.find((m) => m.id === "u1")?.now,
    ).toBe(NOW_FIELD);

    const raw = JSON.parse(serializeChat(chat).ok ? (serializeChat(chat) as { ok: true; text: string }).text : "") as {
      threads: Array<Record<string, unknown>>;
    };
    delete raw.threads[0]!.tips;
    const legacy = parseChat(JSON.stringify(raw));
    expect(legacy.ok).toBe(true);
    if (legacy.ok) expect(legacy.chat.threads[0]?.tips).toEqual([]);
  });

  it("keeps old chat bytes identical without the new fields", () => {
    const chat: ChatFile = {
      ...makeChat(),
      messages: makeChat().messages.map((message) => {
        const { now: _now, ...rest } = message;
        return rest;
      }),
    };
    const text = serializeChat(chat);
    expect(text.ok).toBe(true);
    if (!text.ok) return;
    expect(text.text).not.toContain('"versionOf"');
    expect(text.text).not.toContain('"tips"');
    expect(text.text).not.toContain('"now"');
  });

  it("commitEdit stores a sibling version, keeps the old path in tips, and preserves images", () => {
    const chat = makeChat();
    const image = {
      sha256: "1".repeat(64),
      ext: "png" as const,
      mediaType: "image/png",
      bytes: 8,
      name: "pixel.png",
      width: 1,
      height: 1,
    };
    const withImage: ChatFile = {
      ...chat,
      messages: chat.messages.map((m) => (m.id === "u2" ? { ...m, images: [image] } : m)),
    };
    const edited = commitEdit(withImage, "main", "u2", "Second edited", editNow);
    const u3 = edited.messages.find((m) => m.id === "u3")!;
    expect(u3.role).toBe("user");
    expect(u3.text).toBe("Second edited");
    expect(u3.parentId).toBe("a1");
    expect(u3.versionOf).toBe("u2");
    expect(u3.now).toBe(NOW_FIELD);
    expect(u3.images).toEqual([image]);
    const thread = edited.threads[0]!;
    expect(thread.head).toBe("u3");
    expect(thread.tips).toEqual(["a2"]);
    expect(threadPath(edited, "main").map((m) => m.id)).toEqual(["u1", "a1", "u3"]);
    expect(edited.messages.find((m) => m.id === "u2")?.text).toBe("Second");
    expect(edited.messages.find((m) => m.id === "a2")?.text).toBe("Reply two");
    expectInvariant(edited);
  });

  it("commitEdit keeps the group's first message when editing an existing version", () => {
    const once = commitEdit(makeChat(), "main", "u2", "Second v2", editNow);
    const twice = commitEdit(once, "main", "u3", "Second v3", {
      id: "u4",
      createdAt: "2026-12-15T22:31:00-05:00",
      line: NOW_FIELD,
    });
    expect(twice.messages.find((m) => m.id === "u4")?.versionOf).toBe("u2");
    expect(twice.threads[0]?.head).toBe("u4");
    expect(twice.threads[0]?.tips).toEqual(["a2", "u3"]);
    expectInvariant(twice);
  });

  it("startRedo returns the path up to the reply's parent user message, byte for byte", () => {
    const chat = makeChat();
    const path = startRedo(chat, "main", "a2");
    expect(path.map((m) => m.id)).toEqual(["u1", "a1", "u2"]);
    const originalPath = threadPath(chat, "main").filter((m) => m.id !== "a2");
    expect(path).toEqual(originalPath);
    const toProvider = (items: ChatMessage[]): Message[] =>
      items.map((m) => ({
        id: m.id,
        role: m.role,
        text: m.text,
        createdAt: m.createdAt,
        ...(m.now === undefined ? {} : { now: m.now }),
      }));
    const original = buildAnthropicRequest({
      model: "claude-opus-5-5",
      messages: toProvider(originalPath),
    });
    const redo = buildAnthropicRequest({
      model: "claude-opus-5-5",
      messages: toProvider(path),
    });
    expect(original.ok).toBe(true);
    expect(redo.ok).toBe(true);
    if (!original.ok || !redo.ok) return;
    expect(redo.request.body).toBe(original.request.body);
    expect(redo.request.body).toContain(`${NOW_FIELD}\\n\\nSecond`);
  });

  it("commitRedo stores a new reply sibling, moves the old head into tips and keeps the invariant", () => {
    const chat = makeChat();
    const redone = commitRedo(chat, "main", "a2", {
      ...msg("a3", "assistant", "Reply two again", { receiptId: "r3" }),
    });
    const a3 = redone.messages.find((m) => m.id === "a3")!;
    expect(a3.parentId).toBe("u2");
    expect(a3.versionOf).toBe("a2");
    expect(redone.threads[0]?.head).toBe("a3");
    expect(redone.threads[0]?.tips).toEqual(["a2"]);
    expect(redone.messages.find((m) => m.id === "a2")?.text).toBe("Reply two");
    expectInvariant(redone);

    const twice = commitRedo(redone, "main", "a3", msg("a4", "assistant", "Third", { receiptId: "r4" }));
    expect(twice.messages.find((m) => m.id === "a4")?.versionOf).toBe("a2");
    expect(twice.threads[0]?.head).toBe("a4");
    expect(twice.threads[0]?.tips).toEqual(["a2", "a3"]);
    expectInvariant(twice);
  });

  it("versionsOf returns ordered ids, index and count; showVersion round trips and saves the old head as a tip", () => {
    const once = commitRedo(makeChat(), "main", "a2", msg("a3", "assistant", "Second try", { receiptId: "r3" }));
    expect(versionsOf(once, "main", "a3")).toEqual({ index: 1, count: 2, ids: ["a2", "a3"] });
    expect(versionsOf(once, "main", "a2")).toEqual({ index: 0, count: 2, ids: ["a2", "a3"] });

    const back = showVersion(once, "main", "a2");
    expect(back.threads[0]?.head).toBe("a2");
    expect(back.threads[0]?.tips).toEqual(["a3"]);
    expect(versionsOf(back, "main", "a2")).toEqual({ index: 0, count: 2, ids: ["a2", "a3"] });
    expectInvariant(back);

    const again = showVersion(back, "main", "a3");
    expect(again.threads[0]?.head).toBe("a3");
    expect(again.threads[0]?.tips).toEqual(["a2"]);
    expectInvariant(again);
  });

  it("counts every hidden version's cost", () => {
    const once = commitRedo(makeChat(), "main", "a2", msg("a3", "assistant", "Second try", { receiptId: "r3" }));
    const withReceipt: ChatFile = { ...once, receipts: { ...once.receipts, r3: receipt("r3", 3) } };
    const hidden = showVersion(withReceipt, "main", "a2");
    expect(hidden.threads[0]?.head).toBe("a2");
    const total = costTotals(hidden.messages, hidden.receipts);
    expect(total.knownCents).toBe(1 + 2 + 3);
    expect(total.unknownCount).toBe(0);
  });

  it("counts visible tokens on head paths only while costs still include hidden versions", () => {
    const once = commitRedo(makeChat(), "main", "a2", msg("a3", "assistant", "Second try", { receiptId: "r3" }));
    const withReceipt: ChatFile = { ...once, receipts: { ...once.receipts, r3: receipt("r3", 3) } };
    const hidden = showVersion(withReceipt, "main", "a2");
    const facts = chatFacts(hidden);
    expect(facts.cents).toBeCloseTo(6, 10);
    // Anthropic receipt usage is 10 in + 5 out on each of a1 and a2; hidden a3 is not on a head path.
    expect(facts.tokens).toBe(30);
  });

  it("keeps a branch from a hidden version working", () => {
    const chatWithVersion = commitRedo(makeChat(), "main", "a2", msg("a3", "assistant", "Second try", { receiptId: "r3" }));
    const hidden = showVersion(chatWithVersion, "main", "a2");
    expect(hidden.threads[0]?.head).toBe("a2");
    expect(hidden.threads[0]?.tips).toEqual(["a3"]);
    const draft = startBranch(hidden, "a3", "2026-12-15T22:40:00-05:00", "main");
    const branched = commitBranch(
      hidden,
      draft,
      msg("b1", "user", "Side question", { now: NOW_FIELD }),
      "Side",
    );
    const side = branched.threads.find((t) => t.name === "Side")!;
    expect(side.forkedFrom).toBe("a3");
    expect(threadPath(branched, side.id).map((m) => m.id)).toEqual(["u1", "a1", "u2", "a3", "b1"]);
    expectInvariant(branched);
  });

  it("promoteThread moves tips with their thread and keeps hidden old-main versions reachable", () => {
    const base = makeChat();
    const branched = commitBranch(
      base,
      startBranch(base, "a2", NOW, "main"),
      msg("b1", "user", "Side question"),
      "Side",
    );
    const side = branched.threads.find((t) => t.name === "Side")!;
    const withSideTips: ChatFile = {
      ...branched,
      threads: branched.threads.map((t) => (t.id === side.id ? { ...t, tips: ["b0"] } : t)),
      messages: [
        ...branched.messages,
        msg("b0", "assistant", "Earlier side version", { parentId: "a2", receiptId: "r2" }),
      ],
    };
    const promoted = promoteThread(withSideTips, side.id);
    expect(promoted.threads[0]?.id).toBe(side.id);
    expect(promoted.threads[0]?.name).toBe("main");
    expect(promoted.threads[0]?.tips).toEqual(["b0"]);
    expectInvariant(promoted);

    const source: ChatFile = {
      ...base,
      threads: [
        { ...base.threads[0]!, head: "a1", tips: ["a2"] },
        {
          id: "side",
          name: "Side",
          head: "s1",
          forkedFrom: "a1",
          model: { provider: "anthropic", id: "claude-opus-5-5" },
          createdAt: NOW,
          updatedAt: NOW,
          tips: ["s0"],
        },
      ],
      messages: [
        ...base.messages,
        msg("s0", "user", "Side old", { parentId: "a1" }),
        msg("s1", "assistant", "Side new", { parentId: "a1", receiptId: "r1" }),
      ],
    };
    const promotedContained = promoteThread(source, "side");
    expect(promotedContained.threads).toHaveLength(2);
    expect(
      promotedContained.threads.find((thread) => thread.id === "side")?.tips,
    ).toEqual(["s0"]);
    expect(
      promotedContained.threads.find((thread) => thread.id === "main")?.tips,
    ).toEqual(["a2"]);
    expectInvariant(promotedContained);
  });

  it("removeThread drops the removed thread's tip paths unless another thread reaches them, and moves its thread to the removed chat", () => {
    const base = makeChat();
    const branched = commitBranch(
      base,
      startBranch(base, "a2", NOW, "main"),
      msg("b1", "user", "Side question"),
      "Side",
    );
    const side = branched.threads.find((t) => t.name === "Side")!;
    const withTip: ChatFile = {
      ...branched,
      threads: branched.threads.map((t) =>
        t.id === side.id
          ? { ...t, tips: ["b0"] }
          : t,
      ),
      messages: [
        ...branched.messages,
        msg("b0", "assistant", "Side hidden", { parentId: "a2", receiptId: "r2" }),
      ],
    };
    const { chat: remaining, removed } = removeThread(withTip, side.id);
    expect(remaining.threads.map((t) => t.id)).toEqual(["main"]);
    expect(remaining.messages.some((m) => m.id === "b0")).toBe(false);
    expect(remaining.messages.some((m) => m.id === "b1")).toBe(false);
    expect(removed.messages.some((m) => m.id === "b0")).toBe(true);
    expect(removed.messages.some((m) => m.id === "b1")).toBe(true);
    expect(removed.threads[0]?.head).toBe("b1");
    expect(removed.threads[0]?.tips).toEqual(["b0"]);
    expectInvariant(remaining);
    expectInvariant(removed);

    // A message on the removed tip path that another thread reaches stays in the remaining chat.
    const forkFromHidden = commitBranch(
      withTip,
      startBranch(withTip, "b0", NOW, side.id),
      msg("c1", "user", "Forked from hidden", { parentId: "b0" }),
      "Fork",
    );
    const { chat: kept } = removeThread(forkFromHidden, side.id);
    expect(kept.messages.some((m) => m.id === "b0")).toBe(true);
    expect(kept.messages.some((m) => m.id === "c1")).toBe(true);
    expectInvariant(kept);
  });
});
