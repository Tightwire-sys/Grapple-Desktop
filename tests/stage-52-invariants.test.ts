import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();

function walk(dir: string): string[] {
  const files: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) files.push(...walk(path));
    else files.push(path);
  }
  return files;
}

describe("stage 52: HTML preview, the roomier bar and Export", () => {
  it("has section 45 in readout.css", () => {
    const css = readFileSync(join(root, "src/ui/styles/readout.css"), "utf8");
    const docBar = /\.rd-doc-bar \{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(docBar).toContain("font-size: 12px");
    expect(docBar).toContain("display: flex");
    const segButton = /\.rd-seg button \{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(segButton).toContain("height: 28px");
    expect(segButton).toContain("padding: 0 12px");
    const zoomButton = /\.rd-doc-zoom button \{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(zoomButton).toContain("min-width: 28px");
    expect(zoomButton).toContain("height: 28px");
    expect(css).toContain(".rd-export-btn { display: inline-flex;");
    expect(css).toContain(".rd-doc-html-frame { display: block;");
    expect(css).toContain(".rd-doc-link { position: absolute; cursor: pointer; }");
  });

  it("keeps the print window out of the capabilities", () => {
    const dir = join(root, "src-tauri/capabilities");
    const files = readdirSync(dir).filter((name) => name.endsWith(".json"));
    expect(files).toEqual(["default.json"]);
    const capability = JSON.parse(readFileSync(join(dir, "default.json"), "utf8")) as {
      windows?: string[];
      webviews?: string[];
      permissions?: string[];
    };
    expect(capability.windows).toEqual([]);
    expect(capability.webviews).toEqual(["main"]);
  });

  it("never uses a script or same-origin sandbox token in src", () => {
    const banned = [
      "allow-" + "scripts",
      "allow-" + "same-origin",
      "allow-" + "top-navigation",
    ];
    for (const file of walk(join(root, "src"))) {
      const text = readFileSync(file, "utf8");
      for (const needle of banned) {
        expect(text.includes(needle), `${file} contains ${needle}`).toBe(false);
      }
    }
  });

  it("never opens a window or sets location in src", () => {
    const banned = ["window.open", "location.href ="];
    for (const file of walk(join(root, "src"))) {
      const text = readFileSync(file, "utf8");
      for (const needle of banned) {
        expect(text.includes(needle), `${file} contains ${needle}`).toBe(false);
      }
    }
  });
});
