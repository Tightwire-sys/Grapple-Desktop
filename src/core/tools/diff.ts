import { structuredPatch } from "diff";
import type { ToolDiff, ToolDiffLine } from "../types";

/** A unified diff with 3 context lines, from jsdiff's structuredPatch. */
export function computeToolDiff(
  path: string,
  before: string | null,
  after: string,
): ToolDiff {
  const patch = structuredPatch(
    "",
    "",
    before ?? "",
    after,
    undefined,
    undefined,
    { context: 3 },
  );
  const lines: ToolDiffLine[] = [];
  let additions = 0;
  let deletions = 0;
  for (const hunk of patch.hunks) {
    lines.push({
      kind: "hunk",
      text: `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`,
    });
    for (const raw of hunk.lines) {
      if (raw.startsWith("+")) {
        additions += 1;
        lines.push({ kind: "add", text: raw });
      } else if (raw.startsWith("-")) {
        deletions += 1;
        lines.push({ kind: "del", text: raw });
      } else if (raw.startsWith("\\")) {
        lines.push({ kind: "context", text: raw });
      } else {
        lines.push({ kind: "context", text: raw.startsWith(" ") ? raw : ` ${raw}` });
      }
    }
  }
  void path;
  return { lines, additions, deletions };
}
