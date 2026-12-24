import { describe, expect, it } from "vitest";
import { commitPreparedWrite } from "./execute";
import type { PreparedWrite, ToolHost } from "./execute";

describe("stage 74 tool writes", () => {
  it("returns the changed-since-diff message when the write is refused", async () => {
    const prepared: PreparedWrite = {
      ok: true,
      name: "edit_file",
      modelPath: "notes.md",
      resolvedPath: "Project/notes.md",
      content: "new",
      previousText: "old",
      storeUndo: false,
      isCreate: false,
      diff: { lines: [], additions: 0, deletions: 0 },
    };
    const host = {
      write: async () => {
        throw {
          kind: "internal",
          message:
            "That file changed since the diff was shown. Ask again to see the new diff.",
        };
      },
      undoPut: async () => {},
    } as Partial<ToolHost> as ToolHost;
    const committed = await commitPreparedWrite(prepared, host, null);
    expect(committed.state).toBe("error");
    expect(committed.result.isError).toBe(true);
    expect(committed.result.content).toContain(
      "That file changed since the diff was shown. Ask again to see the new diff.",
    );
  });
});
