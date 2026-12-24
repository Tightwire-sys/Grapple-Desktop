// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import App from "./App";
import Markdown from "./Markdown";
import RichEditor from "./composer/RichEditor";
import { tidyEscapes } from "../core/markdown-escapes";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import { MODEL_CHOICES } from "../core/config";
import { storedNowLine } from "../core/now";
import { $getRoot, $getSelection, $isRangeSelection } from "lexical";
import { composerRegistry } from "./composer/editor-registry";
import type { SendEvent, SendRequest } from "../core/providers/send-events";
import { getAppInfo } from "../ipc/app";
import { deleteKey, keyStatus, saveKey } from "../ipc/keys";
import { cancelSend } from "../ipc/send";
import {
  composerEditable,
  composerInput,
  composerText,
  pressInComposer,
  selectAllInComposer,
  settleComposer,
  typeInComposer,
  typeMoreInComposer,
} from "./test-utils/composer";
import { resetPrefsForTests } from "./prefs";

vi.mock("../ipc/app", () => ({ getAppInfo: vi.fn() }));
vi.mock("../ipc/keys", () => ({
  keyStatus: vi.fn(),
  saveKey: vi.fn(),
  deleteKey: vi.fn(),
}));
vi.mock("../ipc/send", () => ({ send: vi.fn(), cancelSend: vi.fn() }));

const NOW = "2026-12-01T10:00:00.000Z";
const encoder = new TextEncoder();

function makeDeps(overrides: Partial<ReplyDeps> = {}): ReplyDeps {
  let next = 0;
  return {
    now: () => NOW,
    sleep: async () => {},
    newId: () => `id-${++next}`,
    send: async () => {},
    ...overrides,
  };
}

function renderApp(deps: ReplyDeps = makeDeps()) {
  return render(
    <ReplyDepsProvider deps={deps}>
      <App />
    </ReplyDepsProvider>,
  );
}

function openChat(): void {
  fireEvent.click(screen.getByRole("button", { name: "New chat" }));
}

async function chooseModel(value: string): Promise<void> {
  const label =
    MODEL_CHOICES.find((choice) => `${choice.model.provider}:${choice.model.id}` === value)?.label ?? value;
  fireEvent.click(document.querySelector(".t-model") as HTMLButtonElement);
  fireEvent.click(await screen.findByRole("option", { name: new RegExp(label) }));
}

function sseWithText(text: string): string {
  const events = [
    {
      type: "message_start",
      message: { id: "msg_TEST", usage: { input_tokens: 3, output_tokens: 1 } },
    },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
    {
      type: "message_delta",
      delta: { stop_reason: "end_turn", stop_sequence: null },
      usage: { output_tokens: 1 },
    },
    { type: "message_stop" },
  ];
  return events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("");
}

function scriptedSend() {
  const bodies: string[] = [];
  return {
    bodies,
    send: async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
      bodies.push(request.body);
      onEvent({ type: "request", url: request.url, headers: [], body: request.body });
      onEvent({ type: "head", status: 200, requestId: "req_TEST" });
      onEvent({ type: "chunk", bytes: encoder.encode(sseWithText("ok")) });
      onEvent({ type: "end" });
    },
  };
}

function lastUserContent(body: string): string {
  const parsed = JSON.parse(body) as { messages: Array<{ role: string; content: string }> };
  const users = parsed.messages.filter((message) => message.role === "user");
  return users[users.length - 1]?.content ?? "";
}

