import { describe, expect, it } from "vitest";
import { parseMarkdown } from "./markdown";
import type { Block, Inline } from "./markdown";
import { markerLine } from "./source";

function textOfInlines(inlines: readonly Inline[]): string {
  return inlines.map((run) => run.text).join("");
}

function textOfBlocks(blocks: readonly Block[]): string {
  return blocks
    .map((block) => {
      switch (block.type) {
        case "heading":
        case "paragraph":
        case "quote":
          return textOfInlines(block.inlines);
        case "code":
          return block.text;
        case "list":
          return block.items.map((item) => textOfInlines(item.inlines)).join("\n");
        case "table":
          return [...block.header, ...block.rows.flat()]
            .map((cell) => textOfInlines(cell))
            .join("\n");
        case "rule":
          return "";
      }
    })
    .join("\n");
}

function modelText(blocks: readonly Block[]): string {
  const urls: string[] = [];
  function collect(inlines: readonly Inline[]): void {
    for (const run of inlines) if (run.url !== undefined) urls.push(run.url);
  }
  for (const block of blocks) {
    if (block.type === "heading" || block.type === "paragraph" || block.type === "quote") {
      collect(block.inlines);
    } else if (block.type === "list") {
      for (const item of block.items) collect(item.inlines);
    } else if (block.type === "table") {
      for (const cell of [...block.header, ...block.rows.flat()]) collect(cell);
    }
  }
  return `${textOfBlocks(blocks)}\n${urls.join(" ")}`;
}

function sourceWords(source: string): string[] {
  return source
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*\d+[.)]\s+/gm, "")
    .replace(/^>\s?/gm, "")
    .replace(/^```.*$/gm, "")
    .replace(/^---$/gm, "")
    .match(/[A-Za-z0-9]+/g) ?? [];
}

describe("markdown parser blocks", () => {
  it("parses headings 1 to 3 and maps 4 through 6 to 3", () => {
    const blocks = parseMarkdown("# One\n## Two\n### Three\n#### Four\n##### Five\n###### Six");
    expect(blocks).toHaveLength(6);
    expect(blocks.map((block) => (block.type === "heading" ? [block.level, textOfInlines(block.inlines)] : null))).toEqual([
      [1, "One"],
      [2, "Two"],
      [3, "Three"],
      [3, "Four"],
      [3, "Five"],
      [3, "Six"],
    ]);
  });

  it("parses paragraphs", () => {
    const blocks = parseMarkdown("A plain paragraph.\nA second line.\n\nAnother paragraph.");
    expect(blocks).toHaveLength(2);
    expect(blocks[0]?.type).toBe("paragraph");
    expect(textOfBlocks(blocks)).toBe("A plain paragraph.\nA second line.\nAnother paragraph.");
  });

  it("parses bullet and numbered lists with two levels by indent", () => {
    const blocks = parseMarkdown("- first\n  - nested\n- second\n\n1. one\n  1. one-one\n2. two");
    expect(blocks).toHaveLength(2);
    expect(blocks[0]?.type).toBe("list");
    if (blocks[0]?.type === "list") {
      expect(blocks[0].ordered).toBe(false);
      expect(blocks[0].items.map((item) => [item.level, item.ordered, textOfInlines(item.inlines)])).toEqual([
        [0, false, "first"],
        [1, false, "nested"],
        [0, false, "second"],
      ]);
    }
    expect(blocks[1]?.type).toBe("list");
    if (blocks[1]?.type === "list") {
      expect(blocks[1].ordered).toBe(true);
      expect(blocks[1].items.map((item) => [item.level, item.ordered, textOfInlines(item.inlines)])).toEqual([
        [0, true, "one"],
        [1, true, "one-one"],
        [0, true, "two"],
      ]);
    }
  });

  it("parses block quotes", () => {
    const blocks = parseMarkdown("> First line\n> Second line");
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.type).toBe("quote");
    if (blocks[0]?.type === "quote") {
      expect(textOfInlines(blocks[0].inlines)).toBe("First line\nSecond line");
    }
  });

  it("parses fenced code blocks literally", () => {
    const blocks = parseMarkdown("```\n# not a heading\n**not bold**\n```");
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toEqual({
      type: "code",
      text: "# not a heading\n**not bold**",
    });
  });

  it("parses horizontal rules", () => {
    expect(parseMarkdown("---")).toEqual([{ type: "rule" }]);
  });

  it("parses GFM pipe tables with inline cells", () => {
    const blocks = parseMarkdown("| Name | **Value** |\n| --- | :---: |\n| Alpha | 12 |\n| Beta | 34 |");
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.type).toBe("table");
    if (blocks[0]?.type === "table") {
      expect(blocks[0].header.map(textOfInlines)).toEqual(["Name", "Value"]);
      expect(blocks[0].header[1]?.[0]?.bold).toBe(true);
      expect(blocks[0].rows.map((row) => row.map(textOfInlines))).toEqual([
        ["Alpha", "12"],
        ["Beta", "34"],
      ]);
    }
  });

  it("reads all three line endings as newlines", () => {
    expect(parseMarkdown("# One\r\n\r\n# Two\rThree")).toMatchObject([
      { type: "heading", level: 1 },
      { type: "heading", level: 1 },
      { type: "paragraph" },
    ]);
  });
});

