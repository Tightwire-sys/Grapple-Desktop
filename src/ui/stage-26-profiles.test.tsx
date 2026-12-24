// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import App from "./App";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import { firstProfile, parseProfiles, serializeProfiles } from "../core/profiles";
import type { ProfilesFile } from "../core/profiles";
import { parseSettingsFile, serializeSettingsFile } from "../core/settings-file";
import { serializeTabs } from "../core/tabs";
import { getAppInfo } from "../ipc/app";
import { deleteKey, keyStatus } from "../ipc/keys";
import { cancelSend } from "../ipc/send";
import {
  libraryCreateFolder,
  libraryDesktopRead,
  libraryDesktopWrite,
  libraryLayoutRead,
  libraryLayoutWrite,
  libraryList,
  libraryRead,
  libraryRename,
  libraryRoot,
  libraryTrash,
  libraryTrashDelete,
  libraryTrashEmpty,
  libraryTrashList,
  libraryTrashPurge,
  libraryTrashRestore,
  libraryUntrash,
  libraryWrite,
  profilePickFolder,
  profilesRead,
  profilesWrite,
  settingsRead,
  settingsWrite,
} from "../ipc/library";
import { clearChatFactsCache } from "./files/chat-facts";
import { MemoryLibrary } from "./test-utils/memory-library";
import { streamingAnthropicSend } from "./test-utils/fake-anthropic";
import { pressInComposer, typeInComposer } from "./test-utils/composer";

vi.mock("../ipc/app", () => ({ getAppInfo: vi.fn() }));
vi.mock("../ipc/keys", () => ({ keyStatus: vi.fn(), saveKey: vi.fn(), deleteKey: vi.fn() }));
vi.mock("../ipc/send", () => ({ send: vi.fn(), cancelSend: vi.fn() }));
vi.mock("../ipc/library", () => ({
  libraryRoot: vi.fn(),
  libraryList: vi.fn(),
  libraryRead: vi.fn(),
  libraryWrite: vi.fn(),
  libraryReadBytes: vi.fn(),
  libraryCreateFolder: vi.fn(),
  libraryRename: vi.fn(),
  libraryTrash: vi.fn(),
  libraryUntrash: vi.fn(),
  libraryTrashList: vi.fn(),
  libraryTrashRestore: vi.fn(),
  libraryTrashDelete: vi.fn(),
  libraryTrashEmpty: vi.fn(),
  libraryTrashPurge: vi.fn(),
  libraryLayoutRead: vi.fn(),
  libraryLayoutWrite: vi.fn(),
  libraryDesktopRead: vi.fn(),
  libraryDesktopWrite: vi.fn(),
  profilesRead: vi.fn(),
  profilesWrite: vi.fn(),
  profilePickFolder: vi.fn(),
  settingsRead: vi.fn(),
  settingsWrite: vi.fn(),
}));

const NOW = "2026-12-01T10:00:00.000Z";
const DEFAULT_ROOT = "/Users/test/Documents/Grapple";
const WORK_ROOT = "/Users/test/Documents/Grapple-Work";

let profilesText = "";
let settingsByRoot = new Map<string, string>();
let roots = new Map<string, MemoryLibrary>();
let callOrder: string[] = [];

function activeRoot(): string {
  const parsed = parseProfiles(profilesText);
  if (!parsed) return DEFAULT_ROOT;
  return parsed.profiles.find((profile) => profile.id === parsed.active)?.root ?? DEFAULT_ROOT;
}

function memAt(root: string): MemoryLibrary {
  let mem = roots.get(root);
  if (!mem) {
    mem = new MemoryLibrary();
    roots.set(root, mem);
  }
  return mem;
}

function activeMem(): MemoryLibrary {
  return memAt(activeRoot());
}

function seedProfiles(): ProfilesFile {
  const personal = firstProfile("/Users/test/Documents/Grapple", "p1");
  const file: ProfilesFile = {
    ...personal,
    active: "p1",
    profiles: [
      ...personal.profiles,
      {
        id: "p2",
        name: "Work",
        avatar: "grapple_hypervolt",
        root: WORK_ROOT,
      },
    ],
  };
  profilesText = serializeProfiles(file);
  return file;
}

function settingsText(values: Record<string, string>): string {
  return serializeSettingsFile({ version: 1, values });
}

function gatedSleep() {
  let pending: Array<() => void> = [];
  let open = false;
  return {
    sleep: (): Promise<void> => {
      if (open) return Promise.resolve();
      return new Promise<void>((resolve) => pending.push(resolve));
    },
    auto(): void {
      open = true;
      const waiting = pending;
      pending = [];
      for (const resolve of waiting) resolve();
    },
  };
}

