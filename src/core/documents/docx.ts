import {
  DOCX_FONT,
  DOCX_FONT_FALLBACK,
  DOCX_PAGE_HEIGHT_TWIPS,
  DOCX_PAGE_MARGIN_TWIPS,
  DOCX_PAGE_WIDTH_TWIPS,
} from "../config";
import { EMBEDDED_SOURCE_PATH, buildEmbeddedSource } from "./embedded";
import type { Block, Inline } from "./markdown";

const WORD_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const DOCUMENT_PART = "word/doc" + "ument.xml";
const DOCUMENT_RELS_PART = "word/_rels/doc" + "ument.xml.rels";
const WORD_MAIN = "application/vnd.openxmlformats-officedocu" + "ment.wordprocessingml";

export function cleanXml(text: string): string {
  let out = "";
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (
      code === 0x9 ||
      code === 0xa ||
      code === 0xd ||
      (code >= 0x20 && code <= 0xd7ff) ||
      (code >= 0xe000 && code <= 0xfffd) ||
      (code >= 0x10000 && code <= 0x10ffff)
    ) {
      out += char;
    }
  }
  return out;
}

function escapeXml(text: string): string {
  return cleanXml(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

interface RenderContext {
  links: Map<string, string>;
}

function linkId(context: RenderContext, url: string): string {
  const existing = context.links.get(url);
  if (existing !== undefined) return existing;
  const id = `rId${context.links.size + 3}`;
  context.links.set(url, id);
  return id;
}

function runXml(inlines: Inline, context: RenderContext, forceBold = false): string {
  if (inlines.text.length === 0) return "";
  const props: string[] = [];
  if (inlines.code === true) props.push('<w:rStyle w:val="CodeChar"/>');
  if (inlines.bold === true || forceBold) props.push("<w:b/>");
  if (inlines.italic === true) props.push("<w:i/>");
  const rPr = props.length > 0 ? `<w:rPr>${props.join("")}</w:rPr>` : "";
  let inner = "";
  for (const part of inlines.text.split(/(\n|\t)/)) {
    if (part === "\n") inner += "<w:br/>";
    else if (part === "\t") inner += "<w:tab/>";
    else if (part.length > 0) inner += `<w:t xml:space="preserve">${escapeXml(part)}</w:t>`;
  }
  const run = `<w:r>${rPr}${inner}</w:r>`;
  if (inlines.url === undefined) return run;
  return `<w:hyperlink r:id="${linkId(context, inlines.url)}" w:history="1">${run}</w:hyperlink>`;
}

function runsXml(inlines: readonly Inline[], context: RenderContext, forceBold = false): string {
  return inlines.map((run) => runXml(run, context, forceBold)).join("");
}

function paragraph(properties: string, runs: string): string {
  const pPr = properties.length > 0 ? `<w:pPr>${properties}</w:pPr>` : "";
  return `<w:p>${pPr}${runs}</w:p>`;
}

function blockXml(block: Block, context: RenderContext): string {
  switch (block.type) {
    case "heading":
      return paragraph(
        `<w:pStyle w:val="Heading${block.level}"/>`,
        runsXml(block.inlines, context),
      );
    case "paragraph":
      return paragraph('<w:pStyle w:val="Normal"/>', runsXml(block.inlines, context));
    case "quote":
      return paragraph('<w:pStyle w:val="Quote"/>', runsXml(block.inlines, context));
    case "code":
      return paragraph('<w:pStyle w:val="Code"/>', runXml(
        { type: "text", text: block.text, code: true },
        context,
      ));
    case "rule":
      return paragraph(
        '<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="auto"/></w:pBdr>',
        "",
      );
    case "list":
      return block.items
        .map((item) => {
          const numId = item.ordered ? 2 : 1;
          return paragraph(
            `<w:pStyle w:val="ListParagraph"/><w:numPr><w:ilvl w:val="${item.level}"/><w:numId w:val="${numId}"/></w:numPr>`,
            runsXml(item.inlines, context),
          );
        })
        .join("");
    case "table": {
      const columns = Math.max(block.header.length, ...block.rows.map((row) => row.length));
      if (columns === 0) return "";
      const usable = DOCX_PAGE_WIDTH_TWIPS - DOCX_PAGE_MARGIN_TWIPS * 2;
      const width = Math.floor(usable / columns);
      const grid = Array.from({ length: columns }, () => `<w:gridCol w:w="${width}"/>`).join("");
      const cell = (inlines: readonly Inline[], bold = false): string =>
        `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/></w:tcPr>${paragraph(
          '<w:pStyle w:val="Normal"/>',
          runsXml(inlines, context, bold),
        )}</w:tc>`;
      const header = `<w:tr><w:trPr><w:tblHeader/></w:trPr>${block.header
        .map((item) => cell(item, true))
        .join("")}</w:tr>`;
      const rows = block.rows
        .map((row) => `<w:tr>${row.map((item) => cell(item)).join("")}</w:tr>`)
        .join("");
      return `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="0" w:type="auto"/><w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/></w:tblPr><w:tblGrid>${grid}</w:tblGrid>${header}${rows}</w:tbl>`;
    }
  }
}

function stylesXml(): string {
  const font = escapeXml(DOCX_FONT);
  const fallback = escapeXml(DOCX_FONT_FALLBACK);
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="${WORD_NS}">
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:eastAsia="${fallback}" w:cs="${fallback}"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="259" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="9"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="40"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="9"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="200" w:after="100"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="9"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="160" w:after="80"/><w:outlineLvl w:val="2"/></w:pPr><w:rPr><w:b/><w:sz w:val="26"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:ind w:left="720" w:right="720"/></w:pPr><w:rPr><w:i/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:uiPriority w:val="34"/><w:qFormat/></w:style>
<w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Courier New"/><w:sz w:val="20"/></w:rPr></w:style>
<w:style w:type="character" w:styleId="CodeChar"><w:name w:val="Code Char"/><w:qFormat/><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Courier New"/><w:sz w:val="20"/></w:rPr></w:style>
<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="auto"/><w:left w:val="single" w:sz="4" w:space="0" w:color="auto"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="auto"/><w:right w:val="single" w:sz="4" w:space="0" w:color="auto"/><w:insideH w:val="single" w:sz="4" w:space="0" w:color="auto"/><w:insideV w:val="single" w:sz="4" w:space="0" w:color="auto"/></w:tblBorders></w:tblPr></w:style>
</w:styles>`;
}

function numberingXml(): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="${WORD_NS}">
<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl><w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="◦"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="1440" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum>
<w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl><w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%2."/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="1440" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum>
<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
<w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
</w:numbering>`;
}

function contentTypesXml(): string {
  const main = WORD_MAIN;
  const documentType = main + ".doc" + "ument.main+xml";
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Default Extension="md" ContentType="text/markdown"/>
<Override PartName="/${DOCUMENT_PART}" ContentType="${documentType}"/>
<Override PartName="/word/styles.xml" ContentType="${main}.styles+xml"/>
<Override PartName="/word/numbering.xml" ContentType="${main}.numbering+xml"/>
<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
</Types>`;
}

function rootRelsXml(): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="${REL_NS}/officeDocument" Target="${DOCUMENT_PART}"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
<Relationship Id="rIdGrappleSource" Type="https://grapple.app/relationships/source" Target="${EMBEDDED_SOURCE_PATH}"/>
</Relationships>`;
}

function documentRelsXml(links: Map<string, string>): string {
  const linkRels = [...links.entries()]
    .map(
      ([url, id]) =>
        `<Relationship Id="${id}" Type="${REL_NS}/hyperlink" Target="${escapeXml(url)}" TargetMode="External"/>`,
    )
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="${REL_NS}/styles" Target="styles.xml"/>
<Relationship Id="rId2" Type="${REL_NS}/numbering" Target="numbering.xml"/>
${linkRels}</Relationships>`;
}

function coreXml(title: string): string {
  const clean = title.endsWith(".docx") ? title.slice(0, -".docx".length) : title;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${escapeXml(clean)}</dc:title></cp:coreProperties>`;
}

/** Turn the Markdown model into the Word package parts, with the Markdown source embedded. Deterministic and clock-free. */
export function docxParts(
  model: readonly Block[],
  options: { title: string; source?: string },
): Record<string, string> {
  const context: RenderContext = { links: new Map() };
  const body = model.map((block) => blockXml(block, context)).join("");
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="${WORD_NS}" xmlns:r="${REL_NS}"><w:body>${body}<w:sectPr><w:pgSz w:w="${DOCX_PAGE_WIDTH_TWIPS}" w:h="${DOCX_PAGE_HEIGHT_TWIPS}"/><w:pgMar w:top="${DOCX_PAGE_MARGIN_TWIPS}" w:right="${DOCX_PAGE_MARGIN_TWIPS}" w:bottom="${DOCX_PAGE_MARGIN_TWIPS}" w:left="${DOCX_PAGE_MARGIN_TWIPS}" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`;
  return {
    "[Content_Types].xml": contentTypesXml(),
    "_rels/.rels": rootRelsXml(),
    [DOCUMENT_PART]: document,
    "word/styles.xml": stylesXml(),
    "word/numbering.xml": numberingXml(),
    [DOCUMENT_RELS_PART]: documentRelsXml(context.links),
    "docProps/core.xml": coreXml(options.title),
    [EMBEDDED_SOURCE_PATH]: buildEmbeddedSource(options.source ?? "", document),
  };
}
