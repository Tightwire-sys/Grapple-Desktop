import { describe, expect, it } from "vitest";
import { memoryPrompt } from "./memory";
import {
  prefixChangeReasons,
  prefixForConversation,
  prefixReasonsForReceipt,
} from "./prefix";
import { runReply } from "./run-reply";
import type { ReplyDeps } from "./run-reply";
import type { SendEvent, SendRequest } from "./providers/send-events";
import type { ChatFile } from "./chat-file";
import type { Conversation, Message, Receipt, ReceiptPrefix } from "./types";

const NOW = "2026-12-16T10:00:00.000Z";
const encoder = new TextEncoder();

function prefix(overrides: Partial<ReceiptPrefix> = {}): ReceiptPrefix {
  return { memory: "none", memoryHash: null, tools: [], ...overrides };
}

describe("stage 41: prefix change reasons", () => {
  it("names memory turning off, turning on and changing", () => {
    expect(
      prefixChangeReasons(
        prefix({ memory: "on", memoryHash: "a" }),
        prefix({ memory: "off", memoryHash: null }),
      ),
    ).toEqual(["memory turned off"]);
    expect(
      prefixChangeReasons(
        prefix({ memory: "off", memoryHash: null }),
        prefix({ memory: "on", memoryHash: "a" }),
      ),
    ).toEqual(["memory turned on"]);
    expect(
      prefixChangeReasons(
        prefix({ memory: "on", memoryHash: "a" }),
        prefix({ memory: "on", memoryHash: "b" }),
      ),
    ).toEqual(["memory changed"]);
    expect(
      prefixChangeReasons(
        prefix({ memory: "none", memoryHash: null }),
        prefix({ memory: "on", memoryHash: "a" }),
      ),
    ).toEqual(["memory changed"]);
  });

  it("names tools turning off, turning on and changing", () => {
    expect(
      prefixChangeReasons(
        prefix({ tools: ["list_files", "read_file"] }),
        prefix({ tools: [] }),
      ),
    ).toEqual(["tools turned off"]);
    expect(
      prefixChangeReasons(
        prefix({ tools: [] }),
        prefix({ tools: ["list_files", "read_file"] }),
      ),
    ).toEqual(["tools turned on"]);
    expect(
      prefixChangeReasons(
        prefix({ tools: ["list_files", "read_file"] }),
        prefix({ tools: ["list_files", "read_file", "search_files"] }),
      ),
    ).toEqual(["tools changed"]);
    expect(
      prefixChangeReasons(
        prefix({ tools: ["list_files", "read_file"] }),
        prefix({ tools: ["read_file", "list_files"] }),
      ),
    ).toEqual(["tools changed"]);
  });

  it("returns reasons in order when two things change at once", () => {
    expect(
      prefixChangeReasons(
        prefix({ memory: "on", memoryHash: "a", tools: ["list_files"] }),
        prefix({ memory: "off", memoryHash: null, tools: ["list_files", "read_file"] }),
      ),
    ).toEqual(["memory turned off", "tools changed"]);
  });

  it("shows nothing for the first call, unchanged prefixes or old receipts", () => {
    expect(prefixChangeReasons(undefined, prefix())).toEqual([]);
    expect(prefixChangeReasons(prefix(), undefined)).toEqual([]);
    expect(prefixChangeReasons(prefix({ memory: "on", memoryHash: "a" }), prefix({ memory: "on", memoryHash: "a" }))).toEqual([]);
    expect(
      prefixChangeReasons(
        prefix({ tools: ["list_files"] }),
        prefix({ tools: ["list_files"] }),
      ),
    ).toEqual([]);
  });

  it("compares a branch's first call against its parent thread's last receipt", () => {
    const base: ChatFile = {
      grapple: 2,
      id: "chat-1",
      title: "Branches",
      createdAt: NOW,
      updatedAt: NOW,
      threads: [
        { id: "main", name: "main", head: "a1", forkedFrom: null, model: { provider: "anthropic", id: "claude-opus-5-5" }, createdAt: NOW, updatedAt: NOW },
        { id: "side", name: "side", head: "a3", forkedFrom: "a1", model: { provider: "anthropic", id: "claude-opus-5-5" }, createdAt: NOW, updatedAt: NOW },
      ],
      messages: [
        { id: "u1", parentId: null, role: "user", text: "Hi", createdAt: NOW },
        { id: "a1", parentId: "u1", role: "assistant", text: "Hello", createdAt: NOW, receiptId: "r1" },
        { id: "u2", parentId: "a1", role: "user", text: "Branch", createdAt: NOW },
        { id: "a3", parentId: "u2", role: "assistant", text: "Side", createdAt: NOW, receiptId: "r2" },
      ],
      receipts: {
        r1: { ...receipt("r1", "main"), prefix: prefix({ memory: "on", memoryHash: "a", tools: ["list_files"] }) },
        r2: { ...receipt("r2", "side"), prefix: prefix({ memory: "off", memoryHash: null, tools: ["list_files", "read_file"] }) },
      },
    };
    expect(prefixReasonsForReceipt(base, "r2")).toEqual([
      "memory turned off",
      "tools changed",
    ]);
    expect(prefixReasonsForReceipt(base, "r1")).toEqual([]);
  });
});

function receipt(id: string, threadId: string): Receipt {
  return {
    id,
    provider: "anthropic",
    model: "claude-opus-5-5",
    threadId,
    startedAt: NOW,
    request: { url: "", headers: {}, body: "" },
    response: {},
  };
}

