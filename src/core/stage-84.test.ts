import { describe, expect, it } from "vitest";
import {
  buildSkills,
  hasScripts,
  isSkillNameValid,
  parseSkill,
  skillsListText,
  writeSkillFile,
} from "./skills";
import type { RawSkillEntry } from "./skills";
import { buildSearchChat, searchChats } from "./chat-search";
import type { ChatFile } from "./chat-file";
import {
  LOAD_SKILL_DEFINITION,
  TOOL_DEFINITIONS,
  TOOL_NAMES,
  toolsFor,
} from "./tools/definitions";
import { conversationSystemText, systemText } from "./about";
import { prefixChangeReasons, prefixForConversation } from "./prefix";
import { runReply } from "./run-reply";
import type { ReplyDeps } from "./run-reply";
import type { SendEvent, SendRequest } from "./providers/send-events";
import type { Conversation, Message, Receipt, ToolRoundView } from "./types";
import {
  commitPreparedSaveSkill,
  executeLoadSkillTool,
  parseSkillUndo,
  prepareSaveSkillTool,
} from "./tools/execute";
import type { ToolHost } from "./tools/execute";
import {
  stepsLabel,
  stepName,
  stepState,
  stepVerb,
  pendingWriteTitle,
} from "./tools/steps";
import { toolLabel } from "./tools/labels";
import { parseResult } from "./tools/envelope";
import type { StreamEvent } from "./providers/anthropic-stream";

const NOW = "2026-12-22T10:00:00.000Z";
const encoder = new TextEncoder();

function rawSkill(
  folder: string,
  text: string,
  files: string[] = [],
  cloud = false,
): RawSkillEntry {
  return { folder, text, files, cloud };
}

describe("stage 83 fixes", () => {
  it("search uses the chat's file name instead of the stored title", () => {
    const file: ChatFile = {
      grapple: 2,
      id: "chat-1",
      title: "Stale stored title",
      createdAt: NOW,
      updatedAt: NOW,
      threads: [
        {
          id: "main",
          name: "main",
          head: "m2",
          forkedFrom: null,
          model: { provider: "anthropic", id: "claude-opus-5-5" },
          createdAt: NOW,
          updatedAt: NOW,
        },
      ],
      messages: [
        { id: "m1", parentId: null, role: "user", text: "Hello", createdAt: NOW },
        { id: "m2", parentId: "m1", role: "assistant", text: "Hi", createdAt: NOW },
      ],
      receipts: {},
    };
    const searchChat = buildSearchChat(file, {
      path: "Project/Real name.grapple.json",
      folder: "Project",
      updatedAt: 10,
    });
    expect(searchChat.title).toBe("Real name");
    expect(searchChats([searchChat], "real name").chats).toHaveLength(1);
    expect(searchChats([searchChat], "stale stored").chats).toHaveLength(0);
  });
});

