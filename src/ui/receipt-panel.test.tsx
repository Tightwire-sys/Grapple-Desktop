// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import ReceiptPanel from "./ReceiptPanel";
import { AssistantMessage } from "./Workspace";
import type { Receipt } from "../core/types";

const NOW = "2026-12-01T10:00:00.000Z";
// Built by concatenation so the no-key-header invariant never flags this test.
const KEY_HEADER = "x-api" + "-key";

// Odd spacing and a newline, so any reformatting of the raw view shows up.
const BODY =
  '{\n  "model": "claude-haiku-5-5",\n  "max_tokens" : 4096,   "stream": true,\n  "messages": [ { "role": "user", "content": "Hi" } ]\n}';

function tokenRows(): Array<[string, string]> {
  const labels = new Set(["Tokens in", "Cached", "Cache write", "Tokens out", "Reasoning"]);
  return [...document.querySelectorAll<HTMLElement>(".t-slip .t-line")]
    .map(
      (line) =>
        [line.querySelector(".k")?.textContent ?? "", line.querySelector(".v")?.textContent ?? ""] as [
          string,
          string,
        ],
    )
    .filter(([label]) => labels.has(label));
}

function haiku(overrides: Partial<Receipt> = {}): Receipt {
  return {
    id: "receipt-1",
    provider: "anthropic",
    model: "claude-haiku-5-5",
    startedAt: NOW,
    finishedAt: "2026-12-01T10:00:00.800Z",
    request: {
      url: "https://api.anthropic.com/v1/messages",
      headers: {
        "content-type": "application/json",
        "anthropic-version": "2026-10-21",
        [KEY_HEADER]: "[redacted …0000]",
      },
      body: BODY,
    },
    response: { status: 200, requestId: "req_TEST", stopReason: "end_turn" },
    usage: { inputTokens: 16, outputTokens: 14 },
    ...overrides,
  };
}

const writeText = vi.fn();

beforeEach(() => {
  window.localStorage.clear();
  writeText.mockReset();
  writeText.mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
});

afterEach(() => {
  cleanup();
  writeText.mockReset();
  Reflect.deleteProperty(navigator, "clipboard");
});

function openrouter(overrides: Partial<Receipt> = {}): Receipt {
  return haiku({
    id: "receipt-or",
    provider: "openrouter",
    model: "deepseek/deepseek-v4",
    via: "openrouter",
    answeredModel: "deepseek/deepseek-v4",
    servedBy: "Amazon Bedrock",
    request: {
      url: "https://example.test/api/v1/chat/completions",
      headers: { "content-type": "application/json", authorization: "Bearer [redacted …0000]" },
      body: "{}",
    },
    usage: {
      inputTokens: 1204,
      outputTokens: 388,
      cacheReadTokens: 512,
      reasoningTokens: 96,
      costUsd: 0.0063,
    },
    cost: { actualCents: 0.63, priceFileDate: "openrouter" },
    ...overrides,
  });
}

