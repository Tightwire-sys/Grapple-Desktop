import { describe, expect, it } from "vitest";
import {
  TOOL_LIST_MAX_ENTRIES,
  TOOL_READ_DEFAULT_LINES,
  TOOL_READ_MAX_CHARS,
  TOOL_SEARCH_LINE_MAX,
  TOOL_SEARCH_MAX_FILE_BYTES,
  TOOL_SEARCH_MAX_HITS,
  TOOL_SEARCH_SCAN_MAX,
} from "./config";
import { parseResult } from "./tools/envelope";
import {
  TOOL_DEFINITIONS,
  anthropicTools,
  deepseekTools,
  ollamaTools,
  openRouterTools,
} from "./tools/definitions";
import {
  commitPreparedRemember,
  commitPreparedWrite,
  executeReadTool,
  prepareRememberTool,
  prepareWriteTool,
} from "./tools/execute";
import type { ToolHost } from "./tools/execute";
import { buildAnthropicRequest } from "./providers/anthropic";
import { buildOpenRouterRequest } from "./providers/openrouter";
import { buildOllamaRequest } from "./providers/ollama";
import { buildDeepSeekRequest } from "./providers/deepseek";
import { runReply } from "./run-reply";
import type { ReplyDeps } from "./run-reply";
import type { SendEvent, SendRequest } from "./providers/send-events";
import type { Conversation, Receipt } from "./types";

const NOW = "2026-12-16T10:00:00.000Z";
const encoder = new TextEncoder();

function memoryHost(
  files: Record<string, string>,
  overrides: Partial<ToolHost> = {},
): ToolHost & { files: Record<string, string>; writes: Array<{ path: string; text: string }> } {
  const entries = new Map(Object.entries(files));
  const writes: Array<{ path: string; text: string }> = [];
  let memory = "";
  const host: ToolHost & { files: Record<string, string>; writes: typeof writes } = {
    files,
    writes,
    project: "Thesis",
    list: async (dir) => {
      const prefix = dir.length > 0 ? `${dir}/` : "";
      const folders = new Set<string>();
      const out: Array<{ name: string; kind: "folder" | "chat" | "about" | "other" }> = [];
      for (const path of entries.keys()) {
        if (!path.startsWith(prefix)) continue;
        const rest = path.slice(prefix.length);
        if (rest.length === 0) continue;
        const slash = rest.indexOf("/");
        if (slash !== -1) {
          folders.add(rest.slice(0, slash));
          continue;
        }
        out.push({
          name: rest,
          kind: rest.endsWith(".grapple.json")
            ? "chat"
            : rest === "about.md"
              ? "about"
              : "other",
        });
      }
      for (const name of folders) out.push({ name, kind: "folder" });
      return out;
    },
    read: async (path) => {
      const text = entries.get(path);
      if (text === undefined) throw new Error("No such file.");
      return text;
    },
    write: async (path, contents) => {
      writes.push({ path, text: contents });
      entries.set(path, contents);
      host.files[path] = contents;
    },
    trash: async (path) => {
      entries.delete(path);
      return `${path}.1`;
    },
    undoPut: async () => {},
    undoGet: async () => "",
    permission: async () => "allow",
    memoryRead: async () => memory,
    memoryWrite: async (contents) => {
      memory = contents;
    },
    ...overrides,
  };
  return host;
}

function errorOf(content: string) {
  const parsed = parseResult(content);
  expect(parsed.status).toBe("error");
  expect(parsed.hasSeparator).toBe(false);
  return parsed;
}

async function drain(
  generator: AsyncGenerator<unknown, Receipt, void>,
): Promise<{ events: Array<{ type: string; [key: string]: unknown }>; receipt: Receipt }> {
  const events: Array<{ type: string; [key: string]: unknown }> = [];
  for (;;) {
    const next = await generator.next();
    if (next.done) return { events, receipt: next.value };
    events.push(next.value as { type: string; [key: string]: unknown });
  }
}

