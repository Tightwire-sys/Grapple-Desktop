import { describe, expect, it } from "vitest";
import { FILE_VIEW_MAX_BYTES, LINK_MAX_CHARS } from "./config";
import { viewFor } from "./file-pane";
import {
  HTML_PREVIEW_PREFIX,
  htmlPreviewDoc,
  isHtmlName,
} from "./html-preview";

describe("stage 52: HTML files in the file pane", () => {
  it("gives html for .html and .htm files up to the view limit", () => {
    expect(isHtmlName("sheet.html")).toBe(true);
    expect(isHtmlName("folder/Sheet.HTM")).toBe(true);
    expect(isHtmlName("sheet.txt")).toBe(false);
    expect(isHtmlName("sheet.xhtml")).toBe(false);
    expect(viewFor("sheet.html", 100)).toBe("html");
    expect(viewFor("folder/Sheet.HTML", 100)).toBe("html");
    expect(viewFor("folder/sheet.htm", 100)).toBe("html");
    expect(viewFor("sheet.html", FILE_VIEW_MAX_BYTES)).toBe("html");
    expect(viewFor("sheet.html", FILE_VIEW_MAX_BYTES + 1)).toBe("too-large");
    expect(viewFor("sheet.htm", FILE_VIEW_MAX_BYTES + 1)).toBe("too-large");
  });

  it("leaves every other kind unchanged", () => {
    expect(viewFor("notes.md", 100)).toBe("markdown");
    expect(viewFor("notes.txt", 100)).toBe("editor");
    expect(viewFor("app.ts", 100)).toBe("editor");
    expect(viewFor("data.json", 100)).toBe("editor");
    expect(viewFor("paper.pdf", 100)).toBe("pdf");
    expect(viewFor("report.docx", 100)).toBe("docx");
    expect(viewFor("photo.png", 100)).toBe("image");
    expect(viewFor("old.doc", 100)).toBe("unsupported");
    expect(viewFor("page.html.txt", 100)).toBe("editor");
  });

  it("builds the srcdoc prefix character for character", () => {
    const expected =
      `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:"><base target="_blank">`;
    expect(HTML_PREVIEW_PREFIX).toBe(expected);
  });

  it("caps links at 2,048 characters", () => {
    expect(LINK_MAX_CHARS).toBe(2048);
  });

  it("keeps the file text unchanged after the prefix", () => {
    const text = "<!doctype html>\n<html><body><h1>Sheet</h1></body></html>\n";
    const doc = htmlPreviewDoc(text);
    expect(doc.startsWith(HTML_PREVIEW_PREFIX)).toBe(true);
    expect(doc.slice(HTML_PREVIEW_PREFIX.length)).toBe(text);
  });
});