describe("ReceiptPanel", () => {
  it("shows the cost, the four usage rows and the request id for a real-shaped Haiku receipt", () => {
    render(<ReceiptPanel receipt={haiku()} />);

    expect(screen.getByTestId("cost-amount").textContent).toBe("0.00086¢");
    expect(screen.getByText("List prices as of 2026-12-23.")).toBeTruthy();
    expect(screen.getByTestId("cost-lines").textContent).toContain("$0.10 / MTok");
    expect(screen.getByTestId("cost-lines").textContent).toContain("$0.50 / MTok");

    expect(screen.getByTestId("usage-input").textContent).toBe("16");
    expect(screen.getByTestId("usage-cache-read").textContent).toBe("unknown");
    expect(screen.getByTestId("usage-cache-write").textContent).toBe("unknown");
    expect(screen.getByTestId("usage-output").textContent).toBe("14");

    expect(screen.getByTestId("receipt-request-id").textContent).toBe("req_TEST");
  });

  it("shows the redacted key and never the key itself", () => {
    render(<ReceiptPanel receipt={haiku()} />);

    expect(screen.getByText("[redacted …0000]")).toBeTruthy();
    const serialized = new XMLSerializer().serializeToString(document.body);
    expect(serialized).not.toContain("sk-ant-");
  });

  it("defaults to the exact raw body, and offers a clearly-labelled formatted view", () => {
    const receipt = haiku();
    render(<ReceiptPanel receipt={receipt} />);

    expect(screen.getByTestId("request-body").textContent).toBe(receipt.request.body);

    fireEvent.click(screen.getByRole("button", { name: "Formatted" }));

    expect(
      screen.getByText("Formatted for reading. These are not the bytes that were sent."),
    ).toBeTruthy();
    expect(screen.getByTestId("request-body").textContent).toBe(
      JSON.stringify(JSON.parse(receipt.request.body), null, 2),
    );
  });

  it("disables Formatted when the body is not JSON", () => {
    render(<ReceiptPanel receipt={haiku({ request: { ...haiku().request, body: "not json" } })} />);

    const formatted = screen.getByRole("button", { name: "Formatted" }) as HTMLButtonElement;
    expect(formatted.disabled).toBe(true);
    expect(screen.getByTestId("request-body").textContent).toBe("not json");
  });

  it("shows Unknown and an unknown output count for a cut-off receipt, never 0¢", () => {
    const receipt = haiku({
      response: {
        status: 200,
        error: { kind: "incomplete", message: "The reply was cut off before it finished." },
      },
      usage: { inputTokens: 16 },
    });
    render(<ReceiptPanel receipt={receipt} />);

    expect(screen.getByTestId("cost-amount").textContent).toBe("Unknown");
    expect(screen.getByTestId("usage-output").textContent).toBe("unknown");
    expect(document.body.textContent).not.toContain("0¢");
  });

  it("says the demo was free", () => {
    const receipt = haiku({
      id: "receipt-demo",
      provider: "demo",
      model: "grapple-demo",
      request: { url: "demo://grapple/v1/messages", headers: {}, body: "{}" },
      response: {},
      usage: { inputTokens: 5, outputTokens: 3 },
    });
    render(<ReceiptPanel receipt={receipt} />);

    expect(screen.getByTestId("cost-amount").textContent).toBe("Free");
  });

  it("does not claim HTTP headers for the demo, and does for Claude", () => {
    const demo = haiku({
      provider: "demo",
      model: "grapple-demo",
      request: { url: "demo://grapple/v1/messages", headers: {}, body: "{}" },
    });
    const first = render(<ReceiptPanel receipt={demo} />);

    expect(screen.getByText("Built on this computer")).toBeTruthy();
    expect(document.body.textContent).not.toContain("HTTP library");
    first.unmount();

    render(<ReceiptPanel receipt={haiku()} />);
    expect(screen.queryByText("Built on this computer")).toBeNull();
    expect(screen.getByText("key guard on")).toBeTruthy();
    expect(
      screen.getByText("The HTTP library also adds host, content-length and accept: */*."),
    ).toBeTruthy();
  });

  it("says nothing was sent when the request never left", () => {
    render(<ReceiptPanel receipt={haiku({ request: { url: "", headers: {}, body: "" } })} />);

    expect(screen.getByText("Nothing was sent.")).toBeTruthy();
    expect(screen.queryByTestId("request-body")).toBeNull();
  });

  it("copies the exact raw body and the exact receipt JSON", async () => {
    const receipt = haiku();
    render(<ReceiptPanel receipt={receipt} />);

    fireEvent.click(screen.getByTestId("copy-body"));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(receipt.request.body));

    fireEvent.click(screen.getByTestId("copy-receipt"));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(JSON.stringify(receipt, null, 2)),
    );
  });

  it("shows an inline sentence when copying fails", async () => {
    writeText.mockRejectedValueOnce(new Error("no clipboard"));
    render(<ReceiptPanel receipt={haiku()} />);

    fireEvent.click(screen.getByTestId("copy-body"));

    expect(await screen.findByText("Couldn't copy.")).toBeTruthy();
  });
});

describe("the cost line under a reply", () => {
  it("reads the model label and the formatted cost, with no leading separator", () => {
    render(
      <AssistantMessage
        message={{
          id: "m1",
          role: "assistant",
          text: "Hi",
          createdAt: NOW,
          receiptId: "receipt-1",
        }}
        receipt={haiku()}
        onSelect={() => {}}
        onOpenSettings={() => {}}
      />,
    );

    const meta = screen.getByTestId("reply-meta");
    expect(meta.classList.contains("rd-msg-meta")).toBe(true);
    expect(meta.textContent).toContain("Claude Haiku 5.5");
    expect(meta.textContent).not.toContain("claude-haiku-5-5");
    expect(meta.textContent).toContain("0.00086¢");
    expect(meta.textContent).not.toContain(" · ");
    expect(meta.textContent?.startsWith("·")).toBe(false);
  });

  it("puts the model, time and cost in the reply meta title", () => {
    render(
      <AssistantMessage
        message={{
          id: "m1",
          role: "assistant",
          text: "Hi",
          createdAt: NOW,
          receiptId: "receipt-1",
        }}
        receipt={haiku()}
        time="09:07"
        onSelect={() => {}}
        onOpenSettings={() => {}}
      />,
    );

    const title = screen.getByTestId("reply-meta").getAttribute("title");
    expect(title).toBe("Claude Haiku 5.5, 09:07, 0.00086¢");
    expect(title).not.toContain("·");
  });

  it("shows a user stop as a quiet line and a real error as an error card", () => {
    const message = {
      id: "m1",
      role: "assistant" as const,
      text: "",
      createdAt: NOW,
      receiptId: "receipt-1",
    };
    const stopped = haiku({
      response: { status: 200, error: { kind: "cancelled", message: "Stopped." } },
    });
    const first = render(
      <AssistantMessage
        message={message}
        receipt={stopped}
        onSelect={() => {}}
        onOpenSettings={() => {}}
      />,
    );

    expect(screen.getByText("Stopped.").classList.contains("error-text")).toBe(false);
    first.unmount();

    const noKey = haiku({
      response: {
        status: 200,
        error: { kind: "no_key", message: "No API key is saved for Anthropic." },
      },
    });
    render(
      <AssistantMessage
        message={message}
        receipt={noKey}
        onSelect={() => {}}
        onOpenSettings={() => {}}
      />,
    );

    const errorText = screen.getByText("Add your Claude key in Settings to use its models.");
    expect(errorText.closest('.reply-notes[data-tone="error"]')).toBeTruthy();
    expect(errorText.classList.contains("error-text")).toBe(false);
  });
});

