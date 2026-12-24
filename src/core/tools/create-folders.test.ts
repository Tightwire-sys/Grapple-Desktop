import { describe, expect, it } from "vitest";
import { parseResult } from "./envelope";
import { commitPreparedWrite, prepareWriteTool } from "./execute";
import type { ToolHost } from "./execute";
import { parentOf } from "../paths";

function memoryHost(files: Record<string, string>, folders: string[] = [], overrides: Partial<ToolHost> = {}) {
  const fileMap = new Map(Object.entries(files));
  const folderSet = new Set(["", ...folders]);
  const addParents = (path: string): void => {
    const parts = path.split("/");
    for (let index = 1; index < parts.length; index += 1) {
      folderSet.add(parts.slice(0, index).join("/"));
    }
  };
  for (const path of fileMap.keys()) addParents(path);
  for (const folder of folders) addParents(folder);
  const created: string[] = [];
  const writes: string[] = [];
  const host: ToolHost = {
    project: "Thesis",
    list: async (dir) => {
      if (!folderSet.has(dir)) throw { kind: "not_found", message: "No such folder." };
      const prefix = dir.length > 0 ? `${dir}/` : "";
      const entries: Array<{ name: string; kind: "folder" | "chat" | "about" | "other" }> = [];
      for (const folder of folderSet) {
        if (folder === dir || !folder.startsWith(prefix)) continue;
        const rest = folder.slice(prefix.length);
        if (rest.length > 0 && !rest.includes("/")) entries.push({ name: rest, kind: "folder" });
      }
      for (const path of fileMap.keys()) {
        if (!path.startsWith(prefix)) continue;
        const rest = path.slice(prefix.length);
        if (rest.length === 0 || rest.includes("/")) continue;
        entries.push({
          name: rest,
          kind: rest.endsWith(".grapple.json")
            ? "chat"
            : rest === "about.md"
              ? "about"
              : "other",
        });
      }
      return entries;
    },
    read: async (path) => {
      const text = fileMap.get(path);
      if (text === undefined) throw new Error("No such file.");
      return text;
    },
    write: async (path, contents) => {
      if (!folderSet.has(parentOf(path))) throw new Error("No such folder.");
      writes.push(path);
      fileMap.set(path, contents);
    },
    createFolder: async (path) => {
      const parent = parentOf(path);
      if (parent.length > 0 && !folderSet.has(parent)) throw new Error("No such folder.");
      if (folderSet.has(path) || fileMap.has(path)) throw new Error("That name is already taken.");
      created.push(path);
      folderSet.add(path);
    },
    trash: async () => "",
    undoPut: async () => {},
    undoGet: async () => "",
    permission: async () => "allow",
    ...overrides,
  };
  return { host, created, writes, fileMap };
}

describe("stage 88: missing folders for create_file and create_document", () => {
  it("makes two missing levels one at a time after Allow and writes the file", async () => {
    const { host, created, writes } = memoryHost({ "Thesis/about.md": "" }, ["Thesis"]);
    const prepared = await prepareWriteTool(
      "create_file",
      { path: "a/b/page.html", content: "<h1>Hi</h1>" },
      "Thesis",
      host,
    );
    expect(prepared.ok).toBe(true);
    expect(created).toEqual([]);
    if (!prepared.ok) return;
    const committed = await commitPreparedWrite(prepared, host, null);
    expect(committed.state).toBe("done");
    expect(created).toEqual(["Thesis/a", "Thesis/a/b"]);
    expect(writes).toEqual(["Thesis/a/b/page.html"]);
  });

  it("also makes missing folders for create_document", async () => {
    const { host, created } = memoryHost({ "Thesis/about.md": "" }, ["Thesis"], {
      buildDocument: async () => new Uint8Array([1, 2, 3]),
      writeBytes: async (_path, bytes) => {
        expect(bytes.length).toBe(3);
      },
    });
    const prepared = await prepareWriteTool(
      "create_document",
      { path: "deep/one/guide.docx", content: "# Guide" },
      "Thesis",
      host,
    );
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    const committed = await commitPreparedWrite(prepared, host, null);
    expect(committed.state).toBe("done");
    expect(created).toEqual(["Thesis/deep", "Thesis/deep/one"]);
  });

  it("refuses a path with more than five new folders while preparing, without making any", async () => {
    const { host, created } = memoryHost({ "Thesis/about.md": "" }, ["Thesis"]);
    const prepared = await prepareWriteTool(
      "create_file",
      { path: "a/b/c/d/e/f/page.html", content: "x" },
      "Thesis",
      host,
    );
    expect(prepared.ok).toBe(false);
    if (prepared.ok) return;
    expect(parseResult(prepared.result.content).status).toBe("error");
    expect(created).toEqual([]);
  });

  it("still checks the folder limit after Allow if a prepared path reaches it", async () => {
    const { host, created } = memoryHost({ "Thesis/about.md": "" }, ["Thesis"]);
    const prepared = await prepareWriteTool(
      "create_file",
      { path: "page.html", content: "x" },
      "Thesis",
      host,
    );
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    prepared.folderSegments = ["a", "b", "c", "d", "e", "f"];
    const committed = await commitPreparedWrite(prepared, host, null);
    expect(committed.state).toBe("error");
    expect(created).toEqual([]);
  });

  it("says when a name in the path is a file", async () => {
    const { host } = memoryHost(
      { "Thesis/about.md": "", "Thesis/notes.md": "old" },
      ["Thesis"],
    );
    const prepared = await prepareWriteTool(
      "create_file",
      { path: "notes.md/page.html", content: "x" },
      "Thesis",
      host,
    );
    expect(prepared.ok).toBe(false);
    if (prepared.ok) return;
    const parsed = parseResult(prepared.result.content);
    expect(parsed.reason).toBe("notes.md is a file, so it can't hold other files.");
  });

  it("does not make folders in a linked folder and says which folder is missing", async () => {
    const { host, created } = memoryHost(
      { "Thesis/about.md": "", "@Notes/keep.md": "keep" },
      ["Thesis", "@Notes"],
      {
        links: async () => [{ name: "Notes", mode: "edit", exists: true }],
      },
    );
    const prepared = await prepareWriteTool(
      "create_file",
      { path: "@Notes/missing/page.html", content: "x" },
      "Thesis",
      host,
    );
    expect(prepared.ok).toBe(false);
    if (prepared.ok) return;
    const parsed = parseResult(prepared.result.content);
    expect(parsed.code).toBe("NOT_FOUND");
    expect(parsed.reason).toBe(
      "The folder @Notes/missing doesn't exist in the linked folder. Use a folder that's there.",
    );
    expect(created).toEqual([]);
  });

  it("keeps the listing's own message when it fails for another reason", async () => {
    const { host } = memoryHost({}, ["Thesis"], {
      list: async () => {
        throw { kind: "internal", message: "Permission denied." };
      },
    });
    const prepared = await prepareWriteTool(
      "create_file",
      { path: "page.html", content: "x" },
      "Thesis",
      host,
    );
    expect(prepared.ok).toBe(false);
    if (prepared.ok) return;
    const parsed = parseResult(prepared.result.content);
    expect(parsed.reason).toBe("Permission denied.");
  });
});