function toolStream(calls: Array<{ id: string; name: string; input: unknown }>, text = ""): string {
  const parts = [
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","usage":{"input_tokens":5}}}\n\n',
  ];
  let index = 0;
  if (text.length > 0) {
    parts.push(
      `event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n`,
      `event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":${JSON.stringify(text)}}}\n\n`,
      'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
    );
    index = 1;
  }
  for (const call of calls) {
    const json = JSON.stringify(call.input);
    parts.push(
      `event: content_block_start\ndata: {"type":"content_block_start","index":${index},"content_block":{"type":"tool_use","id":${JSON.stringify(call.id)},"name":${JSON.stringify(call.name)},"input":{}}}\n\n`,
      `event: content_block_delta\ndata: {"type":"content_block_delta","index":${index},"delta":{"type":"input_json_delta","partial_json":${JSON.stringify(json)}}}\n\n`,
      `event: content_block_stop\ndata: {"type":"content_block_stop","index":${index}}\n\n`,
    );
    index += 1;
  }
  parts.push(
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":4}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  );
  return parts.join("");
}

function textStream(text: string): string {
  return [
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_2","usage":{"input_tokens":5}}}\n\n',
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
    `event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":${JSON.stringify(text)}}}\n\n`,
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":2}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ].join("");
}

function makeDeps(send: ReplyDeps["send"], overrides: Partial<ReplyDeps> = {}): ReplyDeps {
  let id = 0;
  return {
    now: () => NOW,
    sleep: async () => {},
    newId: () => `id-${++id}`,
    send,
    ...overrides,
  };
}

describe("stage 41: every error code", () => {
  it("PATH_OUTSIDE", async () => {
    const host = memoryHost({});
    const outcome = await executeReadTool("read_file", { path: "../secret.md" }, "Thesis", host);
    expect(outcome.result.isError).toBe(true);
    const parsed = errorOf(outcome.result.content);
    expect(parsed.code).toBe("PATH_OUTSIDE");
    expect(parsed.reason).toBe("Paths stay inside this project.");
    expect(parsed.hint).toBe("Use a path relative to the project root.");
  });

  it("CHAT_FILE", async () => {
    const host = memoryHost({ "Thesis/Chat.grapple.json": "{}" });
    const outcome = await executeReadTool("read_file", { path: "Chat.grapple.json" }, "Thesis", host);
    const parsed = errorOf(outcome.result.content);
    expect(parsed.code).toBe("CHAT_FILE");
    expect(parsed.reason).toBe("Chats aren't open to tools.");
    expect(parsed.hint).toBe("Work with notes and text files instead.");
  });

  it("NOT_TEXT hints at the extensions that work", async () => {
    const host = memoryHost({ "Thesis/image.png": "binary" });
    const outcome = await executeReadTool("read_file", { path: "image.png" }, "Thesis", host);
    const parsed = errorOf(outcome.result.content);
    expect(parsed.code).toBe("NOT_TEXT");
    expect(parsed.reason).toBe("Only text files can be used with tools.");
    expect(parsed.hint).toBe("Use a text file, or a PDF (.pdf) or Word (.docx) file.");
  });

  it("NOT_FOUND", async () => {
    const host = memoryHost({});
    const outcome = await executeReadTool("read_file", { path: "missing.md" }, "Thesis", host);
    const parsed = errorOf(outcome.result.content);
    expect(parsed.code).toBe("NOT_FOUND");
    expect(parsed.reason).toBe("That file doesn't exist.");
    expect(parsed.hint).toBe("Call list_files to see what's there.");
  });

  it("EXISTS", async () => {
    const host = memoryHost({ "Thesis/notes.md": "hello" });
    const outcome = await prepareWriteTool(
      "create_file",
      { path: "notes.md", content: "again" },
      "Thesis",
      host,
    );
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    const parsed = errorOf(outcome.result.content);
    expect(parsed.code).toBe("EXISTS");
    expect(parsed.reason).toBe("That file already exists.");
    expect(parsed.hint).toBe(
      "Use edit_file for a small change, or replace_file to rewrite it.",
    );
  });

  it("replace_file returns NOT_FOUND with the create_file hint for a missing file", async () => {
    const host = memoryHost({});
    const outcome = await prepareWriteTool(
      "replace_file",
      { path: "notes/missing.md", content: "new text" },
      "Thesis",
      host,
    );
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    const parsed = errorOf(outcome.result.content);
    expect(parsed.code).toBe("NOT_FOUND");
    expect(parsed.reason).toBe("That file doesn't exist.");
    expect(parsed.hint).toBe("Use create_file for a new file.");
  });

  it("NO_MATCH with the closest line and its two lines of context", async () => {
    const file = [
      "row one",
      "row two",
      "  the quick brown fox jumps  ",
      "row four",
      "row five",
      "row six",
    ].join("\n");
    const host = memoryHost({ "Thesis/notes/plan.md": file });
    const outcome = await prepareWriteTool(
      "edit_file",
      { path: "notes/plan.md", old_text: "the quick brwn fox jumps", new_text: "changed" },
      "Thesis",
      host,
    );
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    const parsed = errorOf(outcome.result.content);
    expect(parsed.code).toBe("NO_MATCH");
    expect(parsed.reason).toBe("old_text wasn't found in notes/plan.md.");
    expect(parsed.hint).toBe(
      [
        "Closest match at line 3:",
        "row one",
        "row two",
        "  the quick brown fox jumps  ",
        "row four",
        "row five",
        "  3:   the quick brown fox jumps  ",
        "Copy the exact text, including spaces.",
      ].join("\n"),
    );
  });

  it("AMBIGUOUS_MATCH with count and line numbers", async () => {
    const host = memoryHost({
      "Thesis/notes/plan.md": "alpha\nold\nbeta\nold\ngamma\nold\n",
    });
    const outcome = await prepareWriteTool(
      "edit_file",
      { path: "notes/plan.md", old_text: "old", new_text: "new" },
      "Thesis",
      host,
    );
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    const parsed = errorOf(outcome.result.content);
    expect(parsed.code).toBe("AMBIGUOUS_MATCH");
    expect(parsed.reason).toBe("old_text matched 3 places in notes/plan.md (lines 2, 4, 6).");
    expect(parsed.hint).toBe(
      [
        "  2: old",
        "  4: old",
        "  6: old",
        "Add 2 or 3 surrounding lines to old_text so it matches once.",
      ].join("\n"),
    );
  });

  it("BAD_RANGE for a start past the end or end before start", async () => {
    const host = memoryHost({ "Thesis/notes.md": "a\nb\nc" });
    const past = await executeReadTool(
      "read_file",
      { path: "notes.md", start_line: 4 },
      "Thesis",
      host,
    );
    const parsed = errorOf(past.result.content);
    expect(parsed.code).toBe("BAD_RANGE");
    expect(parsed.reason).toBe("notes.md has 3 lines.");
    expect(parsed.hint).toBe("Ask for lines inside 1-3.");

    const reversed = await executeReadTool(
      "read_file",
      { path: "notes.md", start_line: 2, end_line: 1 },
      "Thesis",
      host,
    );
    expect(errorOf(reversed.result.content).code).toBe("BAD_RANGE");
  });

  it("TOO_LONG, DUPLICATE and MEMORY_OFF for remember", async () => {
    const host = memoryHost({});
    const tooLong = await prepareRememberTool(
      { fact: "x".repeat(281) },
      host,
      false,
    );
    expect(tooLong.ok).toBe(false);
    if (!tooLong.ok) {
      const parsed = errorOf(tooLong.result.content);
      expect(parsed.code).toBe("TOO_LONG");
      expect(parsed.reason).toBe("Keep it under 280 characters.");
      expect(parsed.hint).toBeUndefined();
    }

    const duplicateHost = memoryHost({});
    const existing = await commitPreparedRemember(
      { ok: true, kind: "remember", name: "remember", fact: "I prefer metric units.", modelPath: "" },
      duplicateHost,
    );
    expect(existing.state).toBe("done");
    const duplicate = await prepareRememberTool(
      { fact: "  i prefer metric units.  " },
      duplicateHost,
      false,
    );
    expect(duplicate.ok).toBe(false);
    if (!duplicate.ok) {
      const parsed = errorOf(duplicate.result.content);
      expect(parsed.code).toBe("DUPLICATE");
      expect(parsed.reason).toBe("Already remembered.");
      expect(parsed.hint).toBeUndefined();
    }

    const off = await prepareRememberTool({ fact: "I use Firefox." }, host, true);
    expect(off.ok).toBe(false);
    if (!off.ok) {
      const parsed = errorOf(off.result.content);
      expect(parsed.code).toBe("MEMORY_OFF");
      expect(parsed.reason).toBe("Memory is off in this chat.");
      expect(parsed.hint).toBeUndefined();
    }
  });

  it("DENIED through the reply loop", async () => {
    const host = memoryHost({ "Thesis/notes.md": "one" }, { permission: async () => "deny" });
    const bodies: string[] = [];
    const streams = [
      toolStream([{ id: "call_1", name: "create_file", input: { path: "new.md", content: "hi" } }]),
      textStream("Okay."),
    ];
    const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
      const index = bodies.length;
      bodies.push(request.body);
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 200, requestId: `req_${index + 1}` });
      onEvent({ type: "chunk", bytes: encoder.encode(streams[index] ?? "") });
      onEvent({ type: "end" });
    };
    const conversation: Conversation = {
      id: "c1",
      title: "Deny",
      model: { provider: "anthropic", id: "claude-opus-5-5" },
      tools: { files: true },
      messages: [{ id: "u1", role: "user", text: "Make a file", createdAt: NOW }],
    };
    await drain(runReply(conversation, makeDeps(send, { tools: host })));
    const second = JSON.parse(bodies[1]!) as {
      messages: Array<{ role: string; content: unknown }>;
    };
    const toolResult = (second.messages[2]?.content as Array<Record<string, unknown>>)[0];
    expect(toolResult?.is_error).toBe(true);
    const parsed = errorOf(toolResult?.content as string);
    expect(parsed.code).toBe("DENIED");
    expect(parsed.reason).toBe("The person denied this change.");
    expect(parsed.hint).toBe("Ask them before trying again.");
  });

  it("EMPTY_QUERY", async () => {
    const host = memoryHost({});
    const outcome = await executeReadTool("search_files", { query: "   " }, "Thesis", host);
    const parsed = errorOf(outcome.result.content);
    expect(parsed.code).toBe("EMPTY_QUERY");
    expect(parsed.reason).toBe("The query is empty.");
    expect(parsed.hint).toBeUndefined();
  });
});

