import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ANTHROPIC_MODELS } from "../src/core/config";
import { ANTHROPIC_PRICES } from "../src/core/prices/anthropic";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...walk(full));
    } else {
      out.push(full);
    }
  }
  return out;
}

function read(relPath: string): string {
  return readFileSync(join(root, relPath), "utf8");
}

function json(relPath: string): unknown {
  return JSON.parse(read(relPath));
}

function srcFiles(extensions?: string[]): string[] {
  return walk(join(root, "src")).filter(
    (file) => !extensions || extensions.some((ext) => file.endsWith(ext)),
  );
}

function rel(file: string): string {
  return relative(root, file);
}

describe("dependencies (AGENTS.md rule 7)", () => {
  const allowlist = json("deps-allowlist.json") as {
    npm: { dependencies: string[]; devDependencies: string[] };
    cargo: Record<string, string[]>;
  };

  it("package.json dependencies are all allowlisted, with exact versions", () => {
    const pkg = json("package.json") as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };

    for (const scope of ["dependencies", "devDependencies"] as const) {
      const allowed = allowlist.npm[scope];
      for (const [name, version] of Object.entries(pkg[scope] ?? {})) {
        expect(
          allowed.includes(name),
          `package.json ${scope} lists "${name}", which is not in deps-allowlist.json npm.${scope}`,
        ).toBe(true);
        expect(
          /^(\^|~|\*|>|latest)/.test(version),
          `package.json pins "${name}" to "${version}"; deps-allowlist.json requires an exact version in package.json`,
        ).toBe(false);
        expect(
          /^\d+\.\d+\.\d+/.test(version),
          `package.json pins "${name}" to "${version}", which is not an exact semver version`,
        ).toBe(true);
      }
    }
  });

  it("src/ never imports a package that package.json does not declare", () => {
    const pkg = json("package.json") as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const declared = new Set([
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.devDependencies ?? {}),
    ]);
    const builtin = new Set([
      "react",
      "react-dom",
      "react/jsx-runtime",
      "react-dom/client",
    ]);
    for (const file of srcFiles([".ts", ".tsx"])) {
      const text = readFileSync(file, "utf8");
      for (const match of text.matchAll(
        /\bfrom\s+["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']\s*\)|\bimport\s+["']([^"']+)["']/g,
      )) {
        const spec = match[1] ?? match[2] ?? match[3] ?? "";
        if (
          spec.startsWith(".") ||
          spec.startsWith("/") ||
          spec.startsWith("@/") ||
          spec.startsWith("node:")
        ) {
          continue;
        }
        const parts = spec.split("/");
        const name = spec.startsWith("@") ? `${parts[0]}/${parts[1]}` : parts[0] ?? "";
        if (builtin.has(spec) || name === "react" || name === "react-dom") continue;
        expect(
          declared.has(name),
          `${rel(file)} imports "${spec}", which package.json does not declare (rule 7)`,
        ).toBe(true);
      }
    }
  });

  it("src-tauri/Cargo.toml crates are all allowlisted", () => {
    const text = read("src-tauri/Cargo.toml");
    const sections: Record<string, string[]> = {};
    let current = "";

    for (const rawLine of text.split("\n")) {
      const line = rawLine.trim();
      const header = /^\[([^\]]+)\]$/.exec(line);
      if (header) {
        current = header[1] ?? "";
        sections[current] = sections[current] ?? [];
        continue;
      }
      if (!current) continue;
      // `name = ...` and `name.workspace = true` both declare `name`.
      const crate = /^([A-Za-z0-9_-]+)(?:\.workspace\s*=\s*true\b|\s*=[^=])/.exec(line)?.[1];
      if (crate) sections[current]?.push(crate);
    }

    // Covers `[dependencies]`, `[dependencies.NAME]`, their dev-/build- forms,
    // and any `[target.<anything>.…dependencies]` section.
    function scopeOf(section: string): { scope: string; declared?: string } | null {
      const match =
        /^(?:target\..+\.)?((?:dev-|build-)?dependencies)(?:\.([A-Za-z0-9_-]+))?$/.exec(section);
      if (!match) return null;
      return { scope: match[1] ?? "", declared: match[2] };
    }

    for (const [section, keys] of Object.entries(sections)) {
      const scope = scopeOf(section);
      if (!scope) continue;
      const allowed = allowlist.cargo[scope.scope] ?? [];
      const names = new Set(keys);
      if (scope.declared) names.add(scope.declared);
      for (const name of names) {
        expect(
          allowed.includes(name),
          `src-tauri/Cargo.toml [${section}] lists "${name}", which is not in deps-allowlist.json cargo.${scope.scope}`,
        ).toBe(true);
      }
    }
  });
});

describe("layers (AGENTS.md rule 9)", () => {
  it("src/core is pure TypeScript", () => {
    const banned = ['from "react"', "@tauri-apps/", "document.", "window.", "fetch("];
    for (const file of walk(join(root, "src/core")).filter((path) => /\.tsx?$/.test(path))) {
      const text = readFileSync(file, "utf8");
      for (const needle of banned) {
        expect(
          text.includes(needle),
          `${rel(file)} contains "${needle}"; src/core must stay pure (AGENTS.md rule 9)`,
        ).toBe(false);
      }
    }
  });

  it("src/ui never imports @tauri-apps", () => {
    for (const file of walk(join(root, "src/ui"))) {
      expect(
        readFileSync(file, "utf8").includes("@tauri-apps/"),
        `${rel(file)} imports @tauri-apps/*; only src/ipc may import it (AGENTS.md rule 9)`,
      ).toBe(false);
    }
  });

  it("only src/ipc imports @tauri-apps", () => {
    const ipc = join(root, "src/ipc");
    for (const file of srcFiles([".ts", ".tsx"])) {
      if (file.startsWith(ipc)) continue;
      expect(
        readFileSync(file, "utf8").includes("@tauri-apps/"),
        `${rel(file)} imports @tauri-apps/*; only src/ipc may import it (AGENTS.md rule 9)`,
      ).toBe(false);
    }
  });
});

describe("network (AGENTS.md rule 10)", () => {
  it("no network APIs in src/", () => {
    const banned = ["fetch(", "XMLHttpRequest", "new WebSocket", "EventSource"];
    for (const file of srcFiles()) {
      const text = readFileSync(file, "utf8");
      for (const needle of banned) {
        expect(
          text.includes(needle),
          `${rel(file)} contains "${needle}"; the webview never touches the network (AGENTS.md rule 10)`,
        ).toBe(false);
      }
    }
  });
});

describe("banned code (AGENTS.md rule 8)", () => {
  it("no dynamic code, raw HTML or storage APIs in src/", () => {
    const banned = [
      "eval(",
      "new Function",
      "dangerouslySetInnerHTML",
      ".innerHTML",
      "@tauri-apps/api/tauri",
      "sessionStorage",
      "indexedDB",
    ];
    for (const file of srcFiles()) {
      const text = readFileSync(file, "utf8");
      for (const needle of banned) {
        expect(
          text.includes(needle),
          `${rel(file)} contains "${needle}", which AGENTS.md rule 8 bans`,
        ).toBe(false);
      }
    }
  });
});

describe("tokens (AGENTS.md rule 11)", () => {
  it("no hard-coded colors outside tokens.css", () => {
    const colorPatterns = [
      /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})\b/,
      /rgba?\(/,
      /hsla?\(/,
    ];
    for (const file of srcFiles([".ts", ".tsx", ".css"])) {
      if (file.endsWith("src/ui/styles/tokens.css")) continue;
      if (rel(file) === "src/ui/export/page.css") continue;
      const text = readFileSync(file, "utf8");
      for (const pattern of colorPatterns) {
        expect(
          pattern.test(text),
          `${rel(file)} contains a hard-coded color; colors live only in src/ui/styles/tokens.css (AGENTS.md rule 11)`,
        ).toBe(false);
      }
    }
  });
});

describe("Tauri config (SPEC.md §4)", () => {
  const config = json("src-tauri/tauri.conf.json") as {
    productName?: string;
    identifier?: string;
    app?: {
      security?: { csp?: string | null };
      withGlobalTauri?: boolean;
      windows?: Array<{ dragDropEnabled?: boolean }>;
    };
  };

  it("has the Grapple identity", () => {
    expect(config.identifier, "src-tauri/tauri.conf.json identifier").toBe("com.grappleharness.app");
    expect(config.productName, "src-tauri/tauri.conf.json productName").toBe("Grapple");
  });

  it("sets the SPEC §4 CSP exactly", () => {
    // Copied from docs/SPEC.md §4. Do not loosen it.
    const expected =
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: asset: http://asset.localhost; font-src 'self' data:; connect-src ipc: http://ipc.localhost";
    expect(
      config.app?.security?.csp,
      "src-tauri/tauri.conf.json app.security.csp must equal docs/SPEC.md §4",
    ).toBe(expected);
  });

  it("keeps withGlobalTauri off and has no v1 allowlist", () => {
    expect(
      config.app?.withGlobalTauri ?? false,
      "src-tauri/tauri.conf.json app.withGlobalTauri must be false (AGENTS.md Tauri v2 traps)",
    ).toBe(false);
    expect(
      read("src-tauri/tauri.conf.json").includes('"allowlist"'),
      "src-tauri/tauri.conf.json contains a v1 allowlist; use src-tauri/capabilities (AGENTS.md Tauri v2 traps)",
    ).toBe(false);
  });

  it("turns on Tauri's drag-drop handler on the main window so Finder drops carry real paths", () => {
    const windows = config.app?.windows ?? [];
    expect(windows.length).toBeGreaterThan(0);
    for (const window of windows) {
      expect(
        window.dragDropEnabled,
        "src-tauri/tauri.conf.json main window must set dragDropEnabled: true (stage 71 fix round)",
      ).toBe(true);
    }
  });
});

describe("capabilities (SPEC.md §4)", () => {
  it("grants exactly core:default and start-dragging", () => {
    const dir = join(root, "src-tauri/capabilities");
    const granted = new Set<string>();
    for (const file of walk(dir).filter((f) => f.endsWith(".json"))) {
      const cap = JSON.parse(readFileSync(file, "utf8")) as { permissions?: string[] };
      for (const permission of cap.permissions ?? []) granted.add(permission);
    }
    expect(
      [...granted].sort(),
      `src-tauri/capabilities grants ${[...granted].join(", ") || "nothing"}; SPEC.md §4 and stage 9 allow only core:default and core:window:allow-start-dragging`,
    ).toEqual(["core:default", "core:window:allow-start-dragging"]);
  });
});

describe("Rust hygiene (AGENTS.md Tauri v2 traps)", () => {
  it("no unwrap, expect or unsafe outside tests", () => {
    for (const file of walk(join(root, "src-tauri/src")).filter((f) => f.endsWith(".rs"))) {
      const text = readFileSync(file, "utf8");
      const production = text.split("#[cfg(test)]")[0] ?? "";
      for (const needle of [".unwrap()", ".expect(", "unsafe"]) {
        expect(
          production.includes(needle),
          `${rel(file)} uses "${needle}" in production code; Rust rules ban it`,
        ).toBe(false);
      }
    }
  });
});

describe("no skipped tests (AGENTS.md rule 5)", () => {
  it("nothing is skipped, muted or ignored", () => {
    const banned = [
      "." + "skip(",
      "." + "skipIf(",
      "." + "runIf(",
      "." + "only(",
      "." + "todo(",
      "#[ig" + "nore",
      "#[al" + "low(",
      "#![al" + "low(",
      "eslint-" + "disable",
      "@ts-" + "ignore",
      "@ts-" + "expect-error",
    ];
    const files = [
      ...walk(join(root, "src")),
      ...walk(join(root, "tests")),
      ...walk(join(root, "src-tauri/src")),
    ];
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      for (const needle of banned) {
        expect(
          text.includes(needle),
          `${rel(file)} contains "${needle}", which AGENTS.md rule 5 bans`,
        ).toBe(false);
      }
    }
  });
});

