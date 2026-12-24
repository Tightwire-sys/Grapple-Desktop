import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  HTML_PREVIEW_MAX_SHEETS,
  HTML_PREVIEW_SHEET_MAX_BYTES,
  THEMES_MAX,
  THEME_COLOR_MIN_CONTRAST,
  THEME_FILE_MAX_BYTES,
  THEME_NAME_MAX,
  THEME_TEXT_MIN_CONTRAST,
} from "./config";
import { HTML_PREVIEW_PREFIX, htmlPreviewDoc, localStylesheets } from "./html-preview";
import { toolLabel } from "./tools/labels";
import {
  BUNDLED_THEMES,
  contrast,
  parseThemeFile,
  parseThemeUndo,
  serializeThemeFile,
  themeFromToolInput,
  themeModeWarnings,
  themeTokens,
  themeWarningText,
  themeWarnings,
  undoTheme,
  uniqueThemeName,
} from "./themes";
import type { Theme, ThemeColors } from "./themes";
import { TOOL_DEFINITIONS, toolsFor } from "./tools/definitions";
import {
  commitPreparedCreateTheme,
  prepareCreateThemeTool,
} from "./tools/execute";
import type { ToolHost } from "./tools/execute";
import { parseResult } from "./tools/envelope";
import { stepName, stepState, stepVerb } from "./tools/steps";
import { runReply } from "./run-reply";
import type { ReplyDeps } from "./run-reply";
import type { SendEvent, SendRequest } from "./providers/send-events";
import type { Conversation, Receipt } from "./types";

const GRAPPLE = BUNDLED_THEMES[0]!;
const MOSS = BUNDLED_THEMES[1]!;
const DUSK = BUNDLED_THEMES[2]!;
const CONTRAST = BUNDLED_THEMES[3]!;

function themeText(theme: Theme): string {
  return serializeThemeFile(theme);
}

describe("stage 78: config limits", () => {
  it("uses 32 KB, 40 characters and 24 own themes", () => {
    expect(THEME_FILE_MAX_BYTES).toBe(32 * 1024);
    expect(THEME_NAME_MAX).toBe(40);
    expect(THEMES_MAX).toBe(24);
  });
});

