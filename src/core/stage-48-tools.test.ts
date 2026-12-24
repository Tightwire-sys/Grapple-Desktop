import { describe, expect, it } from "vitest";
import {
  TOOL_EDIT_SHOW_MATCHES,
  TOOL_LIST_MAX_ENTRIES,
  TOOL_READ_DEFAULT_LINES,
  TOOL_READ_MAX_CHARS,
  TOOL_SEARCH_LINE_MAX,
  TOOL_SEARCH_MAX_FILE_BYTES,
  TOOL_SEARCH_MAX_HITS,
} from "./config";
import { systemText } from "./about";
import { folderNameForChat, moveFolderName } from "./chat-move";
import { toolsGuide } from "./tools/guide";
import { toolLabel } from "./tools/labels";
import { TOOL_DEFINITIONS, TOOL_NAMES } from "./tools/definitions";
import { parseResult } from "./tools/envelope";
import { executeReadTool, prepareWriteTool } from "./tools/execute";
import type { ToolHost } from "./tools/execute";
import type { SendEvent, SendRequest } from "./providers/send-events";
import { runReply } from "./run-reply";
import type { Conversation, Receipt } from "./types";

const NOW = "2026-12-16T10:00:00.000Z";
const encoder = new TextEncoder();

function host(files: Record<string, string>, overrides: Partial<ToolHost> = {}): ToolHost {
  return {
    project: "Thesis",
    list: async () => [],
    read: async (path) => {
      const text = files[path];
      if (text === undefined) throw new Error("missing");
      return text;
    },
    write: async () => {},
    trash: async () => "",
    undoPut: async () => {},
    undoGet: async () => "",
    permission: async () => "allow",
    ...overrides,
  };
}

describe("stage 48 Part C: search_files glob", () => {
  it("passes glob through to the host search", async () => {
    let seen: { root: string; path: string; query: string; glob?: string } | null = null;
    const h = host(
      {},
      {
        search: async (root, path, query, glob) => {
          seen = { root, path, query, glob };
          return { hits: [], stopped: false };
        },
      },
    );
    await executeReadTool(
      "search_files",
      { query: "needle", path: "notes", glob: "*.md" },
      "Thesis",
      h,
    );
    expect(seen).toEqual({ root: "Thesis", path: "notes", query: "needle", glob: "*.md" });
  });
});

describe("stage 48 Part C: edit_file errors show the lines", () => {
  it("lists at most TOOL_EDIT_SHOW_MATCHES matches for AMBIGUOUS_MATCH, cut to TOOL_SEARCH_LINE_MAX", async () => {
    const longLine = `old ${"x".repeat(TOOL_SEARCH_LINE_MAX + 30)}`;
    const lines = Array.from({ length: 7 }, (_, index) =>
      index === 0 ? longLine : `old ${index}`,
    );
    const h = host({ "Thesis/notes.md": lines.join("\n") });
    const outcome = await prepareWriteTool(
      "edit_file",
      { path: "notes.md", old_text: "old", new_text: "new" },
      "Thesis",
      h,
    );
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    const parsed = parseResult(outcome.result.content);
    expect(parsed.code).toBe("AMBIGUOUS_MATCH");
    expect(parsed.reason).toBe("old_text matched 7 places in notes.md (lines 1, 2, 3, 4, 5, 6, 7).");
    const matchLines = (parsed.hint ?? "")
      .split("\n")
      .filter((line) => /^  \d+: /.test(line));
    expect(matchLines).toHaveLength(TOOL_EDIT_SHOW_MATCHES);
    expect(matchLines[0]).toMatch(/^  1: old x+…?$/);
    expect(matchLines[0]!.length).toBeLessThanOrEqual(5 + TOOL_SEARCH_LINE_MAX + 1);
    expect(matchLines[1]).toBe("  2: old 1");
    expect(parsed.hint).toContain("Add 2 or 3 surrounding lines");
  });

  it("keeps the closest-match hint for NO_MATCH and adds the numbered closest line", async () => {
    const file = [
      "row one",
      "row two",
      "  the quick brown fox jumps  ",
      "row four",
      "row five",
    ].join("\n");
    const h = host({ "Thesis/plan.md": file });
    const outcome = await prepareWriteTool(
      "edit_file",
      { path: "plan.md", old_text: "the quick brwn fox jumps", new_text: "x" },
      "Thesis",
      h,
    );
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    const parsed = parseResult(outcome.result.content);
    expect(parsed.code).toBe("NO_MATCH");
    expect(parsed.hint).toContain("Closest match at line 3:");
    expect(parsed.hint).toContain("row one");
    expect(parsed.hint).toContain("Copy the exact text, including spaces.");
    expect(parsed.hint).toContain("  3:   the quick brown fox jumps  ");
  });
});

