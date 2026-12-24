// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import Settings from "./Settings";
import ReceiptPanel from "./ReceiptPanel";
import { AssistantMessage } from "./workspace/ChatPanel";
import type { Message, Receipt, ToolRoundView } from "../core/types";
import { hydratePrefs, flushPrefs, prefsSnapshot, resetPrefsForTests } from "./prefs";
import { openLink } from "../ipc/export";
import {
  searchKeyClear,
  searchKeySet,
  searchKeyStatus,
  webFetch,
  webSearchOwn,
} from "../ipc/web";
import { keyStatus, saveKey, deleteKey } from "../ipc/keys";
import { whisperModels, whisperRemove } from "../ipc/voice";
import { libraryList, libraryRoot } from "../ipc/library";
import { ollamaModels } from "../ipc/ollama";

vi.mock("../ipc/library", () => ({
  libraryList: vi.fn(),
  libraryRoot: vi.fn(),
  libraryRead: vi.fn(),
  settingsRead: vi.fn(),
  settingsWrite: vi.fn(),
}));
vi.mock("../ipc/web", () => ({
  searchKeyStatus: vi.fn(),
  searchKeySet: vi.fn(),
  searchKeyClear: vi.fn(),
  webFetch: vi.fn(),
  webSearchOwn: vi.fn(),
}));
vi.mock("../ipc/keys", () => ({ keyStatus: vi.fn(), saveKey: vi.fn(), deleteKey: vi.fn() }));
vi.mock("../ipc/export", () => ({
  openLink: vi.fn(),
  fileExport: vi.fn(),
  fileReveal: vi.fn(),
}));
vi.mock("../ipc/voice", () => ({
  whisperModels: vi.fn(),
  whisperRemove: vi.fn(),
}));
vi.mock("../ipc/ollama", () => ({
  ollamaModels: vi.fn(),
  ollamaShow: vi.fn(),
  invalidateOllamaModels: vi.fn(),
  openOllamaKeys: vi.fn(),
}));
vi.mock("../ipc/openrouter", () => ({
  openRouterModels: vi.fn(),
  openRouterSignIn: vi.fn(),
  cancelOpenRouterSignIn: vi.fn(),
  openOpenRouterKeys: vi.fn(),
}));

const NOW = "2026-12-21T10:00:00.000Z";

beforeEach(() => {
  resetPrefsForTests();
  hydratePrefs({});
  vi.mocked(keyStatus).mockResolvedValue(false);
  vi.mocked(saveKey).mockResolvedValue(undefined);
  vi.mocked(deleteKey).mockResolvedValue(undefined);
  vi.mocked(searchKeyStatus).mockResolvedValue(false);
  vi.mocked(searchKeySet).mockResolvedValue(undefined);
  vi.mocked(searchKeyClear).mockResolvedValue(undefined);
  vi.mocked(webFetch).mockResolvedValue({
    url: "https://example.com/a",
    status: 200,
    contentType: "text/html",
    body: "<title>A</title><p>A</p>",
    cut: false,
  });
  vi.mocked(webSearchOwn).mockResolvedValue({
    status: 200,
    body: "{}",
    request: { method: "GET", url: "https://api.search.brave.com/x", headers: {}, body: "" },
  });
  vi.mocked(whisperModels).mockResolvedValue([]);
  vi.mocked(whisperRemove).mockResolvedValue(undefined);
  vi.mocked(openLink).mockResolvedValue(undefined);
  vi.mocked(libraryList).mockResolvedValue([]);
  vi.mocked(libraryRoot).mockResolvedValue("/Users/test/Documents/Grapple");
  vi.mocked(ollamaModels).mockResolvedValue("[]");
});

afterEach(() => {
  cleanup();
  resetPrefsForTests();
  vi.clearAllMocks();
});

async function openModelsSettings() {
  const view = render(<Settings version="0.1.0" />);
  fireEvent.click(screen.getByRole("button", { name: "Models and keys" }));
  await screen.findByRole("radiogroup", { name: "Search engine" });
  return view;
}

function ownRadio(label: string): HTMLInputElement {
  const found = screen
    .getAllByRole("radio")
    .map((radio) => radio as HTMLInputElement)
    .find((radio) => radio.closest("label")?.querySelector(".rd-tx b")?.textContent === label);
  if (!found) throw new Error(`No radio ${label}`);
  return found;
}

