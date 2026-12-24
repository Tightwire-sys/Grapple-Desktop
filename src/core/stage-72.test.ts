import { describe, expect, it } from "vitest";
import { conversationSystemText } from "./about";
import { fileNameForTitle } from "./chat-file";
import {
  LINK_READ_ONLY_ERROR,
  LINK_UNAVAILABLE_ERROR,
  parseLinkedPath,
  validLibraryName,
} from "./links";
import type { LinkedFolder } from "./links";
import { formatSearchResult } from "./tools/search";
import { toolsGuide } from "./tools/guide";
import { executeReadTool, prepareWriteTool } from "./tools/execute";
import type { ToolHost } from "./tools/execute";
import { parseResult } from "./tools/envelope";
import { resolveToolPath } from "./tools/paths";
import type { Conversation } from "./types";

const LINKS: LinkedFolder[] = [
  { name: "Survey data", mode: "read", exists: true },
  { name: "Notes", mode: "edit", exists: true },
  { name: "Gone", mode: "read", exists: false },
];

function host(files: Record<string, string>, overrides: Partial<ToolHost> = {}): ToolHost {
  return {
    project: "Thesis",
    list: async (dir) => {
      const prefix = dir.length > 0 ? `${dir}/` : "";
      const out: Array<{ name: string; kind: "folder" | "chat" | "about" | "other" }> = [];
      const folders = new Set<string>();
      for (const path of Object.keys(files)) {
        if (!path.startsWith(prefix)) continue;
        const rest = path.slice(prefix.length);
        if (rest.length === 0) continue;
        if (rest.includes("/")) folders.add(rest.slice(0, rest.indexOf("/")));
        else
          out.push({
            name: rest,
            kind: rest.endsWith(".grapple.json") ? "chat" : rest === "about.md" ? "about" : "other",
          });
      }
      for (const name of folders) out.push({ name, kind: "folder" });
      return out;
    },
    read: async (path) => {
      const text = files[path];
      if (text === undefined) throw new Error("missing");
      return text;
    },
    write: async () => {},
    trash: async () => "",
    undoPut: async () => {},
    undoGet: async () => "",
    permission: async () => "allow",
    links: async () => LINKS,
    ...overrides,
  };
}

describe("stage 72: linked folder paths", () => {
  it("parses @Name/path and normalizes the root", () => {
    expect(parseLinkedPath("@Survey data/notes/plan.md")).toEqual({
      name: "Survey data",
      rest: "notes/plan.md",
      path: "@Survey data/notes/plan.md",
    });
    expect(parseLinkedPath("@Survey data")).toEqual({
      name: "Survey data",
      rest: "",
      path: "@Survey data",
    });
    expect(parseLinkedPath("@Survey data/")).toEqual({
      name: "Survey data",
      rest: "",
      path: "@Survey data",
    });
    for (const bad of [
      "@",
      "@/x",
      "@Name//x",
      "@Name/../x",
      "@Name/./x",
      "@Name/.git/config",
      "@Name/.hidden",
      "@Name\\x",
    ]) {
      expect(parseLinkedPath(bad), bad).toBeNull();
    }
  });

  it("resolves a linked model path without joining the project", () => {
    expect(resolveToolPath("Thesis", "@Survey data/notes.md")).toBe("@Survey data/notes.md");
    expect(() => resolveToolPath("Thesis", "@Survey data/.git/config")).toThrow();
    expect(() => resolveToolPath("Thesis", "notes/@bad.md")).toThrow();
  });

  it("refuses @ at the start of project folder and file names", () => {
    expect(fileNameForTitle("@team notes")).toBe("team notes");
    expect(fileNameForTitle("..@team notes")).toBe("team notes");
    expect(validLibraryName("Thesis")).toBe(true);
    expect(validLibraryName("@Thesis")).toBe(false);
    expect(validLibraryName(".hidden")).toBe(false);
    expect(validLibraryName("a/b")).toBe(false);
  });
});

