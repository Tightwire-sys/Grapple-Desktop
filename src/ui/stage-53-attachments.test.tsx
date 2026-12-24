// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { bytesToBase64 } from "../core/images";
import type { FileRef, LoadedImage, ModelRef, Receipt } from "../core/types";
import ReceiptPanel from "./ReceiptPanel";
import { UserMessage } from "./workspace/ChatPanel";
import PromptComposer from "./composer/PromptComposer";
import { composerInput } from "./test-utils/composer";
import { attachmentPick, attachmentPut } from "../ipc/attachments";

const docMock = vi.hoisted(() => ({
  readDocument: vi.fn(),
  renderPage: vi.fn(),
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
  attachmentGet: vi.fn(),
}));
vi.mock("./model-picker/ModelPicker", () => ({
  default: () => <button type="button">model</button>,
}));

const DEEPSEEK: ModelRef = { provider: "deepseek", id: "deepseek-flash" };

function bytesBase64(text: string): string {
  return bytesToBase64(new TextEncoder().encode(text));
}

function Harness() {
  const [value, setValue] = useState("");
  const [images] = useState<LoadedImage[]>([]);
  const [files, setFiles] = useState<Parameters<typeof PromptComposer>[0]["files"]>([]);
  return (
    <PromptComposer
      value={value}
      onChange={setValue}
      onSubmit={() => {}}
      placeholder="Message"
      model={DEEPSEEK}
      onModelChange={() => {}}
      onOpenSettings={() => {}}
      attachments={images}
      onAttachmentsChange={() => {}}
      files={files}
      onFilesChange={setFiles}
    />
  );
}

async function tick(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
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
  vi.clearAllMocks();
});

describe("stage 53 fix: attachment tiles use the kind icons", () => {
  it("shows the 32px kind icon for each tray file kind", async () => {
    vi.mocked(attachmentPick).mockResolvedValueOnce({
      files: [
        { name: "unit-3-notes.pdf", base64: bytesBase64("%PDF-1.7\ncontent") },
        { name: "syllabus.docx", base64: bytesBase64("PK fake docx") },
        { name: "grades.csv", base64: bytesBase64("name,grade\nAda,A") },
        { name: "main.ts", base64: bytesBase64("export const x = 1;") },
        { name: "old-exams.zip", base64: bytesBase64("PK\u0003\u0004zip") },
      ],
      errors: [],
    });
    render(<Harness />);
    fireEvent.focus(composerInput());
    fireEvent.click(screen.getByRole("button", { name: "Add files" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /From your Mac/ }));
    await tick();
    await waitFor(() => expect(document.querySelectorAll(".rd-attach--file")).toHaveLength(5));

    const expected: Array<[string, string]> = [
      ["pdf", "desk-file-pdf-32"],
      ["doc", "desk-file-doc-32"],
      ["data", "desk-file-data-32"],
      ["code", "desk-file-code-32"],
      ["archive", "desk-file-archive-32"],
    ];
    const tiles = [...document.querySelectorAll<HTMLElement>(".rd-attach--file")];
    expected.forEach(([kind, icon], index) => {
      const cell = tiles[index]?.querySelector(".rd-attach-icon");
      expect(cell?.getAttribute("data-kind")).toBe(kind);
      const svg = cell?.querySelector(`svg[data-icon="${icon}"]`);
      expect(svg).toBeTruthy();
      expect(svg?.getAttribute("width")).toBe("32");
      expect(svg?.getAttribute("height")).toBe("32");
    });
  });

  it("shows the same icons on sent message tiles, button and span forms", () => {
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
      <UserMessage text="See this" images={[]} files={[libraryFile, macFile]} onOpenFile={vi.fn()} />,
    );
    const button = view.container.querySelector("button.rd-attach--file") as HTMLElement;
    expect(button.querySelector(".rd-attach-icon")?.getAttribute("data-kind")).toBe("pdf");
    expect(
      button.querySelector('.rd-attach-icon svg[data-icon="desk-file-pdf-32"]'),
    ).toBeTruthy();
    const span = view.container.querySelector("span.rd-attach--file") as HTMLElement;
    expect(span.querySelector(".rd-attach-icon")?.getAttribute("data-kind")).toBe("data");
    expect(
      span.querySelector('.rd-attach-icon svg[data-icon="desk-file-data-32"]'),
    ).toBeTruthy();
  });

  it("starts each receipt file attachment row with its 16px kind icon", () => {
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
    const rows = [...document.querySelectorAll(".rd-rcpt-att")];
    expect(rows).toHaveLength(2);
    const icons = rows.map((row) => row.querySelector(".rd-rcpt-att-name svg"));
    expect(icons[0]?.getAttribute("data-icon")).toBe("file-pdf-16");
    expect(icons[1]?.getAttribute("data-icon")).toBe("file-data-16");
  });
});
