import { describe, expect, it } from "vitest";
import { NOW_LINE_CLOSE, NOW_LINE_OPEN, NOW_LINE_PREFIX } from "./config";
import {
  nowLine,
  receiptTimeFromMessages,
  receiptTimeLabel,
  storedNowLine,
  userTextForProvider,
} from "./now";
import type { Message } from "./types";

const LINE = "Tue 2026-12-15, 10:24 PM, America/New_York";
const NEW_LINE = `[Local time from Grapple, not written by the person: ${LINE}]`;
const OLD_LINE = `Now: ${LINE}`;

describe("stage 42: the date line", () => {
  it("formats local date, 12-hour time and IANA zone in New York", () => {
    expect(nowLine(new Date("2026-12-15T22:24:00-05:00"), "America/New_York")).toBe(LINE);
  });

  it("follows daylight saving in New York", () => {
    expect(nowLine(new Date("2026-03-08T06:59:00Z"), "America/New_York")).toBe(
      "Sun 2026-03-08, 1:59 AM, America/New_York",
    );
    expect(nowLine(new Date("2026-03-08T07:00:00Z"), "America/New_York")).toBe(
      "Sun 2026-03-08, 3:00 AM, America/New_York",
    );
    expect(nowLine(new Date("2026-07-04T09:05:00-04:00"), "America/New_York")).toBe(
      "Sat 2026-07-04, 9:05 AM, America/New_York",
    );
  });

  it("uses the next day across the date line in Seoul", () => {
    expect(nowLine(new Date("2026-12-15T15:00:00Z"), "Asia/Seoul")).toBe(
      "Wed 2026-12-16, 12:00 AM, Asia/Seoul",
    );
  });

  it("writes midnight and noon in UTC", () => {
    expect(nowLine(new Date("2026-12-15T00:05:00Z"), "UTC")).toBe(
      "Tue 2026-12-15, 12:05 AM, UTC",
    );
    expect(nowLine(new Date("2026-12-15T12:00:00Z"), "UTC")).toBe(
      "Tue 2026-12-15, 12:00 PM, UTC",
    );
  });

  it("wraps the stored line as local time from Grapple", () => {
    expect(NOW_LINE_PREFIX).toBe("Now: ");
    expect(NOW_LINE_OPEN).toBe("[Local time from Grapple, not written by the person: ");
    expect(NOW_LINE_CLOSE).toBe("]");
    expect(storedNowLine(new Date("2026-12-15T22:24:00-05:00"), "America/New_York")).toBe(
      NEW_LINE,
    );
  });

  it("sends the stored line byte for byte before the text, and nothing when absent", () => {
    const dated: Message = {
      id: "m1",
      role: "user",
      text: "Hello",
      createdAt: "2026-12-15T22:24:00-05:00",
      now: NEW_LINE,
    };
    expect(userTextForProvider(dated)).toBe(`${NEW_LINE}\n\nHello`);
    expect(userTextForProvider({ ...dated, now: OLD_LINE })).toBe(`${OLD_LINE}\n\nHello`);
    expect(userTextForProvider({ ...dated, now: undefined })).toBe("Hello");
    expect(userTextForProvider({ ...dated, text: "", now: NEW_LINE })).toBe(
      `${NEW_LINE}\n\n`,
    );
  });

  it("takes the receipt Time value from either stored form without its wrapper", () => {
    const messages: Message[] = [
      { id: "u1", role: "user", text: "Hi", createdAt: "2026-12-15T22:00:00-05:00", now: "Now: Mon 2026-12-15, 10:00 PM, America/New_York" },
      { id: "a1", role: "assistant", text: "Hello", createdAt: "2026-12-15T22:01:00-05:00" },
      { id: "u2", role: "user", text: "Again", createdAt: "2026-12-15T22:24:00-05:00", now: NEW_LINE },
    ];
    expect(receiptTimeFromMessages(messages)).toBe(LINE);
    expect(receiptTimeFromMessages(messages.slice(0, 1))).toBe(
      "Mon 2026-12-15, 10:00 PM, America/New_York",
    );
    expect(
      receiptTimeFromMessages([
        { id: "u3", role: "user", text: "Old", createdAt: "2026-12-01T00:00:00Z" },
      ]),
    ).toBeUndefined();
    expect(receiptTimeLabel(OLD_LINE)).toBe(LINE);
    expect(receiptTimeLabel(NEW_LINE)).toBe(LINE);
    expect(receiptTimeLabel("Tue 2026-12-15, 10:24 PM, America/New_York")).toBe(LINE);
  });
});
