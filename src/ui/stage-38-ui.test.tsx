// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import ReceiptPanel from "./ReceiptPanel";
import { AssistantMessage } from "./workspace/ChatPanel";
import { effectiveClipPath, parseCssRules, STYLE_FILES } from "./test-utils/css";
import type { Receipt, ToolCallView } from "../core/types";
import { rememberOpenRouterModels } from "./model-names";

const START = "2026-12-15T10:00:00.000Z";
const writeText = vi.fn();

function failedReceipt(raw?: string, rawTruncated?: boolean): Receipt {
  return {
    id: "receipt-failed",
    provider: "anthropic",
    model: "claude-haiku-5-5",
    startedAt: START,
    finishedAt: "2026-12-15T10:00:02.000Z",
    request: {
      url: "https://api.anthropic.com/v1/messages",
      headers: { "content-type": "application/json" },
      body: '{"model":"claude-haiku-5-5","messages":[]}',
    },
    response: {
      status: 200,
      requestId: "req_bad",
      error: { kind: "parse_error", message: "The reply contained a malformed event." },
      ...(raw === undefined ? {} : { raw }),
      ...(rawTruncated === true ? { rawTruncated: true } : {}),
    },
  };
}

beforeEach(() => {
  writeText.mockReset();
  writeText.mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
});

afterEach(() => {
  cleanup();
  rememberOpenRouterModels(null);
  Reflect.deleteProperty(navigator, "clipboard");
  vi.clearAllMocks();
});

describe("stage 38: a failed call's receipt shows what came back", () => {
  it("shows raw in the What came back block and includes it in Copy receipt as JSON", async () => {
    const raw = 'event: message_start\ndata: {"broken"';
    render(<ReceiptPanel receipt={failedReceipt(raw)} />);
    const cameBack = screen.getByText("What came back").closest("details") as HTMLElement;
    const pre = cameBack.querySelector('[data-testid="response-raw"]') as HTMLElement;
    expect(pre).toBeTruthy();
    expect(pre.className).toBe("t-body");
    expect(pre.textContent).toBe(raw);
    expect(screen.queryByText("Cut at 2 MB")).toBeNull();

    fireEvent.click(screen.getByTestId("copy-receipt"));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const copied = JSON.parse(String(writeText.mock.calls[0]?.[0])) as {
      response: { raw?: string };
    };
    expect(copied.response.raw).toBe(raw);
  });

  it("marks raw cut at 2 MB", () => {
    render(<ReceiptPanel receipt={failedReceipt("first bytes", true)} />);
    expect(screen.getByTestId("response-raw").textContent).toBe("first bytes");
    expect(screen.getByText("Cut at 2 MB")).toBeTruthy();
  });
});

