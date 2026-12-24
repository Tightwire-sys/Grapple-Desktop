// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import Markdown from "./Markdown";
import { AssistantMessage } from "./Workspace";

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

describe("stage 43: math rendering", () => {
  it("renders inline $x^2$ as a KaTeX element", () => {
    const { container } = render(<Markdown text="$x^2$" />);
    expect(container.querySelector(".katex")).toBeTruthy();
  });

  it("renders \\(...\\) inline math and keeps the thin space in \\,dt", () => {
    const { container } = render(<Markdown text={"Compute \\(\\int_0^1 f(t)\\,dt\\)."} />);
    expect(container.querySelector(".katex")).toBeTruthy();
    expect(container.querySelector(".katex .mspace")).toBeTruthy();
  });

  it("renders $$ on its own lines as a katex-display block", () => {
    const { container } = render(<Markdown text={"$$\nx^2 + y^2\n$$"} />);
    expect(container.querySelector(".katex-display")).toBeTruthy();
  });

  it("renders \\[...\\] as display math", () => {
    const { container } = render(<Markdown text={"Before\n\\[\n\\frac{1}{2}\n\\]\nAfter"} />);
    expect(container.querySelector(".katex-display")).toBeTruthy();
  });

  it("leaves currency as text", () => {
    const { container } = render(<Markdown text="$5 and $10 costs $3.50" />);
    expect(container.querySelector(".katex")).toBeNull();
    expect(container.textContent).toContain("$5 and $10 costs $3.50");
  });

  it("renders bad LaTeX without throwing", () => {
    let container: HTMLElement | null = null;
    expect(() => {
      const view = render(<Markdown text={"$\\frac{1}{$"} />);
      container = view.container;
    }).not.toThrow();
    expect(container).toBeTruthy();
  });

  it("does not render a link for \\href", () => {
    const { container } = render(
      <Markdown text={"$\\href{https://example.com}{click}$"} />,
    );
    expect(container.querySelector("a")).toBeNull();
  });

  it("renders math in Markdown files through the same component", () => {
    const { container } = render(<Markdown text={"# Notes\n\nEnergy is $E = mc^2$."} />);
    expect(container.querySelector(".katex")).toBeTruthy();
  });

  it("keeps Copy as Markdown at the original LaTeX source", async () => {
    const raw = "The integral is $\\int_0^1 f(t)\\,dt$.";
    render(
      <AssistantMessage
        message={{
          id: "m1",
          role: "assistant",
          text: raw,
          createdAt: "2026-12-16T10:00:00.000Z",
        }}
        receipt={undefined}
        onSelect={() => {}}
        onOpenSettings={() => {}}
      />,
    );
    expect(document.querySelector(".katex")).toBeTruthy();
    fireEvent.contextMenu(screen.getByTestId("assistant-message"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Copy as Markdown" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(raw));
  });
});
