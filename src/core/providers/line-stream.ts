import type { StreamEvent } from "./anthropic-stream";

export const PARSE_ERROR_MESSAGE = "The reply contained a malformed event.";
export const INCOMPLETE_MESSAGE = "The reply was cut off before it finished.";

interface LineStream {
  push(chunk: Uint8Array): StreamEvent[];
  end(): StreamEvent[];
}

/**
 * Bytes in, whole lines out. Shared by the SSE and NDJSON parsers; `handleLine`
 * gets one line without its newline and returns its events.
 */
export function createLineStream(input: {
  handleLine: (line: string) => StreamEvent[];
  isFinished: () => boolean;
  /** A pending multi-line event at the end of the stream, if the format has one. */
  flush?: () => StreamEvent[];
}): LineStream {
  const decoder = new TextDecoder("utf-8");
  let buffer = "";

  function drainLines(): StreamEvent[] {
    const events: StreamEvent[] = [];
    let newline = buffer.indexOf("\n");
    while (newline !== -1) {
      let line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      if (line.endsWith("\r")) line = line.slice(0, -1);
      events.push(...input.handleLine(line));
      if (input.isFinished()) {
        buffer = "";
        return events;
      }
      newline = buffer.indexOf("\n");
    }
    return events;
  }

  return {
    push(chunk: Uint8Array): StreamEvent[] {
      if (input.isFinished()) return [];
      buffer += decoder.decode(chunk, { stream: true });
      return drainLines();
    },

    end(): StreamEvent[] {
      if (input.isFinished()) return [];
      // An unterminated final line is a stream cut off mid-line, never a malformed event.
      if (buffer.length > 0) {
        buffer = "";
        return [{ type: "error", kind: "incomplete", message: INCOMPLETE_MESSAGE }];
      }
      const events: StreamEvent[] = [];
      if (input.flush) events.push(...input.flush());
      if (!input.isFinished()) {
        events.push({ type: "error", kind: "incomplete", message: INCOMPLETE_MESSAGE });
      }
      return events;
    },
  };
}