describe("keys (stage 1 rule 11)", () => {
  it("no src file mentions the Anthropic key header", () => {
    // Built by concatenation so this check never flags itself.
    const needle = "x-api" + "-key";
    for (const file of srcFiles()) {
      expect(
        readFileSync(file, "utf8").toLowerCase().includes(needle),
        `${rel(file)} mentions the key header; the key never enters the webview (AGENTS.md rule 9)`,
      ).toBe(false);
    }
  });

  it("fixtures only ever contain the test key placeholder", () => {
    const placeholder = new RegExp("sk-" + "ant-(?!TEST-0000)");
    for (const file of walk(join(root, "tests/fixtures"))) {
      expect(
        placeholder.test(readFileSync(file, "utf8")),
        `${rel(file)} contains a key-like string; fixtures may only use sk-ant-TEST-0000 (AGENTS.md rule 12)`,
      ).toBe(false);
    }
  });
});

describe("core determinism (stage 1 rule 12)", () => {
  it("src/core never reads the clock or makes its own ids", () => {
    const banned = ["crypto.random" + "UUID", "Date." + "now(", "new " + "Date("];
    for (const file of walk(join(root, "src/core")).filter((f) => !f.endsWith(".test.ts"))) {
      const text = readFileSync(file, "utf8");
      for (const needle of banned) {
        expect(
          text.includes(needle),
          `${rel(file)} contains "${needle}"; core takes time and ids as inputs (stage 1 rule 12)`,
        ).toBe(false);
      }
    }
  });
});

describe("secrets stay in one place (stage 2 rule 13)", () => {
  function rustFiles(): string[] {
    return walk(join(root, "src-tauri/src")).filter((f) => f.endsWith(".rs"));
  }

  it("keyring is named only in keys.rs", () => {
    for (const file of rustFiles()) {
      if (rel(file) === "src-tauri/src/keys.rs") continue;
      expect(
        readFileSync(file, "utf8").includes("keyring"),
        `${rel(file)} names keyring; only src-tauri/src/keys.rs may (stage 2 rule 13)`,
      ).toBe(false);
    }
  });

  it("reqwest is named only in send.rs", () => {
    for (const file of rustFiles()) {
      if (rel(file) === "src-tauri/src/send.rs") continue;
      expect(
        readFileSync(file, "utf8").includes("reqwest"),
        `${rel(file)} names reqwest; only src-tauri/src/send.rs may (stage 2 rule 13)`,
      ).toBe(false);
    }
  });

  it("the key header is named only in send.rs", () => {
    const needle = "x-api" + "-key";
    for (const file of rustFiles()) {
      if (rel(file) === "src-tauri/src/send.rs") continue;
      expect(
        readFileSync(file, "utf8").toLowerCase().includes(needle),
        `${rel(file)} names the key header; only src-tauri/src/send.rs may (stage 2 rule 13)`,
      ).toBe(false);
    }
  });
});

describe("allowlisted hosts (stage 2 rule 14, stage 18 rule 49)", () => {
  interface RustAllowed {
    scheme: string;
    host: string;
    port: string | null;
    path: string | null;
  }

  function sendAllowedList(): RustAllowed[] {
    const text = read("src-tauri/src/send.rs");
    const block = /pub const ALLOWED: &\[Allowed\] = &\[([\s\S]*?)\n\];/.exec(text)?.[1];
    expect(block, "src-tauri/src/send.rs needs one ALLOWED list").toBeTruthy();
    return [...(block ?? "").matchAll(/Allowed\s*\{([\s\S]*?)\}/g)].map((match) => {
      const body = match[1] ?? "";
      const field = (name: string) =>
        new RegExp(`${name}:\\s*(?:"([^"]+)"|Some\\((\\d+)\\)|Some\\("([^"]+)"\\)|None)`).exec(body);
      const read = (name: string): string | null => {
        const found = field(name);
        return found ? (found[1] ?? found[2] ?? found[3] ?? null) : null;
      };
      return {
        scheme: read("scheme") ?? "",
        host: read("host") ?? "",
        port: read("port"),
        path: read("path"),
      };
    });
  }

  it("holds exactly the six expected endpoints, each with its one path", () => {
    expect(sendAllowedList()).toEqual([
      {
        scheme: "https",
        host: "api.anthropic.com",
        port: null,
        path: "/v1/messages",
      },
      {
        scheme: "https",
        host: "api.openai.com",
        port: null,
        path: "/v1/responses",
      },
      {
        scheme: "https",
        host: "api.deepseek.com",
        port: null,
        path: "/chat/completions",
      },
      {
        scheme: "https",
        host: "openrouter.ai",
        port: null,
        path: "/api/v1/chat/completions",
      },
      {
        scheme: "http",
        host: "127.0.0.1",
        port: "11434",
        path: "/api/chat",
      },
      {
        scheme: "https",
        host: "ollama.com",
        port: null,
        path: "/api/chat",
      },
    ]);
  });

  it("has exactly one http entry, and it is 127.0.0.1:11434", () => {
    const entries = sendAllowedList().filter((entry) => entry.scheme === "http");
    expect(entries).toEqual([
      { scheme: "http", host: "127.0.0.1", port: "11434", path: "/api/chat" },
    ]);
  });

  it("defines ALLOWED exactly once", () => {
    let definitions = 0;
    for (const file of walk(join(root, "src-tauri/src")).filter((f) => f.endsWith(".rs"))) {
      const source = readFileSync(file, "utf8");
      definitions += (source.match(/\b(?:const|static)\s+ALLOWED\b/g) ?? []).length;
    }
    expect(definitions, "the send allowed list must be defined exactly once (stage 2 rule 14)").toBe(1);
  });
});

describe("no key getter (stage 2 rule 15)", () => {
  const commandPattern = /#\[tauri::command\][\s\S]{0,200}?\bfn\s+([A-Za-z0-9_]+)/g;

  it("no command name offers to read a key", () => {
    for (const file of walk(join(root, "src-tauri/src")).filter((f) => f.endsWith(".rs"))) {
      const text = readFileSync(file, "utf8");
      for (const match of text.matchAll(commandPattern)) {
        const name = match[1] ?? "";
        expect(
          /get_key|read_key|load_key/.test(name),
          `${rel(file)} command "${name}" looks like a key getter, which must not exist (stage 2 rule 15)`,
        ).toBe(false);
      }
    }
  });

  it("no command in keys.rs returns a String", () => {
    const text = read("src-tauri/src/keys.rs");
    for (const match of text.matchAll(commandPattern)) {
      const start = match.index ?? 0;
      const signature = (text.slice(start, start + 300).split("{")[0] ?? "");
      expect(
        /->\s*(?:Result<\s*)?String/.test(signature),
        `a command in src-tauri/src/keys.rs returns a String, which could leak a key (stage 2 rule 15)`,
      ).toBe(false);
    }
  });
});

describe("no debug prints of secrets (stage 2 rule 16)", () => {
  it("no dbg! and prints only in lib.rs", () => {
    for (const file of walk(join(root, "src-tauri/src")).filter((f) => f.endsWith(".rs"))) {
      const text = readFileSync(file, "utf8");
      expect(text.includes("dbg!"), `${rel(file)} uses dbg! (stage 2 rule 16)`).toBe(false);
      if (rel(file) !== "src-tauri/src/lib.rs") {
        expect(
          text.includes("println!") || text.includes("eprintln!"),
          `${rel(file)} prints to the console; only lib.rs may (stage 2 rule 16)`,
        ).toBe(false);
      }
    }
  });
});

describe("redirects are off (stage 2 rule 17)", () => {
  it("send.rs disables redirects", () => {
    expect(
      read("src-tauri/src/send.rs").includes("redirect::Policy::none()"),
      "src-tauri/src/send.rs must disable redirects; the key never follows a Location header (stage 2 rule 17)",
    ).toBe(true);
  });
});

describe("no console (stage 3 rule 18)", () => {
  it("no non-test file in src/ touches the console", () => {
    for (const file of srcFiles().filter((f) => !/\.test\.tsx?$/.test(f))) {
      expect(
        readFileSync(file, "utf8").includes("console."),
        `${rel(file)} contains console.; logs are where keys leak (stage 3 rule 18)`,
      ).toBe(false);
    }
  });
});

describe("the key input lives in Settings (stage 3 rule 19)", () => {
  it("only Settings.tsx and Setup.tsx import saveKey", () => {
    const ui = join(root, "src/ui");
    const allowed = new Set(["src/ui/Settings.tsx", "src/ui/Setup.tsx"]);
    for (const file of walk(ui).filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))) {
      if (allowed.has(rel(file))) continue;
      expect(
        readFileSync(file, "utf8").includes("saveKey"),
        `${rel(file)} names saveKey; only src/ui/Settings.tsx and src/ui/Setup.tsx may import it (stage 3 rule 19, stage 38)`,
      ).toBe(false);
    }
  });

  it("type=password appears only in Settings.tsx and Setup.tsx", () => {
    const needle = 'type="password"';
    const allowed = new Set([
      "src/ui/Settings.tsx",
      "src/ui/Setup.tsx",
      "src/ui/settings/McpPage.tsx",
    ]);
    for (const file of srcFiles([".ts", ".tsx"]).filter((f) => !/\.test\.tsx?$/.test(f))) {
      if (allowed.has(rel(file))) continue;
      if (!file.startsWith(join(root, "src/ui"))) continue;
      expect(
        readFileSync(file, "utf8").includes(needle),
        `${rel(file)} contains ${needle}; only src/ui/Settings.tsx and src/ui/Setup.tsx may (stage 3 rule 19, stage 38)`,
      ).toBe(false);
    }
  });
});

describe("processes (stage 86)", () => {
  it("Command::new appears only in mcp.rs, library.rs and live_page.rs", () => {
    const allowed = new Set([
      "src-tauri/src/mcp.rs",
      "src-tauri/src/library.rs",
      "src-tauri/src/live_page.rs",
    ]);
    for (const file of walk(join(root, "src-tauri/src")).filter((name) => name.endsWith(".rs"))) {
      if (allowed.has(rel(file))) continue;
      expect(
        readFileSync(file, "utf8").includes("Command::new"),
        `${rel(file)} contains Command::new; only mcp.rs, library.rs and live_page.rs may start programs (stage 86, stage 88)`,
      ).toBe(false);
    }
  });
});

describe("text, not HTML (stage 3 rule 20)", () => {
  it("no src/ui file writes raw HTML", () => {
    const banned = ["innerHTML", "outerHTML", "insertAdjacentHTML", "document.write"];
    for (const file of walk(join(root, "src/ui"))) {
      const text = readFileSync(file, "utf8");
      for (const needle of banned) {
        expect(
          text.includes(needle),
          `${rel(file)} contains "${needle}"; model output is text, never HTML (stage 3 rule 20)`,
        ).toBe(false);
      }
    }
  });
});

describe("one price file (stage 4 rule 21)", () => {
  it("only the price file and cost.ts hold rates", () => {
    // Built by concatenation so this check never flags itself.
    const needle = "microUsd" + "PerMTok";
    const allowed = new Set(["src/core/prices/anthropic.ts", "src/core/cost.ts"]);
    for (const file of srcFiles([".ts", ".tsx"]).filter((path) => !/\.test\.tsx?$/.test(path))) {
      if (allowed.has(rel(file))) continue;
      expect(
        readFileSync(file, "utf8").includes(needle),
        `${rel(file)} holds a price; only src/core/prices/anthropic.ts and src/core/cost.ts may (stage 4 rule 21)`,
      ).toBe(false);
    }
  });

  it("has a price for every configured model and nothing else", () => {
    const ids = ANTHROPIC_MODELS.map((model) => model.id).sort();
    expect(
      Object.keys(ANTHROPIC_PRICES.models).sort(),
      "src/core/prices/anthropic.ts must hold exactly one entry per ANTHROPIC_MODELS id (stage 4 rule 21)",
    ).toEqual(ids);
  });
});

