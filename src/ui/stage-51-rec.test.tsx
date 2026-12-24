// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import Setup from "./Setup";
import Settings from "./Settings";
import { deleteKey, keyStatus, saveKey } from "../ipc/keys";
import {
  libraryRoot,
  memoryRead,
  memoryWrite,
  profilePickFolder,
  profilesWrite,
} from "../ipc/library";
import { cancelOpenRouterSignIn, openRouterSignIn } from "../ipc/openrouter";
import { ollamaModels, openOllamaDownload } from "../ipc/ollama";
import { setupCheckFolder, setupPrepareFolder } from "../ipc/setup";

vi.mock("../ipc/keys", () => ({
  keyStatus: vi.fn(),
  saveKey: vi.fn(),
  deleteKey: vi.fn(),
}));
vi.mock("../ipc/library", () => ({
  libraryRoot: vi.fn(),
  memoryRead: vi.fn(),
  memoryWrite: vi.fn(),
  profilePickFolder: vi.fn(),
  profilesWrite: vi.fn(),
}));
vi.mock("../ipc/openrouter", () => ({
  openRouterSignIn: vi.fn(),
  cancelOpenRouterSignIn: vi.fn(),
  openOpenRouterKeys: vi.fn(),
  openRouterModels: vi.fn(),
}));
vi.mock("../ipc/ollama", () => ({
  ollamaModels: vi.fn(),
  ollamaShow: vi.fn(),
  invalidateOllamaModels: vi.fn(),
  openOllamaKeys: vi.fn(),
  openOllamaDownload: vi.fn(),
}));
vi.mock("../ipc/setup", () => ({
  getSetupStatus: vi.fn(),
  setupCheckFolder: vi.fn(),
  setupPrepareFolder: vi.fn(),
}));

beforeEach(() => {
  window.localStorage.clear();
  vi.mocked(libraryRoot).mockResolvedValue("/Users/test/Documents/Grapple");
  vi.mocked(setupCheckFolder).mockResolvedValue({ existing: false, chats: 0 });
  vi.mocked(setupPrepareFolder).mockResolvedValue({ existing: false, chats: 0 });
  vi.mocked(profilePickFolder).mockResolvedValue(null);
  vi.mocked(profilesWrite).mockResolvedValue(undefined);
  vi.mocked(memoryRead).mockResolvedValue("");
  vi.mocked(memoryWrite).mockResolvedValue(undefined);
  vi.mocked(keyStatus).mockResolvedValue(false);
  vi.mocked(saveKey).mockResolvedValue(undefined);
  vi.mocked(deleteKey).mockResolvedValue(undefined);
  vi.mocked(openRouterSignIn).mockResolvedValue(undefined);
  vi.mocked(cancelOpenRouterSignIn).mockResolvedValue(undefined);
  vi.mocked(openOllamaDownload).mockResolvedValue(undefined);
  vi.mocked(ollamaModels).mockRejectedValue({
    kind: "ollama_not_running",
    message: "not running",
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("stage 51 Part F: OpenRouter is recommended", () => {
  it("shows Recommended under OpenRouter and only there in Connect a model", async () => {
    render(<Setup onComplete={() => {}} />);
    await screen.findByText("~/Documents/Grapple");
    fireEvent.click(screen.getByRole("button", { name: "Use this folder" }));
    await screen.findByRole("heading", { name: "Connect a model" });

    const recs = document.querySelectorAll(".rd-rec");
    expect(recs).toHaveLength(1);
    expect(recs[0]?.textContent).toBe("Recommended");
    const openRouter = [...document.querySelectorAll<HTMLElement>(".rd-ob-opt")].find(
      (opt) => opt.querySelector("h3")?.textContent === "OpenRouter",
    )!;
    expect(openRouter.querySelector("h3")?.nextElementSibling?.className).toBe("rd-rec");
    const ollama = [...document.querySelectorAll<HTMLElement>(".rd-ob-opt")].find(
      (opt) => opt.querySelector("h3")?.textContent === "Ollama",
    )!;
    expect(ollama.querySelector(".rd-rec")).toBeNull();
  });

  it("shows Recommended under OpenRouter and only there in Settings", async () => {
    render(<Settings version="0.1.0" />);
    fireEvent.click(screen.getByRole("button", { name: "Models and keys" }));
    await screen.findByRole("button", { name: "Sign in with OpenRouter" });

    const recs = screen.getAllByText(/Recommended\./);
    expect(recs).toHaveLength(1);
    expect(recs[0]?.textContent).toBe("Recommended. Hundreds of models, one account.");
    const openRouterRow = recs[0]?.closest(".rd-set") as HTMLElement;
    expect(openRouterRow.querySelector(".rd-tx b")?.textContent).toBe("OpenRouter");
    const ollamaRow = screen
      .getByText("Ollama on this Mac")
      .closest(".rd-set") as HTMLElement;
    expect(ollamaRow.textContent).not.toContain("Recommended");
  });
});
