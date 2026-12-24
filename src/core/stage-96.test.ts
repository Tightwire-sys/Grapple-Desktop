import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(__dirname, "../..");

interface CreditPart {
  name: string;
  versions: string[];
  license: string;
  kind: "npm" | "rust" | "other";
  source: string;
  texts: number[];
}

interface CreditsFile {
  parts: CreditPart[];
  texts: string[];
}

function json<T>(path: string): T {
  return JSON.parse(readFileSync(join(root, path), "utf8")) as T;
}

describe("stage 96: the copied files", () => {
  it("keeps credits.json byte-identical to the prototype", () => {
    expect(readFileSync(join(root, "src/core/credits.json"), "utf8")).toBe(
      readFileSync(join(root, "docs/prototypes/about/credits.json"), "utf8"),
    );
  });

  it("keeps readout.css byte-identical to the prototype", () => {
    expect(readFileSync(join(root, "src/ui/styles/readout.css"), "utf8")).toBe(
      readFileSync(join(root, "docs/prototypes/readout/readout.css"), "utf8"),
    );
  });
});

describe("stage 96: the credits list is current", () => {
  const credits = json<CreditsFile>("src/core/credits.json");

  it("lists every direct npm dependency with its lock-file version", () => {
    const pkg = json<{ dependencies?: Record<string, string> }>("package.json");
    const lock = json<{ packages: Record<string, { version?: string }> }>("package-lock.json");
    for (const name of Object.keys(pkg.dependencies ?? {})) {
      const version = lock.packages[`node_modules/${name}`]?.version;
      expect(version, `no lock-file version for ${name}`).toBeTruthy();
      expect(
        credits.parts.some((part) => part.name === name && part.versions.includes(version!)),
        `${name} ${version} is missing from credits.json`,
      ).toBe(true);
    }
  });

  it("lists every direct Cargo dependency with its lock-file version", () => {
    const toml = readFileSync(join(root, "src-tauri/Cargo.toml"), "utf8");
    const section = /^\[dependencies\]\s*\n([\s\S]*?)(?=\n\[|$)/m.exec(toml)?.[1] ?? "";
    const names = [...section.matchAll(/^([A-Za-z0-9_-]+)\s*=/gm)].map((match) => match[1]!);
    expect(names.length).toBeGreaterThan(0);

    const lock = readFileSync(join(root, "src-tauri/Cargo.lock"), "utf8");
    const versions = new Map<string, string[]>();
    for (const block of lock.split("[[package]]").slice(1)) {
      const name = /^name\s*=\s*"([^"]+)"/m.exec(block)?.[1];
      const version = /^version\s*=\s*"([^"]+)"/m.exec(block)?.[1];
      if (name === undefined || version === undefined) continue;
      versions.set(name, [...(versions.get(name) ?? []), version]);
    }
    for (const name of names) {
      const found = versions.get(name) ?? [];
      expect(found.length, `no Cargo.lock version for ${name}`).toBeGreaterThan(0);
      expect(
        found.some((version) =>
          credits.parts.some((part) => part.name === name && part.versions.includes(version)),
        ),
        `${name} ${found.join(", ")} is missing from credits.json`,
      ).toBe(true);
    }
  });

  it("gives every part at least one non-empty license text", () => {
    for (const part of credits.parts) {
      expect(part.texts.length, `${part.name} has no text index`).toBeGreaterThan(0);
      expect(
        part.texts.some((index) => {
          const text = credits.texts[index];
          return typeof text === "string" && text.trim().length > 0;
        }),
        `${part.name} has no non-empty license text`,
      ).toBe(true);
    }
  });
});
