import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  fileTextPart,
  pendingFileProblem,
  receiptFilesFor,
  SCANNED_PDF_REASON,
} from "./attachments";
import {
  chatFromConversation,
  parseChat,
  serializeChat,
  uniqueLibraryFileName,
} from "./chat-file";
import {
  estimateConversationAttachmentTokens,
  estimateFileTokens,
  estimateInputCostCents,
  estimateTextTokens,
  formatTokenEstimate,
  preSendInputPrice,
} from "./cost";
import { compactBody, expandBody, compactionImagesFor } from "./images";
import type { SendEvent, SendRequest } from "./providers/send-events";
import { buildAnthropicRequest } from "./providers/anthropic";
import { buildDeepSeekRequest } from "./providers/deepseek";
import { runReply } from "./run-reply";
import type { Conversation, LoadedFile, Message, Receipt } from "./types";
import { buildOllamaRequest } from "./providers/ollama";
import { buildOpenRouterRequest } from "./providers/openrouter";

const NOW = "2026-12-16T10:00:00.000Z";
const encoder = new TextEncoder();

function fixture(name: string): string {
  const text = readFileSync(new URL(`../../tests/fixtures/${name}`, import.meta.url), "utf8");
  return text.endsWith("\n") ? text.slice(0, -1) : text;
}

function pdfFile(overrides: Partial<LoadedFile> = {}): LoadedFile {
  return {
    sha256: "ab".repeat(32),
    ext: "pdf",
    name: "unit-3-notes.pdf",
    bytes: 9,
    kind: "pdf",
    pages: 2,
    base64: "JVBERi0xLjQK",
    text: "--- page 1 of 2 ---\nUnit 3: Trigonometric and polar functions.\n--- page 2 of 2 ---\nPolar coordinates and vectors.\n",
    hasText: true,
    ...overrides,
  };
}

function user(files: LoadedFile[], text = "Make me a one-page summary of unit 3 from my notes."): Message {
  return { id: "u1", role: "user", text, createdAt: NOW, files };
}