describe("stage 41: search_files in core", () => {
  it("formats hits, enforces the cap and validates the path", async () => {
    const hits = Array.from({ length: 30 }, (_, index) => ({
      path: `notes/f${String(index).padStart(2, "0")}.md`,
      line: 2,
      text: `Zotero ${index}`,
    }));
    const host = memoryHost({}, {
      search: async (root, path, query) => {
        expect(root).toBe("Thesis");
        expect(path).toBe("notes");
        expect(query).toBe("zotero");
        return { hits, stopped: false };
      },
    });
    const outcome = await executeReadTool(
      "search_files",
      { query: "zotero", path: "notes" },
      "Thesis",
      host,
    );
    expect(outcome.result.isError).toBe(false);
    const parsed = parseResult(outcome.result.content);
    expect(parsed.status).toBe("truncated");
    expect(parsed.meta).toBe(`hits=${TOOL_SEARCH_MAX_HITS}/30`);
    expect(parsed.payload.split("\n").slice(0, 2)).toEqual([
      "notes/f00.md:2: Zotero 0",
      "notes/f01.md:2: Zotero 1",
    ]);
    expect(parsed.payload).toContain("Hits by folder:\nnotes/  30");

    const badPath = await executeReadTool(
      "search_files",
      { query: "zotero", path: "../outside" },
      "Thesis",
      host,
    );
    expect(errorOf(badPath.result.content).code).toBe("PATH_OUTSIDE");

    const chatPath = await executeReadTool(
      "search_files",
      { query: "zotero", path: "Chat.grapple.json" },
      "Thesis",
      host,
    );
    expect(errorOf(chatPath.result.content).code).toBe("CHAT_FILE");
  });

  it("reports missing search folders as NOT_FOUND", async () => {
    const host = memoryHost({}, {
      search: async () => {
        throw new Error("nope");
      },
    });
    const outcome = await executeReadTool(
      "search_files",
      { query: "x", path: "missing" },
      "Thesis",
      host,
    );
    const parsed = errorOf(outcome.result.content);
    expect(parsed.code).toBe("NOT_FOUND");
    expect(parsed.reason).toBe("That file doesn't exist.");
    expect(parsed.hint).toBe("Call list_files to see what's there.");
  });

  it("runs search_files from the reply loop and sends the hits back to the model", async () => {
    const host = memoryHost({}, {
      search: async () => ({
        hits: [{ path: "notes/plan.md", line: 7, text: "I use Zotero." }],
        stopped: false,
      }),
    });
    const bodies: string[] = [];
    const streams = [
      toolStream([{ id: "call_1", name: "search_files", input: { query: "Zotero" } }]),
      textStream("Found it."),
    ];
    const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
      const index = bodies.length;
      bodies.push(request.body);
      onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
      onEvent({ type: "head", status: 200, requestId: `req_${index + 1}` });
      onEvent({ type: "chunk", bytes: encoder.encode(streams[index] ?? "") });
      onEvent({ type: "end" });
    };
    const conversation: Conversation = {
      id: "c1",
      title: "Search",
      model: { provider: "anthropic", id: "claude-opus-5-5" },
      tools: { files: true },
      messages: [{ id: "u1", role: "user", text: "find Zotero", createdAt: NOW }],
    };
    const { receipt } = await drain(runReply(conversation, makeDeps(send, { tools: host })));
    expect(receipt.calls).toHaveLength(2);
    const second = JSON.parse(bodies[1]!) as {
      messages: Array<{ role: string; content: unknown }>;
    };
    const toolResult = (second.messages[2]?.content as Array<Record<string, unknown>>)[0];
    const parsed = parseResult(toolResult?.content as string);
    expect(parsed.status).toBe("ok");
    expect(parsed.payload).toBe("notes/plan.md:7: I use Zotero.");
  });
});

