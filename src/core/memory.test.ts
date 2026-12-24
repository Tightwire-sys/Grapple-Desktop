import { describe, expect, it } from "vitest";
import {
  MEMORY_CHARS_PER_TOKEN,
  MEMORY_FACT_MAX_CHARS,
  MEMORY_TOKEN_BUDGET,
  MEMORY_UNDO_MS,
} from "./config";
import {
  addFact,
  editFact,
  estimateTokens,
  forgetFact,
  memoryPrompt,
  normalizeFact,
  parseMemory,
} from "./memory";

const FILE = [
  "# Memory",
  "",
  "- I write in American English.",
  "stray line kept",
  "- My defense is in April 2027.",
  "",
  "A closing note.",
  "",
].join("\n");

describe("stage 39: memory config", () => {
  it("holds the budget, chars per token, fact limit and undo time", () => {
    expect(MEMORY_TOKEN_BUDGET).toBe(1000);
    expect(MEMORY_CHARS_PER_TOKEN).toBe(4);
    expect(MEMORY_FACT_MAX_CHARS).toBe(280);
    expect(MEMORY_UNDO_MS).toBe(10_000);
  });
});

describe("stage 39: parseMemory", () => {
  it("reads only the - lines, trimmed, with their line numbers", () => {
    expect(parseMemory(FILE)).toEqual({
      facts: [
        { line: 2, text: "I write in American English." },
        { line: 4, text: "My defense is in April 2027." },
      ],
    });
  });

  it("ignores headings, blank lines, stray text and empty bullets", () => {
    const text = "# Memory\n\nnot a fact\n-   spaced   \n- \n- fine\r\n";
    expect(parseMemory(text)).toEqual({
      facts: [
        { line: 3, text: "spaced" },
        { line: 5, text: "fine" },
      ],
    });
  });

  it("returns no facts for an empty file", () => {
    expect(parseMemory("")).toEqual({ facts: [] });
  });
});

describe("stage 39: changing the memory file", () => {
  it("adds the first fact to a new file with the header", () => {
    expect(addFact("", "I prefer metric units.")).toBe(
      "# Memory\n\n- I prefer metric units.\n",
    );
  });

  it("appends a fact without changing any earlier byte", () => {
    const next = addFact(FILE, "I use Zotero.");
    expect(next).toBe(`${FILE}- I use Zotero.\n`);
    expect(next.startsWith(FILE)).toBe(true);
  });

  it("appends on a new line when the file has no trailing newline", () => {
    const text = "# Memory\n\n- one";
    expect(addFact(text, "two")).toBe("# Memory\n\n- one\n- two\n");
  });

  it("edits only the target fact's line", () => {
    const next = editFact(FILE, 4, "My defense is in May 2027.");
    const lines = next.split("\n");
    const before = FILE.split("\n");
    expect(lines[4]).toBe("- My defense is in May 2027.");
    for (const index of [0, 1, 2, 3, 5, 6, 7]) {
      expect(lines[index]).toBe(before[index]);
    }
  });

  it("forgets only the target fact's line", () => {
    const next = forgetFact(FILE, 2);
    expect(next).toBe(
      ["# Memory", "", "stray line kept", "- My defense is in April 2027.", "", "A closing note.", ""].join(
        "\n",
      ),
    );
    expect(next).not.toContain("I write in American English.");
  });

  it("leaves the file unchanged when the target line is not a fact", () => {
    expect(editFact(FILE, 0, "nope")).toBe(FILE);
    expect(forgetFact(FILE, 3)).toBe(FILE);
    expect(forgetFact(FILE, 99)).toBe(FILE);
  });

  it("folds newlines in added and edited facts into spaces", () => {
    expect(normalizeFact("  line one\nline two\r\nline three  ")).toEqual({
      ok: true,
      text: "line one line two line three",
    });
    const next = editFact(FILE, 2, "first\nsecond");
    expect(next.split("\n")[2]).toBe("- first second");
  });

  it("refuses a fact longer than the limit with the exact sentence", () => {
    const tooLong = "x".repeat(MEMORY_FACT_MAX_CHARS + 1);
    expect(normalizeFact(tooLong)).toEqual({
      ok: false,
      error: "Keep it under 280 characters.",
    });
    expect(() => addFact("", tooLong)).toThrow("Keep it under 280 characters.");
    expect(() => editFact(FILE, 2, tooLong)).toThrow("Keep it under 280 characters.");
    const exact = "y".repeat(MEMORY_FACT_MAX_CHARS);
    expect(normalizeFact(exact)).toEqual({ ok: true, text: exact });
  });

  it("keeps CRLF line endings of the other lines byte-identical", () => {
    const crlf = "# Memory\r\n\r\n- one\r\n- two\r\n";
    const edited = editFact(crlf, 2, "updated");
    expect(edited).toBe("# Memory\r\n\r\n- updated\r\n- two\r\n");
    const forgotten = forgetFact(crlf, 3);
    expect(forgotten).toBe("# Memory\r\n\r\n- one\r\n");
  });
});

describe("stage 39: memoryPrompt and estimateTokens", () => {
  it("makes the exact prompt with no trailing newline", () => {
    expect(memoryPrompt(["fact one", "fact two"])).toBe(
      "About the person you are helping (from Grapple memory):\n- fact one\n- fact two",
    );
    expect(memoryPrompt(parseMemory(FILE).facts)).toBe(
      "About the person you are helping (from Grapple memory):\n- I write in American English.\n- My defense is in April 2027.",
    );
  });

  it("returns null with no facts", () => {
    expect(memoryPrompt([])).toBeNull();
    expect(memoryPrompt(parseMemory("# Memory\n\nnothing").facts)).toBeNull();
  });

  it("estimates tokens as ceil(length / chars per token)", () => {
    expect(estimateTokens("")).toBe(0);
    expect(estimateTokens("abcd")).toBe(1);
    expect(estimateTokens("abcde")).toBe(2);
    expect(estimateTokens("a".repeat(401))).toBe(101);
  });
});
