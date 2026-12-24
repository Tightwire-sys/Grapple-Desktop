import { describe, expect, it } from "vitest";
import { matchCommands, matchSkills, slashQuery } from "./commands";
import {
  buildConversationSkills,
  buildSkills,
  SKILL_HEADER,
  skillsListText,
  uniqueSkillFolder,
} from "./skills";
import type { RawSkillEntry } from "./skills";
import { commitPreparedSaveSkill, prepareSaveSkillTool } from "./tools/execute";
import type { ToolHost } from "./tools/execute";

function rawSkill(
  folder: string,
  text: string,
  files: string[] = [],
  cloud = false,
): RawSkillEntry {
  return { folder, text, files, cloud };
}

function baseHost(overrides: Partial<ToolHost> = {}): ToolHost {
  return {
    list: async () => [],
    read: async () => "",
    write: async () => {},
    trash: async () => "t",
    undoPut: async () => {},
    undoGet: async () => "",
    skillsWrite: async () => {},
    permission: async () => "allow",
    ...overrides,
  };
}

describe("stage 85 fixes", () => {
  it("adds the / sentence to the skills heading", () => {
    expect(SKILL_HEADER).toBe(
      "Skills the person has added. When a request fits one, load it with load_skill before you start, then follow it. If a message starts with / and a skill's name, the person is asking for that skill.",
    );
  });

  it("sends no list and no skills when every skill is still in iCloud", () => {
    const cloudOnly = buildSkills(
      [rawSkill("cloudy", "", [], true)],
      [],
    );
    expect(skillsListText(cloudOnly)).toBeNull();
    expect(buildConversationSkills(cloudOnly)).toBeUndefined();

    const mixed = buildSkills(
      [
        rawSkill("cloudy", "", [], true),
        rawSkill("plain", "---\nname: plain\ndescription: Does a thing.\n---\nBody"),
      ],
      [],
    );
    const conversation = buildConversationSkills(mixed)!;
    expect(conversation.listed).toBe(1);
    expect(conversation.cloud).toBe(1);
    expect(conversation.text).toBe(`${SKILL_HEADER}\n- plain: Does a thing.`);
  });

  it("uses the next free folder name for skills", () => {
    expect(uniqueSkillFolder("Trip Packing", [])).toBe("trip-packing");
    expect(uniqueSkillFolder("Trip Packing", ["trip-packing"])).toBe("trip-packing-2");
    expect(uniqueSkillFolder("Trip Packing", ["trip-packing", "trip-packing-2"])).toBe(
      "trip-packing-3",
    );
  });

  it("enables a saved skill through the host", async () => {
    const enabled: string[] = [];
    const writes: Array<{ folder: string; contents: string }> = [];
    const host = baseHost({
      skillsList: async () => [],
      skillsOff: () => [],
      skillsWrite: async (folder, contents) => {
        writes.push({ folder, contents });
      },
      skillsEnable: (folder) => {
        enabled.push(folder);
      },
    });
    const prepared = await prepareSaveSkillTool(
      { name: "trip-packing", description: "Packs a bag.", instructions: "Pack light." },
      host,
    );
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    const committed = await commitPreparedSaveSkill(prepared, host, "undo-1");
    expect(committed.state).toBe("done");
    expect(writes).toHaveLength(1);
    expect(enabled).toEqual(["trip-packing"]);

    const conflictEnabled: string[] = [];
    const conflictHost = baseHost({
      skillsList: async () => [],
      skillsOff: () => [],
      skillsWrite: async () => ({ conflict: "conflict.md" }),
      skillsEnable: (folder) => {
        conflictEnabled.push(folder);
      },
    });
    const failed = await prepareSaveSkillTool(
      { name: "trip-packing", description: "Packs a bag.", instructions: "Pack light." },
      conflictHost,
    );
    expect(failed.ok).toBe(true);
    if (!failed.ok) return;
    const conflict = await commitPreparedSaveSkill(failed, conflictHost, "undo-2");
    expect(conflict.state).toBe("error");
    expect(conflictEnabled).toEqual([]);
  });

  it("tells save_skill the real reason a skill can't be used", async () => {
    const cloud = baseHost({
      skillsList: async () => [rawSkill("cloudy", "", [], true)],
      skillsOff: () => [],
    });
    const cloudResult = await prepareSaveSkillTool(
      { name: "cloudy", description: "d", instructions: "i" },
      cloud,
    );
    expect(cloudResult.ok).toBe(false);
    if (!cloudResult.ok) {
      expect(cloudResult.result.content.toLowerCase()).toContain("icloud");
      expect(cloudResult.result.content).not.toMatch(/is off/i);
    }

    const noDescription = baseHost({
      skillsList: async () => [rawSkill("nodesc", "---\nname: nodesc\n---\nBody")],
      skillsOff: () => [],
    });
    const descResult = await prepareSaveSkillTool(
      { name: "nodesc", description: "d", instructions: "i" },
      noDescription,
    );
    expect(descResult.ok).toBe(false);
    if (!descResult.ok) {
      expect(descResult.result.content.toLowerCase()).toContain("description");
      expect(descResult.result.content).not.toMatch(/is off/i);
    }

    const duplicate = baseHost({
      skillsList: async () => [
        rawSkill("a", "---\nname: dupe\ndescription: First.\n---\nA"),
        rawSkill("b", "---\nname: dupe\ndescription: Second.\n---\nB"),
      ],
      skillsOff: () => [],
    });
    const dupResult = await prepareSaveSkillTool(
      { name: "dupe", description: "d", instructions: "i" },
      duplicate,
    );
    expect(dupResult.ok).toBe(false);
    if (!dupResult.ok) {
      expect(dupResult.result.content.toLowerCase()).toContain("share the name");
      expect(dupResult.result.content).not.toMatch(/is off/i);
    }

    const off = baseHost({
      skillsList: async () => [rawSkill("off-one", "---\nname: off-one\ndescription: Off.\n---\nBody")],
      skillsOff: () => ["off-one"],
    });
    const offResult = await prepareSaveSkillTool(
      { name: "off-one", description: "d", instructions: "i" },
      off,
    );
    expect(offResult.ok).toBe(false);
    if (!offResult.ok) {
      expect(offResult.result.content).toContain("Settings");
      expect(offResult.result.content.toLowerCase()).toContain("turn it on");
    }
  });
});

