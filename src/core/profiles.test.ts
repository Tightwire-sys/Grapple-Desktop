import { describe, expect, it } from "vitest";
import {
  DEFAULT_AVATAR_ID,
  addProfile,
  firstProfile,
  parseProfiles,
  profileUpdatesOf,
  removeProfile,
  serializeProfiles,
  suggestRoot,
  updateProfile,
} from "./profiles";
import type { ProfilesFile } from "./profiles";

function twoProfiles(): ProfilesFile {
  const one = firstProfile("/Users/me/Documents/Grapple", "p1");
  return addProfile(one, {
    id: "p2",
    name: "Work",
    avatar: "grapple_hypervolt",
    root: "/Users/me/Documents/Grapple-Work",
  });
}

describe("profiles.json", () => {
  it("parses garbage as null and never throws", () => {
    expect(parseProfiles("{not json")).toBeNull();
    expect(parseProfiles("")).toBeNull();
    expect(parseProfiles("null")).toBeNull();
    expect(parseProfiles(JSON.stringify({ version: 2, active: "a", profiles: [] }))).toBeNull();
    expect(
      parseProfiles(JSON.stringify({ version: 1, active: "a", profiles: [{ id: "a" }] })),
    ).toBeNull();
  });

  it("round-trips a good file", () => {
    const file = twoProfiles();
    const text = serializeProfiles(file);
    expect(parseProfiles(text)).toEqual(file);
    expect(text.endsWith("\n")).toBe(true);
  });

  it("makes Personal with Hooky and the given root", () => {
    const file = firstProfile("/Users/me/Documents/Grapple");
    expect(file.version).toBe(1);
    expect(file.profiles).toHaveLength(1);
    expect(file.profiles[0]).toMatchObject({
      name: "Personal",
      avatar: DEFAULT_AVATAR_ID,
      root: "/Users/me/Documents/Grapple",
    });
    expect(file.profiles[0]?.avatar).toBe("grapple_hookling");
    expect(file.active).toBe(file.profiles[0]?.id);
  });

  it("adds, updates and removes profiles", () => {
    const file = twoProfiles();
    expect(file.profiles.map((profile) => profile.name)).toEqual(["Personal", "Work"]);

    const renamed = updateProfile(file, "p2", { name: "Studio", avatar: "grapple_receipt" });
    expect(renamed.profiles[1]).toMatchObject({
      name: "Studio",
      avatar: "grapple_receipt",
      root: "/Users/me/Documents/Grapple-Work",
    });
    expect(renamed.profiles[1]?.id).toBe("p2");
    expect(file.profiles[1]?.name).toBe("Work");

    const removed = removeProfile(file, "p2");
    expect(removed?.profiles.map((profile) => profile.id)).toEqual(["p1"]);
    expect(removed?.active).toBe("p1");
  });

  it("refuses to remove the last profile or the active one", () => {
    const one = firstProfile("/Users/me/Documents/Grapple", "p1");
    expect(removeProfile(one, "p1")).toBeNull();

    const two = twoProfiles();
    expect(removeProfile(two, "p1")).toBeNull();
    expect(removeProfile(two, "missing")).toBeNull();
    expect(removeProfile(two, "p2")?.profiles).toHaveLength(1);
  });

  it("stores and parses lastIntro at the top level, tolerantly", () => {
    const file: ProfilesFile = { ...twoProfiles(), lastIntro: "seven-hook" };
    const text = serializeProfiles(file);
    expect(parseProfiles(text)?.lastIntro).toBe("seven-hook");
    expect(parseProfiles(text)?.profiles).toEqual(file.profiles);

    const plain = serializeProfiles(twoProfiles());
    expect(plain).not.toContain("lastIntro");
    expect(parseProfiles(plain)?.lastIntro).toBeUndefined();

    for (const bad of [42, null, "", "  ", ["seven-hook"], { id: "x" }]) {
      const raw = JSON.parse(text) as Record<string, unknown>;
      raw.lastIntro = bad;
      expect(parseProfiles(JSON.stringify(raw))?.lastIntro).toBeUndefined();
    }
  });

  it("stores and parses updates at the top level, tolerantly", () => {
    const updates = { auto: false, lastCheckedAt: 123456 };
    const file: ProfilesFile = { ...twoProfiles(), updates };
    const text = serializeProfiles(file);
    expect(parseProfiles(text)?.updates).toEqual(updates);
    expect(parseProfiles(text)?.profiles).toEqual(file.profiles);
    expect(profileUpdatesOf(parseProfiles(text)!)).toEqual(updates);
    expect(addProfile(file, { ...twoProfiles().profiles[0]!, id: "p3", name: "Third" }).updates).toEqual(updates);
    expect(updateProfile(file, "p2", { name: "Studio" }).updates).toEqual(updates);
    expect(removeProfile(file, "p2")?.updates).toEqual(updates);

    const plain = serializeProfiles(twoProfiles());
    expect(plain).not.toContain("updates");
    expect(parseProfiles(plain)?.updates).toBeUndefined();
    expect(profileUpdatesOf(parseProfiles(plain)!)).toEqual({
      auto: true,
      lastCheckedAt: null,
    });

    for (const bad of [42, null, "", [], { id: "x" }, { auto: "no", lastCheckedAt: "no" }]) {
      const raw = JSON.parse(text) as Record<string, unknown>;
      raw.updates = bad;
      expect(parseProfiles(JSON.stringify(raw))?.updates).toBeUndefined();
      expect(profileUpdatesOf(parseProfiles(JSON.stringify(raw))!)).toEqual({
        auto: true,
        lastCheckedAt: null,
      });
    }
  });

  it("suggests a Documents/Grapple-<Name> folder cleaned for the file system", () => {
    expect(suggestRoot("/Users/me/Documents", "Work")).toBe(
      "/Users/me/Documents/Grapple-Work",
    );
    expect(suggestRoot("/Users/me/Documents/", "Work / Play")).toBe(
      "/Users/me/Documents/Grapple-Work Play",
    );
    expect(suggestRoot("~/Documents", 'A:B*C?D"E<F>G|H\\I')).toBe(
      "~/Documents/Grapple-ABCDEFGHI",
    );
    expect(suggestRoot("/Users/me/Documents", "   ")).toBe(
      "/Users/me/Documents/Grapple",
    );
  });
});
