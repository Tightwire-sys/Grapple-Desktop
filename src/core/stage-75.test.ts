import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  FETCH_PAGE_MAX_TOKENS,
  OWN_SEARCH_MAX_RESULTS,
  OWN_SEARCH_ENGINES,
  SEARCH_ENGINE_DEFAULT,
} from "./config";
import { capPageText, extractReadable, readablePage } from "./readable";
import {
  formatOwnSearchLines,
  ownSearchErrorText,
  parseOwnSearchResults,
} from "./own-search";
import { buildAnthropicRequest } from "./providers/anthropic";
import { buildOpenRouterRequest } from "./providers/openrouter";
import { buildDeepSeekRequest } from "./providers/deepseek";
import { buildOllamaRequest } from "./providers/ollama";
import { runReply } from "./run-reply";
import type { ReplyDeps } from "./run-reply";
import type { SendEvent, SendRequest } from "./providers/send-events";
import type { Conversation, Message, Receipt } from "./types";
import type { ToolHost } from "./tools/execute";
import { webPlan } from "./web-search";
import { TOOL_DEFINITIONS, toolsFor } from "./tools/definitions";
import { stepName, stepState, stepVerb, stepsLabel } from "./tools/steps";
import { costFor } from "./cost";

const NOW = "2026-12-21T10:00:00.000Z";
const encoder = new TextEncoder();

function fixture(path: string): string {
  return readFileSync(new URL(`../../tests/fixtures/${path}`, import.meta.url), "utf8");
}

