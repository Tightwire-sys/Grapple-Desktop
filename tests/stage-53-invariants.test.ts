import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const css = readFileSync(join(process.cwd(), "src/ui/styles/tokens.css"), "utf8");

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? filesUnder(join(dir, entry.name)) : [join(dir, entry.name)],
  );
}

describe("stage 53: band ink token", () => {
  it("defines --band-ink for light and dark", () => {
    expect(css).toContain("--theme-light-band-ink: #ffffff;");
    expect(css).toContain("--theme-dark-band-ink: #0b0e12;");
    expect(css.match(/--band-ink:\s*var\(--theme-light-band-ink\);/g) ?? []).toHaveLength(1);
    expect(css.match(/--band-ink:\s*var\(--theme-dark-band-ink\);/g) ?? []).toHaveLength(2);
  });
});

describe("stage 53 fix: attachment icons", () => {
  it("leaves no .rd-attach-kind in src/", () => {
    const hits = filesUnder(join(process.cwd(), "src")).filter((file) =>
      readFileSync(file, "utf8").includes("rd-attach-kind"),
    );
    expect(hits).toEqual([]);
  });
});