describe("stage 75 Settings: own search keys", () => {
  it("shows the three own-key rows after the four OpenRouter rows, and the Opening links group", async () => {
    await openModelsSettings();
    const radios = screen.getAllByRole("radio") as HTMLInputElement[];
    expect(radios).toHaveLength(7);
    const labels = radios.map((radio) => radio.closest("label") as HTMLElement);
    expect(labels.map((label) => label.querySelector(".rd-tx b")?.textContent)).toEqual([
      "Exa",
      "Parallel",
      "Perplexity",
      "Firecrawl",
      "Brave Search",
      "Tavily",
      "Exa",
    ]);
    expect(labels.slice(4).map((label) => label.querySelector(".rd-price")?.textContent)).toEqual([
      "on your plan",
      "on your plan",
      "on your plan",
    ]);
    for (const label of labels.slice(4)) {
      expect(label.querySelector(".rd-price--plan")).toBeTruthy();
    }
    expect(document.querySelector(".rd-search-sep")?.textContent).toBe("With your own key");
    expect(prefsSnapshot()["grapple.searchEngine.v1"] ?? "exa").toBe("exa");

    const opening = screen.getByText("Opening links").closest(".rd-group") as HTMLElement;
    expect(opening.querySelector(".rd-tx b")?.textContent).toBe("Opening links");
    expect(opening.querySelector(".rd-tx span")?.textContent).toBe(
      "With Web on, the model can open a link. Grapple reads the page on this Mac and sends only its text. It's free.",
    );
  });

  it("selects an own-key row, shows the key field and the Add a key note", async () => {
    await openModelsSettings();
    fireEvent.click(ownRadio("Brave Search"));
    await waitFor(() =>
      expect(prefsSnapshot()["grapple.searchEngine.v1"]).toBe("own:brave"),
    );
    const field = await screen.findByPlaceholderText("Paste your Brave Search key");
    expect(field).toBeTruthy();
    expect((field as HTMLInputElement).type).toBe("password");
    expect(screen.getByText("Add a key to search with Brave Search.")).toBeTruthy();
    const keyRow = field.closest(".rd-search-key") as HTMLElement;
    expect(within(keyRow).getByRole("button", { name: "Save" })).toBeTruthy();
    expect(within(keyRow).getByRole("button", { name: "Get a key" })).toBeTruthy();
    expect(screen.queryByText("Key saved in your keychain")).toBeNull();

    fireEvent.click(within(keyRow).getByRole("button", { name: "Get a key" }));
    expect(vi.mocked(openLink)).toHaveBeenCalledWith(
      expect.stringContaining("brave.com"),
    );
    await flushPrefs();
  });

  it("saves a key to the keychain, clears the field, and removes it", async () => {
    vi.mocked(searchKeySet).mockResolvedValue(undefined);
    await openModelsSettings();
    fireEvent.click(ownRadio("Tavily"));
    const field = (await screen.findByPlaceholderText(
      "Paste your Tavily key",
    )) as HTMLInputElement;
    field.value = "tvly-TEST-0000";
    fireEvent.click(within(field.closest(".rd-search-key") as HTMLElement).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(vi.mocked(searchKeySet)).toHaveBeenCalledWith("tavily", "tvly-TEST-0000"),
    );
    expect(await screen.findByText("Key saved in your keychain")).toBeTruthy();
    expect(screen.queryByPlaceholderText("Paste your Tavily key")).toBeNull();
    expect(screen.queryByText("Add a key to search with Tavily.")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(vi.mocked(searchKeyClear)).toHaveBeenCalledWith("tavily"));
    expect(await screen.findByText("Add a key to search with Tavily.")).toBeTruthy();
    expect(await screen.findByPlaceholderText("Paste your Tavily key")).toBeTruthy();
  });
});