describe("no execCommand (stage 4 rule 22)", () => {
  it("no file in src/ uses it", () => {
    const needle = "exec" + "Command";
    for (const file of srcFiles()) {
      expect(
        readFileSync(file, "utf8").includes(needle),
        `${rel(file)} contains ${needle}; copy uses navigator.clipboard (stage 4 rule 22)`,
      ).toBe(false);
    }
  });
});

describe("gitignore (stage 0 build step 9)", () => {
  it("ignores build output and secrets", () => {
    const lines = read(".gitignore")
      .split("\n")
      .map((line) => line.trim());
    for (const required of [
      "node_modules/",
      "dist/",
      "src-tauri/target/",
      "src-tauri/gen/schemas/",
      ".env",
    ]) {
      expect(lines.includes(required), `.gitignore is missing "${required}"`).toBe(true);
    }
  });
});

describe("theme parity (stage 5 rule 23, stage 14 palettes)", () => {
  it("defines the same colour tokens in the light and dark palettes", () => {
    const css = read("src/ui/styles/tokens.css");
    const root = /(?:^|\n)\s*:root\s*\{([\s\S]*?)\n\}/.exec(css)?.[1];
    expect(root, "tokens.css needs a :root block with both palettes").toBeTruthy();

    function palette(prefix: string): string[] {
      const names: string[] = [];
      for (const match of (root ?? "").matchAll(/--theme-(light|dark)-([\w-]+)\s*:\s*([^;]+);/g)) {
        if (match[1] !== prefix) continue;
        names.push(match[2] ?? "");
      }
      return names.sort();
    }

    const light = palette("light");
    const dark = palette("dark");
    expect(
      light.length,
      "src/ui/styles/tokens.css defines no colour tokens in the light palette (stage 5 rule 23)",
    ).toBeGreaterThan(0);
    expect(
      dark,
      "the light and dark palettes must define the same colour tokens (stage 5 rule 23)",
    ).toEqual(light);

    expect(
      css.includes(':root[data-theme="light"]') && css.includes(':root[data-theme="dark"]'),
      "tokens.css needs :root[data-theme=light] and :root[data-theme=dark] blocks that beat the media query (stage 14)",
    ).toBe(true);
  });
});

describe("box colour tokens (stage 12 review)", () => {
  it("defines a fill and a line for every box colour in both themes", () => {
    const css = read("src/ui/styles/tokens.css");

    for (const colour of ["gray", "blue", "green", "amber", "red", "violet"]) {
      for (const part of ["fill", "line"]) {
        for (const theme of ["light", "dark"]) {
          const token = `--theme-${theme}-box-${colour}-${part}:`;
          expect(css.includes(token), `tokens.css ${theme} palette is missing ${token}`).toBe(true);
        }
      }
    }
  });
});

describe("no font host (stage 5 rule 24)", () => {
  it("never loads a font over the network", () => {
    const files = [...srcFiles(), join(root, "index.html")];
    const banned = ["fonts.googleapis", "fonts.gstatic", "@import url(http"];
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      for (const needle of banned) {
        expect(
          text.includes(needle),
          `${rel(file)} contains "${needle}"; fonts are bundled, never fetched (stage 5 rule 24)`,
        ).toBe(false);
      }
    }
  });
});

describe("reduced motion (stage 5 rule 25)", () => {
  it("every stylesheet with keyframes has a prefers-reduced-motion rule", () => {
    const styles = walk(join(root, "src/ui/styles")).filter((file) => file.endsWith(".css"));
    for (const file of styles) {
      const text = readFileSync(file, "utf8");
      if (!text.includes("@keyframes")) continue;
      expect(
        text.includes("prefers-reduced-motion"),
        `${rel(file)} has @keyframes but no prefers-reduced-motion block (stage 5 rule 25)`,
      ).toBe(true);
    }
  });
});

describe("one door to the disk (stage 6 rule 26)", () => {
  function rustFiles(): string[] {
    return walk(join(root, "src-tauri/src")).filter((file) => file.endsWith(".rs"));
  }

  it("std::fs and File:: appear only in library.rs outside tests", () => {
    for (const file of rustFiles()) {
      if (rel(file) === "src-tauri/src/library.rs") continue;
      const production = readFileSync(file, "utf8").split("#[cfg(test)]")[0] ?? "";
      for (const needle of ["std::fs", "File::"]) {
        expect(
          production.includes(needle),
          `${rel(file)} uses "${needle}"; only src-tauri/src/library.rs may touch the disk (stage 6 rule 26)`,
        ).toBe(false);
      }
    }
    expect(
      read("src-tauri/src/library.rs").includes("std::fs::"),
      "src-tauri/src/library.rs is the one door to the disk but uses no std::fs",
    ).toBe(true);
  });

  it("only src/ipc/library.ts names the library commands", () => {
    const needle = "library_";
    for (const file of srcFiles([".ts", ".tsx"])) {
      if (rel(file) === "src/ipc/library.ts") continue;
      expect(
        readFileSync(file, "utf8").includes(needle),
        `${rel(file)} names a library command; only src/ipc/library.ts may (stage 6 rule 26)`,
      ).toBe(false);
    }
  });
});

describe("every path command is checked (stage 6 rule 27)", () => {
  it("each library command that takes a path calls safe_path", () => {
    const production = read("src-tauri/src/library.rs").split("#[cfg(test)]")[0] ?? "";
    const commands = production.split("#[tauri::command]").slice(1);
    expect(commands.length, "no library commands found").toBeGreaterThanOrEqual(6);

    let pathCommands = 0;
    for (const command of commands) {
      const signature = command.split("{")[0] ?? "";
      const name = /fn\s+([A-Za-z0-9_]+)/.exec(signature)?.[1] ?? "(unnamed)";
      if (!/\b(path|dir|from|to)\s*:/.test(signature)) continue;
      pathCommands += 1;
      expect(
        command.includes("safe_path("),
        `${name} takes a path but never calls safe_path (stage 6 rule 27)`,
      ).toBe(true);
    }
    expect(
      pathCommands,
      "no path-taking library command found, so this rule checks nothing (stage 6 rule 27)",
    ).toBeGreaterThanOrEqual(6);
  });
});

describe("no keys in the golden chat (stage 6 rule 28)", () => {
  const file = "tests/fixtures/chat-v1.grapple.json";

  interface GoldenChat {
    grapple: number;
    messages: Array<{ role: string }>;
    receipts: Record<
      string,
      { provider: string; request: { headers: Record<string, string> } }
    >;
  }

  it("is version 1 with a demo reply and a Claude reply", () => {
    const chat = json(file) as GoldenChat;
    expect(chat.grapple).toBe(1);
    const providers = Object.values(chat.receipts).map((receipt) => receipt.provider);
    expect(providers).toContain("demo");
    expect(providers).toContain("anthropic");
    expect(chat.messages.length).toBeGreaterThan(1);
  });

  it("holds only redacted key headers and no key text", () => {
    const text = read(file);
    const chat = JSON.parse(text) as GoldenChat;
    const header = "x-api" + "-key";
    for (const receipt of Object.values(chat.receipts)) {
      for (const [name, value] of Object.entries(receipt.request.headers)) {
        if (name.toLowerCase() !== header) continue;
        expect(
          /^\[redacted(?: ….{4})?\]$/.test(value),
          `${file} holds an unredacted key header value (stage 6 rule 28)`,
        ).toBe(true);
      }
    }
    expect(
      text.includes("sk-" + "ant-"),
      `${file} holds key-like text; a key must never reach the disk (stage 6 rule 28)`,
    ).toBe(false);
  });
});

describe("one hook (stage 7 rule 29)", () => {
  it("no file in src/ references the brand kit", () => {
    for (const file of srcFiles()) {
      expect(
        readFileSync(file, "utf8").includes("brand-kit-v5"),
        `${rel(file)} references brand-kit-v5; the kit is now only the app icon's source (stage 7 rule 29)`,
      ).toBe(false);
    }
  });
});

describe("whole-pixel art (stage 7 rule 30)", () => {  it("reads whole-number scales for every scene", () => {
    const scene = read("src/ui/brand/scene.ts");
    const block = /SCENE_SCALE[^=]*=\s*\{([\s\S]*?)\};/.exec(scene)?.[1];
    expect(block, "src/ui/brand/scene.ts needs a SCENE_SCALE constant").toBeTruthy();

    const scales = [...(block ?? "").matchAll(/(\w+):\s*([\d.]+)/g)].map(
      (match) => [match[1] ?? "", Number(match[2])] as const,
    );
    expect(scales.length).toBeGreaterThan(0);
    for (const [name, scale] of scales) {
      expect(
        Number.isInteger(scale) && scale >= 1,
        `${name} draws the hook at ${scale}x; the art only scales by whole multiples (stage 7 rule 30)`,
      ).toBe(true);
    }
  });

  it("draws each scene at its viewBox width times that scale", () => {
    const scene = read("src/ui/brand/ScenePlayer.tsx");
    expect(
      scene.includes("width={viewBox[0] * scale}"),
      "src/ui/brand/ScenePlayer.tsx must size the svg as viewBox width times a whole scale (stage 7 rule 30)",
    ).toBe(true);
    expect(
      scene.includes("height={viewBox[1] * scale}"),
      "src/ui/brand/ScenePlayer.tsx must size the svg as viewBox height times that scale (stage 7 rule 30)",
    ).toBe(true);
  });

  it("keeps the logo mark on its 16px grid", () => {
    const logo = read("src/ui/Logo.tsx");
    expect(
      logo.includes('viewBox="0 0 16 16"'),
      "src/ui/Logo.tsx must draw the 16px hook grid (stage 7 rule 30)",
    ).toBe(true);
    expect(
      logo.includes("16 *"),
      "src/ui/Logo.tsx must round its size up to a whole multiple of 16 (stage 7 rule 30)",
    ).toBe(true);
  });
});

describe("one layout door (stage 8 rule 31)", () => {
  it("names the layout and untrash commands only in src/ipc/library.ts", () => {
    const allowed = "src/ipc/library.ts";
    for (const file of srcFiles([".ts", ".tsx"])) {
      if (rel(file) === allowed) continue;
      const text = readFileSync(file, "utf8");
      for (const name of ["library_layout_read", "library_layout_write", "library_untrash"]) {
        expect(
          text.includes(name),
          `${rel(file)} names ${name}; only src/ipc/library.ts may (stage 8 rule 31)`,
        ).toBe(false);
      }
    }
  });

  it("builds the layout path only in library.rs", () => {
    for (const file of walk(join(root, "src-tauri/src")).filter((f) => f.endsWith(".rs"))) {
      if (rel(file) === "src-tauri/src/library.rs") continue;
      const text = readFileSync(file, "utf8");
      for (const needle of ["layout.json", "LAYOUT_DIR", "LAYOUT_FILE"]) {
        expect(
          text.includes(needle),
          `${rel(file)} builds "${needle}"; only src-tauri/src/library.rs may (stage 8 rule 31)`,
        ).toBe(false);
      }
    }
    expect(
      read("src-tauri/src/library.rs").includes("LAYOUT_FILE"),
      "src-tauri/src/library.rs must be the one place that builds the layout path (stage 8 rule 31)",
    ).toBe(true);
  });
});

