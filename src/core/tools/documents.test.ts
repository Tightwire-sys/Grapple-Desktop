import { describe, expect, it } from "vitest";
import {
  DOCUMENT_STALE_SOURCE_LINE,
  buildEmbeddedSource,
  parseEmbeddedSource,
} from "../documents/embedded";
import { parseResult } from "./envelope";
import {
  commitPreparedWrite,
  executeReadTool,
  prepareWriteTool,
  restoreDocumentUndo,
} from "./execute";
import type { ToolHost } from "./execute";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function fakeHost(
  files: Record<string, string>,
  overrides: Partial<ToolHost> = {},
): ToolHost & {
  files: Map<string, string>;
  bytes: Map<string, Uint8Array>;
  writes: Array<{ path: string; text: string }>;
  bytesWrites: Array<{ path: string; bytes: Uint8Array }>;
  trashCalls: string[];
  trashed: Map<string, { path: string; text: string }>;
  undo: Map<string, string>;
  builtTitles: string[];
  builtSources: string[];
  builtFormats: string[];
} {
  const map = new Map(Object.entries(files));
  const bytes = new Map<string, Uint8Array>();
  const writes: Array<{ path: string; text: string }> = [];
  const bytesWrites: Array<{ path: string; bytes: Uint8Array }> = [];
  const trashCalls: string[] = [];
  const trashed = new Map<string, { path: string; text: string }>();
  const undo = new Map<string, string>();
  const builtTitles: string[] = [];
  const builtSources: string[] = [];
  const builtFormats: string[] = [];
  let trashCounter = 0;
  const host: ToolHost & {
    files: Map<string, string>;
    bytes: Map<string, Uint8Array>;
    writes: typeof writes;
    bytesWrites: typeof bytesWrites;
    trashCalls: typeof trashCalls;
    trashed: typeof trashed;
    undo: typeof undo;
    builtTitles: typeof builtTitles;
    builtSources: typeof builtSources;
    builtFormats: typeof builtFormats;
  } = {
    project: "Thesis",
    files: map,
    bytes,
    writes,
    bytesWrites,
    trashCalls,
    trashed,
    undo,
    builtTitles,
    builtSources,
    builtFormats,
    list: async (dir) => {
      const prefix = dir.length > 0 ? `${dir}/` : "";
      const folders = new Set<string>();
      const out: Array<{ name: string; kind: "folder" | "chat" | "about" | "other" }> = [];
      for (const path of [...map.keys(), ...bytes.keys()]) {
        if (!path.startsWith(prefix)) continue;
        const rest = path.slice(prefix.length);
        if (rest.length === 0) continue;
        const slash = rest.indexOf("/");
        if (slash !== -1) {
          folders.add(rest.slice(0, slash));
          continue;
        }
        if (out.some((entry) => entry.name === rest)) continue;
        out.push({
          name: rest,
          kind: rest.endsWith(".grapple.json") ? "chat" : rest === "about.md" ? "about" : "other",
        });
      }
      for (const name of folders) out.push({ name, kind: "folder" });
      return out;
    },
    read: async (path) => {
      const text = map.get(path);
      if (text === undefined) throw new Error("No such file.");
      return text;
    },
    write: async (path, contents) => {
      writes.push({ path, text: contents });
      map.set(path, contents);
    },
    readBytes: async (path) => {
      const data = bytes.get(path);
      if (data === undefined) throw new Error("No such file.");
      return data;
    },
    readDocumentSource: async (_path, data) => {
      const text = decoder.decode(data);
      const parsed = parseEmbeddedSource(text);
      if (parsed === null) return null;
      return { source: parsed.source, fresh: true };
    },
    trash: async (path) => {
      trashCalls.push(path);
      const name = `${path.split("/").pop() ?? path}.${++trashCounter}`;
      const text = map.get(path);
      if (text !== undefined) {
        trashed.set(name, { path, text });
        map.delete(path);
      }
      bytes.delete(path);
      return name;
    },
    undoPut: async (id, text) => {
      undo.set(id, text);
    },
    undoGet: async (id) => undo.get(id) ?? "",
    permission: async () => "allow",
    readDocument: async () => ({ pages: ["Extracted page text"] }),
    buildDocument: async (format, source, title) => {
      builtFormats.push(format);
      builtTitles.push(title);
      builtSources.push(source);
      return encoder.encode(
        buildEmbeddedSource(
          source,
          `<document format="${format}" title="${title}" source="${source.length}"/>`,
        ),
      );
    },
    writeBytes: async (path, data) => {
      bytesWrites.push({ path, bytes: data });
      bytes.set(path, data);
    },
    ...overrides,
  };
  return host;
}

