// @vitest-environment jsdom
import { useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import CacheReadout, { cacheCauseLabel } from "./CacheReadout";
import ReceiptPanel from "./ReceiptPanel";
import PromptComposer from "./composer/PromptComposer";
import { AssistantMessage } from "./workspace/ChatPanel";
import type { Message, Receipt, ToolCallView, ToolRoundView } from "../core/types";
import { costFor, formatCents } from "../core/cost";
import type { ModelRef } from "../core/types";
import { hydratePrefs, resetPrefsForTests } from "./prefs";
import { resetDraftsForTests } from "./files/drafts";
import {
  composerInput,
  pressInComposer,
  typeInComposer,
} from "./test-utils/composer";

vi.mock("./model-picker/ModelPicker", () => ({
  default: () => <button type="button">model</button>,
}));
vi.mock("../ipc/skills", () => ({ skillsList: vi.fn().mockResolvedValue([]) }));
vi.mock("../ipc/attachments", () => ({
  attachmentPick: vi.fn(),
  attachmentPut: vi.fn(),
  attachmentPutPath: vi.fn(),
  attachmentGet: vi.fn(),
}));
vi.mock("../ipc/ollama", () => ({
  ollamaShow: vi.fn(),
  ollamaModels: vi.fn().mockResolvedValue("[]"),
  invalidateOllamaModels: vi.fn(),
}));
vi.mock("../ipc/voice", () => ({
  whisperModels: vi.fn().mockResolvedValue([]),
  whisperDownload: vi.fn(),
  whisperDownloadCancel: vi.fn(),
  whisperRemove: vi.fn(),
  whisperSetModel: vi.fn(),
  whisperTranscribe: vi.fn(),
}));
vi.mock("../ipc/library", () => ({ libraryList: vi.fn().mockResolvedValue([]) }));

const NOW = "2026-12-23T10:00:00.000Z";
const HAIKU: ModelRef = { provider: "anthropic", id: "claude-haiku-5-5" };

function slipRows(container: HTMLElement): Array<[string, string]> {
  return [...container.querySelectorAll<HTMLElement>(".t-slip .t-line")].map((line) => [
    line.querySelector(".k")?.textContent?.trim() ?? "",
    line.querySelector(".v")?.textContent?.trim() ?? "",
  ]);
}

function receipt(overrides: Partial<Receipt> = {}): Receipt {
  return {
    id: "r1",
    provider: "anthropic",
    model: "claude-sonnet-5-5",
    startedAt: NOW,
    finishedAt: NOW,
    request: {
      url: "https://api.anthropic.com/v1/messages",
      headers: {},
      body: JSON.stringify({ model: "claude-sonnet-5-5", cache_control: { type: "ephemeral" } }),
    },
    response: { status: 200, stopReason: "end_turn" },
    usage: { inputTokens: 2_000, cacheReadTokens: 10_880, outputTokens: 182 },
    cost: { actualCents: 0.32, priceFileDate: "2026-12-01" },
    ...overrides,
  };
}

beforeEach(() => {
  resetPrefsForTests();
  resetDraftsForTests();
  hydratePrefs({});
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("stage 90: cleaned tool result in the steps box", () => {
  function call(): ToolCallView {
    return {
      id: "t1",
      name: "mcp__srv__build",
      input: {},
      result: {
        content: "Building site\n[progress: 5 updates, last one 100%]",
        isError: false,
      },
      state: "done",
      cleaned: {
        original:
          "\u001b[36mBuilding site\u001b[0m\n[=>] 12%\n\u001b[31merror\u001b[0m: broken",
        originalTokens: 4_310,
        sentTokens: 96,
      },
    };
  }

  function message(): Message {
    const rounds: ToolRoundView[] = [{ text: "", calls: [call()] }];
    return {
      id: "m1",
      role: "assistant",
      text: "Done.",
      createdAt: NOW,
      rounds: rounds as Message["rounds"],
    };
  }

  function renderReply(messageValue = message()) {
    return render(
      <AssistantMessage
        message={messageValue}
        receipt={undefined}
        streaming={false}
        onSelect={() => {}}
        onOpenSettings={() => {}}
      />,
    );
  }

  it("shows the cleaned row as a button and opens Sent and Original, with escapes shown as text", () => {
    const { container } = renderReply();
    fireEvent.click(container.querySelector(".rd-steps-head")!);
    const button = container.querySelector<HTMLButtonElement>(".rd-step-clean")!;
    expect(button.textContent).toBe("96 tok, cleaned from 4,310");
    expect(button.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    const panel = container.querySelector<HTMLElement>(".rd-raw")!;
    expect(panel.querySelector("pre")?.textContent).toBe(
      "Building site\n[progress: 5 updates, last one 100%]",
    );
    const sent = within(panel).getByRole("button", { name: "Sent to the model" });
    const original = within(panel).getByRole("button", { name: "Original" });
    expect(sent.getAttribute("aria-pressed")).toBe("true");
    expect(original.getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(original);
    expect(original.getAttribute("aria-pressed")).toBe("true");
    expect(panel.querySelector("pre")?.textContent).toContain("\\e[36mBuilding site\\e[0m");
    expect(panel.querySelector("pre")?.textContent).toContain("\\e[31merror\\e[0m: broken");
    expect(panel.querySelector("pre")?.textContent).not.toContain("\u001b[36m");
    expect(panel.querySelector("span")?.textContent).toBe("4,310 tok");
  });

  it("uses keyboard buttons and shows the cut note", () => {
    const cut = call();
    cut.cleaned = { ...cut.cleaned!, original: "x".repeat(100), cut: true };
    const { container } = renderReply(
      {
        id: "m1",
        role: "assistant",
        text: "Done.",
        createdAt: NOW,
        rounds: [{ text: "", calls: [cut] }] as Message["rounds"],
      },
    );
    fireEvent.click(container.querySelector(".rd-steps-head")!);
    const button = container.querySelector<HTMLButtonElement>(".rd-step-clean")!;
    button.focus();
    fireEvent.keyDown(button, { key: "Enter" });
    fireEvent.click(button);
    const panel = container.querySelector<HTMLElement>(".rd-raw")!;
    fireEvent.click(within(panel).getByRole("button", { name: "Original" }));
    expect(panel.querySelector("pre")?.textContent).toContain(
      "Only the first 100,000 characters are kept.",
    );
  });
});

describe("stage 90: savings on the receipt", () => {
  it("shows Saved with Grapple with rows, notes and an unchanged Total", () => {
    const value = receipt({
      saved: {
        totalCents: 3.1,
        cache: { tokens: 10_880, reused: true, cents: 2 },
        cleaned: {
          originalTokens: 4_310,
          sentTokens: 96,
          tokensSaved: 4_214,
          cents: 1.1,
        },
      },
    });
    const { container } = render(<ReceiptPanel receipt={value} />);
    const box = container.querySelector<HTMLElement>(".rd-saved")!;
    expect(box.querySelector(".t-total .k")?.textContent).toBe("Saved with Grapple");
    expect(box.querySelector(".t-total .v")?.textContent).toBe(`≈${formatCents(3.1)}`);
    const rows = [...box.querySelectorAll(".t-line")].map((line) => [
      line.querySelector(".k")?.childNodes[0]?.textContent ?? "",
      line.querySelector(".k small")?.textContent ?? "",
      line.querySelector(".v")?.textContent ?? "",
    ]);
    expect(rows).toEqual([
      ["Prompt caching", "10,880 tok reused", `≈${formatCents(2)}`],
      ["Cleaned tool results", "4,214 tok left out", `≈${formatCents(1.1)}`],
    ]);
    expect(container.querySelector(".t-slip")?.textContent).toContain(
      "Estimated from list prices",
    );
    const initialCost = costFor(receipt());
    expect(screen.getByTestId("cost-amount").textContent).toBe(
      formatCents(initialCost.kind === "known" ? initialCost.cents : 0),
    );
    const all = slipRows(container);
    expect(all).toContainEqual(["Tool results", "4,310, cleaned to 96"]);
  });

  it("shows Set up to save for a caching cost, and summary tokens with no amount", () => {
    const first = receipt({
      saved: {
        setUpToSave: true,
        cache: { tokens: 9_238, reused: false, cents: 0.5 },
      },
    });
    const one = render(<ReceiptPanel receipt={first} />);
    const box = one.container.querySelector<HTMLElement>(".rd-saved")!;
    expect(box.querySelector(".t-total .k")?.textContent).toBe("Set up to save");
    expect(box.querySelector(".t-total .v")?.textContent).toBe("");
    expect(box.textContent).toContain("9,238 tok stored");
    expect(box.textContent).toContain(`≈${formatCents(0.5)} now`);
    expect(one.container.querySelector(".t-slip")?.textContent).not.toContain(
      "Estimated from list prices",
    );
    one.unmount();

    const withSummary = receipt({
      saved: {
        summary: { beforeTokens: 160_000, afterTokens: 7_750, tokensSaved: 152_250 },
      },
      cost: { actualCents: 0.1, priceFileDate: "2026-12-01" },
    });
    const summaryReceipt: Receipt = {
      ...receipt(),
      id: "rs",
      provider: "openrouter",
      model: "anthropic/claude-sonnet-5.5",
      cost: { actualCents: 13.4, priceFileDate: "openrouter" },
    };
    const two = render(
      <ReceiptPanel receipt={withSummary} summary={{ receipts: [summaryReceipt] }} />,
    );
    const boxTwo = two.container.querySelector<HTMLElement>(".rd-saved")!;
    expect(boxTwo.querySelector(".t-total .k")?.textContent).toBe("Saved with Grapple");
    expect(boxTwo.querySelector(".t-total .v")?.textContent).toBe("");
    const summaryRows = [...boxTwo.querySelectorAll(".t-line")].map((line) => [
      line.querySelector(".k")?.childNodes[0]?.textContent ?? "",
      line.querySelector(".k small")?.textContent ?? "",
      line.querySelector(".v")?.textContent ?? "",
    ]);
    expect(summaryRows).toEqual([["Summary", "left out", "152,250 tok"]]);
    expect(slipRows(two.container)).toContainEqual(["Summary", formatCents(13.4)]);
    const summaryCost = costFor(withSummary);
    expect(screen.getByTestId("cost-amount").textContent).toBe(
      formatCents((summaryCost.kind === "known" ? summaryCost.cents : 0) + 13.4),
    );
  });

  it("shows no box when there is nothing to show", () => {
    const { container } = render(<ReceiptPanel receipt={receipt()} />);
    expect(container.querySelector(".rd-saved")).toBeNull();
  });
});

describe("stage 90: the cache readout summary and chat size", () => {
  it("shows Chat summarized, the card copy and Chat size in the card", () => {
    render(
      <CacheReadout
        receipt={receipt({
          provider: "anthropic",
          model: "claude-sonnet-5-5",
          usage: { inputTokens: 1000, cacheReadTokens: 0, outputTokens: 100 },
          cache: {
            promptTokens: 1000,
            cachedTokens: 0,
            readAgainTokens: 1000,
            state: "explained",
            causes: ["summary", "memory"],
            extraCents: 1,
          },
        })}
        contextWindow={200_000}
        onShowReceipt={() => {}}
      />,
    );
    const button = document.querySelector<HTMLButtonElement>(".rd-cache")!;
    expect(button.textContent).toBe("Chat summarized");
    expect(button.dataset.tone).toBe("warn");
    fireEvent.click(button);
    const card = document.querySelector<HTMLElement>(".rd-cache-card")!;
    expect(card.querySelector("b")?.textContent).toBe("Earlier messages summarized");
    expect(card.querySelector(".rd-cache-top p")?.textContent).toBe(
      "The chat now starts with a summary, so the model read it from the beginning.",
    );
    expect(card.textContent).toContain("Also changed: memory.");
    const labels = [...card.querySelectorAll("dt")].map((node) => node.textContent);
    const values = [...card.querySelectorAll("dd")].map((node) => node.textContent);
    expect(labels).toContain("Chat size");
    expect(values).toContain("under 1%");
  });

  it("uses plain names for Also changed and Cache rebuilt, with no internal keys", () => {
    expect(cacheCauseLabel("model")).toBe("model");
    expect(cacheCauseLabel("mcp")).toBe("MCP tools");
    expect(cacheCauseLabel("tools")).toBe("tools");
    expect(cacheCauseLabel("memory")).toBe("memory");
    expect(cacheCauseLabel("about")).toBe("folder instructions");
    expect(cacheCauseLabel("skills")).toBe("skills");
    expect(cacheCauseLabel("system")).toBe("Grapple's instructions");
    expect(cacheCauseLabel("effort")).toBe("effort");
    expect(cacheCauseLabel("history")).toBe("an earlier message");
    expect(cacheCauseLabel("route")).toBe("provider");
    expect(cacheCauseLabel("expired")).toBe("time");
    const view = render(
      <ReceiptPanel
        receipt={receipt({
          cache: {
            promptTokens: 1000,
            cachedTokens: 0,
            readAgainTokens: 1000,
            state: "explained",
            causes: ["mcp", "about", "system", "route"],
          },
        })}
      />,
    );
    expect(slipRows(view.container)).toContainEqual([
      "Cache rebuilt",
      "MCP tools, folder instructions, Grapple's instructions, provider",
    ]);
  });

  it("shows the rounded-down chat size percentage and Claude's expired words on OpenRouter anthropic models", () => {
    const { unmount } = render(
      <CacheReadout
        receipt={receipt({
          usage: { inputTokens: 10_000, cacheReadTokens: 0, outputTokens: 2_000 },
          cache: {
            promptTokens: 10_000,
            cachedTokens: 0,
            readAgainTokens: 10_000,
            state: "explained",
            causes: ["expired"],
            gapMinutes: 22,
          },
        })}
        contextWindow={200_000}
        onShowReceipt={() => {}}
      />,
    );
    fireEvent.click(document.querySelector(".rd-cache")!);
    const card = document.querySelector<HTMLElement>(".rd-cache-card")!;
    expect([...card.querySelectorAll("dd")].map((n) => n.textContent)).toContain(
      "6% of 200,000 tok",
    );
    expect(card.querySelector("b")?.textContent).toBe("The cache expired");
    unmount();

    const openRouter = receipt({
      provider: "openrouter",
      model: "anthropic/claude-sonnet-5.5",
      cost: { actualCents: 0.32, priceFileDate: "openrouter" },
      cache: {
        promptTokens: 1000,
        cachedTokens: 0,
        readAgainTokens: 1000,
        state: "explained",
        causes: ["expired", "memory"],
        gapMinutes: 22,
      },
    });
    const view = render(<ReceiptPanel receipt={openRouter} />);
    expect(slipRows(view.container)).toContainEqual(["Cache rebuilt", "time, memory"]);
    view.unmount();

    const single = render(
      <ReceiptPanel
        receipt={receipt({
          provider: "openrouter",
          model: "anthropic/claude-sonnet-5.5",
          cost: { actualCents: 0.32, priceFileDate: "openrouter" },
          cache: {
            promptTokens: 1000,
            cachedTokens: 0,
            readAgainTokens: 1000,
            state: "explained",
            causes: ["expired"],
            gapMinutes: 22,
          },
        })}
      />,
    );
    expect(slipRows(single.container)).toContainEqual(["Cache expired", "after 5 minutes"]);
  });
});

describe("stage 90: /compact in the prompt bar", () => {
  function Harness({ onCompact }: { onCompact: () => void }) {
    const [value, setValue] = useState("");
    const valueRef = useRef(value);
    valueRef.current = value;
    return (
      <PromptComposer
        value={value}
        onChange={setValue}
        onSubmit={() => {}}
        placeholder="Message"
        model={HAIKU}
        onModelChange={() => {}}
        onOpenSettings={() => {}}
        slash={{ compact: onCompact }}
        toolsEnabled
        onToolsChange={() => {}}
      />
    );
  }

  it("lists /compact after /files and runs it from the keyboard", async () => {
    const onCompact = vi.fn();
    render(<Harness onCompact={onCompact} />);
    typeInComposer("/");
    await waitFor(() =>
      expect(screen.queryByRole("listbox", { name: "Commands and skills" })).not.toBeNull(),
    );
    const options = [...screen.getByRole("listbox").querySelectorAll(".rd-slash-name")].map(
      (node) => node.textContent,
    );
    expect(options).toContain("/compact");
    expect(options.indexOf("/compact")).toBe(options.indexOf("/files") + 1);
    expect(screen.getByRole("listbox").textContent).toContain("Summarize earlier messages");
    typeInComposer("/comp");
    await waitFor(() =>
      expect(screen.getByRole("listbox").querySelector(".rd-slash-name")?.textContent).toBe(
        "/compact",
      ),
    );
    pressInComposer("Enter");
    expect(onCompact).toHaveBeenCalledTimes(1);
    expect(composerInput().textContent ?? "").toBe("");
  });
});
