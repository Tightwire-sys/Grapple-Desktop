import { describe, expect, it } from "vitest";
import { tidyEscapes } from "./markdown-escapes";

describe("tidyEscapes", () => {
  it("drops the backslash between word characters around an underscore", () => {
    expect(tidyEscapes("snake\\_case\\_name")).toBe("snake_case_name");
  });

  it("drops the backslash around a star with space on both sides", () => {
    expect(tidyEscapes("2 \\* 3 \\* 4")).toBe("2 * 3 * 4");
    expect(tidyEscapes("a \\* b")).toBe("a * b");
  });

  it("keeps escaped stars and underscores at the start of a block", () => {
    for (const markdown of [
      "\\* not a list",
      "- \\* nested?",
      "1. \\* x",
      "> \\* x",
      "a\n\\* b",
      "\\* \\* \\*",
      "\\_ \\_ \\_",
    ]) {
      expect(tidyEscapes(markdown)).toBe(markdown);
    }
    // Only the start-of-line escape is protected; the trailing one is safe.
    expect(tidyEscapes("\\_ a \\_")).toBe("\\_ a _");
  });

  it("keeps escapes that would turn into emphasis", () => {
    expect(tidyEscapes("\\_\\_init\\_\\_")).toBe("\\_\\_init\\_\\_");
    expect(tidyEscapes("\\*not italic\\*")).toBe("\\*not italic\\*");
  });

  it("drops a tilde escape unless another tilde is next to it", () => {
    expect(tidyEscapes("about \\~5")).toBe("about ~5");
    // Removing either escape would make the tildes into strikethrough marks.
    expect(tidyEscapes("\\~\\~x\\~\\~")).toBe("\\~\\~x\\~\\~");
  });

  it("leaves inline code and fenced code alone", () => {
    expect(tidyEscapes("`snake\\_case` and snake\\_case")).toBe(
      "`snake\\_case` and snake_case",
    );
    expect(tidyEscapes("```\nsnake\\_case\n2 \\* 3\n```")).toBe(
      "```\nsnake\\_case\n2 \\* 3\n```",
    );
    expect(tidyEscapes("```js\nconst snake\\_case = 1;\n```")).toBe(
      "```js\nconst snake\\_case = 1;\n```",
    );
  });

  it("keeps every other escape", () => {
    expect(tidyEscapes("\\# not a heading")).toBe("\\# not a heading");
    expect(tidyEscapes("a \\> b")).toBe("a \\> b");
  });

  it("keeps line edges working", () => {
    expect(tidyEscapes("_a_")).toBe("_a_");
  });
});