async function sendCurrent(): Promise<void> {
  await act(async () => {
    pressInComposer("Enter");
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  resetPrefsForTests();
  window.localStorage.clear();
  window.localStorage.setItem("grapple.chatNaming.v1", "off");
  window.localStorage.setItem(
    "grapple.lastModel.v1",
    JSON.stringify({ provider: "anthropic", id: "claude-opus-5-5" }),
  );
  vi.mocked(getAppInfo).mockResolvedValue({ name: "Grapple", version: "0.1.0" });
  vi.mocked(keyStatus).mockImplementation(async (provider: string) => provider === "anthropic");
  vi.mocked(saveKey).mockResolvedValue(undefined);
  vi.mocked(deleteKey).mockResolvedValue(undefined);
  vi.mocked(cancelSend).mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("what is sent", () => {
  const expected =
    "Make it **shorter**, keep the _Peach_ note\n- one\n- two\n```\n<script>alert(1)</script>\n```";

  async function typeExactPrompt(): Promise<void> {
    typeInComposer("Make it ");
    pressInComposer("b", { metaKey: true });
    typeMoreInComposer("shorter");
    pressInComposer("b", { metaKey: true });
    typeMoreInComposer(", keep the _Peach_ note");
    await settleComposer();
    pressInComposer("Enter", { shiftKey: true });
    await settleComposer();
    typeMoreInComposer("- one");
    await settleComposer();
    pressInComposer("Enter", { shiftKey: true });
    await settleComposer();
    typeMoreInComposer("two");
    pressInComposer("Enter", { shiftKey: true });
    await settleComposer();
    pressInComposer("Enter", { shiftKey: true });
    await settleComposer();
    typeMoreInComposer("``` ");
    await settleComposer();
    typeMoreInComposer("<script>alert(1)</script>");
  }

  it("exports the typed Markdown exactly", async () => {
    renderApp();
    openChat();
    await typeExactPrompt();
    expect(composerText()).toBe(expected);
  });

  it("sends the exported Markdown byte for byte", async () => {
    const fake = scriptedSend();
    renderApp(makeDeps({ send: fake.send }));
    openChat();
    await chooseModel("anthropic:claude-opus-5-5");
    await typeExactPrompt();
    expect(composerText()).toBe(expected);

    await sendCurrent();
    await screen.findByText("ok");

    expect(composerText()).toBe("");
    expect(screen.getByTestId("user-message").textContent).toContain("shorter");
    expect(screen.getByTestId("user-message").querySelector("strong, b")?.textContent).toBe("shorter");
    expect(document.querySelector("script")).toBeNull();
    const line = storedNowLine(
      new Date(NOW),
      Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
    );
    expect(lastUserContent(fake.bodies[0] ?? "")).toBe(`${line}\n\n${expected}`);
    expect(lastUserContent(screen.getByTestId("request-body").textContent ?? "")).toBe(
      `${line}\n\n${expected}`,
    );
  });
});

describe("round trip", () => {
  const cases = [
    "**bold**",
    "_italic_",
    "`code`",
    "[text](https://example.com)",
    "- one\n- two",
    "1. one\n2. two",
    "> quoted",
    "```\nconst x = 1;\n```",
    "first\n\nsecond",
    "trailing  ",
  ];

  for (const markdown of cases) {
    it(`keeps ${JSON.stringify(markdown)}`, () => {
      render(
        <RichEditor value={markdown} onChange={() => {}} onSubmit={() => {}} ariaLabel="Message" />,
      );
      expect(composerText()).toBe(markdown);
    });
  }
});

describe("literal characters", () => {
  it("does not treat stars or underscores inside plain text as formatting", () => {
    renderApp();
    openChat();
    typeInComposer("2 * 3 * 4 and snake_case_name");
    // Lexical escapes literal Markdown punctuation; the export door drops the
    // escapes that cannot form emphasis.
    expect(composerText()).toBe("2 * 3 * 4 and snake_case_name");
  });
});

describe("tidyEscapes keeps the rendering", () => {
  const cases = [
    "snake\\_case\\_name",
    "2 \\* 3 \\* 4",
    "my\\_file\\_name.py and 2 \\* 3",
    "\\_\\_init\\_\\_",
    "\\*not italic\\*",
    "`snake\\_case` and snake\\_case",
    "```\nsnake\\_case\n2 \\* 3\n```",
    "about \\~5 and \\~\\~x\\~\\~",
    "**bold** and \\*stars\\*",
    "_italic_ and snake\\_case",
    "[link](https://example.com/my\\_page)",
    "- one\n- two \\* 3",
    "1. first\\_item\n2. second",
    "> quoted \\* text",
    "# heading \\_ with snake\\_case",
    "plain `code \\* here` text",
    "a \\_ b \\_ c",
    "line \\* edge",
    "\\* not a list",
    "- \\* nested?",
    "1. \\* x",
    "> \\* x",
    "a\n\\* b",
    "\\* \\* \\*",
    "\\_ \\_ \\_",
  ];

  for (const markdown of cases) {
    it(`renders ${JSON.stringify(markdown)} the same after tidying`, () => {
      const before = render(<Markdown text={markdown} />).container.firstElementChild;
      cleanup();
      const after = render(<Markdown text={tidyEscapes(markdown)} />).container.firstElementChild;
      expect(after?.isEqualNode(before ?? null)).toBe(true);
      cleanup();
    });
  }
});

describe("Markdown shortcuts", () => {
  it("makes bold, a list, a quote and a code block as you type", async () => {
    renderApp();
    openChat();

    typeInComposer("**x**");
    await settleComposer();
    expect(composerInput().querySelector("strong, b")?.textContent).toBe("x");

    typeInComposer("- item");
    await settleComposer();
    expect(composerInput().querySelector("ul li")?.textContent).toContain("item");

    typeInComposer("> quote");
    await settleComposer();
    expect(composerInput().querySelector("blockquote")?.textContent).toContain("quote");

    typeInComposer("``` ");
    await settleComposer();
    expect(composerInput().querySelector(".t-rt-codeblock")).toBeTruthy();
  });
});

describe("keys", () => {
  it("Enter sends", async () => {
    const fake = scriptedSend();
    renderApp(makeDeps({ send: fake.send }));
    openChat();
    await chooseModel("anthropic:claude-opus-5-5");
    typeInComposer("send me");

    await sendCurrent();

    expect(await screen.findByText("ok")).toBeTruthy();
    expect(screen.getByTestId("user-message").textContent).toContain("send me");
  });

  it("Shift+Enter adds a line, and a list item inside a list", async () => {
    renderApp();
    openChat();
    typeInComposer("line one");
    pressInComposer("Enter", { shiftKey: true });
    await settleComposer();
    typeMoreInComposer("line two");
    expect(composerText()).toBe("line one\nline two");

    typeInComposer("- item");
    await settleComposer();
    pressInComposer("Enter", { shiftKey: true });
    await settleComposer();
    typeMoreInComposer("two");
    expect(composerText()).toContain("- item");
    expect(composerText()).toContain("- two");
  });

  it("Shift+Enter at the key makes one paragraph, not two", async () => {
    renderApp();
    openChat();
    typeInComposer("a");
    pressInComposer("Enter", { shiftKey: true });
    await settleComposer();
    typeMoreInComposer("b");

    expect(composerText()).toBe("a\nb");
    expect(composerInput().querySelectorAll(":scope > p")).toHaveLength(2);
  });

  it("Shift+Enter after a list item makes one list with two items", async () => {
    renderApp();
    openChat();
    typeInComposer("a");
    pressInComposer("Enter", { shiftKey: true });
    await settleComposer();
    typeMoreInComposer("- one");
    await settleComposer();
    pressInComposer("Enter", { shiftKey: true });
    await settleComposer();
    typeMoreInComposer("two");

    expect(composerText()).toBe("a\n- one\n- two");
    expect(composerInput().querySelectorAll("ul")).toHaveLength(1);
    expect(composerInput().querySelectorAll("ul li")).toHaveLength(2);
  });

  it("opens a code block with no empty first line", async () => {
    renderApp();
    openChat();
    typeInComposer("``` ");
    await settleComposer();
    typeMoreInComposer("x");

    expect(composerText()).toBe("```\nx\n```");
    expect(composerInput().querySelector(".t-rt-codeblock")).toBeTruthy();
  });

  it("Cmd+B toggles bold", async () => {
    renderApp();
    openChat();
    typeInComposer("bold");
    selectAllInComposer();

    pressInComposer("b", { metaKey: true });
    await settleComposer();

    expect(composerInput().querySelector("strong, b")?.textContent).toBe("bold");
    expect(composerText()).toBe("**bold**");
  });

  it("does not capture Tab", () => {
    renderApp();
    openChat();
    fireEvent.focus(composerInput());

    expect(pressInComposer("Tab")).toBe(true);
  });
});

describe("the toolbar", () => {
  it("is hidden when the prompt is empty and blurred, and shows on focus", () => {
    renderApp();
    openChat();
    // Opening a chat focuses its field, so blur it to see the quiet empty state.
    fireEvent.blur(composerInput());

    expect(screen.queryByRole("button", { name: "Bold" })).toBeNull();
    fireEvent.focus(composerInput());
    expect(screen.getByRole("button", { name: "Bold" })).toBeTruthy();
  });

  it("applies formats, shows aria-pressed and returns focus", async () => {
    renderApp();
    openChat();
    fireEvent.focus(composerInput());

    typeInComposer("bold");
    selectAllInComposer();
    fireEvent.click(screen.getByRole("button", { name: "Bold" }));
    await settleComposer();
    expect(composerInput().querySelector("strong, b")?.textContent).toBe("bold");
    expect(screen.getByRole("button", { name: "Bold" }).getAttribute("aria-pressed")).toBe("true");
    expect(document.activeElement).toBe(composerInput());

    typeInComposer("italic");
    selectAllInComposer();
    fireEvent.click(screen.getByRole("button", { name: "Italic" }));
    await settleComposer();
    expect(composerInput().querySelector("em, i")?.textContent).toBe("italic");
    expect(screen.getByRole("button", { name: "Italic" }).getAttribute("aria-pressed")).toBe(
      "true",
    );

    typeInComposer("one\ntwo");
    selectAllInComposer();
    fireEvent.click(screen.getByRole("button", { name: "Bulleted list" }));
    await settleComposer();
    expect(composerInput().querySelector("ul")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Bulleted list" }).getAttribute("aria-pressed"),
    ).toBe("true");

    typeInComposer("block");
    selectAllInComposer();
    fireEvent.click(screen.getByRole("button", { name: "Code block" }));
    await settleComposer();
    expect(composerInput().querySelector(".t-rt-codeblock")).toBeTruthy();
  });

});

describe("stage 27 fix round: the composer stays open around the model picker", () => {
  it("keeps the formatting row and the picker button position when the picker opens", async () => {
    renderApp();
    openChat();
    typeInComposer("Keep this text");
    const pickerButton = screen.getByRole("button", { name: /Claude Opus 5\.5/ });
    const before = pickerButton.getBoundingClientRect();

    fireEvent.mouseDown(pickerButton);
    expect(screen.getByRole("toolbar", { name: "Formatting" })).toBeTruthy();
    fireEvent.click(pickerButton);
    const search = await screen.findByRole("combobox", { name: "Search models" });
    await waitFor(() => expect(document.activeElement).toBe(search));

    expect(screen.getByRole("toolbar", { name: "Formatting" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Claude Opus 5\.5/ }).getBoundingClientRect()).toEqual(before);
  });

  it("keeps the text and expanded composer after picking a model, and returns focus to the editor", async () => {
    renderApp();
    openChat();
    typeInComposer("Keep this text");

    fireEvent.click(screen.getByRole("button", { name: /Claude Opus 5\.5/ }));
    fireEvent.click(await screen.findByRole("option", { name: /Claude Opus 5\.5/ }));

    await waitFor(() => expect(document.activeElement).toBe(composerInput()));
    expect(composerText()).toBe("Keep this text");
    expect(screen.getByRole("toolbar", { name: "Formatting" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Claude Opus 5\.5/ })).toBeTruthy();
  });

  it("collapses an empty editor when focus leaves it", () => {
    renderApp();
    openChat();
    fireEvent.focus(composerInput());
    expect(screen.getByRole("toolbar", { name: "Formatting" })).toBeTruthy();

    fireEvent.pointerDown(document.body);
    fireEvent.blur(composerInput(), { relatedTarget: document.body });

    expect(screen.queryByRole("toolbar", { name: "Formatting" })).toBeNull();
  });
});

describe("paste", () => {
  it("inserts only the plain text from the clipboard", async () => {
    renderApp();
    openChat();

    typeInComposer("");
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: {
        getData: (type: string) => {
          if (type === "text/html") return "<b>x</b>";
          if (type === "text/plain") return "x";
          return "";
        },
      },
    });
    fireEvent(composerInput(), event);
    await settleComposer();

    expect(composerText()).toBe("x");
  });
});

describe("focus styling", () => {
  it("removes the inner ring for both a textarea and a contenteditable", () => {
    const css = readFileSync(`${process.cwd()}/src/ui/styles/readout.css`, "utf8");
    expect(css).toContain(".t-composer [contenteditable]:focus-visible");
    expect(css).toContain(".t-composer [contenteditable]:focus { outline: none;");
    expect(css).toContain("box-shadow: none");
  });
});

describe("streaming", () => {
  it("ignores typing until the reply ends, then clears and undo restores", async () => {
    const fake = scriptedSend();
    renderApp(makeDeps({ send: fake.send }));
    openChat();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Claude Opus 5\.5/ })).toBeTruthy(),
    );
    typeInComposer("remember me");
    await sendCurrent();
    await screen.findByText("ok");
    await waitFor(() => expect(composerEditable()).toBe(true));

    expect(composerText()).toBe("");
    pressInComposer("z", { metaKey: true });
    await settleComposer();
    expect(composerText()).toBe("remember me");
  });
});

