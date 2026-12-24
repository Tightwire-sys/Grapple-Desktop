/**
 * Rewrites LaTeX delimiters into the double-dollar form remark-math reads with
 * single-dollar math off, so currency stays text and `\,dt` keeps its backslash.
 * Fenced code, indented code, inline code and existing $$...$$ are left alone.
 */
export function normalizeMath(markdown: string): string {
  const lines = markdown.split("\n");
  const out: string[] = [];
  let inFence = false;
  let fenceChar = "";
  let fenceLength = 0;
  let inDollarBlock = false;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;

    if (inDollarBlock) {
      out.push(line);
      if (line.trim() === "$$") inDollarBlock = false;
      continue;
    }
    if (inFence) {
      out.push(line);
      const close = /^\s{0,3}(`{3,}|~{3,})\s*$/.exec(line);
      if (
        close &&
        close[1]![0] === fenceChar &&
        close[1]!.length >= fenceLength
      ) {
        inFence = false;
      }
      continue;
    }
    const fence = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      inFence = true;
      fenceChar = fence[1]![0]!;
      fenceLength = fence[1]!.length;
      out.push(line);
      continue;
    }
    if (line.trim() === "$$") {
      inDollarBlock = true;
      out.push(line);
      continue;
    }
    if (/^(?: {4}|\t)/.test(line)) {
      out.push(line);
      continue;
    }

    let remaining = line;
    for (;;) {
      const open = findDisplayOpen(remaining);
      if (open === -1) {
        out.push(transformInline(remaining));
        break;
      }
      const prefix = remaining.slice(0, open);
      const afterOpen = remaining.slice(open + 2);
      const sameLineClose = afterOpen.indexOf("\\]");
      let bodyRaw = "";
      let afterClose = "";
      let consumed = 0;
      let closed = false;

      if (sameLineClose !== -1) {
        bodyRaw = afterOpen.slice(0, sameLineClose);
        afterClose = afterOpen.slice(sameLineClose + 2);
        closed = true;
      } else {
        const collected = [afterOpen];
        for (let next = index + 1; next < lines.length; next += 1) {
          const candidate = lines[next]!;
          const closeAt = candidate.indexOf("\\]");
          if (closeAt !== -1) {
            collected.push(candidate.slice(0, closeAt));
            bodyRaw = collected.join("\n");
            afterClose = candidate.slice(closeAt + 2);
            consumed = next - index;
            closed = true;
            break;
          }
          collected.push(candidate);
        }
      }

      if (!closed) {
        out.push(transformInline(remaining));
        break;
      }

      if (prefix.trim().length > 0) out.push(transformInline(prefix));
      let content = bodyRaw;
      if (content.startsWith("\n")) content = content.slice(1);
      if (content.endsWith("\n")) content = content.slice(0, -1);
      out.push("$$");
      if (content.length > 0) {
        for (const bodyLine of content.split("\n")) out.push(bodyLine);
      }
      out.push("$$");

      index += consumed;
      remaining = afterClose;
      if (remaining.trim().length === 0) break;
    }
  }

  return out.join("\n");
}

/** Index of an unescaped `\[` outside inline code, or -1. */
function findDisplayOpen(line: string): number {
  let index = 0;
  while (index < line.length) {
    const char = line[index]!;
    if (char === "`") {
      const end = skipCodeSpan(line, index);
      if (end !== -1) {
        index = end;
        continue;
      }
    }
    if (char === "\\") {
      const next = line[index + 1];
      if (next === "\\") {
        index += 2;
        continue;
      }
      if (next === "[") return index;
      index += 2;
      continue;
    }
    index += 1;
  }
  return -1;
}

/** End index (after the closing backticks) of a code span starting at start. */
function skipCodeSpan(line: string, start: number): number {
  let run = 1;
  while (line[start + run] === "`") run += 1;
  let index = start + run;
  while (index < line.length) {
    if (line[index] === "`") {
      let closeRun = 1;
      while (line[index + closeRun] === "`") closeRun += 1;
      if (closeRun === run) return index + closeRun;
      index += closeRun;
      continue;
    }
    index += 1;
  }
  return -1;
}

function isSpace(char: string | undefined): boolean {
  return char === undefined || /\s/.test(char);
}

function isDigit(char: string | undefined): boolean {
  return char !== undefined && /[0-9]/.test(char);
}

function transformInline(line: string): string {
  let out = "";
  let index = 0;
  while (index < line.length) {
    const char = line[index]!;

    if (char === "`") {
      const end = skipCodeSpan(line, index);
      if (end !== -1) {
        out += line.slice(index, end);
        index = end;
        continue;
      }
    }

    if (char === "\\") {
      const next = line[index + 1];
      if (next === "$") {
        out += "\\$";
        index += 2;
        continue;
      }
      if (next === "(") {
        const end = line.indexOf("\\)", index + 2);
        if (end !== -1) {
          out += `$$${line.slice(index + 2, end)}$$`;
          index = end + 2;
          continue;
        }
      }
      if (next !== undefined) {
        out += char + next;
        index += 2;
        continue;
      }
      out += char;
      index += 1;
      continue;
    }

    if (char === "$") {
      if (line[index + 1] === "$") {
        const close = line.indexOf("$$", index + 2);
        if (close === -1) {
          out += line.slice(index);
          break;
        }
        out += line.slice(index, close + 2);
        index = close + 2;
        continue;
      }
      const opening = line[index + 1];
      if (opening !== undefined && !isSpace(opening)) {
        let close = -1;
        for (let at = index + 1; at < line.length; at += 1) {
          if (line[at] !== "$") continue;
          if (line[at - 1] === "\\") continue;
          if (line[at + 1] === "$") continue;
          if (isSpace(line[at - 1])) continue;
          if (isDigit(line[at + 1])) continue;
          close = at;
          break;
        }
        if (close !== -1) {
          out += `$$${line.slice(index + 1, close)}$$`;
          index = close + 1;
          continue;
        }
      }
      out += char;
      index += 1;
      continue;
    }

    out += char;
    index += 1;
  }
  return out;
}
