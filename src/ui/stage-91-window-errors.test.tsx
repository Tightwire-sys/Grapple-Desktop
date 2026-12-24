// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import type { ChatFile } from "../core/chat-file";
import { EXPORT_MAX_BYTES } from "../core/config";
import { chatExport } from "../ipc/export";
import ExportSheet from "./ExportSheet";

const engine = vi.hoisted(() => ({
  buildExportPage: vi.fn(),
  loadExportImages: vi.fn(),
}));

vi.mock("./export/engine", () => engine);
vi.mock("../ipc/export", () => ({
  chatExport: vi.fn(),
  fileExport: vi.fn(),
  fileReveal: vi.fn(),
  openLink: vi.fn(),
}));

const NOW = "2026-12-20T12:00:00.000Z";

function chat(): ChatFile {
  return {
    grapple: 2,
    id: "c1",
    title: "Test",
    createdAt: NOW,
    updatedAt: NOW,
    threads: [
      {
        id: "main",
        name: "main",
        head: "m2",
        forkedFrom: null,
        model: { provider: "anthropic", id: "claude-sonnet-5-5" },
        createdAt: NOW,
        updatedAt: NOW,
      },
    ],
    messages: [
      { id: "m1", parentId: null, role: "user", text: "Hi", createdAt: NOW },
      { id: "m2", parentId: "m1", role: "assistant", text: "Hello", createdAt: NOW },
    ],
    receipts: {},
  };
}

beforeEach(() => {
  vi.mocked(chatExport).mockResolvedValue(true);
  engine.loadExportImages.mockResolvedValue({});
  engine.buildExportPage.mockReturnValue({
    title: "Test",
    html: "<!doctype html><html></html>",
    hiddenKeys: 0,
    bytes: 100,
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("stage 91: export window edge states", () => {
  it("disables Save while the page is being built and leaves the size blank", async () => {
    let resolveImages: (value: Record<string, never>) => void = () => {};
    engine.loadExportImages.mockReturnValue(
      new Promise<Record<string, never>>((resolve) => {
        resolveImages = resolve;
      }),
    );
    render(<ExportSheet chat={chat()} onClose={() => {}} />);
    await waitFor(() => expect(engine.loadExportImages).toHaveBeenCalled());
    expect((screen.getByRole("button", { name: "Save…" }) as HTMLButtonElement).disabled).toBe(true);
    expect(document.querySelector(".rd-export-foot > span")?.textContent).toBe("");
    resolveImages({});
    await waitFor(() =>
      expect((screen.getByRole("button", { name: "Save…" }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    );
  });

  it("says Grapple couldn't build this page and keeps Cancel when building fails", async () => {
    engine.buildExportPage.mockImplementation(() => {
      throw new Error("boom");
    });
    render(<ExportSheet chat={chat()} onClose={() => {}} />);
    expect(await screen.findByText("Grapple couldn't build this page.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
    expect((screen.getByRole("button", { name: "Save…" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows the same failure when the chat could not be loaded", async () => {
    render(
      <ExportSheet
        chat={null}
        loadError="Grapple couldn't build this page."
        onClose={() => {}}
      />,
    );
    expect(await screen.findByText("Grapple couldn't build this page.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
  });

  it("turns Save off and says the page is too large over 50 MB", async () => {
    engine.buildExportPage.mockReturnValue({
      title: "Test",
      html: "<!doctype html><html></html>",
      hiddenKeys: 0,
      bytes: EXPORT_MAX_BYTES + 1,
    });
    render(<ExportSheet chat={chat()} onClose={() => {}} />);
    expect(await screen.findByText("Too large to save. Turn off Images.")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Save…" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows the hidden-key line in singular and plural forms", async () => {
    engine.buildExportPage.mockReturnValue({
      title: "Test",
      html: "<!doctype html><html></html>",
      hiddenKeys: 1,
      bytes: 100,
    });
    const view = render(<ExportSheet chat={chat()} onClose={() => {}} />);
    expect(await screen.findByText("1 key hidden.")).toBeTruthy();
    view.unmount();
    engine.buildExportPage.mockReturnValue({
      title: "Test",
      html: "<!doctype html><html></html>",
      hiddenKeys: 3,
      bytes: 100,
    });
    render(<ExportSheet chat={chat()} onClose={() => {}} />);
    expect(await screen.findByText("3 keys hidden.")).toBeTruthy();
  });
});