describe("stage 41: receipts store the prefix", () => {
  async function run(
    conversation: Conversation,
    tools = false,
  ): Promise<Receipt> {
    const sse = [
      'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","usage":{"input_tokens":5}}}\n\n',
      'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"}}\n\n',
      'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
      'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":2}}\n\n',
      'event: message_stop\ndata: {"type":"message_stop"}\n\n',
    ].join("");
    let id = 0;
    const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 200, requestId: "req_1" });
      onEvent({ type: "chunk", bytes: encoder.encode(sse) });
      onEvent({ type: "end" });
    };
    const deps: ReplyDeps = {
      now: () => NOW,
      sleep: async () => {},
      newId: () => `id-${++id}`,
      send,
      ...(tools && conversation.tools?.files === true
        ? {
            tools: {
              project: "",
              list: async () => [],
              read: async () => "",
              write: async () => {},
              trash: async () => "t",
              undoPut: async () => {},
              undoGet: async () => "",
              permission: async () => "allow" as const,
              memoryRead: async () => "",
              memoryWrite: async () => {},
            },
          }
        : {}),
    };
    const generator = runReply(conversation, deps);
    for (;;) {
      const next = await generator.next();
      if (next.done) return next.value;
    }
  }

  const user: Message = { id: "u1", role: "user", text: "Hi", createdAt: NOW };

  it("records memory on/off/none, its hash and the tool names in order", async () => {
    const prompt = memoryPrompt(["I prefer metric units."])!;
    const withMemory = await run({
      id: "c1",
      title: "c",
      model: { provider: "anthropic", id: "claude-opus-5-5" },
      memory: { facts: 1, text: prompt },
      messages: [user],
    });
    expect(withMemory.prefix?.memory).toBe("on");
    expect(withMemory.prefix?.memoryHash).toMatch(/^[0-9a-f]+$/);
    expect(withMemory.prefix?.tools).toEqual([]);

    const off = await run({
      id: "c1",
      title: "c",
      model: { provider: "anthropic", id: "claude-opus-5-5" },
      memoryOff: true,
      messages: [user],
    });
    expect(off.prefix).toEqual({ memory: "off", memoryHash: null, aboutHash: null, tools: [] });

    const none = await run({
      id: "c1",
      title: "c",
      model: { provider: "anthropic", id: "claude-opus-5-5" },
      messages: [user],
    });
    expect(none.prefix).toEqual({ memory: "none", memoryHash: null, aboutHash: null, tools: [] });

    const withTools = await run(
      {
        id: "c1",
        title: "c",
        model: { provider: "anthropic", id: "claude-opus-5-5" },
        tools: { files: true },
        messages: [user],
      },
      true,
    );
    expect(withTools.prefix?.tools).toEqual([
      "list_files",
      "read_file",
      "create_file",
      "create_document",
      "edit_file",
      "update_about",
      "remember",
      "recall",
      "save_note",
      "create_theme",
      "save_skill",
      "search_files",
      "replace_file",
    ]);
  });

  it("hashes the same memory text the same way and different text differently", () => {
    const conversation = (text: string): Conversation => ({
      id: "c",
      title: "c",
      model: { provider: "anthropic", id: "claude-opus-5-5" },
      memory: { facts: 1, text },
      messages: [user],
    });
    const first = prefixForConversation(conversation("one"), false);
    const same = prefixForConversation(conversation("one"), false);
    const other = prefixForConversation(conversation("two"), false);
    expect(first.memoryHash).toBe(same.memoryHash);
    expect(first.memoryHash).not.toBe(other.memoryHash);
  });
});

describe("stage 41: fixture replay keeps old plain-string tool results", () => {
  it("sends an old chat's plain-string tool result back byte for byte", async () => {
    const { parseChat, conversationFromChat } = await import("./chat-file");
    const { buildAnthropicRequest } = await import("./providers/anthropic");
    const raw = JSON.stringify({
      grapple: 2,
      id: "old",
      title: "Old",
      createdAt: NOW,
      updatedAt: NOW,
      threads: [
        { id: "main", name: "main", head: "a1", forkedFrom: null, model: { provider: "anthropic", id: "claude-opus-5-5" }, createdAt: NOW, updatedAt: NOW },
      ],
      messages: [
        { id: "u1", parentId: null, role: "user", text: "Read it", createdAt: NOW },
        {
          id: "a1",
          parentId: "u1",
          role: "assistant",
          text: "Done.",
          createdAt: NOW,
          receiptId: "r1",
          rounds: [
            {
              text: "",
              calls: [
                {
                  id: "call_1",
                  name: "read_file",
                  input: { path: "about.md" },
                  result: { content: "Plain old result.\nByte for byte.", isError: false },
                  state: "done",
                },
              ],
            },
          ],
        },
      ],
      receipts: {},
      tools: { files: true },
    });
    const parsed = parseChat(raw);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const conversation = conversationFromChat(parsed.chat, "main");
    expect(conversation.messages[1]?.rounds?.[0]?.calls[0]?.result.content).toBe(
      "Plain old result.\nByte for byte.",
    );
    const built = buildAnthropicRequest({
      model: "claude-opus-5-5",
      messages: conversation.messages,
      tools: true,
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const body = JSON.parse(built.request.body) as {
      messages: Array<{ content: unknown }>;
    };
    const toolResult = (body.messages[2]?.content as Array<Record<string, unknown>>)[0];
    expect(toolResult?.content).toBe("Plain old result.\nByte for byte.");
  });
});
