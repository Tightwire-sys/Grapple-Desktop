import { describe, expect, it } from "vitest";
import { GREETINGS, pickGreeting } from "./words";

describe("the New tab greetings", () => {
  it("lists the six lines in order", () => {
    expect(GREETINGS).toEqual([
      "What to grapple?",
      "What are we hooking today?",
      "Throw me a question.",
      "What's on the line?",
      "Where to next?",
      "Reel something in.",
    ]);
  });

  it("picks at 0 and just under 1", () => {
    expect(pickGreeting(0)).toBe("What to grapple?");
    expect(pickGreeting(0.999999)).toBe("Reel something in.");
  });
});