describe("stage 78: the theme parser", () => {
  it("rejects oversized, non-JSON, non-object and unversioned files", () => {
    const tooBig = `${validThemeText()}${" ".repeat(33 * 1024)}`;
    expect(parseThemeFile(tooBig)).toBe("That file isn't a Grapple theme.");
    expect(parseThemeFile("not json")).toBe("That file isn't a Grapple theme.");
    expect(parseThemeFile("[]")).toBe("That file isn't a Grapple theme.");
    expect(parseThemeFile("{}")).toBe("That file isn't a Grapple theme.");
    expect(parseThemeFile('{"grappleTheme":"1"}')).toBe("That file isn't a Grapple theme.");
    expect(parseThemeFile(JSON.stringify({ grappleTheme: 2 }))).toBe(
      "This theme needs a newer Grapple.",
    );
    expect(parseThemeFile(JSON.stringify({ grappleTheme: 1.5 }))).toBe(
      "This theme needs a newer Grapple.",
    );
  });

  it("cleans the name and falls back for an unknown font", () => {
    const raw = JSON.parse(validThemeText()) as Record<string, unknown>;
    raw.name = "  A\u0000B\tC  ";
    raw.font = "comic-sans";
    const parsed = parseThemeFile(JSON.stringify(raw));
    expect(typeof parsed).toBe("object");
    if (typeof parsed === "string") throw new Error(parsed);
    expect(parsed.name).toBe("ABC");
    expect(parsed.font).toBe("figtree");

    raw.name = `${"x".repeat(60)}`;
    const long = parseThemeFile(JSON.stringify(raw));
    if (typeof long === "string") throw new Error(long);
    expect(long.name).toHaveLength(THEME_NAME_MAX);

    raw.name = "   ";
    const empty = parseThemeFile(JSON.stringify(raw));
    if (typeof empty === "string") throw new Error(empty);
    expect(empty.name).toBe("Imported theme");

    raw.name = "Plexy";
    raw.font = "plex";
    const plex = parseThemeFile(JSON.stringify(raw));
    if (typeof plex === "string") throw new Error(plex);
    expect(plex.font).toBe("plex");

    raw.font = "system";
    const system = parseThemeFile(JSON.stringify(raw));
    if (typeof system === "string") throw new Error(system);
    expect(system.font).toBe("system");
  });

  it("falls back to Grapple for missing or invalid colors and ignores extra keys", () => {
    const raw = JSON.parse(validThemeText()) as {
      dark: Record<string, unknown>;
      light: Record<string, unknown>;
      [key: string]: unknown;
    };
    delete raw.dark.accent;
    raw.dark.line = "red; background: url(x)";
    raw.light.text = "#12345";
    raw.css = "body { background: url(x) }";
    raw.dark.css = "body { color: red }";
    const parsed = parseThemeFile(JSON.stringify(raw));
    expect(typeof parsed).toBe("object");
    if (typeof parsed === "string") throw new Error(parsed);
    expect(parsed.dark.accent).toBe(GRAPPLE.dark.accent);
    expect(parsed.dark.line).toBe(GRAPPLE.dark.line);
    expect(parsed.light.text).toBe(GRAPPLE.light.text);
    expect(Object.keys(parsed)).toEqual(["id", "name", "font", "dark", "light"]);
    expect("css" in parsed).toBe(false);
    expect("css" in parsed.dark).toBe(false);
    expect(JSON.stringify(parsed)).not.toContain("url(");
  });

  it("ignores __proto__ and keeps no prototype pollution", () => {
    const raw = JSON.parse(validThemeText()) as Record<string, unknown>;
    const payload = `{"grappleTheme":1,"name":"Safe","font":"figtree",` +
      `"__proto__":{"name":"Hacked","polluted":true},` +
      `"css":"body{}",` +
      `"dark":{"__proto__":{"background":"red"},"background":"${MOSS.dark.background}"},` +
      `"light":{"__proto__":{"background":"red"},"background":"${MOSS.light.background}"}}`;
    expect(JSON.stringify(raw)).not.toContain("__proto__");
    const parsed = parseThemeFile(payload);
    expect(typeof parsed).toBe("object");
    if (typeof parsed === "string") throw new Error(parsed);
    expect(parsed.name).toBe("Safe");
    expect(parsed.dark.background).toBe(MOSS.dark.background);
    expect(parsed.light.background).toBe(MOSS.light.background);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect("polluted" in parsed).toBe(false);
  });

  it("round trips every value without an id", () => {
    const theme: Theme = {
      ...DUSK,
      id: "own-test",
      name: "My Dusk",
      font: "plex",
      dark: { ...DUSK.dark, accent: DUSK.dark.accent.toUpperCase() },
    };
    const text = themeText(theme);
    expect(text.endsWith("\n")).toBe(true);
    expect(text).toContain('\n  "name": "My Dusk"');
    expect(text).not.toContain('"id"');
    const parsed = parseThemeFile(text);
    expect(typeof parsed).toBe("object");
    if (typeof parsed === "string") throw new Error(parsed);
    expect(parsed).toEqual({ ...theme, id: "" });
    expect(serializeThemeFile(parsed)).toBe(text);
  });
});

describe("stage 78: bundled themes and tokens", () => {
  it("copies the prototype JSON files byte for byte in order", () => {
    expect(BUNDLED_THEMES.map((theme) => theme.id)).toEqual([
      "grapple",
      "moss",
      "dusk",
      "contrast",
    ]);
    expect(BUNDLED_THEMES.map((theme) => theme.name)).toEqual([
      "Grapple",
      "Moss",
      "Dusk",
      "High contrast",
    ]);
    for (const [id, file] of [
      ["grapple", "grapple.json"],
      ["moss", "moss.json"],
      ["dusk", "dusk.json"],
      ["contrast", "contrast.json"],
    ] as const) {
      expect(readFileSync(join(process.cwd(), "src/core/themes", file), "utf8")).toBe(
        readFileSync(join(process.cwd(), "docs/prototypes/themes", file), "utf8"),
      );
      const theme = BUNDLED_THEMES.find((item) => item.id === id);
      expect(theme).toBeTruthy();
    }
  });

  it("gives Moss, Dusk and High contrast no warnings in either mode", () => {
    for (const theme of [MOSS, DUSK, CONTRAST]) {
      expect(themeWarnings(theme.dark)).toEqual([]);
      expect(themeWarnings(theme.light)).toEqual([]);
    }
  });

  it("returns token names that all exist in tokens.css for both modes", () => {
    const css = readFileSync(join(process.cwd(), "src/ui/styles/tokens.css"), "utf8");
    const names = Object.keys(themeTokens(MOSS.dark, "dark"));
    expect(names.length).toBeGreaterThan(20);
    expect(Object.keys(themeTokens(MOSS.light, "light"))).toEqual(names);
    for (const name of names) {
      expect(css.includes(`--theme-dark-${name}:`), `--theme-dark-${name}:`).toBe(true);
      expect(css.includes(`--theme-light-${name}:`), `--theme-light-${name}:`).toBe(true);
    }
  });

  it("computes contrast and finds the worst readability pair", () => {
    expect(contrast(MOSS.dark.background, MOSS.dark.background)).toBeCloseTo(1, 5);
    expect(contrast(MOSS.dark.text, MOSS.dark.background)).toBeGreaterThan(7);
    const bad = { ...DUSK.dark, text: DUSK.dark.panel };
    const warnings = themeWarnings(bad);
    expect(warnings[0]).toEqual({ label: "Text", ratio: 1, needed: 7 });
  });

  it("finds a free numbered name", () => {
    expect(uniqueThemeName("Moss", [])).toBe("Moss");
    expect(uniqueThemeName("Moss", ["Moss"])).toBe("Moss 2");
    expect(uniqueThemeName("Moss", ["Moss", "Moss 2"])).toBe("Moss 3");
    expect(uniqueThemeName("Dusk", ["Moss", "Dusk 2"])).toBe("Dusk");
  });

  it("keeps the receipt slip foreground token in readout.css", () => {
    const css = readFileSync(join(process.cwd(), "src/ui/styles/readout.css"), "utf8");
    const slip = /\.t-slip\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(slip).toContain("--px-fg: var(--slip-ink)");
  });
});

