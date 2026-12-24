// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import ReceiptPanel from "./ReceiptPanel";
import { bytesToBase64, compactBody } from "../core/images";
import type { Receipt } from "../core/types";
import { attachmentGet } from "../ipc/attachments";

vi.mock("../ipc/attachments", () => ({ attachmentGet: vi.fn() }));

const NOW = "2026-12-01T10:00:00.000Z";
const writeText = vi.fn();
const SHA = "ab".repeat(32);

function png(): Uint8Array {
  const bytes = new Uint8Array(300);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  bytes.fill(7, 8);
  return bytes;
}

function receiptWithImage(): Receipt {
  const base64 = bytesToBase64(png());
  const exact = `{"model":"claude-opus-5-5","messages":[{"role":"user","content":[{"type":"image","source":{"data":"${base64}"}},{"type":"text","text":"Hi"}]}]}`;
  return {
    id: "receipt-1",
    provider: "anthropic",
    model: "claude-opus-5-5",
    startedAt: NOW,
    finishedAt: "2026-12-01T10:00:00.500Z",
    request: {
      url: "https://api.anthropic.com/v1/messages",
      headers: { "content-type": "application/json" },
      body: compactBody(exact, [{ sha256: SHA, base64 }]),
    },
    response: { status: 200, stopReason: "end_turn" },
    usage: { inputTokens: 22, outputTokens: 5 },
    images: [
      {
        sha256: SHA,
        mediaType: "image/png",
        bytes: 300,
        width: 640,
        height: 480,
        name: "shot.png",
      },
    ],
  };
}

beforeEach(() => {
  window.localStorage.clear();
  writeText.mockReset();
  writeText.mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  const base64 = bytesToBase64(png());
  vi.mocked(attachmentGet).mockResolvedValue(base64);
});

afterEach(() => {
  cleanup();
  writeText.mockReset();
  Reflect.deleteProperty(navigator, "clipboard");
  vi.clearAllMocks();
});

describe("stage 34: receipt images", () => {
  it("lists each image's original size and pixels, then what was sent, in the Attachments list", () => {
    render(<ReceiptPanel receipt={receiptWithImage()} />);
    expect(document.querySelector(".rd-rcpt-img")).toBeNull();
    expect(screen.queryByText("Image details")).toBeNull();
    const line = document.querySelector(".rd-rcpt-att") as HTMLElement;
    expect(line).toBeTruthy();
    const name = line.querySelector(".rd-rcpt-att-name")?.textContent;
    const size = line.querySelector(".rd-rcpt-att-size")?.textContent;
    const sub = line.querySelector(".rd-rcpt-att-sub")?.textContent ?? "";
    expect(name).toBe("shot.png");
    expect(size).toBe("300 B");
    expect(sub).toContain("PNG, 640×480");
    expect(sub).toContain("sent as image");
    expect(sub).toContain("tokens est.");
    expect(sub).toContain(SHA.slice(0, 12));
  });

  it("shows the original and the fitted copy with its fit cell", () => {
    const sentSha = "cd".repeat(32);
    const receipt = receiptWithImage();
    receipt.images = [
      {
        sha256: SHA,
        mediaType: "image/png",
        bytes: 5000,
        width: 4000,
        height: 3000,
        name: "phone.png",
        sent: {
          sha256: sentSha,
          ext: "png",
          mediaType: "image/png",
          bytes: 300,
          width: 2048,
          height: 1536,
        },
        fitTo: "Claude",
      },
    ];
    render(<ReceiptPanel receipt={receipt} />);
    const line = document.querySelector(".rd-rcpt-att") as HTMLElement;
    expect(line).toBeTruthy();
    const name = line.querySelector(".rd-rcpt-att-name")?.textContent;
    const size = line.querySelector(".rd-rcpt-att-size")?.textContent;
    const sub = line.querySelector(".rd-rcpt-att-sub")?.textContent ?? "";
    expect(name).toBe("phone.png");
    expect(size).toBe("5,000 B");
    expect(sub).toContain("PNG, 4000×3000");
    expect(sub).toContain("tokens est.");
    expect(sub).toContain(
      `sent as a 2048px copy for Claude (image/png, 300 B, 2048×1536, ${sentSha.slice(0, 12)})`,
    );
    expect(sub).toContain(SHA.slice(0, 12));
  });

  it("shows the compacted body raw and copies the exact expanded body", async () => {
    const receipt = receiptWithImage();
    const base64 = bytesToBase64(png());
    render(<ReceiptPanel receipt={receipt} />);
    expect(screen.getByTestId("request-body").textContent).toBe(receipt.request.body);
    expect(screen.getByTestId("request-body").textContent).toContain(`«grapple-image:${SHA}»`);
    expect(screen.getByTestId("request-body").textContent).not.toContain(base64);

    fireEvent.click(screen.getByTestId("copy-body"));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(
        `{"model":"claude-opus-5-5","messages":[{"role":"user","content":[{"type":"image","source":{"data":"${base64}"}},{"type":"text","text":"Hi"}]}]}`,
      ),
    );
  });

  it("expands fitted image markers with the sent copy's stored bytes", async () => {
    const sentSha = "cd".repeat(32);
    const sentBytes = new Uint8Array(120);
    sentBytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const sentBase64 = bytesToBase64(sentBytes);
    const receipt = receiptWithImage();
    receipt.images = [
      {
        ...receipt.images![0]!,
        sent: {
          sha256: sentSha,
          ext: "png",
          mediaType: "image/png",
          bytes: sentBytes.length,
          width: 320,
          height: 240,
        },
        fitTo: "Claude",
      },
    ];
    receipt.request.body = `{"sent":"«grapple-image:${sentSha}»"}`;
    vi.mocked(attachmentGet).mockImplementation(async (sha256: string) =>
      sha256 === sentSha ? sentBase64 : bytesToBase64(png()),
    );
    render(<ReceiptPanel receipt={receipt} />);
    fireEvent.click(screen.getByTestId("copy-body"));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(`{"sent":"${sentBase64}"}`),
    );
  });
});
