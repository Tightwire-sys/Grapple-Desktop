import { describe, expect, it } from "vitest";
import {
  PDF_FONTS,
  PDF_FONT_SIZE_PT,
  PDF_MONO_FONTS,
  PDF_MONO_SIZE_PT,
} from "../config";
import { parseMarkdown } from "./markdown";
import type { Block } from "./markdown";
import { typstSource, typstString } from "./typst";

function source(markdown: string, title = "study-guide"): string {
  return typstSource(parseMarkdown(markdown), { title, source: markdown });
}

/** Decode every Typst double-quoted string literal in order. */
function stringLiterals(text: string): string[] {
  const out: string[] = [];
  let index = 0;
  while (index < text.length) {
    if (text[index] !== '"') {
      index += 1;
      continue;
    }
    let value = "";
    index += 1;
    while (index < text.length && text[index] !== '"') {
      const char = text[index] ?? "";
      if (char === "\\") {
        const next = text[index + 1] ?? "";
        if (next === "n") value += "\n";
        else if (next === "r") value += "\r";
        else if (next === "t") value += "\t";
        else value += next;
        index += 2;
      } else {
        value += char;
        index += 1;
      }
    }
    out.push(value);
    index += 1;
  }
  return out;
}

describe("typstString", () => {
  it("escapes backslash, quote, newline, carriage return and tab", () => {
    expect(typstString('a\\b"c\nd\re\tf')).toBe('"a\\\\b\\"c\\nd\\re\\tf"');
  });

  it("removes characters XML 1.0 forbids", () => {
    expect(typstString("ok\u0001still")).toBe('"okstill"');
  });
});

describe("typstSource blocks and inlines", () => {
  it("renders headings and paragraphs with every piece of text in a string literal", () => {
    const out = source("# One\n\nHello **bold** *italic* `code` [site](https://example.com).");
    expect(out).toContain('#heading(level: 1)[#"One"]');
    expect(out).toContain(
      '#par[#"Hello "#strong[#"bold"]#" "#emph[#"italic"]#" "#raw("code")#" "#link("https://example.com")[#"site"]#"."]',
    );
  });

  it("renders bullet lists with nested lists inside an item", () => {
    const out = source("- One\n  - Nested\n- Two");
    expect(out).toContain(
      '#list(tight: true, [#"One"#list(tight: true, [#"Nested"])], [#"Two"])',
    );
  });

  it("renders numbered lists", () => {
    const out = source("1. One\n2. Two");
    expect(out).toContain('#enum(tight: true, [#"One"], [#"Two"])');
  });

  it("renders block quotes", () => {
    const out = source("> Quoted words");
    expect(out).toContain('#quote(block: true)[#"Quoted words"]');
  });

  it("renders code blocks as raw blocks with an escaped string", () => {
    const out = source('```\nlet x = "#not code";\n```');
    expect(out).toContain('#raw(block: true, "let x = \\"#not code\\";")');
  });

  it("renders horizontal rules", () => {
    const out = source("---");
    expect(out).toContain("#line(length: 100%, stroke: 0.5pt + gray)");
  });

  it("renders tables with a header and escaped cells", () => {
    const out = source("| Name | **Value** |\n| --- | --- |\n| Alpha | 1 |");
    expect(out).toContain(
      '#table(columns: 2, stroke: 0.5pt + gray, table.header([#"Name"], [#strong[#"Value"]]), [#"Alpha"], [#"1"])',
    );
  });

  it("renders only allowed URLs as links", () => {
    const out = source("[ok](https://example.com) [bad](javascript:alert(1))");
    expect(out).toContain('#link("https://example.com")[#"ok"]');
    expect(out).not.toContain('#link("javascript:');
  });
});

describe("typstSource hostile text", () => {
  it("keeps hostile text inside string literals and decodes back exactly once", () => {
    const hostile = [
      '#read("x")',
      "#import",
      "]",
      "[",
      '"',
      "\\",
      "$",
      "*",
      "_",
      "`",
      "<",
      ">",
      "@",
      "=",
      "//",
      "/*",
      "\n",
      "\u0001",
    ].join(" ");
    const cleaned = hostile.replace("\u0001", "");
    const model: Block[] = [
      { type: "paragraph", inlines: [{ type: "text", text: hostile }] },
    ];
    const out = typstSource(model, { title: "safe", source: "Body" });
    expect(out).not.toContain("\u0001");
    expect(out).toContain('#par[#"');
    const literals = stringLiterals(out);
    expect(literals.filter((value) => value === cleaned)).toHaveLength(1);
    expect(literals.filter((value) => value.includes('#read("x")'))).toHaveLength(1);
    expect(out.match(/#read\("/g)).toBeNull();
  });

  it("escapes the title in the preamble", () => {
    const out = typstSource([], { title: 'a"b\\c', source: "Body" });
    expect(out).toContain('#set document(title: "a\\"b\\\\c")');
  });
});

describe("typstSource preamble and determinism", () => {
  it("uses PDF_FONTS, US Letter and 1-inch margins", () => {
    const out = source("Body");
    const fonts = PDF_FONTS.map((name) => `"${name}"`).join(", ");
    const mono = PDF_MONO_FONTS.map((name) => `"${name}"`).join(", ");
    expect(out).toContain('#set document(title: "study-guide")');
    expect(out).toContain('#pdf.attach("grapple-source.md", bytes("Body"),');
    expect(out).toContain('#set page(paper: "us-letter", margin: 1in)');
    expect(out).toContain(
      `#set text(font: (${fonts}), size: ${PDF_FONT_SIZE_PT}pt, lang: "en")`,
    );
    expect(out).toContain(
      `#show raw: set text(font: (${mono}), size: ${PDF_MONO_SIZE_PT}pt)`,
    );
    expect(out).toContain("#set par(justify: false, leading: 0.65em)");
    expect(out).toContain("#show heading: set block(above: 1.4em, below: 0.7em)");
    expect(out).toContain("#show link: underline");
  });

  it("gives the same source byte for byte for the same model", () => {
    const markdown = "# Sleep\n\nA paragraph with **bold** and `code`.\n\n- One\n- Two";
    expect(source(markdown)).toBe(source(markdown));
  });
});

describe("typstSource embedded source", () => {
  it("adds the attach line once, right after #set document", () => {
    const out = source("# One", "study-guide");
    const line =
      '#pdf.attach("grapple-source.md", bytes("# One"), mime-type: "text/markdown", description: "Grapple source")';
    expect(out.match(/#pdf\.attach\(/g)).toHaveLength(1);
    expect(out).toContain(`#set document(title: "study-guide")\n${line}\n#set page(`);
  });

  it("puts the exact source in a string literal, including hostile text", () => {
    const hostile = '#read("x") ] [ "quote" \\ $ * _ ` < > @ = // /*\n\u0001';
    const out = typstSource([], { title: "safe", source: hostile });
    const cleaned = hostile.replace("\u0001", "");
    expect(out).not.toContain("\u0001");
    const literals = stringLiterals(out);
    expect(literals.filter((value) => value === cleaned)).toHaveLength(1);
    expect(out.match(/#read\("/g)).toBeNull();
  });
});
