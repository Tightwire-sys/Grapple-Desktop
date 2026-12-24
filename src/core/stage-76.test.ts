import { describe, expect, it } from "vitest";
import { CHAT_TEXT_DEFAULT, CHAT_TEXT_SIZES } from "./config";

describe("stage 76: chat text sizes", () => {
  it("lists the five sizes in order with Default as the default", () => {
    expect(CHAT_TEXT_SIZES).toEqual(["smaller", "small", "default", "large", "larger"]);
    expect(CHAT_TEXT_DEFAULT).toBe("default");
  });
});
