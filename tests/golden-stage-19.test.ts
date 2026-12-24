import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { GOLDEN_CASES, goldenText, runGolden } from "./golden-stage-19";

const dir = join(process.cwd(), "tests/fixtures/golden-stage-19");

describe("every provider stays byte-identical (stage 19 rule 50)", () => {
  for (const spec of GOLDEN_CASES) {
    it(`${spec.name}: request bodies, receipts and the chat file match the golden`, async () => {
      const expected = readFileSync(join(dir, `${spec.name}.json`), "utf8");
      const golden = await runGolden(spec);
      expect(goldenText(golden), `${spec.name} drifted from its stage 19 golden`).toBe(expected);
    });
  }
});