describe("one Markdown renderer (stage 9 rule 33)", () => {
  it("imports react-markdown and remark-gfm only in src/ui/Markdown.tsx and the export page", () => {
    const allowed = "src/ui/Markdown.tsx";
    const exportPage = "src/ui/export/page.tsx";
    for (const file of srcFiles([".ts", ".tsx"]).filter((path) => !/\.test\.tsx?$/.test(path))) {
      if (rel(file) === allowed || rel(file) === exportPage) continue;
      const text = readFileSync(file, "utf8");
      for (const name of ["react-markdown", "remark-gfm"]) {
        expect(
          text.includes(name),
          `${rel(file)} imports ${name}; only ${allowed} and ${exportPage} may (stage 9 rule 33, stage 91)`,
        ).toBe(false);
      }
    }
    expect(
      read(allowed).includes("react-markdown") && read(allowed).includes("remark-gfm"),
      `${allowed} must be the one Markdown renderer (stage 9 rule 33)`,
    ).toBe(true);
  });

  it("never lets raw HTML through", () => {
    for (const file of srcFiles()) {
      const text = readFileSync(file, "utf8");
      for (const needle of ["rehype-raw", "dangerouslySetInnerHTML"]) {
        expect(
          text.includes(needle),
          `${rel(file)} contains "${needle}"; a reply is never raw HTML (stage 9 rule 33)`,
        ).toBe(false);
      }
    }
  });
});

describe("pointer drag only (stage 9 rule 34)", () => {
  it("no file in src/ uses the HTML5 drag events", () => {
    for (const file of srcFiles()) {
      const text = readFileSync(file, "utf8");
      for (const needle of ["draggable", "onDragStart", "dataTransfer"]) {
        expect(
          text.includes(needle),
          `${rel(file)} contains "${needle}"; dragging uses pointer events (stage 9 rule 34)`,
        ).toBe(false);
      }
    }
  });
});

describe("prototype CSS is copied verbatim (stage 11 rule 37)", () => {
  it("folds the template rules into readout.css", () => {
    const readout = readFileSync(join(root, "src/ui/styles/readout.css"), "utf8");
    expect(readout).toContain(".t-window { height: 100vh; min-height: 600px; display: flex; flex-direction: column; overflow: hidden; }");
    expect(readout).toContain(".t-composer textarea:focus-visible { outline: none; box-shadow: none; border-radius: 0; background: transparent; }");
  });

  it("keeps readout.css byte-identical to the prototype (stage 23 rule 37)", () => {
    expect(
      readFileSync(join(root, "src/ui/styles/readout.css"), "utf8"),
      "src/ui/styles/readout.css must be byte-identical to docs/prototypes/readout/readout.css (stage 23 rule 37)",
    ).toBe(readFileSync(join(root, "docs/prototypes/readout/readout.css"), "utf8"));
  });

  it("folds the deco rules into readout.css (stage 15 rule 37)", () => {
    const readout = readFileSync(join(root, "src/ui/styles/readout.css"), "utf8");
    expect(readout).toContain(".t-mat { position: relative; display: flex; align-items: center; gap: 28px; padding: 18px 28px 18px 18px; margin-bottom: 6px; border-radius: var(--radius-md); background: var(--surface); border: 1px solid var(--border); }");
    expect(readout).toContain(".t-key-art { flex: none; display: grid; place-items: center; padding: 10px 12px; line-height: 0; border-right: 1px solid var(--border); background-color: var(--bg); background-image: radial-gradient(var(--dot) 1px, transparent 1px); background-size: 12px 12px; background-position: 6px 6px; }");
  });

  it("folds the provider rules into readout.css (stage 17 rule 37)", () => {
    const readout = readFileSync(join(root, "src/ui/styles/readout.css"), "utf8");
    expect(readout).toContain(".t-picker-opt { display: flex; align-items: center; gap: 9px; height: 30px; padding: 0 8px; border-radius: 6px; font-size: 13px; color: var(--text); cursor: default; }");
    expect(readout).toContain(".t-signin-wait::before { content: \"\"; width: 6px; height: 6px; border-radius: 50%; background: var(--accent); animation: t-pulse 1.2s ease-in-out infinite; }");
  });
});

describe("no native model select (stage 11 rule 38)", () => {
  it("has no <select in src/ui outside tests", () => {
    for (const file of walk(join(root, "src/ui")).filter((f) => !/\.test\.tsx?$/.test(f))) {
      expect(
        readFileSync(file, "utf8").includes("<select"),
        `${rel(file)} contains <select; the model button replaced it (stage 11 rule 38)`,
      ).toBe(false);
    }
  });
});

describe("one door from the New tab page (stage 10 rule 35, stage 23)", () => {
  const text = read("src/ui/NewTabPage.tsx");

  it("opens chats and starts them only through openChatPath and newChatIn", () => {
    expect(
      text.includes("onOpenProject("),
      "src/ui/NewTabPage.tsx opens a tab itself; it must go through src/ui/files/open-chat.ts (stage 23 rule 35)",
    ).toBe(false);
    expect(
      text.includes("openChatPath(") && text.includes("newChatIn("),
      "src/ui/NewTabPage.tsx must open chats with openChatPath and start chats with newChatIn (stage 23 rule 35)",
    ).toBe(true);
  });

  it("calls no library command except library_list", () => {
    const otherCommands = [
      "libraryRoot",
      "libraryRead",
      "libraryWrite",
      "libraryCreateFolder",
      "libraryRename",
      "libraryTrash",
      "libraryUntrash",
      "libraryLayoutRead",
      "libraryLayoutWrite",
    ];
    for (const name of otherCommands) {
      expect(
        text.includes(`${name}(`),
        `src/ui/NewTabPage.tsx calls ${name}; it may only list the library (stage 10 rule 35)`,
      ).toBe(false);
    }
    expect(
      text.includes("libraryList("),
      "src/ui/NewTabPage.tsx needs libraryList to show what the library holds (stage 10 rule 35)",
    ).toBe(true);
  });
});

describe("one pair of canvas conversions (stage 12 rule 36)", () => {
  it("src/core/canvas.ts is pure: no DOM, no React", () => {
    const text = read("src/core/canvas.ts");
    for (const needle of ['from "react"', "@tauri-apps/", "document.", "window.", "fetch("]) {
      expect(
        text.includes(needle),
        `src/core/canvas.ts contains "${needle}"; the canvas model is pure (stage 12 rule 36)`,
      ).toBe(false);
    }
  });

  it("only toCanvas and toScreen scale the UI by zoom", () => {
    const watched = walk(join(root, "src/ui/files")).filter(
      (file) => /\.[jt]sx?$/.test(file) && !/\.test\.[jt]sx?$/.test(file),
    );
    watched.push(join(root, "src/ui/home/Home.tsx"));
    watched.push(...walk(join(root, "src/ui/home")).filter((file) => /\.tsx$/.test(file)));
    for (const file of watched) {
      const text = readFileSync(file, "utf8");
      expect(
        /[*/]\s*zoom\b|\bzoom\s*[*/]/.test(text),
        `${rel(file)} does its own zoom arithmetic; screen and canvas units only meet in toCanvas/toScreen (stage 12 rule 36)`,
      ).toBe(false);
    }
    const canvas = read("src/core/canvas.ts");
    expect(
      canvas.includes("export function toCanvas") && canvas.includes("export function toScreen"),
      "src/core/canvas.ts must export toCanvas and toScreen (stage 12 rule 36)",
    ).toBe(true);
  });
});