describe("stage 41: list_files caps and order", () => {
  it("lists folders first by name and caps at 200 entries with the footer", async () => {
    const entries: Array<{ name: string; kind: "folder" | "chat" | "about" | "other" }> = [
      { name: "zeta", kind: "folder" },
      { name: "Alpha", kind: "folder" },
      { name: "beta", kind: "folder" },
      ...Array.from({ length: 428 }, (_, index) => ({
        name: `file-${String(index).padStart(3, "0")}.md`,
        kind: "other" as const,
      })),
    ];
    expect(entries.length).toBe(431);
    const host = memoryHost({}, { list: async () => entries });
    const outcome = await executeReadTool("list_files", {}, "Thesis", host);
    const parsed = parseResult(outcome.result.content);
    expect(parsed.status).toBe("truncated");
    expect(parsed.meta).toBe(`entries=${TOOL_LIST_MAX_ENTRIES}/431`);
    const lines = parsed.payload.split("\n");
    expect(lines.slice(0, 3)).toEqual(["Alpha/", "beta/", "zeta/"]);
    expect(lines[200]).toBe("(+231 more; pass a deeper path to narrow)");
    expect(lines).toHaveLength(201);
  });

  it("marks a small listing ok with shown/total meta", async () => {
    const host = memoryHost({ "Thesis/notes/a.md": "", "Thesis/b.md": "" });
    const outcome = await executeReadTool("list_files", {}, "Thesis", host);
    const parsed = parseResult(outcome.result.content);
    expect(parsed.status).toBe("ok");
    expect(parsed.meta).toBe("entries=2/2");
    expect(parsed.payload).toBe("b.md\nnotes/".replace("b.md\nnotes/", "notes/\nb.md"));
  });
});

