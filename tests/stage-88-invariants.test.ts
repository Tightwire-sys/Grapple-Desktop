import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const root = process.cwd();

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...walk(path));
    else out.push(path);
  }
  return out;
}

describe("stage 88: live page isolation checks", () => {
  it("allows sandbox scripts only in live_page.rs and same-origin nowhere", () => {
    const allowScripts = "allow-" + "scripts";
    const allowSameOrigin = "allow-" + "same-origin";
    for (const file of walk(join(root, "src"))) {
      const text = readFileSync(file, "utf8");
      expect(text.includes(allowScripts), `${relative(root, file)}`).toBe(false);
      expect(text.includes(allowSameOrigin), `${relative(root, file)}`).toBe(false);
    }
    for (const file of walk(join(root, "src-tauri", "src")).filter((name) => name.endsWith(".rs"))) {
      const text = readFileSync(file, "utf8");
      expect(text.includes(allowSameOrigin), `${relative(root, file)}`).toBe(false);
      if (relative(root, file) !== "src-tauri/src/live_page.rs") {
        expect(text.includes(allowScripts), `${relative(root, file)}`).toBe(false);
      } else {
        expect(text).toContain('sandbox="allow-scripts"');
      }
    }
  });

  it("gives permissions only to the main web view", () => {
    const dir = join(root, "src-tauri/capabilities");
    const files = readdirSync(dir).filter((name) => name.endsWith(".json"));
    expect(files).toEqual(["default.json"]);
    const capability = JSON.parse(readFileSync(join(dir, "default.json"), "utf8")) as {
      windows?: string[];
      webviews?: string[];
    };
    expect(capability.windows).toEqual([]);
    expect(capability.webviews).toEqual(["main"]);
  });

  it("never uses get_webview_window in Rust", () => {
    for (const file of walk(join(root, "src-tauri", "src")).filter((name) => name.endsWith(".rs"))) {
      expect(readFileSync(file, "utf8").includes("get_webview_window"), relative(root, file)).toBe(
        false,
      );
    }
  });

  it("starts programs in live_page.rs only for lsappinfo and kill", () => {
    const text = readFileSync(join(root, "src-tauri/src/live_page.rs"), "utf8");
    const calls = [...text.matchAll(/Command::new\(([^)]*)\)/g)].map((match) => match[1]);
    expect(calls.length).toBeGreaterThan(0);
    for (const arg of calls) {
      expect([`"/usr/bin/lsappinfo"`, `"/bin/kill"`]).toContain(arg);
    }
  });
});
