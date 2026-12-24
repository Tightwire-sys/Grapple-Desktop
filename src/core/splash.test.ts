import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { APP_VERSION } from "./config";
import { splashLine } from "./splash";

const root = join(__dirname, "../..");

describe("the splash's themed line (stage 33 B2)", () => {
  it("has exactly three lines at the right progress ranges", () => {
    expect(splashLine(0)).toBe("Coiling rope…");
    expect(splashLine(0.399)).toBe("Coiling rope…");
    expect(splashLine(0.4)).toBe("Checking the knots…");
    expect(splashLine(0.799)).toBe("Checking the knots…");
    expect(splashLine(0.8)).toBe("Ready to throw");
    expect(splashLine(1)).toBe("Ready to throw");
  });

  it("reads the version from package.json and the manifests agree", () => {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
      version: string;
    };
    const tauri = JSON.parse(readFileSync(join(root, "src-tauri/tauri.conf.json"), "utf8")) as {
      version: string;
    };
    const cargo = readFileSync(join(root, "src-tauri/Cargo.toml"), "utf8");
    const cargoVersion = /^version\s*=\s*"([^"]+)"/m.exec(cargo)?.[1];
    expect(APP_VERSION).toBe(pkg.version);
    expect(tauri.version).toBe(pkg.version);
    expect(cargoVersion).toBe(pkg.version);
    expect(`Grapple ${APP_VERSION}`).toBe("Grapple 0.1.0");
  });
});
