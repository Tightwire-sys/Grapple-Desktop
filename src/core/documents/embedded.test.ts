import { describe, expect, it } from "vitest";
import { sha256Hex } from "../sha256";
import {
  EMBEDDED_SOURCE_PATH,
  buildEmbeddedSource,
  embeddedSourceHeader,
  isEmbeddedSourceFresh,
  parseEmbeddedSource,
} from "./embedded";

const encoder = new TextEncoder();
const DOCUMENT_XML = '<w:document xmlns:w="x"><w:body/></w:document>';

describe("embedded document source", () => {
  it("round-trips the header and exact Markdown source", () => {
    const source = "# Sleep\n\nA **bold** line.\n";
    const part = buildEmbeddedSource(source, DOCUMENT_XML);
    const header = embeddedSourceHeader(DOCUMENT_XML);
    expect(part.startsWith(`${header}\n`)).toBe(true);
    expect(header).toBe(
      `<!-- grapple: source v1 sha256=${sha256Hex(encoder.encode(DOCUMENT_XML))} -->`,
    );
    const parsed = parseEmbeddedSource(part);
    expect(parsed).not.toBeNull();
    expect(parsed?.source).toBe(source);
    expect(isEmbeddedSourceFresh(parsed!, DOCUMENT_XML)).toBe(true);
    expect(isEmbeddedSourceFresh(parsed!, encoder.encode(DOCUMENT_XML))).toBe(true);
    expect(EMBEDDED_SOURCE_PATH).toBe("grapple/source.md");
  });

  it("is not fresh when the document bytes do not match the hash", () => {
    const parsed = parseEmbeddedSource(buildEmbeddedSource("# One", DOCUMENT_XML));
    expect(parsed).not.toBeNull();
    expect(isEmbeddedSourceFresh(parsed!, `${DOCUMENT_XML} `)).toBe(false);
  });

  it("returns null for missing or garbled headers", () => {
    expect(parseEmbeddedSource("# Just Markdown")).toBeNull();
    expect(parseEmbeddedSource("<!-- grapple: source v1 sha256=nothex -->\n# One")).toBeNull();
    expect(
      parseEmbeddedSource(`<!-- grapple: source v2 sha256=${"a".repeat(64)} -->\n# One`),
    ).toBeNull();
    expect(parseEmbeddedSource(`<!-- grapple: source v1 sha256=${"a".repeat(64)} --> extra\n# One`)).toBeNull();
  });
});