/** The body span of the innermost function containing `index`, or null. */
function enclosingFunction(
  text: string,
  index: number,
): { name: string; start: number; body: string } | null {
  const pattern = /\bfn\s+([A-Za-z0-9_]+)\s*[^{]*\{/g;
  let best: { name: string; start: number; body: string } | null = null;
  for (const match of text.matchAll(pattern)) {
    const open = (match.index ?? 0) + match[0].length - 1;
    if (open > index) break;
    let depth = 0;
    let end = -1;
    for (let at = open; at < text.length; at += 1) {
      if (text[at] === "{") depth += 1;
      else if (text[at] === "}") {
        depth -= 1;
        if (depth === 0) {
          end = at;
          break;
        }
      }
    }
    if (end > index) {
      best = { name: match[1] ?? "", start: match.index ?? 0, body: text.slice(open, end + 1) };
    }
  }
  return best;
}

describe("trash deletions stay inside the trash (stage 13 rule 39, stage 35 fix, stage 37)", () => {
  it("every remove_ call sits in a trash_ or whisper_ function that checks its folder", () => {
    const production = read("src-tauri/src/library.rs").split("#[cfg(test)]")[0] ?? "";
    const calls = [
      ...production.matchAll(/\bremove_(?:file|dir_all)\s*(?:::<[^>]*>)?\s*\(/g),
    ];
    expect(
      calls.length,
      "src-tauri/src/library.rs has no remove_file or remove_dir_all call to check (stage 13 rule 39)",
    ).toBeGreaterThan(0);

    for (const call of calls) {
      const fn = enclosingFunction(production, call.index ?? 0);
      const name = fn?.name ?? "(top level)";
      const whisper = name.startsWith("whisper_");
      expect(
        name.startsWith("trash_") || whisper,
        `library.rs removes a path in "${name}"; deletion belongs in a trash_ or whisper_ function only (stage 13 rule 39)`,
      ).toBe(true);
      const checksDir = whisper
        ? fn?.body.includes("inside_whisper(") === true
        : fn?.body.includes("inside_trash(") === true || fn?.body.includes("inside_undo(") === true;
      expect(
        checksDir,
        `library.rs "${name}" removes a path without checking its folder (stage 13 rule 39)`,
      ).toBe(true);
    }
  });
});

/** True when `index` sits inside the `{...}` expression of an `onConfirm={...}` prop. */
function insideOnConfirm(text: string, index: number): boolean {
  let start = text.lastIndexOf("onConfirm={", index);
  while (start !== -1) {
    const open = start + "onConfirm=".length;
    let depth = 0;
    let end = -1;
    for (let at = open; at < text.length; at += 1) {
      if (text[at] === "{") depth += 1;
      else if (text[at] === "}") {
        depth -= 1;
        if (depth === 0) {
          end = at;
          break;
        }
      }
    }
    if (end > index) return true;
    start = text.lastIndexOf("onConfirm={", start - 1);
  }
  return false;
}

describe("forever deletes need confirmation (stage 13 rule 40)", () => {
  it("only Home calls the forever-delete wrappers, and only inside onConfirm", () => {
    const ui = walk(join(root, "src/ui")).filter(
      (file) => /\.[jt]sx?$/.test(file) && !/\.test\.[jt]sx?$/.test(file),
    );
    const callers = ui.filter((file) => {
      const text = readFileSync(file, "utf8");
      return text.includes("libraryTrashDelete(") || text.includes("libraryTrashEmpty(");
    });
    expect(
      callers.map(rel).sort(),
      "src/ui must call libraryTrashDelete and libraryTrashEmpty only from src/ui/home/Home.tsx (stage 13 rule 40)",
    ).toEqual(["src/ui/home/Home.tsx"]);

    const text = read("src/ui/home/Home.tsx");
    for (const name of ["libraryTrashDelete", "libraryTrashEmpty"]) {
      const pattern = new RegExp(`\\b${name}\\s*\\(`, "g");
      const calls = [...text.matchAll(pattern)];
      expect(
        calls.length,
        `src/ui/home/Home.tsx never calls ${name} (stage 13 rule 40)`,
      ).toBeGreaterThan(0);
      for (const call of calls) {
        expect(
          insideOnConfirm(text, call.index ?? 0),
          `${name} is called outside an onConfirm={…} block; a forever delete needs the dialog (stage 13 rule 40)`,
        ).toBe(true);
      }
    }
  });
});

describe("one door to this machine's settings (stage 14)", () => {
  it("names localStorage only in src/ui/prefs.ts, and only in guide text in src/core/tools/guide.ts", () => {
    for (const file of srcFiles([".ts", ".tsx"]).filter((path) => !/\.test\.tsx?$/.test(path))) {
      if (rel(file) === "src/ui/prefs.ts") continue;
      if (rel(file) === "src/core/tools/guide.ts") continue;
      expect(
        readFileSync(file, "utf8").includes("localStorage"),
        `${rel(file)} reads localStorage; the webview's own settings go through src/ui/prefs.ts (stage 14)`,
      ).toBe(false);
    }
    const guide = read("src/core/tools/guide.ts");
    expect(guide.includes("localStorage"), "guide.ts names localStorage in its page guide").toBe(true);
    expect(
      guide.includes("localStorage.") || guide.includes("localStorage["),
      "guide.ts only names localStorage in prose; it never calls it (stage 89)",
    ).toBe(false);
    expect(
      read("src/ui/prefs.ts").includes("localStorage"),
      "src/ui/prefs.ts must be the one module that reads and writes localStorage (stage 14)",
    ).toBe(true);
  });
});

describe("port the art, don't link it (stage 14 rule 41)", () => {
  it("nothing in src/ imports or reads assets/", () => {
    for (const file of srcFiles().filter((path) => !/\.test\.tsx?$/.test(path))) {
      const text = readFileSync(file, "utf8");
      const importPattern = /\b(?:from|import)\s*\(?\s*["'][^"']*assets\//;
      const readPattern = /readFileSync\s*\(\s*[^)]*assets\//;
      expect(
        importPattern.test(text) || readPattern.test(text),
        rel(file) +
          " imports or reads from assets/; the art is ported into src/ (stage 14 rule 41)",
      ).toBe(false);
    }
  });
});

describe("the ported sprites match the pack (stage 14 rule 42)", () => {
  it("every sprite id in src/core/pixels/sprites.ts has identical rows in the pack", async () => {
    const { SPRITES, WORDMARK_GLYPHS } = await import("../src/core/pixels/sprites");
    const pack = read("assets/pixel-pack/grapple-pixels.ts");

    function packRows(id: string): string[] {
      const start = pack.indexOf(`id: "${id}"`);
      expect(start, `assets/pixel-pack/grapple-pixels.ts has no ${id}`).toBeGreaterThanOrEqual(0);
      const rowsStart = pack.indexOf("rows: [", start);
      const rowsEnd = pack.indexOf("],", rowsStart);
      const body = pack.slice(rowsStart + "rows: [".length, rowsEnd);
      return [...body.matchAll(/"([^"]*)"/g)].map((match) => match[1] ?? "");
    }

    const ids = Object.keys(SPRITES);
    expect(ids.length, "no sprites are ported (stage 14 rule 42)").toBeGreaterThan(0);
    for (const id of ids) {
      if (id === "sceneKeychain" || id === "emptyNewTab") continue;
      expect(SPRITES[id as keyof typeof SPRITES], `${id} differs from the pack`).toEqual(
        packRows(id),
      );
    }

    // The owner's stage 17 redraws are the source of truth for these sprites.
    const redraws = json("docs/prototypes/icons/redraws.json") as Record<string, string[]>;
    for (const id of ["sceneKeychain", "emptyNewTab"] as const) {
      const rows = redraws[id] ?? [];
      expect(SPRITES[id], `${id} differs from the PM redraw`).toEqual(rows);
      expect(rows, `${id} must stay 56×36`).toHaveLength(36);
      for (const row of rows) expect(row).toHaveLength(56);
    }

    const { MAKER_ICONS, ROUTES_ICON } = await import("../src/core/pixels/maker-icons");
    const iconPack = read("assets/pixel-pack/provider-icons-v2.ts");
    function providerRows(id: string): string[] {
      const start = iconPack.indexOf(`${id}: [`);
      expect(start, `assets/pixel-pack/provider-icons-v2.ts has no ${id}`).toBeGreaterThanOrEqual(0);
      const rowsStart = iconPack.indexOf("[", start);
      const rowsEnd = iconPack.indexOf("],", rowsStart);
      return [...iconPack.slice(rowsStart + 1, rowsEnd).matchAll(/"([^"]*)"/g)].map(
        (match) => match[1] ?? "",
      );
    }
    expect(Object.keys(MAKER_ICONS).length, "the maker icons are not ported").toBe(20);
    for (const id of Object.keys(MAKER_ICONS)) {
      expect(MAKER_ICONS[id as keyof typeof MAKER_ICONS], `${id} differs from the pack`).toEqual(
        providerRows(id),
      );
    }
    const routes = json("docs/prototypes/providers/icon-routes.json") as { iconRoutes: string[] };
    expect(ROUTES_ICON, "the routes glyph differs from the prototype").toEqual(routes.iconRoutes);

    for (const glyph of Object.keys(WORDMARK_GLYPHS)) {
      const block = /GRAPPLE_WORDMARK_GLYPHS[^=]*=\s*\{([\s\S]*?)\n\};/.exec(pack)?.[1] ?? "";
      const start = block.indexOf(`${glyph}: [`);
      const end = block.indexOf("],", start);
      expect(start, `the pack has no wordmark glyph ${glyph}`).toBeGreaterThanOrEqual(0);
      const rows = [...block.slice(start, end).matchAll(/"([^"]*)"/g)].map(
        (match) => match[1] ?? "",
      );
      expect(WORDMARK_GLYPHS[glyph], `glyph ${glyph} differs from the pack`).toEqual(rows);
    }
  });
});

describe("the copied motion data (stage 14 review)", () => {
  it("keeps src/ui/brand/motion.json byte-identical to the asset", () => {
    expect(
      readFileSync(join(root, "src/ui/brand/motion.json")),
      "src/ui/brand/motion.json must stay byte-identical to assets/brand-hook-g/motion.json",
    ).toEqual(readFileSync(join(root, "assets/brand-hook-g/motion.json")));
  });
});

describe("the prompt and file editors (stage 16 rule 44, stage 45)", () => {
  it("only src/ui/composer imports Lexical, and only CodeEditor imports CodeMirror", () => {
    const allowed = join(root, "src/ui/composer");
    const codeEditor = join(root, "src/ui/workspace/CodeEditor.tsx");
    for (const file of srcFiles([".ts", ".tsx"])) {
      const text = readFileSync(file, "utf8");
      if (!file.startsWith(allowed)) {
        for (const pkg of ["lexical", "@lexical/"]) {
          expect(
            text.includes(`from "${pkg}`) || text.includes(`from '${pkg}`),
            `${rel(file)} imports ${pkg}; only src/ui/composer may (stage 16 rule 44)`,
          ).toBe(false);
        }
      }
      if (file !== codeEditor && !/\.test\.tsx?$/.test(file)) {
        for (const pkg of ["@codemirror/"]) {
          expect(
            text.includes(`from "${pkg}`) || text.includes(`from '${pkg}`),
            `${rel(file)} imports ${pkg}; only CodeEditor may (stage 45)`,
          ).toBe(false);
        }
      }
      for (const pkg of ["@lezer/", "@lexical/html"]) {
        expect(
          text.includes(`from "${pkg}`) || text.includes(`from '${pkg}`),
          `${rel(file)} imports ${pkg}; that package stays out of the app (stage 16 rule 44)`,
        ).toBe(false);
      }
    }
    expect(
      read("src/ui/composer/RichEditor.tsx").includes("lexical"),
      "src/ui/composer must hold the one Lexical editor (stage 16 rule 44)",
    ).toBe(true);
    expect(
      read("src/ui/workspace/CodeEditor.tsx").includes("@codemirror/"),
      "src/ui/workspace/CodeEditor.tsx must hold the one CodeMirror editor (stage 45)",
    ).toBe(true);
  });
});

describe("one Markdown export (stage 16 rule 46)", () => {
  it("only src/ui/composer exports Markdown, and it does so exactly once", () => {
    const files = walk(join(root, "src/ui/composer")).filter((file) =>
      /\.tsx?$/.test(file),
    );
    let calls = 0;
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      calls += (text.match(/\$convertToMarkdownString\(PROMPT_TRANSFORMERS/g) ?? []).length;
    }
    expect(
      calls,
      "src/ui/composer must contain exactly one $convertToMarkdownString(PROMPT_TRANSFORMERS call (stage 16 rule 46)",
    ).toBe(1);
  });
});

describe("one provider URL home (stage 17 rule 47, stage 18)", () => {
  it("keeps the provider hosts and Bearer in src/core/config.ts only", () => {
    for (const file of srcFiles([".ts", ".tsx"]).filter((path) => !/\.test\.tsx?$/.test(path))) {
      if (rel(file) === "src/core/config.ts") continue;
      const text = readFileSync(file, "utf8");
      for (const needle of [
        "openrouter.ai",
        "api.deepseek.com",
        "Bearer",
        "ollama.com",
        "127.0.0.1:11434",
      ]) {
        if (needle === "Bearer" && rel(file) === "src/core/export/keys.ts") continue;
        expect(
          text.includes(needle),
          `${rel(file)} contains "${needle}"; provider URLs live only in src/core/config.ts (stage 17 rule 47)`,
        ).toBe(false);
      }
    }
    const config = read("src/core/config.ts");
    expect(config.includes("openrouter.ai") && config.includes("OPENROUTER_CHAT_URL")).toBe(true);
    expect(config.includes("api.deepseek.com") && config.includes("DEEPSEEK_CHAT_URL")).toBe(true);
    expect(config.includes("ollama.com") && config.includes("OLLAMA_CLOUD_BASE")).toBe(true);
    expect(config.includes("127.0.0.1:11434") && config.includes("OLLAMA_LOCAL_BASE")).toBe(true);
  });
});

describe("one opener door (stage 17 rule 48, stage 18, stage 52)", () => {
  it("calls open_url only in openrouter.rs, ollama.rs and links.rs", () => {
    const files = walk(join(root, "src-tauri/src")).filter((file) => file.endsWith(".rs"));
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      if (
        rel(file) === "src-tauri/src/openrouter.rs" ||
        rel(file) === "src-tauri/src/ollama.rs" ||
        rel(file) === "src-tauri/src/links.rs"
      ) {
        continue;
      }
      expect(
        text.includes("open_url"),
        `${rel(file)} calls open_url; only openrouter.rs, ollama.rs and links.rs may (stage 17 rule 48, stage 52)`,
      ).toBe(false);
    }
    const links = read("src-tauri/src/links.rs");
    const linkCalls = [...links.matchAll(/open_url\s*\(([^)]*)/g)].map((match) => match[1] ?? "");
    expect(linkCalls.length, "links.rs must have exactly two open_url calls").toBe(2);
    expect(
      linkCalls[0]?.includes("parsed"),
      "links.rs must open only the URL parsed by parse_web_link (stage 52)",
    ).toBe(true);
    expect(
      linkCalls[1]?.includes("feedback_url"),
      "links.rs must open only the address from feedback_url (stage 96)",
    ).toBe(true);

    const openrouter = read("src-tauri/src/openrouter.rs");
    const calls = [...openrouter.matchAll(/open_url\s*\(([^)]*)/g)].map((match) => match[1] ?? "");
    expect(calls.length, "openrouter.rs must have exactly two open_url calls").toBe(2);
    for (const call of calls) {
      expect(
        call.includes("&plan.auth_url") || call.includes("KEYS_PAGE_URL"),
        `openrouter.rs calls open_url with ${call.trim()}; only auth_url(...) and the keys-page constant are allowed (stage 17 rule 48)`,
      ).toBe(true);
    }

    const ollama = read("src-tauri/src/ollama.rs");
    const ollamaCalls = [...ollama.matchAll(/open_url\s*\(([^)]*)/g)].map(
      (match) => match[1] ?? "",
    );
    expect(
      ollamaCalls.length,
      "ollama.rs must have exactly two open_url calls (keys and download pages)",
    ).toBe(2);
    for (const call of ollamaCalls) {
      expect(
        call.includes("KEYS_PAGE_URL") || call.includes("DOWNLOAD_URL"),
        `ollama.rs calls open_url with ${call.trim()}; only the keys-page and download-page constants are allowed (stage 18, stage 38)`,
      ).toBe(true);
    }
  });

  it("grants the webview no opener permission", () => {
    const dir = join(root, "src-tauri/capabilities");
    for (const file of walk(dir).filter((f) => f.endsWith(".json"))) {
      expect(
        readFileSync(file, "utf8").includes("opener:"),
        `${rel(file)} grants an opener permission; Rust opens the page only (stage 17)`,
      ).toBe(false);
    }
  });
});

describe("the composer is not a textarea (stage 16 rule 45, stage 20)", () => {
  it("the whole UI has only the in-place message editor and the ask card's field", () => {
    const textareas: Array<{ file: string; text: string; index: number }> = [];
    for (const file of walk(join(root, "src/ui")).filter(
      (path) => /\.tsx?$/.test(path) && !/\.test\.tsx?$/.test(path),
    )) {
      const text = readFileSync(file, "utf8");
      for (const match of text.matchAll(/<textarea\b/g)) {
        textareas.push({ file: rel(file), text, index: match.index ?? 0 });
      }
    }
    expect(
      textareas.map((item) => item.file).sort(),
      "the UI has only the in-place message editor, the ask card field and the MCP command field (stage 16 rule 45, stage 45, stage 70, stage 86)",
    ).toEqual([
      "src/ui/settings/McpPage.tsx",
      "src/ui/workspace/AskPopover.tsx",
      "src/ui/workspace/ChatPanel.tsx",
    ]);
    const edit = textareas.find((item) => item.file === "src/ui/workspace/ChatPanel.tsx");
    expect(
      edit?.text.slice(edit.index, edit.index + 300).includes('className="rd-msg-body"'),
      "the message edit textarea must be the rd-msg-body editor (stage 42)",
    ).toBe(true);
    const ask = textareas.find((item) => item.file === "src/ui/workspace/AskPopover.tsx");
    expect(
      ask?.text.slice(ask.index, ask.index + 160).includes('className="rd-ask-input"'),
      "the ask card textarea must be the rd-ask-input field (stage 70)",
    ).toBe(true);
    const mcp = textareas.find((item) => item.file === "src/ui/settings/McpPage.tsx");
    expect(
      mcp?.text.slice(mcp.index, mcp.index + 200).includes('className="rd-field"'),
      "the MCP command textarea must be the rd-field command field (stage 86)",
    ).toBe(true);
  });
});

describe("the prompt bar names the chat's model (stage 18 fix 2)", () => {
  it("leaves no 'Reply to Claude' string anywhere in src/", () => {
    for (const file of srcFiles()) {
      expect(
        readFileSync(file, "utf8").includes("Reply to Claude"),
        `${rel(file)} still says "Reply to Claude"; the placeholder names the chat's model (stage 18)`,
      ).toBe(false);
    }
  });
});

describe("no Dockview (stage 23 rule 55)", () => {
  it("lists no dockview package and no file in src/ mentions it", () => {
    const pkg = json("package.json") as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    for (const name of [
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.devDependencies ?? {}),
    ]) {
      expect(
        /^dockview/.test(name),
        `package.json lists ${name}; Dockview was removed in stage 23 (rule 55)`,
      ).toBe(false);
    }
    for (const file of srcFiles()) {
      expect(
        readFileSync(file, "utf8").toLowerCase().includes("dockview"),
        `${rel(file)} mentions Dockview; the fixed shell has no dock (stage 23 rule 55)`,
      ).toBe(false);
    }
  });
});

describe("the softer look (stage 23 rule 56, stage 61)", () => {
  it("uses the softer radii, retires the notch clips, and keeps only the slip and map square", () => {
    const tokens = read("src/ui/styles/tokens.css");
    expect(tokens).toContain("--radius-xl: 20px");
    expect(tokens).toContain("--px-corner: none");
    expect(tokens).toContain("--notch-clip: none");
    const readout = read("src/ui/styles/readout.css");
    expect(readout).not.toMatch(
      /\*,\s*\*::before,\s*\*::after\s*\{\s*border-radius:\s*0\s*!important\s*;?\s*\}/,
    );
    for (const selector of [".t-slip", ".t-slip *", ".rd-tmap", ".rd-tmap *"]) {
      const rule = new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{([^}]*)\\}`).exec(readout)?.[1] ?? "";
      expect(rule, selector).toContain("border-radius: 0 !important");
    }
  });

  it("every box-shadow is none or built from tokens", () => {
    for (const file of walk(join(root, "src/ui/styles")).filter((path) => path.endsWith(".css"))) {
      const text = readFileSync(file, "utf8");
      for (const match of text.matchAll(/box-shadow\s*:\s*([^;}]+)/g)) {
        const value = (match[1] ?? "").trim();
        const allowed =
          value === "none" ||
          value.includes("var(--") ||
          value === "inset 0 0 0 1px transparent";
        expect(
          allowed,
          `${rel(file)} uses box-shadow "${value}"; shadows come from tokens (stage 61)`,
        ).toBe(true);
      }
    }
  });
});

describe("one door for opening (stage 23 rule 57)", () => {
  it("only open-chat.ts and App.tsx call the tab state's openChat or newChat", () => {
    const allowed = new Set(["src/ui/files/open-chat.ts", "src/ui/App.tsx"]);
    for (const file of walk(join(root, "src/ui")).filter(
      (path) => /\.tsx?$/.test(path) && !/\.test\.tsx?$/.test(path),
    )) {
      if (allowed.has(rel(file))) continue;
      const text = readFileSync(file, "utf8");
      for (const needle of ["openChat(", "newChat("]) {
        expect(
          text.includes(needle),
          `${rel(file)} calls ${needle}; opening goes through src/ui/files/open-chat.ts (stage 23 rule 57)`,
        ).toBe(false);
      }
    }
    expect(
      read("src/ui/files/open-chat.ts").includes("opener.openChat("),
      "src/ui/files/open-chat.ts must be the one door that opens a chat (stage 23 rule 57)",
    ).toBe(true);
  });
});

describe("Settings is never a tab (stage 21 rule 53)", () => {
  it("has no settings tab kind, and renders Settings only inside the sheet", () => {
    const app = read("src/ui/App.tsx");
    expect(
      app.includes('"settings"'),
      "src/ui/App.tsx still has a settings tab kind; Settings is a sheet (stage 21 rule 53)",
    ).toBe(false);
    expect(
      /<Settings\b/.test(app),
      "src/ui/App.tsx renders Settings directly; only the sheet may (stage 21 rule 53)",
    ).toBe(false);

    for (const file of walk(join(root, "src/ui")).filter(
      (path) => /\.tsx?$/.test(path) && !/\.test\.tsx?$/.test(path),
    )) {
      if (rel(file) === "src/ui/SettingsSheet.tsx") continue;
      expect(
        /<Settings\b/.test(readFileSync(file, "utf8")),
        `${rel(file)} renders Settings; only src/ui/SettingsSheet.tsx may (stage 21 rule 53)`,
      ).toBe(false);
    }
    expect(
      /<Settings\b/.test(read("src/ui/SettingsSheet.tsx")),
      "src/ui/SettingsSheet.tsx must render the one Settings body (stage 21 rule 53)",
    ).toBe(true);
  });
});

describe("every provider stays byte-identical (stage 19 rule 50)", () => {
  it("matches the golden-stage-19 request bodies, receipts and chat files", async () => {
    const { GOLDEN_CASES, goldenText, runGolden } = await import("./golden-stage-19");
    for (const spec of GOLDEN_CASES) {
      const expected = readFileSync(
        join(root, "tests/fixtures/golden-stage-19", `${spec.name}.json`),
        "utf8",
      );
      expect(
        goldenText(await runGolden(spec)),
        `${spec.name} drifted from tests/fixtures/golden-stage-19/${spec.name}.json; a request body, receipt or chat file changed (stage 19 rule 50)`,
      ).toBe(expected);
    }
  });
});

describe("long receipt values wrap (stage 18 fix 1)", () => {
  it("never sets white-space: nowrap on .t-line .v in any stylesheet", () => {
    for (const file of walk(join(root, "src/ui/styles")).filter((f) => f.endsWith(".css"))) {
      const text = readFileSync(file, "utf8");
      for (const match of text.matchAll(/\.t-line\s+\.v\s*\{([^}]*)\}/g)) {
        const before = text.slice(0, match.index ?? 0);
        if (/\.rd-saved\s+$/.test(before)) continue;
        expect(
          /white-space\s*:\s*nowrap/.test(match[1] ?? ""),
          `${rel(file)} sets white-space: nowrap on .t-line .v; receipt values must wrap inside the slip (stage 18)`,
        ).toBe(false);
      }
    }
  });
});

describe("one library revision (stage 24 rule 58)", () => {
  it("removes refreshKey and declares libraryRev only in App.tsx", () => {
    const app = read("src/ui/App.tsx");
    expect(
      /\blibraryRev\b/.test(app),
      "src/ui/App.tsx must keep the one library revision",
    ).toBe(true);
    for (const file of walk(join(root, "src/ui"))) {
      if (!/\.[jt]sx?$/.test(file)) continue;
      const text = readFileSync(file, "utf8");
      expect(
        text.includes("refreshKey"),
        `${rel(file)} still uses refreshKey; every tree and Home follow libraryRev (stage 24 rule 58)`,
      ).toBe(false);
      if (rel(file) === "src/ui/App.tsx") continue;
      expect(
        /\b(?:const|let|var)\s+(?:\[\s*)?libraryRev\b/.test(text),
        `${rel(file)} declares libraryRev; only App.tsx may hold the one revision (stage 24 rule 58)`,
      ).toBe(false);
    }
  });
});

describe("pins never move files (stage 24 rule 59)", () => {
  it("keeps desktop.ts free of the IPC layer", () => {
    const text = read("src/core/desktop.ts");
    expect(
      text.includes("ipc/") || text.includes("@tauri-apps/"),
      "src/core/desktop.ts imports the IPC layer; pins are pure data (stage 24 rule 59)",
    ).toBe(false);
  });

  it("sends every rename and move through src/ui/files/library-ops.ts", () => {
    const ops = read("src/ui/files/library-ops.ts");
    expect(
      ops.includes("renamePins") && ops.includes("moveFolderColor"),
      "src/ui/files/library-ops.ts must update pins and folder colors with the rename (stage 24 rule 59)",
    ).toBe(true);
    const allowed = new Set(["src/ui/files/library-ops.ts", "src/ui/files/renameChat.ts"]);
    for (const file of walk(join(root, "src/ui")).filter(
      (path) => /\.tsx?$/.test(path) && !/\.test\.tsx?$/.test(path),
    )) {
      if (allowed.has(rel(file))) continue;
      const text = readFileSync(file, "utf8");
      expect(
        /\blibraryRename\s*\(/.test(text),
        `${rel(file)} calls libraryRename directly; rename and move go through library-ops.ts (stage 24 rule 59)`,
      ).toBe(false);
    }
    for (const file of walk(join(root, "src/ui/home")).filter((path) => /\.tsx?$/.test(path))) {
      const text = readFileSync(file, "utf8");
      expect(
        text.includes("libraryRename"),
        `${rel(file)} calls libraryRename with pin coordinates; pins never move files (stage 24 rule 59)`,
      ).toBe(false);
    }
  });
});

describe("Base UI stays in one place (stage 24 rule 60)", () => {
  it("only src/ui/primitives imports @base-ui/react, and no slider or indicator", () => {
    for (const file of srcFiles([".ts", ".tsx"])) {
      const text = readFileSync(file, "utf8");
      const primitives = file.startsWith(join(root, "src/ui/primitives"));
      if (!primitives) {
        expect(
          text.includes("@base-ui/react"),
          `${rel(file)} imports @base-ui/react; only src/ui/primitives/ may (stage 24 rule 60)`,
        ).toBe(false);
      }
      for (const banned of ["Tabs.Indicator", "@base-ui/react/slider"]) {
        expect(
          text.includes(banned),
          `${rel(file)} references ${banned}; it writes an inline script the CSP blocks (stage 24 rule 60)`,
        ).toBe(false);
      }
    }
    const pkg = json("package.json") as { dependencies?: Record<string, string> };
    expect(
      pkg.dependencies?.["@base-ui/react"],
      "package.json must pin @base-ui/react to exactly 1.9.0 (stage 24 rule 60)",
    ).toBe("1.9.0");
  });
});

describe("no VT323 (stage 25 rule 61)", () => {
  it("leaves vt323 out of package.json and VT323 and --font-wordmark out of src/", () => {
    const pkg = json("package.json") as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    for (const name of [
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.devDependencies ?? {}),
    ]) {
      expect(
        name.toLowerCase().includes("vt323"),
        `package.json still lists ${name}; VT323 is retired (stage 25 rule 61)`,
      ).toBe(false);
    }
    for (const file of srcFiles()) {
      const text = readFileSync(file, "utf8");
      expect(
        text.toLowerCase().includes("vt323"),
        `${rel(file)} mentions VT323; the wordmark font is retired (stage 25 rule 61)`,
      ).toBe(false);
      expect(
        text.includes("--font-wordmark"),
        `${rel(file)} uses --font-wordmark; the wordmark font is retired (stage 25 rule 61)`,
      ).toBe(false);
    }
  });
});

describe("no dots between facts (stage 25 rule 62)", () => {
  it("never joins facts with a middot or bullet in the workspace or NewTabPage", () => {
    const files = [
      ...walk(join(root, "src/ui/workspace")).filter((file) => file.endsWith(".tsx")),
      join(root, "src/ui/NewTabPage.tsx"),
    ];
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      expect(
        text.includes(" · ") || text.includes("•"),
        `${rel(file)} joins facts with a dot or bullet; meta lines and strips use cells and gaps (stage 25 rule 62)`,
      ).toBe(false);
    }
  });
});

describe("one root (stage 26 rule 63)", () => {
  it("only resolve_root builds the library root and calls document_dir", () => {
    for (const file of walk(join(root, "src-tauri/src")).filter((f) => f.endsWith(".rs"))) {
      const text = readFileSync(file, "utf8");
      for (const match of text.matchAll(/document_dir\s*\(/g)) {
        const fn = enclosingFunction(text, match.index ?? 0);
        expect(
          rel(file) === "src-tauri/src/library.rs" && fn?.name === "resolve_root",
          `${rel(file)} calls document_dir outside resolve_root (stage 26 rule 63)`,
        ).toBe(true);
      }
      if (rel(file) === "src-tauri/src/library.rs") {
        const production = text.split("#[cfg(test)]")[0] ?? "";
        for (const match of production.matchAll(/\bLIBRARY_DIR_NAME\b/g)) {
          const before = production.slice(Math.max(0, (match.index ?? 0) - 40), match.index ?? 0);
          if (before.includes("const ")) continue;
          const fn = enclosingFunction(production, match.index ?? 0);
          expect(
            fn?.name === "resolve_root",
            `library.rs builds the library root in "${fn?.name ?? "(top level)"}" (stage 26 rule 63)`,
          ).toBe(true);
        }
      }
    }
  });

  it("no TS file passes an absolute path to a library command", () => {
    const wrappers = [
      "libraryList",
      "libraryRead",
      "libraryWrite",
      "libraryCreateFolder",
      "libraryRename",
      "libraryTrash",
      "libraryUntrash",
      "libraryTrashRestore",
      "libraryTrashDelete",
      "libraryLayoutWrite",
      "libraryDesktopWrite",
    ];
    for (const file of srcFiles([".ts", ".tsx"]).filter(
      (path) => !/\.test\.tsx?$/.test(path),
    )) {
      const text = readFileSync(file, "utf8");
      for (const name of wrappers) {
        const absPath = new RegExp(
          `\\b${name}\\s*\\(\\s*["'\`]?(?:\\/|~\\/)`,
          "g",
        );
        for (const match of text.matchAll(absPath)) {
          expect(
            false,
            `${rel(file)} passes an absolute path to ${name} (stage 26 rule 63): ${match[0]}`,
          ).toBe(true);
        }
        const rootArg = new RegExp(`\\b${name}\\s*\\([^\\n)]*\\.root\\b`, "g");
        for (const match of text.matchAll(rootArg)) {
          expect(
            false,
            `${rel(file)} passes a profile root to ${name} (stage 26 rule 63): ${match[0]}`,
          ).toBe(true);
        }
      }
    }
  });
});

