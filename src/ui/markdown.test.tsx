// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import Markdown from "./Markdown";

const writeText = vi.fn();

beforeEach(() => {
  window.localStorage.clear();
  writeText.mockReset();
  writeText.mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
});

afterEach(() => {
  cleanup();
  writeText.mockReset();
  Reflect.deleteProperty(navigator, "clipboard");
});

describe("GFM", () => {
  it("renders a table as a table", () => {
    const { container } = render(
      <Markdown text={"| Step | Owner |\n| --- | --- |\n| Publish | Mia |"} />,
    );

    expect(container.querySelector("table")).toBeTruthy();
    expect([...container.querySelectorAll("th")].map((cell) => cell.textContent)).toEqual([
      "Step",
      "Owner",
    ]);
    expect([...container.querySelectorAll("td")].map((cell) => cell.textContent)).toEqual([
      "Publish",
      "Mia",
    ]);
  });

  it("renders strikethrough, task lists and autolinks", () => {
    const { container } = render(
      <Markdown text={"~~old~~\n\n- [x] done\n\nhttps://example.com"} />,
    );

    expect(container.querySelector("del")?.textContent).toBe("old");
    expect(container.querySelector("input[type=checkbox]")).toBeTruthy();
    expect(container.querySelector("a")?.textContent).toBe("https://example.com");
  });
});

describe("raw HTML", () => {
  it("never creates an element for HTML in a reply", () => {
    const { container } = render(
      <Markdown
        text={'<img src=x onerror="alert(1)">\n\n<script>alert(1)</script>\n\nplain text'}
      />,
    );

    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("script")).toBeNull();
    expect(container.textContent).not.toContain("onerror");
    expect(container.textContent).toContain("plain text");
  });
});

describe("links", () => {
  it("drops a javascript: URL", () => {
    const { container } = render(<Markdown text={"[go](javascript:alert(1))"} />);
    const link = container.querySelector("a");

    expect(link?.getAttribute("href") ?? "").not.toContain("javascript");
    expect(link?.getAttribute("title") ?? "").not.toContain("javascript");
  });

  it("copies the URL on click, prevents navigation and says Link copied", async () => {
    const { container } = render(<Markdown text={"[docs](https://example.com/a)"} />);
    const link = container.querySelector("a");
    expect(link).toBeTruthy();
    expect(link?.getAttribute("title")).toBe("https://example.com/a");

    const notPrevented = fireEvent.click(link as Element);

    expect(notPrevented).toBe(false);
    expect(writeText).toHaveBeenCalledWith("https://example.com/a");
    expect(await screen.findByText("Link copied")).toBeTruthy();
  });

  it("says Couldn't copy. when the clipboard refuses", async () => {
    writeText.mockRejectedValueOnce(new Error("no clipboard"));
    const { container } = render(<Markdown text={"[docs](https://example.com/a)"} />);

    fireEvent.click(container.querySelector("a") as Element);

    expect(await screen.findByText("Couldn't copy.")).toBeTruthy();
  });
});

describe("images", () => {
  it("renders an image as a note, never an img", () => {
    const { container } = render(<Markdown text={"![a chart](https://example.com/x.png)"} />);

    expect(container.querySelector("img")).toBeNull();
    const note = screen.getByText("[image: a chart]");
    expect(note.getAttribute("title")).toBe("https://example.com/x.png");
  });
});

describe("code", () => {
  it("copies the exact fenced code", async () => {
    const code = "const x = 1;\n  return <x>;";
    render(<Markdown text={"```js\n" + code + "\n```"} />);

    fireEvent.click(screen.getByRole("button", { name: "Copy" }));

    await waitFor(() => expect(writeText).toHaveBeenCalledWith(code));
  });

  it("does not throw when a stream is cut mid-fence", () => {
    const full = "Here:\n\n```js\nconst x = 1;\n```\n\nDone.";
    const cut = full.slice(0, full.indexOf("1;"));
    const { rerender } = render(<Markdown text={cut} />);

    expect(() => rerender(<Markdown text={full} />)).not.toThrow();
    expect(screen.getByText("Done.")).toBeTruthy();
  });
});
