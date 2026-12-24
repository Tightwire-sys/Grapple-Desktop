// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import ReceiptPanel from "./ReceiptPanel";
import { parseCssRules } from "./test-utils/css";
import type { Receipt } from "../core/types";

const NOW = "2026-12-16T10:00:00.000Z";

function receipt(overrides: Partial<Receipt> = {}): Receipt {
  return {
    id: "r1",
    provider: "anthropic",
    model: "claude-haiku-5-5",
    startedAt: NOW,
    finishedAt: "2026-12-16T10:00:01.000Z",
    request: { url: "https://api.anthropic.com/v1/messages", headers: {}, body: "{}" },
    response: { status: 200, requestId: "req_1", stopReason: "end_turn" },
    usage: { inputTokens: 10, outputTokens: 2 },
    cost: { actualCents: 0.01, priceFileDate: "2026-11-03" },
    ...overrides,
  };
}

afterEach(cleanup);

describe("stage 41: the Prefix line on the receipt", () => {
  it("shows Prefix and the reasons after the Memory line when they changed", () => {
    const withMemory = receipt({
      memory: { facts: 1, text: "About the person you are helping (from Grapple memory):\n- One fact." },
    });
    const { container } = render(
      <ReceiptPanel
        receipt={withMemory}
        prefixReasons={["memory turned off", "tools changed"]}
      />,
    );
    const lines = [...container.querySelectorAll<HTMLElement>(".t-slip .t-line")];
    const memoryIndex = lines.findIndex((line) => line.querySelector(".k")?.textContent === "Memory");
    const prefixLine = lines.find((line) => line.querySelector(".k")?.textContent === "Prefix");
    expect(prefixLine).toBeTruthy();
    const prefixIndex = lines.indexOf(prefixLine!);
    expect(prefixIndex).toBe(memoryIndex + 1);
    expect(prefixLine?.querySelector(".v")?.textContent).toBe(
      "memory turned off, tools changed",
    );
    expect(prefixLine?.className).not.toMatch(/error|warn|danger/);
  });

  it("shows no prefix line on the first call or an old receipt", () => {
    const { container: first } = render(<ReceiptPanel receipt={receipt()} />);
    expect(first.textContent).not.toContain("Prefix");

    const old = receipt();
    delete old.prefix;
    const { container: oldView } = render(
      <ReceiptPanel receipt={old} prefixReasons={[]} />,
    );
    expect(oldView.textContent).not.toContain("Prefix");
  });
});

describe("stage 41: the profile menu hover CSS", () => {
  const css = readFileSync(`${process.cwd()}/src/ui/styles/readout.css`, "utf8");
  const rules = parseCssRules(css);

  function tokens(selectorPart: string): Map<string, string> {
    const found = new Map<string, string>();
    for (const rule of rules) {
      const selectors = rule.selector.split(",").map((part) => part.trim());
      if (!selectors.includes(selectorPart)) continue;
      for (const declaration of rule.declarations) {
        found.set(declaration.property, declaration.value);
      }
    }
    return found;
  }

  it("uses the folded profile name, check and root colors on hover and focus", () => {
    for (const state of [":hover", ":focus-visible"]) {
      const name = tokens(`.context-menu button${state} .rd-prof-name`);
      expect(name.get("color"), state).toBe("var(--text)");
      const check = tokens(`.context-menu button${state} .rd-prof-check`);
      expect(check.get("color"), state).toBe("var(--accent)");
      const root = tokens(`.context-menu button${state} .rd-prof-root`);
      expect(root.get("color")).toBe("var(--text-faint)");
      expect(root.get("opacity")).toBe("1");
    }
  });

  it("gives the menu arrow the folded color on hover and keeps the swatch rule standalone", () => {
    for (const state of [":hover", ":focus-visible"]) {
      const arrow = tokens(`.context-menu button${state} .context-menu-arrow`);
      expect(arrow.get("color"), state).toBe("var(--text-faint)");
    }
    expect(rules.some((rule) => rule.selector === ".context-menu button:hover .context-menu-swatch")).toBe(true);
    const swatch = tokens(".context-menu button:hover .context-menu-swatch");
    expect(swatch.get("width")).toBe("12px");
    expect(swatch.get("height")).toBe("12px");
  });
});

describe("stage 41 fix round: chat selection CSS", () => {
  const readoutRules = parseCssRules(
    readFileSync(`${process.cwd()}/src/ui/styles/readout.css`, "utf8"),
  );
  const appRules = parseCssRules(readFileSync(`${process.cwd()}/src/ui/styles/readout.css`, "utf8"));

  function hasUserSelectNone(rules: ReturnType<typeof parseCssRules>, selector: string): boolean {
    return rules.some((rule) => {
      const selectors = rule.selector.split(",").map((part) => part.trim());
      if (!selectors.includes(selector)) return false;
      const properties = new Map(rule.declarations.map((item) => [item.property, item.value]));
      return properties.get("user-select") === "none" &&
        properties.get("-webkit-user-select") === "none";
    });
  }

  it("section 33 disables selection in side panes, the composer footer and the title bar", () => {
    for (const selector of [
      ".rd-work.is-selecting-chat .rd-left",
      ".rd-work.is-selecting-chat .rd-right",
      ".rd-work.is-selecting-chat .rd-chat-foot",
      ".rd-work.is-selecting-chat .rd-center > .rd-toolbar",
      ".rd-top",
      ".t-composer-row",
    ]) {
      expect(hasUserSelectNone(readoutRules, selector), selector).toBe(true);
    }
    expect(hasUserSelectNone(appRules, ".rd-work.is-selecting-chat .t-chat-head")).toBe(true);
  });

  it("section 33 turns selection off for good on chrome that is never copied", () => {
    for (const selector of [".rd-msg-meta", ".rd-msg-branch", ".rd-jump"]) {
      expect(hasUserSelectNone(readoutRules, selector), selector).toBe(true);
    }
  });
});