describe("stage 49: file text parts", () => {
  it("formats a PDF, a Word file and a CSV character for character", () => {
    expect(fileTextPart(pdfFile())).toBe(
      "[Attached file: unit-3-notes.pdf, 2 pages]\n" +
        "--- page 1 of 2 ---\nUnit 3: Trigonometric and polar functions.\n" +
        "--- page 2 of 2 ---\nPolar coordinates and vectors.\n",
    );
    const word: LoadedFile = {
      sha256: "cd".repeat(32),
      ext: "docx",
      name: "syllabus.docx",
      bytes: 1000,
      kind: "docx",
      pages: 2,
      text: "--- page 1 of 2 ---\nIntro\n--- page 2 of 2 ---\nEnd",
      hasText: true,
    };
    expect(fileTextPart(word)).toBe(
      "[Attached file: syllabus.docx, 2 pages]\n--- page 1 of 2 ---\nIntro\n--- page 2 of 2 ---\nEnd",
    );
    const csv: LoadedFile = {
      sha256: "ef".repeat(32),
      ext: "txt",
      name: "grades.csv",
      bytes: 32,
      kind: "text",
      lines: 3,
      text: "name,grade\nAda,A\nBen,B",
      hasText: true,
    };
    expect(fileTextPart(csv)).toBe(
      "[Attached file: grades.csv, 3 lines]\nname,grade\nAda,A\nBen,B",
    );
  });

  it("puts an Anthropic document block before the text, in attached order", () => {
    const csv: LoadedFile = {
      sha256: "ef".repeat(32),
      ext: "txt",
      name: "grades.csv",
      bytes: 20,
      kind: "text",
      lines: 1,
      text: "a,b",
      hasText: true,
    };
    const built = buildAnthropicRequest({
      model: "claude-opus-5-5",
      messages: [user([pdfFile(), csv], "Read these.")],
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const body = JSON.parse(built.request.body) as {
      messages: Array<{ content: unknown }>;
    };
    expect(body.messages[0]?.content).toEqual([
      {
        type: "document",
        source: {
          type: "base64",
          media_type: "application/pdf",
          data: "JVBERi0xLjQK",
        },
      },
      { type: "text", text: "[Attached file: grades.csv, 1 line]\na,b" },
      { type: "text", text: "Read these." },
    ]);
  });

  it("sends a 101-page PDF to Anthropic as text instead of a document", () => {
    const file = pdfFile({
      pages: 101,
      text: "--- page 1 of 101 ---\nfirst",
    });
    const built = buildAnthropicRequest({
      model: "claude-opus-5-5",
      messages: [user([file], "Summarize.")],
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const body = JSON.parse(built.request.body) as {
      messages: Array<{ content: unknown }>;
    };
    expect(body.messages[0]?.content).toEqual([
      {
        type: "text",
        text: "[Attached file: unit-3-notes.pdf, 101 pages]\n--- page 1 of 101 ---\nfirst",
      },
      { type: "text", text: "Summarize." },
    ]);
  });

  it("refuses a scanned PDF for DeepSeek with the red-tile reason", () => {
    const scanned = pdfFile({
      text: "--- page 1 of 2 ---\n\n--- page 2 of 2 ---\n",
      hasText: false,
    });
    const built = buildDeepSeekRequest({
      model: "deepseek-flash",
      messages: [user([scanned], "What does it say?")],
    });
    expect(built.ok).toBe(false);
    if (!built.ok) {
      expect(built.error.kind).toBe("invalid_request");
      expect(built.error.message).toBe(SCANNED_PDF_REASON);
    }
    expect(pendingFileProblem({ ...scanned, ext: "pdf" }, "deepseek")).toBe(
      SCANNED_PDF_REASON,
    );
    const claude = buildAnthropicRequest({
      model: "claude-opus-5-5",
      messages: [user([scanned], "What does it say?")],
    });
    expect(claude.ok).toBe(true);
  });
});

describe("stage 49: saving sent files in the chat folder", () => {
  it("keeps a free name, reuses the same sha256, and numbers different bytes before the extension", () => {
    const sha = "ab".repeat(32);
    const other = "cd".repeat(32);
    expect(uniqueLibraryFileName([], "unit-3-notes.pdf", sha)).toEqual({
      name: "unit-3-notes.pdf",
      reuse: false,
    });
    const existing = [{ name: "unit-3-notes.pdf", sha256: sha }];
    expect(uniqueLibraryFileName(existing, "unit-3-notes.pdf", sha)).toEqual({
      name: "unit-3-notes.pdf",
      reuse: true,
    });
    expect(uniqueLibraryFileName(existing, "unit-3-notes.pdf", other)).toEqual({
      name: "unit-3-notes 2.pdf",
      reuse: false,
    });
    expect(
      uniqueLibraryFileName(
        [
          { name: "unit-3-notes.pdf", sha256: sha },
          { name: "unit-3-notes 2.pdf", sha256: other },
        ],
        "unit-3-notes.pdf",
        other,
      ),
    ).toEqual({ name: "unit-3-notes 3.pdf", reuse: false });
  });
});

describe("stage 49: chat file and receipts", () => {
  it("round-trips FileRef metadata without base64 or extracted text", () => {
    const file = pdfFile();
    const chatText = serializeChat(
      chatFromConversation({
        id: "c1",
        title: "Files",
        createdAt: NOW,
        updatedAt: NOW,
        model: { provider: "anthropic", id: "claude-opus-5-5" },
        messages: [user([file])],
        receipts: {},
      }),
    );
    expect(chatText.ok).toBe(true);
    if (!chatText.ok) return;
    expect(chatText.text).not.toContain(file.base64 ?? "");
    expect(chatText.text).not.toContain("Trigonometric and polar");
    expect(chatText.text).not.toContain('"base64"');
    expect(chatText.text).not.toContain('"hasText"');
    const parsed = parseChat(chatText.text);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.chat.messages[0]?.files).toEqual([
      {
        sha256: file.sha256,
        ext: "pdf",
        name: "unit-3-notes.pdf",
        bytes: 9,
        kind: "pdf",
        pages: 2,
      },
    ]);
  });

  it("compacts and expands a PDF base64 in an Anthropic body", () => {
    const file = pdfFile();
    const built = buildAnthropicRequest({
      model: "claude-opus-5-5",
      messages: [user([file])],
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const exact = built.request.body;
    const compaction = compactionImagesFor([user([file])]);
    expect(compaction.some((item) => item.sha256 === file.sha256)).toBe(true);
    const compacted = compactBody(exact, compaction);
    expect(compacted).not.toContain(file.base64 ?? "");
    expect(compacted).toContain(`«grapple-image:${file.sha256}»`);
    expect(
      expandBody(compacted, (sha) => (sha === file.sha256 ? file.base64 : undefined)),
    ).toBe(exact);
  });

  it("stores the compacted PDF body on the receipt and lists the attachment", async () => {
    const file = pdfFile();
    let sent: SendRequest | null = null;
    const deps = {
      now: () => NOW,
      sleep: async () => {},
      newId: () => "id-1",
      send: async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
        sent = request;
        onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
        onEvent({ type: "head", status: 200, requestId: "req_1" });
        onEvent({
          type: "chunk",
          bytes: encoder.encode(fixture("anthropic/stream-text.sse")),
        });
        onEvent({ type: "end" });
      },
    };
    const conversation: Conversation = {
      id: "c1",
      title: "Files",
      model: { provider: "anthropic", id: "claude-opus-5-5" },
      messages: [user([file])],
    };
    let receipt: Receipt | null = null;
    const generator = runReply(conversation, deps);
    for (;;) {
      const next = await generator.next();
      if (next.done) {
        receipt = next.value;
        break;
      }
    }
    const exact = (sent as SendRequest | null)?.body ?? "";
    expect(exact).toContain(file.base64 ?? "");
    expect(receipt?.request.body).not.toContain(file.base64 ?? "");
    expect(receipt?.request.body).toContain(`«grapple-image:${file.sha256}»`);
    expect(
      expandBody(receipt?.request.body ?? "", (sha) =>
        sha === file.sha256 ? file.base64 : undefined,
      ),
    ).toBe(exact);
    expect(receipt?.files?.[0]).toMatchObject({
      sha256: file.sha256,
      name: "unit-3-notes.pdf",
      kind: "pdf",
      pages: 2,
      sentAs: "pdf",
      tokens: estimateFileTokens(file, "anthropic"),
    });
    expect(receiptFilesFor([user([file])], "deepseek")[0]?.sentAs).toBe("text");
  });
});

describe("stage 49: estimate helpers", () => {
  it("estimates text and file tokens", () => {
    expect(estimateTextTokens("")).toBe(0);
    expect(estimateTextTokens("abcd")).toBe(1);
    expect(estimateTextTokens("abcde")).toBe(2);
    const file = pdfFile();
    const textOnly = estimateTextTokens(file.text ?? "");
    expect(estimateFileTokens(file, "anthropic")).toBe(textOnly + 1600 * 2);
    expect(estimateFileTokens(file, "deepseek")).toBe(textOnly);
    expect(estimateFileTokens(pdfFile({ pages: 101 }), "anthropic")).toBe(textOnly);
    expect(estimateConversationAttachmentTokens("anthropic", [user([file])])).toBe(
      textOnly + 1600 * 2,
    );
    expect(estimateConversationAttachmentTokens("deepseek", [user([file])])).toBe(
      textOnly,
    );
  });

  it("formats compact token estimates and pre-send prices", () => {
    expect(formatTokenEstimate(950)).toBe("~950");
    expect(formatTokenEstimate(9400)).toBe("~9.4k");
    expect(formatTokenEstimate(240_000)).toBe("~240k");
    expect(formatTokenEstimate(1000)).toBe("~1k");

    expect(preSendInputPrice("ollama", "llama3.3:70b")).toEqual({ kind: "free" });
    const claude = preSendInputPrice("anthropic", "claude-opus-5-5");
    expect(claude).toEqual({ kind: "known", usdPerMTok: 4 });
    const deepseek = preSendInputPrice("deepseek", "deepseek-flash");
    expect(deepseek).toEqual({ kind: "known", usdPerMTok: 0.3 });
    expect(estimateInputCostCents(1_000_000, claude)).toBeCloseTo(400);
    expect(estimateInputCostCents(10_000, deepseek)).toBeCloseTo(0.3);
  });
});

describe("stage 49: provider fixtures for a two-page PDF", () => {
  it("matches the Anthropic fixture byte for byte", () => {
    const built = buildAnthropicRequest({
      model: "claude-opus-5-5",
      messages: [user([pdfFile()])],
    });
    expect(built.ok).toBe(true);
    if (built.ok) expect(built.request.body).toBe(fixture("anthropic/request-pdf.json"));
  });

  it("matches the DeepSeek fixture byte for byte", () => {
    const built = buildDeepSeekRequest({
      model: "deepseek-flash",
      messages: [user([pdfFile()])],
    });
    expect(built.ok).toBe(true);
    if (built.ok) expect(built.request.body).toBe(fixture("deepseek/request-pdf.json"));
  });

  it("matches the OpenRouter fixture byte for byte", () => {
    const built = buildOpenRouterRequest({
      model: "deepseek/deepseek-v4",
      messages: [user([pdfFile()])],
    });
    expect(built.ok).toBe(true);
    if (built.ok) expect(built.request.body).toBe(fixture("openrouter/request-pdf.json"));
  });

  it("matches the Ollama fixture byte for byte", () => {
    const built = buildOllamaRequest({
      provider: "ollama",
      model: "llama3.3:70b",
      messages: [user([pdfFile()])],
    });
    expect(built.ok).toBe(true);
    if (built.ok) expect(built.request.body).toBe(fixture("ollama/request-pdf.json"));
  });
});
