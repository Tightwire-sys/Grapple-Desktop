// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { HTML_PREVIEW_PREFIX } from "../core/html-preview";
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

const DOC_BUILD = {
  docPath: "Project/study-guide.docx",
  format: "docx" as const,
  bytes: new Uint8Array([80, 75, 3, 4]),
};

beforeEach(() => {
  vi.mocked(libraryList).mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("stage 66: the Allow card for a document", () => {
  it("shows Make a document?, the .docx path and Builds Word document", () => {
    const { container } = renderReply(
      reply([
        {
          text: "",
          calls: [
            call(
              "create_document",
              { path: "study-guide.docx", content: "# Sleep\n\nBody" },
              {
                state: "pending",
                diff: {
                  additions: 4,
                  deletions: 0,
                  lines: [{ kind: "add", text: "+# Sleep" }],
                },
                build: DOC_BUILD,
              },
            ),
          ],
        },
      ]),
    );
    const card = container.querySelector<HTMLElement>(".rd-write")!;
    expect(card.querySelector(".rd-write-title")?.textContent).toBe("Make a document?");
    expect(card.querySelector(".rd-write-path")?.textContent).toBe("Project/study-guide.docx");
    const out = card.querySelector<HTMLElement>(".rd-write-out")!;
    expect([...out.children].map((child) => child.textContent)).toEqual([
      "Builds",
      "Word document",
    ]);
    expect(out.querySelector(".rd-fmt")?.textContent).toBe("Word document");
  });

  it("defaults to Source with the diff, and Page shows the built file in .rd-write-page", async () => {
    const { container } = renderReply(
      reply([
        {
          text: "",
          calls: [
            call(
              "create_document",
              { path: "study-guide.docx", content: "# Sleep" },
              {
                state: "pending",
                diff: {
                  additions: 1,
                  deletions: 0,
                  lines: [{ kind: "add", text: "+# Sleep" }],
                },
                build: DOC_BUILD,
              },
            ),
          ],
        },
      ]),
    );
    const seg = container.querySelector<HTMLElement>(".rd-seg")!;
    expect(seg.getAttribute("role")).toBe("group");
    expect(seg.getAttribute("aria-label")).toBe("View");
    const buttons = [...seg.querySelectorAll("button")];
    expect(buttons.map((button) => button.textContent)).toEqual(["Source", "Page"]);
    expect(buttons[0]?.getAttribute("aria-pressed")).toBe("true");
    expect(buttons[1]?.getAttribute("aria-pressed")).toBe("false");
    expect(container.querySelector(".rd-diff")?.textContent).toContain("+# Sleep");
    expect(container.querySelector(".rd-write-page")).toBeNull();

    fireEvent.click(buttons[1]!);
    await waitFor(() => expect(container.querySelector(".rd-write-page")).toBeTruthy());
    expect(container.querySelector(".rd-diff")).toBeNull();
    expect(
      container.querySelector(".rd-write-page [data-testid='docx-view']"),
    ).toBeTruthy();
    expect(buttons[1]?.getAttribute("aria-pressed")).toBe("true");
  });

  it("shows Update a document? and Rebuilds for an edit to a marked source", () => {
    const { container } = renderReply(
      reply([
        {
          text: "",
          calls: [
            call(
              "edit_file",
              { path: "study-guide.md", old_text: "# One", new_text: "# Two" },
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
                build: DOC_BUILD,
              },
            ),
          ],
        },
      ]),
    );
    const card = container.querySelector<HTMLElement>(".rd-write")!;
    expect(card.querySelector(".rd-write-title")?.textContent).toBe("Update a document?");
    expect(card.querySelector(".rd-write-path")?.textContent).toBe("Project/study-guide.docx");
    const out = card.querySelector<HTMLElement>(".rd-write-out")!;
    expect(out.firstElementChild?.textContent).toBe("Rebuilds");
    expect(out.querySelector(".rd-fmt")?.textContent).toBe("Word document");
  });
});

describe("stage 66: pinned files and static HTML", () => {
  it("keeps readout.css byte-identical to the prototype and contains the folded allow-card rules", () => {
    const root = process.cwd();
    const actual = readFileSync(join(root, "src/ui/styles/readout.css"), "utf8");
    const prototype = readFileSync(
      join(root, "docs/prototypes/readout/readout.css"),
      "utf8",
    );
    expect(actual).toBe(prototype);
    expect(actual).toContain(".rd-write-page { max-height: 320px; overflow: auto; border-radius: 10px; background: var(--surface); }");
    expect(actual).toContain(".rd-write-page-note { padding: 16px; font: 13px/1.5 var(--font-ui); color: var(--text-muted); }");
  });

  it("keeps HTML previews static: allow-popups only and default-src none", () => {
    const pane = readFileSync(join(process.cwd(), "src/ui/workspace/FilePane.tsx"), "utf8");
    expect(pane).toContain('sandbox="allow-popups"');
    expect(pane).not.toContain("allow-" + "scripts");
    expect(HTML_PREVIEW_PREFIX).toContain("default-src 'none'");
  });
});