describe("stage 85: / matching", () => {
  const skills = buildSkills(
    [
      rawSkill(
        "meeting-notes",
        "---\nname: meeting-notes\ndescription: Turns a rough transcript into notes.\n---\nBody",
      ),
      rawSkill(
        "plain-english",
        "---\nname: plain-english\ndescription: Chat helper for rewriting text.\n---\nBody",
      ),
      rawSkill("my_skill", "---\nname: my_skill\ndescription: Uses an underscore.\n---\nBody"),
      rawSkill("new", "---\nname: new\ndescription: A skill named like a command.\n---\nBody"),
      rawSkill("off-one", "---\nname: off-one\ndescription: Off.\n---\nBody"),
    ],
    ["off-one"],
  );

  it("reads only a whole prompt that starts with / and has no spaces", () => {
    expect(slashQuery("/")).toBe("");
    expect(slashQuery("/mo")).toBe("mo");
    expect(slashQuery("/meeting-notes")).toBe("meeting-notes");
    expect(slashQuery("/usr/bin")).toBe("usr/bin");
    expect(slashQuery("/mo x")).toBeNull();
    expect(slashQuery("hello /")).toBeNull();
    expect(slashQuery("/ ")).toBeNull();
    expect(slashQuery("")).toBeNull();
  });

  it("matches commands by name, later name words and words of what they say, ignoring case", () => {
    expect(matchCommands("").map((command) => command.id)).toEqual([
      "new",
      "thread",
      "tab",
      "model",
      "files",
      "compact",
      "export",
      "search",
      "settings",
    ]);
    expect(matchCommands("mo").map((command) => command.id)).toEqual(["model"]);
    expect(matchCommands("chat").map((command) => command.id)).toEqual(["new", "export", "search"]);
    expect(matchCommands("CHAT").map((command) => command.id)).toEqual(["new", "export", "search"]);
    expect(matchCommands("me").map((command) => command.id)).toEqual(["compact"]);
    expect(matchCommands("usr/bin")).toEqual([]);

    expect(matchCommands("new").map((command) => command.id)).toEqual([
      "new",
      "thread",
      "tab",
    ]);
    expect(matchCommands("settings").map((command) => command.id)).toEqual(["settings"]);
  });

  it("matches skills by name only, keeps only usable ones, and sorts by rank then name", () => {
    expect(matchSkills("me", skills).map((skill) => skill.name)).toEqual(["meeting-notes"]);
    expect(matchSkills("MEETING", skills).map((skill) => skill.name)).toEqual(["meeting-notes"]);
    expect(matchSkills("notes", skills).map((skill) => skill.name)).toEqual(["meeting-notes"]);
    expect(matchSkills("chat", skills)).toEqual([]);
    expect(matchSkills("one", skills)).toEqual([]);
    expect(matchSkills("", skills).map((skill) => skill.name)).toEqual([
      "meeting-notes",
      "my_skill",
      "new",
      "plain-english",
    ]);
    expect(matchSkills("usr/bin", skills)).toEqual([]);
  });

  it("lists a skill with the same name as a command in both groups", () => {
    expect(matchCommands("new").map((command) => command.id)).toContain("new");
    expect(matchSkills("new", skills).map((skill) => skill.name)).toContain("new");
  });
});
