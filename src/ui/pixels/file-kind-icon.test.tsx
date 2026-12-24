// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { fileKind } from "../../core/file-kind";
import type { FileKind } from "../../core/file-kind";
import { viewFor } from "../../core/file-pane";
import FileKindIcon from "./FileKindIcon";

afterEach(() => cleanup());

describe("stage 35 fix: fileKind and file icons", () => {
  it("maps each extension to its kind", () => {
    expect(fileKind("notes.md")).toBe("md");
    expect(fileKind("README.markdown")).toBe("md");
    expect(fileKind("about.md")).toBe("md");
    expect(fileKind("notes.txt")).toBe("text");
    expect(fileKind("src/app.ts")).toBe("code");
    expect(fileKind("package.json")).toBe("data");
    expect(fileKind("data/table.csv")).toBe("data");
    expect(fileKind("config.yaml")).toBe("data");
    expect(fileKind("Cargo.toml")).toBe("data");
    expect(fileKind("brief.docx")).toBe("doc");
    expect(fileKind("paper.pdf")).toBe("pdf");
    expect(fileKind("binary.bin")).toBe("other");
    expect(fileKind("hero.png")).toBe("image");
    expect(fileKind("photo.JPG")).toBe("image");
    expect(fileKind("scan.heic")).toBe("image");
    expect(fileKind("memo.m4a")).toBe("audio");
    expect(fileKind("song.mp3")).toBe("audio");
    expect(fileKind("index.html")).toBe("web");
    expect(fileKind("page.htm")).toBe("web");
    expect(fileKind("logo.svg")).toBe("code");
    expect(fileKind("assets.zip")).toBe("archive");
    expect(fileKind("backup.tar.gz")).toBe("archive");
    expect(fileKind("Makefile")).toBe("other");
    expect(fileKind("data.bin")).toBe("other");
  });

  it("keeps the file pane's view choice for html and images", () => {
    expect(viewFor("index.html", 100)).toBe("html");
    expect(viewFor("hero.png", 100)).toBe("image");
  });

  it("renders each kind's icon", () => {
    const expected: Record<FileKind, string> = {
      md: "file-md-16",
      text: "file-text-16",
      code: "file-code-16",
      data: "file-data-16",
      doc: "file-doc-16",
      pdf: "file-pdf-16",
      image: "file-image-16",
      audio: "file-audio-16",
      web: "file-web-16",
      archive: "file-archive-16",
      other: "file-other-16",
    };
    for (const [kind, icon] of Object.entries(expected)) {
      const rendered = render(<FileKindIcon kind={kind as FileKind} />);
      const svg = rendered.container.querySelector("svg");
      expect(svg?.getAttribute("data-icon")).toBe(icon);
      expect(rendered.container.querySelector('[data-icon="about-16"]')).toBeNull();
      rendered.unmount();
    }
  });

  it("renders by file name too", () => {
    const rendered = render(<FileKindIcon name="notes.txt" />);
    expect(rendered.container.querySelector("svg")?.getAttribute("data-icon")).toBe(
      "file-text-16",
    );
  });
});