describe("stage 84: reading SKILL.md", () => {
  it("reads plain, quoted, folded and literal front matter values, keeping colons", () => {
    const plain = parseSkill(
      "---\nname: meeting-notes\ndescription: Turns notes: rough to short\nlicense: MIT\n---\n# Notes\nBody",
      "folder",
    );
    expect(plain.name).toBe("meeting-notes");
    expect(plain.description).toBe("Turns notes: rough to short");
    expect(plain.body).toBe("# Notes\nBody");

    const quoted = parseSkill(
      '---\nname: "quoted-name"\ndescription: "He said \\"hi\\": and left"\n---\nBody',
      "folder",
    );
    expect(quoted.name).toBe("quoted-name");
    expect(quoted.description).toBe('He said "hi": and left');

    const single = parseSkill("---\nname: 'one'\ndescription: 'It''s fine'\n---\nBody", "folder");
    expect(single.description).toBe("It's fine");

    const folded = parseSkill(
      "---\nname: folded\ndescription: >\n  First line\n  second line\n\n  new paragraph\n---\nBody",
      "folder",
    );
    expect(folded.description).toBe("First line second line new paragraph");
    expect(folded.body).toBe("Body");

    const literal = parseSkill(
      "---\nname: literal\ndescription: |\n  First line\n  second line\n---\nBody",
      "folder",
    );
    expect(literal.description).toBe("First line second line");

    const continued = parseSkill(
      "---\nname: long\ndescription: first part\n  second part\n---\nBody",
      "folder",
    );
    expect(continued.description).toBe("first part second part");
  });

  it("handles Windows line endings, missing fields, long fields and ignores other fields", () => {
    const win = parseSkill(
      "---\r\nname: windows\r\ndescription: works on Windows\r\n---\r\n# Heading\r\nBody\r\n",
      "folder",
    );
    expect(win.name).toBe("windows");
    expect(win.description).toBe("works on Windows");
    expect(win.body).toBe("# Heading\nBody\n");

    const missing = parseSkill("---\nlicense: MIT\n---\nDo it", "my-folder");
    expect(missing.name).toBe("my-folder");
    expect(missing.description).toBe("");
    expect(missing.body).toBe("Do it");

    const longName = "N".repeat(80);
    const longDesc = "d".repeat(2000);
    const long = parseSkill(`---\nname: ${longName}\ndescription: ${longDesc}\n---\nBody`, "f");
    expect(long.name).toBe("N".repeat(64));
    expect(long.description).toBe("d".repeat(1024));

    const allowed = parseSkill(
      "---\nname: x\ndescription: y\nallowed-tools: Bash(*)\n---\nBody",
      "f",
    );
    expect(allowed.name).toBe("x");
    expect(allowed.description).toBe("y");
  });

  it("marks duplicates by folder order, cloud, missing description, and sorts by name", () => {
    const raw = [
      rawSkill("b", "---\nname: same\ndescription: second\n---\nB"),
      rawSkill("a", "---\nname: same\ndescription: first\n---\nA"),
      rawSkill("c", "---\nname: Cloudy\ndescription: in cloud\n---\n", [], true),
      rawSkill("d", "---\nname: nodesc\n---\nBody"),
      rawSkill("e", "---\nname: zebra\ndescription: Z\n---\nZ"),
    ];
    const skills = buildSkills(raw, []);
    const byFolder = Object.fromEntries(skills.map((skill) => [skill.folder, skill]));
    expect(byFolder.a?.problem).toBeUndefined();
    expect(byFolder.b?.problem).toBe("duplicate");
    expect(byFolder.c?.problem).toBe("icloud");
    expect(byFolder.d?.problem).toBe("no-description");
    expect(byFolder.e?.on).toBe(true);
    expect(byFolder.b?.on).toBe(false);
    expect(byFolder.c?.on).toBe(false);
    expect(byFolder.d?.on).toBe(false);
    const text = skillsListText(skills)!;
    expect(text).toBe(
      "Skills the person has added. When a request fits one, load it with load_skill before you start, then follow it. If a message starts with / and a skill's name, the person is asking for that skill.\n- same: first\n- zebra: Z",
    );
  });

  it("turns skills off by folder and detects scripts", () => {
    const raw = [rawSkill("alpha", "---\nname: alpha\ndescription: A\n---\nA")];
    expect(buildSkills(raw, ["alpha"])[0]?.on).toBe(false);
    expect(hasScripts(["references/template.md"])).toBe(false);
    expect(hasScripts(["scripts/run.py"])).toBe(true);
    expect(hasScripts(["run.sh"])).toBe(true);
  });

  it("validates save_skill names and writes quoted descriptions preserving other fields", () => {
    expect(isSkillNameValid("meeting-notes")).toBe(true);
    expect(isSkillNameValid("Meeting")).toBe(false);
    expect(isSkillNameValid("-bad")).toBe(false);
    expect(isSkillNameValid("bad--name")).toBe(false);
    expect(isSkillNameValid("a".repeat(65))).toBe(false);

    const fresh = writeSkillFile({
      name: "trip-packing",
      description: 'Makes a list: "pack" small.',
      instructions: "# Trip\n\nPack.",
    });
    expect(fresh).toBe(
      '---\nname: trip-packing\ndescription: "Makes a list: \\"pack\\" small."\n---\n# Trip\n\nPack.',
    );
    expect(parseSkill(fresh, "trip-packing").description).toBe('Makes a list: "pack" small.');

    const old = "---\nname: trip-packing\ndescription: old\nlicense: MIT\nallowed-tools: Read\n---\nOld body";
    const changed = writeSkillFile({
      name: "trip-packing",
      description: "New: description",
      instructions: "New body",
      previousText: old,
    });
    expect(changed).toContain("license: MIT");
    expect(changed).toContain("allowed-tools: Read");
    expect(changed).toContain('description: "New: description"');
    expect(changed.endsWith("New body")).toBe(true);
    expect(parseSkill(changed, "x").description).toBe("New: description");
  });
});