describe("stage 38 fix round 2: composer caret, focus and typing attributes", () => {
  function selectionText(): { collapsed: boolean; inRoot: boolean; atStart: boolean } {
    const editor = composerRegistry().editor;
    return editor.getEditorState().read(() => {
      const selection = $getSelection();
      if (!($isRangeSelection(selection))) {
        return { collapsed: false, inRoot: false, atStart: false };
      }
      const anchor = selection.anchor;
      const node = anchor.getNode();
      const root = $getRoot();
      const inRoot = node === root || root.isParentOf(node);
      const atStart = anchor.offset === 0;
      return { collapsed: selection.isCollapsed(), inRoot, atStart };
    });
  }

  it("has a collapsed Lexical selection inside the root after focusOnActive fires", async () => {
    renderApp();
    openChat();
    await settleComposer();
    expect(selectionText()).toMatchObject({ collapsed: true, inRoot: true });
  });

  it("puts the caret at the start when an empty composer is clicked", async () => {
    renderApp();
    openChat();
    await settleComposer();
    const input = composerInput();
    // Clicking inside the contenteditable padding is a mousedown that bubbles to the field.
    fireEvent.mouseDown(input, { button: 0 });
    await settleComposer();
    expect(selectionText()).toEqual({ collapsed: true, inRoot: true, atStart: true });
  });

  it("prevents default on mousedown anywhere in the formatting toolbar", () => {
    renderApp();
    openChat();
    fireEvent.focus(composerInput());
    const toolbar = screen.getByRole("toolbar", { name: "Formatting" });
    expect(fireEvent.mouseDown(toolbar, { button: 0 })).toBe(false);
  });

  it("turns autocorrect and autocapitalize off on the prompt while keeping spellcheck on", async () => {
    renderApp();
    openChat();
    typeInComposer("x");
    await settleComposer();
    const input = composerInput();
    expect(input.getAttribute("autocorrect")).toBe("off");
    expect(input.getAttribute("autocapitalize")).toBe("off");
    expect(input.getAttribute("spellcheck")).toBe("true");
  });
});

