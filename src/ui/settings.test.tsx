// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import Settings from "./Settings";
import { OPENROUTER_SIGN_IN_TIMEOUT_MS } from "../core/config";
import { deleteKey, keyStatus, saveKey } from "../ipc/keys";
import { libraryRoot } from "../ipc/library";
import {
  cancelOpenRouterSignIn,
  openOpenRouterKeys,
  openRouterSignIn,
} from "../ipc/openrouter";

vi.mock("../ipc/keys", () => ({
  keyStatus: vi.fn(),
  saveKey: vi.fn(),
  deleteKey: vi.fn(),
}));
vi.mock("../ipc/library", () => ({ libraryRoot: vi.fn() }));
vi.mock("../ipc/openrouter", () => ({
  openRouterSignIn: vi.fn(),
  cancelOpenRouterSignIn: vi.fn(),
  openOpenRouterKeys: vi.fn(),
  openRouterModels: vi.fn(),
  profilesRead: vi.fn(),
  profilesWrite: vi.fn(),
  profilePickFolder: vi.fn(),
  settingsRead: vi.fn(),
  settingsWrite: vi.fn(),
}));

function deferred(): { promise: Promise<void>; resolve: () => void; reject: (error: unknown) => void } {
  let resolve: () => void = () => {};
  let reject: (error: unknown) => void = () => {};
  const promise = new Promise<void>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  window.localStorage.clear();
  vi.mocked(libraryRoot).mockResolvedValue("/Users/test/Documents/Grapple");
  vi.mocked(keyStatus).mockResolvedValue(false);
  vi.mocked(saveKey).mockResolvedValue(undefined);
  vi.mocked(deleteKey).mockResolvedValue(undefined);
  vi.mocked(cancelOpenRouterSignIn).mockResolvedValue(undefined);
  vi.mocked(openOpenRouterKeys).mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function openModels(): void {
  fireEvent.click(screen.getByRole("button", { name: "Models and keys" }));
}

describe("the key card markup", () => {
  it("keeps the advanced keys behind the Use your own API keys disclosure on Models and keys", async () => {
    render(<Settings version="0.1.0" />);
    openModels();
    await screen.findByRole("button", { name: "Sign in with OpenRouter" });

    const disc = screen.getByRole("button", { name: /Use your own API keys/ });
    expect(disc.classList.contains("rd-disc")).toBe(true);
    expect(disc.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByLabelText("Claude API key")).toBeNull();
    fireEvent.click(disc);
    expect(disc.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByLabelText("Claude API key")).toBeTruthy();
  });
});

describe("the OpenRouter sign-in row", () => {
  it("moves from signed out to waiting to signed in", async () => {
    const login = deferred();
    vi.mocked(openRouterSignIn).mockReturnValue(login.promise);
    render(<Settings version="0.1.0" />);
    openModels();

    const button = await screen.findByRole("button", { name: "Sign in with OpenRouter" });
    fireEvent.click(button);

    expect(openRouterSignIn).toHaveBeenCalledWith(OPENROUTER_SIGN_IN_TIMEOUT_MS);
    expect(screen.getByText("Finish in your browser")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();

    await act(async () => {
      login.resolve();
      await login.promise;
    });

    expect(await screen.findByText("Signed in")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeTruthy();
  });

  it("Cancel ends the wait and leaves the row signed out", async () => {
    vi.mocked(openRouterSignIn).mockReturnValue(new Promise<void>(() => {}));
    render(<Settings version="0.1.0" />);
    openModels();

    fireEvent.click(await screen.findByRole("button", { name: "Sign in with OpenRouter" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    });

    expect(cancelOpenRouterSignIn).toHaveBeenCalled();
    expect(await screen.findByRole("button", { name: "Sign in with OpenRouter" })).toBeTruthy();
  });

  it("shows the mapped sentence for each sign-in error", async () => {
    const cases: Array<[unknown, string | null]> = [
      [{ kind: "sign_in_timed_out" }, "Sign-in timed out. Try again."],
      [{ kind: "sign_in_denied" }, "Sign-in was cancelled in the browser."],
      [
        { kind: "sign_in_failed", message: "OpenRouter didn't accept the sign-in (status 403). Try again." },
        "OpenRouter didn't accept the sign-in (status 403). Try again.",
      ],
      [{ kind: "sign_in_cancelled" }, null],
    ];

    for (const [error, sentence] of cases) {
      vi.mocked(openRouterSignIn).mockRejectedValue(error);
      const view = render(<Settings version="0.1.0" />);
      openModels();
      fireEvent.click(await screen.findByRole("button", { name: "Sign in with OpenRouter" }));

      await waitFor(() =>
        expect(screen.getByRole("button", { name: "Sign in with OpenRouter" })).toBeTruthy(),
      );
      const alert = document.querySelector(".error-text");
      if (sentence === null) {
        expect(alert).toBeNull();
      } else {
        expect(alert?.textContent).toBe(sentence);
      }
      view.unmount();
    }
  });

  it("Sign out deletes the key and shows the revoke line", async () => {
    vi.mocked(keyStatus).mockImplementation(async (provider: string) => provider === "openrouter");
    render(<Settings version="0.1.0" />);
    openModels();

    fireEvent.click(await screen.findByRole("button", { name: "Sign out" }));

    expect(deleteKey).toHaveBeenCalledWith("openrouter");
    expect(
      await screen.findByText(
        "Signed out on this Mac. To cancel the key everywhere, revoke it in OpenRouter.",
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open OpenRouter keys" }));
    expect(openOpenRouterKeys).toHaveBeenCalled();
  });

  it("opens the direct-key details when an Anthropic key exists", async () => {
    vi.mocked(keyStatus).mockImplementation(async (provider: string) => provider === "anthropic");
    render(<Settings version="0.1.0" />);
    openModels();

    const anthropicRow = await waitFor(() => {
      const found = [...document.querySelectorAll<HTMLElement>(".rd-set")].find(
        (row) => row.querySelector(".rd-tx b")?.textContent === "Claude",
      );
      if (!found) throw new Error("No Claude row");
      return found;
    });
    expect(within(anthropicRow).getByText("Saved")).toBeTruthy();
    expect(anthropicRow.querySelector("input")).toBeNull();
    expect(screen.getByLabelText("OpenRouter API key")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /Use your own API keys/ }).getAttribute("aria-expanded"),
    ).toBe("true");
  });

  it("keeps the advanced details closed when no direct key is saved", async () => {
    render(<Settings version="0.1.0" />);
    openModels();

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Sign in with OpenRouter" })).toBeTruthy(),
    );
    expect(
      screen.getByRole("button", { name: /Use your own API keys/ }).getAttribute("aria-expanded"),
    ).toBe("false");
    expect(screen.queryByLabelText("Claude API key")).toBeNull();
  });
});
