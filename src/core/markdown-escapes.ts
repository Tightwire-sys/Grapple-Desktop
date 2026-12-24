/**
 * Drops the Markdown escapes a reader never needed. Lexical escapes every `*`,
 * `_`, `` ` `` and `~`, so `snake_case_name` would be sent as `snake\_case\_name`.
 * A backslash is only removed where the character cannot form emphasis anyway.
 */

const WORD = /[A-Za-z0-9]/;
const SPACE = /\s/;

function isWord(char: string | undefined): boolean {
  return char !== undefined && WORD.test(char);
}

function isEdgeOrSpace(char: string | undefined): boolean {
  return char === undefined || SPACE.test(char);
}

function shouldTidy(escaped: string, before: string | undefined, after: string | undefined): boolean {
  if (escaped === "~") return before !== "~" && after !== "~";
  if (escaped === "_" && isWord(before) && isWord(after)) return true;
  // `*` and `_` only emphasize with a space or line edge on both sides.
  return isEdgeOrSpace(before) && isEdgeOrSpace(after);
}

/**
 * True when only whitespace and block markers come before an escape. Removing
 * it there would start a list, a quote-nested list or a horizontal rule. Prior
 * escapes are ignored so `\* \* \*` stays escaped too.
 */
function isBlockPrefix(prefix: string): boolean {
  return /^(?:\s+|>[ \t]*|[-+*_]\s+|\d+[.)]\s+)*$/.test(prefix.replace(/\\/g, ""));
}

/** One line, outside fenced code. */
function tidyLine(line: string): string {
  let out = "";
  let index = 0;
  let codeDelimiter = 0;

  while (index < line.length) {
    const char = line[index] ?? "";
    const next = line[index + 1];

    if (char === "\\" && next !== undefined) {
      if (codeDelimiter === 0 && (next === "_" || next === "*" || next === "~")) {
        // A following escaped tilde is still a tilde neighbor, so adjacent
        // escapes stay escaped and never join into a strikethrough pair.
        const afterRaw = line[index + 2];
        const after = afterRaw === "\\" && line[index + 3] === "~" ? "~" : afterRaw;
        const atBlockStart =
          (next === "_" || next === "*") && isBlockPrefix(line.slice(0, index));
        if (!atBlockStart && shouldTidy(next, line[index - 1], after)) {
          out += next;
          index += 2;
          continue;
        }
      }
      out += char + next;
      index += 2;
      continue;
    }

    if (char === "`") {
      let run = 1;
      while (line[index + run] === "`") run += 1;
      if (codeDelimiter === 0) codeDelimiter = run;
      else if (codeDelimiter === run) codeDelimiter = 0;
      out += "`".repeat(run);
      index += run;
      continue;
    }

    out += char;
    index += 1;
  }

  return out;
}

/** Never touches inline code spans or fenced code blocks. */
export function tidyEscapes(markdown: string): string {
  let inFence = false;
  return markdown
    .split("\n")
    .map((line) => {
      const fence = /^\s*(`{3,})/.exec(line);
      if (inFence) {
        if (fence !== null) inFence = false;
        return line;
      }
      if (fence !== null) {
        inFence = true;
        return line;
      }
      return tidyLine(line);
    })
    .join("\n");
}
