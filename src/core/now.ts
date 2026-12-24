import { NOW_LINE_CLOSE, NOW_LINE_OPEN, NOW_LINE_PREFIX } from "./config";
import type { Message } from "./types";

/** `Tue 2026-12-15, 10:24 PM, America/New_York`, built from formatToParts. */
export function nowLine(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((item) => item.type === type)?.value ?? "";
  return `${part("weekday")} ${part("year")}-${part("month")}-${part("day")}, ${part("hour")}:${part("minute")} ${part("dayPeriod")}, ${timeZone}`;
}

/** The stored date line for a new user message or edit. */
export function storedNowLine(date: Date, timeZone: string): string {
  return `${NOW_LINE_OPEN}${nowLine(date, timeZone)}${NOW_LINE_CLOSE}`;
}

/** The text a provider sees for a user message: its stored line, then the text. */
export function userTextForProvider(message: Pick<Message, "text" | "now">): string {
  return message.now !== undefined && message.now.length > 0
    ? `${message.now}\n\n${message.text}`
    : message.text;
}

/** Strip either stored date-line wrapper for the receipt's Time line. */
export function receiptTimeLabel(stored: string): string {
  if (stored.startsWith(NOW_LINE_PREFIX)) return stored.slice(NOW_LINE_PREFIX.length);
  if (stored.startsWith(NOW_LINE_OPEN) && stored.endsWith(NOW_LINE_CLOSE)) {
    return stored.slice(NOW_LINE_OPEN.length, stored.length - NOW_LINE_CLOSE.length);
  }
  return stored;
}

/** The receipt's Time value from the user message that started the reply. */
export function receiptTimeFromMessages(messages: readonly Message[]): string | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role !== "user") continue;
    if (message.now === undefined) return undefined;
    return receiptTimeLabel(message.now);
  }
  return undefined;
}
