export interface Inline {
  type: "text";
  text: string;
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
  url?: string;
}

export interface ListItem {
  level: 0 | 1;
  ordered: boolean;
  inlines: Inline[];
}

export type Block =
  | { type: "heading"; level: 1 | 2 | 3; inlines: Inline[] }
  | { type: "paragraph"; inlines: Inline[] }
  | { type: "list"; ordered: boolean; items: ListItem[] }
  | { type: "quote"; inlines: Inline[] }
  | { type: "code"; text: string; language?: string }
  | { type: "rule" }
  | { type: "table"; header: Inline[][]; rows: Inline[][][] };

interface InlineStyle {
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
  url?: string;
}

function sameStyle(left: Inline, right: InlineStyle): boolean {
  return (
    (left.bold === true) === (right.bold === true) &&
    (left.italic === true) === (right.italic === true) &&
    (left.code === true) === (right.code === true) &&
    left.url === right.url
  );
}

function makeInline(text: string, style: InlineStyle): Inline {
  return {
    type: "text",
    text,
    ...(style.bold === true ? { bold: true } : {}),
    ...(style.italic === true ? { italic: true } : {}),
    ...(style.code === true ? { code: true } : {}),
    ...(style.url === undefined ? {} : { url: style.url }),
  };
}

function linkEnd(source: string, open: number): number {
  let depth = 0;
  for (let index = open; index < source.length; index += 1) {
    const char = source[index];
    if (char === "(") depth += 1;
    else if (char === ")") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function pushInline(out: Inline[], text: string, style: InlineStyle): void {
  if (text.length === 0) return;
  const last = out[out.length - 1];
  if (last !== undefined && sameStyle(last, style)) {
    last.text += text;
    return;
  }
  out.push(makeInline(text, style));
}

function parseInline(source: string, style: InlineStyle = {}): Inline[] {
  const out: Inline[] = [];
  let buffer = "";
  const flush = (): void => {
    if (buffer.length === 0) return;
    pushInline(out, buffer, style);
    buffer = "";
  };
  let index = 0;
  while (index < source.length) {
    const char = source[index] ?? "";

    if (char === "`") {
      const end = source.indexOf("`", index + 1);
      if (end !== -1) {
        flush();
        pushInline(out, source.slice(index + 1, end), { ...style, code: true });
        index = end + 1;
        continue;
      }
    }

    if (char === "!" && source[index + 1] === "[") {
      const bracket = source.indexOf("](", index + 2);
      if (bracket !== -1) {
        const paren = linkEnd(source, bracket + 1);
        if (paren !== -1) {
          buffer += source.slice(index, paren + 1);
          index = paren + 1;
          continue;
        }
      }
    }

    if (char === "[") {
      const bracket = source.indexOf("]", index + 1);
      if (bracket !== -1 && source[bracket + 1] === "(") {
        const paren = linkEnd(source, bracket + 1);
        if (paren !== -1) {
          const label = source.slice(index + 1, bracket);
          const url = source.slice(bracket + 2, paren).trim();
          flush();
          if (/^(?:https?:|mailto:)/i.test(url)) {
            out.push(...parseInline(label, { ...style, url }));
          } else {
            pushInline(out, label, style);
          }
          index = paren + 1;
          continue;
        }
      }
    }

    if (char === "*") {
      if (source[index + 1] === "*") {
        const end = source.indexOf("**", index + 2);
        if (end !== -1 && end > index + 2) {
          flush();
          out.push(...parseInline(source.slice(index + 2, end), { ...style, bold: true }));
          index = end + 2;
          continue;
        }
      } else {
        const end = source.indexOf("*", index + 1);
        if (end !== -1 && end > index + 1) {
          flush();
          out.push(...parseInline(source.slice(index + 1, end), { ...style, italic: true }));
          index = end + 1;
          continue;
        }
      }
    }

    if (char === "_") {
      const before = source[index - 1] ?? "";
      if (!/[A-Za-z0-9]/.test(before)) {
        const end = source.indexOf("_", index + 1);
        if (end !== -1 && end > index + 1) {
          const after = source[end + 1] ?? "";
          if (!/[A-Za-z0-9]/.test(after)) {
            flush();
            out.push(...parseInline(source.slice(index + 1, end), { ...style, italic: true }));
            index = end + 1;
            continue;
          }
        }
      }
    }

    buffer += char;
    index += 1;
  }
  flush();
  return out;
}

function indentWidth(prefix: string): number {
  let width = 0;
  for (const char of prefix) width += char === "\t" ? 4 : 1;
  return width;
}

const HEADING = /^ {0,3}(#{1,6})\s+(.*)$/;
const RULE = /^ {0,3}(?:-\s*){3,}$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const QUOTE = /^ {0,3}>\s?(.*)$/;
const BULLET = /^(\s*)[-*+]\s+(.*)$/;
const NUMBERED = /^(\s*)(\d+)[.)]\s+(.*)$/;

function splitTableRow(line: string): string[] {
  let text = line.trim();
  if (text.startsWith("|")) text = text.slice(1);
  if (text.endsWith("|")) text = text.slice(0, -1);
  return text.split("|").map((cell) => cell.trim());
}

function isTableDelimiter(line: string): boolean {
  if (!line.includes("|") && !line.trim().startsWith("---")) return false;
  const cells = splitTableRow(line);
  return cells.length > 0 && cells.every((cell) => /^:?-{1,}:?$/.test(cell));
}

function isTableStart(lines: readonly string[], index: number): boolean {
  const line = lines[index] ?? "";
  const next = lines[index + 1] ?? "";
  return line.includes("|") && isTableDelimiter(next);
}

function parseBlocks(lines: readonly string[]): Block[] {
  const blocks: Block[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index] ?? "";
    if (line.trim().length === 0) {
      index += 1;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence !== null) {
      const marker = fence[1] ?? "```";
      const fenceChar = marker[0] ?? "`";
      const language = (fence[2] ?? "").trim();
      const content: string[] = [];
      index += 1;
      while (index < lines.length) {
        const candidate = lines[index] ?? "";
        const trimmed = candidate.trim();
        if (
          trimmed.startsWith(fenceChar.repeat(3)) &&
          trimmed.split("").every((char) => char === fenceChar)
        ) {
          index += 1;
          break;
        }
        content.push(candidate);
        index += 1;
      }
      blocks.push({
        type: "code",
        text: content.join("\n"),
        ...(language.length > 0 ? { language } : {}),
      });
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading !== null) {
      const level = Math.min((heading[1] ?? "#").length, 3) as 1 | 2 | 3;
      blocks.push({
        type: "heading",
        level,
        inlines: parseInline((heading[2] ?? "").trim()),
      });
      index += 1;
      continue;
    }

    if (RULE.test(line)) {
      blocks.push({ type: "rule" });
      index += 1;
      continue;
    }

    if (isTableStart(lines, index)) {
      const header = splitTableRow(line).map((cell) => parseInline(cell));
      index += 2;
      const rows: Inline[][][] = [];
      let columns = header.length;
      while (index < lines.length) {
        const rowLine = lines[index] ?? "";
        if (rowLine.trim().length === 0 || !rowLine.includes("|")) break;
        const cells = splitTableRow(rowLine).map((cell) => parseInline(cell));
        columns = Math.max(columns, cells.length);
        rows.push(cells);
        index += 1;
      }
      while (header.length < columns) header.push([]);
      for (const row of rows) while (row.length < columns) row.push([]);
      blocks.push({ type: "table", header, rows });
      continue;
    }

    if (QUOTE.test(line)) {
      const quoteLines: string[] = [];
      while (index < lines.length) {
        const match = QUOTE.exec(lines[index] ?? "");
        if (match === null) break;
        quoteLines.push(match[1] ?? "");
        index += 1;
      }
      blocks.push({ type: "quote", inlines: parseInline(quoteLines.join("\n")) });
      continue;
    }

    const bullet = BULLET.exec(line);
    const numbered = NUMBERED.exec(line);
    if (bullet !== null || numbered !== null) {
      const items: ListItem[] = [];
      let firstOrdered = numbered !== null;
      while (index < lines.length) {
        const current = lines[index] ?? "";
        const bulletMatch = BULLET.exec(current);
        const numberMatch = NUMBERED.exec(current);
        if (bulletMatch === null && numberMatch === null) break;
        const indent = indentWidth(
          bulletMatch !== null ? (bulletMatch[1] ?? "") : (numberMatch?.[1] ?? ""),
        );
        const ordered = numberMatch !== null;
        const text =
          bulletMatch !== null ? (bulletMatch[2] ?? "") : (numberMatch?.[3] ?? "");
        if (items.length === 0) firstOrdered = ordered;
        items.push({
          level: indent >= 2 ? 1 : 0,
          ordered,
          inlines: parseInline(text),
        });
        index += 1;
      }
      blocks.push({ type: "list", ordered: firstOrdered, items });
      continue;
    }

    const paragraph: string[] = [line];
    index += 1;
    while (index < lines.length) {
      const next = lines[index] ?? "";
      if (next.trim().length === 0) break;
      if (
        HEADING.test(next) ||
        RULE.test(next) ||
        FENCE.test(next) ||
        QUOTE.test(next) ||
        BULLET.test(next) ||
        NUMBERED.test(next) ||
        isTableStart(lines, index)
      ) {
        break;
      }
      paragraph.push(next);
      index += 1;
    }
    blocks.push({ type: "paragraph", inlines: parseInline(paragraph.join("\n")) });
  }

  return blocks;
}

/** Parse Markdown into a small block model. A marker line is plain text now. */
export function parseMarkdown(source: string): Block[] {
  const normalized = source.replace(/\r\n|\r/g, "\n");
  const lines = normalized.split("\n");
  return parseBlocks(lines);
}
