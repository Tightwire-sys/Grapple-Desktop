import {
  PDF_FONTS,
  PDF_FONT_SIZE_PT,
  PDF_MONO_FONTS,
  PDF_MONO_SIZE_PT,
} from "../config";
import { cleanXml } from "./docx";
import type { Block, Inline, ListItem } from "./markdown";

/** A Typst double-quoted string literal. Never markup. */
export function typstString(text: string): string {
  const escaped = cleanXml(text)
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\t/g, "\\t");
  return `"${escaped}"`;
}

function inlineToTypst(inline: Inline): string {
  let out =
    inline.code === true
      ? `#raw(${typstString(inline.text)})`
      : `#${typstString(inline.text)}`;
  if (inline.italic === true) out = `#emph[${out}]`;
  if (inline.bold === true) out = `#strong[${out}]`;
  if (inline.url !== undefined) out = `#link(${typstString(inline.url)})[${out}]`;
  return out;
}

function inlinesToTypst(inlines: readonly Inline[]): string {
  return inlines.map(inlineToTypst).join("");
}

interface NestedList {
  ordered: boolean;
  items: Inline[][];
}

interface ListEntry {
  inlines: Inline[];
  nested: NestedList[];
}

interface ListGroup {
  ordered: boolean;
  entries: ListEntry[];
}

function listFunction(group: ListGroup): string {
  const name = group.ordered ? "enum" : "list";
  const entries = group.entries
    .map((entry) => {
      const nested = entry.nested
        .map((child) => {
          const childName = child.ordered ? "enum" : "list";
          const items = child.items
            .map((inlines) => `[${inlinesToTypst(inlines)}]`)
            .join(", ");
          return `#${childName}(tight: true, ${items})`;
        })
        .join("");
      return `[${inlinesToTypst(entry.inlines)}${nested}]`;
    })
    .join(", ");
  return `#${name}(tight: true, ${entries})`;
}

function listBlockToTypst(items: readonly ListItem[]): string {
  const groups: ListGroup[] = [];
  let current: ListGroup | null = null;
  let currentEntry: ListEntry | null = null;
  for (const item of items) {
    if (item.level === 0) {
      if (current === null || current.ordered !== item.ordered) {
        current = { ordered: item.ordered, entries: [] };
        groups.push(current);
      }
      currentEntry = { inlines: item.inlines, nested: [] };
      current.entries.push(currentEntry);
      continue;
    }
    if (current === null) {
      current = { ordered: item.ordered, entries: [] };
      groups.push(current);
    }
    if (currentEntry === null) {
      currentEntry = { inlines: [], nested: [] };
      current.entries.push(currentEntry);
    }
    const last = currentEntry.nested[currentEntry.nested.length - 1];
    if (last !== undefined && last.ordered === item.ordered) {
      last.items.push(item.inlines);
    } else {
      currentEntry.nested.push({ ordered: item.ordered, items: [item.inlines] });
    }
  }
  return groups.map(listFunction).join("\n");
}

function tableToTypst(block: Extract<Block, { type: "table" }>): string {
  const columns = Math.max(block.header.length, ...block.rows.map((row) => row.length));
  if (columns === 0) return "";
  const cell = (inlines: readonly Inline[]): string => `[${inlinesToTypst(inlines)}]`;
  const header = block.header.map(cell).join(", ");
  const rows = block.rows.map((row) => row.map(cell).join(", "));
  const args = [
    `columns: ${columns}`,
    "stroke: 0.5pt + gray",
    `table.header(${header})`,
    ...rows,
  ];
  return `#table(${args.join(", ")})`;
}

function blockToTypst(block: Block): string {
  switch (block.type) {
    case "heading":
      return `#heading(level: ${block.level})[${inlinesToTypst(block.inlines)}]`;
    case "paragraph":
      return `#par[${inlinesToTypst(block.inlines)}]`;
    case "list":
      return listBlockToTypst(block.items);
    case "quote":
      return `#quote(block: true)[${inlinesToTypst(block.inlines)}]`;
    case "code":
      return `#raw(block: true, ${typstString(block.text)})`;
    case "rule":
      return "#line(length: 100%, stroke: 0.5pt + gray)";
    case "table":
      return tableToTypst(block);
  }
}

/** Turn the Markdown model into deterministic Typst source with every text piece in a string literal. */
export function typstSource(
  model: readonly Block[],
  options: { title: string; source: string },
): string {
  const fonts = PDF_FONTS.map(typstString).join(", ");
  const mono = PDF_MONO_FONTS.map(typstString).join(", ");
  const preamble = [
    `#set document(title: ${typstString(options.title)})`,
    `#pdf.attach("grapple-source.md", bytes(${typstString(options.source)}), mime-type: "text/markdown", description: "Grapple source")`,
    '#set page(paper: "us-letter", margin: 1in)',
    `#set text(font: (${fonts}), size: ${PDF_FONT_SIZE_PT}pt, lang: "en")`,
    `#show raw: set text(font: (${mono}), size: ${PDF_MONO_SIZE_PT}pt)`,
    "#set par(justify: false, leading: 0.65em)",
    "#show heading: set block(above: 1.4em, below: 0.7em)",
    "#show link: underline",
  ].join("\n");
  const body = model.map(blockToTypst).join("\n");
  return body.length > 0 ? `${preamble}\n\n${body}\n` : `${preamble}\n`;
}