describe("stage 72: what the agent sees", () => {
  it("puts one system line per link", () => {
    const guide = toolsGuide("Thesis", false, false, LINKS);
    expect(guide).toContain(
      "Linked folder @Survey data (read only): files outside the project that you can list, read and search.",
    );
    expect(guide).toContain("Linked folder @Notes (can edit):");
    expect(guide).toContain("Linked folder @Gone (not found): this folder is unavailable.");
    const conversation: Conversation = {
      id: "c1",
      title: "Chat",
      model: { provider: "anthropic", id: "claude-opus-5-5" },
      tools: { files: true },
      projectName: "Thesis",
      links: LINKS,
      messages: [],
    };
    expect(conversationSystemText(conversation, true)).toContain("Linked folder @Survey data");
  });

  it("lists links at the project root and reads an @ path", async () => {
    const h = host({ "Thesis/about.md": "# About", "@Survey data/notes.md": "hello linked" });
    const listed = await executeReadTool("list_files", {}, "Thesis", h);
    expect(listed.error).toBe(false);
    expect(listed.result.content).toContain("@Survey data/ (linked, read only)");
    expect(listed.result.content).toContain("@Notes/ (linked, can edit)");
    expect(listed.result.content).toContain("@Gone/ (linked, not found)");

    const read = await executeReadTool(
      "read_file",
      { path: "@Survey data/notes.md" },
      "Thesis",
      h,
    );
    expect(read.error).toBe(false);
    expect(parseResult(read.result.content).payload).toBe("hello linked");
  });

  it("tells the agent when a link is missing", async () => {
    const h = host({});
    for (const outcome of [
      await executeReadTool("read_file", { path: "@Gone/a.md" }, "Thesis", h),
      await executeReadTool("list_files", { path: "@Gone" }, "Thesis", h),
      await executeReadTool("search_files", { query: "x", path: "@Gone" }, "Thesis", h),
    ]) {
      expect(outcome.error).toBe(true);
      expect(parseResult(outcome.result.content).reason).toBe(LINK_UNAVAILABLE_ERROR);
    }
  });

  it("says when a linked search hit its file cap", () => {
    const text = formatSearchResult({
      hits: [{ path: "@Survey data/a.md", line: 1, text: "needle" }],
      stopped: false,
      capped: true,
    });
    expect(text).toContain("Stopped at 5000 files in a linked folder.");
  });
});

describe("stage 72: writes to linked folders", () => {
  it("refuses every write tool on a read link before any Allow card", async () => {
    let listed = 0;
    const h = host(
      { "@Survey data/notes.md": "old" },
      {
        list: async () => {
          listed += 1;
          return [];
        },
      },
    );
    const cases: Array<[string, Record<string, unknown>]> = [
      ["create_file", { path: "@Survey data/new.md", content: "hi" }],
      ["edit_file", { path: "@Survey data/notes.md", old_text: "old", new_text: "new" }],
      ["replace_file", { path: "@Survey data/notes.md", content: "new" }],
      ["create_document", { path: "@Survey data/guide.docx", content: "# Guide" }],
    ];
    for (const [name, input] of cases) {
      const outcome = await prepareWriteTool(name, input, "Thesis", h);
      expect(outcome.ok, name).toBe(false);
      if (outcome.ok) continue;
      const parsed = parseResult(outcome.result.content);
      expect(parsed.code).toBe("DENIED");
      expect(parsed.reason).toBe(LINK_READ_ONLY_ERROR);
    }
    expect(listed).toBe(0);
  });

  it("prepares a write on an edit link with its @ path", async () => {
    const h = host({ "@Notes/a.md": "old" });
    const prepared = await prepareWriteTool(
      "edit_file",
      { path: "@Notes/a.md", old_text: "old", new_text: "new" },
      "Thesis",
      h,
    );
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    expect(prepared.resolvedPath).toBe("@Notes/a.md");
    expect(prepared.modelPath).toBe("@Notes/a.md");
  });
});
