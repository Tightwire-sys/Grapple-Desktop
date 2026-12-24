import { describe, expect, it } from "vitest";
import { parseSettingsFile, serializeSettingsFile } from "./settings-file";

describe("the per-profile settings file", () => {
  it("round-trips version 1 values", () => {
    const file = {
      version: 1 as const,
      values: {
        appearance: "light",
        wallpaper: "topo",
        tabs: '{"version":1,"tabs":[],"activeId":null}',
        panes: '{"left":260,"right":300,"open":true}',
        homeSplit: "55",
        lastModel: '{"provider":"demo","id":"grapple-demo"}',
      },
    };
    const text = serializeSettingsFile(file);
    expect(parseSettingsFile(text)).toEqual(file);
    expect(text.endsWith("\n")).toBe(true);
  });

  it("is tolerant of garbage and keeps only string values", () => {
    expect(parseSettingsFile("{not json")).toEqual({ version: 1, values: {} });
    expect(parseSettingsFile("null")).toEqual({ version: 1, values: {} });
    expect(
      parseSettingsFile(
        JSON.stringify({ version: 1, values: { appearance: "dark", bad: 4, maybe: null } }),
      ),
    ).toEqual({ version: 1, values: { appearance: "dark" } });
    expect(parseSettingsFile(JSON.stringify({ version: 9, values: { appearance: "dark" } }))).toEqual(
      { version: 1, values: {} },
    );
  });
});