function skillConversation(overrides: Partial<Conversation> = {}): Conversation {
  const raw = [
    rawSkill(
      "meeting-notes",
      "---\nname: meeting-notes\ndescription: Turns a transcript into notes.\n---\n# Meeting notes\n\n1. Read it.",
      ["references/template.md", "scripts/totals.py"],
    ),
    rawSkill("plain-english", "---\nname: plain-english\ndescription: Simplifies text.\n---\nShort sentences."),
  ];
  const skills = buildSkills(raw, []);
  const on = skills.filter((skill) => skill.on);
  const text = skillsListText(on)!;
  const message: Message = { id: "u1", role: "user", text: "Hi", createdAt: NOW };
  return {
    id: "c1",
    title: "Chat",
    model: { provider: "anthropic", id: "claude-haiku-5-5" },
    tools: { files: true },
    projectName: "Chats",
    messages: [message],
    skills: {
      listed: on.length,
      cloud: 0,
      text,
      skills: skills.map((skill) => ({
        folder: skill.folder,
        name: skill.name,
        description: skill.description,
        body: skill.body,
        text: skill.text,
        files: skill.files,
        scripts: hasScripts(skill.files),
        on: skill.on,
      })),
    },
    ...overrides,
  };
}

function sseText(text: string): string {
  return [
    `event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","usage":{"input_tokens":5}}}\n\n`,
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
    `event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":${JSON.stringify(text)}}}\n\n`,
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":2}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ].join("");
}

function toolSse(name: string, input: unknown): string {
  const json = JSON.stringify(input);
  return [
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","usage":{"input_tokens":5}}}\n\n',
    `event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_1","name":${JSON.stringify(name)},"input":{}}}\n\n`,
    `event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":${JSON.stringify(json)}}}\n\n`,
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":2}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ].join("");
}

async function runConversation(
  conversation: Conversation,
  host?: ToolHost,
  streams: string[] = [sseText("ok")],
  permissions: string[] = [],
): Promise<{ receipt: Receipt; bodies: string[]; events: StreamEvent[] }> {
  const bodies: string[] = [];
  const events: StreamEvent[] = [];
  let call = 0;
  let id = 0;
  const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
    bodies.push(request.body);
    onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
    onEvent({ type: "head", status: 200, requestId: "req_1" });
    const stream = streams[Math.min(call, streams.length - 1)] ?? sseText("ok");
    call += 1;
    onEvent({ type: "chunk", bytes: encoder.encode(stream) });
    onEvent({ type: "end" });
  };
  const deps: ReplyDeps = {
    now: () => NOW,
    sleep: async () => {},
    newId: () => `id-${++id}`,
    send,
    ...(host === undefined ? {} : { tools: host }),
  };
  const generator = runReply(conversation, deps);
  for (;;) {
    const next = await generator.next();
    if (next.done) return { receipt: next.value, bodies, events };
    events.push(next.value);
    if (next.value.type === "tool_call") permissions.push(next.value.name);
  }
}

function baseHost(overrides: Partial<ToolHost> = {}): ToolHost {
  return {
    list: async () => [],
    read: async () => "",
    write: async () => {},
    trash: async () => "t",
    undoPut: async () => {},
    undoGet: async () => "",
    permission: async () => "allow",
    ...overrides,
  };
}

describe("stage 84: requests and tools", () => {
  it("puts save_skill right after create_theme and load_skill only when skills are on", () => {
    const names = TOOL_DEFINITIONS.map((tool) => tool.name);
    expect(names.indexOf("save_skill")).toBe(names.indexOf("create_theme") + 1);
    expect(TOOL_NAMES).toContain("save_skill");
    const definition = TOOL_DEFINITIONS.find((tool) => tool.name === "save_skill")!;
    expect(definition.description).toBe(
      "Save a skill: instructions that you and other models can follow in later chats. Use it only when the person asks you to make or change a skill. To change one, read it with load_skill first, then send the whole new text under the same name. Don't use this for facts about the person (remember) or notes (save_note). The person sees and approves the full text before it's saved.",
    );
    const schema = definition.input_schema as {
      properties: Record<string, { description: string }>;
      required: string[];
    };
    expect(Object.keys(schema.properties)).toEqual(["name", "description", "instructions"]);
    expect(schema.required).toEqual(["name", "description", "instructions"]);
    expect(schema.properties.name?.description).toBe(
      "Lowercase words joined by hyphens, such as meeting-notes.",
    );
    expect(schema.properties.description?.description).toBe(
      "One or two sentences: what the skill does and when to use it.",
    );
    expect(schema.properties.instructions?.description).toBe(
      "The full instructions in Markdown.",
    );

    const noSkills = toolsFor(false).map((tool) => tool.name);
    expect(noSkills).toEqual([
      "list_files",
      "read_file",
      "create_file",
      "create_document",
      "edit_file",
      "update_about",
      "remember",
      "recall",
      "save_note",
      "create_theme",
      "save_skill",
      "search_files",
      "replace_file",
    ]);
    expect(toolsFor(false, { skills: true }).map((tool) => tool.name)).toContain("load_skill");
    expect(toolsFor(false, { helper: true }).map((tool) => tool.name)).not.toContain("load_skill");
    expect(toolsFor(false, { helper: true }).map((tool) => tool.name)).not.toContain("save_skill");
    const memoryOff = toolsFor(false, { memoryOff: true }).map((tool) => tool.name);
    expect(memoryOff).toContain("save_skill");
    expect(memoryOff).not.toContain("save_note");
    expect(LOAD_SKILL_DEFINITION.description).toBe(
      "Read one of the person's skills: its instructions, or a file inside it. Use it when a request fits a skill in the list, before you start. Skills can't give you new abilities: you can't run scripts or commands.",
    );
  });

  it("places the skills list after the tools guide and before memory, and nowhere for helpers", () => {
    const conversation = skillConversation({
      memory: { facts: 1, text: "Memory text" },
      about: { path: "Chats/about.md", text: "About text" },
    });
    const guide = conversationSystemText(conversation, true)!;
    const list = conversation.skills!.text;
    expect(guide.indexOf(list)).toBeGreaterThan(guide.indexOf("You're working inside Grapple"));
    expect(guide.indexOf(list)).toBeLessThan(guide.indexOf("Memory text"));
    expect(guide.indexOf("Memory text")).toBeLessThan(guide.indexOf("About text"));
    expect(systemText("G", "M", "A", list)).toBe(`G\n\n${list}\n\nM\n\nA`);

    const helper = conversationSystemText({ ...conversation, helper: true }, true)!;
    expect(helper).not.toContain("Skills the person has added");
    const noTools = conversationSystemText(conversation, false);
    expect(noTools ?? "").not.toContain("Skills the person has added");
    expect(conversationSystemText({ ...conversation, system: "aside" }, true)).toBe("aside");
  });

  it("sends the same list and tools for every provider, and only save_skill is new with no skills", async () => {
    const conversation = skillConversation();
    const bodies: string[] = [];
    for (const provider of ["anthropic", "deepseek", "openrouter", "ollama"] as const) {
      const model =
        provider === "anthropic"
          ? { provider, id: "claude-haiku-5-5" }
          : provider === "deepseek"
            ? { provider, id: "deepseek-flash" }
            : provider === "openrouter"
              ? { provider, id: "deepseek/deepseek-v4" }
              : { provider, id: "llama3.3:70b" };
      const result = await runConversation({ ...conversation, model }, baseHost());
      const body = JSON.parse(result.bodies[0]!) as {
        system?: string;
        messages: Array<{ role: string; content: unknown }>;
        tools?: Array<{ name?: string; function?: { name: string } }>;
      };
      const system = body.system ?? String(body.messages[0]?.content ?? "");
      expect(system, provider).toContain("Skills the person has added.");
      expect(system, provider).toContain("- meeting-notes: Turns a transcript into notes.");
      const names = (body.tools ?? []).map((tool) => tool.name ?? tool.function?.name);
      expect(names, provider).toContain("load_skill");
      expect(names, provider).toContain("save_skill");
      bodies.push(result.bodies[0]!);
    }

    const noSkills = await runConversation(skillConversation({ skills: undefined }), baseHost());
    const parsed = JSON.parse(noSkills.bodies[0]!) as {
      system?: string;
      tools?: Array<{ name?: string; function?: { name: string } }>;
    };
    expect(parsed.system ?? "").not.toContain("Skills the person has added.");
    const names = (parsed.tools ?? []).map((tool) => tool.name ?? tool.function?.name);
    expect(names).not.toContain("load_skill");
    expect(names).toContain("save_skill");

    const toolsOff = await runConversation({
      ...skillConversation(),
      model: { provider: "anthropic", id: "claude-haiku-5-5" },
      tools: { files: false },
    });
    expect(toolsOff.bodies[0] ?? "").not.toContain("save_skill");
    expect(toolsOff.bodies[0] ?? "").not.toContain("Skills the person has added.");
  });
});

describe("stage 84: load_skill", () => {
  function skillContext() {
    const conversation = skillConversation();
    return conversation.skills!;
  }

  it("returns instructions without front matter, other files, scripts note and line limits", async () => {
    const context = skillContext();
    const host = baseHost({ skillsReadFile: async () => "" });
    const instructions = await executeLoadSkillTool({ name: "meeting-notes" }, context, host);
    expect(instructions.state).toBe("done");
    const parsed = parseResult(instructions.result.content);
    expect(parsed.payload).toContain("# Meeting notes");
    expect(parsed.payload).not.toContain("description:");
    expect(parsed.payload).toContain("references/template.md");
    expect(parsed.payload).toContain("Grapple can't run scripts");
    expect(parsed.meta).toMatch(/lines=1-\d+\/\d+/);

    const file = await executeLoadSkillTool(
      { name: "meeting-notes", file: "references/template.md" },
      context,
      baseHost({ skillsReadFile: async () => "Template line 1\n2" }),
    );
    expect(parseResult(file.result.content).payload).toBe("Template line 1\n2");

    const long = "line ".repeat(1) + "\n" + Array.from({ length: 700 }, (_, i) => `line ${i + 1}`).join("\n");
    const longConversation = skillConversation({
      skills: {
        ...context,
        skills: context.skills.map((skill) =>
          skill.name === "meeting-notes" ? { ...skill, body: long } : skill,
        ),
      },
    });
    const cut = await executeLoadSkillTool(
      { name: "meeting-notes" },
      longConversation.skills!,
      host,
    );
    const cutParsed = parseResult(cut.result.content);
    expect(cutParsed.status).toBe("truncated");
    expect(cutParsed.payload.split("\n")).toHaveLength(500);
    const next = await executeLoadSkillTool(
      { name: "meeting-notes", start_line: 501 },
      longConversation.skills!,
      host,
    );
    expect(parseResult(next.result.content).payload).toContain("line 500");
  });

  it("reports no such skill with names that are on, off skill, no such file, not text and bad paths", async () => {
    const context = skillContext();
    const host = baseHost({ skillsReadFile: async () => "text" });
    const missing = await executeLoadSkillTool({ name: "nope" }, context, host);
    expect(missing.state).toBe("error");
    expect(missing.result.content).toContain("meeting-notes");
    expect(missing.result.content).toContain("plain-english");

    const offContext = {
      ...context,
      skills: [
        ...context.skills.map((skill) => ({ ...skill, on: false })),
        {
          folder: "off-one",
          name: "off-one",
          description: "Off",
          body: "Body",
          text: "---\nname: off-one\ndescription: Off\n---\nBody",
          files: [],
          scripts: false,
          on: false,
        },
      ],
    };
    const off = await executeLoadSkillTool({ name: "off-one" }, offContext, host);
    expect(off.state).toBe("error");
    expect(off.result.content.toLowerCase()).toContain("off");
    expect(off.result.content).toContain("Settings");

    const noFile = await executeLoadSkillTool(
      { name: "meeting-notes", file: "missing.md" },
      context,
      host,
    );
    expect(noFile.state).toBe("error");
    expect(parseResult(noFile.result.content).code).toBe("NOT_FOUND");

    const binary = await executeLoadSkillTool(
      { name: "meeting-notes", file: "references/template.md" },
      context,
      baseHost({
        skillsReadFile: async () => {
          throw { kind: "not_text", message: "That file isn't text." };
        },
      }),
    );
    expect(parseResult(binary.result.content).code).toBe("NOT_TEXT");

    for (const bad of ["../secret", "/etc/passwd", "references/../../x", "a\\b"]) {
      const escaping = await executeLoadSkillTool(
        { name: "meeting-notes", file: bad },
        context,
        host,
      );
      expect(escaping.state, bad).toBe("error");
      expect(parseResult(escaping.result.content).code, bad).toBe("PATH_OUTSIDE");
    }
  });

  it("reads without asking and labels the steps", async () => {
    const fake = { asked: 0 };
    const host = baseHost({
      skillsReadFile: async () => "Template",
      permission: async () => {
        fake.asked += 1;
        return "deny";
      },
    });
    const conversation = skillConversation();
    const result = await runConversation(
      conversation,
      host,
      [
        toolSse("load_skill", { name: "meeting-notes" }),
        toolSse("load_skill", { name: "meeting-notes", file: "references/template.md" }),
        sseText("Done."),
      ],
    );
    expect(fake.asked).toBe(0);
    const rounds = result.events.filter((event) => event.type === "tool_round");
    const views = (rounds[0] as { rounds: ToolRoundView[] }).rounds;
    const calls = views[0]!.calls;
    expect(stepsLabel(calls)).toBe("Used a skill");
    expect(stepsLabel([calls[0]!])).toBe("Used a skill");
    expect(toolLabel("load_skill", { name: "meeting-notes" })).toContain("meeting-notes");
  });
});

function skillRawList(entries?: Array<[string, string, string[]?]>): RawSkillEntry[] {
  const list = entries ?? [
    ["meeting-notes", "---\nname: meeting-notes\ndescription: Old description\n---\nOld body"],
    ["off-skill", "---\nname: off-skill\ndescription: Off\n---\nOff body"],
  ];
  return list.map(([folder, text, files = []]) => rawSkill(folder, text, files));
}

type SkillTestList = Array<RawSkillEntry | [string, string, string[]?]>;

function normalizeSkillList(list?: SkillTestList): RawSkillEntry[] {
  if (list === undefined) return skillRawList();
  return list.map((entry) =>
    Array.isArray(entry) ? rawSkill(entry[0], entry[1], entry[2] ?? []) : entry,
  );
}

function skillHost(options: {
  list?: SkillTestList;
  off?: string[];
  permission?: "allow" | "deny";
  changeBeforeCommit?: boolean;
  permissions?: string[];
} = {}) {
  const rawList = normalizeSkillList(options.list);
  const files = new Map<string, string>();
  for (const entry of rawList) files.set(entry.folder, entry.text);
  const undos = new Map<string, string>();
  const asked: string[] = [];
  const writes: Array<{ folder: string; contents: string }> = [];
  const trashed: string[] = [];
  const host: ToolHost = baseHost({
    skillsList: async () =>
      rawList.map((entry) => ({ ...entry, text: files.get(entry.folder) ?? entry.text })),
    skillsOff: () => options.off ?? ["off-skill"],
    skillsReadFile: async (folder, _path) => files.get(folder) ?? "",
    skillsWrite: async (folder, contents) => {
      if (options.changeBeforeCommit) {
        return { conflict: "conflict.md" };
      }
      files.set(folder, contents);
      writes.push({ folder, contents });
    },
    skillsTrash: async (folder) => {
      files.delete(folder);
      trashed.push(folder);
      return `${folder}.1`;
    },
    undoPut: async (id, text) => {
      undos.set(id, text);
    },
    undoGet: async (id) => undos.get(id) ?? "",
    permission: async (request) => {
      asked.push(request.name);
      return options.permission ?? "allow";
    },
  });
  return { host, files, undos, asked, writes, trashed };
}

describe("stage 84: save_skill", () => {
  it("validates each field and tells the model what to fix", async () => {
    const { host } = skillHost();
    const cases = [
      { name: "Bad Name", description: "d", instructions: "i" },
      { name: "ok", description: "", instructions: "i" },
      { name: "ok", description: "a\nb", instructions: "i" },
      { name: "ok", description: "d".repeat(1025), instructions: "i" },
      { name: "ok", description: "d", instructions: "   " },
      { name: "ok", description: "d", instructions: "i".repeat(50_001) },
    ];
    for (const input of cases) {
      const prepared = await prepareSaveSkillTool(input, host);
      expect(prepared.ok, JSON.stringify(input)).toBe(false);
      if (!prepared.ok) {
        expect(prepared.result.isError).toBe(true);
        expect(parseResult(prepared.result.content).reason?.length).toBeGreaterThan(5);
      }
    }
  });

  it("prepares a new skill, writes it quoted, always asks, and Deny changes nothing", async () => {
    const fake = skillHost({ permission: "deny" });
    const input = {
      name: "trip-packing",
      description: 'Makes a list: "pack" small.',
      instructions: "# Trip\n\nPack.",
    };
    const prepared = await prepareSaveSkillTool(input, fake.host);
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    expect(prepared.replacing).toBe(false);
    expect(prepared.diff.lines.map((line) => line.text)).toEqual([
      "@@ -1,0 +1,7 @@",
      ...writeSkillFile(input)
        .split("\n")
        .map((line) => `+${line}`),
      "\\ No newline at end of file",
    ]);
    const calls = await runConversation(
      skillConversation(),
      { ...fake.host, autoAllowsWrites: () => true },
      [toolSse("save_skill", input), sseText("Okay.")],
    );
    expect(fake.asked).toEqual(["save_skill"]);
    expect(fake.writes).toEqual([]);
    const rounds = calls.events.filter((event) => event.type === "tool_round");
    const views = (rounds[rounds.length - 1] as { rounds: ToolRoundView[] }).rounds;
    expect(views[0]!.calls[0]!.state).toBe("denied");
  });

  it("commits a new skill, keeps old fields when changing one, and supports undo both ways", async () => {
    const fake = skillHost();
    const prepared = await prepareSaveSkillTool(
      {
        name: "trip-packing",
        description: 'Makes a list: "pack" small.',
        instructions: "# Trip\n\nPack.",
      },
      fake.host,
    );
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    const committed = await commitPreparedSaveSkill(prepared, fake.host, "undo-1");
    expect(committed.state).toBe("done");
    expect(parseResult(committed.result.content).payload).toContain("trip-packing");
    const written = fake.files.get("trip-packing")!;
    expect(written).toContain('description: "Makes a list: \\"pack\\" small."');
    expect(parseSkill(written, "trip-packing").description).toBe(
      'Makes a list: "pack" small.',
    );
    const undoNew = parseSkillUndo(fake.undos.get("undo-1")!);
    expect(undoNew).toMatchObject({ kind: "skill", folder: "trip-packing", isNew: true });

    const change = await prepareSaveSkillTool(
      {
        name: "meeting-notes",
        description: "New: description",
        instructions: "New body",
      },
      skillHost({
        list: [
          [
            "meeting-notes",
            "---\nname: meeting-notes\ndescription: Old\nlicense: MIT\n---\nOld body",
            ["references/template.md"],
          ],
        ],
      }).host,
    );
    expect(change.ok && change.replacing).toBe(true);
  });

  it("replaces an existing skill keeping its other front matter and files, and refuses an off skill", async () => {
    const old = "---\nname: meeting-notes\ndescription: Old\nlicense: MIT\n---\nOld body";
    const fake = skillHost({
      list: [["meeting-notes", old, ["references/template.md"]]],
      off: [],
    });
    const prepared = await prepareSaveSkillTool(
      { name: "meeting-notes", description: "New: description", instructions: "New body" },
      fake.host,
    );
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    expect(prepared.replacing).toBe(true);
    const committed = await commitPreparedSaveSkill(prepared, fake.host, "undo-2");
    expect(committed.state).toBe("done");
    const written = fake.files.get("meeting-notes")!;
    expect(written).toContain("license: MIT");
    expect(written.endsWith("New body")).toBe(true);
    const undo = parseSkillUndo(fake.undos.get("undo-2")!);
    expect(undo).toMatchObject({
      kind: "skill",
      folder: "meeting-notes",
      previous: old,
      written,
      isNew: false,
    });

    const offFake = skillHost({ off: ["off-skill"] });
    const off = await prepareSaveSkillTool(
      { name: "off-skill", description: "d", instructions: "i" },
      offFake.host,
    );
    expect(off.ok).toBe(false);
    if (!off.ok) {
      expect(off.result.content).toContain("Settings");
      expect(off.result.content.toLowerCase()).toContain("turn it on");
    }

    const existingCaps = skillHost({
      list: [["caps", "---\nname: Caps\ndescription: Old\n---\nOld"]],
      off: [],
    });
    const caps = await prepareSaveSkillTool(
      { name: "Caps", description: "New", instructions: "New body" },
      existingCaps.host,
    );
    expect(caps.ok).toBe(true);
  });

  it("errors when the file changed before Allow", async () => {
    const fake = skillHost({ changeBeforeCommit: true });
    const prepared = await prepareSaveSkillTool(
      { name: "meeting-notes", description: "New", instructions: "Body" },
      fake.host,
    );
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    const committed = await commitPreparedSaveSkill(prepared, fake.host, "undo-3");
    expect(committed.state).toBe("error");
    expect(committed.result.content).toContain("changed since the diff was shown");
  });

  it("labels save_skill steps and rows", () => {
    const call = {
      id: "c1",
      name: "save_skill",
      input: { name: "trip-packing" },
      result: { content: "status: ok\n---\nSaved", isError: false },
      state: "done" as const,
    };
    expect(stepVerb("save_skill")).toBe("make");
    expect(stepName(call)).toBe("trip-packing");
    expect(stepState(call)).toBe("Saved");
    expect(toolLabel("save_skill", call.input)).toBe("Made a skill");
    expect(pendingWriteTitle("save_skill")).toBe("Add this skill?");
  });
});

describe("stage 84: receipt and prefix", () => {
  it("stores the skills line and exact text on the receipt", async () => {
    const conversation = skillConversation();
    const { receipt } = await runConversation(conversation);
    expect(receipt.skills).toEqual({
      listed: 2,
      cloud: 0,
      text: conversation.skills!.text,
    });
  });

  it("hashes the skills list only with tools and reports skills changed between new receipts", () => {
    const conversation = skillConversation();
    const first = prefixForConversation(conversation, true);
    expect(first.skillsHash).toMatch(/^[0-9a-f]+$/);
    const changed = prefixForConversation(
      {
        ...conversation,
        skills: { ...conversation.skills!, text: `${conversation.skills!.text}\n- extra: More` },
      },
      true,
    );
    expect(prefixChangeReasons(first, changed)).toContain("skills changed");
    const none = prefixForConversation({ ...conversation, skills: undefined }, true);
    expect(prefixChangeReasons(first, none)).toContain("skills changed");
    expect(prefixChangeReasons(none, first)).toContain("skills changed");

    const old = { memory: "none" as const, memoryHash: null, tools: [] };
    expect(prefixChangeReasons(old, first)).not.toContain("skills changed");
    const noTools = prefixForConversation(conversation, false);
    expect("skillsHash" in noTools).toBe(false);
  });
});
