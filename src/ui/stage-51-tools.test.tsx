// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { AssistantMessage } from "./workspace/ChatPanel";
import type { Message, ToolCallView, ToolRoundView } from "../core/types";
import { libraryList } from "../ipc/library";

vi.mock("../ipc/library", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../ipc/library")>();
  return { ...actual, libraryList: vi.fn() };
});

const NOW = "2026-12-16T10:00:00.000Z";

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

function reply(rounds: ToolRoundView[], extra: Partial<Message> = {}): Message {
  return {
    id: "m1",
    role: "assistant",
    text: "Done.",
    createdAt: NOW,
    rounds: rounds as Message["rounds"],
    ...extra,
  };
}

function renderReply(
  message: Message,
  props: Partial<Parameters<typeof AssistantMessage>[0]> = {},
) {
  return render(
    <AssistantMessage
      message={message}
      receipt={undefined}
      streaming={false}
      onSelect={() => {}}
      onOpenSettings={() => {}}
      {...props}
    />,
  );
}

beforeEach(() => {
  vi.mocked(libraryList).mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("stage 51 Part A: the steps box", () => {
  it("shows the group label, count and flag in the head", () => {
    const { container } = renderReply(
      reply([
        {
          text: "",
          calls: [
            call("read_file", { path: "a.md" }),
            call("read_file", { path: "b.md" }, { state: "denied" }),
            call("read_file", { path: "c.md" }, { state: "error", result: { content: "status: error\ncode: NOT_FOUND\nreason: Missing.\n", isError: true } }),
          ],
        },
      ]),
      { streaming: true },
    );
    const head = container.querySelector<HTMLButtonElement>(".rd-steps-head")!;
    expect(head.textContent).toContain("Looked around");
    expect(head.querySelector(".rd-steps-n")?.textContent).toBe("3 steps");
    expect(head.querySelector(".rd-steps-flag")?.textContent).toBe("1 denied, 1 failed");
    expect(head.querySelector(".rd-steps-chev")).toBeTruthy();
    expect(head.getAttribute("aria-expanded")).toBe("true");
  });

  it("hides the flag when nothing was denied or failed", () => {
    const { container } = renderReply(
      reply([
        {
          text: "",
          calls: [call("read_file", { path: "a.md" })],
        },
      ]),
      { streaming: true },
    );
    expect(container.querySelector(".rd-steps-flag")).toBeNull();
    expect(container.querySelector(".rd-steps-n")?.textContent).toBe("1 step");
  });

  it("is open while streaming, folds when the reply is done, and opens folded from history", () => {
    const message = reply([
      {
        text: "",
        calls: [call("read_file", { path: "a.md" })],
      },
    ]);
    const { container, rerender } = renderReply(message, { streaming: true });
    expect(container.querySelector(".rd-steps-head")?.getAttribute("aria-expanded")).toBe("true");
    expect(container.querySelectorAll(".rd-step")).toHaveLength(1);

    rerender(
      <AssistantMessage
        message={message}
        receipt={undefined}
        streaming={false}
        onSelect={() => {}}
        onOpenSettings={() => {}}
      />,
    );
    expect(container.querySelector(".rd-steps-head")?.getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelectorAll(".rd-step")).toHaveLength(0);

    cleanup();
    const history = renderReply(message, { streaming: undefined });
    expect(history.container.querySelector(".rd-steps-head")?.getAttribute("aria-expanded")).toBe(
      "false",
    );
    expect(history.container.querySelectorAll(".rd-step")).toHaveLength(0);
  });

  it("toggles a group on click", () => {
    const { container } = renderReply(
      reply([
        {
          text: "",
          calls: [call("read_file", { path: "a.md" })],
        },
      ]),
    );
    const head = container.querySelector<HTMLButtonElement>(".rd-steps-head")!;
    expect(head.getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelectorAll(".rd-step")).toHaveLength(0);
    fireEvent.click(head);
    expect(head.getAttribute("aria-expanded")).toBe("true");
    expect(container.querySelectorAll(".rd-step")).toHaveLength(1);
    fireEvent.click(head);
    expect(head.getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelectorAll(".rd-step")).toHaveLength(0);
  });

  it("renders the four cells, verb, name, state, and keeps the undo on edit rows", () => {
    const onUndo = vi.fn();
    const message = reply([
      {
        text: "",
        calls: [
          call("list_files", {}, { result: { content: "status: ok\nmeta: entries=0/0\n---\n", isError: false } }),
          call("search_files", { query: "precalc" }, { result: { content: "status: ok\nmeta: hits=0\n---\n", isError: false } }),
          call("render_page", { path: "report.pdf", page: 2 }),
          call("edit_file", { path: "notes.md" }),
          call("replace_file", { path: "notes.md" }),
          call("update_about", {}),
          call("remember", { fact: "x" }),
          call("create_file", { path: "new.md" }),
        ],
      },
    ]);
    const { container } = renderReply(message, { streaming: true, onUndo });
    const rows = [...container.querySelectorAll<HTMLElement>(".rd-step")];
    expect(rows).toHaveLength(8);
    expect(rows[0]?.querySelector(".rd-step-ico")).toBeTruthy();
    expect(rows[0]?.querySelector(".rd-step-verb")?.textContent).toBe("list");
    expect(rows[0]?.querySelector(".rd-step-name")?.textContent).toBe("this folder");
    expect(rows[0]?.querySelector(".rd-step-state")?.textContent).toBe("empty");
    expect(rows[1]?.querySelector(".rd-step-name")?.textContent).toBe('"precalc"');
    expect(rows[1]?.querySelector(".rd-step-state")?.textContent).toBe("no matches");
    expect(rows[2]?.querySelector(".rd-step-verb")?.textContent).toBe("view");
    expect(rows[2]?.querySelector(".rd-step-name")?.textContent).toBe("report.pdf, page 2");
    expect(rows[2]?.querySelector(".rd-step-state")?.textContent).toBe("seen");
    expect(rows[3]?.querySelector(".rd-step-verb")?.textContent).toBe("edit");
    expect(rows[3]?.querySelector(".rd-step-state")?.textContent).toContain("edited");
    expect(rows[3]?.querySelector(".rd-step-undo")).toBeTruthy();
    expect(rows[4]?.querySelector(".rd-step-verb")?.textContent).toBe("replace");
    expect(rows[5]?.querySelector(".rd-step-name")?.textContent).toBe("about.md");
    expect(rows[5]?.querySelector(".rd-step-verb")?.textContent).toBe("edit");
    expect(rows[6]?.querySelector(".rd-step-name")?.textContent).toBe("memory");
    expect(rows[6]?.querySelector(".rd-step-verb")?.textContent).toBe("remember");
    expect(rows[7]?.querySelector(".rd-step-verb")?.textContent).toBe("create");
    expect(rows[7]?.querySelector(".rd-step-undo")).toBeNull();
    expect(rows[0]?.getAttribute("title")).toBe("Listed files");
    fireEvent.click(rows[3]!.querySelector(".rd-step-undo")!);
    expect(onUndo).toHaveBeenCalled();
  });

  it("renders groups separated by a pending band and keeps the allowed note inside the box", () => {
    const pending = call("create_file", { path: "b.md" }, {
      id: "pending",
      state: "pending",
      diff: { additions: 1, deletions: 0, lines: [] },
    });
    const { container } = renderReply(
      reply([
        {
          text: "",
          calls: [
            call("read_file", { path: "a.md" }),
            pending,
            call("edit_file", { path: "c.md" }, { id: "allowed" }),
            call("edit_file", { path: "d.md" }, { id: "second" }),
          ],
        },
      ]),
      { streaming: true, allowWritesInChat: true, allowedForChatCallId: "allowed" },
    );
    expect(container.querySelectorAll(".rd-steps")).toHaveLength(2);
    expect(container.querySelectorAll(".rd-write")).toHaveLength(1);
    expect(container.querySelector(".rd-write-acts .rd-write-why")?.textContent).toBe(
      "You see every change before it's saved.",
    );
    const notes = [...container.querySelectorAll(".rd-write-note")];
    expect(notes).toHaveLength(1);
    expect(notes[0]?.textContent).toBe("Allowed for this chat.");
    expect(notes[0]?.closest(".rd-steps")).toBeTruthy();
  });
});

describe("stage 51 Part B: the Allow band", () => {
  it("shows each pending tool's title and count", () => {
    const cases: Array<[ToolCallView, string, string | null]> = [
      [
        call("create_file", { path: "sheet.html", content: "x" }, {
          state: "pending",
          diff: { additions: 214, deletions: 0, lines: [] },
        }),
        "Create a file?",
        "214 lines",
      ],
      [
        call("edit_file", { path: "notes.md" }, {
          state: "pending",
          diff: { additions: 2, deletions: 1, lines: [] },
        }),
        "Edit a file?",
        "+2 −1",
      ],
      [
        call("replace_file", { path: "notes.md" }, {
          state: "pending",
          diff: { additions: 4, deletions: 3, lines: [] },
        }),
        "Replace a file?",
        "+4 −3",
      ],
      [
        call("update_about", {}, {
          state: "pending",
          diff: { additions: 1, deletions: 0, lines: [] },
        }),
        "Change the folder instructions?",
        "+1 −0",
      ],
      [
        call("remember", { fact: "I prefer metric\nunits." }, { state: "pending" }),
        "Remember this?",
        null,
      ],
    ];
    for (const [pending, title, count] of cases) {
      const { container, unmount } = renderReply(
        reply([{ text: "", calls: [pending] }]),
        { streaming: true, project: "Project" },
      );
      const band = container.querySelector<HTMLElement>(".rd-write")!;
      expect(band.querySelector(".rd-write-title")?.textContent).toBe(title);
      if (count === null) {
        expect(band.querySelector(".rd-write-count")).toBeNull();
        expect(band.querySelector(".rd-write-path")).toBeNull();
        expect(band.querySelector(".rd-write-fact")?.textContent).toBe("I prefer metric units.");
      } else {
        expect(band.querySelector(".rd-write-count")?.textContent).toBe(count);
        const expectedPath =
          pending.name === "update_about"
            ? "Project/about.md"
            : `Project/${String(pending.input.path)}`;
        expect(band.querySelector(".rd-write-path")?.textContent).toBe(expectedPath);
      }
      unmount();
    }
  });

  it("shows the create path from pendingWritePath and the buttons in order with the why line", () => {
    const { container } = renderReply(
      reply([
        {
          text: "",
          calls: [
            call("create_file", { path: "sheet.html" }, {
              state: "pending",
              diff: { additions: 3, deletions: 0, lines: [] },
            }),
          ],
        },
      ]),
      { streaming: true, project: "Project" },
    );
    const band = container.querySelector<HTMLElement>(".rd-write")!;
    expect(band.querySelector(".rd-write-path")?.textContent).toBe("Project/sheet.html");
    const acts = band.querySelector(".rd-write-acts")!;
    expect([...acts.children].map((child) => child.textContent)).toEqual([
      "Allow",
      "Allow writes in this chat",
      "Deny",
      "You see every change before it's saved.",
    ]);
    expect([...acts.children].map((child) => child.className)).toEqual([
      "t-btn t-btn--primary",
      "t-btn",
      "t-btn t-btn--quiet",
      "rd-write-why",
    ]);
  });

  it("hides Allow writes in this chat for a new-folder card and shows the folder icon", () => {
    const { container } = renderReply(
      reply([
        {
          text: "",
          calls: [
            call("create_file", { path: "sheet.html" }, {
              state: "pending",
              diff: { additions: 3, deletions: 0, lines: [] },
            }),
          ],
        },
      ]),
      {
        streaming: true,
        project: "Project",
        movePlan: { kind: "new", folder: "Formula sheet" },
      },
    );
    const band = container.querySelector<HTMLElement>(".rd-write")!;
    expect(
      [...band.querySelectorAll(".rd-write-acts button")].map((button) => button.textContent),
    ).toEqual(["Allow", "Deny"]);
    const card = band.querySelector(".rd-move-card")!;
    expect(card.firstElementChild?.className).toBe("rd-move-ico");
    expect(card.firstElementChild?.querySelector("svg")).toBeTruthy();
    expect(card.textContent).toContain("New folder for this chat");
    expect(card.textContent).toContain("Formula sheet/");
  });
});

describe("stage 51 Part C: made files", () => {
  it("renders a created file tile, opens it from the name button, and undoes from the tile", async () => {
    const onOpenFile = vi.fn();
    const onUndo = vi.fn();
    vi.mocked(libraryList).mockImplementation(async (dir) =>
      dir === "Project" ? [{ name: "notes.md", kind: "other", modified: 1 }] : [],
    );
    const message = reply([
      {
        text: "",
        calls: [
          call("create_file", { path: "notes.md", content: "one\ntwo\n" }),
        ],
      },
    ]);
    const { container } = renderReply(message, {
      streaming: true,
      project: "Project",
      onOpenFile,
      onUndo,
    });
    const made = container.querySelector<HTMLElement>(".rd-made")!;
    expect(made.textContent).not.toContain("made");
    const tile = made.querySelector<HTMLElement>(".rd-made-file")!;
    expect(tile.querySelector(".rd-made-big svg")).toBeTruthy();
    const name = tile.querySelector<HTMLButtonElement>(".rd-made-name")!;
    expect(name.textContent).toBe("notes.md");
    expect(tile.querySelector(".rd-made-sub span")?.textContent).toBe("created, 2 lines");
    const undo = tile.querySelector<HTMLButtonElement>(".rd-made-undo")!;
    expect(undo.textContent).toBe("Undo");
    fireEvent.click(name);
    expect(onOpenFile).toHaveBeenCalledWith("Project/notes.md");
    fireEvent.click(undo);
    expect(onUndo).toHaveBeenCalledTimes(1);
  });

  it("says just created when there is no content string", async () => {
    vi.mocked(libraryList).mockImplementation(async (dir) =>
      dir === "Project" ? [{ name: "a.md", kind: "other", modified: 1 }] : [],
    );
    const { container } = renderReply(
      reply([{ text: "", calls: [call("create_file", { path: "a.md" })] }]),
      { streaming: true, project: "Project", onUndo: () => {} },
    );
    expect(container.querySelector(".rd-made-sub span")?.textContent).toBe("created");
  });

  it("renders moved folders after created files, with the folder name and sub", () => {
    const onRevealFolder = vi.fn();
    vi.mocked(libraryList).mockImplementation(async (dir) =>
      dir === "Formula" ? [{ name: "sheet.html", kind: "other", modified: 1 }] : [],
    );
    const { container } = renderReply(
      reply(
        [{ text: "", calls: [call("create_file", { path: "sheet.html", content: "x" })] }],
        { movedTo: "Formula" },
      ),
      { streaming: true, project: "Formula", onRevealFolder },
    );
    const tiles = [...container.querySelectorAll<HTMLElement>(".rd-made-file")];
    expect(tiles).toHaveLength(2);
    expect(tiles[0]?.querySelector(".rd-made-name")?.textContent).toBe("sheet.html");
    expect(tiles[1]?.querySelector(".rd-made-name")?.textContent).toBe("Formula/");
    expect(tiles[1]?.querySelector(".rd-made-sub")?.textContent).toBe("this chat moved here");
    fireEvent.click(tiles[1]!.querySelector(".rd-made-name")!);
    expect(onRevealFolder).toHaveBeenCalledWith("Formula");
  });

  it("marks an undone file missing and disables its name", async () => {
    const { container } = renderReply(
      reply([
        {
          text: "",
          calls: [
            call("create_file", { path: "notes.md", content: "x" }, { state: "undone" }),
          ],
        },
      ]),
      { streaming: true, project: "Project", onUndo: () => {} },
    );
    const tile = container.querySelector<HTMLElement>(".rd-made-file")!;
    expect(tile.hasAttribute("data-missing")).toBe(true);
    expect((tile.querySelector(".rd-made-name") as HTMLButtonElement).disabled).toBe(true);
    expect(tile.querySelector(".rd-made-sub")?.textContent).toBe("undone");
    expect(tile.querySelector(".rd-made-undo")).toBeNull();
  });

  it("marks a file that is no longer found as not found", async () => {
    vi.mocked(libraryList).mockResolvedValue([]);
    const { container } = renderReply(
      reply([{ text: "", calls: [call("create_file", { path: "gone.md", content: "x" })] }]),
      { streaming: true, project: "Project", onUndo: () => {} },
    );
    const tile = await waitFor(() => {
      const found = container.querySelector<HTMLElement>(".rd-made-file[data-missing]");
      if (!found) throw new Error("No missing tile yet");
      return found;
    });
    expect((tile.querySelector(".rd-made-name") as HTMLButtonElement).disabled).toBe(true);
    expect(tile.querySelector(".rd-made-sub")?.textContent).toBe("not found");
  });
});
