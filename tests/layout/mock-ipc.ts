/**
 * Test-only fake Tauri bridge for the layout audit, ported from
 * docs/prototypes/soft/mock-tauri.js with the stage 64 fix-round long-names fixture added.
 * Never imported from src/.
 */
import { CHAT_FILE_SUFFIX } from "../../src/core/chat-file";
import { firstProfile, serializeProfiles } from "../../src/core/profiles";
import { serializeSettingsFile } from "../../src/core/settings-file";
import pdfFixtureUrl from "../../tests/fixtures/pdf/sleep-guide.pdf?url";

export const ROOT = "/Users/me/Documents/Grapple";
function longName(prefix: string): string {
  return prefix.padEnd(80, "W").slice(0, 80);
}
export const LONG_FOLDER = longName("Folder_");
export const LONG_SUBFOLDER = longName("Subfolder_");
export const LONG_MD = `${"m".repeat(77)}.md`;
export const LONG_PDF = `${"p".repeat(76)}.pdf`;
export const LONG_PNG = `${"g".repeat(76)}.png`;
export const LONG_LINKED_FILE = `${"l".repeat(77)}.md`;
export const LONG_CHAT_TITLE = longName("Robin_Field-Day_UT_2026-12-19T21_53_26_");
export const LONG_MODEL_NAME = "DeepSeek V4.1 Flash 1214";
export const LONG_THREAD_NAME = longName("Thread_");
const LONG_FILE_NAME = `${"f".repeat(77)}.md`;
const LONG_ROW_CHAT = longName("ThesisChat_");
export const LONG_LINK = longName("Linked_");
const LONG_NAME_NOTE = longName("LongNoteTitle_");

export type PaneMode = "default" | "min" | "max";

export const PANE_SETTINGS: Record<PaneMode, { left: number; right: number; fileRight: number }> = {
  default: { left: 260, right: 356, fileRight: 520 },
  min: { left: 200, right: 260, fileRight: 360 },
  max: { left: 380, right: 440, fileRight: 760 },
};

type Args = Record<string, any>;

