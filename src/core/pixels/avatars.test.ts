import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  AVATAR_BY_ID,
  AVATAR_FAMILY_ORDER,
  GRAPPLE_AVATARS,
  avatarById,
  avatarsByFamily,
} from "./avatars";

interface PackAvatar {
  id: string;
  name: string;
  family: string;
  badgeBg: string;
  rects: Array<[number, number, number, number, string]>;
}

function packAvatars(): PackAvatar[] {
  const text = readFileSync(`${process.cwd()}/assets/profile-avatars/grapple-avatars.ts`, "utf8");
  const marker = "export const GRAPPLE_AVATARS: readonly GrappleAvatar[] = ";
  const start = text.indexOf(marker) + marker.length;
  const end = text.indexOf(";\n\nexport const AVATAR_BY_ID", start);
  return JSON.parse(text.slice(start, end)) as PackAvatar[];
}

function colorTokens(): Map<string, string> {
  const map = new Map<string, string>();
  let next = 1;
  for (const avatar of packAvatars()) {
    for (const color of [avatar.badgeBg, ...avatar.rects.map((rect) => rect[4])]) {
      if (color.startsWith("var(")) continue;
      if (!map.has(color)) map.set(color, `var(--avatar-${next++})`);
    }
  }
  return map;
}

describe("the ported profile avatars", () => {
  it("ports all 40 avatars with Hooky first in the grapple family", () => {
    expect(GRAPPLE_AVATARS).toHaveLength(40);
    expect(Object.keys(AVATAR_BY_ID)).toHaveLength(40);
    expect(AVATAR_FAMILY_ORDER).toEqual([
      "grapple",
      "aliens",
      "critters",
      "animals",
      "spirits",
    ]);
    const grapple = avatarsByFamily("grapple");
    expect(grapple).toHaveLength(8);
    expect(grapple[0]?.name).toBe("Hooky");
    expect(grapple[0]?.id).toBe("grapple_hookling");
    expect(grapple.map((avatar) => avatar.name)).toEqual([
      "Hooky",
      "Volty",
      "Aurum",
      "Slippy",
      "Folio",
      "Shieldy",
      "Llamie",
      "Peeker",
    ]);
    expect(avatarById("grapple_pro_crown")?.name).toBe("Aurum");
  });

  it("matches the pack: rectangle count, first and last rectangles, ids and names", () => {
    const pack = packAvatars();
    const tokens = colorTokens();
    expect(tokens.size).toBe(158);
    expect(GRAPPLE_AVATARS).toHaveLength(pack.length);

    for (let index = 0; index < pack.length; index += 1) {
      const source = pack[index] as PackAvatar;
      const ported = GRAPPLE_AVATARS[index];
      expect(ported?.id).toBe(source.id);
      expect(ported?.name).toBe(source.name);
      expect(ported?.family).toBe(source.family);
      expect(ported?.rects.length).toBe(source.rects.length);
      const convert = (fill: string) =>
        fill.startsWith("var(") ? fill : tokens.get(fill) ?? fill;
      const first = source.rects[0] as [number, number, number, number, string];
      const last = source.rects[source.rects.length - 1] as [
        number,
        number,
        number,
        number,
        string,
      ];
      expect(ported?.rects[0]).toEqual([
        first[0],
        first[1],
        first[2],
        first[3],
        convert(first[4]),
      ]);
      expect(ported?.rects[ported.rects.length - 1]).toEqual([
        last[0],
        last[1],
        last[2],
        last[3],
        convert(last[4]),
      ]);
      expect(ported?.badgeBg).toBe(convert(source.badgeBg));
      for (const rect of ported?.rects ?? []) {
        expect(rect[4] === "" || rect[4].startsWith("var(--avatar-") || rect[4].startsWith("var(--px-")).toBe(
          true,
        );
      }
    }
  });

  it("uses no fixed hex colors in the port", () => {
    const text = readFileSync(`${process.cwd()}/src/core/pixels/avatars.ts`, "utf8");
    expect(text).not.toMatch(/#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})\b/);
    expect(text).not.toContain("toAvatarSvgString");
    expect(text).not.toContain("renderAvatar");
  });

  it("defines all 158 avatar tokens once in :root and every px token used", () => {
    const css = readFileSync(`${process.cwd()}/src/ui/styles/tokens.css`, "utf8");
    const root = /(?:^|\n)\s*:root\s*\{([\s\S]*?)\n\}/.exec(css)?.[1] ?? "";
    const tokens = colorTokens();
    for (let index = 1; index <= 158; index += 1) {
      expect(root).toContain(`--avatar-${index}:`);
    }
    for (const token of tokens.values()) {
      expect(root).toContain(`${token.slice("var(".length, -1)}:`);
    }
    for (const name of ["pro", "pro-hi", "pro-lo", "ok-hi", "ok-lo", "line2", "surface"]) {
      expect(css).toContain(`--px-${name}:`);
    }
  });
});