describe("stage 48 Part C: definitions state their limits", () => {
  it("appends the limits with numbers from config", () => {
    const byName = new Map(TOOL_DEFINITIONS.map((tool) => [tool.name, tool]));
    expect(byName.get("read_file")?.description).toContain(
      `Returns at most ${TOOL_READ_DEFAULT_LINES} lines and ${TOOL_READ_MAX_CHARS.toLocaleString("en-US")} characters per call; long lines are not cut. For PDF and Word files, use start_page and end_page.`,
    );
    expect(byName.get("search_files")?.description).toContain(
      `Returns at most ${TOOL_SEARCH_MAX_HITS} matching lines, each cut to ${TOOL_SEARCH_LINE_MAX} characters, and skips files over ${TOOL_SEARCH_MAX_FILE_BYTES / 1_000_000} MB.`,
    );
    expect(byName.get("list_files")?.description).toContain(
      `Lists at most ${TOOL_LIST_MAX_ENTRIES} entries.`,
    );
    expect(byName.get("remember")?.description).toContain(
      "All saved facts are sent with every chat; nothing is dropped automatically. The person can view, edit and delete facts in the Memory tab.",
    );
  });

  it("adds start_page, end_page and glob to the schemas", () => {
    const byName = new Map(TOOL_DEFINITIONS.map((tool) => [tool.name, tool]));
    const read = byName.get("read_file")!.input_schema as {
      properties: Record<string, { type: string; description: string }>;
    };
    expect(read.properties.start_page?.type).toBe("integer");
    expect(read.properties.start_page?.description).toContain("for PDF and Word files only");
    expect(read.properties.end_page?.type).toBe("integer");
    expect(read.properties.end_page?.description).toContain("for PDF and Word files only");
    const search = byName.get("search_files")!.input_schema as {
      properties: Record<string, { type: string; description: string }>;
    };
    expect(search.properties.glob?.type).toBe("string");
    expect(search.properties.glob?.description).toContain("*.md");
  });
});

function textStream(text: string): string {
  return [
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","usage":{"input_tokens":5}}}\n\n',
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
    `event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":${JSON.stringify(text)}}}\n\n`,
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":2}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ].join("");
}

async function sendOnce(conversation: Conversation): Promise<{ body: string; receipt: Receipt }> {
  let body = "";
  const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
    body = request.body;
    onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
    onEvent({ type: "head", status: 200, requestId: "req_1" });
    onEvent({ type: "chunk", bytes: encoder.encode(textStream("Done.")) });
    onEvent({ type: "end" });
  };
  let counter = 0;
  const generator = runReply(conversation, {
    now: () => NOW,
    sleep: async () => {},
    newId: () => `id-${++counter}`,
    send,
    ...(conversation.tools?.files === true ? { tools: host({}) } : {}),
  });
  for (;;) {
    const next = await generator.next();
    if (next.done) return { body, receipt: next.value };
  }
}

describe("stage 54 fix: empty list_files in a loose chat", () => {
  const payload =
    "(no files: this chat isn't in a project folder yet. Creating a file makes a new folder for this chat and moves the chat into it.)";

  it("returns the loose-chat payload for an empty root listing", async () => {
    const direct = await executeReadTool(
      "list_files",
      {},
      "Chats",
      host({}, { list: async () => [] }),
    );
    const parsed = parseResult(direct.result.content);
    expect(parsed.status).toBe("ok");
    expect(parsed.meta).toBe("entries=0/0");
    expect(parsed.payload).toBe(payload);

    const pendingFolder = await executeReadTool(
      "list_files",
      {},
      "New folder",
      host({}, { list: async () => [], looseChat: () => true }),
    );
    const pendingParsed = parseResult(pendingFolder.result.content);
    expect(pendingParsed.status).toBe("ok");
    expect(pendingParsed.payload).toBe(payload);

    const normal = await executeReadTool(
      "list_files",
      {},
      "Thesis",
      host({}, { list: async () => [] }),
    );
    expect(parseResult(normal.result.content).payload).toBe("");
  });
});