function makeDeps(overrides: Partial<ReplyDeps> = {}): ReplyDeps {
  let next = 0;
  const sleep = overrides.sleep ?? (async () => {});
  return {
    now: () => NOW,
    sleep,
    newId: () => `id-${++next}`,
    send: streamingAnthropicSend({ sleep }).send,
    ...overrides,
  };
}

function renderApp(deps: ReplyDeps = makeDeps()) {
  return render(
    <ReplyDepsProvider deps={deps}>
      <App />
    </ReplyDepsProvider>,
  );
}

function profileButton(name = "Personal"): HTMLElement {
  return screen.getByRole("button", { name: `Profile: ${name}` });
}

function openProfileMenu(name = "Personal"): void {
  fireEvent.click(profileButton(name));
}

beforeEach(() => {
  window.localStorage.clear();
  clearChatFactsCache();
  profilesText = "";
  settingsByRoot = new Map();
  roots = new Map();
  callOrder = [];

  vi.mocked(getAppInfo).mockResolvedValue({ name: "Grapple", version: "0.1.0" });
  vi.mocked(keyStatus).mockResolvedValue(false);
  vi.mocked(deleteKey).mockResolvedValue(undefined);
  vi.mocked(cancelSend).mockResolvedValue(undefined);
  vi.mocked(libraryRoot).mockImplementation(async () => activeRoot());
  vi.mocked(libraryList).mockImplementation(async (dir) => activeMem().listEntries(dir));
  vi.mocked(libraryRead).mockImplementation(async (path) => activeMem().read(path));
  vi.mocked(libraryWrite).mockImplementation(async (path, contents) => activeMem().write(path, contents));
  vi.mocked(libraryCreateFolder).mockImplementation(async (path) => activeMem().createFolder(path));
  vi.mocked(libraryRename).mockImplementation(async (from, to) => activeMem().rename(from, to));
  vi.mocked(libraryTrash).mockImplementation(async (path) => activeMem().trash(path));
  vi.mocked(libraryUntrash).mockImplementation(async (name, to) => activeMem().untrash(name, to));
  vi.mocked(libraryTrashList).mockImplementation(async () => activeMem().trashList());
  vi.mocked(libraryTrashRestore).mockImplementation(async (name) => activeMem().restoreTrash(name));
  vi.mocked(libraryTrashDelete).mockImplementation(async (name) => activeMem().deleteTrash(name));
  vi.mocked(libraryTrashEmpty).mockImplementation(async () => activeMem().emptyTrash());
  vi.mocked(libraryTrashPurge).mockResolvedValue(0);
  vi.mocked(libraryLayoutRead).mockImplementation(async () => activeMem().layoutText);
  vi.mocked(libraryLayoutWrite).mockImplementation(async (contents) => {
    activeMem().layoutText = contents;
  });
  vi.mocked(libraryDesktopRead).mockImplementation(async () => activeMem().desktopRead());
  vi.mocked(libraryDesktopWrite).mockImplementation(async (contents) => activeMem().desktopWrite(contents));
  vi.mocked(profilesRead).mockImplementation(async () => profilesText);
  vi.mocked(profilesWrite).mockImplementation(async (contents) => {
    callOrder.push("profilesWrite");
    profilesText = contents;
  });
  vi.mocked(settingsRead).mockImplementation(async () => settingsByRoot.get(activeRoot()) ?? "");
  vi.mocked(settingsWrite).mockImplementation(async (contents) => {
    callOrder.push("settingsWrite");
    settingsByRoot.set(activeRoot(), contents);
  });
  vi.mocked(profilePickFolder).mockResolvedValue(null);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("stage 26: first run", () => {
  it("creates Personal, copies localStorage into its settings, and removes the old keys", async () => {
    const tabs = JSON.stringify({
      version: 1,
      active: 0,
      tabs: [{ kind: "new" }],
    });
    window.localStorage.setItem("grapple.appearance", "light");
    window.localStorage.setItem("grapple.wallpaper", "topo");
    window.localStorage.setItem("grapple.tabs.v1", tabs);
    window.localStorage.setItem("grapple.panes.v1", '{"left":260,"right":300,"open":true}');
    window.localStorage.setItem("grapple.home.split.v1", "40");
    window.localStorage.setItem(
      "grapple.lastModel.v1",
      JSON.stringify({ provider: "demo", id: "grapple-demo" }),
    );
    renderApp();

    await waitFor(() => {
      expect(profilesText).not.toBe("");
      expect(settingsByRoot.get(DEFAULT_ROOT)).toBeTruthy();
    });
    const file = parseProfiles(profilesText);
    expect(file?.active).toBe(file?.profiles[0]?.id);
    expect(file?.profiles[0]).toMatchObject({
      name: "Personal",
      avatar: "grapple_hookling",
      root: DEFAULT_ROOT,
    });
    const values = parseSettingsFile(settingsByRoot.get(DEFAULT_ROOT) ?? "").values;
    expect(values["grapple.appearance"]).toBe("light");
    expect(values["grapple.wallpaper"]).toBe("topo");
    expect(values["grapple.tabs.v1"]).toBe(tabs);
    expect(values["grapple.panes.v1"]).toBe('{"left":260,"right":300,"open":true}');
    expect(values["grapple.home.split.v1"]).toBe("40");
    expect(values["grapple.lastModel.v1"]).toContain("grapple-demo");

    for (const key of [
      "grapple.appearance",
      "grapple.wallpaper",
      "grapple.tabs.v1",
      "grapple.panes.v1",
      "grapple.home.split.v1",
      "grapple.lastModel.v1",
    ]) {
      expect(window.localStorage.getItem(key), key).toBeNull();
    }
    await waitFor(() => expect(document.documentElement.getAttribute("data-theme")).toBe("light"));
  });
});

describe("stage 26: the profile menu", () => {
  it("draws the profile button as a bare avatar with no border or background at rest", () => {
    const css = readFileSync(`${process.cwd()}/src/ui/styles/readout.css`, "utf8");
    const buttonRule = /\.rd-acct\s*\{([\s\S]*?)\}/.exec(css)?.[1] ?? "";
    expect(buttonRule).toContain("background: var(--surface)");
    expect(buttonRule).toContain("border: 0");
    expect(buttonRule).toContain("border-radius: 50%");
    expect(buttonRule).toContain("width: 32px");
    expect(buttonRule).toContain("height: 32px");
    const avatarRule = /\.rd-avatar\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(avatarRule).toContain("width: 24px");
    expect(avatarRule).toContain("height: 24px");
    expect(avatarRule).not.toContain("background:");
    expect(avatarRule).not.toContain("border:");
    renderApp();
    const button = profileButton("Personal");
    expect(button.classList.contains("rd-acct")).toBe(true);
    expect(button.getAttribute("style")).toBeNull();
  });

  it("lists profiles with a check on the active one, and Settings opens the sheet with focus back on the avatar", async () => {
    seedProfiles();
    settingsByRoot.set(DEFAULT_ROOT, settingsText({ "grapple.appearance": "light" }));
    renderApp();
    await waitFor(() => expect(document.documentElement.getAttribute("data-theme")).toBe("light"));

    const avatar = profileButton("Personal");
    expect(avatar.getAttribute("aria-haspopup")).toBe("menu");
    expect(avatar.getAttribute("title")).toBe("Personal");
    expect(avatar.querySelector("svg[data-avatar]")).toBeTruthy();
    fireEvent.click(avatar);
    const menu = await screen.findByRole("menu", { name: "Profile menu" });
    const items = within(menu).getAllByRole("menuitemradio");
    expect(items.map((item) => item.querySelector(".rd-prof-name")?.textContent)).toEqual([
      "Personal",
      "Work",
    ]);
    expect(items[0]?.getAttribute("aria-checked")).toBe("true");
    expect(items[1]?.getAttribute("aria-checked")).toBe("false");
    expect(items[0]?.querySelector(".rd-prof-check")?.textContent).toBe("✓");
    expect(items[1]?.querySelector(".rd-prof-check")?.textContent).toBe("");
    expect(items[0]?.querySelector(".rd-prof-root")?.textContent).toBe("~/Documents/Grapple");
    expect(within(menu).getByRole("menuitem", { name: "New profile…" })).toBeTruthy();
    expect(within(menu).getByRole("menuitem", { name: "Edit profile…" })).toBeTruthy();

    fireEvent.click(within(menu).getByRole("menuitem", { name: "Settings" }));
    expect(await screen.findByRole("dialog", { name: "Settings" })).toBeTruthy();
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull());
    expect(document.activeElement).toBe(avatar);
  });
});

describe("stage 26: the New and Edit profile sheet", () => {
  it("validates the name, picks a folder, defaults to Hooky, and moves through avatars with arrows", async () => {
    seedProfiles();
    settingsByRoot.set(DEFAULT_ROOT, settingsText({ "grapple.appearance": "light" }));
    vi.mocked(profilePickFolder).mockResolvedValue("/Users/test/Documents/Chosen");
    renderApp();
    await waitFor(() => expect(document.documentElement.getAttribute("data-theme")).toBe("light"));

    openProfileMenu("Personal");
    fireEvent.click(await screen.findByRole("menuitem", { name: "New profile…" }));
    const dialog = await screen.findByRole("dialog", { name: "New profile" });
    const create = within(dialog).getByRole("button", { name: "Create profile" }) as HTMLButtonElement;
    expect(create.disabled).toBe(true);

    const nameInput = within(dialog).getByLabelText("Profile name") as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: "   " } });
    expect(create.disabled).toBe(true);
    fireEvent.change(nameInput, { target: { value: "Personal" } });
    expect(create.disabled).toBe(true);
    fireEvent.change(nameInput, { target: { value: "x".repeat(41) } });
    expect(create.disabled).toBe(true);
    fireEvent.change(nameInput, { target: { value: "Studio" } });
    expect(create.disabled).toBe(false);
    expect(dialog.querySelector(".rd-folder-path")?.textContent).toBe(
      "~/Documents/Grapple-Studio",
    );

    fireEvent.click(within(dialog).getByRole("button", { name: "Choose…" }));
    await waitFor(() =>
      expect(vi.mocked(profilePickFolder)).toHaveBeenCalledWith(
        "/Users/test/Documents/Grapple-Studio",
      ),
    );
    await waitFor(() =>
      expect(dialog.querySelector(".rd-folder-path")?.textContent).toBe("~/Documents/Chosen"),
    );

    const hooky = within(dialog).getByRole("button", { name: "Hooky" });
    expect(hooky.getAttribute("aria-pressed")).toBe("true");
    expect(dialog.querySelectorAll(".rd-avatar-pick")).toHaveLength(40);
    expect(dialog.querySelectorAll(".rd-sec")).toHaveLength(0);
    Promise.resolve(hooky.focus());
    hooky.focus();
    fireEvent.keyDown(hooky, { key: "ArrowRight" });
    expect(document.activeElement).toBe(
      within(dialog).getByRole("button", { name: "Volty" }),
    );

    fireEvent.click(within(dialog).getByRole("button", { name: "Create profile" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "New profile" })).toBeNull());
    const saved = parseProfiles(profilesText);
    expect(saved?.profiles).toHaveLength(3);
    const work = saved?.profiles.find((profile) => profile.name === "Studio");
    expect(work).toMatchObject({
      avatar: "grapple_hookling",
      root: "/Users/test/Documents/Chosen",
    });
    expect(saved?.active).toBe("p1");
    await waitFor(() =>
      expect(memAt("/Users/test/Documents/Chosen").has("Chats")).toBe(true),
    );
    expect(memAt("/Users/test/Documents/Chosen").desktopText).not.toBe("");
  });

  it("edits another profile's name and avatar and saves them", async () => {
    seedProfiles();
    settingsByRoot.set(DEFAULT_ROOT, settingsText({ "grapple.appearance": "light" }));
    renderApp();
    await waitFor(() => expect(document.documentElement.getAttribute("data-theme")).toBe("light"));
    openProfileMenu("Personal");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Edit profile…" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit profile" });
    const chips = [...dialog.querySelectorAll<HTMLButtonElement>(".rd-prof-chip")];
    expect(chips.map((chip) => chip.textContent)).toEqual(["Personal", "Work"]);
    expect(chips.map((chip) => chip.querySelector("svg[data-avatar]")?.getAttribute("data-avatar"))).toEqual([
      "grapple_hookling",
      "grapple_hypervolt",
    ]);
    expect(dialog.querySelector(".t-seg")).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Work" }));
    await waitFor(() =>
      expect((within(dialog).getByLabelText("Profile name") as HTMLInputElement).value).toBe("Work"),
    );
    fireEvent.change(within(dialog).getByLabelText("Profile name"), {
      target: { value: "Studio" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Volty" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Edit profile" })).toBeNull());
    const saved = parseProfiles(profilesText);
    expect(saved?.profiles.find((profile) => profile.id === "p2")).toMatchObject({
      name: "Studio",
      avatar: "grapple_hypervolt",
    });
  });

  it("asks before deleting a non-active profile and never deletes its folder", async () => {
    seedProfiles();
    settingsByRoot.set(DEFAULT_ROOT, settingsText({ "grapple.appearance": "light" }));
    memAt(WORK_ROOT).seedFolder("Keep me");
    renderApp();
    await waitFor(() => expect(document.documentElement.getAttribute("data-theme")).toBe("light"));
    // Let the async profile load commit its shell before opening the menu.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    openProfileMenu("Personal");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Edit profile…" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit profile" });
    expect(within(dialog).queryByRole("button", { name: "Delete profile" })).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Work" }));
    await waitFor(() =>
      expect((within(dialog).getByLabelText("Profile name") as HTMLInputElement).value).toBe("Work"),
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete profile" }));
    const confirm = await screen.findByRole("alertdialog");
    expect(confirm.textContent).toContain(
      'Remove "Work" from Grapple? Its folder and chats stay on disk.',
    );
    expect(confirm.textContent).not.toContain("This can't be undone.");
    fireEvent.click(within(confirm).getByRole("button", { name: "Delete profile" }));
    await waitFor(() =>
      expect(parseProfiles(profilesText)?.profiles.map((profile) => profile.name)).toEqual([
        "Personal",
      ]),
    );
    expect(memAt(WORK_ROOT).has("Keep me")).toBe(true);
    expect(memAt(WORK_ROOT).trashCalls).toEqual([]);
    expect(vi.mocked(libraryTrashDelete)).not.toHaveBeenCalled();
    expect(vi.mocked(libraryTrashEmpty)).not.toHaveBeenCalled();
    expect(vi.mocked(libraryTrash)).not.toHaveBeenCalled();
  });
});

