// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import { EditorView } from "@codemirror/view";
import Settings from "./Settings";
import FilePane from "./workspace/FilePane";
import { AssistantMessage } from "./workspace/ChatPanel";
import { WorkspaceContext } from "./workspace/workspace-context";
import type { WorkspaceContextValue } from "./workspace/workspace-context";
import { HTML_PREVIEW_PREFIX } from "../core/html-preview";
import {
  applyAccent,
  applyAppearance,
  applyTheme,
  flushPrefs,
  hydratePrefs,
  loadAccent,
  loadAppearance,
  loadTheme,
  loadThemeState,
  prefsSnapshot,
  resetPrefsForTests,
  restoreSavedLook,
  saveAccent,
  saveThemeState,
} from "./prefs";
import {
  BUNDLED_THEMES,
  serializeThemeFile,
  themeModeWarnings,
  themeWarningText,
} from "../core/themes";
import type { Theme } from "../core/themes";
import type { Message, ToolCallView } from "../core/types";
import { HTML_PREVIEW_SHEET_MAX_BYTES, THEMES_MAX } from "../core/config";
import { keyStatus, saveKey, deleteKey } from "../ipc/keys";
import {
  libraryRead,
  libraryReadBytes,
  libraryRoot,
  librarySize,
  libraryWrite,
  memoryRead,
  memoryWrite,
} from "../ipc/library";
import { linkRead, linkReadBytes, linkSize } from "../ipc/links";
import { whisperModels, whisperRemove } from "../ipc/voice";
import { ollamaModels } from "../ipc/ollama";
import { searchKeyClear, searchKeySet, searchKeyStatus } from "../ipc/web";
import { openLink } from "../ipc/export";
import { themeExport, themeImport } from "../ipc/themes";

vi.mock("../ipc/library", () => ({
  libraryRoot: vi.fn(),
  libraryList: vi.fn(),
  libraryRead: vi.fn(),
  libraryReadBytes: vi.fn(),
  librarySize: vi.fn(),
  libraryWrite: vi.fn(),
  memoryRead: vi.fn(),
  memoryWrite: vi.fn(),
  settingsRead: vi.fn(),
  settingsWrite: vi.fn(),
}));
vi.mock("../ipc/links", () => ({
  projectLinks: vi.fn(),
  linkPath: vi.fn(),
  linkPickFolder: vi.fn(),
  linkRelink: vi.fn(),
  linkUnlink: vi.fn(),
  linkSetMode: vi.fn(),
  linkShowInFinder: vi.fn(),
  linkList: vi.fn(),
  linkRead: vi.fn(),
  linkSize: vi.fn(),
  linkReadBytes: vi.fn(),
  linkWrite: vi.fn(),
  linkPutBytes: vi.fn(),
  linkTrash: vi.fn(),
}));
vi.mock("../ipc/web", () => ({
  searchKeyStatus: vi.fn(),
  searchKeySet: vi.fn(),
  searchKeyClear: vi.fn(),
}));
vi.mock("../ipc/keys", () => ({ keyStatus: vi.fn(), saveKey: vi.fn(), deleteKey: vi.fn() }));
vi.mock("../ipc/export", () => ({
  openLink: vi.fn(),
  fileExport: vi.fn(),
  fileReveal: vi.fn(),
}));
vi.mock("../ipc/voice", () => ({
  whisperModels: vi.fn(),
  whisperRemove: vi.fn(),
}));
vi.mock("../ipc/ollama", () => ({
  ollamaModels: vi.fn(),
  ollamaShow: vi.fn(),
  invalidateOllamaModels: vi.fn(),
  openOllamaKeys: vi.fn(),
}));
vi.mock("../ipc/openrouter", () => ({
  openRouterModels: vi.fn(),
  openRouterSignIn: vi.fn(),
  cancelOpenRouterSignIn: vi.fn(),
  openOpenRouterKeys: vi.fn(),
}));
vi.mock("../ipc/themes", () => ({ themeImport: vi.fn(), themeExport: vi.fn() }));

const GRAPPLE = BUNDLED_THEMES[0]!;
const MOSS = BUNDLED_THEMES[1]!;
const DUSK = BUNDLED_THEMES[2]!;

/** Builds a hex color without writing a literal hex color in this source file. */
function hex(digits: string): string {
  return `#${digits}`;
}

function clearRoot(): void {
  const root = document.documentElement;
  root.removeAttribute("style");
  root.removeAttribute("data-theme");
  root.removeAttribute("data-accent");
  root.removeAttribute("data-palette");
}

function applySaved(): void {
  applyAppearance(loadAppearance());
  const accent = loadAccent();
  applyAccent(accent);
  applyTheme(loadTheme(), accent);
}

function renderSettings(props: ComponentProps<typeof Settings> = {}) {
  return render(<Settings version="0.1.0" {...props} />);
}

function openAppearance(): void {
  fireEvent.click(screen.getByRole("button", { name: "Appearance" }));
}