function diffLine(lines: Array<{ text: string }>): string {
  return lines.map((line) => line.text).join("\n");
}

describe("hidden document source: create_document", () => {
  it("writes only the document, with the source embedded and no .md file", async () => {
    const host = fakeHost({ "Thesis/about.md": "# About" });
    const prepared = await prepareWriteTool(
      "create_document",
      { path: "study-guide.docx", content: "# Sleep\n\nBody\n" },
      "Thesis",
      host,
    );
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    expect(prepared.resolvedPath).toBe("Thesis/study-guide.docx");
    expect(prepared.build?.docPath).toBe("Thesis/study-guide.docx");
    expect(prepared.build?.format).toBe("docx");
    expect(host.builtTitles).toEqual(["study-guide"]);
    expect(host.builtSources).toEqual(["# Sleep\n\nBody\n"]);
    expect(prepared.diff.lines.some((line) => line.text === "+# Sleep")).toBe(true);

    const committed = await commitPreparedWrite(prepared, host, null);
    expect(committed.state).toBe("done");
    const parsed = parseResult(committed.result.content);
    expect(parsed.status).toBe("ok");
    expect(parsed.payload).toContain(diffLine(prepared.diff.lines));
    expect(parsed.payload.split("\n").pop()).toMatch(
      /^Built Thesis\/study-guide\.docx \(\d+\.\d KB\)$/,
    );
    expect(host.writes).toHaveLength(0);
    expect(host.files.has("Thesis/study-guide.md")).toBe(false);
    expect(host.bytes.has("Thesis/study-guide.docx")).toBe(true);
    expect(host.bytesWrites.map((write) => write.path)).toEqual(["Thesis/study-guide.docx"]);
  });

  it("rejects a path without .docx or .pdf and writes nothing", async () => {
    const host = fakeHost({});
    const bad = await prepareWriteTool(
      "create_document",
      { path: "study-guide.txt", content: "# Sleep" },
      "Thesis",
      host,
    );
    expect(bad.ok).toBe(false);
    if (bad.ok) return;
    const parsed = parseResult(bad.result.content);
    expect(parsed.code).toBe("PATH_OUTSIDE");
    expect(parsed.reason).toBe("A document's path must end in .docx or .pdf.");
    expect(host.writes).toHaveLength(0);
    expect(host.bytesWrites).toHaveLength(0);
  });

  it("checks only that the document exists, not a sidecar .md", async () => {
    const existing = fakeHost({});
    existing.bytes.set("Thesis/study-guide.docx", encoder.encode("existing"));
    const clash = await prepareWriteTool(
      "create_document",
      { path: "study-guide.docx", content: "# Sleep" },
      "Thesis",
      existing,
    );
    expect(clash.ok).toBe(false);
    if (!clash.ok) expect(parseResult(clash.result.content).code).toBe("EXISTS");

    const sidecar = fakeHost({ "Thesis/study-guide.md": "<!-- grapple: builds study-guide.docx -->\n# Old" });
    const allowed = await prepareWriteTool(
      "create_document",
      { path: "study-guide.docx", content: "# Sleep" },
      "Thesis",
      sidecar,
    );
    expect(allowed.ok).toBe(true);
  });

  it("builds PDF format when the path ends in .pdf", async () => {
    const host = fakeHost({});
    const prepared = await prepareWriteTool(
      "create_document",
      { path: "report.pdf", content: "# Sleep\n" },
      "Thesis",
      host,
    );
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    expect(prepared.build?.format).toBe("pdf");
    expect(host.builtSources).toEqual(["# Sleep\n"]);
  });
});

