// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import Setup from "./Setup";
import { firstProfile, parseProfiles } from "../core/profiles";
import { keyStatus, saveKey } from "../ipc/keys";
import { libraryRoot, profilePickFolder, profilesWrite } from "../ipc/library";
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
  libraryReadBytes: vi.fn(),
  profilesWrite: vi.fn(),
  profilePickFolder: vi.fn(),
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

const DEFAULT_ROOT = "/Users/test/Documents/Grapple";
const WORK_ROOT = "/Users/test/Documents/Grapple-Work";

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.mocked(libraryRoot).mockResolvedValue(DEFAULT_ROOT);
  vi.mocked(setupCheckFolder).mockResolvedValue({ existing: false, chats: 0 });
  vi.mocked(setupPrepareFolder).mockResolvedValue({ existing: false, chats: 0 });
  vi.mocked(profilePickFolder).mockResolvedValue(null);
  vi.mocked(profilesWrite).mockResolvedValue(undefined);
  vi.mocked(keyStatus).mockResolvedValue(false);
  vi.mocked(saveKey).mockResolvedValue(undefined);
  vi.mocked(openRouterSignIn).mockResolvedValue(undefined);
  vi.mocked(cancelOpenRouterSignIn).mockResolvedValue(undefined);
  vi.mocked(openOllamaDownload).mockResolvedValue(undefined);
  vi.mocked(ollamaModels).mockRejectedValue({ kind: "ollama_not_running", message: "not running" });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