function renderThemeCard(options: {
  theme: Theme;
  replace: boolean;
  movePlan?: { kind: "new"; folder: string };
}) {
  const call: ToolCallView = {
    id: "call-theme",
    name: "create_theme",
    input: { name: options.theme.name },
    result: { content: "", isError: false },
    state: "pending",
    theme: options.theme,
    themeReplace: options.replace,
  };
  const message: Message = {
    id: "m1",
    role: "assistant",
    text: "",
    createdAt: "2026-12-22T10:00:00.000Z",
    rounds: [
      {
        text: "",
        calls: [call],
      },
    ] as Message["rounds"],
  };
  return render(
    <AssistantMessage
      message={message}
      receipt={undefined}
      streaming
      project="Chats"
      movePlan={options.movePlan}
      onSelect={() => {}}
      onOpenSettings={() => {}}
    />,
  );
}

beforeEach(() => {
  resetPrefsForTests();
  hydratePrefs({});
  clearRoot();
  applySaved();
  vi.mocked(keyStatus).mockResolvedValue(false);
  vi.mocked(saveKey).mockResolvedValue(undefined);
  vi.mocked(deleteKey).mockResolvedValue(undefined);
  vi.mocked(searchKeyStatus).mockResolvedValue(false);
  vi.mocked(searchKeySet).mockResolvedValue(undefined);
  vi.mocked(searchKeyClear).mockResolvedValue(undefined);
  vi.mocked(whisperModels).mockResolvedValue([]);
  vi.mocked(whisperRemove).mockResolvedValue(undefined);
  vi.mocked(openLink).mockResolvedValue(undefined);
  vi.mocked(libraryRoot).mockResolvedValue("/Users/test/Documents/Grapple");
  vi.mocked(ollamaModels).mockResolvedValue("[]");
  vi.mocked(themeImport).mockResolvedValue(null);
  vi.mocked(themeExport).mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  resetPrefsForTests();
  clearRoot();
  vi.clearAllMocks();
});

describe("stage 78: applying themes", () => {
  it("Grapple leaves no inline properties, and Moss then Grapple leaves none behind", () => {
    const root = document.documentElement;
    applyTheme(GRAPPLE, "theme");
    expect(root.style.length).toBe(0);
    expect(root.getAttribute("data-palette")).toBe("grapple");

    applyTheme(MOSS, "theme");
    expect(root.style.length).toBeGreaterThan(0);
    expect(root.style.getPropertyValue("--theme-dark-bg")).toBe(MOSS.dark.background);
    expect(root.style.getPropertyValue("--theme-light-bg")).toBe(MOSS.light.background);
    expect(root.style.getPropertyValue("--font-ui")).toContain("Figtree");
    expect(root.style.getPropertyValue("--tint")).toBe("0%");
    expect(root.style.getPropertyValue("--accent-dark-base")).toBe(MOSS.dark.accent);
    expect(root.style.getPropertyValue("--accent-light-base")).toBe(MOSS.light.accent);
    expect(root.style.getPropertyValue("--theme-dark-on-accent")).not.toBe("");
    expect(root.getAttribute("data-palette")).toBe("moss");

    applyTheme(GRAPPLE, "theme");
    expect(root.style.length).toBe(0);
    expect(root.getAttribute("data-palette")).toBe("grapple");
  });

  it("does not set the accent base or on-accent inline when another accent is chosen", () => {
    const root = document.documentElement;
    applyTheme(MOSS, "theme");
    applyTheme(MOSS, "mint");
    expect(root.style.getPropertyValue("--accent-dark-base")).toBe("");
    expect(root.style.getPropertyValue("--accent-light-base")).toBe("");
    expect(root.style.getPropertyValue("--theme-dark-on-accent")).toBe("");
    expect(root.style.getPropertyValue("--theme-light-on-accent")).toBe("");
    expect(root.style.getPropertyValue("--theme-dark-bg")).toBe(MOSS.dark.background);
    expect(root.style.getPropertyValue("--tint")).toBe("0%");
  });

  it("keeps each profile's own theme", () => {
    hydratePrefs({});
    saveThemeState({ current: "moss", own: [] });
    const profileA = prefsSnapshot();

    hydratePrefs({});
    expect(loadThemeState()).toEqual({ current: "grapple", own: [] });
    expect(loadTheme().id).toBe("grapple");

    hydratePrefs(profileA);
    expect(loadThemeState().current).toBe("moss");
    expect(loadTheme().id).toBe("moss");
  });

  it("loads bad theme data as Grapple with no own themes", () => {
    hydratePrefs({ "grapple.themes.v1": "{not json" });
    expect(loadThemeState()).toEqual({ current: "grapple", own: [] });
    hydratePrefs({
      "grapple.themes.v1": JSON.stringify({
        current: "moss",
        own: [{ id: "bad-id", name: "No version", dark: {}, light: {} }],
      }),
    });
    expect(loadThemeState()).toEqual({ current: "grapple", own: [] });
  });

  it("adds new values to the theme setting and marks the palette each time", () => {
    const root = document.documentElement;
    applyTheme(MOSS, "theme");
    const before = root.getAttribute("data-palette");
    applyTheme(MOSS, "theme");
    expect(before).toBe("moss");
    expect(root.getAttribute("data-palette")).toBe("moss");
    // A fresh MutationObserver sees the write even when the value did not change.
    const seen: string[] = [];
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        if (record.attributeName === "data-palette") seen.push("palette");
      }
    });
    observer.observe(root, { attributes: true, attributeFilter: ["data-palette"] });
    try {
      applyTheme(MOSS, "theme");
      const queued = observer.takeRecords();
      expect(queued.length).toBeGreaterThan(0);
    } finally {
      observer.disconnect();
    }
  });
});