describe("no dialog in the webview (stage 26 rule 64)", () => {
  it("has no dialog npm package and no dialog permission in capabilities", () => {
    const pkg = json("package.json") as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    for (const name of [
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.devDependencies ?? {}),
    ]) {
      expect(
        name.startsWith("@tauri-apps/plugin-dialog"),
        `package.json lists ${name}; the webview has no dialog API (stage 26 rule 64)`,
      ).toBe(false);
    }
    for (const file of walk(join(root, "src-tauri/capabilities")).filter((f) =>
      f.endsWith(".json"),
    )) {
      expect(
        readFileSync(file, "utf8").includes('"dialog:'),
        `${rel(file)} grants a dialog permission; only Rust opens the picker (stage 26 rule 64)`,
      ).toBe(false);
    }
    for (const file of srcFiles([".ts", ".tsx"])) {
      expect(
        readFileSync(file, "utf8").includes("@tauri-apps/plugin-dialog"),
        `${rel(file)} imports the dialog plugin in the webview (stage 26 rule 64)`,
      ).toBe(false);
    }
  });
});

describe("no totals in navigation (stage 26 rule 65)", () => {
  it("keeps formatCents out of the tree, recent list, New tab recent rows, Home and file viewer", () => {
    for (const relPath of [
      "src/ui/workspace/Workspace.tsx",
      "src/ui/RecentChats.tsx",
      "src/ui/NewTabPage.tsx",
      "src/ui/home/FileViewer.tsx",
      "src/ui/home/Home.tsx",
    ]) {
      expect(
        read(relPath).includes("formatCents"),
        `${relPath} renders formatCents output; navigation shows state, last used and tokens only (stage 26 rule 65)`,
      ).toBe(false);
    }
    for (const relPath of ["src/ui/home/FileViewer.tsx", "src/ui/home/Home.tsx"]) {
      expect(
        read(relPath).includes("formatCostTotal"),
        `${relPath} renders formatCostTotal; navigation shows tokens only, never cost totals (stage 63 rule 65)`,
      ).toBe(false);
    }
  });
});

