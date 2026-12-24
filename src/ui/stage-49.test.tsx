// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// Stage 49 tests exercise the one composer and sent-message components directly.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { extensionOf, pageMarkedText } from "../core/attachments";
import {
  estimateInputCostCents,
  estimateTextTokens,
  formatCents,
  formatTokenEstimate,
  preSendInputPrice,
} from "../core/cost";
import { bytesToBase64 } from "../core/images";
import type { LoadedImage, FileRef, ModelRef, Receipt } from "../core/types";
import ReceiptPanel from "./ReceiptPanel";
import { UserMessage } from "./workspace/ChatPanel";
import PromptComposer from "./composer/PromptComposer";
import { composerInput } from "./test-utils/composer";
import { attachmentPick, attachmentPut, attachmentPutPath } from "../ipc/attachments";

const docMock = vi.hoisted(() => ({
  readDocument: vi.fn(),
  renderPage: vi.fn(),
}));
const nativeDrag = vi.hoisted(() => {
  const listeners = new Set<(event: unknown) => void>();
  return {
    add: (handler: (event: unknown) => void) => {
      listeners.add(handler);
      return Promise.resolve(() => {
        listeners.delete(handler);
      });
    },
    emit: (event: unknown) => {
      for (const listener of [...listeners]) listener(event);
    },
  };
});

vi.mock("../ipc/drag-drop", () => ({
  onNativeDragDrop: (handler: (event: unknown) => void) => nativeDrag.add(handler),
}));
vi.mock("./files/doc-tools", () => docMock);
vi.mock("../ipc/ollama", () => ({
  ollamaShow: vi.fn().mockResolvedValue({ capabilities: [], thinkLevels: [], thinkDefault: null }),
  ollamaModels: vi.fn(),
  invalidateOllamaModels: vi.fn(),
  openOllamaKeys: vi.fn(),
}));
vi.mock("../ipc/attachments", () => ({
  attachmentPick: vi.fn(),
  attachmentPut: vi.fn(),
  attachmentPutPath: vi.fn(),
  attachmentGet: vi.fn(),
}));
vi.mock("./model-picker/ModelPicker", () => ({
  default: () => <button type="button">model</button>,
}));

const DEEPSEEK: ModelRef = { provider: "deepseek", id: "deepseek-flash" };

function emitNativeDrag(payload: unknown): void {
  act(() => {
    nativeDrag.emit(payload);
  });
}

function pointAt(element: Element): void {
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: () => element,
  });
}

function bytesBase64(text: string): string {
  return bytesToBase64(new TextEncoder().encode(text));
}

function Harness(props: {
  model?: ModelRef | null;
  fromFolder?: string;
  onSubmit?: () => void;
}) {
  const [value, setValue] = useState("");
  const [images, setImages] = useState<LoadedImage[]>([]);
  const [files, setFiles] = useState<Parameters<typeof PromptComposer>[0]["files"]>([]);
  return (
    <PromptComposer
      value={value}
      onChange={setValue}
      onSubmit={props.onSubmit ?? (() => {})}
      placeholder="Message"
      model={props.model === undefined ? DEEPSEEK : props.model}
      onModelChange={() => {}}
      onOpenSettings={() => {}}
      attachments={images}
      onAttachmentsChange={setImages}
      files={files}
      onFilesChange={setFiles}
      fromFolder={props.fromFolder}
    />
  );
}