function validThemeText(): string {
  return JSON.stringify({
    grappleTheme: 1,
    name: "Test",
    font: "plex",
    dark: MOSS.dark,
    light: MOSS.light,
  });
}

function hex(digits: string): string {
  return `#${digits}`;
}

const HARBOR = JSON.parse(
  readFileSync(join(process.cwd(), "docs/prototypes/themes/harbor.json"), "utf8"),
) as { name: string; font: string; dark: ThemeColors; light: ThemeColors };

function pairs(
  colors: ThemeColors,
  format: "space" | "colon" | "equals" | "lines" = "space",
): string {
  return Object.entries(colors)
    .map(([key, value]) => {
      if (format === "colon") return `${key}: ${value}`;
      if (format === "equals") return `${key}=${value}`;
      if (format === "lines") return `${key} ${value}`;
      return `${key} ${value}`;
    })
    .join(format === "lines" ? "\n" : ", ");
}

function harborInput(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: HARBOR.name,
    font: HARBOR.font,
    dark: pairs(HARBOR.dark),
    light: pairs(HARBOR.light),
    ...overrides,
  };
}

const NOW = "2026-12-22T10:00:00.000Z";
const encoder = new TextEncoder();

function themeHost(initial: {
  current: string;
  own: Theme[];
  accent: string;
}, permission: "allow" | "deny" = "allow") {
  let state = {
    current: initial.current,
    own: initial.own.map((theme) => ({ ...theme, dark: { ...theme.dark }, light: { ...theme.light } })),
    accent: initial.accent,
  };
  const undos = new Map<string, string>();
  const saves: Array<{ state: { current: string; own: Theme[] }; accent: string }> = [];
  const permissions: string[] = [];
  const host: ToolHost = {
    list: async () => [],
    read: async () => "",
    write: async () => {},
    trash: async () => "",
    undoPut: async (id, text) => {
      undos.set(id, text);
    },
    undoGet: async (id) => undos.get(id) ?? "",
    permission: async (request) => {
      permissions.push(request.name);
      return permission;
    },
    autoAllowsWrites: () => true,
    themeState: async () => ({
      current: state.current,
      own: state.own.map((theme) => ({
        ...theme,
        dark: { ...theme.dark },
        light: { ...theme.light },
      })),
      accent: state.accent,
    }),
    themeSave: async (next, accent) => {
      state = {
        current: next.current,
        own: next.own.map((theme) => ({
          ...theme,
          dark: { ...theme.dark },
          light: { ...theme.light },
        })),
        accent,
      };
      saves.push({ state: next, accent });
    },
    themeId: () => "own-new",
  };
  return {
    host,
    undos,
    saves,
    permissions,
    get state() {
      return state;
    },
  };
}