function textStream(text: string): string {
  return [
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","usage":{"input_tokens":5}}}\n\n',
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
    `event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":${JSON.stringify(text)}}}\n\n`,
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":2}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ].join("");
}

function deepseekTextStream(text: string): string {
  return [
    `data: {"id":"chatcmpl-1","model":"deepseek-flash","choices":[{"index":0,"delta":{"content":${JSON.stringify(text)}},"finish_reason":null}]}\n\n`,
    'data: {"id":"chatcmpl-1","model":"deepseek-flash","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"prompt_cache_hit_tokens":0,"prompt_cache_miss_tokens":5,"completion_tokens":2}}\n\n',
    "data: [DONE]\n\n",
  ].join("");
}

function deepseekToolStream(id: string, name: string, input: unknown): string {
  const args = JSON.stringify(input);
  return [
    `data: {"id":"chatcmpl-1","model":"deepseek-flash","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":${JSON.stringify(id)},"type":"function","function":{"name":${JSON.stringify(name)},"arguments":${JSON.stringify(args)}}}]},"finish_reason":null}]}\n\n`,
    'data: {"id":"chatcmpl-1","model":"deepseek-flash","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":5,"prompt_cache_hit_tokens":0,"prompt_cache_miss_tokens":5,"completion_tokens":4}}\n\n',
    "data: [DONE]\n\n",
  ].join("");
}

function toolStream(id: string, name: string, input: unknown): string {
  return [
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","usage":{"input_tokens":5}}}\n\n',
    `event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":${JSON.stringify(id)},"name":${JSON.stringify(name)},"input":{}}}\n\n`,
    `event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":${JSON.stringify(JSON.stringify(input))}}}\n\n`,
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":4}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ].join("");
}

async function drain(
  generator: AsyncGenerator<unknown, Receipt, void>,
): Promise<{ events: Array<{ type?: string; text?: string }>; receipt: Receipt }> {
  const events: Array<{ type?: string; text?: string }> = [];
  for (;;) {
    const next = await generator.next();
    if (next.done) return { events, receipt: next.value };
    events.push(next.value as { type?: string; text?: string });
  }
}

function msg(id: string, role: Message["role"], text: string): Message {
  return { id, role, text, createdAt: NOW };
}

function host(overrides: Partial<ToolHost> = {}): ToolHost {
  return {
    project: "Project",
    list: async () => [],
    read: async () => "",
    write: async () => {},
    trash: async () => "",
    undoPut: async () => {},
    undoGet: async () => "",
    permission: async () => "allow",
    ...overrides,
  };
}

function builtBody(
  result: ReturnType<typeof buildAnthropicRequest> | ReturnType<typeof buildOpenRouterRequest> | ReturnType<typeof buildDeepSeekRequest> | ReturnType<typeof buildOllamaRequest>,
): Record<string, unknown> {
  if (!result.ok) throw new Error(result.error.message);
  return JSON.parse(result.request.body) as Record<string, unknown>;
}

describe("stage 75 readable text", () => {
  const article = `<!doctype html>
<html><head><title>  The Grapple &amp; Web Guide  </title>
<style>.x { color: red; }</style>
<script>alert("nope")</script>
</head><body>
<header>Top nav that should go</header>
<nav>Home About Contact</nav>
<main>
  <h1>The Grapple &amp; Web Guide</h1>
  <p>First paragraph with &mdash; an entity and &lt;tags&gt;.</p>
  <h2>Details</h2>
  <p>A second paragraph with a <a href="https://example.com/docs">useful link</a> and a <a href="/relative">relative link</a>.</p>
  <ul><li>First item</li><li>Second item</li></ul>
  <pre>  const x = 1;
    return x;</pre>
</main>
<aside>Sidebar ad</aside>
<footer>Copyright footer</footer>
</body></html>`;

  it("keeps headings, paragraphs, list items, links and pre, and strips chrome", () => {
    const page = extractReadable(article);
    expect(page.title).toBe("The Grapple & Web Guide");
    expect(page.text).toContain("# The Grapple & Web Guide");
    expect(page.text).toContain("First paragraph with — an entity and <tags>.");
    expect(page.text).toContain("## Details");
    expect(page.text).toContain("useful link (https://example.com/docs)");
    expect(page.text).toContain("relative link");
    expect(page.text).not.toContain("relative link (");
    expect(page.text).toContain("- First item");
    expect(page.text).toContain("- Second item");
    expect(page.text).toContain("  const x = 1;\n    return x;");
  });

  it("removes header, nav, footer, aside, form, iframe, template, svg, comments and scripts", () => {
    const page = extractReadable(`<html><body>
      <!-- a comment -->
      <header>HEADER</header><nav>NAV</nav><footer>FOOTER</footer><aside>ASIDE</aside>
      <form>FORM</form><iframe>IFRAME</iframe><template>TEMPLATE</template>
      <svg><text>SVG</text></svg><noscript>NOSCRIPT</noscript>
      <p>Only this stays.</p>
    </body></html>`);
    expect(page.text).toBe("Only this stays.");
  });

  it("prefers main over article when both exist", () => {
    const page = extractReadable(
      `<body><article><p>Article text.</p></article><main><p>Main text.</p></main></body>`,
    );
    expect(page.text).toBe("Main text.");
    expect(page.text).not.toContain("Article text");
  });

  it("uses article when there is no main", () => {
    const page = extractReadable(
      `<body><div><p>Outside.</p><article><h2>Article title</h2><p>Inside.</p></article></div></body>`,
    );
    expect(page.text).toBe("## Article title\n\nInside.");
  });

  it("takes the title from the first h1 when <title> is missing", () => {
    const page = extractReadable(`<body><h1>First H1</h1><p>Body.</p></body>`);
    expect(page.title).toBe("First H1");
  });

  it("decodes numeric and named entities in text and links", () => {
    const page = extractReadable(
      `<p>&#39;quoted&#x27; &amp; &copy; &nbsp; an <a href="https://example.com/?a=1&amp;b=2">link &rsquo;</a></p>`,
    );
    expect(page.text).toContain("'quoted' & © an");
    expect(page.text).toContain("link ’ (https://example.com/?a=1&b=2)");
  });

  it("collapses whitespace outside pre", () => {
    const page = extractReadable(
      `<p>One   line\twith\n\n   lots     of   space.</p>`,
    );
    expect(page.text).toBe("One line with lots of space.");
  });

  it("does not turn javascript or mailto links into urls", () => {
    const page = extractReadable(
      `<p><a href="javascript:alert(1)">bad</a> <a href="mailto:a@b.c">mail</a> <a href="http://example.com/x">ok</a></p>`,
    );
    expect(page.text).toBe("bad mail ok (http://example.com/x)");
  });

  it("handles nested lists and block containers", () => {
    const page = extractReadable(
      `<main><div><p>First</p><div><p>Second</p></div></div><ol><li>One</li><li>Two</li></ol></main>`,
    );
    expect(page.text).toContain("First");
    expect(page.text).toContain("Second");
    expect(page.text).toContain("- One\n- Two");
  });

  it("extracts from a real-world-shaped news article", () => {
    const html = `<!DOCTYPE html><html lang="en"><head>
      <title>Rates held steady | Example News</title>
      <meta charset="utf-8"><script>pageDataLayer=[];</script>
      <style>body{margin:0}</style></head><body>
      <div id="app"><header class="site-header"><a href="/">Example News</a></header>
      <nav><a href="/world">World</a><a href="/business">Business</a></nav>
      <article class="story">
        <h1>Rates held steady at the December meeting</h1>
        <p class="byline">By A. Reporter</p>
        <p>The central bank <strong>held</strong> its target range steady, the statement said.</p>
        <figure><img src="x.jpg"><figcaption>Charts</figcaption></figure>
        <p>Officials pointed to <a href="https://example.com/data">slower cuts</a> next year.</p>
        <pre>target = 5.25%</pre>
      </article>
      <aside class="related"><h3>Related</h3><a href="/x">Other story</a></aside>
      <footer>&copy; 2026 Example News</footer></div>
    </body></html>`;
    const page = extractReadable(html);
    expect(page.title).toBe("Rates held steady | Example News");
    expect(page.text).not.toContain("Example News");
    expect(page.text).toContain("Rates held steady at the December meeting");
    expect(page.text).toContain("The central bank held its target range steady, the statement said.");
    expect(page.text).toContain("slower cuts (https://example.com/data)");
    expect(page.text).toContain("target = 5.25%");
    expect(page.text).not.toContain("Related");
    expect(page.text).not.toContain("pageDataLayer");
  });

  it("passes plain text through and gives it a title from its first line", () => {
    const page = readablePage("First line\n\nSecond   line\nThird line\n", "text/plain");
    expect(page.title).toBe("First line");
    expect(page.text).toBe("First line\n\nSecond   line\nThird line");
  });

  it("reads HTML from its content type", () => {
    const page = readablePage("<html><title>T</title><body><p>Hi</p></body></html>", "text/html; charset=utf-8");
    expect(page.title).toBe("T");
    expect(page.text).toBe("Hi");
  });

  it("caps long text at 8,000 estimated tokens and adds the exact marker", () => {
    const long = Array.from({ length: 2000 }, (_, index) => `Line ${index} with words.`).join("\n");
    const capped = capPageText(long);
    expect(capped.cut).toBe(true);
    expect(capped.text.endsWith("[Page cut at 8,000 tokens]")).toBe(true);
    expect(capped.text).toContain("Line 0");
    const body = capped.text.slice(0, -"[Page cut at 8,000 tokens]".length).trimEnd();
    expect(Math.ceil(body.length / 4)).toBeLessThanOrEqual(FETCH_PAGE_MAX_TOKENS);
    expect(FETCH_PAGE_MAX_TOKENS).toBe(8000);
  });

  it("leaves short text alone and does not add a marker", () => {
    const capped = capPageText("Short page.");
    expect(capped).toEqual({ text: "Short page.", cut: false });
  });
});

describe("stage 75 own-search parsers", () => {
  it("defines the three own-key engines and their max results", () => {
    expect(Object.keys(OWN_SEARCH_ENGINES)).toEqual(["brave", "tavily", "exa"]);
    expect(OWN_SEARCH_MAX_RESULTS).toBe(5);
    expect(SEARCH_ENGINE_DEFAULT).toBe("exa");
    for (const engine of ["brave", "tavily", "exa"] as const) {
      expect(OWN_SEARCH_ENGINES[engine].label.length).toBeGreaterThan(0);
      expect(OWN_SEARCH_ENGINES[engine].sub.length).toBeGreaterThan(0);
      expect(OWN_SEARCH_ENGINES[engine].keyPageUrl.startsWith("https://")).toBe(true);
      expect(OWN_SEARCH_ENGINES[engine].apiUrl.startsWith("https://")).toBe(true);
    }
  });

  it("parses Brave results, removes tags and decodes entities", () => {
    expect(parseOwnSearchResults("brave", fixture("search/brave.json"))).toEqual([
      {
        title: "Grapple & Search",
        url: "https://example.com/grapple",
        snippet: "Grapple searches the web with your own key.",
      },
      {
        title: "Second result",
        url: "https://example.org/second",
        snippet: "A second short snippet.",
      },
    ]);
  });

  it("parses Tavily results", () => {
    expect(parseOwnSearchResults("tavily", fixture("search/tavily.json"))).toEqual([
      {
        title: "Grapple Search",
        url: "https://example.com/tavily",
        snippet: "Tavily returns short snippets with each result.",
      },
      {
        title: "Another result",
        url: "https://example.org/tavily",
        snippet: "Another relevant page.",
      },
    ]);
  });

  it("parses Exa results, using highlights when text is absent", () => {
    expect(parseOwnSearchResults("exa", fixture("search/exa.json"))).toEqual([
      {
        title: "Exa Result",
        url: "https://example.com/exa",
        snippet: "Exa returns extracted page text and highlights.",
      },
      {
        title: "Highlights Only",
        url: "https://example.org/exa",
        snippet: "A highlighted snippet from the second result.",
      },
    ]);
  });

  it("caps at five results and survives malformed JSON", () => {
    const many = JSON.stringify({
      results: Array.from({ length: 9 }, (_, index) => ({
        title: `T${index}`,
        url: `https://example.com/${index}`,
        content: `S${index}`,
      })),
    });
    expect(parseOwnSearchResults("tavily", many)).toHaveLength(5);
    expect(parseOwnSearchResults("tavily", "not json")).toEqual([]);
    expect(parseOwnSearchResults("brave", "{}")).toEqual([]);
  });

  it("formats up to five numbered lines as n. Title, URL, snippet", () => {
    const results = parseOwnSearchResults("tavily", fixture("search/tavily.json"));
    expect(formatOwnSearchLines(results)).toBe(
      "1. Grapple Search, https://example.com/tavily, Tavily returns short snippets with each result.\n2. Another result, https://example.org/tavily, Another relevant page.",
    );
  });

  it("writes one sentence for each error status without headers or keys", () => {
    expect(ownSearchErrorText("brave", 401)).toBe(
      "Brave Search didn't accept the key. Check it in Settings.",
    );
    expect(ownSearchErrorText("tavily", 403)).toBe(
      "Tavily didn't accept the key. Check it in Settings.",
    );
    expect(ownSearchErrorText("exa", 429)).toBe("Exa's limit is reached for now.");
    expect(ownSearchErrorText("brave", 500)).toBe("Brave Search didn't answer (500).");
    expect(ownSearchErrorText("brave", 503)).toBe("Brave Search didn't answer (503).");
  });
});

describe("stage 75 tool lists per search choice", () => {
  const baseNames = TOOL_DEFINITIONS.map((tool) => tool.name);

  function functionNames(body: Record<string, unknown>): string[] {
    const tools = (body.tools ?? []) as Array<Record<string, unknown>>;
    return tools.map((tool) => {
      if (typeof tool.name === "string") return tool.name;
      const fn = tool.function as { name?: string } | undefined;
      return fn?.name ?? "";
    });
  }

  it("resolves each choice into provider search, own search and fetch_page", () => {
    expect(webPlan("exa", true, false, "anthropic")).toEqual({
      providerSearch: true,
      own: null,
      fetchPage: true,
    });
    expect(webPlan("own:brave", true, true, "deepseek")).toEqual({
      providerSearch: false,
      own: "brave",
      fetchPage: true,
    });
    expect(webPlan("own:brave", true, false, "deepseek")).toEqual({
      providerSearch: false,
      own: null,
      fetchPage: true,
    });
    expect(webPlan("exa", true, false, "deepseek")).toEqual({
      providerSearch: false,
      own: null,
      fetchPage: true,
    });
    expect(webPlan("own:exa", true, true, "ollama")).toEqual({
      providerSearch: false,
      own: "exa",
      fetchPage: true,
    });
    expect(webPlan("own:brave", false, true, "anthropic")).toEqual({
      providerSearch: false,
      own: null,
      fetchPage: false,
    });
    expect(webPlan("exa", false, false, "openrouter")).toEqual({
      providerSearch: false,
      own: null,
      fetchPage: false,
    });
  });

  it("offers fetch_page and client web_search, and no provider search, when an own key is saved", () => {
    const options = { fetchPage: true, ownSearch: true };
    const body = builtBody(
      buildAnthropicRequest({
        model: "claude-opus-5-5",
        messages: [msg("u1", "user", "Hi")],
        tools: true,
        fetchPage: true,
        ownSearch: true,
      }),
    );
    const names = functionNames(body);
    expect(names).toContain("fetch_page");
    expect(names).toContain("web_search");
    expect(names).not.toContain("web_search_20250305");
    expect(body.tools as unknown[]).not.toContainEqual(
      expect.objectContaining({ type: "web_search_20250305" }),
    );
    const deepseek = builtBody(
      buildDeepSeekRequest({
        model: "deepseek-flash",
        messages: [msg("u1", "user", "Hi")],
        tools: true,
        ...options,
      }),
    );
    expect(functionNames(deepseek)).toContain("fetch_page");
    expect(functionNames(deepseek)).toContain("web_search");

    const fetchActor = toolsFor(false, options).map((tool) => tool.name);
    expect(fetchActor).toEqual([...baseNames.filter((name) => name !== "render_page"), "fetch_page", "web_search"]);
  });

  it("offers fetch_page only when the own key is missing", () => {
    const body = builtBody(
      buildOllamaRequest({
        provider: "ollama",
        model: "qwen3:8b",
        messages: [msg("u1", "user", "Hi")],
        tools: true,
        fetchPage: true,
        ownSearch: false,
      }),
    );
    const names = functionNames(body);
    expect(names).toContain("fetch_page");
    expect(names).not.toContain("web_search");
  });

  it("keeps OpenRouter provider search exactly as today, plus fetch_page", () => {
    const body = builtBody(
      buildOpenRouterRequest({
        model: "deepseek/deepseek-v4",
        messages: [msg("u1", "user", "Hi")],
        tools: true,
        webSearch: true,
        fetchPage: true,
      }),
    );
    const tools = body.tools as Array<Record<string, unknown>>;
    expect(tools[tools.length - 1]).toEqual({
      type: "openrouter:web_search",
      parameters: { engine: "exa", max_results: 5 },
    });
    const names = functionNames(body);
    expect(names).toContain("fetch_page");
    expect(names.filter((name) => name === "web_search")).toHaveLength(0);
  });

  it("sends no web tools when Web is off", () => {
    for (const result of [
      buildAnthropicRequest({ model: "claude-opus-5-5", messages: [msg("u1", "user", "Hi")], tools: true }),
      buildOpenRouterRequest({ model: "x", messages: [msg("u1", "user", "Hi")], tools: true }),
      buildDeepSeekRequest({ model: "deepseek-flash", messages: [msg("u1", "user", "Hi")], tools: true }),
      buildOllamaRequest({ provider: "ollama", model: "qwen3:8b", messages: [msg("u1", "user", "Hi")], tools: true }),
    ]) {
      const names = functionNames(builtBody(result));
      expect(names).not.toContain("fetch_page");
      expect(names).not.toContain("web_search");
      expect(names).not.toContain("web_search_20250305");
    }
    expect(toolsFor(false, { files: false, fetchPage: false, ownSearch: false })).toEqual([]);
  });

  it("checks the exact fetch_page and client web_search definitions", () => {
    const fetchDef = toolsFor(false, { fetchPage: true }).find((tool) => tool.name === "fetch_page");
    expect(fetchDef).toBeDefined();
    expect(fetchDef?.description).toBe(
      "Open a web page and read its main text. Use it for a link the person gave you or one a search returned.",
    );
    expect(fetchDef?.input_schema).toMatchObject({
      type: "object",
      properties: { url: { type: "string" } },
      required: ["url"],
    });
    const searchDef = toolsFor(false, { ownSearch: true }).find((tool) => tool.name === "web_search");
    expect(searchDef?.description).toBe(
      "Search the web. Returns titles, links and short snippets. Open a result with fetch_page to read it.",
    );
    expect(searchDef?.input_schema).toMatchObject({
      type: "object",
      properties: { query: { type: "string" } },
      required: ["query"],
    });
  });
});

describe("stage 75 fetch_page run and byte-identical payload", () => {
  it("sends only the readable page text, and it is byte-identical in the next request", async () => {
    const pageHtml = `<!doctype html><html><head><title>Test Page</title></head><body>
      <nav>NAVIGATION SHOULD NOT BE SENT</nav>
      <main><h1>Test Page</h1><p>Alpha &amp; Beta text <em>stays</em> exact.</p>
      <p>A <a href="https://example.com/next">next link</a>.</p></main>
      <footer>FOOTER SHOULD NOT BE SENT</footer></body></html>`;
    const bodies: string[] = [];
    let first = true;
    const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
      bodies.push(request.body);
      const stream = first
        ? toolStream("call_fetch", "fetch_page", { url: "https://example.com/page" })
        : textStream("Summary done.");
      first = false;
      for (const event of [
        { type: "request", url: request.url, headers: request.headers, body: request.body },
        { type: "head", status: 200, requestId: "req_1" },
        { type: "chunk", bytes: encoder.encode(stream) },
        { type: "end" },
      ] as SendEvent[]) {
        onEvent(event);
      }
    };
    let calls = 0;
    const conversation: Conversation = {
      id: "c1",
      title: "Fetch",
      model: { provider: "anthropic", id: "claude-opus-5-5" },
      tools: { files: false, web: true },
      messages: [msg("u1", "user", "Open https://example.com/page")],
    };
    const deps: ReplyDeps = {
      now: () => NOW,
      sleep: async () => {},
      newId: () => `id-${++calls}`,
      send,
      searchChoice: "own:brave",
      ownSearchKey: false,
      tools: host({
        webFetch: async (url) => ({
          url,
          status: 200,
          contentType: "text/html; charset=utf-8",
          body: pageHtml,
          cut: false,
        }),
      }),
    };
    const { events, receipt } = await drain(runReply(conversation, deps));
    expect(bodies).toHaveLength(2);
    const firstBody = JSON.parse(bodies[0]!) as { tools: Array<Record<string, unknown>> };
    const names = firstBody.tools.map((tool) => tool.name);
    expect(names).toEqual(["fetch_page"]);
    expect(bodies[0]).not.toContain("web_search_20250305");

    const expectedText = extractReadable(pageHtml).text;
    const toolResult = `Title: Test Page\nURL: https://example.com/page\n\n${expectedText}`;
    const secondBody = JSON.parse(bodies[1]!) as {
      messages: Array<{ role: string; content: unknown }>;
    };
    const userToolResult = secondBody.messages.find(
      (message) =>
        message.role === "user" &&
        Array.isArray(message.content) &&
        message.content.some(
          (block) => (block as { type?: string }).type === "tool_result",
        ),
    );
    const blocks = userToolResult?.content as Array<{ type: string; tool_use_id?: string; content?: string }>;
    const resultBlock = blocks.find((block) => block.type === "tool_result");
    expect(resultBlock?.content).toBe(toolResult);
    expect(bodies[1]!.includes(JSON.stringify(expectedText).slice(1, -1))).toBe(true);
    expect(bodies[1]).not.toContain("NAVIGATION SHOULD NOT BE SENT");
    expect(bodies[1]).not.toContain("FOOTER SHOULD NOT BE SENT");

    const fetchEvent = events.find((event) => event.type === "tool_round") as
      | { rounds: Array<{ calls: Array<{ name: string; fetch?: { url: string; bytes: number; tokens: number } }> }> }
      | undefined;
    const call = fetchEvent?.rounds[0]?.calls[0];
    expect(call?.name).toBe("fetch_page");
    expect(call?.fetch?.url).toBe("https://example.com/page");
    expect(call?.fetch?.tokens).toBe(Math.ceil(toolResult.length / 4));
    const step = receipt.steps?.find((item) => item.kind === "tool" && item.name === "fetch_page");
    expect(step?.kind === "tool" ? step.fetch?.url : undefined).toBe("https://example.com/page");
  });

  it("returns a one-sentence error for a refused address and marks the step error", async () => {
    let first = true;
    const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
      const stream = first
        ? toolStream("call_fetch", "fetch_page", { url: "http://192.168.1.1/" })
        : textStream("I couldn't open it.");
      first = false;
      for (const event of [
        { type: "request", url: request.url, headers: request.headers, body: request.body },
        { type: "head", status: 200, requestId: "req_1" },
        { type: "chunk", bytes: encoder.encode(stream) },
        { type: "end" },
      ] as SendEvent[]) {
        onEvent(event);
      }
    };
    let calls = 0;
    const { events } = await drain(
      runReply(
        {
          id: "c1",
          title: "Fetch",
          model: { provider: "anthropic", id: "claude-opus-5-5" },
          tools: { files: false, web: true },
          messages: [msg("u1", "user", "Open it")],
        },
        {
          now: () => NOW,
          sleep: async () => {},
          newId: () => `id-${++calls}`,
          send,
          tools: host({
            webFetch: async () => {
              throw { kind: "web", message: "That address is on a private network, so Grapple won't open it." };
            },
          }),
        },
      ),
    );
    const round = events.find((event) => event.type === "tool_round") as
      | { rounds: Array<{ calls: Array<{ result: { content: string; isError: boolean }; state: string }> }> }
      | undefined;
    expect(round?.rounds[0]?.calls[0]?.result.content).toBe(
      "That address is on a private network, so Grapple won't open it.",
    );
    expect(round?.rounds[0]?.calls[0]?.result.isError).toBe(true);
    expect(round?.rounds[0]?.calls[0]?.state).toBe("error");
  });
});

