import { describe, expect, it } from "vitest";
import { plainTitle, titleFromMessage } from "./conversation";

describe("titleFromMessage", () => {
  it("takes the first 40 characters exactly", () => {
    const text = "1234567890123456789012345678901234567890extra";
    expect(titleFromMessage(text)).toBe("1234567890123456789012345678901234567890");
  });

  it("counts code points, so an emoji is one character", () => {
    const text = "😀".repeat(41);
    expect(titleFromMessage(text)).toBe("😀".repeat(40));
    expect(Array.from(titleFromMessage(text))).toHaveLength(40);
  });

  it("leaves a short message alone", () => {
    expect(titleFromMessage("Hello")).toBe("Hello");
  });
});

describe("plainTitle", () => {
  it("drops inline code and emphasis marks", () => {
    expect(plainTitle("`x^2=4` _answer_?")).toBe("x^2=4 answer?");
  });

  it("drops heading marks, strong marks and link targets", () => {
    expect(plainTitle("## **Plan** for [Friday](https://x.y)")).toBe("Plan for Friday");
  });

  it("skips a fence line and takes the first code line", () => {
    expect(plainTitle("```js\nconst x = 1;\n```")).toBe("const x = 1;");
  });

  it("keeps literal stars and underscores inside words", () => {
    expect(plainTitle("snake_case and 2 * 3")).toBe("snake_case and 2 * 3");
  });

  it("drops escapes from escaped punctuation", () => {
    expect(plainTitle("2 \\* 3 and snake\\_case")).toBe("2 * 3 and snake_case");
  });

  it("drops quote and list markers and collapses spaces", () => {
    expect(plainTitle("> **  Hello   there  **")).toBe("Hello there");
    expect(plainTitle("- one\n- two")).toBe("one");
    expect(plainTitle("3. item")).toBe("item");
  });
});

