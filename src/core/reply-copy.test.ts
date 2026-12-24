import { describe, expect, it } from "vitest";
import { replyCopyText } from "./reply-copy";
import type { Message, ToolCall, ToolRound } from "./types";

function message(text: string): Message {
  return {
    id: "m1",
    role: "assistant",
    text,
    createdAt: "2026-12-20T10:00:00.000Z",
  };
}

function call(name: string): ToolCall {
  return {
    id: `call-${name}`,
    name,
    input: {},
    result: { content: "status: ok\n---\n", isError: false },
    state: "done",
  };
}

function round(text: string, calls: ToolCall[]): ToolRound {
  return { text, calls };
}

describe("replyCopyText", () => {
  it("joins one tool round's text with the final reply text", () => {
    const reply = message("Here is the answer.");
    const rounds = [round("Let me check the file.", [call("read_file")])];
    expect(replyCopyText(reply, rounds)).toBe("Let me check the file.\n\nHere is the answer.");
  });

  it("joins several tool rounds and the final text in reading order", () => {
    const reply = message("Done.");
    const rounds = [
      round("First I'll look.", [call("list_files")]),
      round("Now I'll read it.", [call("read_file")]),
    ];
    expect(replyCopyText(reply, rounds)).toBe("First I'll look.\n\nNow I'll read it.\n\nDone.");
  });

  it("returns the final text alone when there are no tools", () => {
    expect(replyCopyText(message("Just the answer."), [])).toBe("Just the answer.");
  });

  it("copies only the final text when rounds hold only tool calls", () => {
    const reply = message("Only the words.");
    const rounds = [round("", [call("read_file"), call("write_file")])];
    expect(replyCopyText(reply, rounds)).toBe("Only the words.");
  });

  it("includes a repeated final text once", () => {
    const reply = message("The same words.");
    const rounds = [round("The same words.", [call("read_file")])];
    expect(replyCopyText(reply, rounds)).toBe("The same words.");
  });

  it("skips empty final text and empty rounds", () => {
    const rounds = [round("", [call("read_file")]), round("Visible round.", [call("write_file")])];
    expect(replyCopyText(message(""), rounds)).toBe("Visible round.");
  });
});
