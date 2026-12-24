import { describe, expect, it } from "vitest";
import { documentFormat, markerLine, readMarker, sourcePathFor } from "./source";

describe("document source paths and markers", () => {
  it("puts the source beside the document", () => {
    expect(sourcePathFor("Thesis/study-guide.docx")).toBe("Thesis/study-guide.md");
    expect(sourcePathFor("study-guide.docx")).toBe("study-guide.md");
    expect(sourcePathFor("Thesis/report.pdf")).toBe("Thesis/report.md");
    expect(sourcePathFor("report.pdf")).toBe("report.md");
  });

  it("reads the document format from the extension", () => {
    expect(documentFormat("study-guide.docx")).toBe("docx");
    expect(documentFormat("Thesis/report.pdf")).toBe("pdf");
    expect(documentFormat("notes.md")).toBeNull();
    expect(documentFormat("report.txt")).toBeNull();
  });

  it("writes the exact marker line", () => {
    expect(markerLine("study-guide.docx")).toBe("<!-- grapple: builds study-guide.docx -->");
    expect(markerLine("report.pdf")).toBe("<!-- grapple: builds report.pdf -->");
  });

  it("reads a valid marker on the first line", () => {
    expect(readMarker(`${markerLine("study-guide.docx")}\n# Title`)).toBe("study-guide.docx");
    expect(readMarker(`${markerLine("study-guide.docx")}\r\n# Title`)).toBe("study-guide.docx");
    expect(readMarker(`${markerLine("study-guide.pdf")}\n# Title`)).toBe("study-guide.pdf");
  });

  it("rejects a wrong extension, a slash, a later line and leading spaces", () => {
    expect(readMarker("<!-- grapple: builds study-guide.txt -->\n# Title")).toBeNull();
    expect(readMarker("<!-- grapple: builds dir/study-guide.pdf -->\n# Title")).toBeNull();
    expect(readMarker("<!-- grapple: builds .pdf -->\n# Title")).toBeNull();
    expect(readMarker(`# Title\n${markerLine("study-guide.docx")}`)).toBeNull();
    expect(readMarker(` ${markerLine("study-guide.docx")}\n# Title`)).toBeNull();
    expect(readMarker("<!-- grapple: builds study-guide.docx --> extra\n# Title")).toBeNull();
  });
});
