// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { ChatGlyph, FolderSmallIcon, NoteGlyph } from "./FileIcons";
import { ICON_CHANNEL_FILL, bitmapToRectsWithMap } from "../../core/pixels/rects";

const REDRAWS = JSON.parse(
  readFileSync(`${process.cwd()}/docs/prototypes/file-icons/redraw.json`, "utf8"),
) as Record<string, string[]>;

function domRects(svg: Element) {
  return [...svg.children].map((element) => ({
    x: Number(element.getAttribute("x")),
    y: Number(element.getAttribute("y")),
    w: Number(element.getAttribute("width")),
    h: Number(element.getAttribute("height")),
    fill: element.getAttribute("fill"),
  }));
}

afterEach(cleanup);

const CASES = [
  { name: "folder-16", renderIcon: () => <FolderSmallIcon />, width: 16, height: 12 },
  { name: "chat-16", renderIcon: () => <ChatGlyph />, width: 16, height: 16 },
  { name: "about-16", renderIcon: () => <NoteGlyph />, width: 16, height: 16 },
] as const;

describe("Files tab icons", () => {
  for (const item of CASES) {
    it(`matches the ${item.name} redraw grid`, () => {
      const { container } = render(item.renderIcon());
      const svg = container.querySelector("svg");
      expect(svg).toBeTruthy();
      expect(domRects(svg as Element)).toEqual(
        bitmapToRectsWithMap(REDRAWS[item.name] ?? [], ICON_CHANNEL_FILL),
      );
      expect((svg as Element).getAttribute("width")).toBe(String(item.width));
      expect((svg as Element).getAttribute("height")).toBe(String(item.height));
    });
  }

  it("draws a tinted folder with --icon-2 from its color", () => {
    const { container } = render(<FolderSmallIcon color="green" />);
    const svg = container.querySelector("svg") as SVGSVGElement;
    expect(svg.getAttribute("data-folder-color")).toBe("green");
    expect(svg.style.getPropertyValue("--icon-2")).toBe("var(--px-folder-green)");
  });

  it("draws with crisp edges and no text", () => {
    const { container } = render(<FolderSmallIcon />);
    const svg = container.querySelector("svg") as Element;
    expect(svg.getAttribute("shape-rendering")).toBe("crispEdges");
    expect(svg.getAttribute("aria-hidden")).toBe("true");
  });
});
