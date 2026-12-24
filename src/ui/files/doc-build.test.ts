// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { docxParts } from "../../core/documents/docx";
import { parseMarkdown } from "../../core/documents/markdown";
import { buildDocx, buildDocument } from "./doc-build";
import { readDocument } from "./doc-tools";

const SOURCE = [
  "# Sleep and memory",
  "",
  "Three **questions** carry the review.",
  "",
  "- First item",
  "- Second item",
  "",
  "1. One",
  "2. Two",
  "",
  "> A quote",
  "",
  "```",
  "const answer = 42;",
  "```",
  "",
  "| Name | Value |",
  "| --- | --- |",
  "| Alpha | 1 |",
].join("\n");

function toBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

describe("buildDocx", () => {
  it("round-trips through readDocument and matches the source text without markup", async () => {
    const bytes = await buildDocument("docx", SOURCE, "study-guide");
    const read = await readDocument(toBuffer(bytes), "docx");
    expect(read.pages.join("\n")).toBe(
      [
        "Sleep and memory",
        "Three questions carry the review.",
        "First item",
        "Second item",
        "One",
        "Two",
        "A quote",
        "const answer = 42;",
        "Name | Value",
        "Alpha | 1",
      ].join("\n"),
    );
  });

  it("makes the same bytes twice from the same parts", async () => {
    const parts = docxParts(parseMarkdown(SOURCE), { title: "study-guide" });
    const first = await buildDocx(parts);
    const second = await buildDocx(parts);
    expect(Array.from(second)).toEqual(Array.from(first));
    expect(first.byteLength).toBeGreaterThan(0);
  });
});
