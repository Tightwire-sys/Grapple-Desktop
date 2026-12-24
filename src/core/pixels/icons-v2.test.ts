import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { ICONS_V2 } from "./icons-v2";
import { ICON_CHANNEL_FILL } from "./rects";

const manifest = JSON.parse(
  readFileSync(`${process.cwd()}/assets/pixel-pack/icons-v2-manifest.json`, "utf8"),
) as { icons: Record<string, { grid: string[] }> };

const redraws = JSON.parse(
  readFileSync(`${process.cwd()}/docs/prototypes/icons/redraws.json`, "utf8"),
) as Record<string, string[]>;

const branch = JSON.parse(
  readFileSync(`${process.cwd()}/docs/prototypes/readout/branch-16.json`, "utf8"),
) as { grid: string[] };

const helper = JSON.parse(
  readFileSync(`${process.cwd()}/docs/prototypes/readout/helper-16.json`, "utf8"),
) as { grid: string[] };

const trajectory = JSON.parse(
  readFileSync(`${process.cwd()}/docs/prototypes/readout/trajectory-16.json`, "utf8"),
) as { "trajectory-16": string[] };

const stop = JSON.parse(
  readFileSync(`${process.cwd()}/docs/prototypes/readout/stop-16.json`, "utf8"),
) as { grid: string[] };

const ask = JSON.parse(
  readFileSync(`${process.cwd()}/docs/prototypes/readout/ask-16.json`, "utf8"),
) as { grid: string[] };

describe("the owner's second icon set", () => {
  it("ports exactly the icons this stage uses", () => {
    expect(Object.keys(ICONS_V2).sort()).toEqual([
      "ask-16",
      "branch-16",
      "helper-16",
      "image-16",
      "memory-16",
      "model-16",
      "new-chat-16",
      "new-folder-16",
      "new-tab-16",
      "provider-cloud-16",
      "provider-local-16",
      "receipt-16",
      "stop-16",
      "throw-16",
      "trajectory-16",
      "trash-full-16",
      "view-desktop-16",
      "view-list-16",
    ]);
  });

  for (const id of Object.keys(ICONS_V2)) {
    it(`${id} matches its golden grid character for character`, () => {
      // The owner's stage 17 redraw wins over the manifest for this one icon.
      const grid =
        id === "new-tab-16"
          ? redraws["new-tab-16"]
          : id === "trajectory-16"
            ? trajectory["trajectory-16"]
            : id === "helper-16"
              ? helper.grid
              : id === "stop-16"
                ? stop.grid
                : id === "ask-16"
                  ? ask.grid
                  : (manifest.icons[id]?.grid ?? manifest.icons[`${id}.svg`]?.grid);
      expect(grid, `no golden grid for ${id}`).toBeTruthy();
      expect(ICONS_V2[id as keyof typeof ICONS_V2]).toEqual(grid);
    });
  }

  it("branch-16 uses the PM's colored grid", () => {
    expect(ICONS_V2["branch-16"]).toEqual(branch.grid);
  });

  it("helper-16 uses the PM's colored grid", () => {
    expect(ICONS_V2["helper-16"]).toEqual(helper.grid);
  });

  it("stop-16 uses the PM's grid", () => {
    expect(ICONS_V2["stop-16"]).toEqual(stop.grid);
  });

  it("ask-16 uses the PM's grid", () => {
    expect(ICONS_V2["ask-16"]).toEqual(ask.grid);
  });

  it("maps every channel letter to a token", () => {
    expect(ICON_CHANNEL_FILL).toEqual({
      A: "var(--accent)",
      "1": "var(--icon-1)",
      "2": "var(--icon-2)",
      H: "var(--icon-hi)",
      P: "var(--icon-paper)",
      K: "var(--icon-ink)",
      F: "var(--text-faint)",
      G: "var(--ok)",
    });
  });
});
