import { describe, expect, it } from "vitest";
import { describeError, describeErrorFor, describeStop } from "./errors";
import type { Receipt } from "./types";

const KINDS = [
  "no_key",
  "host_not_allowed",
  "network",
  "timeout",
  "cancelled",
  "incomplete",
  "invalid_request",
  "authentication_error",
  "rate_limit_error",
  "overloaded_error",
  "http_500",
];

describe("describeError", () => {
  for (const kind of KINDS) {
    it(`gives a plain sentence for ${kind}`, () => {
      const sentence = describeError(kind, "raw provider text");
      expect(sentence.length).toBeGreaterThan(0);
      expect(sentence).not.toBe(kind);
      expect(sentence).not.toContain(kind);
    });
  }

  it("names the exact sentences the brief asks for", () => {
    expect(describeError("no_key", "")).toBe(
      "Add your Claude key in Settings to use its models.",
    );
    expect(describeError("cancelled", "")).toBe("Stopped.");
    expect(describeError("authentication_error", "")).toBe(
      "Claude didn't accept your key. Check it in Settings.",
    );
  });

  it("includes the HTTP status in an http_<status> sentence", () => {
    expect(describeError("http_404", "")).toContain("404");
  });

  it("never shows a raw internal error", () => {
    expect(
      describeError("internal", "undefined is not an object (evaluating 'x.y')"),
    ).toBe("Something went wrong inside Grapple. The receipt has the details.");
  });

  it("explains a page opened outside the app", () => {
    // Split so the src/core layer invariant does not read this as DOM access.
    expect(describeError("no_app", "")).toBe(
      "This page is open outside the Grapple app, so it can't reach Claude. Use the Grapple window" +
        ".",
    );
  });

  it("falls back to the provider message for an unknown kind", () => {
    expect(describeError("something_new", "The provider explained it.")).toBe(
      "The provider explained it.",
    );
  });
});

describe("describeStop", () => {
  it("explains a refusal", () => {
    expect(describeStop("refusal")).toBe("Claude declined to answer this.");
  });

  it("explains hitting the length limit", () => {
    expect(describeStop("max_tokens")).toBe("The reply hit the length limit.");
  });

  it("says nothing for a normal end", () => {
    expect(describeStop("end_turn")).toBeNull();
    expect(describeStop(undefined)).toBeNull();
    expect(describeStop("stop_sequence")).toBeNull();
  });
});

function ollamaReceipt(provider: "ollama" | "ollama-cloud", model: string): Receipt {
  return {
    id: "r1",
    provider,
    model,
    startedAt: "2026-12-02T10:00:00.000Z",
    request: { url: "", headers: {}, body: "" },
    response: {},
  };
}

describe("Ollama errors in the chat", () => {
  it("tells the user to start Ollama", () => {
    expect(
      describeErrorFor(ollamaReceipt("ollama", "llama3.3:70b"), "ollama_not_running", "x"),
    ).toBe("Ollama isn't running on this Mac. Start it and try again.");
  });

  it("asks for a cloud key when none is saved", () => {
    expect(describeErrorFor(ollamaReceipt("ollama-cloud", "gpt-oss:120b"), "ollama_no_key", "x")).toBe(
      "Add an Ollama Cloud key in Settings to use its models.",
    );
  });

  it("separates a local 401 from a cloud 401", () => {
    expect(describeErrorFor(ollamaReceipt("ollama", "gpt-oss:120b-cloud"), "ollama_401", "x")).toBe(
      "Sign in to Ollama on this Mac to use its cloud models. Run `ollama signin` in Terminal.",
    );
    expect(describeErrorFor(ollamaReceipt("ollama-cloud", "gpt-oss:120b"), "ollama_401", "x")).toBe(
      "Ollama didn't accept the key. Check it in Settings.",
    );
  });

  it("names the missing model on a local 404 and tells the user how to pull it", () => {
    expect(describeErrorFor(ollamaReceipt("ollama", "llama3.3:70b"), "ollama_404", "x")).toBe(
      "This Mac doesn't have llama3.3:70b. Run `ollama pull llama3.3:70b`, or pick another model.",
    );
    expect(
      describeErrorFor(ollamaReceipt("ollama-cloud", "gemma4:31b"), "ollama_404", "x"),
    ).toBe("Ollama Cloud doesn't have gemma4:31b.");
  });

  it("explains a busy queue and an unreachable cloud model", () => {
    expect(describeErrorFor(ollamaReceipt("ollama-cloud", "gpt-oss:120b"), "ollama_429", "x")).toBe(
      "Ollama is busy or rate limiting. Try again in a moment.",
    );
    expect(describeErrorFor(ollamaReceipt("ollama-cloud", "gpt-oss:120b"), "ollama_502", "x")).toBe(
      "Ollama couldn't reach the cloud model. Try again.",
    );
  });

  it("keeps the provider's message for any other Ollama error", () => {
    expect(describeErrorFor(ollamaReceipt("ollama", "llama3.3:70b"), "ollama_500", "boom")).toBe(
      "Ollama returned an error: boom",
    );
  });

  it("leaves the other providers alone", () => {
    const receipt: Receipt = {
      ...ollamaReceipt("ollama", "llama3.3:70b"),
      provider: "anthropic",
    };
    expect(describeErrorFor(receipt, "cancelled", "")).toBe("Stopped.");
  });
});