function toolStream(calls: Array<{ id: string; name: string; input: unknown }>): string {
  const parts = [
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","usage":{"input_tokens":5}}}\n\n',
  ];
  let index = 0;
  for (const call of calls) {
    parts.push(
      `event: content_block_start\ndata: {"type":"content_block_start","index":${index},"content_block":{"type":"tool_use","id":${JSON.stringify(call.id)},"name":${JSON.stringify(call.name)},"input":{}}}\n\n`,
      `event: content_block_delta\ndata: {"type":"content_block_delta","index":${index},"delta":{"type":"input_json_delta","partial_json":${JSON.stringify(JSON.stringify(call.input))}}}\n\n`,
      `event: content_block_stop\ndata: {"type":"content_block_stop","index":${index}}\n\n`,
    );
    index += 1;
  }
  parts.push(
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":4}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  );
  return parts.join("");
}

function textStream(text: string): string {
  return [
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_2","usage":{"input_tokens":5}}}\n\n',
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
    `event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":${JSON.stringify(text)}}}\n\n`,
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":2}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ].join("");
}

async function drain(
  generator: AsyncGenerator<unknown, Receipt, void>,
): Promise<Receipt> {
  for (;;) {
    const next = await generator.next();
    if (next.done) return next.value;
  }
}

function sendThemeRun(host: ToolHost, streams: string[]) {
  const bodies: string[] = [];
  let id = 0;
  const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
    const index = bodies.length;
    bodies.push(request.body);
    onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
    onEvent({ type: "head", status: 200, requestId: `req_${index + 1}` });
    onEvent({ type: "chunk", bytes: encoder.encode(streams[index] ?? textStream("Done.")) });
    onEvent({ type: "end" });
  };
  const conversation: Conversation = {
    id: "c1",
    title: "Theme",
    model: { provider: "anthropic", id: "claude-opus-5-5" },
    tools: { files: true },
    memoryOff: true,
    messages: [{ id: "u1", role: "user", text: "Make a theme", createdAt: NOW }],
  };
  const deps: ReplyDeps = {
    now: () => NOW,
    sleep: async () => {},
    newId: () => `id-${++id}`,
    send,
    tools: host,
  };
  return { run: runReply(conversation, deps), bodies };
}

describe("stage 78 fix: create_theme input checking", () => {
  it("accepts harbor.json's colors as pairs, with every separator, and with no warnings", () => {
    for (const format of ["space", "colon", "equals", "lines"] as const) {
      const checked = themeFromToolInput(
        harborInput({
          dark: pairs(HARBOR.dark, format),
          light: pairs(HARBOR.light, format),
        }),
        [],
      );
      expect(checked.ok, format).toBe(true);
      if (!checked.ok) continue;
      expect(checked.theme.name).toBe("Foggy harbor");
      expect(checked.theme.font).toBe("plex");
      expect(checked.theme.dark).toEqual(HARBOR.dark);
      expect(checked.theme.light).toEqual(HARBOR.light);
      expect(checked.warnings).toEqual([]);
      expect(checked.replacing).toBe(false);
    }
  });

  it("rejects a missing or invalid color and names each one, including injected CSS", () => {
    const missing = pairs(HARBOR.dark).replace(
      `, textFaint ${HARBOR.dark.textFaint}`,
      "",
    );
    const checked = themeFromToolInput(
      harborInput({
        dark: missing.replace(
          `line ${HARBOR.dark.line}`,
          `line red; background: url(x)`,
        ),
      }),
      [],
    );
    expect(checked.ok).toBe(false);
    if (checked.ok) return;
    expect(checked.error).toContain("dark.textFaint must be # and six hex digits.");
    expect(checked.error).toContain("dark.line must be # and six hex digits.");
    expect(checked.error).not.toContain("url(");
  });

  it("rejects a repeated key, an unknown font, an empty name and a built-in name", () => {
    const repeated = themeFromToolInput(
      harborInput({
        dark: `${pairs(HARBOR.dark)}, background ${HARBOR.dark.background}`,
      }),
      [],
    );
    expect(repeated.ok).toBe(false);
    if (!repeated.ok) expect(repeated.error).toContain("dark.background is given twice.");

    const font = themeFromToolInput(harborInput({ font: "comic-sans" }), []);
    expect(font.ok).toBe(false);
    if (!font.ok) expect(font.error).toContain("figtree, plex or system");

    const empty = themeFromToolInput(harborInput({ name: " \u0000\t " }), []);
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.error).toContain("name");

    const builtIn = themeFromToolInput(harborInput({ name: "mOsS" }), []);
    expect(builtIn.ok).toBe(false);
    if (!builtIn.ok) expect(builtIn.error).toContain("built-in theme's name");
  });

  it("defaults a missing font to figtree and drops unknown keys and __proto__", () => {
    const input = JSON.parse(
      `{"__proto__":{"polluted":true},"css":"body { background: url(x) }",` +
        `"name":"Foggy harbor",` +
        `"dark":${JSON.stringify(`${pairs(HARBOR.dark)}, css body{} , __proto__ ${hex("000000")}`)},` +
        `"light":${JSON.stringify(`${pairs(HARBOR.light)}, css ${hex("ffffff")}`)}}`,
    ) as Record<string, unknown>;
    const checked = themeFromToolInput(input, []);
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    expect(checked.theme.font).toBe("figtree");
    expect(Object.keys(checked.theme)).toEqual(["id", "name", "font", "dark", "light"]);
    expect("css" in checked.theme).toBe(false);
    expect(JSON.stringify(checked.theme)).not.toContain("url(");
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("refuses pairs under the hard readability floors and lists mode, contrast and target", () => {
    expect(THEME_TEXT_MIN_CONTRAST).toBe(4.5);
    expect(THEME_COLOR_MIN_CONTRAST).toBe(3);
    const lowText = themeFromToolInput(
      harborInput({
        dark: pairs({ ...HARBOR.dark, text: HARBOR.dark.panel }),
      }),
      [],
    );
    expect(lowText.ok).toBe(false);
    if (!lowText.ok) {
      expect(lowText.error).toContain("dark Text: contrast is 1.0; aim for 4.5.");
    }
    const lowOther = themeFromToolInput(
      harborInput({
        dark: pairs({ ...HARBOR.dark, accent: HARBOR.dark.panel }),
      }),
      [],
    );
    expect(lowOther.ok).toBe(false);
    if (!lowOther.ok) {
      expect(lowOther.error).toContain("dark Accent: contrast is 1.0; aim for 3.");
    }
  });

  it("allows warnings between the floors and the targets, and reports the worst one", () => {
    const checked = themeFromToolInput(
      harborInput({
        light: pairs({ ...HARBOR.light, textFaint: hex("777777") }),
      }),
      [],
    );
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    expect(checked.warnings.length).toBeGreaterThan(0);
    expect(checked.warnings[0]).toMatchObject({
      mode: "light",
      label: "Faint text on the window",
      needed: 4.5,
    });
    expect(checked.warnings[0]!.ratio).toBeGreaterThanOrEqual(3);
    expect(themeWarningText(checked.warnings[0]!)).toMatch(
      /^Faint text on the window is hard to read in light\. Contrast is \d\.\d; aim for 4\.5\.$/,
    );
  });

  it("refuses a new theme at 24 own themes but still replaces one by exact name", () => {
    const own = Array.from({ length: THEMES_MAX }, (_, index) => ({
      ...MOSS,
      id: `own-${index}`,
      name: `Mine ${index}`,
    }));
    const blocked = themeFromToolInput(harborInput(), own);
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.error).toBe("You have 24 themes. Delete one to add another.");
    }
    const replaceOwn = own.map((theme, index) =>
      index === 0 ? { ...theme, name: "Foggy harbor" } : theme,
    );
    const replaced = themeFromToolInput(harborInput(), replaceOwn);
    expect(replaced.ok).toBe(true);
    if (replaced.ok) expect(replaced.replacing).toBe(true);
  });
});