describe("accent is for the action (stage 27 rule 66)", () => {
  function declarations(body: string): Array<{ property: string; value: string }> {
    const out: Array<{ property: string; value: string }> = [];
    for (const raw of body.split(";")) {
      const colon = raw.indexOf(":");
      if (colon === -1) continue;
      out.push({
        property: raw.slice(0, colon).trim().toLowerCase(),
        value: raw.slice(colon + 1).replace(/!important\s*$/i, "").trim(),
      });
    }
    return out;
  }

  function rules(text: string): Array<{ selector: string; declarations: ReturnType<typeof declarations> }> {
    const clean = text.replace(/\/\*[\s\S]*?\*\//g, "");
    const out: Array<{ selector: string; declarations: ReturnType<typeof declarations> }> = [];
    for (const match of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const selector = (match[1] ?? "").trim();
      if (!selector || selector.startsWith("@")) continue;
      out.push({ selector, declarations: declarations(match[2] ?? "") });
    }
    return out;
  }

  function accentBackground(decls: ReturnType<typeof declarations>): boolean {
    return decls.some(
      (declaration) =>
        (declaration.property === "background" || declaration.property === "background-color") &&
        declaration.value === "var(--accent)",
    );
  }

  it("never paints a selected surface with solid accent in readout.css", () => {
    const main = read("src/main.tsx");
    const loadOrder = [...main.matchAll(/import\s+"(\.\/ui\/styles\/[^"]+\.css)"/g)].map(
      (match) => `src/${match[1]?.replace(/^\.\//, "")}`,
    );
    expect(loadOrder.length, "main.tsx imports the stylesheets").toBeGreaterThan(0);
    const readoutPath = "src/ui/styles/readout.css";
    const readoutIndex = loadOrder.indexOf(readoutPath);
    expect(readoutIndex, "main.tsx loads readout.css").toBeGreaterThanOrEqual(0);
    const readout = read(readoutPath);

    const violations: string[] = [];
    const allowedStatuses =
      /\.(?:rd-row-state--working|rd-row-state--needs|rd-tab-needs|rd-drag-count|rd-tog\[aria-checked="true"\]|rd-btn2--primary(?::hover)?|t-btn--primary(?::hover)?|t-composer \.rd-send(?::hover)?|rd-quote-chip::before|rd-ask-quote::before|rd-ask-model|rd-ask-send|rd-mem-bar \.rd-splash-cell\[data-on="true"\]|rd-mem-chat\[aria-checked="true"\]::after|rd-mem-add \.t-btn|t-composer-row \.rd-mic\[aria-pressed="true"\]|rd-divider:hover::before|rd-divider\.is-dragging::before|rd-greet-hook \.rd-cast-dot|rd-traj-fill|rd-splash-cell\[data-on="true"\]|rd-ob-step\[aria-current="step"\]::before|rd-write-out \.rd-fmt::before|rd-import-pill|rd-sash\.is-dragging::after|rd-sash:hover::after|rd-tab\[data-drop="(?:before|after)"\]::after|rd-home\[aria-selected="true"\]::before|rd-tab\[aria-selected="true"\]::before|t-icon\.is-sel \.name|rd-cursor|t-caret|t-reply\.is-selected::before|t-signin-wait::before|rd-theme-mini i\[data-c="accent"\]|rd-live-btn\[data-needs\]::before|rd-rs-part\[data-state="running"\] \.rd-rs-dot|rd-rs-bar i)\s*$/;
    for (const rule of rules(readout)) {
      if (!accentBackground(rule.declarations)) continue;
      for (const selector of rule.selector.split(",").map((part) => part.trim())) {
        if (!allowedStatuses.test(selector)) {
          violations.push(`${selector} { background: var(--accent) } in readout.css`);
        }
      }
    }
    const afterReadout = loadOrder.slice(readoutIndex + 1);
    for (const file of afterReadout) {
      for (const rule of rules(read(file))) {
        if (!accentBackground(rule.declarations)) continue;
        for (const selector of rule.selector.split(",").map((part) => part.trim())) {
          if (!selector.includes('aria-selected="true"')) continue;
          if (!/\.rd-row-state--working\s*$/.test(selector)) {
            violations.push(`${selector} { background: var(--accent) } in ${file}`);
          }
        }
      }
    }
    expect(
      violations,
      "selection is a quiet tint and a 2px accent edge; solid accent is for Throw (stage 27 rule 66)",
    ).toEqual([]);
  });
});