describe("stage 75 chat: the Read step", () => {
  function reply(calls: ToolRoundView["calls"]): Message {
    return {
      id: "m1",
      role: "assistant",
      text: "Summary.",
      createdAt: NOW,
      rounds: [{ text: "", calls }] as Message["rounds"],
    };
  }

  it("shows Read with host+path and tokens, and opens the URL on click", () => {
    const { container } = render(
      <AssistantMessage
        message={reply([
          {
            id: "call-fetch",
            name: "fetch_page",
            input: { url: "https://example.com/a/b" },
            result: { content: "Title: A\nURL: https://example.com/a/b\n\nBody.", isError: false },
            state: "done",
            fetch: { url: "https://example.com/final/a/b", bytes: 2048, tokens: 3200 },
          },
        ])}
        receipt={undefined}
        streaming={false}
        onSelect={() => {}}
        onOpenSettings={() => {}}
      />,
    );
    const head = container.querySelector<HTMLButtonElement>(".rd-steps-head")!;
    expect(head.textContent).toContain("Looked around");
    fireEvent.click(head);
    const row = container.querySelector<HTMLElement>(".rd-step")!;
    expect(row.querySelector(".rd-step-verb")?.textContent).toBe("Read");
    expect(row.querySelector(".rd-step-name")?.textContent).toBe("example.com/final/a/b");
    expect(row.querySelector(".rd-step-state")?.textContent).toBe("3.2k tokens");
    fireEvent.click(row);
    expect(vi.mocked(openLink)).toHaveBeenCalledWith("https://example.com/final/a/b");
  });

  it("shows an own-key search step like today's search step", () => {
    const { container } = render(
      <AssistantMessage
        message={reply([
          {
            id: "call-search",
            name: "web_search",
            input: { query: "Fed decision", results: 2 },
            result: { content: "1. A, https://a.test, a", isError: false },
            state: "done",
          },
        ])}
        receipt={undefined}
        streaming={false}
        onSelect={() => {}}
        onOpenSettings={() => {}}
      />,
    );
    const head = container.querySelector<HTMLButtonElement>(".rd-steps-head")!;
    expect(head.textContent).toContain("Searched the web");
    expect(head.querySelector(".rd-steps-n")?.textContent).toBe("1 search");
    fireEvent.click(head);
    const row = container.querySelector<HTMLElement>(".rd-step")!;
    expect(row.querySelector(".rd-step-verb")?.textContent).toBe("search");
    expect(row.querySelector(".rd-step-name")?.textContent).toBe("Fed decision");
    expect(row.querySelector(".rd-step-state")?.textContent).toBe("2 results");
  });
});

describe("stage 75 receipt: own-key search and fetches", () => {
  function receipt(steps: NonNullable<Receipt["steps"]>): Receipt {
    return {
      id: "r1",
      provider: "deepseek",
      model: "deepseek-flash",
      startedAt: NOW,
      finishedAt: "2026-12-21T10:00:01.000Z",
      request: {
        url: "https://api.deepseek.com/chat/completions",
        headers: {},
        body: "{}",
      },
      response: { status: 200, stopReason: "stop" },
      usage: {
        inputTokens: 1_000_000,
        cacheReadTokens: 0,
        cacheMissTokens: 1_000_000,
        outputTokens: 0,
      },
      steps,
    };
  }

  it("shows on your Brave plan, the result count and the exact request, with no dollar amount", () => {
    const request = {
      method: "GET",
      url: "https://api.search.brave.com/res/v1/web/search?q=Fed&count=5",
      headers: { "X-Subscription-Token": "[redacted …0000]" },
      body: "",
    };
    const { container } = render(
      <ReceiptPanel
        receipt={receipt([
          {
            kind: "tool",
            callId: "s1",
            name: "web_search",
            path: "Fed",
            startedAt: NOW,
            finishedAt: NOW,
            state: "done",
            webSearch: { engine: "brave", query: "Fed", request, results: 2 },
          },
        ])}
      />,
    );
    const line = screen.getByTestId("own-search-line");
    expect(line.classList.contains("t-line--detail")).toBe(true);
    expect(line.textContent).toContain("on your Brave plan");
    expect(line.textContent).toContain("2 results");
    expect(line.textContent).not.toContain("¢");
    expect(line.textContent).not.toContain("$");
    expect(container.textContent).toContain("api.search.brave.com/res/v1/web/search");
    expect(container.textContent).toContain("[redacted …0000]");
    expect(screen.getByTestId("cost-amount").textContent).not.toBe("Unknown");
  });

  it("lists a fetch with its URL, bytes, tokens and free", () => {
    render(
      <ReceiptPanel
        receipt={receipt([
          {
            kind: "tool",
            callId: "f1",
            name: "fetch_page",
            path: "example.com/a",
            startedAt: NOW,
            finishedAt: NOW,
            state: "done",
            fetch: { url: "https://example.com/a", bytes: 2048, tokens: 3200 },
          },
        ])}
      />,
    );
    const line = screen.getByTestId("receipt-fetch-line");
    expect(line.classList.contains("t-line--detail")).toBe(true);
    expect(line.querySelector(".v")?.textContent).toBe("free");
    expect(line.querySelector("small")?.textContent).toBe(
      "https://example.com/a · 3.2k tokens · 2.0 KB",
    );
    expect(line.textContent).toContain("https://example.com/a");
    expect(line.textContent).toContain("2.0 KB");
    expect(line.textContent).toContain("3.2k tokens");
    expect(line.textContent).toContain("free");
  });

  it("keeps section 73 rules in readout.css", () => {
    const css = readFileSync(join(process.cwd(), "src/ui/styles/readout.css"), "utf8");
    expect(css).toContain(".t-line--detail .k { display: contents; }");
    expect(css).toContain(
      ".t-line--detail .k > small { order: 1; flex: 1 0 100%; min-width: 0; overflow-wrap: anywhere; }",
    );
  });
});
