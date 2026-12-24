// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import Home from "./home/Home";
import {
  libraryDesktopRead,
  libraryLayoutRead,
  libraryList,
  libraryRead,
  libraryRoot,
  libraryTrashList,
} from "../ipc/library";
import type { Entry } from "../ipc/library";

vi.mock("../ipc/library", () => ({
  libraryRoot: vi.fn(),
  libraryList: vi.fn(),
  libraryRead: vi.fn(),
  librarySize: vi.fn(),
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

const ENTRIES: Entry[] = [
  { name: "about.md", kind: "about", modified: 1 },
  { name: "hero.png", kind: "other", modified: 2 },
  { name: "Plan.grapple.json", kind: "chat", modified: 3 },
  { name: "term-sheet.pdf", kind: "other", modified: 4 },
];
const PINS = ["term-sheet.pdf", "hero.png", "Plan.grapple.json", "about.md"].map(
  (path, index) => ({ path, x: index * 112, y: 0 }),
);

function renderHome() {
  return render(
    <Home
      active
      opener={{ openChat: vi.fn(), openFile: vi.fn(), newChat: vi.fn() }}
      reveal={null}
      showTrashToken={0}
      startNaming={0}
      trashPurgeFailed={false}
      wallpaper="dot"
      onWallpaperChange={vi.fn()}
      libraryRev={0}
      ops={{
        bumpLibrary: vi.fn(),
        renameTabs: vi.fn(),
        closeTabsForTrash: () => ({ closedTabIds: [], refused: null }),
        waitForWrites: async () => {},
      }}
      migrationNotice={false}
      onDismissMigrationNotice={vi.fn()}
    />,
  );
}

beforeEach(() => {
  vi.mocked(libraryRoot).mockResolvedValue("/Users/test/Documents/Grapple");
  vi.mocked(libraryList).mockResolvedValue(ENTRIES);
  vi.mocked(libraryRead).mockResolvedValue("");
  vi.mocked(libraryLayoutRead).mockResolvedValue("");
  vi.mocked(libraryDesktopRead).mockResolvedValue(
    JSON.stringify({
      version: 1,
      pins: PINS,
      boxes: [],
      viewport: { x: 0, y: 0, zoom: 1 },
    }),
  );
  vi.mocked(libraryTrashList).mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("stage 53: pinned file kinds on Home", () => {
  it("shows kind 32px icons for files and keeps chat and about.md sprites", async () => {
    renderHome();
    const pdfTile = await screen.findByRole("button", { name: "term-sheet.pdf" });
    const imageTile = await screen.findByRole("button", { name: "hero.png" });
    const chatTile = await screen.findByRole("button", { name: "Plan" });
    const aboutTile = await screen.findByRole("button", { name: "about.md" });

    const pdfIcon = pdfTile.querySelector('svg[data-sprite="desk-file-pdf-32"]');
    expect(pdfIcon).toBeTruthy();
    expect(pdfIcon?.getAttribute("data-icon")).toBe("desk-file-pdf-32");
    expect(pdfIcon?.getAttribute("width")).toBe("64");
    expect(pdfIcon?.getAttribute("height")).toBe("64");
    expect(pdfIcon?.getAttribute("shape-rendering")).toBe("crispEdges");
    expect(pdfIcon?.getAttribute("aria-hidden")).toBe("true");
    expect(imageTile.querySelector('svg[data-sprite="desk-file-image-32"]')).toBeTruthy();
    expect(chatTile.querySelector('svg[data-sprite="deskChatFile"]')).toBeTruthy();
    expect(aboutTile.querySelector('svg[data-sprite="deskAboutMd"]')).toBeTruthy();
  });
});
