import { describe, expect, it } from "vitest";
import {
  NOTES_INDEX_TOKEN_BUDGET,
  RECALL_MAX_RESULTS,
  RECALL_MAX_TOKENS,
} from "./config";
import { estimateTokens } from "./memory";
import {
  NOTES_INDEX_HEADER,
  noteFilePath,
  noteLine,
  notesIndexPrompt,
  normalizeKeywords,
  parseNote,
  slugifyTitle,
  uniqueSlug,
  writeNote,
} from "./notes";
import type { Note } from "./notes";
import {
  RECALL_CUT_MARKER,
  RECALL_NO_MATCH,
  formatRecallResults,
  recallNotes,
  searchNotes,
  tokenize,
} from "./recall";
import { TOOL_DEFINITIONS, toolsFor } from "./tools/definitions";
import type { ToolHost } from "./tools/execute";
import { executeReadTool, prepareSaveNoteTool, commitPreparedSaveNote } from "./tools/execute";
import { parseResult } from "./tools/envelope";
import { pendingWriteTitle, stepsLabel } from "./tools/steps";

function note(
  slug: string,
  title: string,
  keywords: string[],
  updated: string,
  body: string,
): Note {
  return { slug, title, keywords, updated, body };
}

function hostWithNotes(
  initial: Record<string, string> = {},
  today = "2026-12-21",
): { host: ToolHost; notes: Map<string, string>; undos: Map<string, string> } {
  const notes = new Map(Object.entries(initial));
  const undos = new Map<string, string>();
  const host: ToolHost = {
    list: async () => [],
    read: async () => "",
    write: async () => {},
    trash: async () => "",
    undoPut: async (id, text) => {
      undos.set(id, text);
    },
    undoGet: async (id) => undos.get(id) ?? "",
    permission: async () => "allow",
    notesList: async () =>
      [...notes.entries()].map(([slug, text]) => ({ slug, text })),
    notesRead: async (slug) => {
      const text = notes.get(slug);
      if (text === undefined) throw new Error("not found");
      return text;
    },
    notesWrite: async (slug, text) => {
      notes.set(slug, text);
    },
    notesTrash: async (slug) => {
      notes.delete(slug);
      return `${slug}.md.1`;
    },
    today: () => today,
  };
  return { host, notes, undos };
}

describe("stage 73: notes", () => {
  it("round-trips a note with front matter exactly", () => {
    const original = {
      title: "Survey methodology decisions",
      keywords: ["survey", "sampling", "IRB", "methods"],
      updated: "2026-12-21",
      body: "Use a stratified sample.\n",
    };
    const text = writeNote(original);
    expect(text).toBe(
      [
        "---",
        "title: Survey methodology decisions",
        "keywords: survey, sampling, IRB, methods",
        "updated: 2026-12-21",
        "---",
        "Use a stratified sample.",
        "",
      ].join("\n"),
    );
    const parsed = parseNote(text, "survey-methodology-decisions.md");
    expect(parsed).toEqual({
      slug: "survey-methodology-decisions",
      ...original,
    });
    expect(writeNote(parsed)).toBe(text);
  });

  it("uses the file name as the title and has no keywords without front matter", () => {
    expect(parseNote("Just a body.", "lisbon-trip.md")).toEqual({
      slug: "lisbon-trip",
      title: "lisbon-trip",
      keywords: [],
      updated: "",
      body: "Just a body.",
    });
  });

  it("makes slugs from titles and adds -2 on a clash", () => {
    expect(slugifyTitle("Survey methodology decisions")).toBe(
      "survey-methodology-decisions",
    );
    expect(slugifyTitle("  Hello, world!  ")).toBe("hello-world");
    expect(slugifyTitle("!!!")).toBe("note");
    expect(uniqueSlug("Survey methodology decisions", [])).toBe(
      "survey-methodology-decisions",
    );
    expect(uniqueSlug("Survey methodology decisions", ["survey-methodology-decisions"])).toBe(
      "survey-methodology-decisions-2",
    );
    expect(
      uniqueSlug("Survey methodology decisions", [
        "survey-methodology-decisions",
        "survey-methodology-decisions-2",
      ]),
    ).toBe("survey-methodology-decisions-3");
    expect(noteFilePath("my-note")).toBe(".grapple/notes/my-note.md");
  });

  it("normalizes comma-separated keywords", () => {
    expect(normalizeKeywords(" survey, sampling ,IRB, methods ")).toEqual([
      "survey",
      "sampling",
      "IRB",
      "methods",
    ]);
    expect(normalizeKeywords(["survey", "sampling, IRB"])).toEqual([
      "survey",
      "sampling",
      "IRB",
    ]);
    expect(normalizeKeywords("survey, Survey, sampling")).toEqual(["survey", "sampling"]);
  });

  it("formats one index line per note and lists the most recently updated first", () => {
    const older = note(
      "older",
      "Lisbon trip, March",
      ["travel", "Lisbon"],
      "2026-12-01",
      "x".repeat(400),
    );
    const newer = note(
      "newer",
      "Survey methodology decisions",
      ["survey", "sampling"],
      "2026-12-21",
      "x".repeat(80),
    );
    expect(noteLine(newer)).toBe("- Survey methodology decisions [survey, sampling] (~20 tokens)");
    const index = notesIndexPrompt([older, newer])!;
    expect(index).toBe(
      [
        NOTES_INDEX_HEADER,
        "- Survey methodology decisions [survey, sampling] (~20 tokens)",
        "- Lisbon trip, March [travel, Lisbon] (~100 tokens)",
      ].join("\n"),
    );
    expect(notesIndexPrompt([])).toBeNull();
  });

  it("caps the index at its token budget and says how many notes are left out", () => {
    expect(NOTES_INDEX_TOKEN_BUDGET).toBe(1500);
    const many: Note[] = Array.from({ length: 80 }, (_, index) => ({
      slug: `note-${index}`,
      title: `Note number ${String(index).padStart(2, "0")} with a long descriptive title`,
      keywords: ["keyword-one", "keyword-two", "keyword-three"],
      updated: `2026-12-${String((index % 28) + 1).padStart(2, "0")}`,
      body: "body",
    }));
    const index = notesIndexPrompt(many)!;
    expect(estimateTokens(index)).toBeLessThanOrEqual(NOTES_INDEX_TOKEN_BUDGET);
    expect(index.split("\n")[0]).toBe(NOTES_INDEX_HEADER);
    const lines = index.split("\n");
    expect(lines[lines.length - 1]).toMatch(
      /^\(\d+ more notes not listed; recall searches all of them\)$/,
    );
    expect(index).not.toContain("Note number 00");
    expect(index).toContain("Note number 27");
  });
});