describe("stage 26: switching profiles", () => {
  it("saves the first profile's settings, then restores the second's tabs, appearance, last model and root", async () => {
    seedProfiles();
    vi.mocked(keyStatus).mockImplementation(async (provider: string) => provider === "anthropic");
    const desktop = JSON.stringify({ version: 1, pins: [], boxes: [] });
    memAt(DEFAULT_ROOT).desktopText = desktop;
    memAt(DEFAULT_ROOT).seedFolder("Chats");
    memAt(DEFAULT_ROOT).seedChat("Personal Note.grapple.json", "Personal Note");
    memAt(DEFAULT_ROOT).seedFolder("PersonalFolder");
    memAt(WORK_ROOT).desktopText = desktop;
    memAt(WORK_ROOT).seedFolder("Chats");
    memAt(WORK_ROOT).seedChat("Work Note.grapple.json", "Work Note");
    memAt(WORK_ROOT).seedFolder("WorkFolder");
    settingsByRoot.set(
      DEFAULT_ROOT,
      settingsText({ "grapple.appearance": "light", "grapple.panes.v1": JSON.stringify({ left: 260, right: 300, open: true }) }),
    );
    settingsByRoot.set(
      WORK_ROOT,
      settingsText({
        "grapple.appearance": "system",
        "grapple.tabs.v1": serializeTabs({
          tabs: [
            {
              kind: "chat",
              id: "w1",
              path: "Work Note.grapple.json",
              dir: "",
              title: "Work Note",
            },
          ],
          activeId: "w1",
        }),
        "grapple.panes.v1": JSON.stringify({ left: 260, right: 300, open: false }),
        "grapple.home.split.v1": "35",
        "grapple.lastModel.v1": JSON.stringify({
          provider: "anthropic",
          id: "claude-opus-5-5",
        }),
      }),
    );
    renderApp();
    await waitFor(() => expect(document.documentElement.getAttribute("data-theme")).toBe("light"));

    // Change Personal's appearance and switch right away: the flush must land in Personal's root.
    openProfileMenu("Personal");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Settings" }));
    await screen.findByRole("dialog", { name: "Settings" });
    fireEvent.click(screen.getByRole("button", { name: "Dark" }));

    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull());

    openProfileMenu("Personal");
    fireEvent.click(
      within(await screen.findByRole("menu", { name: "Profile menu" })).getByRole("menuitemradio", {
        name: /Work/,
      }),
    );

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Profile: Work" })).toBeTruthy(),
    );

    await waitFor(() =>
      expect(
        parseSettingsFile(settingsByRoot.get(DEFAULT_ROOT) ?? "").values["grapple.appearance"],
      ).toBe("dark"),
    );
    expect(callOrder.indexOf("settingsWrite")).toBeLessThan(
      callOrder.lastIndexOf("profilesWrite"),
    );
    await waitFor(() =>
      expect(document.documentElement.hasAttribute("data-theme")).toBe(false),
    );
    expect(
      screen
        .getAllByRole("tab")
        .some(
          (tab) => tab.getAttribute("aria-label") === "Work Note" && tab.getAttribute("aria-selected") === "true",
        ),
    ).toBe(true);
    await waitFor(() =>
      expect(
        within(screen.getByLabelText("Right pane")).getByRole("button", { name: "Show receipt" }),
      ).toBeTruthy(),
    );

    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    const page = await screen.findByTestId("new-tab-page");
    await waitFor(() =>
      expect(within(page).getByRole("button", { name: /Claude Opus 5\.5/ })).toBeTruthy(),
    );

    // The library commands now point at the Work root.
    fireEvent.click(screen.getByRole("tab", { name: "Home" }));
    const home = await screen.findByTestId("home-view");
    await waitFor(() =>
      expect(
        [...home.querySelectorAll(".rd-frow-name > span:last-child")].some(
          (node) => node.textContent === "WorkFolder/",
        ),
      ).toBe(true),
    );
    expect(
      [...home.querySelectorAll(".rd-frow-name > span:last-child")].some(
        (node) => node.textContent === "PersonalFolder/",
      ),
    ).toBe(false);
    expect(activeRoot()).toBe(WORK_ROOT);
    expect(
      (home.querySelector(".rd-split") as HTMLElement).style.getPropertyValue("--rd-split"),
    ).toBe("35%");

    // And back to Personal restores its dark appearance.
    openProfileMenu("Work");
    fireEvent.click(
      within(await screen.findByRole("menu", { name: "Profile menu" })).getByRole("menuitemradio", {
        name: /Personal/,
      }),
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Profile: Personal" })).toBeTruthy(),
    );
    await waitFor(() => expect(document.documentElement.getAttribute("data-theme")).toBe("dark"));
    expect(activeRoot()).toBe(DEFAULT_ROOT);
  });

  it("shows Stop and switch while a reply streams, asks first, stops it and switches", async () => {
    seedProfiles();
    vi.mocked(keyStatus).mockResolvedValue(true);
    const desktop = JSON.stringify({ version: 1, pins: [], boxes: [] });
    memAt(DEFAULT_ROOT).desktopText = desktop;
    memAt(WORK_ROOT).desktopText = desktop;
    memAt(DEFAULT_ROOT).seedFolder("Chats");
    memAt(WORK_ROOT).seedFolder("Chats");
    settingsByRoot.set(
      DEFAULT_ROOT,
      settingsText({
        "grapple.appearance": "light",
        "grapple.lastModel.v1": JSON.stringify({ provider: "anthropic", id: "claude-opus-5-5" }),
      }),
    );
    settingsByRoot.set(WORK_ROOT, settingsText({}));
    const gate = gatedSleep();
    renderApp(makeDeps({ sleep: gate.sleep }));
    await waitFor(() => expect(document.documentElement.getAttribute("data-theme")).toBe("light"));

    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    await waitFor(() => {
      const panel = document.querySelector(".tab-panel:not([hidden])");
      expect(panel?.querySelector(".t-composer-input")).toBeTruthy();
    });
    typeInComposer("Long reply");
    await act(async () => {
      pressInComposer("Enter");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(screen.getByText("Grappling Claude Opus 5.5…")).toBeTruthy());

    openProfileMenu("Personal");
    const menu = await screen.findByRole("menu", { name: "Profile menu" });
    expect(within(menu).getByRole("menuitem", { name: "Stop and switch" })).toBeTruthy();
    fireEvent.click(within(menu).getByRole("menuitemradio", { name: /Work/ }));
    const confirm = await screen.findByRole("alertdialog");
    expect(confirm.textContent).toContain(
      'A reply is still running in "Long reply". Stop it and switch?',
    );
    expect(confirm.textContent).not.toContain("This can't be undone.");

    await act(async () => {
      fireEvent.click(within(confirm).getByRole("button", { name: "Stop and switch" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Profile: Work" })).toBeTruthy(),
    );
    expect(parseProfiles(profilesText)?.active).toBe("p2");
    expect(activeRoot()).toBe(WORK_ROOT);

    const personal = memAt(DEFAULT_ROOT);
    const savedPath = [...personal.nodes.keys()].find((path) =>
      path.endsWith(".grapple.json"),
    );
    expect(savedPath).toBeTruthy();
    const savedText = personal.read(savedPath ?? "");
    expect(savedText).toContain('"kind": "cancelled"');
    gate.auto();
  });
});
