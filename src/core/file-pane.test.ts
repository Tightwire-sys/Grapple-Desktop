import { describe, expect, it } from "vitest";
import {
  FILE_DOC_MAX_BYTES,
  FILE_IMAGE_MAX_BYTES,
  FILE_VIEW_MAX_BYTES,
} from "./config";
import { viewFor } from "./file-pane";

describe("choosing the view for a file", () => {
  it("opens Markdown rendered", () => {
    expect(viewFor("notes.md", 100)).toBe("markdown");
    expect(viewFor("folder/readme.MARKDOWN", 100)).toBe("markdown");
  });

  it("opens text, code and data in the editor", () => {
    for (const name of ["notes.txt", "app.ts", "config.json", "table.csv", "site.yaml"]) {
      expect(viewFor(name, 100), name).toBe("editor");
    }
  });

  it("refuses files over the size limit before reading", () => {
    expect(viewFor("notes.md", FILE_VIEW_MAX_BYTES + 1)).toBe("too-large");
    expect(viewFor("notes.md", FILE_VIEW_MAX_BYTES)).toBe("markdown");
    expect(viewFor("paper.pdf", FILE_DOC_MAX_BYTES + 1)).toBe("too-large");
    expect(viewFor("paper.pdf", FILE_DOC_MAX_BYTES)).toBe("pdf");
    expect(viewFor("report.docx", FILE_DOC_MAX_BYTES + 1)).toBe("too-large");
    expect(viewFor("report.docx", FILE_DOC_MAX_BYTES)).toBe("docx");
    expect(viewFor("photo.png", FILE_IMAGE_MAX_BYTES + 1)).toBe("too-large");
    expect(viewFor("photo.png", FILE_IMAGE_MAX_BYTES)).toBe("image");
  });

  it("opens PDFs, Word files and images in their document views", () => {
    expect(viewFor("paper.pdf", 100)).toBe("pdf");
    expect(viewFor("folder/Paper.PDF", 100)).toBe("pdf");
    expect(viewFor("report.docx", 100)).toBe("docx");
    for (const name of ["photo.png", "photo.jpg", "photo.jpeg", "animation.gif", "pic.webp"]) {
      expect(viewFor(name, 100), name).toBe("image");
    }
  });

  it("refuses kinds the pane does not open yet", () => {
    for (const name of ["old.doc", "slides.pages", "Makefile"]) {
      expect(viewFor(name, 100), name).toBe("unsupported");
    }
    expect(viewFor("diagram.svg", 100)).toBe("editor");
  });
});