describe("stage 73: recall search", () => {
  it("tokenizes lowercase words and digits and drops stop words", () => {
    expect(tokenize("The Survey, and 42 METHODS!")).toEqual(["survey", "42", "methods"]);
    expect(tokenize("the and of to a")).toEqual([]);
  });

  it("ranks a title match above a keyword match above a body match", () => {
    const titleNote = note(
      "title",
      "survey plans",
      [],
      "2026-12-01",
      "unrelated words here and more words to keep the length similar",
    );
    const keywordNote = note(
      "keyword",
      "other plans",
      ["survey"],
      "2026-12-01",
      "unrelated words here and more words to keep the length similar",
    );
    const bodyNote = note(
      "body",
      "other plans",
      [],
      "2026-12-01",
      "unrelated words here and more words survey to keep the length similar",
    );
    const ranked = searchNotes("survey", [bodyNote, keywordNote, titleNote]);
    expect(ranked.map((item) => item.title)).toEqual([
      "survey plans",
      "other plans",
      "other plans",
    ]);
    expect(ranked[0]!.score).toBeGreaterThan(ranked[1]!.score);
    expect(ranked[1]!.score).toBeGreaterThan(ranked[2]!.score);
  });

  it("keeps the top three notes with a positive score", () => {
    expect(RECALL_MAX_RESULTS).toBe(3);
    const notes = Array.from({ length: 5 }, (_, index) =>
      note(`n-${index}`, `Survey ${index}`, [], "2026-12-01", "survey ".repeat(index + 1)),
    );
    const ranked = searchNotes("survey", notes);
    expect(ranked).toHaveLength(3);
    expect(ranked.every((match) => match.score > 0)).toBe(true);
  });

  it("returns the exact no-match sentence", () => {
    const notes = [note("n", "Lisbon trip", ["travel"], "2026-12-01", "Bake a cake.")];
    expect(searchNotes("the and of", notes)).toEqual([]);
    expect(recallNotes("survey", notes)).toBe(RECALL_NO_MATCH);
    expect(RECALL_NO_MATCH).toBe(
      "No notes match. The index above lists every note's title and keywords.",
    );
  });

  it("returns title, keywords and full body for each match", () => {
    const notes = [
      note(
        "survey",
        "Survey methodology decisions",
        ["survey", "sampling"],
        "2026-12-21",
        "Use a stratified sample.",
      ),
    ];
    const text = recallNotes("survey", notes);
    expect(text).toContain("Survey methodology decisions");
    expect(text).toContain("survey, sampling");
    expect(text).toContain("Use a stratified sample.");
  });

  it("caps the total at the recall token limit and marks a cut body", () => {
    expect(RECALL_MAX_TOKENS).toBe(4000);
    const big = "word ".repeat(12000);
    const matches = searchNotes("survey", [
      note("big", "Survey notes", ["survey"], "2026-12-21", big),
    ]);
    const text = formatRecallResults(matches);
    expect(estimateTokens(text)).toBeLessThanOrEqual(RECALL_MAX_TOKENS);
    expect(text.endsWith(RECALL_CUT_MARKER)).toBe(true);
    expect(RECALL_CUT_MARKER).toBe("[cut at the recall limit]");
  });
});

