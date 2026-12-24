// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { AssistantMessage, UserMessage } from "./workspace/ChatPanel";
import Trajectory from "./Trajectory";
import type { Receipt, ReceiptStep } from "../core/types";

const NOW = "2026-12-16T10:00:00.000Z";

class TestResizeObserver {
  static instances: TestResizeObserver[] = [];
  callback: ResizeObserverCallback;
  targets = new Set<Element>();
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    TestResizeObserver.instances.push(this);
  }
  observe(target: Element) {
    this.targets.add(target);
  }
  unobserve(target: Element) {
    this.targets.delete(target);
  }
  disconnect() {
    this.targets.clear();
  }
  trigger() {
    const entries = [...this.targets].map(
      (target) => ({ target }) as unknown as ResizeObserverEntry,
    );
    this.callback(entries, this as unknown as ResizeObserver);
  }
}

let originalObserver: typeof ResizeObserver;
let originalScrollWidth: PropertyDescriptor | undefined;
let originalClientWidth: PropertyDescriptor | undefined;

let widths = {
  client: 200,
  scroll: (() => 200) as (meta: HTMLElement) => number,
};

function installWidths(): void {
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return this.classList.contains("rd-msg-meta") ? widths.client : 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, "scrollWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return this.classList.contains("rd-msg-meta") ? widths.scroll(this) : 0;
    },
  });
}

function receipt(): Receipt {
  return {
    id: "r1",
    provider: "anthropic",
    model: "claude-haiku-5-5",
    startedAt: NOW,
    finishedAt: "2026-12-16T10:00:01.000Z",
    request: { url: "https://api.anthropic.com/v1/messages", headers: {}, body: "{}" },
    response: { status: 200, requestId: "req_1", stopReason: "end_turn" },
    usage: { inputTokens: 10, outputTokens: 2 },
    cost: { actualCents: 0.5, priceFileDate: "2026-11-03" },
  };
}

function renderReply() {
  return render(
    <AssistantMessage
      message={{
        id: "m1",
        role: "assistant",
        text: "Hi",
        createdAt: NOW,
        receiptId: "r1",
      }}
      receipt={receipt()}
      modelId="claude-haiku-5-5"
      modelProvider="anthropic"
      time="10:00"
      onSelect={() => {}}
      onOpenSettings={() => {}}
    />,
  );
}

function activeObserverFor(element: Element): TestResizeObserver {
  const observer = TestResizeObserver.instances.find((item) => item.targets.has(element));
  if (!observer) throw new Error("No ResizeObserver is watching the meta line.");
  return observer;
}

beforeEach(() => {
  originalObserver = globalThis.ResizeObserver;
  originalScrollWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollWidth");
  originalClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
  globalThis.ResizeObserver = TestResizeObserver as unknown as typeof ResizeObserver;
  widths = { client: 200, scroll: () => 200 };
  installWidths();
});

afterEach(() => {
  cleanup();
  globalThis.ResizeObserver = originalObserver;
  if (originalScrollWidth) {
    Object.defineProperty(HTMLElement.prototype, "scrollWidth", originalScrollWidth);
  } else {
    Reflect.deleteProperty(HTMLElement.prototype, "scrollWidth");
  }
  if (originalClientWidth) {
    Object.defineProperty(HTMLElement.prototype, "clientWidth", originalClientWidth);
  } else {
    Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
  }
});