describe("stage 78 fix: create_theme as a tool", () => {
  it("sits after save_note, stays with Memory off, and is never sent to helpers", () => {
    const names = TOOL_DEFINITIONS.map((tool) => tool.name);
    expect(names.indexOf("create_theme")).toBe(names.indexOf("save_note") + 1);
    const definition = TOOL_DEFINITIONS.find((tool) => tool.name === "create_theme")!;
    expect(definition.description).toContain("The person sees and approves the theme");
    const schema = definition.input_schema as {
      properties: Record<string, { type: string; enum?: string[] }>;
      required: string[];
    };
    expect(Object.keys(schema.properties)).toEqual(["name", "font", "dark", "light"]);
    expect(schema.properties.font?.enum).toEqual(["figtree", "plex", "system"]);
    expect(schema.required).toEqual(["name", "dark", "light"]);

    const memoryOff = toolsFor(false, { memoryOff: true }).map((tool) => tool.name);
    expect(memoryOff).toContain("create_theme");
    expect(memoryOff).not.toContain("save_note");
    const helper = toolsFor(false, { helper: true }).map((tool) => tool.name);
    expect(helper).not.toContain("create_theme");
  });

  it("labels and step text name the theme", () => {
    const call = {
      id: "call-1",
      name: "create_theme",
      input: { name: "Foggy harbor" },
      result: { content: "status: ok\n---\nSaved and applied theme: Foggy harbor", isError: false },
      state: "done" as const,
    };
    expect(toolLabel("create_theme", call.input)).toBe("Made a theme");
    expect(stepVerb("create_theme")).toBe("make");
    expect(stepName(call)).toBe("Foggy harbor");
    expect(stepState(call)).toBe("Saved");
  });

  it("always asks for approval, even with Allow writes in this chat, and Deny changes nothing", async () => {
    const fake = themeHost({ current: "grapple", own: [], accent: "mint" }, "deny");
    const { run, bodies } = sendThemeRun(fake.host, [
      toolStream([{ id: "toolu_1", name: "create_theme", input: harborInput() }]),
      textStream("Never mind."),
    ]);
    const receipt = await drain(run);
    expect(fake.permissions).toEqual(["create_theme"]);
    expect(fake.saves).toEqual([]);
    expect(fake.state).toEqual({ current: "grapple", own: [], accent: "mint" });
    const first = JSON.parse(bodies[0]!) as {
      system?: string;
      tools: Array<{ name: string }>;
    };
    expect(first.tools.map((tool) => tool.name)).toContain("create_theme");
    expect(first.system ?? "").not.toContain("Foggy harbor");
    expect(
      receipt.steps?.some((step) => step.kind === "tool" && step.name === "create_theme"),
    ).toBe(true);
  });

  it("on Allow adds, selects, saves with the theme accent and returns the theme warning lines", async () => {
    const fake = themeHost({ current: "moss", own: [], accent: "mint" });
    const input = harborInput({
      light: pairs({ ...HARBOR.light, textFaint: hex("777777") }),
    });
    const prepared = await prepareCreateThemeTool(input, fake.host);
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    expect(prepared.replacing).toBe(false);
    const committed = await commitPreparedCreateTheme(prepared, fake.host, "undo-1");
    expect(committed.state).toBe("done");
    const parsed = parseResult(committed.result.content);
    expect(parsed.payload.split("\n")[0]).toBe("Saved and applied theme: Foggy harbor");
    expect(parsed.payload.split("\n").length).toBeGreaterThan(1);
    expect(parsed.payload).toContain("in light");
    expect(fake.state.current).toBe("own-new");
    expect(fake.state.own).toHaveLength(1);
    expect(fake.state.own[0]!.id).toBe("own-new");
    expect(fake.state.accent).toBe("theme");
    expect(fake.saves).toHaveLength(1);
    expect(fake.saves[0]!.accent).toBe("theme");
    expect(fake.saves[0]!.state.current).toBe("own-new");
    expect(fake.undos.has("undo-1")).toBe(true);
  });

  it("replaces a matching own theme and keeps its id, storing the previous one for undo", async () => {
    const old: Theme = { ...MOSS, id: "own-old", name: "Foggy harbor" };
    const fake = themeHost({ current: "grapple", own: [old], accent: "blue" });
    const prepared = await prepareCreateThemeTool(harborInput(), fake.host);
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    expect(prepared.replacing).toBe(true);
    const committed = await commitPreparedCreateTheme(prepared, fake.host, "undo-2");
    expect(committed.state).toBe("done");
    expect(fake.state.own).toHaveLength(1);
    expect(fake.state.own[0]!.id).toBe("own-old");
    expect(fake.state.own[0]!.dark).toEqual(HARBOR.dark);
    expect(fake.state.current).toBe("own-old");
    const payload = parseThemeUndo(fake.undos.get("undo-2")!);
    expect(payload?.previousTheme?.id).toBe("own-old");
    expect(payload?.previousTheme?.dark).toEqual(MOSS.dark);
    expect(payload?.previousCurrent).toBe("grapple");
    expect(payload?.previousAccent).toBe("blue");
  });

  it("records the call, its input and its result, and adds nothing about the theme to the system text", async () => {
    const fake = themeHost({ current: "grapple", own: [], accent: "mint" });
    const { run, bodies } = sendThemeRun(fake.host, [
      toolStream([{ id: "toolu_1", name: "create_theme", input: harborInput() }]),
      textStream("Applied it."),
    ]);
    const receipt = await drain(run);
    const first = JSON.parse(bodies[0]!) as { system?: string; tools: Array<{ name: string }> };
    expect(first.tools.map((tool) => tool.name)).toContain("create_theme");
    expect(first.system ?? "").not.toContain("Foggy harbor");
    const second = JSON.parse(bodies[1]!) as {
      messages: Array<{ role: string; content: unknown }>;
    };
    const assistantBlocks = second.messages[1]?.content as Array<Record<string, unknown>>;
    const toolUse = assistantBlocks.find((block) => block.type === "tool_use");
    expect(toolUse?.name).toBe("create_theme");
    expect(toolUse?.input).toEqual(harborInput());
    const toolResult = (second.messages[2]?.content as Array<Record<string, unknown>>)[0];
    expect(String(toolResult?.content)).toContain("Saved and applied theme: Foggy harbor");
    expect(receipt.calls).toHaveLength(2);
    const step = receipt.steps?.find(
      (item) => item.kind === "tool" && item.name === "create_theme",
    );
    expect(step?.kind === "tool" ? step.path : undefined).toBe("Foggy harbor");
    expect(step?.kind === "tool" ? step.state : undefined).toBe("done");
  });

  it("Undo restores a new theme, a replaced theme, and refuses after an edit", async () => {
    const fake = themeHost({ current: "moss", own: [], accent: "mint" });
    const prepared = await prepareCreateThemeTool(harborInput(), fake.host);
    if (!prepared.ok) throw new Error(parseResult(prepared.result.content).reason);
    await commitPreparedCreateTheme(prepared, fake.host, "undo-new");
    const newPayload = parseThemeUndo(fake.undos.get("undo-new")!)!;
    const newUndo = undoTheme(newPayload, fake.state);
    expect(newUndo.ok).toBe(true);
    if (newUndo.ok) {
      expect(newUndo.state).toEqual({ current: "moss", own: [] });
      expect(newUndo.restoreAccent).toBe("mint");
    }

    const old: Theme = { ...DUSK, id: "own-old", name: "Old harbor" };
    const replaceFake = themeHost({ current: "grapple", own: [old], accent: "blue" });
    const replacePrepared = await prepareCreateThemeTool(
      harborInput({ name: "Old harbor" }),
      replaceFake.host,
    );
    if (!replacePrepared.ok) {
      throw new Error(parseResult(replacePrepared.result.content).reason);
    }
    await commitPreparedCreateTheme(replacePrepared, replaceFake.host, "undo-replace");
    const replacePayload = parseThemeUndo(replaceFake.undos.get("undo-replace")!)!;
    const replaceUndo = undoTheme(replacePayload, replaceFake.state);
    expect(replaceUndo.ok).toBe(true);
    if (replaceUndo.ok) {
      expect(replaceUndo.state.own).toEqual([old]);
      expect(replaceUndo.state.current).toBe("grapple");
      expect(replaceUndo.restoreAccent).toBe("blue");
    }

    const editedState = {
      current: replaceFake.state.current,
      own: replaceFake.state.own.map((theme) => ({
        ...theme,
        name: "Edited harbor",
      })),
    };
    const edited = undoTheme(replacePayload, editedState);
    expect(edited).toEqual({
      ok: false,
      error: "This theme changed after it was made. Undo would lose those changes.",
    });
  });

  it("Undo falls back to Grapple when the earlier theme is gone", () => {
    const payload = {
      kind: "theme" as const,
      themeId: "own-new",
      saved: { ...MOSS, id: "own-new", name: "New" },
      previousTheme: null,
      previousCurrent: "own-gone",
      previousAccent: "mint",
    };
    const outcome = undoTheme(payload, {
      current: "own-new",
      own: [{ ...MOSS, id: "own-new", name: "New" }],
    });
    expect(outcome).toEqual({
      ok: true,
      state: { current: "grapple", own: [] },
      restoreAccent: "mint",
    });
  });

  it("undoTheme leaves another current theme alone when removing the new one", () => {
    const payload = {
      kind: "theme" as const,
      themeId: "own-new",
      saved: { ...MOSS, id: "own-new", name: "New" },
      previousTheme: null,
      previousCurrent: "grapple",
      previousAccent: "mint",
    };
    const outcome = undoTheme(payload, {
      current: "dusk",
      own: [{ ...MOSS, id: "own-new", name: "New" }],
    });
    expect(outcome).toEqual({
      ok: true,
      state: { current: "dusk", own: [] },
      restoreAccent: null,
    });
  });

  it("themeModeWarnings includes both modes worst first", () => {
    const theme: Theme = {
      ...MOSS,
      light: { ...MOSS.light, textFaint: hex("777777") },
    };
    const warnings = themeModeWarnings(theme);
    expect(warnings.length).toBeGreaterThan(0);
    expect(warnings[0]?.mode).toBe("light");
  });
});

