import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  chatFromConversation,
  conversationFromChat,
  fileNameForTitle,
  parseChat,
  serializeChat,
  uniqueName,
} from "./chat-file";
import type { ChatFile } from "./chat-file";

const FIXTURE = `${process.cwd()}/tests/fixtures/chat-v1.grapple.json`;
const V2_FIXTURE = `${process.cwd()}/tests/fixtures/chat-v2-branched.grapple.json`;

function goldenText(): string {
  return readFileSync(FIXTURE, "utf8");
}

function v2Text(): string {
  return readFileSync(V2_FIXTURE, "utf8");
}

function mustParse(text: string): ChatFile {
  const parsed = parseChat(text);
  if (!parsed.ok) throw new Error(parsed.error.message);
  return parsed.chat;
}

function serialized(chat: ChatFile): string {
  const result = serializeChat(chat);
  if (!result.ok) throw new Error(result.error.message);
  return result.text;
}

describe("the chat file format", () => {
  it("serializes the v2 branched fixture byte for byte", () => {
    expect(serialized(mustParse(v2Text()))).toBe(v2Text());
  });

  it("writes a v1 chat as version 2 and round-trips every message and receipt body", () => {
    const original = mustParse(goldenText());
    const text = serialized(original);
    const parsed = JSON.parse(text) as Record<string, unknown>;
    expect(parsed.grapple).toBe(2);
    expect(parsed).not.toHaveProperty("head");
    expect(parsed).not.toHaveProperty("model");
    expect(parsed.threads).toEqual([
      {
        id: "main",
        name: "main",
        head: "msg-4",
        forkedFrom: null,
        model: { provider: "anthropic", id: "claude-haiku-5-5" },
        createdAt: "2026-12-01T21:52:38.281Z",
        updatedAt: "2026-12-01T21:53:03.220Z",
      },
    ]);

    const parsedBack = mustParse(text);
    expect(parsedBack.messages).toEqual(original.messages);
    expect(parsedBack.receipts).toEqual(original.receipts);
    for (const [id, receipt] of Object.entries(original.receipts)) {
      expect(parsedBack.receipts[id]?.request.body).toBe(receipt.request.body);
    }
  });

  it("gives bad_file for invalid JSON and for a missing messages field", () => {
    expect(parseChat("{ not json").ok).toBe(false);
    const noMessages = JSON.parse(v2Text()) as Record<string, unknown>;
    delete noMessages.messages;
    const result = parseChat(JSON.stringify(noMessages));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("bad_file");
  });

  it("gives newer_version for a file from a newer Grapple", () => {
    const newer = { ...JSON.parse(v2Text()), grapple: 3 };
    const result = parseChat(JSON.stringify(newer));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe("newer_version");
      expect(result.error.message).toBe("This chat was saved by a newer Grapple.");
    }
  });

  it("refuses to write an unredacted key", () => {
    const keyHeader = "x-api" + "-key";
    const base = mustParse(v2Text());
    const unsafe: ChatFile = {
      ...base,
      receipts: {
        ...base.receipts,
        r1: {
          ...base.receipts.r1!,
          request: {
            ...base.receipts.r1!.request,
            headers: { ...base.receipts.r1!.request.headers, [keyHeader]: "sk-ant-TEST-0000" },
          },
        },
      },
    };

    const result = serializeChat(unsafe);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("key_in_file");
  });

  it("refuses a key header that is not the redacted shape", () => {
    const keyHeader = "x-api" + "-key";
    const base = mustParse(v2Text());
    const unsafe: ChatFile = {
      ...base,
      receipts: {
        ...base.receipts,
        r1: {
          ...base.receipts.r1!,
          request: {
            ...base.receipts.r1!.request,
            headers: { ...base.receipts.r1!.request.headers, [keyHeader]: "plain-secret-value" },
          },
        },
      },
    };

    const result = serializeChat(unsafe);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("key_in_file");
  });

  it("refuses a key that hides anywhere else in the file", () => {
    const base = mustParse(v2Text());
    const unsafe: ChatFile = {
      ...base,
      messages: base.messages.map((message) =>
        message.id === "m3" ? { ...message, text: "here it is: sk-ant-TEST-0000" } : message,
      ),
    };

    const result = serializeChat(unsafe);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("key_in_file");
  });
});

describe("file names", () => {
  it("strips slashes and colons", () => {
    expect(fileNameForTitle("a/b:c\\d")).toBe("abcd");
    expect(fileNameForTitle('a*b?c"d<e>f|g')).toBe("abcdefg");
  });

  it("strips leading dots", () => {
    expect(fileNameForTitle(".hidden chat")).toBe("hidden chat");
    expect(fileNameForTitle("...dots")).toBe("dots");
  });

  it("keeps emoji", () => {
    expect(fileNameForTitle("launch 🚀 intro 👋")).toBe("launch 🚀 intro 👋");
  });

  it("falls back to Untitled for an empty title", () => {
    expect(fileNameForTitle("   ")).toBe("Untitled");
    expect(fileNameForTitle("///")).toBe("Untitled");
    expect(fileNameForTitle("...")).toBe("Untitled");
  });

  it("cuts an 81-character title to 80 code points without splitting an emoji", () => {
    const title = `${"a".repeat(79)}🚀`;
    const name = fileNameForTitle(title);
    expect(Array.from(name)).toHaveLength(80);
    expect(name).toBe("a".repeat(79) + "🚀");
  });
});

describe("uniqueName", () => {
  it("keeps a free name", () => {
    expect(uniqueName([], "Chat")).toBe("Chat");
  });

  it("adds 2, then 3", () => {
    expect(uniqueName(["Chat"], "Chat")).toBe("Chat 2");
    expect(uniqueName(["Chat", "Chat 2"], "Chat")).toBe("Chat 3");
    expect(uniqueName(["Chat", "Chat 2", "Chat 3"], "Chat")).toBe("Chat 4");
  });

  it("never takes another name's slot", () => {
    expect(uniqueName(["Chat 2"], "Chat")).toBe("Chat");
  });
});

describe("conversation and chat conversion", () => {
  it("takes the main head path from root to head", () => {
    const golden = mustParse(goldenText());
    const conversation = conversationFromChat(golden);
    expect(conversation.id).toBe(golden.id);
    expect(conversation.title).toBe(golden.title);
    expect(conversation.model).toEqual({ provider: "anthropic", id: "claude-haiku-5-5" });
    expect(conversation.messages.map((message) => message.id)).toEqual([
      "msg-1",
      "msg-2",
      "msg-3",
      "msg-4",
    ]);
  });

  it("links each message to the one before it and heads at the last", () => {
    const golden = mustParse(goldenText());
    const conversation = conversationFromChat(golden);
    const chat = chatFromConversation({
      id: golden.id,
      title: golden.title,
      createdAt: golden.createdAt,
      updatedAt: golden.updatedAt,
      model: golden.threads[0]!.model,
      messages: conversation.messages,
      receipts: golden.receipts,
    });

    expect(chat.grapple).toBe(2);
    expect(chat.threads).toHaveLength(1);
    expect(chat.threads[0]).toMatchObject({ id: "main", name: "main", head: "msg-4" });
    expect(chat.messages.map((message) => message.parentId)).toEqual([
      null,
      "msg-1",
      "msg-2",
      "msg-3",
    ]);
    const reparsed = mustParse(serialized(chat));
    expect(reparsed.messages).toEqual(chat.messages);
    expect(reparsed.receipts).toEqual(chat.receipts);
  });
});