describe("stage 41: list_files chats filter", () => {
  it("lists chats in project folders but hides them in Chats and its subfolders, with matching counts", async () => {
    const host = memoryHost({
      "Thesis/notes/note.md": "hi",
      "Thesis/notes/project.grapple.json": "{}",
      "Thesis/Chats/keep.md": "hi",
      "Thesis/Chats/Chat.grapple.json": "{}",
      "Thesis/Chats/sub/note.md": "hi",
      "Thesis/Chats/sub/Other.grapple.json": "{}",
    });
    const notes = await executeReadTool("list_files", { path: "notes" }, "Thesis", host);
    const notesParsed = parseResult(notes.result.content);
    expect(notesParsed.status).toBe("ok");
    expect(notesParsed.meta).toBe("entries=2/2");
    expect(notesParsed.payload).toBe("note.md\nproject.grapple.json");

    const chats = await executeReadTool("list_files", { path: "Chats" }, "Thesis", host);
    const chatsParsed = parseResult(chats.result.content);
    expect(chatsParsed.status).toBe("ok");
    expect(chatsParsed.meta).toBe("entries=2/2");
    expect(chatsParsed.payload).toBe("sub/\nkeep.md");

    const sub = await executeReadTool("list_files", { path: "Chats/sub" }, "Thesis", host);
    const subParsed = parseResult(sub.result.content);
    expect(subParsed.status).toBe("ok");
    expect(subParsed.meta).toBe("entries=1/1");
    expect(subParsed.payload).toBe("note.md");
  });
});

describe("stage 41: read_file ranges and caps", () => {
  it("returns 500 lines by default with exact meta and no line numbers", async () => {
    const lines = Array.from({ length: 1840 }, (_, index) => `row ${index + 1}`);
    const host = memoryHost({ "Thesis/long.md": lines.join("\n") });
    const first = await executeReadTool("read_file", { path: "long.md" }, "Thesis", host);
    const parsed = parseResult(first.result.content);
    expect(parsed.status).toBe("truncated");
    expect(parsed.meta).toBe("lines=1-500/1840");
    expect(parsed.payload.split("\n")).toHaveLength(TOOL_READ_DEFAULT_LINES);
    expect(parsed.payload.startsWith("row 1\nrow 2\n")).toBe(true);
    expect(parsed.payload.endsWith("row 500")).toBe(true);

    const next = await executeReadTool(
      "read_file",
      { path: "long.md", start_line: 501 },
      "Thesis",
      host,
    );
    const nextParsed = parseResult(next.result.content);
    expect(nextParsed.status).toBe("truncated");
    expect(nextParsed.meta).toBe("lines=501-1000/1840");
    expect(nextParsed.payload.startsWith("row 501")).toBe(true);
  });

  it("returns ok when the range reaches the end, and honors an explicit end_line", async () => {
    const host = memoryHost({ "Thesis/notes.md": "a\nb\nc\nd\ne" });
    const whole = await executeReadTool("read_file", { path: "notes.md" }, "Thesis", host);
    const parsed = parseResult(whole.result.content);
    expect(parsed.status).toBe("ok");
    expect(parsed.meta).toBe("lines=1-5/5");
    expect(parsed.payload).toBe("a\nb\nc\nd\ne");

    const middle = await executeReadTool(
      "read_file",
      { path: "notes.md", start_line: 2, end_line: 3 },
      "Thesis",
      host,
    );
    const middleParsed = parseResult(middle.result.content);
    expect(middleParsed.status).toBe("truncated");
    expect(middleParsed.meta).toBe("lines=2-3/5");
    expect(middleParsed.payload).toBe("b\nc");

    const tail = await executeReadTool(
      "read_file",
      { path: "notes.md", start_line: 4 },
      "Thesis",
      host,
    );
    const tailParsed = parseResult(tail.result.content);
    expect(tailParsed.status).toBe("ok");
    expect(tailParsed.meta).toBe("lines=4-5/5");
    expect(tailParsed.payload).toBe("d\ne");
  });

  it("never returns more than 500 lines even when a larger range is asked for", async () => {
    const lines = Array.from({ length: 1200 }, (_, index) => `row ${index + 1}`);
    const host = memoryHost({ "Thesis/long.md": lines.join("\n") });
    const outcome = await executeReadTool(
      "read_file",
      { path: "long.md", start_line: 1, end_line: 1000 },
      "Thesis",
      host,
    );
    const parsed = parseResult(outcome.result.content);
    expect(parsed.status).toBe("truncated");
    expect(parsed.meta).toBe("lines=1-500/1200");
    expect(parsed.payload.split("\n")).toHaveLength(500);
  });

  it("cuts at a line break when the character cap is reached", async () => {
    const lines = Array.from({ length: 150 }, (_, index) =>
      String(index + 1).padStart(4, "0") + "x".repeat(996),
    );
    const content = lines.join("\n");
    const host = memoryHost({ "Thesis/big.txt": content });
    const outcome = await executeReadTool("read_file", { path: "big.txt" }, "Thesis", host);
    const parsed = parseResult(outcome.result.content);
    expect(parsed.status).toBe("truncated");
    expect(parsed.payload.length).toBeLessThanOrEqual(TOOL_READ_MAX_CHARS);
    expect(parsed.payload).toBe(lines.slice(0, 99).join("\n"));
    expect(parsed.payload.split("\n")).toHaveLength(99);
    expect(parsed.meta).toBe("lines=1-99/150");
  });
});