async function toModelStep(): Promise<void> {
  await waitFor(() =>
    expect(screen.getByText("~/Documents/Grapple")).toBeTruthy(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Use this folder" }));
  await screen.findByRole("heading", { name: "Connect a model" });
}

describe("stage 38: first launch step 1, folder", () => {
  it("shows the default folder and writes the Personal profile with the chosen root", async () => {
    vi.mocked(profilePickFolder).mockResolvedValue(WORK_ROOT);
    const onComplete = vi.fn();
    render(<Setup onComplete={onComplete} />);

    expect(await screen.findByRole("heading", { name: "Where should Grapple keep your work?" })).toBeTruthy();
    expect(
      screen.getByText(
        "Every chat, note and file Grapple makes is a plain file in this folder. You own them, and they open in any editor.",
      ),
    ).toBeTruthy();
    expect(await screen.findByText("~/Documents/Grapple")).toBeTruthy();
    expect(screen.getByText("You can move it later in Settings.")).toBeTruthy();
    const steps = screen.getByRole("navigation", { name: "Setup" });
    expect(steps.textContent).toBe("FolderModel");
    expect(screen.getByText("Folder").getAttribute("aria-current")).toBe("step");
    expect(screen.queryByText("Model")?.getAttribute("data-done")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Choose…" }));
    await waitFor(() => expect(screen.getByText("~/Documents/Grapple-Work")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Use this folder" }));

    await screen.findByRole("heading", { name: "Connect a model" });
    expect(setupPrepareFolder).toHaveBeenCalledWith(WORK_ROOT);
    expect(profilesWrite).toHaveBeenCalledTimes(1);
    const written = parseProfiles(String(vi.mocked(profilesWrite).mock.calls[0]?.[0]));
    expect(written).not.toBeNull();
    expect(written?.profiles).toEqual([
      { id: "personal", name: "Personal", avatar: "grapple_hookling", root: WORK_ROOT },
    ]);
    expect(written?.profiles).toEqual(firstProfile(WORK_ROOT).profiles);
    expect(screen.getByText("Folder").getAttribute("data-done")).toBe("true");
    expect(screen.getByText("Model").getAttribute("aria-current")).toBe("step");
  });

  it("reports a folder it can't write to and stays on step 1", async () => {
    vi.mocked(setupPrepareFolder).mockRejectedValue({
      kind: "internal",
      message: "Permission denied",
    });
    render(<Setup onComplete={() => {}} />);
    await screen.findByText("~/Documents/Grapple");
    fireEvent.click(screen.getByRole("button", { name: "Use this folder" }));

    expect(
      await screen.findByText("Grapple can't write to this folder. Choose another."),
    ).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Where should Grapple keep your work?" })).toBeTruthy();
    expect(profilesWrite).not.toHaveBeenCalled();
  });

  it("finds an existing library and counts its chats", async () => {
    vi.mocked(setupCheckFolder).mockResolvedValue({ existing: true, chats: 12 });
    render(<Setup onComplete={() => {}} />);
    expect(
      await screen.findByText("Grapple found 12 chats here and will use them."),
    ).toBeTruthy();
    expect(screen.queryByText("You can move it later in Settings.")).toBeNull();
    expect(setupCheckFolder).toHaveBeenCalledWith(DEFAULT_ROOT);
  });

  it("writes no profile when the flag mode leaves an existing profiles.json alone", async () => {
    render(<Setup saveProfiles={false} onComplete={() => {}} />);
    await screen.findByText("~/Documents/Grapple");
    fireEvent.click(screen.getByRole("button", { name: "Use this folder" }));
    await screen.findByRole("heading", { name: "Connect a model" });
    expect(profilesWrite).not.toHaveBeenCalled();
  });
});

describe("stage 38: first launch step 2, model", () => {
  it("probes Ollama and shows found models; Use Ollama connects and switches Skip to Start", async () => {
    vi.mocked(ollamaModels).mockResolvedValue(
      JSON.stringify({ models: [{ name: "a" }, { name: "b" }, { name: "c" }, { name: "d" }] }),
    );
    const onComplete = vi.fn();
    render(<Setup onComplete={onComplete} />);
    await toModelStep();

    expect(
      screen.getByText(
        "Pick one now and add more any time. Grapple keeps keys in your Mac's keychain and shows every call on its receipt.",
      ),
    ).toBeTruthy();
    expect(await screen.findByText("Found on this Mac, 4 models")).toBeTruthy();
    expect(screen.getByText("Models that run on your Mac for free, plus Ollama Cloud.")).toBeTruthy();
    expect(screen.getByText("Found on this Mac, 4 models").className).toBe("rd-ob-found");
    expect(ollamaModels).toHaveBeenCalledWith("local", { fresh: true });

    expect(screen.getByRole("button", { name: "Skip for now" }).className).toContain("t-btn--quiet");
    fireEvent.click(screen.getByRole("button", { name: "Use Ollama" }));
    expect(await screen.findByText("Connected")).toBeTruthy();
    expect(screen.getByText("Connected").className).toBe("rd-ob-found");
    const start = screen.getByRole("button", { name: "Start" });
    expect(start.className).toContain("t-btn--primary");
    expect(screen.queryByRole("button", { name: "Skip for now" })).toBeNull();
    fireEvent.click(start);
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it("shows Ollama not running, opens the download page, and checks again", async () => {
    render(<Setup onComplete={() => {}} />);
    await toModelStep();
    const missing = await screen.findByText("Not running on this Mac");
    expect(missing.className).toBe("rd-ob-missing");
    fireEvent.click(screen.getByRole("button", { name: "Get Ollama" }));
    await waitFor(() => expect(openOllamaDownload).toHaveBeenCalledTimes(1));

    vi.mocked(ollamaModels).mockResolvedValue(
      JSON.stringify({ models: [{ name: "llama3.3:70b" }] }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(await screen.findByText("Found on this Mac, 1 models")).toBeTruthy();
    expect(vi.mocked(ollamaModels).mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("shows OpenRouter waiting, connected and the Cancel action", async () => {
    const signIn = deferred<void>();
    vi.mocked(openRouterSignIn).mockReturnValue(signIn.promise);
    render(<Setup onComplete={() => {}} />);
    await toModelStep();

    fireEvent.click(screen.getByRole("button", { name: "Sign in with OpenRouter" }));
    expect(await screen.findByText("Waiting for OpenRouter…")).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: "Waiting for OpenRouter…" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(cancelOpenRouterSignIn).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("button", { name: "Sign in with OpenRouter" })).toBeTruthy();

    vi.mocked(openRouterSignIn).mockResolvedValueOnce(undefined);
    fireEvent.click(screen.getByRole("button", { name: "Sign in with OpenRouter" }));
    expect(await screen.findByText("Connected")).toBeTruthy();
    expect(screen.getByText("Connected").className).toBe("rd-ob-found");
    expect(screen.getByRole("button", { name: "Start" })).toBeTruthy();
  });

  it("shows the existing OpenRouter failure sentence and the button again", async () => {
    vi.mocked(openRouterSignIn).mockRejectedValue({ kind: "sign_in_denied", message: "" });
    render(<Setup onComplete={() => {}} />);
    await toModelStep();
    fireEvent.click(screen.getByRole("button", { name: "Sign in with OpenRouter" }));
    expect(await screen.findByText("Sign-in was cancelled in the browser.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sign in with OpenRouter" })).toBeTruthy();
  });

  it("saves a pasted key through saveKey and never keeps it in the field", async () => {
    const saving = deferred<void>();
    vi.mocked(saveKey).mockReturnValue(saving.promise);
    render(<Setup onComplete={() => {}} />);
    await toModelStep();
    fireEvent.click(screen.getByText("Other providers"));
    const input = screen.getByLabelText("Claude API key") as HTMLInputElement;
    expect(input.type).toBe("password");
    expect(input.getAttribute("autocorrect")).toBe("off");
    expect(input.getAttribute("autocapitalize")).toBe("off");
    fireEvent.change(input, { target: { value: "sk-ant-TEST-0000" } });
    fireEvent.click(screen.getAllByRole("button", { name: "Save" })[0]!);

    expect(saveKey).toHaveBeenCalledWith("anthropic", "sk-ant-TEST-0000");
    expect(input.value).toBe("");
    expect(document.body.textContent).not.toContain("sk-ant-TEST-0000");
    expect(screen.getByRole("button", { name: "Skip for now" })).toBeTruthy();

    await act(async () => {
      saving.resolve();
      await saving.promise;
    });
    expect(await screen.findByText("Saved")).toBeTruthy();
    expect(screen.getByText("Saved").className).toBe("rd-ob-found");
    expect(screen.queryByLabelText("Claude API key")).toBeNull();
    expect(screen.getByRole("button", { name: "Remove" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Start" })).toBeTruthy();
  });

  it("Back returns to step 1 and Skip lands on the app", async () => {
    const onComplete = vi.fn();
    render(<Setup onComplete={onComplete} />);
    await toModelStep();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    await screen.findByRole("heading", { name: "Where should Grapple keep your work?" });
    fireEvent.click(screen.getByRole("button", { name: "Use this folder" }));
    await screen.findByRole("heading", { name: "Connect a model" });
    fireEvent.click(screen.getByRole("button", { name: "Skip for now" }));
    expect(onComplete).toHaveBeenCalledTimes(1);
  });
});
