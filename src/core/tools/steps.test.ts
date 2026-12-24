import { describe, expect, it } from "vitest";
import type { ToolCallView } from "../types";
import {
  countLines,
  groupCalls,
  pendingWriteCount,
  pendingWriteTitle,
  stepCountText,
  stepFlagText,
  stepName,
  stepState,
  stepVerb,
  stepsLabel,
  toolPath,
} from "./steps";

function call(
  name: string,
  input: Record<string, unknown> = {},
  extra: Partial<ToolCallView> = {},
): ToolCallView {
  return {
    id: `call-${name}`,
    name,
    input,
    result: { content: "status: ok\n---\n", isError: false },
    state: "done",
    ...extra,
  };
}

describe("steps.ts grouping", () => {
  it("groups consecutive non-pending calls and leaves pending calls in their place", () => {
    const pending = call("create_file", { path: "a.md" }, { state: "pending" });
    const groups = groupCalls([
      call("read_file", { path: "a.md" }),
      call("list_files"),
      pending,
      call("edit_file", { path: "a.md" }),
      call("edit_file", { path: "b.md" }),
      call("create_file", { path: "c.md" }, { state: "pending" }),
      call("read_file", { path: "c.md" }),
    ]);
    expect(groups.map((item) => item.kind)).toEqual([
      "group",
      "pending",
      "group",
      "pending",
      "group",
    ]);
    expect(groups[0]?.kind === "group" && groups[0].calls.map((item) => item.name)).toEqual([
      "read_file",
      "list_files",
    ]);
    expect(groups[1]?.kind === "pending" && groups[1].call.id).toBe(pending.id);
    expect(groups[2]?.kind === "group" && groups[2].calls).toHaveLength(2);
    expect(groups[4]?.kind === "group" && groups[4].calls[0]?.name).toBe("read_file");
  });

  it("returns no group when every call is pending", () => {
    const groups = groupCalls([
      call("create_file", { path: "a.md" }, { state: "pending" }),
      call("edit_file", { path: "a.md" }, { state: "pending" }),
    ]);
    expect(groups.every((item) => item.kind === "pending")).toBe(true);
    expect(groups).toHaveLength(2);
  });
});

describe("steps.ts labels and counts", () => {
  it("labels a group Looked around only when every call is a read tool", () => {
    expect(
      stepsLabel([
        call("list_files"),
        call("read_file", { path: "a.md" }),
        call("search_files", { query: "x" }),
        call("render_page", { path: "a.pdf" }),
      ]),
    ).toBe("Looked around");
    expect(stepsLabel([call("read_file", { path: "a.md" }), call("create_file", { path: "b.md" })])).toBe(
      "Made changes",
    );
    expect(stepsLabel([call("remember", { fact: "x" })])).toBe("Made changes");
  });

  it("says 1 step or N steps", () => {
    expect(stepCountText(1)).toBe("1 step");
    expect(stepCountText(2)).toBe("2 steps");
  });

  it("counts denied and failed calls in the flag", () => {
    expect(stepFlagText([call("read_file", { path: "a.md" })])).toBe("");
    expect(stepFlagText([call("read_file", { path: "a.md" }, { state: "denied" })])).toBe(
      "1 denied",
    );
    expect(
      stepFlagText([
        call("read_file", { path: "a.md" }, { state: "error" }),
        call("read_file", { path: "b.md" }, { state: "error" }),
      ]),
    ).toBe("2 failed");
    expect(
      stepFlagText([
        call("read_file", { path: "a.md" }, { state: "denied" }),
        call("read_file", { path: "b.md" }, { state: "error" }),
      ]),
    ).toBe("1 denied, 1 failed");
  });
});

describe("steps.ts verbs and names", () => {
  it("has a verb for every tool", () => {
    expect(stepVerb("list_files")).toBe("list");
    expect(stepVerb("read_file")).toBe("read");
    expect(stepVerb("search_files")).toBe("search");
    expect(stepVerb("render_page")).toBe("view");
    expect(stepVerb("create_file")).toBe("create");
    expect(stepVerb("edit_file")).toBe("edit");
    expect(stepVerb("update_about")).toBe("edit");
    expect(stepVerb("replace_file")).toBe("replace");
    expect(stepVerb("remember")).toBe("remember");
  });

  it("names list, search, render, about and memory calls", () => {
    expect(stepName(call("list_files"))).toBe("this folder");
    expect(stepName(call("list_files", { path: "" }))).toBe("this folder");
    expect(stepName(call("list_files", { path: "." }))).toBe("this folder");
    expect(stepName(call("list_files", { path: "src" }))).toBe("src");
    expect(stepName(call("search_files", { query: "precalc" }))).toBe('"precalc"');
    expect(stepName(call("render_page", { path: "report.pdf", page: 3 }))).toBe(
      "report.pdf, page 3",
    );
    expect(stepName(call("render_page", { path: "report.pdf" }))).toBe(
      "report.pdf, page 1",
    );
    expect(stepName(call("update_about"))).toBe("about.md");
    expect(stepName(call("remember"))).toBe("memory");
  });

  it("falls back to toolPath for the other tools", () => {
    expect(toolPath(call("create_file", { path: "notes.md" }))).toBe("notes.md");
    expect(stepName(call("edit_file", { path: "notes.md" }))).toBe("notes.md");
    expect(stepName(call("read_file", {}))).toBe(".");
    expect(toolPath(call("update_about"))).toBe("about.md");
    expect(toolPath(call("remember"))).toBe("remember");
    expect(toolPath(call("search_files", { query: "" }))).toBe("search");
  });
});