describe("stage 75 own-key search run", () => {
  const request = {
    method: "POST",
    url: "https://api.tavily.com/search",
    headers: { authorization: "Bearer [redacted …0000]", "content-type": "application/json" },
    body: '{"query":"grapple","max_results":5}',
  };

  function ownRunStreams() {
    let first = true;
    const bodies: string[] = [];
    const send = async (req: SendRequest, onEvent: (event: SendEvent) => void) => {
      bodies.push(req.body);
      const stream = first
        ? deepseekToolStream("call_search", "web_search", { query: "grapple" })
        : deepseekTextStream("Search says hello.");
      first = false;
      for (const event of [
        { type: "request", url: req.url, headers: req.headers, body: req.body },
        { type: "head", status: 200, requestId: "req_1" },
        { type: "chunk", bytes: encoder.encode(stream) },
        { type: "end" },
      ] as SendEvent[]) {
        onEvent(event);
      }
    };
    return { send, bodies };
  }

  it("sends the client tool, returns numbered lines, adds sources and records the receipt search", async () => {
    const { send, bodies } = ownRunStreams();
    let calls = 0;
    const conversation: Conversation = {
      id: "c1",
      title: "Search",
      model: { provider: "deepseek", id: "deepseek-flash" },
      tools: { files: false, web: true },
      messages: [msg("u1", "user", "Find grapple")],
    };
    const { events, receipt } = await drain(
      runReply(conversation, {
        now: () => NOW,
        sleep: async () => {},
        newId: () => `id-${++calls}`,
        send,
        tools: host({
          ownSearch: async () => ({
            status: 200,
            body: fixture("search/tavily.json"),
            request,
          }),
        }),
        searchChoice: "own:tavily",
        ownSearchKey: true,
      }),
    );
    expect(bodies).toHaveLength(2);
    const firstBody = JSON.parse(bodies[0]!) as {
      tools: Array<{ type: string; function: { name: string } }>;
    };
    expect(firstBody.tools.map((tool) => tool.function.name)).toEqual(["fetch_page", "web_search"]);
    const second = JSON.parse(bodies[1]!) as {
      messages: Array<{ role: string; content: unknown }>;
    };
    const toolMessage = second.messages.find((message) => message.role === "tool");
    expect(toolMessage?.content).toBe(
      "1. Grapple Search, https://example.com/tavily, Tavily returns short snippets with each result.\n2. Another result, https://example.org/tavily, Another relevant page.",
    );
    expect(receipt.sources?.map((source) => source.url)).toEqual([
      "https://example.com/tavily",
      "https://example.org/tavily",
    ]);
    const step = receipt.steps?.find((item) => item.kind === "tool" && item.name === "web_search");
    expect(step?.kind === "tool" ? step.webSearch : undefined).toEqual({
      engine: "tavily",
      query: "grapple",
      request,
      results: 2,
    });
    const round = events.find((event) => event.type === "tool_round") as
      | { rounds: Array<{ calls: Array<{ name: string; input: Record<string, unknown> }> }> }
      | undefined;
    expect(round?.rounds[0]?.calls[0]?.name).toBe("web_search");
    expect(round?.rounds[0]?.calls[0]?.input.results).toBe(2);
  });

  it("shows the error state with one plain sentence when the key is refused", async () => {
    let first = true;
    const send = async (req: SendRequest, onEvent: (event: SendEvent) => void) => {
      const stream = first
        ? deepseekToolStream("call_search", "web_search", { query: "grapple" })
        : deepseekTextStream("Search failed.");
      first = false;
      for (const event of [
        { type: "request", url: req.url, headers: req.headers, body: req.body },
        { type: "head", status: 200, requestId: "req_1" },
        { type: "chunk", bytes: encoder.encode(stream) },
        { type: "end" },
      ] as SendEvent[]) {
        onEvent(event);
      }
    };
    let calls = 0;
    const { events, receipt } = await drain(
      runReply(
        {
          id: "c1",
          title: "Search",
          model: { provider: "deepseek", id: "deepseek-flash" },
          tools: { files: false, web: true },
          messages: [msg("u1", "user", "Find grapple")],
        },
        {
          now: () => NOW,
          sleep: async () => {},
          newId: () => `id-${++calls}`,
          send,
          tools: host({
            ownSearch: async () => ({ status: 401, body: "{}", request }),
          }),
          searchChoice: "own:tavily",
          ownSearchKey: true,
        },
      ),
    );
    const round = events.find((event) => event.type === "tool_round") as
      | { rounds: Array<{ calls: Array<{ result: { content: string; isError: boolean }; state: string }> }> }
      | undefined;
    expect(round?.rounds[0]?.calls[0]?.result.content).toBe(
      "Tavily didn't accept the key. Check it in Settings.",
    );
    expect(round?.rounds[0]?.calls[0]?.state).toBe("error");
    const step = receipt.steps?.find((item) => item.kind === "tool" && item.name === "web_search");
    expect(step?.kind === "tool" ? step.state : undefined).toBe("error");
  });

  it("leaves the reply total unchanged with own-key searches", async () => {
    let count = 0;
    let first = true;
    const send = async (req: SendRequest, onEvent: (event: SendEvent) => void) => {
      const stream = first
        ? deepseekToolStream("call_search", "web_search", { query: "grapple" })
        : deepseekTextStream("Done.");
      first = false;
      for (const event of [
        { type: "request", url: req.url, headers: req.headers, body: req.body },
        { type: "head", status: 200, requestId: "req_1" },
        { type: "chunk", bytes: encoder.encode(stream) },
        { type: "end" },
      ] as SendEvent[]) {
        onEvent(event);
      }
    };
    const { receipt: withSearch } = await drain(
      runReply(
        {
          id: "c1",
          title: "Search",
          model: { provider: "deepseek", id: "deepseek-flash" },
          tools: { files: false, web: true },
          messages: [msg("u1", "user", "Find grapple")],
        },
        {
          now: () => NOW,
          sleep: async () => {},
          newId: () => `id-${++count}`,
          send,
          tools: host({
            ownSearch: async () => ({ status: 200, body: fixture("search/tavily.json"), request }),
          }),
          searchChoice: "own:tavily",
          ownSearchKey: true,
        },
      ),
    );
    expect(withSearch.steps?.some((step) => step.kind === "tool" && step.name === "web_search")).toBe(
      true,
    );
    expect(withSearch.usage?.webSearchRequests ?? 0).toBe(0);
    const { steps: _steps, ...withoutSteps } = withSearch;
    expect(costFor(withSearch).kind).toBe("known");
    expect(costFor(withoutSteps)).toEqual(costFor(withSearch));
    if (costFor(withSearch).kind === "known") {
      const cost = costFor(withSearch);
      expect(cost.kind === "known" ? cost.webSearch : "missing").toBeUndefined();
    }
  });
});

describe("stage 75 steps", () => {
  it("shows fetch_page as Read with host+path and a token estimate", () => {
    const call = {
      id: "c1",
      name: "fetch_page",
      input: { url: "https://example.com/a/b?q=1" },
      result: { content: "Title: A\nURL: https://example.com/a/b?q=1\n\ntext", isError: false },
      state: "done" as const,
      fetch: { url: "https://example.com/a/b?q=1", bytes: 1234, tokens: 3200 },
    };
    expect(stepVerb("fetch_page")).toBe("Read");
    expect(stepName(call)).toBe("example.com/a/b?q=1");
    expect(stepState(call)).toBe("3.2k tokens");
    expect(stepsLabel([call])).toBe("Looked around");
    expect(stepsLabel([{ ...call, name: "web_search", input: { query: "x", results: 2 } }])).toBe(
      "Searched the web",
    );
  });
});