describe("markdown parser inline forms", () => {
  function runs(source: string): Inline[] {
    const blocks = parseMarkdown(source);
    const first = blocks[0];
    if (first?.type !== "paragraph") throw new Error("Expected a paragraph");
    return first.inlines;
  }

  it("parses bold, both italics and inline code", () => {
    expect(runs("A **bold** *star* _under_ `code` line.")).toEqual([
      { type: "text", text: "A " },
      { type: "text", text: "bold", bold: true },
      { type: "text", text: " " },
      { type: "text", text: "star", italic: true },
      { type: "text", text: " " },
      { type: "text", text: "under", italic: true },
      { type: "text", text: " " },
      { type: "text", text: "code", code: true },
      { type: "text", text: " line." },
    ]);
  });

  it("turns only http, https and mailto links into links", () => {
    const parsed = runs(
      "[http](http://example.com) [https](https://example.com) [mail](mailto:a@example.com) [bad](javascript:alert(1))",
    );
    const links = parsed.filter((run) => run.url !== undefined);
    expect(links.map((run) => [run.text, run.url])).toEqual([
      ["http", "http://example.com"],
      ["https", "https://example.com"],
      ["mail", "mailto:a@example.com"],
    ]);
    expect(parsed.map((run) => run.text).join("")).toBe("http https mail bad");
  });

  it("keeps images, HTML and footnotes as literal source text", () => {
    const source = 'See ![alt text](pic.png) and <span class="x">html</span> plus note[^1].';
    expect(textOfInlines(runs(source))).toBe(source);
  });

  it("keeps a legacy marker line as plain text", () => {
    const marked = `${markerLine("study-guide.docx")}\n# Title\n\nBody`;
    const blocks = parseMarkdown(marked);
    expect(blocks.map((block) => block.type)).toEqual(["paragraph", "heading", "paragraph"]);
    expect(textOfBlocks(blocks)).toContain("grapple: builds study-guide.docx");

    const second = parseMarkdown(`# Title\n${markerLine("study-guide.docx")}`);
    expect(textOfBlocks(second)).toContain("grapple: builds study-guide.docx");
  });
});

describe("markdown parser never loses text", () => {
  const FIXTURES = [
    "# Heading one\n\nParagraph with **bold** and *italic* and _under_ and `code` and [link](https://example.com/page).",
    "- first item\n  - nested item\n- second item",
    "1. one\n  1. one-one\n2. two",
    "> quoted words\n> more quote",
    "```\nconst answer = 42;\n```",
    "---",
    "| Name | Value |\n| --- | --- |\n| Alpha | 12 |\n| Beta | 34 |",
    "Literal ![pic](cat.png) <b>tag</b> note[^1] and <div>html</div>.",
  ];

  it("keeps every non-markup source word in the model text", () => {
    for (const source of FIXTURES) {
      const model = modelText(parseMarkdown(source)).toLowerCase();
      for (const word of sourceWords(source)) {
        expect(model, `${JSON.stringify(source)} lost ${word}`).toContain(word.toLowerCase());
      }
    }
  });
});
