import { describe, expect, it } from "vitest";
import { formatError, formatResult, parseResult } from "./envelope";

describe("stage 41: the tool result envelope", () => {
  it("round-trips a successful result with its meta and payload", () => {
    const text = formatResult({
      status: "ok",
      meta: "lines=1-2/2",
      payload: "first\nsecond",
    });
    expect(text).toBe("status: ok\nmeta: lines=1-2/2\n---\nfirst\nsecond");
    expect(parseResult(text)).toMatchObject({
      status: "ok",
      meta: "lines=1-2/2",
      payload: "first\nsecond",
      hasSeparator: true,
      legacy: false,
    });
  });

  it("keeps header keys the parser does not know", () => {
    const text = formatResult({
      status: "truncated",
      meta: "lines=1-500/1840",
      headers: { handle: "h_abc", requestId: "r_1" },
      payload: "body",
    });
    expect(text).toContain("handle: h_abc");
    expect(text).toContain("requestId: r_1");
    const parsed = parseResult(text);
    expect(parsed.status).toBe("truncated");
    expect(parsed.headers.handle).toBe("h_abc");
    expect(parsed.headers.requestId).toBe("r_1");
    expect(parsed.payload).toBe("body");
  });

  it("formats errors without a separator or payload, and parses multiline hints", () => {
    const text = formatError(
      "NO_MATCH",
      "old_text wasn't found in notes/plan.md.",
      "Closest match at line 14:\nline before\nthe line\nline after\nCopy the exact text, including spaces.",
    );
    expect(text).not.toContain("\n---\n");
    expect(text.split("\n")[0]).toBe("status: error");
    const parsed = parseResult(text);
    expect(parsed.status).toBe("error");
    expect(parsed.code).toBe("NO_MATCH");
    expect(parsed.reason).toBe("old_text wasn't found in notes/plan.md.");
    expect(parsed.hint).toBe(
      "Closest match at line 14:\nline before\nthe line\nline after\nCopy the exact text, including spaces.",
    );
    expect(parsed.payload).toBe("");
    expect(parsed.hasSeparator).toBe(false);
  });

  it("parses an empty payload after the separator", () => {
    const parsed = parseResult(formatResult({ status: "ok", meta: "hits=0", payload: "" }));
    expect(parsed.status).toBe("ok");
    expect(parsed.meta).toBe("hits=0");
    expect(parsed.payload).toBe("");
    expect(parsed.hasSeparator).toBe(true);
  });

  it("treats an old plain-string result as legacy text", () => {
    const parsed = parseResult("Old plain result.");
    expect(parsed.legacy).toBe(true);
    expect(parsed.payload).toBe("Old plain result.");
    expect(parsed.headers).toEqual({});
  });
});
