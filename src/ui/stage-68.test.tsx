// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { TOOL_DEFINITIONS } from "../core/tools/definitions";
import type { Message, ToolCallView } from "../core/types";
import { AssistantMessage } from "./workspace/ChatPanel";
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

function renderReply(message: Message, project = "Project") {
  return render(
    <AssistantMessage
      message={message}
      receipt={undefined}
      streaming={false}
      project={project}
      onSelect={() => {}}
      onOpenSettings={() => {}}
    />,
  );
}

const PDF_BUILD = {
  docPath: "Project/study-guide.pdf",
  format: "pdf" as const,
  bytes: new Uint8Array([37, 80, 68, 70]),
};

beforeEach(() => {
  vi.mocked(libraryList).mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("stage 68: the Allow card for a PDF", () => {
  it("shows Builds PDF", () => {
    const { container } = renderReply(
      reply([
        {
          text: "",
          calls: [
            call(
              "create_document",
              { path: "study-guide.pdf", content: "# Sleep\n\nBody" },
              {
                state: "pending",
                diff: {
                  additions: 4,
                  deletions: 0,
                  lines: [{ kind: "add", text: "+# Sleep" }],
                },
                build: PDF_BUILD,
              },
            ),
          ],
        },
      ]),
    );
    const card = container.querySelector<HTMLElement>(".rd-write")!;
    const out = card.querySelector<HTMLElement>(".rd-write-out")!;
    expect([...out.children].map((child) => child.textContent)).toEqual([
      "Builds",
      "PDF",
    ]);
    expect(out.querySelector(".rd-fmt")?.textContent).toBe("PDF");
  });

  it("shows Rebuilds PDF for an edit to a document", () => {
    const { container } = renderReply(
      reply([
        {
          text: "",
          calls: [
            call(
              "edit_file",
              { path: "study-guide.pdf", old_text: "# One", new_text: "# Two" },
              {
                state: "pending",
                diff: {
                  additions: 1,
                  deletions: 1,
                  lines: [
                    { kind: "del", text: "-# One" },
                    { kind: "add", text: "+# Two" },
                  ],
                },
                build: PDF_BUILD,
              },
            ),
          ],
        },
      ]),
    );
    const card = container.querySelector<HTMLElement>(".rd-write")!;
    expect(card.querySelector(".rd-write-title")?.textContent).toBe("Update a document?");
    const out = card.querySelector<HTMLElement>(".rd-write-out")!;
    expect(out.firstElementChild?.textContent).toBe("Rebuilds");
    expect(out.querySelector(".rd-fmt")?.textContent).toBe("PDF");
  });

  it("shows the PDF viewer in .rd-write-page on the Page tab", async () => {
    const { container } = renderReply(
      reply([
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
                build: PDF_BUILD,
              },
            ),
          ],
        },
      ]),
    );
    const buttons = [...container.querySelectorAll<HTMLButtonElement>(".rd-seg button")];
    expect(buttons.map((button) => button.textContent)).toEqual(["Source", "Page"]);
    fireEvent.click(buttons[1]!);
    await waitFor(() => expect(container.querySelector(".rd-write-page")).toBeTruthy());
    expect(container.querySelector(".rd-write-page [data-testid='pdf-view']")).toBeTruthy();
    expect(container.querySelector(".rd-write-page [data-testid='docx-view']")).toBeNull();
  });

  it("uses the exact create_document description and path description", () => {
    const tool = TOOL_DEFINITIONS.find((item) => item.name === "create_document");
    expect(tool?.description).toBe(
      "Make a Word document (.docx) or a PDF (.pdf) in the project from Markdown. The path's ending picks the format; make only the format the person asked for, and Word if they didn't say. Grapple keeps your Markdown inside the document, so read_file on it later returns that Markdown, and edit_file or replace_file on the document's own path changes it. Supported: headings, paragraphs, bold, italic, inline code, links, bullet and numbered lists, block quotes, code blocks, tables and horizontal rules. The person sees and approves each change before it's saved.",
    );
    const properties = tool?.input_schema.properties as
      | Record<string, { description?: string }>
      | undefined;
    expect(properties?.path?.description).toBe(
      "The new document's path relative to the project root, ending in .docx or .pdf.",
    );
  });
});