async function tick(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function openMenu(): Promise<void> {
  fireEvent.click(screen.getByRole("button", { name: "Add files" }));
  await screen.findByRole("menuitem", { name: /From your Mac/ });
}

async function chooseMenuItem(name: RegExp): Promise<void> {
  await openMenu();
  fireEvent.click(await screen.findByRole("menuitem", { name }));
  await tick();
}

beforeEach(() => {
  vi.mocked(attachmentPick).mockResolvedValue({ files: [], errors: [] });
  vi.mocked(attachmentPut).mockImplementation(async (base64, ext) => ({
    sha256: "ab".repeat(32),
    bytes: base64.length,
    mediaType: "application/octet-stream",
    ext: ext ?? "png",
  }));
  docMock.readDocument.mockImplementation(async (_input: unknown, kind?: string) => {
    if (kind === "docx") return { pages: ["Page A", "Page B", "Page C"] };
    return { pages: ["Page one", "Page two"] };
  });
  docMock.renderPage.mockResolvedValue({
    mediaType: "image/png",
    base64: "",
    width: 1,
    height: 1,
    pages: 1,
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("stage 49 Part A: the + button and menu", () => {
  it("puts + first in the row and opens a menu with the two items and hint", async () => {
    render(<Harness />);
    fireEvent.focus(composerInput());
    const row = document.querySelector(".t-composer-row") as HTMLElement;
    const first = row.firstElementChild as HTMLButtonElement;
    expect(first.getAttribute("aria-label")).toBe("Add files");
    expect(first.className).toContain("rd-attach-plus");
    expect(first.getAttribute("aria-haspopup")).toBe("menu");
    expect(first.getAttribute("aria-expanded")).toBe("false");
    expect(first.title).toBe("Add files");

    fireEvent.click(first);
    const menu = await screen.findByRole("menu", { name: "Add files" });
    expect(first.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("menuitem", { name: /From your Mac/ })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: /From this folder/ })).toBeTruthy();
    const hint = screen.getByText(
      "Images, PDF, Word (.docx), and text or code files. Up to 20 MB each.",
    );
    expect(hint.className).toBe("rd-plus-hint");
    expect(hint.closest("button")).toBeNull();
    expect(hint.getAttribute("role")).toBe("note");
    expect(menu.textContent).toContain("⇧⌘A");
  });

  it("calls attachmentPick with and without fromFolder", async () => {
    render(<Harness fromFolder="Project" />);
    fireEvent.focus(composerInput());
    await chooseMenuItem(/From your Mac/);
    expect(vi.mocked(attachmentPick).mock.calls[0]).toEqual([]);
    await chooseMenuItem(/From this folder/);
    expect(vi.mocked(attachmentPick).mock.calls[1]).toEqual(["Project"]);
  });

  it("keeps the editor focused after the menu closes", async () => {
    render(<Harness />);
    const editor = composerInput();
    fireEvent.focus(editor);
    await openMenu();
    expect(document.activeElement).not.toBe(editor);
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(document.activeElement).toBe(editor);
  });

  it("opens From your Mac with Shift+Cmd+A while the prompt box has focus", async () => {
    render(<Harness />);
    const editor = composerInput();
    fireEvent.focus(editor);
    fireEvent.keyDown(editor, { key: "a", metaKey: true, shiftKey: true });
    await waitFor(() => expect(vi.mocked(attachmentPick)).toHaveBeenCalled());
  });
});

describe("stage 49 Parts B and D: tiles, red tiles and the summary", () => {
  it("renders file tiles with kind, sub line and remove button", async () => {
    const pdfBytes = "%PDF-1.7\ncontent";
    const docxBytes = "PK fake docx";
    const csvText = "name,grade\nAda,A\nBen,B";
    vi.mocked(attachmentPick).mockResolvedValueOnce({
      files: [
        { name: "unit-3-notes.pdf", base64: bytesBase64(pdfBytes) },
        { name: "syllabus.docx", base64: bytesBase64(docxBytes) },
        { name: "grades.csv", base64: bytesBase64(csvText) },
      ],
      errors: [],
    });
    render(<Harness model={DEEPSEEK} />);
    fireEvent.focus(composerInput());
    await chooseMenuItem(/From your Mac/);
    await waitFor(() => expect(document.querySelectorAll(".rd-attach--file")).toHaveLength(3));

    const tiles = [...document.querySelectorAll<HTMLElement>(".rd-attach--file")];
    expect(tiles[0]?.querySelector(".rd-attach-icon")?.getAttribute("data-kind")).toBe("pdf");
    expect(
      tiles[0]?.querySelector('.rd-attach-icon svg[data-icon="desk-file-pdf-32"]'),
    ).toBeTruthy();
    expect(tiles[0]?.querySelector(".rd-attach-name")?.textContent).toBe("unit-3-notes.pdf");
    const pdfText = pageMarkedText(["Page one", "Page two"]);
    expect(tiles[0]?.querySelector(".rd-attach-sub")?.textContent).toBe(
      `2 pages · ${formatTokenEstimate(estimateTextTokens(pdfText))} tokens`,
    );

    expect(tiles[1]?.querySelector(".rd-attach-icon")?.getAttribute("data-kind")).toBe("doc");
    expect(
      tiles[1]?.querySelector('.rd-attach-icon svg[data-icon="desk-file-doc-32"]'),
    ).toBeTruthy();
    expect(tiles[1]?.querySelector(".rd-attach-sub")?.textContent).toBe(
      `3 pages · ${formatTokenEstimate(estimateTextTokens(pageMarkedText(["Page A", "Page B", "Page C"])))} tokens`,
    );

    expect(tiles[2]?.querySelector(".rd-attach-icon")?.getAttribute("data-kind")).toBe("data");
    expect(
      tiles[2]?.querySelector('.rd-attach-icon svg[data-icon="desk-file-data-32"]'),
    ).toBeTruthy();
    expect(tiles[2]?.querySelector(".rd-attach-sub")?.textContent).toBe(
      `3 lines · ${formatTokenEstimate(estimateTextTokens(csvText))} tokens`,
    );

    fireEvent.click(screen.getByRole("button", { name: "Remove grades.csv" }));
    expect(document.querySelectorAll(".rd-attach--file")).toHaveLength(2);
  });

  it("shows a red tile for a .zip and disables Throw until it is removed", async () => {
    vi.mocked(attachmentPick).mockResolvedValueOnce({
      files: [{ name: "old-exams.zip", base64: bytesBase64("PK\u0003\u0004zip") }],
      errors: [],
    });
    render(<Harness model={DEEPSEEK} />);
    fireEvent.focus(composerInput());
    await chooseMenuItem(/From your Mac/);
    await waitFor(() => expect(document.querySelector(".rd-attach--file")).toBeTruthy());
    const tile = document.querySelector(".rd-attach--file") as HTMLElement;
    expect(tile.classList.contains("rd-attach--bad")).toBe(true);
    expect(tile.querySelector(".rd-attach-icon")?.getAttribute("data-kind")).toBe("archive");
    expect(
      tile.querySelector('.rd-attach-icon svg[data-icon="desk-file-archive-32"]'),
    ).toBeTruthy();
    expect(tile.querySelector(".rd-attach-sub")?.textContent).toBe("Grapple can't read .zip");
    const throwButton = screen.getByRole("button", {
      name: "Throw grapple (send)",
    }) as HTMLButtonElement;
    expect(throwButton.disabled).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Remove old-exams.zip" }));
    expect(throwButton.disabled).toBe(false);
  });

  it("says sent as text on the tile for a PDF over 100 pages", async () => {
    docMock.readDocument.mockResolvedValueOnce({
      pages: Array.from({ length: 101 }, () => "x"),
    });
    vi.mocked(attachmentPick).mockResolvedValueOnce({
      files: [{ name: "long.pdf", base64: bytesBase64("%PDF-1.7\nlong") }],
      errors: [],
    });
    render(<Harness model={DEEPSEEK} />);
    fireEvent.focus(composerInput());
    await chooseMenuItem(/From your Mac/);
    await waitFor(() => expect(document.querySelector(".rd-attach--file")).toBeTruthy());
    const sub = document.querySelector(".rd-attach-sub")?.textContent ?? "";
    expect(sub).toContain("101 pages");
    expect(sub).toContain("sent as text");
  });

  it("makes a scanned PDF red for DeepSeek and normal for Claude", async () => {
    docMock.readDocument.mockResolvedValueOnce({ pages: ["", "  "] });
    vi.mocked(attachmentPick).mockResolvedValueOnce({
      files: [{ name: "scan.pdf", base64: bytesBase64("%PDF-1.7\nscan") }],
      errors: [],
    });
    const view = render(<Harness model={DEEPSEEK} />);
    fireEvent.focus(composerInput());
    await chooseMenuItem(/From your Mac/);
    await waitFor(() => expect(document.querySelector(".rd-attach--file")).toBeTruthy());
    const tile = document.querySelector(".rd-attach--file") as HTMLElement;
    expect(tile.classList.contains("rd-attach--bad")).toBe(true);
    expect(tile.querySelector(".rd-attach-sub")?.textContent).toBe(
      "This PDF has no text layer. Claude can read it; this model can't.",
    );
    expect(
      (screen.getByRole("button", { name: "Throw grapple (send)" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    view.unmount();

    docMock.readDocument.mockResolvedValueOnce({ pages: ["", "  "] });
    vi.mocked(attachmentPick).mockResolvedValueOnce({
      files: [{ name: "scan.pdf", base64: bytesBase64("%PDF-1.7\nscan") }],
      errors: [],
    });
    render(<Harness model={{ provider: "anthropic", id: "claude-opus-5-5" }} />);
    fireEvent.focus(composerInput());
    await chooseMenuItem(/From your Mac/);
    await waitFor(() => expect(document.querySelector(".rd-attach--file")).toBeTruthy());
    expect(
      (document.querySelector(".rd-attach--file") as HTMLElement).classList.contains(
        "rd-attach--bad",
      ),
    ).toBe(false);
  });

  it("shows the summary line with count, token estimate and cost", async () => {
    const text = "a".repeat(400);
    vi.mocked(attachmentPick).mockResolvedValueOnce({
      files: [{ name: "notes.txt", base64: bytesBase64(text) }],
      errors: [],
    });
    render(<Harness model={DEEPSEEK} />);
    fireEvent.focus(composerInput());
    await chooseMenuItem(/From your Mac/);
    await waitFor(() => expect(document.querySelector(".rd-attach-sum")).toBeTruthy());
    const tokens = estimateTextTokens(text);
    const price = preSendInputPrice("deepseek", "deepseek-flash");
    const cents = estimateInputCostCents(tokens, price) ?? 0;
    expect(document.querySelector(".rd-attach-sum")?.textContent).toBe(
      `1 file · ${formatTokenEstimate(tokens)} tokens · about ${formatCents(cents)} on this model`,
    );
  });

  it("says free on this model for local Ollama", async () => {
    vi.mocked(attachmentPick).mockResolvedValueOnce({
      files: [{ name: "notes.txt", base64: bytesBase64("hello world") }],
      errors: [],
    });
    render(<Harness model={{ provider: "ollama", id: "llama3.3:70b" }} />);
    fireEvent.focus(composerInput());
    await chooseMenuItem(/From your Mac/);
    await waitFor(() => expect(document.querySelector(".rd-attach-sum")).toBeTruthy());
    expect(document.querySelector(".rd-attach-sum")?.textContent).toContain(
      "free on this model",
    );
  });

  it("turns data-dropping on during a drag and off after leave or drop", async () => {
    render(<Harness model={DEEPSEEK} />);
    fireEvent.focus(composerInput());
    const composer = document.querySelector(".t-composer") as HTMLElement;
    pointAt(composer);
    const paths = ["/Users/me/drop.txt"];
    emitNativeDrag({ type: "enter", paths, position: { x: 10, y: 10 } });
    expect(composer.hasAttribute("data-dropping")).toBe(true);
    emitNativeDrag({ type: "over", position: { x: 10, y: 10 } });
    expect(composer.hasAttribute("data-dropping")).toBe(true);
    emitNativeDrag({ type: "leave" });
    expect(composer.hasAttribute("data-dropping")).toBe(false);

    emitNativeDrag({ type: "enter", paths, position: { x: 10, y: 10 } });
    expect(composer.hasAttribute("data-dropping")).toBe(true);
    vi.mocked(attachmentPutPath).mockResolvedValueOnce({
      name: "drop.txt",
      base64: bytesBase64("hello"),
      sha256: "ab".repeat(32),
      bytes: 5,
      mediaType: "text/plain",
      ext: "txt",
    });
    emitNativeDrag({ type: "drop", paths, position: { x: 10, y: 10 } });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(composer.hasAttribute("data-dropping")).toBe(false);
    await waitFor(() => expect(document.querySelector(".rd-attach--file")).toBeTruthy());
  });
});

describe("stage 49 Part E: the sent message", () => {
  it("opens a library file in the file pane, and titles a Mac file", () => {
    const spy = vi.fn();
    const libraryFile: FileRef = {
      sha256: "ab".repeat(32),
      ext: "pdf",
      name: "unit-3-notes.pdf",
      bytes: 2048,
      kind: "pdf",
      pages: 2,
      libraryPath: "Project/unit-3-notes.pdf",
    };
    const macFile: FileRef = {
      sha256: "cd".repeat(32),
      ext: "txt",
      name: "grades.csv",
      bytes: 512,
      kind: "text",
      lines: 3,
    };
    const view = render(
      <UserMessage
        text="See this"
        images={[]}
        files={[libraryFile, macFile]}
        onOpenFile={spy}
      />,
    );
    const button = view.container.querySelector("button.rd-attach--file") as HTMLElement;
    expect(button).toBeTruthy();
    expect(button.querySelector(".rd-attach-icon")?.getAttribute("data-kind")).toBe("pdf");
    expect(
      button.querySelector('.rd-attach-icon svg[data-icon="desk-file-pdf-32"]'),
    ).toBeTruthy();
    expect(button.textContent).toContain("unit-3-notes.pdf");
    fireEvent.click(button);
    expect(spy).toHaveBeenCalledWith("Project/unit-3-notes.pdf");

    const span = view.container.querySelector("span.rd-attach--file") as HTMLElement;
    expect(span).toBeTruthy();
    expect(span.getAttribute("title")).toBe(
      "grades.csv, 512 B. Couldn't save it to the folder.",
    );
    expect(span.querySelector(".rd-attach-icon")?.getAttribute("data-kind")).toBe("data");
    expect(
      span.querySelector('.rd-attach-icon svg[data-icon="desk-file-data-32"]'),
    ).toBeTruthy();
  });

  it("lists Anthropic PDFs as sent as PDF and text files as sent as text in the receipt", () => {
    const receipt: Receipt = {
      id: "r1",
      provider: "anthropic",
      model: "claude-opus-5-5",
      startedAt: "2026-12-16T10:00:00.000Z",
      finishedAt: "2026-12-16T10:00:01.000Z",
      request: { url: "https://api.anthropic.com/v1/messages", headers: {}, body: "{}" },
      response: { status: 200, stopReason: "end_turn" },
      usage: { inputTokens: 10, outputTokens: 2 },
      files: [
        {
          sha256: "ab".repeat(32),
          ext: "pdf",
          name: "unit-3-notes.pdf",
          bytes: 4096,
          kind: "pdf",
          pages: 2,
          tokens: 9400,
          sentAs: "pdf",
        },
        {
          sha256: "cd".repeat(32),
          ext: "txt",
          name: "grades.csv",
          bytes: 512,
          kind: "text",
          lines: 3,
          tokens: 220,
          sentAs: "text",
        },
      ],
    };
    render(<ReceiptPanel receipt={receipt} />);
    expect(screen.getByText("Attachments")).toBeTruthy();
    const lines = [...document.querySelectorAll(".rd-rcpt-att")].map(
      (line) => line.textContent ?? "",
    );
    expect(lines[0]).toContain("unit-3-notes.pdf");
    expect(lines[0]).toContain("PDF");
    expect(lines[0]).toContain("4.0 KB");
    expect(lines[0]).toContain("~9.4k est.");
    expect(lines[0]).toContain("sent as PDF");
    expect(lines[1]).toContain("grades.csv");
    expect(lines[1]).toContain("CSV");
    expect(lines[1]).toContain("512 B");
    expect(lines[1]).toContain("~220 est.");
    expect(lines[1]).toContain("sent as text");
  });

  it("shows a checked kind label for a sent library file", () => {
    expect(extensionOf("unit-3-notes.pdf")).toBe("pdf");
  });
});