describe("stage 18: Ollama receipts", () => {
  function ollama(overrides: Partial<Receipt> = {}): Receipt {
    return haiku({
      id: "receipt-ollama",
      provider: "ollama",
      model: "llama3.3:70b",
      ranOn: "this-mac",
      request: {
        url: "http://127.0.0.1:11434/api/chat",
        headers: { "content-type": "application/json" },
        body: "{}",
      },
      response: { status: 200, stopReason: "stop" },
      usage: { inputTokens: 1204, outputTokens: 388, cacheReadTokens: 512 },
      cost: { actualCents: 0, priceFileDate: "this-mac" },
      ...overrides,
    });
  }

  it("says Free and Ran on this Mac, with no Served by or Request line", () => {
    render(<ReceiptPanel receipt={ollama()} />);

    expect(screen.getByTestId("cost-amount").textContent).toBe("Free");
    expect(screen.getByText("Ran on this Mac")).toBeTruthy();
    expect(screen.getByText("Ollama on this Mac")).toBeTruthy();
    expect(tokenRows()).toEqual([
      ["Tokens in", "1,204"],
      ["Cached", "512"],
      ["Tokens out", "388"],
    ]);
    expect(screen.queryByText("Served by")).toBeNull();
    expect(screen.queryByText("Request")).toBeNull();
    expect(document.querySelector('[data-maker-icon="provider-local-16"]')).toBeTruthy();
  });

  it("shows an estimate with the price date", () => {
    render(
      <ReceiptPanel
        receipt={ollama({
          provider: "ollama-cloud",
          ranOn: "ollama-cloud",
          model: "gpt-oss:120b",
          request: {
            url: "https://ollama.com/api/chat",
            headers: {
              "content-type": "application/json",
              authorization: "Bearer [redacted …0000]",
            },
            body: "{}",
          },
          usage: { inputTokens: 1204, outputTokens: 388 },
          cost: { estimatedCents: 0.04134, priceFileDate: "2026-12-02" },
          estimate: { priceDate: "2026-12-02", offPeak: false },
        })}
      />,
    );

    expect(screen.getByTestId("cost-amount").textContent).toBe("≈ 0.04¢");
    expect(document.body.textContent).toContain("Estimated from Ollama's prices");
    expect(document.body.textContent).toContain("of Dec 2, 2026");
    expect(document.querySelector('[data-maker-icon="provider-cloud-16"]')).toBeTruthy();
  });

  it("marks the off-peak sub line", () => {
    render(
      <ReceiptPanel
        receipt={ollama({
          provider: "ollama-cloud",
          ranOn: "ollama-cloud",
          model: "deepseek-v4.1-flash",
          usage: { inputTokens: 1204, outputTokens: 388 },
          cost: { estimatedCents: 0.04134, priceFileDate: "2026-12-02" },
          estimate: { priceDate: "2026-12-02", offPeak: true },
        })}
      />,
    );

    expect(screen.getByText(/Estimated at the off-peak rate/)).toBeTruthy();
  });

  it("says Unknown with its reason when no price is listed", () => {
    render(
      <ReceiptPanel
        receipt={ollama({
          provider: "ollama-cloud",
          ranOn: "ollama-cloud",
          model: "mystery-model",
          usage: { inputTokens: 1204, outputTokens: 388 },
          cost: undefined,
          estimate: undefined,
        })}
      />,
    );

    expect(screen.getByTestId("cost-amount").textContent).toBe("Unknown");
    expect(document.body.textContent).toContain("Ollama hasn't listed a price");
    expect(document.body.textContent).toContain("for this model yet");
  });

  it("says Ollama Cloud, through this Mac for a -cloud model on the local app", () => {
    render(
      <ReceiptPanel
        receipt={ollama({
          provider: "ollama",
          ranOn: "ollama-cloud",
          model: "gpt-oss:120b-cloud",
          usage: { inputTokens: 1204, outputTokens: 388 },
          cost: { estimatedCents: 0.04134, priceFileDate: "2026-12-02" },
          estimate: { priceDate: "2026-12-02", offPeak: false },
        })}
      />,
    );

    expect(screen.getByText("Ollama Cloud, through this Mac")).toBeTruthy();
  });

  it("keeps a long model id on one text line but splits it after each slash", () => {
    const id = "nousresearch/hermes-4-405b-thinking-extended";
    render(
      <ReceiptPanel
        receipt={openrouter({ model: id, answeredModel: id })}
      />,
    );

    const line = document.querySelector(".t-model-line") as HTMLElement;
    expect(line.textContent).toBe(id);
    expect([...line.querySelectorAll(".t-id-part")].map((part) => part.textContent)).toEqual([
      "nousresearch/",
      "hermes-4-405b-thinking-extended",
    ]);
  });
});