describe("steps.ts states", () => {
  function envelope(text: string): string {
    return `status: ok\n---\n${text}`;
  }

  function result(meta: string, status = "ok"): string {
    return `status: ${status}\nmeta: ${meta}\n---\npayload`;
  }

  it("shows list counts from entries=a/b", () => {
    expect(
      stepState(call("list_files", {}, { result: { content: result("entries=0/0"), isError: false } })),
    ).toBe("empty");
    expect(
      stepState(call("list_files", {}, { result: { content: result("entries=1/1"), isError: false } })),
    ).toBe("1 item");
    expect(
      stepState(call("list_files", {}, { result: { content: result("entries=20/42"), isError: false } })),
    ).toBe("42 items");
  });

  it("shows search counts and a plus when truncated", () => {
    expect(
      stepState(call("search_files", {}, { result: { content: result("hits=0"), isError: false } })),
    ).toBe("no matches");
    expect(
      stepState(call("search_files", {}, { result: { content: result("hits=1/1"), isError: false } })),
    ).toBe("1 match");
    expect(
      stepState(call("search_files", {}, { result: { content: result("hits=5/5"), isError: false } })),
    ).toBe("5 matches");
    expect(
      stepState(
        call("search_files", {}, { result: { content: result("hits=50/120", "truncated"), isError: false } }),
      ),
    ).toBe("50+ matches");
    expect(
      stepState(
        call("search_files", {}, { result: { content: result("hits=3000+/…", "truncated"), isError: false } }),
      ),
    ).toBe("3000+ matches");
  });

  it("keeps read, adds seen for render_page, and keeps write, denied, undone and error states", () => {
    expect(
      stepState(call("read_file", { path: "a.md" }, { result: { content: envelope("x"), isError: false } })),
    ).toBe("read");
    expect(
      stepState(call("render_page", { path: "a.pdf" }, { result: { content: envelope("x"), isError: false } })),
    ).toBe("seen");
    expect(stepState(call("create_file", { path: "a.md" }))).toBe("created");
    expect(stepState(call("edit_file", { path: "a.md" }))).toBe("edited");
    expect(stepState(call("update_about"))).toBe("edited");
    expect(stepState(call("replace_file", { path: "a.md" }))).toBe("replaced");
    expect(stepState(call("remember", { fact: "x" }))).toBe("Remembered");
    expect(stepState(call("read_file", { path: "a.md" }, { state: "denied" }))).toBe("denied");
    expect(stepState(call("edit_file", { path: "a.md" }, { state: "undone" }))).toBe("undone");
    const error = {
      content: "status: error\ncode: NOT_FOUND\nreason: That file doesn't exist.\nhint: Try list_files.",
      isError: true,
    };
    expect(stepState(call("read_file", { path: "a.md" }, { state: "error", result: error }))).toBe(
      "That file doesn't exist.",
    );
  });
});

describe("steps.ts pending band helpers and line counts", () => {
  const diff = (additions: number, deletions: number): ToolCallView["diff"] => ({
    additions,
    deletions,
    lines: [],
  });

  it("gives each pending write its title and count", () => {
    expect(pendingWriteTitle("create_file")).toBe("Create a file?");
    expect(pendingWriteTitle("edit_file")).toBe("Edit a file?");
    expect(pendingWriteTitle("replace_file")).toBe("Replace a file?");
    expect(pendingWriteTitle("update_about")).toBe("Change the folder instructions?");
    expect(pendingWriteTitle("remember")).toBe("Remember this?");
    expect(
      pendingWriteCount(call("create_file", {}, { state: "pending", diff: diff(214, 0) })),
    ).toBe("214 lines");
    expect(pendingWriteCount(call("edit_file", {}, { state: "pending", diff: diff(2, 1) }))).toBe(
      "+2 −1",
    );
    expect(pendingWriteCount(call("replace_file", {}, { state: "pending", diff: diff(4, 3) }))).toBe(
      "+4 −3",
    );
    expect(pendingWriteCount(call("update_about", {}, { state: "pending", diff: diff(1, 0) }))).toBe(
      "+1 −0",
    );
    expect(pendingWriteCount(call("remember", {}, { state: "pending" }))).toBeNull();
  });

  it("counts content lines without counting a trailing newline", () => {
    expect(countLines("a")).toBe(1);
    expect(countLines("a\n")).toBe(1);
    expect(countLines("a\nb\n")).toBe(2);
    expect(countLines("a\nb")).toBe(2);
    expect(countLines("")).toBe(0);
    expect(countLines("\n")).toBe(1);
  });
});