describe("Hyperpack and Pro stay out of the alpha intro pool (stage 28 rule 67)", () => {
  it("holds the nine alpha intro ids and no Hyperpack or Pro intro", async () => {
    const { INTRO_POOL } = await import("../src/core/pixels/intros");
    expect(INTRO_POOL.map((intro) => intro.id)).toEqual([
      "hook-assemble",
      "seven-hook",
      "blueprint-plot",
      "winch-hoist",
      "receipt-printout",
      "tumble-slam",
      "pixel-swarm",
      "model-relay",
      "key-guard",
    ]);
    for (const intro of INTRO_POOL) {
      for (const label of [intro.id, intro.title]) {
        expect(
          /hyperpack/i.test(label),
          `the alpha intro pool holds "${label}"; Hyperpack intros stay out (stage 28 rule 67)`,
        ).toBe(false);
        expect(
          /\bpro\b/i.test(label) || /\bpro[-_]/i.test(label),
          `the alpha intro pool holds "${label}"; Pro variants stay out (stage 28 rule 67)`,
        ).toBe(false);
      }
    }
  });
});

describe("audio stays on this Mac (stage 37 rule 76)", () => {
  const audioNeedles = [
    "whisper_transcribe",
    "whisperTranscribe",
    "Float32Array",
    "getUserMedia",
    "AudioContext",
    "encodeVoiceSamples",
  ];

  it("keeps audio buffers out of send, providers, receipts and library writes", () => {
    const forbidden: string[] = [];
    const providerFiles = walk(join(root, "src/core/providers")).filter(
      (file) => /\.[jt]sx?$/.test(file) && !/\.test\.[jt]sx?$/.test(file),
    );
    const coreFiles = [
      "src/core/receipt.ts",
      "src/core/run-reply.ts",
      "src/core/reply-session.ts",
      "src/core/chat-file.ts",
      "src/core/conversation.ts",
    ].map((path) => join(root, path));
    const ipcFiles = ["src/ipc/send.ts", "src/ipc/library.ts"].map((path) =>
      join(root, path),
    );
    for (const file of [...providerFiles, ...coreFiles, ...ipcFiles]) {
      const text = readFileSync(file, "utf8");
      for (const needle of audioNeedles) {
        if (text.includes(needle)) forbidden.push(`${rel(file)} contains ${needle}`);
      }
    }
    for (const relPath of [
      "src-tauri/src/send.rs",
      "src-tauri/src/library.rs",
      "src-tauri/src/openrouter.rs",
      "src-tauri/src/ollama.rs",
      "src-tauri/src/keys.rs",
    ]) {
      const text = read(relPath);
      for (const needle of ["whisper_transcribe", "from_le_bytes", "decode_samples"]) {
        if (text.includes(needle)) forbidden.push(`${relPath} contains ${needle}`);
      }
    }
    expect(
      forbidden,
      "an audio buffer reached send, a provider builder, a receipt or a library write (stage 37 rule 76)",
    ).toEqual([]);
  });

  it("keeps the whisper commands in src/ipc/voice.ts and out of the send path", () => {
    const voiceIpc = read("src/ipc/voice.ts");
    expect(
      voiceIpc.includes('"whisper_transcribe"') && voiceIpc.includes('"whisper_download"'),
      "src/ipc/voice.ts must wrap the whisper commands (stage 37 rule 76)",
    ).toBe(true);
    for (const file of srcFiles([".ts", ".tsx"]).filter(
      (path) => !/\.test\.tsx?$/.test(path) && rel(path) !== "src/ipc/voice.ts",
    )) {
      const text = readFileSync(file, "utf8");
      for (const command of ["whisper_transcribe", "whisper_download", "whisper_remove"]) {
        expect(
          text.includes(command),
          `${rel(file)} calls ${command} directly; only src/ipc/voice.ts may (stage 37 rule 76)`,
        ).toBe(false);
      }
      if (rel(file) !== "src/ui/composer/useVoice.ts") {
        expect(
          text.includes("whisperTranscribe("),
          `${rel(file)} transcribes directly; only the composer's voice path may (stage 37 rule 76)`,
        ).toBe(false);
      }
    }
    const rust = read("src-tauri/src/whisper.rs");
    for (const needle of ["library_write", "SendRequest", "run_send", "create_receipt"]) {
      expect(
        rust.includes(needle),
        `src-tauri/src/whisper.rs mentions ${needle}; audio never reaches a library write or a provider call (stage 37 rule 76)`,
      ).toBe(false);
    }
  });
});

describe("a failed call keeps what came back (stage 38 rule 77)", () => {
  const encoder = new TextEncoder();

  async function failedReceipt(
    events: Array<Record<string, unknown>>,
    extraHeaders: Array<[string, string]> = [],
  ) {
    const { createReplySession } = await import("../src/core/reply-session");
    const session = createReplySession(
      {
        id: "c1",
        title: "Test",
        model: { provider: "anthropic", id: "claude-haiku-5-5" },
        messages: [
          { id: "m1", role: "user", text: "Hi", createdAt: "2026-12-15T10:00:00.000Z" },
        ],
      },
      {
        now: () => "2026-12-15T10:00:01.000Z",
        sleep: async () => {},
        newId: () => "id-1",
        send: async (request, onEvent) => {
          onEvent({
            type: "request",
            url: request.url,
            headers: [...request.headers, ...extraHeaders],
            body: request.body,
          });
          for (const event of events) onEvent(event as never);
        },
      },
    );
    let next = await session.next();
    while (!next.done) next = await session.next();
    return next.value;
  }

  it("records raw on every error path that received a response", async () => {
    const partial =
      'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","usage":{"input_tokens":1}}}\n\n';
    const paths: Array<{ name: string; events: Array<Record<string, unknown>> }> = [
      {
        name: "http error",
        events: [
          { type: "head", status: 500, requestId: null },
          { type: "chunk", bytes: encoder.encode("server failed") },
          { type: "end" },
        ],
      },
      {
        name: "parse error",
        events: [
          { type: "head", status: 200, requestId: "req_1" },
          { type: "chunk", bytes: encoder.encode("data: {broken}\n\n") },
          { type: "end" },
        ],
      },
      {
        name: "cut off stream",
        events: [
          { type: "head", status: 200, requestId: "req_1" },
          { type: "chunk", bytes: encoder.encode(partial) },
          { type: "end" },
        ],
      },
      {
        name: "send error after the response started",
        events: [
          { type: "head", status: 200, requestId: "req_1" },
          { type: "error", error: { kind: "network", message: "gone" } },
        ],
      },
    ];
    for (const path of paths) {
      const receipt = await failedReceipt(path.events);
      expect(receipt.response.error, `${path.name} should fail`).toBeTruthy();
      expect(
        typeof receipt.response.raw,
        `${path.name} records an error but no response.raw (stage 38 rule 77)`,
      ).toBe("string");
    }
  });

  it("keeps raw out of the request headers and never stores a key there", async () => {
    const headerName = "x-api" + "-key";
    const key = "sk-ant-TEST-0000";
    const receipt = await failedReceipt(
      [
        { type: "head", status: 500, requestId: null },
        { type: "chunk", bytes: encoder.encode("plain server error") },
        { type: "end" },
      ],
      [[headerName, key]],
    );
    expect(receipt.response.raw).toBe("plain server error");
    expect(receipt.response.raw).not.toContain(key);
    expect(JSON.stringify(receipt.response)).not.toContain(key);
  });
});

describe("tables in replies (stage 48 fix round)", () => {
  it("keeps the folded table cell rules in readout.css", () => {
    const css = read("src/ui/styles/readout.css");
    for (const cell of ["th", "td"]) {
      const rule = new RegExp(`(?:^|\\n)\\.rd-msg-body \\.markdown ${cell} \\{([^}]*)\\}`).exec(css)?.[1] ?? "";
      expect(rule, `${cell} turns off anywhere-wrapping in cells`).toMatch(/overflow-wrap:\s*normal/);
      expect(rule, `${cell} turns off word-break in cells`).toMatch(/word-break:\s*normal/);
      expect(rule, `${cell} keeps cells at least 6ch wide`).toMatch(/min-width:\s*6ch/);
    }
  });
});

describe("stage 49 attachments", () => {
  it("has section 43 in readout.css", () => {
    const css = read("src/ui/styles/readout.css");
    expect(css).toContain(".rd-attach-plus::before");
    expect(css).toContain(".t-rt-tool.rd-attach-plus { width: 26px; height: 24px; padding: 0; color: var(--text); }");
    expect(css).toContain(".rd-attach--file { display: grid;");
    expect(css).toContain(".t-composer[data-dropping]::after");
  });

  it("has section 44 (stage 51) in readout.css", () => {
    const css = read("src/ui/styles/readout.css");
    expect(css).toContain(".rd-steps-head { display: flex;");
    expect(css).toContain(".rd-write-title { flex: none;");
    expect(css).toContain(".rd-made-name::after { content: \"\"; position: absolute; inset: 0; }");
    expect(css).toContain(".rd-status[data-waiting] .rd-cursor { animation: none; }");
    expect(css).toContain(".rd-tab-needs { flex: none; width: 8px; height: 8px; background: var(--accent); border-radius: 50%; }");
    expect(css).toContain(".rd-row[aria-selected=\"true\"] .rd-row-state--needs { background: var(--accent); }");
    expect(css).toContain(".rd-rec { display: block;");
  });

  it("never writes file text or base64 to the chat file", async () => {
    const { chatFromConversation, serializeChat } = await import("../src/core/chat-file");
    const serialized = serializeChat(
      chatFromConversation({
        id: "chat-1",
        title: "Files",
        createdAt: "2026-12-16T10:00:00.000Z",
        updatedAt: "2026-12-16T10:00:00.000Z",
        model: { provider: "anthropic", id: "claude-opus-5-5" },
        messages: [
          {
            id: "m1",
            role: "user",
            text: "Hello",
            createdAt: "2026-12-16T10:00:00.000Z",
            files: [
              {
                sha256: "ab".repeat(32),
                ext: "txt",
                name: "notes.txt",
                bytes: 16,
                kind: "text",
                lines: 1,
                base64: "U0VDUkVULUZJTEUtQkFTRTY0",
                text: "SECRET-FILE-TEXT",
              } as never,
            ],
          },
        ],
        receipts: {},
      }),
    );
    expect(serialized.ok).toBe(true);
    if (!serialized.ok) return;
    expect(serialized.text).not.toContain("SECRET-FILE-TEXT");
    expect(serialized.text).not.toContain("U0VDUkVULUZJTEUtQkFTRTY0");
    expect(serialized.text).not.toContain('"base64"');
    expect(serialized.text).toContain('"name": "notes.txt"');
  });
});

describe("avatars are tokens only (stage 26 rule 11)", () => {
  it("has no hex in src/core/pixels/avatars.ts, only --avatar-N and --px-* fills", () => {
    const text = read("src/core/pixels/avatars.ts");
    expect(
      /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})\b/.test(text),
      "src/core/pixels/avatars.ts holds a fixed hex colour; only var(--avatar-N) and var(--px-*) may (stage 26 rule 11)",
    ).toBe(false);
    const fills = [...text.matchAll(/"(var\([^"]+\))"/g)].map((match) => match[1] ?? "");
    expect(fills.length).toBeGreaterThan(0);
    for (const fill of fills) {
      expect(
        /^var\(--(?:avatar-\d+|px-[\w-]+|px-[\w-]+)\)$/.test(fill),
        `avatars.ts uses ${fill}; only --avatar-N and --px-* are allowed (stage 26 rule 11)`,
      ).toBe(true);
    }
  });
});
