import { describe, expect, it } from "vitest";
import { parseChat, serializeChat } from "./chat-file";
import type { ChatFile } from "./chat-file";
import { executeReadTool } from "./tools/execute";
import type { ToolHost } from "./tools/execute";
import { resolveToolPath } from "./tools/paths";
import { parseResult } from "./tools/envelope";

const NOW = "2026-12-16T10:00:00.000Z";

function chat(extra: Partial<ChatFile> = {}): ChatFile {
  return {
    grapple: 2,
    id: "chat-1",
    title: "Chat",
    createdAt: NOW,
    updatedAt: NOW,
    threads: [
      {
        id: "main",
        name: "main",
        head: null,
        forkedFrom: null,
        model: { provider: "anthropic", id: "claude-opus-5-5" },
        createdAt: NOW,
        updatedAt: NOW,
      },
    ],
    messages: [],
    receipts: {},
    ...extra,
  };
}

function host(files: Record<string, string>): ToolHost {
  return {
    project: "Thesis",
    async list(dir) {
      const prefix = dir.length > 0 ? `${dir}/` : "";
      const out: Array<{ name: string; kind: "folder" | "chat" | "about" | "other" }> = [];
      for (const path of Object.keys(files)) {
        if (!path.startsWith(prefix)) continue;
        const rest = path.slice(prefix.length);
        if (rest.length === 0 || rest.includes("/")) continue;
        out.push({
          name: rest,
          kind: rest.endsWith(".grapple.json")
            ? "chat"
            : rest === "about.md"
              ? "about"
              : "other",
        });
      }
      return out;
    },
    async read(path) {
      const text = files[path];
      if (text === undefined) throw new Error("No such file.");
      return text;
    },
    async write(path, contents) {
      files[path] = contents;
    },
    async trash() {
      return "";
    },
    async undoPut() {},
    async undoGet() {
      return "";
    },
    async permission() {
      return "allow";
    },
  };
}

describe("stage 43: filesDir in the chat file", () => {
  it("serializes and parses filesDir, and leaves it out when unset", () => {
    const withDir = serializeChat(chat({ filesDir: "Chats/Trip ideas" }));
    expect(withDir.ok).toBe(true);
    if (!withDir.ok) return;
    expect(withDir.text).toContain('"filesDir": "Chats/Trip ideas"');
    const parsed = parseChat(withDir.text);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.chat.filesDir).toBe("Chats/Trip ideas");

    const withoutDir = serializeChat(chat());
    expect(withoutDir.ok).toBe(true);
    if (!withoutDir.ok) return;
    expect(withoutDir.text).not.toContain("filesDir");
    const parsedWithout = parseChat(withoutDir.text);
    expect(parsedWithout.ok).toBe(true);
    if (parsedWithout.ok) expect(parsedWithout.chat.filesDir).toBeUndefined();
  });

  it("rejects a filesDir that is not a non-empty string", () => {
    const raw = JSON.parse(serializeChat(chat()).ok ? (serializeChat(chat()) as { text: string }).text : "{}");
    raw.filesDir = 42;
    const bad = parseChat(JSON.stringify(raw));
    expect(bad.ok).toBe(false);
  });
});

describe("stage 43: tool paths and the Chats subfolder filter", () => {
  it("rejects ../ and absolute paths from a chat's own folder", async () => {
    expect(() => resolveToolPath("Chats/Chat", "../other/notes.md")).toThrow(
      "Paths stay inside this project.",
    );
    const outcome = await executeReadTool(
      "read_file",
      { path: "../other/notes.md" },
      "Chats/Chat",
      host({}),
    );
    const parsed = parseResult(outcome.result.content);
    expect(parsed.status).toBe("error");
    expect(parsed.code).toBe("PATH_OUTSIDE");
  });

  it("still hides chat files when listing a project's own Chats subfolder", async () => {
    const files = {
      "Thesis/Chats/keep.md": "hello",
      "Thesis/Chats/Chat.grapple.json": "{}",
    };
    const outcome = await executeReadTool(
      "list_files",
      { path: "Chats" },
      "Thesis",
      host(files),
    );
    const parsed = parseResult(outcome.result.content);
    expect(parsed.status).toBe("ok");
    expect(parsed.meta).toBe("entries=1/1");
    expect(parsed.payload).toBe("keep.md");
  });
});