describe("stage 78: General settings", () => {
  it("renames the Light or dark row and shows the theme's own accent swatch", () => {
    renderSettings();
    expect(screen.getByText("Light or dark")).toBeTruthy();
    const modeGroup = screen.getByRole("group", { name: "Light or dark" });
    expect(within(modeGroup).getAllByRole("button").map((button) => button.textContent)).toEqual([
      "Light",
      "Dark",
      "System",
    ]);
    const group = screen.getByRole("radiogroup", { name: "Accent" });
    const radios = within(group).getAllByRole("radio");
    expect(radios.map((radio) => radio.getAttribute("aria-label"))).toEqual([
      "Theme's own",
      "Mint",
      "Ember",
      "Grape",
      "Rose",
    ]);
    expect(radios[0]?.getAttribute("aria-checked")).toBe("true");
    expect((radios[0] as HTMLElement).style.getPropertyValue("--sw")).toBe(GRAPPLE.dark.accent);
  });

  it("shows a stored blue as the first swatch selected on Grapple", () => {
    hydratePrefs({ "grapple.accent.v1": "blue" });
    applySaved();
    renderSettings();
    const radios = within(screen.getByRole("radiogroup", { name: "Accent" })).getAllByRole("radio");
    expect(radios[0]?.getAttribute("aria-checked")).toBe("true");
    expect(document.documentElement.hasAttribute("data-accent")).toBe(false);
  });

  it("adds a separate Blue swatch on another theme, colored from the current theme", () => {
    hydratePrefs({ "grapple.themes.v1": JSON.stringify({ current: "moss", own: [] }) });
    applySaved();
    renderSettings();
    const radios = within(screen.getByRole("radiogroup", { name: "Accent" })).getAllByRole("radio");
    expect(radios.map((radio) => radio.getAttribute("aria-label"))).toEqual([
      "Theme's own",
      "Blue",
      "Mint",
      "Ember",
      "Grape",
      "Rose",
    ]);
    expect((radios[0] as HTMLElement).style.getPropertyValue("--sw")).toBe(MOSS.dark.accent);
  });
});