describe("stage 48 Part E: the reply line measures itself", () => {
  it("drops nothing when the line fits", () => {
    widths = { client: 200, scroll: () => 200 };
    const { container } = renderReply();
    const meta = container.querySelector<HTMLElement>(".rd-msg-meta")!;
    expect(meta.hasAttribute("data-drop")).toBe(false);
  });

  it("drops only the cost when the line is 30px too wide", () => {
    widths = {
      client: 200,
      scroll: (meta) => (meta.getAttribute("data-drop")?.includes("cost") ? 200 : 230),
    };
    const { container } = renderReply();
    const meta = container.querySelector<HTMLElement>(".rd-msg-meta")!;
    expect(meta.getAttribute("data-drop")).toBe("cost");
  });

  it("drops cost, then time, then model in order when it is far too wide", () => {
    widths = {
      client: 200,
      scroll: (meta) => {
        const drop = meta.getAttribute("data-drop") ?? "";
        if (drop.includes("model")) return 200;
        if (drop.includes("time")) return 250;
        if (drop.includes("cost")) return 270;
        return 300;
      },
    };
    const { container } = renderReply();
    const meta = container.querySelector<HTMLElement>(".rd-msg-meta")!;
    expect(meta.getAttribute("data-drop")).toBe("cost time model");
  });

  it("clears data-drop when the line widens", async () => {
    let wide = false;
    widths = {
      client: 200,
      scroll: () => (wide ? 150 : 400),
    };
    const { container } = renderReply();
    const meta = container.querySelector<HTMLElement>(".rd-msg-meta")!;
    expect(meta.getAttribute("data-drop")).toBe("cost time model");
    wide = true;
    act(() => {
      activeObserverFor(meta).trigger();
    });
    await waitFor(() => expect(meta.hasAttribute("data-drop")).toBe(false));
  });

  it("measures your own message lines too", () => {
    widths = {
      client: 200,
      scroll: (meta) => (meta.getAttribute("data-drop")?.includes("time") ? 180 : 230),
    };
    const { container } = render(
      <UserMessage text="Hello" time="10:00" canEdit={false} />,
    );
    const meta = container.querySelector<HTMLElement>(".rd-msg-meta")!;
    expect(meta.getAttribute("data-drop")).toContain("time");
  });
});

describe("stage 48 Part D: tool row titles", () => {
  it("gives tool rows and trajectory rows plain titles", () => {
    const { container } = render(
      <AssistantMessage
        message={{
          id: "m1",
          role: "assistant",
          text: "",
          createdAt: NOW,
          rounds: [
            {
              text: "",
              calls: [
                {
                  id: "c1",
                  name: "read_file",
                  input: { path: "notes.md" },
                  result: { content: "status: ok\n---\nhi", isError: false },
                  state: "done",
                },
                {
                  id: "c2",
                  name: "render_page",
                  input: { path: "report.pdf", page: 3 },
                  result: { content: "status: ok\n---\nPage 3 of 12.", isError: false },
                  state: "done",
                },
              ],
            },
          ],
        }}
        receipt={undefined}
        onSelect={() => {}}
        onOpenSettings={() => {}}
      />,
    );
    fireEvent.click(container.querySelector(".rd-steps-head") as HTMLElement);
    const steps = [...container.querySelectorAll<HTMLElement>(".rd-step")];
    expect(steps[0]?.getAttribute("title")).toBe("Read a file");
    expect(steps[1]?.getAttribute("title")).toBe("Looked at page 3 of report.pdf");

    const stepsTrajectory: ReceiptStep[] = [
      {
        kind: "tool",
        callId: "c2",
        name: "render_page",
        path: "report.pdf",
        page: 3,
        startedAt: NOW,
        finishedAt: NOW,
        state: "done",
      },
    ];
    const trajectory = render(
      <Trajectory receipt={receipt()} steps={stepsTrajectory} />,
    );
    const row = trajectory.container.querySelector<HTMLElement>(".rd-traj-row[data-kind='tool']");
    expect(row?.getAttribute("title")).toBe("Looked at page 3 of report.pdf");
  });
});

describe("stage 48 fix round: tables in replies", () => {
  it("renders a three-column Markdown table as a table inside the reply body", () => {
    const table = "| Topic | Score | Notes |\n| --- | --- | --- |\n| Limits | 4 | Continuous |";
    const { container } = render(
      <AssistantMessage
        message={{ id: "m1", role: "assistant", text: table, createdAt: NOW }}
        receipt={undefined}
        onSelect={() => {}}
        onOpenSettings={() => {}}
      />,
    );
    const rendered = container.querySelector(".rd-msg-body .markdown table");
    expect(rendered).toBeTruthy();
    expect(rendered?.querySelectorAll("th").length).toBe(3);
    expect(rendered?.querySelectorAll("td").length).toBe(3);
  });
});
