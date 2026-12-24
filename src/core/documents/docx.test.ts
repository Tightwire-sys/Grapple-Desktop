import { describe, expect, it } from "vitest";
import { docxParts } from "./docx";
import { parseMarkdown } from "./markdown";

const DOC_PART = "word/doc" + "ument.xml";
const DOC_RELS = "word/_rels/doc" + "ument.xml.rels";
const PART_NAMES = [
  "[Content_Types].xml",
  "_rels/.rels",
  DOC_PART,
  "word/styles.xml",
  "word/numbering.xml",
  DOC_RELS,
  "docProps/core.xml",
  "grapple/source.md",
];

function parts(markdown: string, title = "study-guide") {
  return docxParts(parseMarkdown(markdown), { title });
}

describe("docxParts", () => {
  it("returns the eight Word package parts, including the embedded source", () => {
    expect(Object.keys(parts("# Title")).sort()).toEqual([...PART_NAMES].sort());
  });

  it("uses Word's built-in styles, the Aptos font with Calibri fallback and US Letter margins", () => {
    const xml = parts(
      "# One\n\n## Two\n\n### Three\n\nBody\n\n> Quote\n\n- Item\n\n1. One\n\n```\ncode\n```\n\nInline `code`.",
    );
    const styles = xml["word/styles.xml"]!;
    for (const style of [
      "Heading1",
      "Heading2",
      "Heading3",
      "Normal",
      "Quote",
      "ListParagraph",
      "Code",
    ]) {
      expect(styles).toContain(`w:styleId="${style}"`);
    }
    expect(styles).toContain('w:ascii="Aptos"');
    expect(styles).toContain("Calibri");
    const document = xml[DOC_PART]!;
    expect(document).toContain('w:w="12240"');
    expect(document).toContain('w:h="15840"');
    expect(document).toContain('w:left="1440"');
    expect(document).toContain('w:top="1440"');
    expect(xml["word/numbering.xml"]).toContain("w:abstractNum");
    expect(xml["word/numbering.xml"]).toContain("w:lvlText");
  });

  it("uses hyperlink relationships with TargetMode External for links", () => {
    const xml = parts("[Site](https://example.com/a?b=1&c=2)");
    expect(xml[DOC_PART]).toContain("<w:hyperlink ");
    const rels = xml[DOC_RELS]!;
    expect(rels).toContain("relationships/hyperlink");
    expect(rels).toContain("Target=\"https://example.com/a?b=1&amp;c=2\"");
    expect(rels).toContain('TargetMode="External"');
  });

  it("marks list paragraphs with numbering and tables with a header row", () => {
    const xml = parts("- One\n  - Two\n\n1. First\n\n| A | B |\n| --- | --- |\n| 1 | 2 |");
    const document = xml[DOC_PART]!;
    expect(document).toContain('w:pStyle w:val="ListParagraph"');
    expect(document).toContain("<w:numPr>");
    expect(document).toContain("<w:tblHeader/>");
    expect(document).toContain('w:tblStyle w:val="TableGrid"');
  });

  it("writes the file name without .docx as the title and no dates", () => {
    const core = parts("# Title", "study-guide")["docProps/core.xml"]!;
    expect(core).toContain("<dc:title>study-guide</dc:title>");
    expect(core).not.toContain("dcterms:created");
    expect(core).not.toContain("dcterms:modified");
  });

  it("escapes hostile XML text and removes forbidden control characters", () => {
    const hostile = "</w:t><w:t> & \"quoted\" 'single' ]]> \u0001end";
    const document = parts(hostile)[DOC_PART]!;
    expect(document).toContain("&lt;/w:t&gt;&lt;w:t&gt;");
    expect(document).toContain("&amp;");
    expect(document).toContain("&quot;quoted&quot;");
    expect(document).toContain("&apos;single&apos;");
    expect(document).toContain("]]&gt;");
    expect(document).not.toContain("\u0001");
    expect(document).not.toContain("</w:t><w:t>");
  });

  it("gives the same parts byte for byte for the same Markdown", () => {
    const source = "# Sleep\n\nA paragraph with **bold** and `code`.\n\n- One\n- Two";
    expect(parts(source)).toEqual(parts(source));
  });

  it("declares and links the hidden Markdown source part", () => {
    const xml = parts("# Sleep\n");
    expect(xml["[Content_Types].xml"]).toContain(
      '<Default Extension="md" ContentType="text/markdown"/>',
    );
    expect(xml["_rels/.rels"]).toContain(
      '<Relationship Id="rIdGrappleSource" Type="https://grapple.app/relationships/source" Target="grapple/source.md"/>',
    );
    expect(xml["grapple/source.md"]).toContain("<!-- grapple: source v1 sha256=");
  });
});
