import { describe, expect, it } from "vitest";
import { normalizeMath } from "./math";

describe("stage 43: normalizeMath", () => {
  it("turns inline \\(...\\) into inline double-dollar math", () => {
    expect(normalizeMath("A circle is \\(\\pi r^2\\).")).toBe(
      "A circle is $$\\pi r^2$$.",
    );
  });

  it("turns display \\[...\\] into a double-dollar block on its own lines", () => {
    expect(normalizeMath("Before\n\\[x^2 + y^2 = z^2\\]\nAfter")).toBe(
      "Before\n$$\nx^2 + y^2 = z^2\n$$\nAfter",
    );
  });

  it("keeps \\,dt and other LaTeX backslashes intact", () => {
    expect(normalizeMath("Compute $\\int_0^1 f(t)\\,dt$.")).toBe(
      "Compute $$\\int_0^1 f(t)\\,dt$$.",
    );
  });

  it("turns a Pandoc-valid single-dollar expression into inline math", () => {
    expect(normalizeMath("So $x^2$ is square.")).toBe("So $$x^2$$ is square.");
  });

  it("leaves currency alone", () => {
    expect(normalizeMath("$5 and $10")).toBe("$5 and $10");
    expect(normalizeMath("It costs $3.50 today.")).toBe("It costs $3.50 today.");
    expect(normalizeMath("$5.00 and $10.00")).toBe("$5.00 and $10.00");
  });

  it("never treats an escaped dollar as math", () => {
    expect(normalizeMath("Costs \\$5 and \\$10")).toBe("Costs \\$5 and \\$10");
    expect(normalizeMath("\\$x$")).toBe("\\$x$");
  });

  it("leaves inline code, fenced code and indented code untouched", () => {
    const source = [
      "Inline `$x$` and `\\(y\\)` stay.",
      "",
      "```tex",
      "$a$",
      "\\[b\\]",
      "```",
      "",
      "~~~",
      "$c$",
      "~~~",
      "",
      "    $d$",
    ].join("\n");
    expect(normalizeMath(source)).toBe(source);
  });

  it("handles a display block that spans lines", () => {
    expect(normalizeMath("\\[\na^2 + b^2 = c^2\n\\]")).toBe(
      "$$\na^2 + b^2 = c^2\n$$",
    );
  });

  it("handles a multi-line display block with surrounding text", () => {
    expect(normalizeMath("Text\n\\[\n\\frac{1}{2}\n\\]\nMore")).toBe(
      "Text\n$$\n\\frac{1}{2}\n$$\nMore",
    );
  });

  it("leaves an unclosed dollar as plain text", () => {
    expect(normalizeMath("price $x")).toBe("price $x");
    expect(normalizeMath("$x and $y")).toBe("$x and $y");
  });

  it("keeps existing double-dollar math exactly as written", () => {
    expect(normalizeMath("$$\nx^2\n$$")).toBe("$$\nx^2\n$$");
    expect(normalizeMath("Inline $$x^2$$ stays.")).toBe("Inline $$x^2$$ stays.");
  });

  it("does not treat a closing dollar followed by a digit as math", () => {
    expect(normalizeMath("$x$2")).toBe("$x$2");
  });

  it("does not treat an opening dollar followed by a space as math", () => {
    expect(normalizeMath("$ x$")).toBe("$ x$");
  });

  it("does not pair dollars across lines", () => {
    expect(normalizeMath("$x\ny$")).toBe("$x\ny$");
  });
});