describe("the bar and heads", () => {
  it("gives the folded column head rules their bands and lines", () => {
    const css = readFileSync(`${process.cwd()}/src/ui/styles/readout.css`, "utf8");
    for (const name of [`t-tree-head`, `t-receipt-head`]) {
      const rule = new RegExp(`(?:^|\\n)\\.${name} \\{([^}]*)\\}`).exec(css)?.[1] ?? "";
      expect(rule, `${name} rule`).toContain("height: 40px");
      expect(rule, `${name} rule`).toContain("border-bottom: 1px solid var(--border)");
    }
    const chatHead = /(?:^|\n)\.rd-center \.t-chat-head \{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(chatHead, "chat head rule").toContain("height: auto");
    expect(chatHead, "chat head rule").toContain("border: 0");
    expect(chatHead, "chat head rule").toContain("background: var(--surface)");
  });
});

describe("stage 39: the smaller composer toolbar", () => {
  it("has no Link or inline-code buttons, and keeps the code block button", () => {
    renderApp();
    openChat();
    fireEvent.focus(composerInput());
    const toolbar = screen.getByRole("toolbar", { name: "Formatting" });
    expect(within(toolbar).queryByRole("button", { name: "Link" })).toBeNull();
    expect(within(toolbar).queryByRole("button", { name: "Code" })).toBeNull();
    expect(within(toolbar).getByRole("button", { name: "Code block" })).toBeTruthy();
  });

  it("does nothing on Cmd+K and Cmd+E", async () => {
    renderApp();
    openChat();
    typeInComposer("docs");
    selectAllInComposer();

    expect(pressInComposer("k", { metaKey: true })).toBe(false);
    await settleComposer();
    expect(screen.queryByLabelText("Link address")).toBeNull();
    expect(composerText()).toBe("docs");

    expect(pressInComposer("e", { metaKey: true })).toBe(true);
    await settleComposer();
    expect(composerInput().querySelector(".t-rt-code")).toBeNull();
    expect(composerText()).toBe("docs");
  });

  it("still converts a linked draft exactly", () => {
    render(
      <RichEditor
        value="See [docs](https://example.com) and `code`."
        onChange={() => {}}
        onSubmit={() => {}}
        ariaLabel="Message"
      />,
    );
    expect(composerText()).toBe("See [docs](https://example.com) and `code`.");
  });

  it("still sends a pasted link as Markdown", async () => {
    const fake = scriptedSend();
    renderApp(makeDeps({ send: fake.send }));
    openChat();
    await chooseModel("anthropic:claude-opus-5-5");
    typeInComposer("");
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: {
        getData: (type: string) =>
          type === "text/plain" ? "[docs](https://example.com)" : "",
      },
    });
    fireEvent(composerInput(), event);
    await settleComposer();
    await sendCurrent();
    await screen.findByText("ok");
    const content = lastUserContent(fake.bodies[0] ?? "");
    const line = storedNowLine(
      new Date(NOW),
      Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
    );
    expect(content).toBe(`${line}\n\n[docs](https://example.com)`);
  });
});
