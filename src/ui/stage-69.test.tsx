// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import JSZip from "jszip";
import { TOOL_DEFINITIONS } from "../core/tools/definitions";
import type { Message, Receipt, ToolCallView } from "../core/types";
import { AssistantMessage } from "./workspace/ChatPanel";
import ReceiptPanel from "./ReceiptPanel";
import { readDocumentSource } from "./files/doc-build";
import { docxParts } from "../core/documents/docx";
import { parseMarkdown } from "../core/documents/markdown";
import { buildDocx } from "./files/doc-build";
import { libraryList } from "../ipc/library";

vi.mock("../ipc/library", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../ipc/library")>();
  return { ...actual, libraryList: vi.fn() };
});
vi.mock("./workspace/DocxView", () => ({
  default: () => <div data-testid="docx-view" />,
}));
vi.mock("./workspace/PdfView", () => ({
  default: () => <div data-testid="pdf-view" />,
}));

const NOW = "2026-12-20T10:00:00.000Z";

function call(
  name: string,
  input: Record<string, unknown>,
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

function reply(rounds: Array<{ text: string; calls: ToolCallView[] }>): Message {
  return {
    id: "m1",
    role: "assistant",
    text: "Done.",
    createdAt: NOW,
    rounds: rounds as Message["rounds"],
  };
}

beforeEach(() => {
  vi.mocked(libraryList).mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("stage 69: document source and the narrow receipt", () => {
  it("shows the builds line as Builds PDF", () => {
    const { container } = render(
      <AssistantMessage
        message={reply([
          {
            text: "",
            calls: [
              call(
                "create_document",
                { path: "study-guide.pdf", content: "# Sleep" },
                {
                  state: "pending",
                  diff: {
                    additions: 1,
                    deletions: 0,
                    lines: [{ kind: "add", text: "+# Sleep" }],
                  },
                  build: {
                    docPath: "Project/study-guide.pdf",
                    format: "pdf",
                    bytes: new Uint8Array([37, 80, 68, 70]),
                  },
                },
              ),
            ],
          },
        ])}
        receipt={undefined}
        streaming={false}
        project="Project"
        onSelect={() => {}}
        onOpenSettings={() => {}}
      />,
    );
    const out = container.querySelector<HTMLElement>(".rd-write-out")!;
    expect(out.textContent).toBe("Builds PDF");
    expect(out.querySelector(".rd-fmt")?.textContent).toBe("PDF");
  });

  it("round-trips a real .docx source and marks it stale when document.xml changes", async () => {
    const source = "# Sleep\n\nThree **questions** carry the review.\n";
    const parts = docxParts(parseMarkdown(source), { title: "study-guide", source });
    const bytes = await buildDocx(parts);
    const read = await readDocumentSource("Project/study-guide.docx", bytes);
    expect(read).toEqual({ source, fresh: true });

    const zip = await JSZip.loadAsync(bytes);
    const documentXml = await zip.file("word/document.xml")!.async("string");
    zip.file("word/document.xml", `${documentXml}<!-- changed -->`);
    const changed = await zip.generateAsync({ type: "uint8array" });
    const stale = await readDocumentSource("Project/study-guide.docx", changed);
    expect(stale).toEqual({ source, fresh: false });
  });

  it("renders two pasted images and a long-named file in the new attachment markup", () => {
    const receipt: Receipt = {
      id: "r1",
      provider: "openrouter",
      model: "deepseek/deepseek-v4.1-flash",
      answeredModel: "deepseek/deepseek-v4.1-flash",
      servedBy: "Anyscale",
      via: "openrouter",
      startedAt: NOW,
      finishedAt: NOW,
      request: { url: "https://openrouter.ai/api/v1/chat/completions", headers: {}, body: "{}" },
      response: { status: 200, stopReason: "tool_calls" },
      usage: {
        inputTokens: 48578,
        cacheReadTokens: 38528,
        outputTokens: 2822,
        reasoningTokens: 757,
      },
      cost: { actualCents: 0.32, priceFileDate: "openrouter" },
      images: [
        {
          sha256: `852351e3608e${"a".repeat(52)}`,
          mediaType: "image/png",
          bytes: 98795,
          width: 612,
          height: 792,
          name: "",
        },
        {
          sha256: `946bde47556b${"b".repeat(52)}`,
          mediaType: "image/png",
          bytes: 38366,
          width: 612,
          height: 792,
          name: "Pasted image",
        },
      ],
      files: [
        {
          sha256: `cd${"c".repeat(62)}`,
          ext: "docx",
          name: "Sleep study notes, draft 3 (final).docx",
          bytes: 1_258_291,
          kind: "docx",
          tokens: 4100,
          sentAs: "text",
        },
      ],
    };
    const { container } = render(<ReceiptPanel receipt={receipt} />);
    const rows = [...container.querySelectorAll<HTMLElement>(".rd-rcpt-att")];
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row.querySelector(".rd-rcpt-att-top")).toBeTruthy();
      expect(row.querySelector(".rd-rcpt-att-sub")).toBeTruthy();
    }
    expect(rows[0]?.querySelector(".rd-rcpt-att-name")?.textContent).toBe("PNG image, 612×792");
    expect(rows[1]?.querySelector(".rd-rcpt-att-name")?.textContent).toBe("PNG image, 612×792");
    expect(rows[0]?.querySelector(".rd-rcpt-att-size")?.textContent).toBe("98,795 B");
    expect(rows[0]?.querySelector(".rd-rcpt-att-sub")?.textContent).toContain("sent as image");
    expect(rows[0]?.querySelector(".rd-rcpt-att-sub")?.textContent).toContain("tokens est. unknown");
    expect(rows[0]?.querySelector(".rd-rcpt-att-sub")?.textContent).toContain("852351e3608e");

    const fileRow = rows[2]!;
    const nameSpan = fileRow.querySelector(".rd-rcpt-att-name")!;
    expect(nameSpan.textContent).toBe("Sleep study notes, draft 3 (final).docx");
    expect(nameSpan.querySelector("svg[data-icon='file-doc-16']")).toBeTruthy();
    expect(fileRow.querySelector(".rd-rcpt-att-size")?.textContent).toBe("1.2 MB");
    expect(fileRow.querySelector(".rd-rcpt-att-sub")?.textContent).toBe(
      "Word · sent as text · ~4.1k est.",
    );

    const tokenLines = [...container.querySelectorAll<HTMLElement>(".t-slip .t-line")]
      .map((line) => ({
        label: line.querySelector(".k")?.textContent?.trim() ?? "",
        value: line.querySelector(".v")?.textContent?.trim() ?? "",
      }))
      .filter((line) => ["Tokens in", "Cached", "Cache write", "Tokens out", "Reasoning"].includes(line.label));
    expect(tokenLines).toEqual([
      { label: "Tokens in", value: "48,578" },
      { label: "Cached", value: "38,528" },
      { label: "Tokens out", value: "2,822" },
      { label: "Reasoning", value: "757" },
    ]);
  });

  it("uses the exact tool descriptions from stage 69", () => {
    const byName = new Map(TOOL_DEFINITIONS.map((tool) => [tool.name, tool]));
    expect(byName.get("create_document")?.description).toBe(
      "Make a Word document (.docx) or a PDF (.pdf) in the project from Markdown. The path's ending picks the format; make only the format the person asked for, and Word if they didn't say. Grapple keeps your Markdown inside the document, so read_file on it later returns that Markdown, and edit_file or replace_file on the document's own path changes it. Supported: headings, paragraphs, bold, italic, inline code, links, bullet and numbered lists, block quotes, code blocks, tables and horizontal rules. The person sees and approves each change before it's saved.",
    );
    expect(byName.get("edit_file")?.description).toBe(
      "Replace old_text with new_text in a text file; old_text must match exactly once. Don't use this to make a new file; use create_file. On a Word document or PDF that Grapple made, this changes its Markdown and rebuilds it. The person sees and approves each change before it's saved.",
    );
    expect(byName.get("replace_file")?.description).toBe(
      "Replace the whole text of an existing file in the project. Don't use this for a small change; use edit_file. On a Word document or PDF that Grapple made, this changes its Markdown and rebuilds it. The person sees and approves each change before it's saved.",
    );
  });
});