export function installMockIpc(options: { panes?: PaneMode } = {}): void {
  const panes = PANE_SETTINGS[options.panes ?? "default"];
  const now = Date.now();
  const iso = (minAgo: number) => new Date(now - minAgo * 60000).toISOString();

  const receipt = (
    id: string,
    threadId: string,
    inT: number,
    outT: number,
    cents: number,
    minAgo: number,
    extra: Args = {},
  ) => ({
    id,
    provider: "anthropic",
    model: "claude-haiku-5-5",
    threadId,
    startedAt: iso(minAgo),
    finishedAt: iso(minAgo - 0.18),
    request: {
      url: "https://api.anthropic.com/v1/messages",
      headers: { "content-type": "application/json", "anthropic-version": "2026-10-21" },
      body: JSON.stringify({
        model: "claude-haiku-5-5",
        max_tokens: 4096,
        stream: true,
        messages: [{ role: "user", content: "…" }],
      }),
    },
    response: { status: 200, requestId: "req_011Chc8X" + id, stopReason: "end_turn" },
    usage: { inputTokens: inT, outputTokens: outT },
    cost: { actualCents: cents, priceFileDate: "2026-12-01" },
    ...extra,
  });

  const short = (id: string, title: string, minAgo: number, extra: Args = {}) => ({
    grapple: 2,
    id,
    title,
    createdAt: iso(minAgo),
    updatedAt: iso(minAgo),
    threads: [{ id: "main", name: "main", head: "m2", forkedFrom: null, model: { provider: "anthropic", id: "claude-haiku-5-5" }, createdAt: iso(minAgo), updatedAt: iso(minAgo) }],
    messages: [
      { id: "m1", parentId: null, role: "user", text: title + "?", createdAt: iso(minAgo) },
      { id: "m2", parentId: "m1", role: "assistant", receiptId: "r1", createdAt: iso(minAgo - 0.1), text: "A short answer about " + title.toLowerCase() + "." },
    ],
    receipts: { r1: receipt("r1", "main", 20, 40, 0.002, minAgo - 0.1, extra) },
  });

  const failed = (id: string, title: string, minAgo: number, kind: string, message: string, status: number, text = "") => {
    const c = short(id, title, minAgo);
    c.messages[1]!.text = text;
    c.receipts.r1 = receipt("r1", "main", 20, text ? 40 : 0, text ? 0.002 : 0, minAgo - 0.1, {
      response: { status, requestId: "req_err" + id, error: { kind, message } },
    });
    return c;
  };

  const ok = (meta: string, payload: string) => `status: ok\nmeta: ${meta}\n---\n${payload}`;
  const tooled = {
    grapple: 2,
    id: "c-tools",
    title: "Sources for the naps section",
    createdAt: iso(12),
    updatedAt: iso(9),
    tools: { files: true, web: true },
    summaries: [
      {
        id: "sum-tools",
        upTo: "m1",
        text: "#### What you asked for\nLook through this folder.\n#### What's done\nStarted the sources file.\n#### Facts to keep\nKeep the old addresses.\n#### Still open\nRedirect checks.",
        model: { provider: "anthropic", id: "claude-haiku-5-5" },
        receiptIds: ["rs-tools"],
        beforeTokens: 161400,
        afterTokens: 9150,
        createdAt: iso(8.9),
      },
    ],
    threads: [{ id: "main", name: "main", head: "m2", forkedFrom: null, model: { provider: "anthropic", id: "claude-haiku-5-5" }, createdAt: iso(12), updatedAt: iso(9) }],
    messages: [
      { id: "m1", parentId: null, role: "user", text: "Look through this folder and start a sources file for the naps section.", createdAt: iso(12) },
      { id: "m2", parentId: "m1", role: "assistant", receiptId: "r1", createdAt: iso(9),
        rounds: [
          { text: "", calls: [
            { id: "t0", name: "fetch_page", input: { url: "https://example.com/build" }, result: { content: "Building site\n[progress: 5 updates, last one 100%]\nwarn: image is missing alt text (home/hero.png)\n[the line above came 212 more times]\nBuilt 148 pages in 41 s", isError: false }, state: "done", fetch: { url: "https://example.com/build", bytes: 2400, tokens: 96 }, cleaned: { original: "\u001b[36mBuilding site\u001b[0m\n" + "[=>        ]  12%\n".repeat(1) + "warn: image is missing alt text (home/hero.png)\n".repeat(213), originalTokens: 4310, sentTokens: 96 } },
            { id: "t1", name: "list_files", input: { path: "Thesis" }, result: { content: ok("5 items", "about.md\nstudy-guide.md"), isError: false }, state: "done" },
          ] },
          { text: "", calls: [
            { id: "t2", name: "read_file", input: { path: "Thesis/about.md" }, result: { content: ok("read", "# Thesis"), isError: false }, state: "done" },
            { id: "t3", name: "read_file", input: { path: "Thesis/Advisor email draft.grapple.json" }, result: { content: "status: error\ncode: not_allowed\nreason: Chats aren't open to tools.", isError: true }, state: "error" },
          ] },
          { text: "", calls: [
            { id: "t4", name: "write_file", input: { path: "Thesis/naps-sources.md", content: "# Naps: sources\n\n- PubMed\n- PsycINFO\n" }, result: { content: ok("created", ""), isError: false }, state: "done", undoId: "u1" },
          ] },
        ],
        text: "I looked through **Thesis** and started `naps-sources.md` with the two databases. Your chats aren't open to tools, so I skipped the advisor email." },
    ],
    receipts: { r1: receipt("r1", "main", 1850, 240, 0.021, 9.18, { startedAt: iso(9.18), finishedAt: iso(9), summaryId: "sum-tools", saved: { totalCents: 3.1, cache: { tokens: 10880, reused: true, cents: 2 }, cleaned: { originalTokens: 4310, sentTokens: 96, tokensSaved: 4214, cents: 1.1 }, summary: { beforeTokens: 161400, afterTokens: 9150, tokensSaved: 152250 } }, steps: [
      { kind: "input", at: iso(9.18), chars: 72, images: 0 },
      { kind: "call", index: 0, startedAt: iso(9.18), finishedAt: iso(9.155) },
      { kind: "tool", callId: "t1", name: "list_files", path: "Thesis", startedAt: iso(9.155), finishedAt: iso(9.154), state: "done" },
      { kind: "call", index: 1, startedAt: iso(9.154), finishedAt: iso(9.13) },
      { kind: "tool", callId: "t2", name: "read_file", path: "Thesis/about.md", startedAt: iso(9.13), finishedAt: iso(9.129), state: "done" },
      { kind: "tool", callId: "t3", name: "read_file", path: "Thesis/Advisor email draft.grapple.json", reason: "Chats aren't open to tools.", startedAt: iso(9.129), finishedAt: iso(9.128), state: "error" },
      { kind: "call", index: 2, startedAt: iso(9.128), finishedAt: iso(9.09) },
      { kind: "wait", callId: "t4", startedAt: iso(9.09), finishedAt: iso(9.05), outcome: "allowed" },
      { kind: "tool", callId: "t4", name: "write_file", path: "Thesis/naps-sources.md", startedAt: iso(9.05), finishedAt: iso(9.049), state: "done" },
      { kind: "call", index: 3, startedAt: iso(9.049), finishedAt: iso(9) },
    ] }), "rs-tools": receipt("rs-tools", "main", 9000, 800, 13.4, 8.95, { summary: true }) },
  };

  const longAsideAnswer = Array.from({ length: 14 }, (_, index) =>
    `Paragraph ${index + 1}. A z-score says how many standard deviations a value lies from the mean, so two measurements on different scales can be compared. It turns a raw score into a number that tells you how unusual it is in the group. ` +
    "The mean sits at zero, positive numbers are above the mean and negative numbers are below it. That makes the z-score a simple, portable description of where one nap sits among all the naps in the study.",
  ).join("\n\n");
  const longChat = {
    grapple: 2,
    id: "c-long",
    title: LONG_CHAT_TITLE,
    createdAt: iso(80),
    updatedAt: iso(4),
    threads: [
      { id: "main", name: "main", head: "m2", forkedFrom: null, model: { provider: "deepseek", id: LONG_MODEL_NAME }, createdAt: iso(80), updatedAt: iso(4) },
      { id: "t-long", name: LONG_THREAD_NAME, head: "m4", forkedFrom: "m2", model: { provider: "deepseek", id: LONG_MODEL_NAME }, createdAt: iso(40), updatedAt: iso(4) },
    ],
    messages: [
      { id: "m1", parentId: null, role: "user", text: "Which two databases should I use for the naps section, and what follow-up questions should I ask next?", createdAt: iso(45) },
      { id: "m2", parentId: "m1", role: "assistant", receiptId: "r-long", createdAt: iso(44),
        text: [
          "Use **PubMed** for clinical trials and **PsycINFO** for cognitive studies. Follow up on dose, timing and age.",
          ...Array.from({ length: 9 }, (_, index) =>
            `Background note ${index + 1}: the naps section compares sleep duration, memory scores and time of day across several small studies, so each paragraph adds a little context to the review.`,
          ),
        ].join("\n\n") },
      { id: "m3", parentId: "m2", role: "user", text: "What are the follow-up questions?", createdAt: iso(5) },
      { id: "m4", parentId: "m3", role: "assistant", receiptId: "r-long-2", createdAt: iso(4),
        text: [
          ...Array.from({ length: 11 }, (_, index) =>
            `Follow-up question ${index + 1}: how long did each nap last, when did it happen, and how was memory measured in that group?`,
          ),
          "That covers the questions that matter, and this is the end of the final reply about z-scores.",
        ].join("\n\n") },
    ],
    receipts: {
      "r-long": receipt("r-long", "main", 120, 80, 0.004, 44, {
        provider: "deepseek",
        model: LONG_MODEL_NAME,
        request: { url: "https://api.deepseek.com/chat/completions", headers: {}, body: "{}" },
      }),
      "r-long-2": receipt("r-long-2", "t-long", 120, 60, 0.003, 4, {
        provider: "deepseek",
        model: LONG_MODEL_NAME,
        request: { url: "https://api.deepseek.com/chat/completions", headers: {}, body: "{}" },
      }),
      "r-aside-long": receipt("r-aside-long", "main", 4000, 220, 0.05, 4, {
        aside: true,
        startedAt: iso(4.1),
        finishedAt: iso(4),
        request: {
          url: "https://api.anthropic.com/v1/messages",
          headers: {},
          body: JSON.stringify({
            model: "claude-haiku-5-5",
            max_tokens: 150,
            stream: true,
            messages: [{ role: "user", content: "Why does that matter?" }],
          }),
        },
        response: { status: 200, requestId: "req_aside", stopReason: "end_turn" },
      }),
    },
    asides: [
      {
        id: "aside-long",
        messageId: "m4",
        passage: "end of the final reply about z-scores",
        occurrence: 0,
        question: "Why does that matter?",
        answer: longAsideAnswer,
        model: { provider: "anthropic", id: "claude-haiku-5-5" },
        receiptId: "r-aside-long",
        createdAt: iso(4),
      },
    ],
  };

  const receiptAttachments = {
    grapple: 2,
    id: "c-att",
    title: "Sleep study attachments",
    createdAt: iso(1),
    updatedAt: iso(0.5),
    threads: [{ id: "main", name: "main", head: "m2", forkedFrom: null, model: { provider: "openrouter", id: "deepseek/deepseek-v4.1-flash" }, createdAt: iso(1), updatedAt: iso(0.5) }],
    messages: [
      { id: "m1", parentId: null, role: "user", text: "Summarize these screenshots and notes.", createdAt: iso(1) },
      { id: "m2", parentId: "m1", role: "assistant", receiptId: "r-att", createdAt: iso(0.5), text: "Here is a summary of the two screenshots and the notes." },
    ],
    receipts: {
      "r-att": receipt("r-att", "main", 48578, 2822, 0.32, 0.5, {
        provider: "openrouter",
        model: "deepseek/deepseek-v4.1-flash",
        answeredModel: "deepseek/deepseek-v4.1-flash",
        servedBy: "Anyscale",
        via: "openrouter",
        request: { url: "https://openrouter.ai/api/v1/chat/completions", headers: {}, body: "{}" },
        usage: {
          inputTokens: 48578,
          cacheReadTokens: 38528,
          outputTokens: 2822,
          reasoningTokens: 757,
        },
        cost: { actualCents: 0.32, priceFileDate: "openrouter" },
        images: [
          {
            sha256: `852351e3608e${"a".repeat(52)}`,
            mediaType: "image/png",
            bytes: 98795,
            width: 612,
            height: 792,
            name: "",
          },
          {
            sha256: `946bde47556b${"b".repeat(52)}`,
            mediaType: "image/png",
            bytes: 38366,
            width: 612,
            height: 792,
            name: LONG_PNG,
          },
        ],
        files: [
          {
            sha256: `cd${"c".repeat(62)}`,
            ext: "md",
            name: LONG_MD,
            bytes: 1258291,
            kind: "text",
            tokens: 4100,
            sentAs: "text",
          },
          {
            sha256: `ef${"e".repeat(62)}`,
            ext: "pdf",
            name: LONG_PDF,
            bytes: 204800,
            kind: "pdf",
            tokens: 1900,
            sentAs: "pdf",
          },
        ],
      }),
    },
  };

  const files = new Map<string, string>([
    ["Thesis/about.md", "# Thesis\n\nSleep and memory in college students."],
    [
      "Thesis/Literature review outline.grapple.json",
      JSON.stringify(failed("c-outline", "Literature review outline", 30, "openrouter_402", "Insufficient credits", 402)),
    ],
    [
      "Thesis/Advisor email draft.grapple.json",
      JSON.stringify(failed("c-adv", "Advisor email draft", 40, "incomplete", "stream ended", 200, "The three main sources are PubMed, PsycINFO and")),
    ],
    [
      "Thesis/Methods sample size.grapple.json",
      JSON.stringify(
        short("c-met", "Methods sample size", 600, {
          cache: {
            promptTokens: 42_180,
            cachedTokens: 0,
            readAgainTokens: 42_180,
            state: "explained",
            causes: ["about"],
            extraCents: 10.1,
          },
        }),
      ),
    ],
    ["Trip/Pick a Lisbon hotel (conflict 2026-12-21 14.03).grapple.json", JSON.stringify(short("c-lis-copy", "Pick a Lisbon hotel (conflict 2026-12-21 14.03)", 601))],
    ["Thesis/Sources for the naps section.grapple.json", JSON.stringify(tooled)],
    ["Thesis/naps-sources.md", "# Naps: sources\n\n- PubMed\n- PsycINFO\n"],
    ["Thesis/study-guide.md", "# Sleep and memory: study guide\n\nThree questions carry the whole review.\n\n## 1. Why do sleep and memory matter?\n\nConsolidation happens mostly in slow-wave sleep.\n"],
    ["Trip/Pick a Lisbon hotel.grapple.json", JSON.stringify(short("c-lis", "Pick a Lisbon hotel", 5))],
    ["Chats/What is a z-score.grapple.json", JSON.stringify(short("c-z", "What is a z-score", 1500))],
    ["Chats/Planning notes.grapple.json", JSON.stringify(short("c-plan", "Planning notes", 900))],
    ["Chats/Sleep study attachments.grapple.json", JSON.stringify(receiptAttachments)],
    [`${LONG_FOLDER}/about.md`, "# Test folder\n\nA folder with a very long name."],
    [`Chats/${LONG_CHAT_TITLE}${CHAT_FILE_SUFFIX}`, JSON.stringify(longChat)],
    [`${LONG_FOLDER}/Folder notes.grapple.json`, JSON.stringify(short("c-long-folder", "Folder notes", 120))],
    [`${LONG_FOLDER}/Latest.grapple.json`, JSON.stringify(short("c-long-folder-latest", "Latest folder chat", 0.1))],
    [`Thesis/${LONG_FILE_NAME}`, "# Long file\n"],
    [`Thesis/${LONG_PDF}`, "%PDF-1.4\n"],
    [`Thesis/${LONG_PNG}`, ""],
    [`Thesis/${LONG_ROW_CHAT}${CHAT_FILE_SUFFIX}`, JSON.stringify(short("c-long-row", LONG_ROW_CHAT, 2))],
    [LONG_MD, "# Long markdown\n"],
    [LONG_PDF, "%PDF-1.4\n"],
    [LONG_PNG, ""],
    [`${LONG_FOLDER}/${LONG_MD}`, "# Long file\n"],
    [`${LONG_FOLDER}/${LONG_PDF}`, "%PDF-1.4\n"],
    [`${LONG_FOLDER}/${LONG_PNG}`, ""],
    [`${LONG_FOLDER}/${LONG_SUBFOLDER}/about.md`, "# Subfolder\n"],
    [`Thesis/${LONG_SUBFOLDER}/about.md`, "# Subfolder\n"],
    [`Thesis/${LONG_SUBFOLDER}/${LONG_MD}`, "# Long file\n"],
  ]);
  const folders = new Set([
    "Thesis",
    "Trip",
    "Chats",
    "Grapple site",
    LONG_FOLDER,
    `${LONG_FOLDER}/${LONG_SUBFOLDER}`,
    `Thesis/${LONG_SUBFOLDER}`,
  ]);
  const kindOf = (name: string) =>
    name.endsWith(CHAT_FILE_SUFFIX) ? "chat" : name === "about.md" ? "about" : "other";
  const list = (dir: string) => {
    const prefix = dir ? dir.replace(/\/$/, "") + "/" : "";
    const out = new Map<string, string>();
    for (const f of folders) {
      if (f.startsWith(prefix) && !f.slice(prefix.length).includes("/") && f !== dir) {
        out.set(f.slice(prefix.length), "folder");
      }
    }
    for (const p of files.keys()) {
      if (!p.startsWith(prefix)) continue;
      const rest = p.slice(prefix.length);
      const head = rest.split("/")[0] ?? "";
      out.set(head, rest.includes("/") ? "folder" : kindOf(head));
    }
    return [...out].map(([name, kind]) => ({ name, kind, modified: now - 60000 }));
  };

  const longPath = `Chats/${LONG_CHAT_TITLE}${CHAT_FILE_SUFFIX}`;
  // The active tabs sit in the visible part of the bar; the rest of the 8 chat tabs follow.
  const chatTabs = [
    longPath,
    "Thesis/Sources for the naps section.grapple.json",
    "Thesis/Literature review outline.grapple.json",
    "Thesis/Advisor email draft.grapple.json",
    "Thesis/Methods sample size.grapple.json",
    "Trip/Pick a Lisbon hotel.grapple.json",
    "Chats/What is a z-score.grapple.json",
    "Chats/Planning notes.grapple.json",
    `${LONG_FOLDER}/Latest.grapple.json`,
    `${LONG_FOLDER}/Folder notes.grapple.json`,
    `Thesis/${LONG_ROW_CHAT}.grapple.json`,
  ].map((path) => ({
    kind: "chat" as const,
    path,
    ...(path === longPath ? { thread: "t-long" } : {}),
  }));
  const tabsState = {
    version: 1,
    active: 0,
    tabs: [{ kind: "new" as const }, ...chatTabs],
  };

  const settingsValues: Record<string, string> = {
    "grapple.appearance": "dark",
    "grapple.lastModel.v1": JSON.stringify({ provider: "anthropic", id: "claude-haiku-5-5" }),
    "grapple.panes.v1": JSON.stringify({
      left: panes.left,
      right: panes.right,
      open: true,
      fileRight: panes.fileRight,
    }),
    "grapple.tabs.v1": JSON.stringify(tabsState),
    "grapple.chatNaming.v1": "off",
  };
  let settingsText = serializeSettingsFile({ version: 1, values: settingsValues });
  const profilesText = serializeProfiles(firstProfile(ROOT));
  const savedNewTabDraft = new URLSearchParams(window.location.search).get("newTabDraft");
  let draftsText =
    savedNewTabDraft === null
      ? ""
      : JSON.stringify({
          version: 1,
          drafts: { "new-tab": { text: savedNewTabDraft, quotes: [], at: 1 } },
        });
  const desktop = {
    version: 1,
    pins: [
      { path: "Thesis", x: 60, y: 60 },
      { path: "Trip", x: 170, y: 60 },
      { path: "Grapple site", x: 280, y: 60 },
      { path: "Chats", x: 60, y: 200 },
      { path: LONG_FOLDER, x: 280, y: 200 },
      { path: "Thesis/Literature review outline.grapple.json", x: 170, y: 200 },
      { path: LONG_MD, x: 60, y: 320 },
      { path: LONG_PDF, x: 170, y: 320 },
      { path: LONG_PNG, x: 280, y: 320 },
    ],
    boxes: [{ id: "b1", name: "Active", x: 30, y: 20, w: 360, h: 140 }],
  };

  const toBytes = (text: string): ArrayBuffer => {
    const bytes = new TextEncoder().encode(text);
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  };

  const mcpListResponse = {
    servers: [
      {
        id: "mcp-files",
        name: "files",
        program: "npx",
        args: ["-y", "@modelcontextprotocol/server-filesystem", "~/Desktop"],
        on: true,
        values: [],
        running: true,
        tools: [
          {
            name: "list_directory",
            description: "Lists the files in a folder.",
            inputSchema: { type: "object" },
            on: true,
          },
          {
            name: "read_text_file",
            description: "Reads a file as text.",
            inputSchema: { type: "object" },
            on: true,
          },
        ],
      },
      {
        id: "mcp-issues",
        name: "issues",
        program: "uvx",
        args: ["issue-tracker-mcp", "--project", "website"],
        on: true,
        values: ["TRACKER_TOKEN"],
        running: true,
        tools: [
          {
            name: "create_issue",
            description: "Opens a new issue in the project.",
            inputSchema: { type: "object" },
            on: true,
          },
          {
            name: "search_issues",
            description: "Finds issues by text, label or person.",
            inputSchema: { type: "object" },
            on: true,
          },
        ],
        log: "issue-tracker-mcp 2.1 ready\nusing token [hidden]\nwaiting for requests",
      },
      {
        id: "mcp-issues-long",
        name: "issues-tracker-with-a-very-long-server-name-for-wrapping",
        program: "uvx",
        args: ["issue-tracker-mcp", "--project", "website-with-a-long-project-name"],
        on: true,
        values: ["TRACKER_TOKEN", "CALENDAR_API_KEY_LONG_NAME"],
        running: true,
        tools: [
          {
            name: "search_issues_in_the_whole_tracker_with_a_long_name",
            description:
              "Finds issues by text, label or person across the whole project tracker, with labels and assignees.",
            inputSchema: { type: "object" },
            on: true,
          },
          {
            name: "bulk_update_many_issues_at_once",
            description: "Changes many issues at once.",
            inputSchema: { type: "object" },
            on: false,
          },
        ],
        log: "issue-tracker-mcp 2.1 ready\nusing token [hidden]\nwaiting for requests",
      },
      {
        id: "mcp-weather",
        name: "weather",
        program: "weather-mcp",
        args: [],
        on: true,
        values: [],
        running: false,
        error: "Couldn't start: there's no program called weather-mcp on this Mac.",
        tools: [],
      },
      {
        id: "mcp-linear",
        name: "linear",
        program: "",
        args: [],
        address: "https://mcp.linear.app/mcp",
        displayAddress: "https://mcp.linear.app/mcp",
        online: true,
        on: true,
        values: [],
        running: false,
        authState: "sign_in",
        authSite: "mcp.linear.app",
        tools: [],
      },
      {
        id: "mcp-notion",
        name: "notion",
        program: "",
        args: [],
        address: "https://mcp.notion.com/mcp",
        displayAddress: "https://mcp.notion.com/mcp",
        online: true,
        on: true,
        values: [],
        running: false,
        authState: "sign_in_again",
        authSite: "mcp.notion.com",
        tools: [],
      },
      {
        id: "mcp-crm",
        name: "crm",
        program: "",
        args: [],
        address: "https://crm.example.com/mcp",
        displayAddress: "https://crm.example.com/mcp",
        online: true,
        on: true,
        values: [],
        running: false,
        authState: "needs_client_id",
        authSite: "login.example.com",
        tools: [],
      },
      {
        id: "mcp-context7",
        name: "context7",
        program: "",
        args: [],
        address:
          "https://mcp.context7.com/api/v1/workspaces/website-and-research-project/mcp?token=sk-ant-TEST-0000",
        displayAddress:
          "https://mcp.context7.com/api/v1/workspaces/website-and-research-project/mcp",
        online: true,
        on: true,
        values: ["Authorization"],
        running: true,
        authState: "signed_in",
        authSite: "auth.context7.com",
        tools: [
          {
            name: "resolve-library-id",
            description: "Finds a library by name.",
            inputSchema: { type: "object" },
            on: true,
          },
          {
            name: "query-docs",
            description: "Reads a library's current documentation.",
            inputSchema: { type: "object" },
            on: true,
          },
        ],
      },
    ],
    configError: null,
  };

  const answer: Record<string, (args: Args) => unknown> = {
    app_info: () => ({ name: "Grapple", version: "0.64.0" }),
    setup_status: () => ({
      needed: new URLSearchParams(location.search).has("setup"),
      saveProfiles: false,
    }),
    profiles_read: () => profilesText,
    profiles_write: () => null,
    drafts_read: () => draftsText,
    drafts_write: ({ contents }: Args) => {
      draftsText = String(contents ?? "");
      return null;
    },
    settings_read: () => settingsText,
    settings_write: ({ contents }: Args) => {
      settingsText = contents;
      return null;
    },
    library_root: () => ROOT,
    project_links: ({ project }: Args) =>
      project === "Thesis"
        ? [
            { name: LONG_LINK, mode: "read", exists: true },
            { name: "Notes", mode: "edit", exists: true },
            { name: "Old data", mode: "read", exists: false },
          ]
        : [],
    link_path: ({ name }: Args) => `/Users/me/Documents/${name}`,
    link_list: ({ path }: Args) =>
      path === `@${LONG_LINK}`
        ? [
            { name: LONG_MD, kind: "other", modified: now - 60000 },
            { name: LONG_PDF, kind: "other", modified: now - 60000 },
            { name: LONG_PNG, kind: "other", modified: now - 60000 },
            { name: LONG_SUBFOLDER, kind: "folder", modified: now - 60000 },
          ]
        : path === `@${LONG_LINK}/${LONG_SUBFOLDER}`
          ? [{ name: LONG_LINKED_FILE, kind: "other", modified: now - 60000 }]
          : [],
    link_read: () => "# Long linked file\n",
    link_size: () => 18,
    link_read_bytes: () => toBytes("# Long linked file\n"),
    library_list: ({ dir }: Args) => list(dir ?? ""),
    library_read: ({ path }: Args) => {
      if (files.has(path)) return files.get(path)!;
      throw new Error("not found: " + path);
    },
    library_size: ({ path }: Args) => files.get(path)?.length ?? 0,
    library_read_bytes: ({ path }: Args) => toBytes(files.get(path) ?? ""),
    library_write: ({ path, contents }: Args) => {
      files.set(path, contents);
      return null;
    },
    library_put_bytes: () => null,
    chat_export: () => true,
    pdf_build: async () => {
      const response = await fetch(pdfFixtureUrl);
      return response.arrayBuffer();
    },
    library_create_folder: ({ path }: Args) => {
      folders.add(path);
      return null;
    },
    library_rename: ({ from, to }: Args) => {
      const text = files.get(from);
      if (text !== undefined) {
        files.delete(from);
        files.set(to, text);
      }
      return null;
    },
    library_trash: ({ path }: Args) => {
      files.delete(path);
      return path;
    },
    library_untrash: () => null,
    library_trash_list: () => [
      { trashName: "t1-long.md", name: "Long trash file name ".padEnd(120, "x"), kind: "other", originalPath: "Thesis/" + "Long trash file name ".padEnd(120, "x"), trashedAt: now - 3600000 },
      { trashName: "t2-long.md", name: longName("j"), kind: "other", originalPath: "Thesis/" + longName("j"), trashedAt: now - 1800000 },
      { trashName: "t3-long.pdf", name: LONG_PDF, kind: "other", originalPath: "Thesis/" + LONG_PDF, trashedAt: now - 1200000 },
      { trashName: "t4-long.png", name: LONG_PNG, kind: "other", originalPath: "Thesis/" + LONG_PNG, trashedAt: now - 900000 },
      { trashName: "t5-long-folder", name: LONG_SUBFOLDER, kind: "folder", originalPath: "Thesis/" + LONG_SUBFOLDER, trashedAt: now - 600000 },
    ],
    library_trash_restore: () => null,
    library_trash_delete: () => null,
    library_trash_empty: () => null,
    library_trash_purge: () => 0,
    library_desktop_read: () => JSON.stringify(desktop),
    library_desktop_write: () => null,
    library_layout_read: () => "",
    library_layout_write: () => null,
    key_status: ({ provider }: Args) => provider === "anthropic",
    save_key: () => null,
    delete_key: () => null,
    openrouter_models: () => JSON.stringify({ data: [] }),
    ollama_models: () => {
      throw new Error("Ollama is not running");
    },
    ollama_show: () => ({ capabilities: [], thinkLevels: [], thinkDefault: null }),
    memory_read: () =>
      "- I write in American English.\n- My thesis is on sleep and naps in college students.\n",
    memory_write: () => null,
    notes_list: () => [
      {
        slug: "survey-methodology-decisions",
        text: [
          "---",
          "title: Survey methodology decisions",
          "keywords: survey, sampling, IRB, methods",
          "updated: 2026-12-21",
          "---",
          "Use a stratified sample. " + "The sample is drawn in two stages. ".repeat(40),
        ].join("\n"),
      },
      {
        slug: "how-i-like-code-reviewed",
        text: [
          "---",
          "title: How I like code reviewed",
          "keywords: code review, style, TypeScript",
          "updated: 2026-12-20",
          "---",
          "Small diffs, tests first. " + "Keep functions short and clear. ".repeat(12),
        ].join("\n"),
      },
      {
        slug: "thesis-committee-and-deadlines",
        text: [
          "---",
          "title: Thesis committee and deadlines",
          "keywords: thesis, committee, deadline",
          "updated: 2026-12-19",
          "---",
          "Chapter 3 is due in March. " + "Send the draft to the committee early. ".repeat(28),
        ].join("\n"),
      },
      {
        slug: "long-note-title",
        text: [
          "---",
          `title: ${LONG_NAME_NOTE}`,
          "keywords: travel, Lisbon",
          "updated: 2026-12-18",
          "---",
          "Book the museum in advance. " + "Pack a rain jacket just in case. ".repeat(18),
        ].join("\n"),
      },
    ],
    notes_read: () => "",
    notes_write: () => null,
    notes_trash: () => "note.md.1",
    undo_get: () => "",
    undo_put: () => null,
    whisper_models: () => [],
    whisper_remove: () => null,
    tool_write: ({ path, contents }: Args) => {
      files.set(path, contents);
      return null;
    },
    attachment_get: () => "",
    attachment_put: () => ({ sha256: "a".repeat(64), bytes: 1, mediaType: "image/png", ext: "png" }),
    attachment_pick: () => ({
      files: [
        {
          name: LONG_MD,
          base64: btoa("# Brief\n\nScope and dates.\n"),
        },
        {
          name: LONG_PDF,
          base64: btoa("%PDF-1.4\n"),
        },
        {
          name: `${"t".repeat(76)}.txt`,
          base64: btoa("Interview notes\nSecond line\n"),
        },
        {
          name: "whiteboard.png",
          base64:
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        },
      ],
      errors: [],
    }),
    profile_pick_folder: () => null,
    skills_list: () => [
      {
        folder: "long-skill",
        text: [
          "---",
          `name: ${"very-long-skill-name-".repeat(4).slice(0, 64)}`,
          "description: " + "Checks a long document for missing costs, odd numbers and contradictions. ".repeat(4),
          "---",
          ...Array.from({ length: 12 }, (_, index) => `# Line ${index + 1} ${"detail ".repeat(15)}`),
        ].join("\n"),
        files: ["references/a-very-long-reference-file-name-that-keeps-going-and-going.md", "scripts/" + longName("run-") + ".py"],
      },
      {
        folder: "deep-climate",
        text: [
          "---",
          "name: climate-check",
          "description: Compares a monthly utility bill with last year and explains any odd change in plain words.",
          "---",
          "# Climate check",
          "",
          "Compare each line with last year.",
        ].join("\n"),
        files: [],
      },
    ],
    skills_read: ({ folder, file }: Args) => ({
      contents: `# ${folder}/${file}`,
      fingerprint: { size: 1, modifiedMs: 0, sha256: "a".repeat(64) },
    }),
    skills_write: () => null,
    skills_trash: ({ folder }: Args) => `${folder}.1`,
    skills_show_in_finder: () => null,
    skills_find_claude: () => ({
      root: "~/.claude/skills",
      skills: [
        {
          folder: "long-found",
          text: [
            "---",
            `name: ${"found-very-long-skill-name-".repeat(3).slice(0, 64)}`,
            "description: " + "Describes a long chart in a couple of sentences for someone who cannot see it. ".repeat(3),
            "---",
            "# Found skill",
          ].join("\n"),
          files: ["scripts/" + longName("compare-") + ".py"],
        },
        {
          folder: "climate-check",
          text: [
            "---",
            "name: climate-check",
            "description: A newer version of the climate check.",
            "---",
            "# Climate check",
          ].join("\n"),
          files: [],
        },
        {
          folder: "no-desc",
          text: "---\nname: no-desc\n---\nBody",
          files: [],
        },
      ],
    }),
    skills_pick_folder: () => null,
    skills_copy: ({ items }: Args) =>
      (items as Array<{ source: string; dest: string }>).map((item) => ({
        folder: item.source,
        dest: item.dest,
        ok: true,
      })),
    mcp_list: () => mcpListResponse,
    mcp_save_server: () => mcpListResponse,
    mcp_toggle_server: () => mcpListResponse,
    mcp_toggle_tool: () => mcpListResponse,
    mcp_remove_server: () => mcpListResponse,
    mcp_check_server: () => mcpListResponse,
    mcp_server_ready: () => ({ ok: true, signature: "sig-layout" }),
    mcp_call: () => ({
      ok: true,
      reply: { content: [{ type: "text", text: "Issue 214 opened." }], isError: false },
    }),
    mcp_cancel_call: () => null,
    mcp_import_candidates: () => ({
      candidates: [
        {
          importId: "import-1",
          name: "calendar-with-a-long-name-that-keeps-going",
          program: "npx",
          args: ["-y", "calendar-mcp", "--workspace", "website"],
          valueNames: ["CALENDAR_KEY"],
          from: "Claude Desktop",
        },
        {
          importId: "import-2",
          name: "issues",
          program: "uvx",
          args: ["issue-tracker-mcp", "--project", "website"],
          valueNames: ["TRACKER_TOKEN"],
          from: "Claude Desktop",
        },
        {
          importId: "import-3",
          name: "design-online",
          program: "",
          args: [],
          address: "https://design.example.com/mcp?key=sk-ant-TEST-0000",
          displayAddress: "https://design.example.com/mcp",
          online: true,
          valueNames: ["Authorization"],
          from: "Claude Code",
        },
        {
          importId: "import-5",
          name: "wiki",
          program: "",
          args: [],
          address: "https://wiki.example.com/sse",
          displayAddress: "https://wiki.example.com/sse",
          online: true,
          valueNames: [],
          from: "Claude Code",
          problem: "Uses an old way of connecting that Grapple doesn't support",
        },
        {
          importId: "import-4",
          name: "variable-server",
          program: "srv",
          args: [],
          valueNames: [],
          from: "Claude Code",
          problem: "Uses a variable Grapple can't fill in",
        },
      ],
    }),
    mcp_import_servers: () => ({ list: mcpListResponse }),
    mcp_sign_in: () => mcpListResponse,
    mcp_cancel_sign_in: () => null,
    mcp_sign_out: () => mcpListResponse,
  };

  const callbacks = new Map<number, (value: unknown) => void>();
  const eventListeners = new Map<string, Set<number>>();
  let nextId = 1;
  const globals = window as unknown as Record<string, unknown>;
  globals.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
    transformCallback(cb: (value: unknown) => void) {
      const id = nextId++;
      callbacks.set(id, cb);
      globals["_" + id] = cb;
      return id;
    },
    unregisterCallback(id: number) {
      callbacks.delete(id);
    },
    convertFileSrc: (p: string) => p,
    async invoke(cmd: string, args: Args = {}) {
      if (cmd === "plugin:event|listen") {
        const event = String(args.event ?? "");
        const handler = Number(args.handler);
        if (!eventListeners.has(event)) eventListeners.set(event, new Set());
        eventListeners.get(event)?.add(handler);
        return handler;
      }
      if (cmd === "plugin:event|unlisten") {
        const event = String(args.event ?? "");
        eventListeners.get(event)?.delete(Number(args.eventId));
        return null;
      }
      if (cmd.startsWith("plugin:")) return null;
      const fn = answer[cmd];
      if (!fn) return null;
      return fn(args);
    },
  };
  (window as unknown as Record<string, unknown>).__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener() {},
  };
  globals.__emitTauriEvent = (event: string, payload: unknown) => {
    for (const id of [...(eventListeners.get(event) ?? [])]) {
      callbacks.get(id)?.({ event, id, payload });
    }
  };
}