describe("stage 78: the theme picker", () => {
  it("shows the four cards, the selected one, and a card preview in the current mode", () => {
    renderSettings();
    openAppearance();
    expect(screen.getByRole("heading", { name: "Appearance" })).toBeTruthy();
    expect(screen.getByText("Colors and font for this profile.")).toBeTruthy();
    expect(screen.getByText("Desktop behind your folders on Home")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Topo" })).toBeTruthy();

    const group = screen.getByRole("radiogroup", { name: "Theme" });
    const cards = within(group).getAllByRole("radio");
    expect(cards.map((card) => card.textContent)).toEqual([
      "Grapple",
      "Moss",
      "Dusk",
      "High contrast",
    ]);
    expect(cards[0]?.getAttribute("aria-checked")).toBe("true");
    expect(cards[1]?.getAttribute("aria-checked")).toBe("false");
    const mini = cards[1]?.querySelector(".rd-theme-mini") as HTMLElement;
    expect(mini.style.getPropertyValue("--bg")).toBe(MOSS.dark.background);
    expect(mini.style.getPropertyValue("--accent")).toBe(MOSS.dark.accent);
    expect(screen.getByRole("button", { name: "Customize" })).toBeTruthy();
  });

  it("clicking a card stores it, applies it, and resets the accent to the theme's own", async () => {
    saveAccent("mint");
    const root = document.documentElement;
    renderSettings();
    openAppearance();
    const group = screen.getByRole("radiogroup", { name: "Theme" });
    fireEvent.click(within(group).getByRole("radio", { name: "Moss" }));

    expect(within(group).getByRole("radio", { name: "Moss" }).getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(root.getAttribute("data-palette")).toBe("moss");
    expect(root.hasAttribute("data-accent")).toBe(false);
    expect(root.style.getPropertyValue("--theme-dark-bg")).toBe(MOSS.dark.background);
    expect(root.style.getPropertyValue("--accent-dark-base")).toBe(MOSS.dark.accent);
    expect(prefsSnapshot()["grapple.accent.v1"]).toBe("theme");
    expect(loadAccent()).toBe("theme");
    expect(loadThemeState().current).toBe("moss");
    expect(JSON.parse(prefsSnapshot()["grapple.themes.v1"] ?? "{}")).toEqual({
      current: "moss",
      own: [],
    });
    await flushPrefs();
  });

  it("moves between cards with arrow keys like a radio group", () => {
    renderSettings();
    openAppearance();
    const group = screen.getByRole("radiogroup", { name: "Theme" });
    const moss = within(group).getByRole("radio", { name: "Moss" }) as HTMLElement;
    fireEvent.click(moss);
    moss.focus();
    fireEvent.keyDown(moss, { key: "ArrowRight" });
    const dusk = within(group).getByRole("radio", { name: "Dusk" }) as HTMLElement;
    expect(dusk.getAttribute("aria-checked")).toBe("true");
    expect(document.activeElement).toBe(dusk);
    fireEvent.keyDown(dusk, { key: "ArrowLeft" });
    expect(moss.getAttribute("aria-checked")).toBe("true");
    expect(document.activeElement).toBe(moss);
    expect(loadThemeState().current).toBe("moss");

    fireEvent.click(within(group).getByRole("radio", { name: "Grapple" }));
    expect(document.documentElement.getAttribute("data-palette")).toBe("grapple");
    expect(document.documentElement.style.length).toBe(0);
  });
});

describe("stage 78: the editor", () => {
  function customizeDusk(): void {
    openAppearance();
    const group = screen.getByRole("radiogroup", { name: "Theme" });
    fireEvent.click(within(group).getByRole("radio", { name: "Dusk" }));
    fireEvent.click(screen.getByRole("button", { name: "Customize" }));
  }

  function editSavedTheme(): void {
    openAppearance();
    fireEvent.click(screen.getByRole("button", { name: "Customize" }));
  }

  it("shows every change live without storing, then saves it", async () => {
    renderSettings();
    customizeDusk();
    expect(screen.getByRole("heading", { name: "Edit theme" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Topo" })).toBeNull();
    const name = screen.getByLabelText("Theme name") as HTMLInputElement;
    expect(name.value).toBe("My Dusk");
    expect(document.documentElement.getAttribute("data-palette")).not.toBe("dusk");
    const root = document.documentElement;
    expect(root.style.getPropertyValue("--theme-dark-bg")).toBe(DUSK.dark.background);
    expect(root.style.getPropertyValue("--accent-dark-base")).toBe(DUSK.dark.accent);

    const savedThemes = prefsSnapshot()["grapple.themes.v1"];
    const accentText = screen.getByLabelText("Accent hex") as HTMLInputElement;
    expect(accentText.value).toBe(DUSK.dark.accent);
    fireEvent.change(accentText, { target: { value: "12ab34" } });
    expect(root.style.getPropertyValue("--accent-dark-base")).toBe(hex("12ab34"));
    expect(prefsSnapshot()["grapple.themes.v1"]).toBe(savedThemes);
    expect(loadThemeState().own).toEqual([]);

    const color = screen.getByLabelText("Accent") as HTMLInputElement;
    fireEvent.change(color, { target: { value: hex("abcdef") } });
    expect(root.style.getPropertyValue("--accent-dark-base")).toBe(hex("abcdef"));
    expect(accentText.value).toBe(hex("abcdef"));

    fireEvent.change(accentText, { target: { value: hex("12") } });
    expect(root.style.getPropertyValue("--accent-dark-base")).toBe(hex("abcdef"));
    fireEvent.blur(accentText);
    expect(accentText.value).toBe(hex("abcdef"));

    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByRole("heading", { name: "Appearance" })).toBeTruthy();
    const state = loadThemeState();
    expect(state.own).toHaveLength(1);
    expect(state.current).toBe(state.own[0]!.id);
    expect(state.own[0]!.name).toBe("My Dusk");
    expect(state.own[0]!.dark.accent).toBe(hex("abcdef"));
    expect(prefsSnapshot()["grapple.accent.v1"]).toBe("theme");
    expect(root.style.getPropertyValue("--accent-dark-base")).toBe(hex("abcdef"));
    expect(root.getAttribute("data-palette")).toBe(state.own[0]!.id);
    await flushPrefs();
  });

  it("Cancel restores the saved theme, accent and light or dark setting", () => {
    hydratePrefs({});
    saveThemeState({ current: "dusk", own: [] });
    saveAccent("mint");
    applyAppearance("dark");
    applyAccent("mint");
    applyTheme(DUSK, "mint");
    renderSettings();
    editSavedTheme();

    const root = document.documentElement;
    const accentText = screen.getByLabelText("Accent hex") as HTMLInputElement;
    fireEvent.change(accentText, { target: { value: "111111" } });
    expect(root.style.getPropertyValue("--accent-dark-base")).toBe(hex("111111"));
    expect(root.hasAttribute("data-accent")).toBe(false);

    const colorsFor = screen.getByRole("group", { name: "Colors for" });
    fireEvent.click(within(colorsFor).getByRole("button", { name: "Light" }));
    expect(root.getAttribute("data-theme")).toBe("light");

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("heading", { name: "Appearance" })).toBeTruthy();
    expect(root.getAttribute("data-theme")).toBe("dark");
    expect(root.getAttribute("data-accent")).toBe("mint");
    expect(root.style.getPropertyValue("--theme-dark-bg")).toBe(DUSK.dark.background);
    expect(root.style.getPropertyValue("--accent-dark-base")).toBe("");
    expect(prefsSnapshot()["grapple.accent.v1"]).toBe("mint");
    expect(loadThemeState().current).toBe("dusk");
    expect(loadThemeState().own).toEqual([]);
  });

  it("closing Settings and changing page both drop the draft and restore the saved look", async () => {
    hydratePrefs({});
    saveThemeState({ current: "dusk", own: [] });
    saveAccent("mint");
    applyAppearance("dark");
    applyAccent("mint");
    applyTheme(DUSK, "mint");
    const view = renderSettings({ open: true });
    editSavedTheme();
    const accentText = screen.getByLabelText("Accent hex") as HTMLInputElement;
    fireEvent.change(accentText, { target: { value: "222222" } });
    expect(document.documentElement.style.getPropertyValue("--accent-dark-base")).toBe(
      hex("222222"),
    );

    view.rerender(<Settings version="0.1.0" open={false} />);
    await waitFor(() =>
      expect(document.documentElement.style.getPropertyValue("--theme-dark-bg")).toBe(
        DUSK.dark.background,
      ),
    );
    expect(document.documentElement.getAttribute("data-accent")).toBe("mint");
    expect(document.documentElement.style.getPropertyValue("--accent-dark-base")).toBe("");

    view.rerender(<Settings version="0.1.0" open />);
    editSavedTheme();
    fireEvent.change(screen.getByLabelText("Accent hex"), { target: { value: "333333" } });
    fireEvent.click(screen.getByRole("button", { name: "General" }));
    expect(screen.getByRole("heading", { name: "General" })).toBeTruthy();
    expect(document.documentElement.style.getPropertyValue("--theme-dark-bg")).toBe(
      DUSK.dark.background,
    );
    expect(document.documentElement.getAttribute("data-accent")).toBe("mint");
    expect(document.documentElement.style.getPropertyValue("--accent-dark-base")).toBe("");
  });

  it("shows the worst readability warning for the mode on screen", () => {
    renderSettings();
    customizeDusk();
    fireEvent.change(screen.getByLabelText("Text hex"), {
      target: { value: DUSK.dark.panel },
    });
    const warn = document.querySelector(".rd-theme-warn") as HTMLElement;
    expect(warn.hidden).toBe(false);
    expect(warn.textContent).toBe("Text is hard to read. Contrast is 1.0; aim for 7.");
  });

  it("keeps Save disabled while the name is empty", () => {
    renderSettings();
    customizeDusk();
    const name = screen.getByLabelText("Theme name");
    const save = screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
    expect(save.disabled).toBe(false);
    fireEvent.change(name, { target: { value: "" } });
    expect(save.disabled).toBe(true);
    fireEvent.change(name, { target: { value: "   " } });
    expect(save.disabled).toBe(true);
    fireEvent.change(name, { target: { value: "New name" } });
    expect(save.disabled).toBe(false);
  });

  it("deletes a saved own theme after the existing confirm, then returns to Grapple", async () => {
    hydratePrefs({});
    const own: Theme = { ...DUSK, id: "own-mine", name: "Mine" };
    saveThemeState({ current: own.id, own: [own] });
    applySaved();
    renderSettings();
    openAppearance();
    expect(screen.getByRole("button", { name: "Edit" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(document.documentElement.getAttribute("data-palette")).toBe("own-mine");
    fireEvent.click(screen.getByRole("button", { name: "Delete theme" }));

    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("heading", { name: "Edit theme" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Delete theme" }));
    const again = await screen.findByRole("alertdialog");
    fireEvent.click(within(again).getByRole("button", { name: "Delete theme" }));
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Appearance" })).toBeTruthy(),
    );
    expect(loadThemeState()).toEqual({ current: "grapple", own: [] });
    expect(document.documentElement.getAttribute("data-palette")).toBe("grapple");
    expect(document.documentElement.style.length).toBe(0);
    expect(document.documentElement.hasAttribute("data-accent")).toBe(false);
  });

  it("does not show Delete theme for a copy of a bundled theme", () => {
    renderSettings();
    customizeDusk();
    expect(screen.queryByRole("button", { name: "Delete theme" })).toBeNull();
  });
});

describe("stage 78 fix: create_theme card, tip and Settings sync", () => {
  it("shows the tip in the picker with its exact text, and not in the editor", () => {
    renderSettings();
    openAppearance();
    expect(
      screen.getByText(
        "Or ask for one in a chat with Tools on: “Make me a theme like a foggy harbor.”",
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Customize" }));
    expect(screen.getByRole("heading", { name: "Edit theme" })).toBeTruthy();
    expect(
      screen.queryByText(
        "Or ask for one in a chat with Tools on: “Make me a theme like a foggy harbor.”",
      ),
    ).toBeNull();
  });

  it("loads a theme made in a chat when Settings opens again, and keeps it on the next pick", async () => {
    const view = render(<Settings version="0.1.0" open />);
    openAppearance();
    expect(
      within(screen.getByRole("radiogroup", { name: "Theme" })).getAllByRole("radio"),
    ).toHaveLength(4);

    view.rerender(<Settings version="0.1.0" open={false} />);
    const made: Theme = { ...MOSS, id: "own-chat", name: "Chat theme" };
    saveThemeState({ current: made.id, own: [made] });
    saveAccent("theme");
    restoreSavedLook();

    view.rerender(<Settings version="0.1.0" open />);
    openAppearance();
    const group = await screen.findByRole("radiogroup", { name: "Theme" });
    await waitFor(() =>
      expect(within(group).getByRole("radio", { name: "Chat theme" })).toBeTruthy(),
    );
    fireEvent.click(within(group).getByRole("radio", { name: "Moss" }));
    expect(loadThemeState()).toEqual({ current: "moss", own: [made] });
    await flushPrefs();
  });

  it("shows Add this theme?, both windows, the worst warning, the switch line and no Allow writes button", () => {
    const theme: Theme = {
      ...MOSS,
      id: "own-preview",
      name: "Foggy harbor",
      light: { ...MOSS.light, textFaint: hex("777777") },
    };
    const warning = themeModeWarnings(theme)[0]!;
    const { container } = renderThemeCard({
      theme,
      replace: false,
      movePlan: { kind: "new", folder: "Chats/Foggy harbor" },
    });
    const card = container.querySelector<HTMLElement>(".rd-write")!;
    expect(card.querySelector(".rd-write-title")?.textContent).toBe("Add this theme?");
    expect(card.querySelector(".rd-write-fact")?.textContent).toBe("Foggy harbor");
    const minis = [...card.querySelectorAll<HTMLElement>(".rd-theme-mini")];
    expect(minis).toHaveLength(2);
    expect(minis[0]?.style.getPropertyValue("--bg")).toBe(theme.dark.background);
    expect(minis[1]?.style.getPropertyValue("--bg")).toBe(theme.light.background);
    expect([...card.querySelectorAll("figcaption")].map((node) => node.textContent)).toEqual([
      "Dark",
      "Light",
    ]);
    expect(card.querySelector(".rd-theme-warn")?.textContent).toBe(themeWarningText(warning));
    expect(card.querySelector(".rd-write-move")?.textContent).toBe(
      "Grapple switches to it now and keeps it in Settings > Appearance.",
    );
    expect(within(card).getByRole("button", { name: "Allow" })).toBeTruthy();
    expect(within(card).getByRole("button", { name: "Deny" })).toBeTruthy();
    expect(within(card).queryByRole("button", { name: "Allow writes in this chat" })).toBeNull();
    expect(card.querySelector(".rd-diff")).toBeNull();
    expect(card.querySelector(".rd-move-card")).toBeNull();
    expect(card.textContent).not.toContain("New folder for this chat");
  });

  it("shows Replace this theme? when the name is one of the person's own themes", () => {
    const theme: Theme = { ...MOSS, id: "own-old", name: "Foggy harbor" };
    const { container } = renderThemeCard({ theme, replace: true });
    const card = container.querySelector<HTMLElement>(".rd-write")!;
    expect(card.querySelector(".rd-write-title")?.textContent).toBe("Replace this theme?");
  });

  it("shows the finished row's label, name, Saved state and Undo button", () => {
    const call: ToolCallView = {
      id: "call-theme",
      name: "create_theme",
      input: { name: "Foggy harbor" },
      result: {
        content: "status: ok\n---\nSaved and applied theme: Foggy harbor",
        isError: false,
      },
      state: "done",
    };
    const message: Message = {
      id: "m1",
      role: "assistant",
      text: "Done.",
      createdAt: "2026-12-22T10:00:00.000Z",
      rounds: [{ text: "", calls: [call] }] as Message["rounds"],
    };
    const { container } = render(
      <AssistantMessage
        message={message}
        receipt={undefined}
        streaming={false}
        onSelect={() => {}}
        onOpenSettings={() => {}}
        onUndo={() => {}}
      />,
    );
    fireEvent.click(container.querySelector<HTMLButtonElement>(".rd-steps-head")!);
    const row = container.querySelector<HTMLElement>(".rd-step")!;
    expect(row.title).toBe("Made a theme");
    expect(row.querySelector(".rd-step-verb")?.textContent).toBe("make");
    expect(row.querySelector(".rd-step-name")?.textContent).toBe("Foggy harbor");
    expect(row.querySelector(".rd-step-state")?.textContent).toContain("Saved");
    expect(within(row).getByRole("button", { name: "Undo" })).toBeTruthy();
    expect(row.querySelector("[data-icon='memory-16']")).toBeTruthy();
  });
});

describe("stage 78: import and export", () => {
  it("adds, selects and applies a good imported file", async () => {
    const file = serializeThemeFile({ ...MOSS, id: "", name: "Coral" });
    vi.mocked(themeImport).mockResolvedValue(file);
    saveAccent("mint");
    renderSettings();
    openAppearance();
    fireEvent.click(screen.getByRole("button", { name: "Import a theme" }));

    await waitFor(() => expect(loadThemeState().own).toHaveLength(1));
    const state = loadThemeState();
    expect(state.current).toBe(state.own[0]!.id);
    expect(state.own[0]!.name).toBe("Coral");
    expect(state.own[0]!.dark).toEqual(MOSS.dark);
    expect(document.documentElement.getAttribute("data-palette")).toBe(state.own[0]!.id);
    expect(document.documentElement.style.getPropertyValue("--theme-dark-bg")).toBe(
      MOSS.dark.background,
    );
    expect(document.documentElement.hasAttribute("data-accent")).toBe(false);
    expect(loadAccent()).toBe("theme");
    expect(document.querySelector(".error-text")).toBeNull();
  });

  it("shows a bad file's message in the group and changes nothing", async () => {
    vi.mocked(themeImport).mockResolvedValue("not json");
    renderSettings();
    openAppearance();
    fireEvent.click(screen.getByRole("button", { name: "Import a theme" }));
    await waitFor(() =>
      expect(document.querySelector(".error-text")?.textContent).toBe(
        "That file isn't a Grapple theme.",
      ),
    );
    expect(loadThemeState()).toEqual({ current: "grapple", own: [] });
    expect(document.documentElement.getAttribute("data-palette")).toBe("grapple");
  });

  it("changes nothing when the open dialog is cancelled", async () => {
    vi.mocked(themeImport).mockResolvedValue(null);
    renderSettings();
    openAppearance();
    fireEvent.click(screen.getByRole("button", { name: "Import a theme" }));
    await waitFor(() => expect(themeImport).toHaveBeenCalled());
    await flushPrefs();
    expect(loadThemeState()).toEqual({ current: "grapple", own: [] });
    expect(document.querySelector(".error-text")).toBeNull();
  });

  it("adds a 2 to a duplicate name", async () => {
    vi.mocked(themeImport).mockResolvedValue(serializeThemeFile({ ...MOSS, id: "", name: "Moss" }));
    renderSettings();
    openAppearance();
    fireEvent.click(screen.getByRole("button", { name: "Import a theme" }));
    await waitFor(() => expect(loadThemeState().own).toHaveLength(1));
    expect(loadThemeState().own[0]!.name).toBe("Moss 2");
  });

  it("blocks Customize and Import at 24 own themes with a message", () => {
    const own: Theme[] = Array.from({ length: THEMES_MAX }, (_, index) => ({
      ...GRAPPLE,
      id: `own-${index}`,
      name: `Theme ${index}`,
    }));
    saveThemeState({ current: "grapple", own });
    renderSettings();
    openAppearance();

    fireEvent.click(screen.getByRole("button", { name: "Customize" }));
    expect(screen.getByText("You have 24 themes. Delete one to add another.")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Appearance" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Import a theme" }));
    expect(themeImport).not.toHaveBeenCalled();
    expect(screen.getByText("You have 24 themes. Delete one to add another.")).toBeTruthy();
  });

  it("exports both bundled and own themes", async () => {
    renderSettings();
    openAppearance();
    fireEvent.click(screen.getByRole("button", { name: "Export" }));
    await waitFor(() =>
      expect(themeExport).toHaveBeenCalledWith("Grapple", serializeThemeFile(GRAPPLE)),
    );

    vi.mocked(themeImport).mockResolvedValue(
      serializeThemeFile({ ...MOSS, id: "", name: "Coral" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Import a theme" }));
    await waitFor(() => expect(loadThemeState().own).toHaveLength(1));
    const own = loadThemeState().own[0]!;
    vi.mocked(themeExport).mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Export" }));
    await waitFor(() =>
      expect(themeExport).toHaveBeenCalledWith("Coral", serializeThemeFile(own)),
    );
  });
});

const previewFiles = new Map<string, string>();
const previewEncoder = new TextEncoder();

function seedPreview(path: string, text: string): void {
  previewFiles.set(path, text);
}

function previewTree(path: string, libraryRev = 0) {
  const context = {
    libraryRev,
    projectDir: "Project",
    dir: "Project/chat",
    ops: { bumpLibrary: vi.fn() },
  } as unknown as WorkspaceContextValue;
  return (
    <WorkspaceContext.Provider value={context}>
      <FilePane path={path} active onClose={() => {}} />
    </WorkspaceContext.Provider>
  );
}

function previewFrame(): HTMLIFrameElement | null {
  return document.querySelector<HTMLIFrameElement>(".rd-doc-html-frame");
}

describe("stage 78 fix 2: linked style sheets in the HTML preview", () => {
  beforeEach(() => {
    previewFiles.clear();
    vi.mocked(libraryRead).mockImplementation(async (filePath) => {
      const text = previewFiles.get(filePath);
      if (text === undefined) throw { kind: "internal", message: "No such file." };
      return text;
    });
    vi.mocked(libraryReadBytes).mockRejectedValue(new Error("unused"));
    vi.mocked(librarySize).mockImplementation(async (filePath) => {
      const text = previewFiles.get(filePath);
      if (text === undefined) throw { kind: "internal", message: "No such file." };
      return previewEncoder.encode(text).length;
    });
    vi.mocked(libraryWrite).mockImplementation(async (filePath, contents) => {
      previewFiles.set(filePath, contents);
    });
    vi.mocked(memoryRead).mockResolvedValue("");
    vi.mocked(memoryWrite).mockResolvedValue(undefined);
    vi.mocked(linkRead).mockResolvedValue("");
    vi.mocked(linkReadBytes).mockResolvedValue(new ArrayBuffer(0));
    vi.mocked(linkSize).mockResolvedValue(0);
  });

  it("inlines a linked stylesheet beside the page and leaves Source and the file unchanged", async () => {
    const html = `<!doctype html><link rel="stylesheet" href="stealth-theme.css"><h1>Harbor</h1>`;
    const css = "body { color: red; }";
    seedPreview("Project/index.html", html);
    seedPreview("Project/stealth-theme.css", css);
    render(previewTree("Project/index.html"));

    await waitFor(() =>
      expect(previewFrame()?.getAttribute("srcdoc")).toBe(
        HTML_PREVIEW_PREFIX + `<!doctype html><style>${css}</style><h1>Harbor</h1>`,
      ),
    );
    const frame = previewFrame()!;
    expect(frame.getAttribute("sandbox")).toBe("allow-popups");
    expect(vi.mocked(libraryWrite)).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Source" }));
    await waitFor(() => expect(document.querySelector(".rd-doc-cm .cm-editor")).toBeTruthy());
    const dom = document.querySelector<HTMLElement>(".rd-doc-cm .cm-editor");
    const editor = dom ? EditorView.findFromDOM(dom) : null;
    expect(editor?.state.doc.toString()).toBe(html);
  });

  it("skips a missing or oversized stylesheet and still shows the rest of the page", async () => {
    const html = `<link rel="stylesheet" href="good.css"><link rel="stylesheet" href="missing.css"><link rel="stylesheet" href="big.css"><p>Still here</p>`;
    const css = "p { color: green; }";
    seedPreview("Project/page.html", html);
    seedPreview("Project/good.css", css);
    seedPreview("Project/big.css", "x".repeat(HTML_PREVIEW_SHEET_MAX_BYTES + 1));
    render(previewTree("Project/page.html"));

    await waitFor(() =>
      expect(previewFrame()?.getAttribute("srcdoc")).toBe(
        HTML_PREVIEW_PREFIX +
          `<style>${css}</style><link rel="stylesheet" href="missing.css"><link rel="stylesheet" href="big.css"><p>Still here</p>`,
      ),
    );
  });

  it("reads a stylesheet again when it is edited and libraryRev changes", async () => {
    const html = `<link rel="stylesheet" href="style.css"><p>Page</p>`;
    seedPreview("Project/page.html", html);
    seedPreview("Project/style.css", "p { color: red; }");
    const view = render(previewTree("Project/page.html", 0));
    await waitFor(() =>
      expect(previewFrame()?.getAttribute("srcdoc")).toContain("p { color: red; }"),
    );

    seedPreview("Project/style.css", "p { color: blue; }");
    view.rerender(previewTree("Project/page.html", 1));
    await waitFor(() =>
      expect(previewFrame()?.getAttribute("srcdoc")).toContain("p { color: blue; }"),
    );
  });

  it("never lets an older stylesheet read replace a newer one", async () => {
    const html = `<link rel="stylesheet" href="style.css"><p>Page</p>`;
    seedPreview("Project/page.html", html);
    let resolveFirst: ((text: string) => void) | null = null;
    let sheetCalls = 0;
    vi.mocked(libraryRead).mockImplementation((filePath) => {
      if (filePath === "Project/page.html") return Promise.resolve(html);
      sheetCalls += 1;
      if (sheetCalls === 1) {
        return new Promise<string>((resolve) => {
          resolveFirst = resolve;
        });
      }
      return Promise.resolve("p { color: blue; }");
    });
    const view = render(previewTree("Project/page.html", 0));
    await waitFor(() => expect(sheetCalls).toBe(1));

    view.rerender(previewTree("Project/page.html", 1));
    await waitFor(() =>
      expect(previewFrame()?.getAttribute("srcdoc")).toContain("p { color: blue; }"),
    );
    if (resolveFirst === null) throw new Error("No pending stylesheet read");
    await act(async () => {
      resolveFirst!("p { color: red; }");
      await Promise.resolve();
    });
    expect(previewFrame()?.getAttribute("srcdoc")).toContain("p { color: blue; }");
    expect(previewFrame()?.getAttribute("srcdoc")).not.toContain("p { color: red; }");
  });

  it("gives the same srcdoc as today when a page has no links", async () => {
    const text = "<h1>Plain page</h1>";
    seedPreview("Project/plain.html", text);
    render(previewTree("Project/plain.html"));
    await waitFor(() =>
      expect(previewFrame()?.getAttribute("srcdoc")).toBe(HTML_PREVIEW_PREFIX + text),
    );
    expect(previewFrame()?.getAttribute("sandbox")).toBe("allow-popups");
    expect(vi.mocked(libraryRead)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(libraryRead)).toHaveBeenCalledWith("Project/plain.html");
  });

  it("reads at most 20 linked stylesheets per page", async () => {
    const links = Array.from(
      { length: 21 },
      (_, index) => `<link rel="stylesheet" href="s${index}.css">`,
    ).join("");
    seedPreview("Project/many.html", `${links}<p>Many</p>`);
    for (let index = 0; index < 21; index += 1) {
      seedPreview(`Project/s${index}.css`, `s${index}{}`);
    }
    render(previewTree("Project/many.html"));
    await waitFor(() => expect(previewFrame()?.getAttribute("srcdoc")).toContain("s19{}"));
    expect(previewFrame()?.getAttribute("srcdoc")).not.toContain("s20{}");
    expect(previewFrame()?.getAttribute("srcdoc")).toContain(
      `<link rel="stylesheet" href="s20.css">`,
    );
    expect(vi.mocked(libraryRead)).not.toHaveBeenCalledWith("Project/s20.css");
  });

  it("reads linked stylesheets through linkRead inside the linked folder", async () => {
    const html = `<link rel="stylesheet" href="theme.css"><p>Linked</p>`;
    const css = "p { color: purple; }";
    const size = previewEncoder.encode(html).length;
    vi.mocked(linkSize).mockResolvedValue(size);
    vi.mocked(linkRead).mockImplementation(async (_project, filePath) => {
      if (filePath === "@Docs/page.html") return html;
      if (filePath === "@Docs/theme.css") return css;
      throw new Error("missing");
    });
    render(previewTree("@Docs/page.html"));
    await waitFor(() =>
      expect(previewFrame()?.getAttribute("srcdoc")).toBe(
        HTML_PREVIEW_PREFIX + `<style>${css}</style><p>Linked</p>`,
      ),
    );
    expect(vi.mocked(linkRead)).toHaveBeenCalledWith("Project", "@Docs/theme.css");
  });
});