describe("hidden document source: read_file, edit_file and replace_file", () => {
  async function seededDoc(source: string) {
    const host = fakeHost({});
    const built = await host.buildDocument!("docx", source, "study-guide");
    host.bytes.set("Thesis/study-guide.docx", built);
    host.builtFormats.length = 0;
    host.builtTitles.length = 0;
    host.builtSources.length = 0;
    host.bytesWrites.length = 0;
    return host;
  }

  it("read_file returns the Markdown under the instruction line when the source is fresh", async () => {
    const host = await seededDoc("# Sleep\n\nBody\n");
    const outcome = await executeReadTool(
      "read_file",
      { path: "study-guide.docx" },
      "Thesis",
      host,
    );
    expect(outcome.result.isError).toBe(false);
    const parsed = parseResult(outcome.result.content);
    expect(parsed.payload).toContain(
      "Grapple made this document from this Markdown. To change it, use edit_file or replace_file on this path.",
    );
    expect(parsed.payload).toContain("# Sleep\n\nBody\n");
  });

  it("read_file returns extracted text with the stale line when the source is stale", async () => {
    const host = await seededDoc("# Sleep\n");
    host.readDocumentSource = async () => ({ source: "# Old", fresh: false });
    const outcome = await executeReadTool(
      "read_file",
      { path: "study-guide.docx" },
      "Thesis",
      host,
    );
    const parsed = parseResult(outcome.result.content);
    expect(parsed.payload).toContain(DOCUMENT_STALE_SOURCE_LINE);
    expect(parsed.payload).toContain("Extracted page text");
  });

  it("edit_file edits the fresh source and rebuilds the document", async () => {
    const host = await seededDoc("# One\n");
    const prepared = await prepareWriteTool(
      "edit_file",
      { path: "study-guide.docx", old_text: "# One", new_text: "# Two" },
      "Thesis",
      host,
    );
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    expect(prepared.build?.docPath).toBe("Thesis/study-guide.docx");
    expect(prepared.build?.format).toBe("docx");
    expect(host.builtSources).toEqual(["# Two\n"]);
    const committed = await commitPreparedWrite(prepared, host, "a".repeat(32));
    expect(committed.state).toBe("done");
    expect(parseResult(committed.result.content).payload).toContain("Built Thesis/study-guide.docx");
    expect(parseResult(committed.result.content).payload).toContain("-# One");
    expect(parseResult(committed.result.content).payload).toContain("+# Two");
    expect(host.writes).toHaveLength(0);
    const parsed = parseEmbeddedSource(decoder.decode(host.bytes.get("Thesis/study-guide.docx")));
    expect(parsed?.source).toBe("# Two\n");
    expect(host.undo.get("a".repeat(32))).toBeTruthy();
  });

  it("edit_file fails with the exact stale reason when there is no source or the source is stale", async () => {
    const missing = await seededDoc("# One\n");
    missing.readDocumentSource = async () => null;
    const stale = await seededDoc("# One\n");
    stale.readDocumentSource = async () => ({ source: "# One\n", fresh: false });
    for (const host of [missing, stale]) {
      const prepared = await prepareWriteTool(
        "edit_file",
        { path: "study-guide.docx", old_text: "# One", new_text: "# Two" },
        "Thesis",
        host,
      );
      expect(prepared.ok).toBe(false);
      if (prepared.ok) continue;
      const parsed = parseResult(prepared.result.content);
      expect(parsed.reason).toBe(DOCUMENT_STALE_SOURCE_LINE);
      expect(host.writes).toHaveLength(0);
      expect(host.bytesWrites).toHaveLength(0);
    }
  });

  it("replace_file builds from new Markdown and warns when there is no source", async () => {
    const host = await seededDoc("# Old\n");
    host.readDocumentSource = async () => null;
    const prepared = await prepareWriteTool(
      "replace_file",
      { path: "study-guide.docx", content: "# New\n" },
      "Thesis",
      host,
    );
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    expect(prepared.replaceWarning).toBe(true);
    expect(host.builtSources).toEqual(["# New\n"]);
    const committed = await commitPreparedWrite(prepared, host, "b".repeat(32));
    expect(committed.state).toBe("done");
    const parsed = parseEmbeddedSource(decoder.decode(host.bytes.get("Thesis/study-guide.docx")));
    expect(parsed?.source).toBe("# New\n");
  });

  it("adopts and trashes a stage 66 sidecar, and undo restores both", async () => {
    const host = fakeHost({
      "Thesis/study-guide.md": "<!-- grapple: builds study-guide.docx -->\n# Old\n",
    });
    const previous = await host.buildDocument!("docx", "# Old\n", "study-guide");
    host.bytes.set("Thesis/study-guide.docx", previous);
    host.readDocumentSource = async () => null;

    const prepared = await prepareWriteTool(
      "edit_file",
      { path: "study-guide.docx", old_text: "# Old", new_text: "# New" },
      "Thesis",
      host,
    );
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    expect(prepared.adoptSidecar?.path).toBe("Thesis/study-guide.md");

    const undoId = "c".repeat(32);
    const committed = await commitPreparedWrite(prepared, host, undoId);
    expect(committed.state).toBe("done");
    expect(host.trashCalls).toEqual(["Thesis/study-guide.md"]);
    expect(host.files.has("Thesis/study-guide.md")).toBe(false);
    expect(parseEmbeddedSource(decoder.decode(host.bytes.get("Thesis/study-guide.docx")))?.source).toBe(
      "# New\n",
    );

    const stored = host.undo.get(undoId);
    expect(stored).toBeTruthy();
    await restoreDocumentUndo(stored!, "Thesis/study-guide.docx", {
      putBytes: host.writeBytes!,
      untrash: async (trashName, path) => {
        const entry = host.trashed.get(trashName);
        if (!entry) throw new Error("missing trash item");
        host.files.set(path, entry.text);
      },
    });
    expect(host.files.get("Thesis/study-guide.md")).toBe(
      "<!-- grapple: builds study-guide.docx -->\n# Old\n",
    );
    expect(host.bytes.get("Thesis/study-guide.docx")).toEqual(previous);
  });

  it("restores the previous document bytes on undo", async () => {
    const host = await seededDoc("# One\n");
    const previous = host.bytes.get("Thesis/study-guide.docx")!;
    const prepared = await prepareWriteTool(
      "replace_file",
      { path: "study-guide.docx", content: "# Two\n" },
      "Thesis",
      host,
    );
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    const undoId = "d".repeat(32);
    await commitPreparedWrite(prepared, host, undoId);
    const stored = host.undo.get(undoId)!;
    await restoreDocumentUndo(stored, "Thesis/study-guide.docx", {
      putBytes: host.writeBytes!,
    });
    expect(host.bytes.get("Thesis/study-guide.docx")).toEqual(previous);
  });
});

describe("hidden document source: PDF tools", () => {
  it("creates and edits a PDF through the same hooks", async () => {
    const host = fakeHost({});
    const created = await prepareWriteTool(
      "create_document",
      { path: "report.pdf", content: "# One\n" },
      "Thesis",
      host,
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const committed = await commitPreparedWrite(created, host, null);
    expect(committed.state).toBe("done");
    host.readDocumentSource = async () => ({ source: "# One\n", fresh: true });
    const edited = await prepareWriteTool(
      "edit_file",
      { path: "report.pdf", old_text: "# One", new_text: "# Two" },
      "Thesis",
      host,
    );
    expect(edited.ok).toBe(true);
    if (!edited.ok) return;
    expect(edited.build?.format).toBe("pdf");
    expect(host.builtSources).toEqual(["# One\n", "# Two\n"]);
  });
});