describe("stage 38: square large boxes and the Undo link", () => {
  it("leaves large boxes square while small controls keep stepped corners", () => {
    const elements: Array<[string, HTMLElement]> = [];
    const composer = document.createElement("div");
    composer.className = "t-composer";
    elements.push(["composer", composer]);
    const recent = document.createElement("div");
    recent.className = "rd-recent";
    const newtab = document.createElement("div");
    newtab.className = "rd-newtab";
    newtab.appendChild(recent);
    elements.push(["recent", recent]);
    const write = document.createElement("div");
    write.className = "rd-write";
    elements.push(["write", write]);
    const filecard = document.createElement("div");
    filecard.className = "rd-filecard";
    elements.push(["filecard", filecard]);
    for (const [name, element] of elements) {
      expect(effectiveClipPath(element), name).toBe("none");
    }
    const button = document.createElement("button");
    button.className = "t-btn";
    expect(effectiveClipPath(button)).toBe("none");
  });

  it("does not inline-clip any large box in src/ui", () => {
    const files = [
      "src/ui/NewTabPage.tsx",
      "src/ui/composer/PromptComposer.tsx",
      "src/ui/workspace/ChatPanel.tsx",
    ];
    for (const file of files) {
      const text = readFileSync(`${process.cwd()}/${file}`, "utf8");
      expect(text).not.toContain("clipPath");
      expect(text).not.toContain("clip-path");
    }
  });

  it("styles Undo as a plain underlined link and keeps it clickable", () => {
    const rules = STYLE_FILES.flatMap((file) =>
      parseCssRules(readFileSync(`${process.cwd()}/${file}`, "utf8")),
    );
    const undo = rules.find((rule) =>
      rule.selector.split(",").map((part) => part.trim()).includes(".rd-step-undo"),
    );
    expect(undo).toBeTruthy();
    const props = Object.fromEntries(
      (undo?.declarations ?? []).map((declaration) => [declaration.property, declaration.value]),
    );
    expect(props.background).toBe("none");
    expect(props.border).toBe("0");
    expect(props["text-decoration"]).toContain("underline");

    const onUndo = vi.fn();
    const call: ToolCallView = {
      id: "call-1",
      name: "edit_file",
      input: { path: "notes.md" },
      result: { content: "Edited notes.md.", isError: false },
      state: "done",
    };
    render(
      <AssistantMessage
        message={{ id: "m1", role: "assistant", text: "", createdAt: START }}
        receipt={undefined}
        rounds={[{ text: "", calls: [call] }]}
        onUndo={onUndo}
        onSelect={() => {}}
        onOpenSettings={() => {}}
      />,
    );
    fireEvent.click(document.querySelector(".rd-steps-head") as HTMLElement);
    const button = screen.getByRole("button", { name: "Undo" });
    expect(button.className).toBe("rd-step-undo");
    fireEvent.click(button);
    expect(onUndo).toHaveBeenCalledWith(call);
  });
});

describe("stage 38 fix round 2: model labels in reply headers and the Trajectory", () => {
  it("shows the known label for a reply's model and falls back to the id", () => {
    rememberOpenRouterModels([
      {
        id: "upstage/solar-mini-4-5",
        name: "Solar Mini 4.5",
        inUsdPerM: 0.1,
        outUsdPerM: 0.2,
      },
    ]);
    const known: Receipt = {
      id: "receipt-solar",
      provider: "openrouter",
      model: "upstage/solar-mini-4-5",
      answeredModel: "upstage/solar-mini-4-5",
      startedAt: START,
      finishedAt: "2026-12-15T10:00:01.000Z",
      request: { url: "https://openrouter.ai/api/v1/chat/completions", headers: {}, body: "{}" },
      response: { status: 200, stopReason: "end_turn" },
      steps: [
        {
          kind: "call",
          index: 0,
          startedAt: START,
          finishedAt: "2026-12-15T10:00:01.000Z",
        },
      ],
    };
    render(
      <AssistantMessage
        message={{ id: "m1", role: "assistant", text: "Hi", createdAt: START }}
        receipt={known}
        modelId={known.model}
        onSelect={() => {}}
        onOpenSettings={() => {}}
      />,
    );
    expect(screen.getByTestId("reply-meta").textContent).toContain("Solar Mini 4.5");
    expect(screen.getByTestId("reply-meta").textContent).not.toContain("upstage/solar-mini-4-5");
    cleanup();

    render(<ReceiptPanel receipt={known} />);
    expect(screen.getByRole("button", { name: "Call 1, Solar Mini 4.5" })).toBeTruthy();

    cleanup();
    const unknown = { ...known, id: "receipt-unknown", model: "gone/model", answeredModel: "gone/model" };
    render(
      <AssistantMessage
        message={{ id: "m2", role: "assistant", text: "Hi", createdAt: START }}
        receipt={unknown}
        modelId={unknown.model}
        onSelect={() => {}}
        onOpenSettings={() => {}}
      />,
    );
    expect(screen.getByTestId("reply-meta").textContent).toContain("gone/model");
  });
});