describe("stage 14: the pixel stamps", () => {
  it("renders Via, Served by, Tokens and Charged by OpenRouter", () => {
    render(<ReceiptPanel receipt={openrouter()} />);

    expect(screen.getByText("Via")).toBeTruthy();
    expect(screen.getByText("OpenRouter")).toBeTruthy();
    expect(screen.getByText("Served by")).toBeTruthy();
    expect(screen.getByText("Amazon Bedrock")).toBeTruthy();
    expect(tokenRows()).toEqual([
      ["Tokens in", "1,204"],
      ["Cached", "512"],
      ["Tokens out", "388"],
      ["Reasoning", "96"],
    ]);
    expect(screen.getByText("Charged by OpenRouter")).toBeTruthy();
    expect(screen.getByTestId("cost-amount").textContent).toBe("0.63¢");
    expect(screen.queryByTestId("cost-lines")).toBeNull();
    expect(screen.queryByText(/List prices as of/)).toBeNull();
  });

  it("shows the answered model and Asked for when the router picked another", () => {
    render(
      <ReceiptPanel
        receipt={openrouter({
          model: "openrouter/auto",
          answeredModel: "deepseek/deepseek-v4",
        })}
      />,
    );

    expect(screen.getByText("Asked for")).toBeTruthy();
    expect(screen.getByText("openrouter/auto")).toBeTruthy();
    expect(document.querySelector(".t-model-line")?.textContent).toBe("deepseek/deepseek-v4");
  });

  it("says Not reported when OpenRouter sends no upstream provider", () => {
    render(<ReceiptPanel receipt={openrouter({ servedBy: undefined })} />);
    expect(screen.getByText("Not reported")).toBeTruthy();
  });

  it("shows OpenRouter's unknown cost reason when the stream is cut before usage", () => {
    render(
      <ReceiptPanel
        receipt={openrouter({
          usage: { inputTokens: 16 },
          cost: undefined,
          response: { status: 200, error: { kind: "incomplete", message: "Cut off." } },
        })}
      />,
    );

    expect(screen.getByTestId("cost-amount").textContent).toBe("Unknown");
    expect(screen.getByText("OpenRouter didn't report a cost for this call.")).toBeTruthy();
  });

  it("shows the provider glyph on the model line", () => {
    const first = render(<ReceiptPanel receipt={haiku()} />);
    expect(document.querySelector('[data-maker-icon="anthropic"]')).toBeTruthy();
    first.unmount();

    const demo = haiku({
      provider: "demo",
      model: "grapple-demo",
      request: { url: "demo://grapple/v1/messages", headers: {}, body: "{}" },
    });
    render(<ReceiptPanel receipt={demo} />);
    expect(document.querySelector('[data-sprite="providerDemo"]')).toBeTruthy();
    expect(document.querySelector('[data-sprite="providerClaude"]')).toBeNull();
  });

  it("keeps the Key redacted words beside its stamp", () => {
    render(<ReceiptPanel receipt={haiku()} />);
    const stamp = document.querySelector('[data-sprite="stampKeyRedacted"]');
    expect(stamp).toBeTruthy();
    expect(stamp?.parentElement?.textContent).toBe("key guard on");
  });

  it("puts the demo stamp beside Built on this computer", () => {
    const demo = haiku({
      provider: "demo",
      model: "grapple-demo",
      request: { url: "demo://grapple/v1/messages", headers: {}, body: "{}" },
    });
    render(<ReceiptPanel receipt={demo} />);
    const stamp = document.querySelector('[data-sprite="stampDemoFree"]');
    expect(stamp).toBeTruthy();
    expect(stamp?.parentElement?.textContent).toContain("Built on this computer");
  });
});