describe("stage 78 fix 2: linked style sheets in the HTML preview", () => {
  it("finds and inlines a stylesheet beside the page", () => {
    expect(HTML_PREVIEW_MAX_SHEETS).toBe(20);
    expect(HTML_PREVIEW_SHEET_MAX_BYTES).toBe(512 * 1024);
    const html = `<!doctype html><link rel="stylesheet" href="stealth-theme.css"><h1>Hi</h1>`;
    expect(localStylesheets(html, "Project/index.html")).toEqual([
      { href: "stealth-theme.css", path: "Project/stealth-theme.css" },
    ]);
    const css = "body { color: red; }";
    expect(htmlPreviewDoc(html, { "stealth-theme.css": css })).toBe(
      HTML_PREVIEW_PREFIX + `<!doctype html><style>${css}</style><h1>Hi</h1>`,
    );
  });

  it("reads link tags with any quotes or case, in order, and keeps only relative .css files inside the project", () => {
    const html = [
      `<LINK REL="Preload StyleSheet" HREF='one.css?x=1#top'>`,
      `<link rel=stylesheet href=./sub/two%20files.css>`,
      `<link rel="stylesheet" href="../up.css">`,
      `<link rel="stylesheet" href="notes.txt">`,
      `<link rel="icon" href="icon.css">`,
      `<link rel="stylesheet" href="https://example.com/web.css">`,
      `<link rel="stylesheet" href="//example.com/web.css">`,
      `<link rel="stylesheet" href="/abs.css">`,
      `<link rel="stylesheet" href="..\\win.css">`,
      `<link rel="stylesheet" href="../../outside.css">`,
      `<link rel="stylesheet" href=".grapple/secret.css">`,
      `<!-- <link rel="stylesheet" href="comment.css"> -->`,
      `<script>const x = '<link rel="stylesheet" href="script.css">';</script>`,
    ].join("\n");
    expect(localStylesheets(html, "Project/sub/page.html")).toEqual([
      { href: "one.css?x=1#top", path: "Project/sub/one.css" },
      { href: "./sub/two%20files.css", path: "Project/sub/sub/two files.css" },
      { href: "../up.css", path: "Project/up.css" },
    ]);
  });

  it("never leaves a linked folder", () => {
    expect(
      localStylesheets(
        `<link rel="stylesheet" href="../style.css">`,
        "@My Link/sub/page.html",
      ),
    ).toEqual([{ href: "../style.css", path: "@My Link/style.css" }]);
    expect(
      localStylesheets(
        `<link rel="stylesheet" href="../../style.css">`,
        "@My Link/sub/page.html",
      ),
    ).toEqual([]);
    expect(
      localStylesheets(`<link rel="stylesheet" href="../style.css">`, "@My Link/page.html"),
    ).toEqual([]);
  });

  it("replaces links in place with escaped media and a neutralized closing style tag", () => {
    const html = `<link rel="stylesheet" href="a.css" media='screen and (min-width: 600px)'><p>mid</p><LINK REL="STYLESHEET" HREF="b.css">`;
    const css = "a{color:red}</style><img src=x>";
    expect(
      htmlPreviewDoc(html, {
        "a.css": css,
        "b.css": "b{color:blue}",
        "unused.css": "x{}",
      }),
    ).toBe(
      HTML_PREVIEW_PREFIX +
        `<style media="screen and (min-width: 600px)">a{color:red}<\\/style><img src=x></style><p>mid</p><style>b{color:blue}</style>`,
    );
    expect(
      htmlPreviewDoc(`<link rel="stylesheet" href="a.css" media='a" onclick="x'>`, {
        "a.css": "",
      }),
    ).toBe(HTML_PREVIEW_PREFIX + `<style media="a&quot; onclick=&quot;x"></style>`);
  });

  it("leaves links in comments and scripts alone", () => {
    const html = `<!-- <link rel="stylesheet" href="a.css"> --><script>x='<link rel="stylesheet" href="a.css">'</script><link rel="stylesheet" href="a.css">`;
    expect(htmlPreviewDoc(html, { "a.css": "body{}" })).toBe(
      HTML_PREVIEW_PREFIX +
        `<!-- <link rel="stylesheet" href="a.css"> --><script>x='<link rel="stylesheet" href="a.css">'</script><style>body{}</style>`,
    );
  });

  it("keeps today's document when there are no style sheets", () => {
    const text = "<h1>No links</h1>";
    expect(htmlPreviewDoc(text)).toBe(HTML_PREVIEW_PREFIX + text);
    expect(htmlPreviewDoc(text, {})).toBe(HTML_PREVIEW_PREFIX + text);
    const link = `<link rel="stylesheet" href="a.css">`;
    expect(htmlPreviewDoc(link, { "other.css": "body{}" })).toBe(HTML_PREVIEW_PREFIX + link);
  });
});