describe("stage 48 Part D: the tools guide", () => {
  const expectedNoVision = [
    'You\'re working inside Grapple, a desktop app, in the folder "Thesis". With your tools you can list, read and search files in this folder (including the text of PDF and Word files), create and edit text files, make Word documents and PDFs, update this folder\'s instructions (about.md), save lasting facts and notes to Grapple memory, and look up notes with recall. You can\'t delete, move or rename files, or run commands.',
    "",
    "When one of these would clearly help, offer it in one short question before doing it, for example \"Want me to save this as a Markdown file in this folder?\" Don't offer things you can't do. The person approves every change before it's saved, so never say a file was changed unless the tool result says so.",
    "",
    "An HTML file the person opens in Grapple runs as a live page with no internet access. Keep it to one file when you can. Chart.js, D3 and Tailwind work from their usual CDN addresses. Anything a page saves in localStorage lasts until the page restarts.",
  ].join("\n");

  it("is exact with and without vision", () => {
    expect(toolsGuide("Thesis", false)).toBe(expectedNoVision);
    expect(toolsGuide("Thesis", true)).toBe(
      expectedNoVision.replace(
        "look up notes with recall. You can't",
        "look up notes with recall. You can also look at a page of a PDF, or at an image file, with render_page. You can't",
      ),
    );
  });

  it("explains a loose Chats chat and leaves a folder guide unchanged", () => {
    expect(toolsGuide("Chats", false)).toContain(
      "This chat isn't in a project folder yet. It sits in Grapple's Chats list, so there are no files here for you to see. If you create a file, Grapple asks the person to make a new folder for this chat, moves the chat into it, and saves the file there. After that you can read, search and edit files in that folder. Paths start inside that new folder, so for one file, give just its name, like page.html.",
    );
    expect(toolsGuide("Chats", false)).toContain("runs as a live page");
    expect(toolsGuide("Thesis", false)).toBe(expectedNoVision);
  });

  it("goes first in systemText, before memory and folder instructions", () => {
    const guide = toolsGuide("Thesis", false);
    expect(systemText(guide, "MEMORY", "ABOUT")).toBe(`${guide}\n\nMEMORY\n\nABOUT`);
    expect(systemText(undefined, "MEMORY", "ABOUT")).toBe("MEMORY\n\nABOUT");
  });

  it("is sent exactly once, first, only when Tools is on; VISION only with render_page", async () => {
    const base: Conversation = {
      id: "c1",
      title: "Guide",
      model: { provider: "anthropic", id: "claude-opus-5-5" },
      projectName: "Thesis",
      memory: { facts: 1, text: "MEMORY" },
      about: { path: "Thesis/about.md", text: "ABOUT" },
      messages: [{ id: "u1", role: "user", text: "Hi", createdAt: NOW }],
    };
    const off = await sendOnce({ ...base, tools: { files: false } });
    expect(JSON.parse(off.body).system).toBe("MEMORY\n\nABOUT");

    const on = await sendOnce({ ...base, tools: { files: true, vision: false } });
    const guide = toolsGuide("Thesis", false);
    expect(JSON.parse(on.body).system).toBe(`${guide}\n\nMEMORY\n\nABOUT`);
    expect(String(JSON.parse(on.body).system).split(guide).length - 1).toBe(1);
    expect(on.body).not.toContain("render_page");

    const vision = await sendOnce({ ...base, tools: { files: true, vision: true } });
    expect(JSON.parse(vision.body).system).toBe(
      `${toolsGuide("Thesis", true)}\n\nMEMORY\n\nABOUT`,
    );
  });
});

describe("stage 48 Part D: tool labels", () => {
  it("has a plain title for every tool and the page label", () => {
    for (const name of TOOL_NAMES) {
      const label = toolLabel(name, {});
      expect(typeof label).toBe("string");
      expect(label.length).toBeGreaterThan(0);
    }
    expect(toolLabel("read_file", { path: "a.md" })).toBe("Read a file");
    expect(toolLabel("render_page", { path: "report.pdf", page: 3 })).toBe(
      "Looked at page 3 of report.pdf",
    );
    expect(toolLabel("render_page", { path: "report.pdf" })).toBe(
      "Looked at page 1 of report.pdf",
    );
  });
});

describe("stage 48 Part G: folderNameForChat", () => {
  const cases: Array<[string, string]> = [
    ["Can you create a 1 page formula sheet for me", "Can you create a 1"],
    ["My notes", "My notes"],
    ["A title with more than five words here", "A title with more than"],
    ["", "Chat"],
    ["   ", "Chat"],
    ["...", "Chat"],
    [".hidden notes", "hidden notes"],
    ['a/b:c*d?e"f<g>h|i', "abcdefghi"],
    [
      "Supercalifragilisticexpialidocious word two three four",
      "Supercalifragilisticexpialidocious word",
    ],
    [
      "Supercalifragilisticexpialidocious extraordinarily two three four",
      "Supercalifragilisticexpialidocious",
    ],
    ["one two three four five long-token-here yes", "one two three four five"],
  ];
  for (const [title, expected] of cases) {
    it(`turns "${title}" into "${expected}"`, () => {
      expect(folderNameForChat(title)).toBe(expected);
    });
  }

  it("cuts at 40 characters on a word boundary and makes collisions unique", () => {
    const title = "alpha beta gamma delta epsilon zeta";
    const name = folderNameForChat(title);
    expect(name.length).toBeLessThanOrEqual(40);
    expect(title.startsWith(name)).toBe(true);
    expect(title[name.length]).toBe(" ");
    expect(moveFolderName(["alpha beta gamma delta epsilon"], title)).toBe(
      `${name} 2`,
    );
  });
});