describe("stage 41: write and remember success envelopes", () => {
  it("returns the diff payload with 3 lines of context and never the whole file", async () => {
    const lines = Array.from({ length: 25 }, (_, index) => `row ${String(index + 1).padStart(2, "0")}`);
    const host = memoryHost({ "Thesis/notes.md": lines.join("\n") });
    const prepared = await prepareWriteTool(
      "edit_file",
      { path: "notes.md", old_text: "row 12", new_text: "changed 12" },
      "Thesis",
      host,
    );
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    const committed = await commitPreparedWrite(prepared, host, "a".repeat(32));
    expect(committed.state).toBe("done");
    const parsed = parseResult(committed.result.content);
    expect(parsed.status).toBe("ok");
    expect(parsed.hasSeparator).toBe(true);
    expect(parsed.payload).toContain("-row 12");
    expect(parsed.payload).toContain("+changed 12");
    expect(parsed.payload).toContain(" row 09");
    expect(parsed.payload).toContain(" row 15");
    expect(parsed.payload).not.toContain("row 01");
    expect(parsed.payload).not.toContain("row 25");
  });

  it("returns the saved line from remember", async () => {
    const host = memoryHost({});
    const prepared = await prepareRememberTool(
      { fact: "I prefer  metric   units." },
      host,
      false,
    );
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    expect(prepared.fact).toBe("I prefer  metric   units.");
    const committed = await commitPreparedRemember(prepared, host);
    const parsed = parseResult(committed.result.content);
    expect(parsed.status).toBe("ok");
    expect(parsed.payload).toBe("- I prefer  metric   units.");
  });

  it("replaces the whole file and returns its diff in the envelope", async () => {
    const host = memoryHost({ "Thesis/notes.md": "old one\nold two\n" });
    const prepared = await prepareWriteTool(
      "replace_file",
      { path: "notes.md", content: "new one\nnew two\n" },
      "Thesis",
      host,
    );
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    expect(prepared.storeUndo).toBe(true);
    const committed = await commitPreparedWrite(prepared, host, "c".repeat(32));
    expect(committed.state).toBe("done");
    expect(host.files["Thesis/notes.md"]).toBe("new one\nnew two\n");
    const parsed = parseResult(committed.result.content);
    expect(parsed.status).toBe("ok");
    expect(parsed.payload).toContain("-old one");
    expect(parsed.payload).toContain("+new one");
    expect(parsed.payload).toContain("-old two");
    expect(parsed.payload).toContain("+new two");
  });

  it("returns ok envelopes for create_file and update_about", async () => {
    const host = memoryHost({ "Thesis/about.md": "old" });
    const created = await prepareWriteTool(
      "create_file",
      { path: "new.md", content: "hello\n" },
      "Thesis",
      host,
    );
    expect(created.ok).toBe(true);
    if (created.ok) {
      const committed = await commitPreparedWrite(created, host, null);
      const parsed = parseResult(committed.result.content);
      expect(parsed.status).toBe("ok");
      expect(parsed.payload).toContain("+hello");
    }
    const about = await prepareWriteTool(
      "update_about",
      { content: "new about" },
      "Thesis",
      host,
    );
    expect(about.ok).toBe(true);
    if (about.ok) {
      const committed = await commitPreparedWrite(about, host, "b".repeat(32));
      const parsed = parseResult(committed.result.content);
      expect(parsed.status).toBe("ok");
      expect(parsed.payload).toContain("-old");
      expect(parsed.payload).toContain("+new about");
    }
  });
});