describe("stage 73: memory tools", () => {
  it("adds recall and save_note to the tool definitions and descriptions", () => {
    const names = TOOL_DEFINITIONS.map((tool) => tool.name);
    expect(names).toContain("recall");
    expect(names).toContain("save_note");
    const byName = new Map(TOOL_DEFINITIONS.map((tool) => [tool.name, tool]));
    expect(byName.get("recall")?.description).toContain(
      "Use recall when the person's message touches a note in the index, before answering.",
    );
    expect(byName.get("save_note")?.description).toContain("recipe");
    expect(byName.get("save_note")?.description).toContain(
      "The person sees and approves each change before it's saved.",
    );
    expect(byName.get("remember")?.description).toContain("short, lasting fact");
  });

  it("recall runs a read-only search with no Allow card", async () => {
    const { host } = hostWithNotes({
      "survey-methodology-decisions": writeNote({
        title: "Survey methodology decisions",
        keywords: ["survey", "sampling"],
        updated: "2026-12-21",
        body: "Use a stratified sample.",
      }),
    });
    const outcome = await executeReadTool("recall", { query: "sampling" }, "", host);
    expect(outcome.state).toBe("done");
    expect(outcome.error).toBe(false);
    const parsed = parseResult(outcome.result.content);
    expect(parsed.status).toBe("ok");
    expect(parsed.meta).toContain("matches=1");
    expect(parsed.payload).toContain("Survey methodology decisions");
    expect(parsed.payload).toContain("Use a stratified sample.");
  });

  it("save_note prepares a diff, writes the note, and stores an undo copy", async () => {
    const { host, notes, undos } = hostWithNotes();
    const prepared = await prepareSaveNoteTool(
      {
        title: "Survey methodology decisions",
        keywords: "survey, sampling, IRB, methods",
        body: "Use a stratified sample.\n",
      },
      host,
      false,
    );
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    expect(prepared.slug).toBe("survey-methodology-decisions");
    expect(prepared.diff.additions).toBeGreaterThan(0);
    expect(pendingWriteTitle("save_note")).toBe("Save this note?");

    const committed = await commitPreparedSaveNote(prepared, host, "undo-1");
    expect(committed.state).toBe("done");
    expect(committed.undoId).toBe("undo-1");
    expect(notes.get("survey-methodology-decisions")).toBe(
      [
        "---",
        "title: Survey methodology decisions",
        "keywords: survey, sampling, IRB, methods",
        "updated: 2026-12-21",
        "---",
        "Use a stratified sample.",
        "",
      ].join("\n"),
    );
    expect(undos.has("undo-1")).toBe(true);
    expect(JSON.parse(undos.get("undo-1")!).isNew).toBe(true);
  });

  it("save_note replaces a note with the exact same title and diffs against its old body", async () => {
    const old = writeNote({
      title: "Survey methodology decisions",
      keywords: ["old"],
      updated: "2026-12-01",
      body: "Old line.\n",
    });
    const { host, notes } = hostWithNotes({ "survey-methodology-decisions": old });
    const prepared = await prepareSaveNoteTool(
      {
        title: "Survey methodology decisions",
        keywords: ["new"],
        body: "New line.\n",
      },
      host,
      false,
    );
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    expect(prepared.slug).toBe("survey-methodology-decisions");
    expect(prepared.diff.deletions).toBeGreaterThan(0);
    expect(prepared.diff.additions).toBeGreaterThan(0);
    await commitPreparedSaveNote(prepared, host, "undo-2");
    expect(notes.get("survey-methodology-decisions")).toContain("New line.");
  });

  it("refuses save_note when memory is off", async () => {
    const { host } = hostWithNotes();
    const prepared = await prepareSaveNoteTool(
      { title: "A note", keywords: [], body: "Body" },
      host,
      true,
    );
    expect(prepared.ok).toBe(false);
    if (prepared.ok) return;
    const parsed = parseResult(prepared.result.content);
    expect(parsed.code).toBe("MEMORY_OFF");
  });

  it("removes the memory tools when memory is off", () => {
    const off = toolsFor(false, { memoryOff: true }).map((tool) => tool.name);
    expect(off).not.toContain("recall");
    expect(off).not.toContain("save_note");
    expect(off).not.toContain("remember");
    expect(stepsLabel([
      {
        id: "r1",
        name: "recall",
        input: { query: "x" },
        result: { content: "status: ok\n---\n", isError: false },
        state: "done",
      },
    ])).toBe("Looked around");
  });
});