describe("stage 41: tool definitions and schemas", () => {
  const expected: Record<string, string> = {
    list_files:
      "List the files and folders in one project folder. Don't use this to find text inside files; use search_files. Lists at most 200 entries.",
    read_file:
      "Read lines from a text file in the project, 500 lines at a time by default. Don't use this to look for a word across files; use search_files. Returns at most 500 lines and 100,000 characters per call; long lines are not cut. For PDF and Word files, use start_page and end_page.",
    create_file:
      "Create a new text file in the project. Don't use this to change a file that exists; use edit_file. The person sees and approves each change before it's saved.",
    create_document:
      "Make a Word document (.docx) or a PDF (.pdf) in the project from Markdown. The path's ending picks the format; make only the format the person asked for, and Word if they didn't say. Grapple keeps your Markdown inside the document, so read_file on it later returns that Markdown, and edit_file or replace_file on the document's own path changes it. Supported: headings, paragraphs, bold, italic, inline code, links, bullet and numbered lists, block quotes, code blocks, tables and horizontal rules. The person sees and approves each change before it's saved.",
    edit_file:
      "Replace old_text with new_text in a text file; old_text must match exactly once. Don't use this to make a new file; use create_file. On a Word document or PDF that Grapple made, this changes its Markdown and rebuilds it. The person sees and approves each change before it's saved.",
    update_about:
      "Replace this folder's about.md: the instructions Grapple sends at the start of every chat in this folder. For a small change, use edit_file on about.md. Don't use this for facts about the person; use remember. The person sees and approves each change before it's saved.",
    remember:
      "Save one short, lasting fact about the person to Grapple memory. Use it only when they ask you to remember something, or state a lasting preference. Use save_note for anything longer, or something tied to a topic, such as a project's decisions, a recipe or a person's preferences on one subject. The person sees and approves each change before it's saved. All saved facts are sent with every chat; nothing is dropped automatically. The person can view, edit and delete facts in the Memory tab.",
    recall:
      "Look up notes in Grapple memory by search. Returns the matching notes with their full text. Use recall when the person's message touches a note in the index, before answering.",
    save_note:
      "Save a titled note to Grapple memory with keywords. Use it for anything longer than one short fact, or something tied to a topic, such as a project's decisions, a recipe or a person's preferences on one subject. Creates a note, or replaces the note with that exact title. The person sees and approves each change before it's saved.",
    create_theme:
      "Make a Grapple color theme and switch to it. Use it only when the person asks for a theme or a new look for Grapple. A theme has a dark and a light set of colors. Use the name of a theme the person made to replace it. Aim for a contrast of at least 7 for text, and 4.5 for textMuted, textFaint, accent, good, warning and error, against background, panel and card. The person sees and approves the theme before it's saved.",
    save_skill:
      "Save a skill: instructions that you and other models can follow in later chats. Use it only when the person asks you to make or change a skill. To change one, read it with load_skill first, then send the whole new text under the same name. Don't use this for facts about the person (remember) or notes (save_note). The person sees and approves the full text before it's saved.",
    search_files:
      "Find lines in the project's text, PDF and Word files. Give a few key words: any of them can match, and the files that fit best come first. Set regex to true to use a regular expression instead, checked one line at a time, with files in path order. Don't use this to read a whole file; use read_file. Returns at most 25 matching lines, each cut to 160 characters, and skips files over 1 MB. PDF and Word files can be up to 50 MB, and their results show a page, such as p3, instead of a line number.",
    replace_file:
      "Replace the whole text of an existing file in the project. Don't use this for a small change; use edit_file. On a Word document or PDF that Grapple made, this changes its Markdown and rebuilds it. The person sees and approves each change before it's saved.",
    render_page:
      "Look at one page of a PDF, or at an image file, as a picture. Use it to check layout, formatting, charts or scanned pages; use read_file for the text. Pages are rendered at most 1568 pixels on the long side.",
  };

  it("uses the exact descriptions and names, with render_page appended after replace_file", () => {
    expect(TOOL_DEFINITIONS.map((tool) => tool.name)).toEqual([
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
      "render_page",
    ]);
    const last = TOOL_DEFINITIONS[TOOL_DEFINITIONS.length - 1]!;
    const schema = last.input_schema as {
      properties: Record<string, unknown>;
      required: string[];
    };
    expect(last.name).toBe("render_page");
    expect(Object.keys(schema.properties)).toEqual(["path", "page"]);
    expect(schema.required).toEqual(["path"]);
    const replace = TOOL_DEFINITIONS[TOOL_DEFINITIONS.length - 2]!;
    expect(replace.name).toBe("replace_file");
    const replaceSchema = replace.input_schema as {
      properties: Record<string, unknown>;
      required: string[];
    };
    expect(Object.keys(replaceSchema.properties)).toEqual(["path", "content"]);
    expect(replaceSchema.required).toEqual(["path", "content"]);
    for (const tool of TOOL_DEFINITIONS) {
      expect(tool.description, tool.name).toBe(expected[tool.name]);
    }
    expect(JSON.stringify(anthropicTools())).toBe(JSON.stringify(anthropicTools()));
    expect(JSON.stringify(ollamaTools())).toBe(JSON.stringify(openRouterTools()));
    expect(JSON.stringify(deepseekTools())).toBe(JSON.stringify(openRouterTools()));
  });

  it("uses the exact new parameter descriptions", () => {
    const byName = new Map(TOOL_DEFINITIONS.map((tool) => [tool.name, tool]));
    const read = byName.get("read_file")!.input_schema as {
      properties: Record<string, { description: string }>;
    };
    expect(read.properties.path?.description).toBe("A text file relative to the project root.");
    expect(read.properties.start_line?.description).toBe("First line to read, counting from 1.");
    expect(read.properties.end_line?.description).toBe("Last line to read, inclusive.");
    const search = byName.get("search_files")!.input_schema as {
      properties: Record<string, { description: string }>;
    };
    expect(search.properties.query?.description).toBe(
      "The words to look for, or a regular expression when regex is true; case doesn't matter.",
    );
    expect(search.properties.path?.description).toBe(
      "A folder relative to the project root. Omit to search everything.",
    );
  });

  it("keeps every schema small and flat", () => {
    for (const tool of TOOL_DEFINITIONS) {
      const schema = tool.input_schema as {
        type: string;
        properties: Record<string, { type: string }>;
        required: string[];
      };
      expect(schema.type, tool.name).toBe("object");
      const keys = Object.keys(schema.properties);
      expect(keys.length, tool.name).toBeGreaterThanOrEqual(1);
      expect(keys.length, tool.name).toBeLessThanOrEqual(5);
      for (const key of keys) {
        expect(["string", "integer", "boolean"], `${tool.name}.${key}`).toContain(
          schema.properties[key]?.type,
        );
      }
      expect(schema.required.every((key) => keys.includes(key)), tool.name).toBe(true);
      // list_files(path?) keeps its optional path and edit_file/save_note/create_theme keep
      // their three required fields; every other tool must require 1 or 2 parameters.
      if (
        tool.name !== "list_files" &&
        tool.name !== "edit_file" &&
        tool.name !== "save_note" &&
        tool.name !== "create_theme" &&
        tool.name !== "save_skill"
      ) {
        expect(schema.required.length, tool.name).toBeGreaterThanOrEqual(1);
        expect(schema.required.length, tool.name).toBeLessThanOrEqual(2);
      }
    }
  });

  it("sends the same tool definitions on every provider", () => {
    const messages = [{ id: "u1", role: "user" as const, text: "Hi", createdAt: NOW }];
    const anthropic = buildAnthropicRequest({
      model: "claude-opus-5-5",
      messages,
      tools: true,
      vision: true,
    });
    expect(anthropic.ok).toBe(true);
    if (anthropic.ok) {
      const body = JSON.parse(anthropic.request.body) as {
        tools: Array<{ name: string; description: string; input_schema: unknown }>;
      };
      expect(body.tools).toEqual(
        TOOL_DEFINITIONS.map((tool) => ({
          name: tool.name,
          description: tool.description,
          input_schema: tool.input_schema,
        })),
      );
    }
    for (const builder of [
      buildOpenRouterRequest,
      buildDeepSeekRequest,
    ]) {
      const built = builder({ model: "x", messages, tools: true, vision: true });
      expect(built.ok).toBe(true);
      if (built.ok) {
        const body = JSON.parse(built.request.body) as {
          tools: Array<{ type: string; function: { name: string; description: string; parameters: unknown } }>;
        };
        expect(body.tools).toEqual(
          TOOL_DEFINITIONS.map((tool) => ({
            type: "function",
            function: {
              name: tool.name,
              description: tool.description,
              parameters: tool.input_schema,
            },
          })),
        );
      }
    }
    const ollama = buildOllamaRequest({
      provider: "ollama",
      model: "qwen3:8b",
      messages,
      tools: true,
      vision: true,
    });
    expect(ollama.ok).toBe(true);
    if (ollama.ok) {
      const body = JSON.parse(ollama.request.body) as {
        tools: Array<{ type: string; function: { name: string } }>;
      };
      expect(body.tools.map((tool) => tool.function.name)).toEqual(
        TOOL_DEFINITIONS.map((tool) => tool.name),
      );
    }
  });
});

describe("stage 41: definition limits", () => {
  it("holds the new caps in config", () => {
    expect(TOOL_LIST_MAX_ENTRIES).toBe(200);
    expect(TOOL_READ_DEFAULT_LINES).toBe(500);
    expect(TOOL_SEARCH_MAX_FILE_BYTES).toBe(1_000_000);
    expect(TOOL_SEARCH_SCAN_MAX).toBe(500);
    expect(TOOL_SEARCH_MAX_HITS).toBe(25);
    expect(TOOL_SEARCH_LINE_MAX).toBe(160);
  });
});

