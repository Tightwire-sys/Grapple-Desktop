// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createHash } from "node:crypto";
import App from "./App";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import { parseChat } from "../core/chat-file";
import { base64ToBytes, bytesToBase64 } from "../core/images";
import type { FileExt } from "../core/types";
import { getAppInfo } from "../ipc/app";
import { deleteKey, keyStatus, saveKey } from "../ipc/keys";
import { cancelSend } from "../ipc/send";
import { openRouterModels } from "../ipc/openrouter";
import {
  attachmentGet,
  attachmentPick,
  attachmentPut,
} from "../ipc/attachments";
import type { AttachmentPutResult } from "../ipc/attachments";
import {
  libraryCreateFolder,
  libraryDesktopRead,
  libraryDesktopWrite,
  libraryLayoutRead,
  libraryLayoutWrite,
  libraryList,
  libraryPutBytes,
  libraryRead,
  libraryReadBytes,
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
  memoryRead,
  memoryWrite,
  profilesRead,
  profilesWrite,
  settingsRead,
  settingsWrite,
} from "../ipc/library";
import { clearChatFactsCache } from "./files/chat-facts";
import { clearThreadSummaryCache } from "./files/thread-summary";
import { resetPrefsForTests } from "./prefs";
import { MemoryLibrary } from "./test-utils/memory-library";
import { streamingAnthropicSend, TEST_LAST_MODEL, TEST_REPLY } from "./test-utils/fake-anthropic";
import { composerInput, pressInComposer, typeInComposer } from "./test-utils/composer";

const docMock = vi.hoisted(() => ({
  readDocument: vi.fn(),
  renderPage: vi.fn(),
}));
vi.mock("./files/doc-tools", () => docMock);
vi.mock("../ipc/app", () => ({ getAppInfo: vi.fn() }));
vi.mock("../ipc/keys", () => ({ keyStatus: vi.fn(), saveKey: vi.fn(), deleteKey: vi.fn() }));
vi.mock("../ipc/send", () => ({ send: vi.fn(), cancelSend: vi.fn() }));
vi.mock("../ipc/openrouter", () => ({
  openRouterModels: vi.fn(),
  openRouterSignIn: vi.fn(),
  cancelOpenRouterSignIn: vi.fn(),
  openOpenRouterKeys: vi.fn(),
}));
vi.mock("../ipc/attachments", () => ({
  attachmentPut: vi.fn(),
  attachmentGet: vi.fn(),
  attachmentPick: vi.fn(),
}));
vi.mock("../ipc/library", () => ({
  libraryRoot: vi.fn(),
  libraryList: vi.fn(),
  libraryRead: vi.fn(),
  libraryReadBytes: vi.fn(),
  librarySize: vi.fn(),
  libraryWrite: vi.fn(),
  libraryPutBytes: vi.fn(),
  toolWrite: vi.fn(),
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
  settingsRead: vi.fn(),
  settingsWrite: vi.fn(),
  memoryRead: vi.fn(),
  memoryWrite: vi.fn(),
  undoPut: vi.fn(),
  undoGet: vi.fn(),
}));

let mem: MemoryLibrary;
const stashed = new Map<string, string>();

function makeDeps(overrides: Partial<ReplyDeps> = {}): ReplyDeps {
  let next = 0;
  return {
    now: () => "2026-12-16T10:00:00.000Z",
    sleep: async () => {},
    newId: () => `id-${++next}`,
    send: streamingAnthropicSend().send,
    ...overrides,
  };
}

function renderApp(deps: ReplyDeps) {
  return render(
    <ReplyDepsProvider deps={deps}>
      <App />
    </ReplyDepsProvider>,
  );
}

beforeEach(() => {
  resetPrefsForTests();
  window.localStorage.clear();
  window.localStorage.setItem("grapple.chatNaming.v1", "off");
  window.localStorage.setItem("grapple.lastModel.v1", TEST_LAST_MODEL);
  clearChatFactsCache();
  clearThreadSummaryCache();
  stashed.clear();
  mem = new MemoryLibrary();
  mem.seedFolder("Chats");
  mem.seedFile("Chats/notes.txt", "hello from notes\nsecond line\n");
  mem.desktopText = JSON.stringify({
    version: 1,
    pins: [{ path: "Chats", x: 0, y: 0 }],
    boxes: [],
  });
  vi.mocked(getAppInfo).mockResolvedValue({ name: "Grapple", version: "0.1.0" });
  vi.mocked(keyStatus).mockImplementation(async (provider: string) => provider === "anthropic");
  vi.mocked(saveKey).mockResolvedValue(undefined);
  vi.mocked(deleteKey).mockResolvedValue(undefined);
  vi.mocked(cancelSend).mockResolvedValue(undefined);
  vi.mocked(openRouterModels).mockResolvedValue('{"data":[]}');
  vi.mocked(attachmentPick).mockResolvedValue({ files: [], errors: [] });
  vi.mocked(attachmentPut).mockImplementation(
    async (base64: string, ext?: FileExt): Promise<AttachmentPutResult> => {
      const bytes = base64ToBytes(base64);
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      const resolvedExt: AttachmentPutResult["ext"] = ext ?? "png";
      const mediaType =
        resolvedExt === "txt"
          ? "text/plain"
          : resolvedExt === "pdf"
            ? "application/pdf"
            : resolvedExt === "docx"
              ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
              : "image/png";
      stashed.set(`${sha256}.${resolvedExt}`, base64);
      return { sha256, bytes: bytes.length, mediaType, ext: resolvedExt };
    },
  );
  vi.mocked(attachmentGet).mockImplementation(async (sha256: string, ext: string) => {
    const found = stashed.get(`${sha256}.${ext}`);
    if (found === undefined) throw { kind: "bad_attachment", message: "That attachment is missing." };
    return found;
  });
  vi.mocked(libraryRoot).mockResolvedValue("/Users/test/Documents/Grapple");
  vi.mocked(libraryList).mockImplementation(async (dir) => mem.listEntries(dir));
  vi.mocked(libraryRead).mockImplementation(async (path) => mem.read(path));
  vi.mocked(libraryReadBytes).mockImplementation(async (path) => {
    const bytes = base64ToBytes(mem.read(path));
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  });
  vi.mocked(libraryWrite).mockImplementation(async (path, contents) => mem.write(path, contents));
  vi.mocked(libraryPutBytes).mockImplementation(async (path, base64) => mem.write(path, base64));
  docMock.readDocument.mockImplementation(async (_input: unknown, kind?: string) => {
    if (kind === "docx") return { pages: ["Page A", "Page B"] };
    return { pages: ["Page one", "Page two"] };
  });
  vi.mocked(libraryCreateFolder).mockImplementation(async (path) => mem.createFolder(path));
  vi.mocked(libraryRename).mockImplementation(async (from, to) => mem.rename(from, to));
  vi.mocked(libraryTrash).mockImplementation(async (path) => mem.trash(path));
  vi.mocked(libraryUntrash).mockImplementation(async (name, to) => mem.untrash(name, to));
  vi.mocked(libraryTrashList).mockImplementation(async () => mem.trashList());
  vi.mocked(libraryTrashRestore).mockImplementation(async (name) => mem.restoreTrash(name));
  vi.mocked(libraryTrashDelete).mockImplementation(async (name) => mem.deleteTrash(name));
  vi.mocked(libraryTrashEmpty).mockImplementation(async () => mem.emptyTrash());
  vi.mocked(libraryTrashPurge).mockResolvedValue(0);
  vi.mocked(libraryLayoutRead).mockImplementation(async () => mem.layoutText);
  vi.mocked(libraryLayoutWrite).mockImplementation(async (contents) => {
    mem.layoutText = contents;
  });
  vi.mocked(libraryDesktopRead).mockImplementation(async () => mem.desktopRead());
  vi.mocked(libraryDesktopWrite).mockImplementation(async (contents) => mem.desktopWrite(contents));
  vi.mocked(profilesRead).mockResolvedValue("");
  vi.mocked(profilesWrite).mockResolvedValue(undefined);
  vi.mocked(settingsRead).mockResolvedValue("");
  vi.mocked(settingsWrite).mockResolvedValue(undefined);
  vi.mocked(memoryRead).mockResolvedValue("");
  vi.mocked(memoryWrite).mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  resetPrefsForTests();
  vi.clearAllMocks();
});

async function fileRow(name: string): Promise<HTMLElement> {
  return waitFor(() => {
    const home = screen.getByTestId("home-view");
    const found = [...home.querySelectorAll<HTMLElement>(".rd-frow")].find((item) =>
      ["", "/"].some(
        (suffix) =>
          item.querySelector(".rd-frow-name > span:last-child")?.textContent ===
          `${name}${suffix}`,
      ),
    );
    if (!found) throw new Error(`No row ${name}`);
    return found;
  });
}

async function openChatFromHome(folder: string, name: string): Promise<void> {
  fireEvent.doubleClick(await fileRow(folder));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await act(async () => {
    fireEvent.doubleClick(await fileRow(name));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await waitFor(() => expect(document.querySelector(".t-composer-input")).toBeTruthy());
}

async function sendCurrent(): Promise<void> {
  await act(async () => {
    pressInComposer("Enter");
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function tick(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function pdfBase64(content = "%PDF-1.7\nunit 3 notes"): string {
  return bytesToBase64(new TextEncoder().encode(content));
}

function seedChatFile(
  path: string,
  title: string,
  messages: Array<Record<string, unknown>> = [],
): void {
  const now = "2026-12-16T10:00:00.000Z";
  mem.seedFile(
    path,
    JSON.stringify({
      grapple: 2,
      id: `chat-${title}`,
      title,
      createdAt: now,
      updatedAt: now,
      threads: [
        {
          id: "main",
          name: "main",
          head: messages.length > 0 ? messages[messages.length - 1]!.id : null,
          forkedFrom: null,
          model: { provider: "anthropic", id: "claude-opus-5-5" },
          createdAt: now,
          updatedAt: now,
        },
      ],
      messages,
      receipts: {},
    }),
  );
}

function savedChat(path: string) {
  const parsed = parseChat(mem.read(path));
  if (!parsed.ok) throw new Error(parsed.error.message);
  return parsed.chat;
}

async function attachFromMac(files: Array<{ name: string; base64: string }>): Promise<void> {
  vi.mocked(attachmentPick).mockResolvedValueOnce({ files, errors: [] });
  fireEvent.click(screen.getByRole("button", { name: "Add files" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: /From your Mac/ }));
  await tick();
  await waitFor(() => expect(document.querySelector(".rd-attach--file")).toBeTruthy());
}

async function attachFromFolder(path: string, name: string, base64: string): Promise<void> {
  vi.mocked(attachmentPick).mockResolvedValueOnce({
    files: [{ name, base64, libraryPath: path }],
    errors: [],
  });
  fireEvent.click(screen.getByRole("button", { name: "Add files" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: /From this folder/ }));
  await tick();
  await waitFor(() => expect(document.querySelector(".rd-attach--file")).toBeTruthy());
}

describe("stage 49: sending a library file", () => {
  it("sends the file text, shows it in the receipt, and opens the file pane on click", async () => {
    const fake = streamingAnthropicSend();
    const content = "hello from notes\nsecond line\n";
    vi.mocked(attachmentPick).mockResolvedValueOnce({
      files: [
        {
          name: "notes.txt",
          base64: bytesToBase64(new TextEncoder().encode(content)),
          libraryPath: "Chats/notes.txt",
        },
      ],
      errors: [],
    });
    renderApp(makeDeps({ send: fake.send }));
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    typeInComposer("Summarize my notes");
    fireEvent.click(screen.getByRole("button", { name: "Add files" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /From this folder/ }));
    await waitFor(() => expect(document.querySelector(".rd-attach--file")).toBeTruthy());
    expect(vi.mocked(attachmentPick)).toHaveBeenCalledWith("Chats");

    await act(async () => {
      pressInComposer("Enter");
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await screen.findByText(TEST_REPLY);
    await waitFor(() => expect(fake.bodies).toHaveLength(1));
    const body = JSON.parse(fake.bodies[0] ?? "{}") as {
      messages: Array<{ content: unknown }>;
    };
    expect(body.messages[0]?.content).toEqual([
      {
        type: "text",
        text: "[Attached file: notes.txt, 2 lines]\nhello from notes\nsecond line\n",
      },
      expect.objectContaining({ type: "text" }),
    ]);
    await waitFor(() => expect(screen.getByText("Attachments")).toBeTruthy());
    const line = document.querySelector(".rd-rcpt-att") as HTMLElement;
    expect(line.textContent).toContain("notes.txt");
    expect(line.textContent).toContain("TXT");
    expect(line.textContent).toContain("29 B");
    expect(line.textContent).toContain("est.");
    expect(line.textContent).toContain("sent as text");
    expect(screen.getByTestId("request-body").textContent).toContain(
      "[Attached file: notes.txt, 2 lines]",
    );

    const tile = document.querySelector(
      ".rd-msg-imgs button.rd-attach--file",
    ) as HTMLElement;
    expect(tile).toBeTruthy();
    fireEvent.click(tile);
    await waitFor(() =>
      expect(document.querySelector(".rd-pane-file")?.textContent).toBe("notes.txt"),
    );
    expect(vi.mocked(attachmentPut)).toHaveBeenCalledWith(expect.any(String), "txt");
  });

  it("stops the send when the stored file data is missing", async () => {
    const fake = streamingAnthropicSend();
    const file = {
      sha256: createHash("sha256").update("gone").digest("hex"),
      ext: "txt" as const,
      name: "gone.txt",
      bytes: 4,
      kind: "text" as const,
      lines: 1,
      libraryPath: "Chats/gone.txt",
    };
    mem.seedFile(
      "Chats/With file.grapple.json",
      JSON.stringify({
        grapple: 2,
        id: "chat-file",
        title: "With file",
        createdAt: "2026-12-16T10:00:00.000Z",
        updatedAt: "2026-12-16T10:00:00.000Z",
        threads: [
          {
            id: "main",
            name: "main",
            head: "m1",
            forkedFrom: null,
            model: { provider: "anthropic", id: "claude-opus-5-5" },
            createdAt: "2026-12-16T10:00:00.000Z",
            updatedAt: "2026-12-16T10:00:00.000Z",
          },
        ],
        messages: [
          {
            id: "m1",
            parentId: null,
            role: "user",
            text: "Old",
            createdAt: "2026-12-16T10:00:00.000Z",
            files: [file],
          },
        ],
        receipts: {},
      }),
    );
    renderApp(makeDeps({ send: fake.send }));
    const fileRow = async (name: string): Promise<HTMLElement> =>
      waitFor(() => {
        const home = screen.getByTestId("home-view");
        const found = [...home.querySelectorAll<HTMLElement>(".rd-frow")].find((item) =>
          ["", "/"].some(
            (suffix) =>
              item.querySelector(".rd-frow-name > span:last-child")?.textContent ===
              `${name}${suffix}`,
          ),
        );
        if (!found) throw new Error(`No row ${name}`);
        return found;
      });
    fireEvent.doubleClick(await fileRow("Chats"));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await act(async () => {
      fireEvent.doubleClick(await fileRow("With file"));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const input = document.querySelector(".t-composer-input") as HTMLElement;
    fireEvent.focus(input);
    typeInComposer("Try again");
    await act(async () => {
      pressInComposer("Enter");
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() =>
      expect(document.querySelector(".rd-attach-err")?.textContent).toBe(
        "An attached file is missing its data.",
      ),
    );
    expect(fake.bodies).toHaveLength(0);
  });
});

function pngBytes(width = 640, height = 480, seed = 1, length = 300): Uint8Array {
  const bytes = new Uint8Array(length);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  bytes.fill(seed % 251, 24);
  return bytes;
}

describe("stage 49 fix round: summary line", () => {
  it("leaves after the files are sent", async () => {
    const fake = streamingAnthropicSend();
    vi.mocked(attachmentPick).mockResolvedValueOnce({
      files: [
        {
          name: "notes.txt",
          base64: bytesToBase64(new TextEncoder().encode("hello")),
        },
      ],
      errors: [],
    });
    renderApp(makeDeps({ send: fake.send }));
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    typeInComposer("Read this");
    fireEvent.click(screen.getByRole("button", { name: "Add files" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /From your Mac/ }));
    await waitFor(() => expect(document.querySelector(".rd-attach-sum")).toBeTruthy());
    await sendCurrent();
    const card = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(".rd-write");
      if (!found) throw new Error("No move card");
      return found;
    });
    fireEvent.click(within(card).getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(fake.bodies).toHaveLength(1));
    await screen.findByText(TEST_REPLY);
    expect(document.querySelector(".rd-attach-sum")).toBeNull();
  });

  it("counts only the tray when a PDF is already in history", async () => {
    mem.seedFolder("Project");
    seedChatFile("Project/Notes.grapple.json", "Notes", [
      {
        id: "m1",
        parentId: null,
        role: "user",
        text: "Old",
        createdAt: "2026-12-16T10:00:00.000Z",
        files: [
          {
            sha256: "ab".repeat(32),
            ext: "pdf",
            name: "earlier.pdf",
            bytes: 100,
            kind: "pdf",
            pages: 2,
          },
        ],
      },
      {
        id: "m2",
        parentId: "m1",
        role: "assistant",
        text: "Old reply",
        createdAt: "2026-12-16T10:00:01.000Z",
      },
    ]);
    renderApp(makeDeps());
    await openChatFromHome("Project", "Notes");
    typeInComposer("New");
    await attachFromMac([
      { name: "notes.txt", base64: bytesToBase64(new TextEncoder().encode("hello")) },
    ]);
    await waitFor(() => expect(document.querySelector(".rd-attach-sum")).toBeTruthy());
    expect(document.querySelector(".rd-attach-sum")?.textContent?.startsWith("1 file · ")).toBe(
      true,
    );
  });
});

describe("stage 49 fix round: saving sent files", () => {
  it("saves a Mac PDF once, reuses the same bytes, and adds 2 for different bytes", async () => {
    mem.seedFolder("Project");
    seedChatFile("Project/Notes.grapple.json", "Notes");
    const fake = streamingAnthropicSend();
    renderApp(makeDeps({ send: fake.send }));
    await openChatFromHome("Project", "Notes");

    const firstBase64 = pdfBase64();
    typeInComposer("Read it");
    await attachFromMac([{ name: "unit-3-notes.pdf", base64: firstBase64 }]);
    await sendCurrent();
    await waitFor(() => expect(fake.bodies).toHaveLength(1));
    await waitFor(() => expect(mem.has("Project/unit-3-notes.pdf")).toBe(true));
    expect(mem.read("Project/unit-3-notes.pdf")).toBe(firstBase64);
    await waitFor(() =>
      expect(
        savedChat("Project/Notes.grapple.json").messages.find((message) => message.text === "Read it")
          ?.files?.[0]?.libraryPath,
      ).toBe("Project/unit-3-notes.pdf"),
    );
    await waitFor(() =>
      expect(document.querySelector(".rd-msg-imgs button.rd-attach--file")).toBeTruthy(),
    );

    typeInComposer("Again");
    await attachFromMac([{ name: "unit-3-notes.pdf", base64: firstBase64 }]);
    await sendCurrent();
    await waitFor(() => expect(fake.bodies).toHaveLength(2));
    await waitFor(() =>
      expect(
        savedChat("Project/Notes.grapple.json").messages.find((message) => message.text === "Again")
          ?.files?.[0]?.libraryPath,
      ).toBe("Project/unit-3-notes.pdf"),
    );
    expect(mem.writes.filter((write) => write.path === "Project/unit-3-notes.pdf")).toHaveLength(1);
    expect(mem.has("Project/unit-3-notes 2.pdf")).toBe(false);

    const secondBase64 = pdfBase64("%PDF-1.7\nsecond version");
    typeInComposer("Third");
    await attachFromMac([{ name: "unit-3-notes.pdf", base64: secondBase64 }]);
    await sendCurrent();
    await waitFor(() => expect(fake.bodies).toHaveLength(3));
    await waitFor(() => expect(mem.has("Project/unit-3-notes 2.pdf")).toBe(true));
    expect(mem.read("Project/unit-3-notes 2.pdf")).toBe(secondBase64);
    await waitFor(() =>
      expect(
        savedChat("Project/Notes.grapple.json").messages.find((message) => message.text === "Third")
          ?.files?.[0]?.libraryPath,
      ).toBe("Project/unit-3-notes 2.pdf"),
    );
  });

  it("shows the move card for a Chats chat with a Mac PDF and sends nothing before an answer", async () => {
    const fake = streamingAnthropicSend();
    renderApp(makeDeps({ send: fake.send }));
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    typeInComposer("Quarterly report");
    await attachFromMac([{ name: "unit-3-notes.pdf", base64: pdfBase64() }]);
    await sendCurrent();
    const card = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(".rd-write");
      if (!found) throw new Error("No move card");
      return found;
    });
    expect(card.textContent).toContain("New folder for this chat");
    expect(card.querySelector(".rd-move-folder")?.textContent).toBe("Quarterly report/");
    expect(card.textContent).toContain(
      "Grapple will make this folder, move this chat into it, and save the attached file there.",
    );
    expect(within(card).getByRole("button", { name: "Allow" })).toBeTruthy();
    expect(within(card).getByRole("button", { name: "Deny" })).toBeTruthy();
    expect(document.querySelectorAll('[data-testid="user-message"]')).toHaveLength(1);
    expect(document.querySelector(".rd-msg-imgs .rd-attach--file")).toBeTruthy();
    expect(fake.bodies).toHaveLength(0);
    await tick();
    expect(fake.bodies).toHaveLength(0);
  });

  it("Allow moves the chat, saves the file, then sends", async () => {
    const fake = streamingAnthropicSend();
    renderApp(makeDeps({ send: fake.send }));
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    typeInComposer("Quarterly report");
    const base64 = pdfBase64();
    await attachFromMac([{ name: "unit-3-notes.pdf", base64 }]);
    await sendCurrent();
    const card = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(".rd-write");
      if (!found) throw new Error("No move card");
      return found;
    });
    fireEvent.click(within(card).getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(fake.bodies).toHaveLength(1));
    await waitFor(() => expect(mem.has("Quarterly report/unit-3-notes.pdf")).toBe(true));
    expect(mem.read("Quarterly report/unit-3-notes.pdf")).toBe(base64);
    const movedChat = [...mem.nodes.keys()].find(
      (key) => key.startsWith("Quarterly report/") && key.endsWith(".grapple.json"),
    );
    expect(movedChat).toBeTruthy();
    expect(mem.has("Chats/Quarterly report.grapple.json")).toBe(false);
    await waitFor(() =>
      expect(
        savedChat(movedChat as string).messages.find(
          (message) => message.text === "Quarterly report",
        )?.files?.[0]?.libraryPath,
      ).toBe("Quarterly report/unit-3-notes.pdf"),
    );
    const moved = await waitFor(() => {
      const found = [...document.querySelectorAll<HTMLElement>(".rd-made-file")].find(
        (tile) => tile.querySelector(".rd-made-name")?.textContent === "Quarterly report/",
      );
      if (!found) throw new Error("No moved tile");
      return found;
    });
    expect(moved.querySelector(".rd-made-sub")?.textContent).toBe("this chat moved here");
    expect(document.querySelector(".rd-write")).toBeNull();
    await waitFor(() => expect(document.querySelector(".rd-attach-sum")).toBeNull());
  });

  it("Deny sends with no move and no library write, and the tile is a span with the not-saved title", async () => {
    const fake = streamingAnthropicSend();
    renderApp(makeDeps({ send: fake.send }));
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    typeInComposer("Quarterly report");
    const content = "%PDF-1.7\nunit 3 notes";
    const bytes = new TextEncoder().encode(content);
    await attachFromMac([{ name: "unit-3-notes.pdf", base64: bytesToBase64(bytes) }]);
    await sendCurrent();
    const card = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(".rd-write");
      if (!found) throw new Error("No move card");
      return found;
    });
    fireEvent.click(within(card).getByRole("button", { name: "Deny" }));
    await waitFor(() => expect(fake.bodies).toHaveLength(1));
    await screen.findByText(TEST_REPLY);
    await waitFor(() => expect(document.querySelector(".rd-write")).toBeNull());
    expect(mem.has("Chats/Quarterly report.grapple.json")).toBe(true);
    expect(mem.has("Quarterly report")).toBe(false);
    expect(vi.mocked(libraryPutBytes)).not.toHaveBeenCalled();
    expect(document.querySelector(".rd-made")).toBeNull();
    const span = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(".rd-msg-imgs span.rd-attach--file");
      if (!found) throw new Error("No not-saved span");
      return found;
    });
    expect(span.getAttribute("title")).toBe(
      `unit-3-notes.pdf, ${bytes.length} B. Not saved to a folder.`,
    );
    await waitFor(() =>
      expect(
        savedChat("Chats/Quarterly report.grapple.json").messages.find(
          (message) => message.text === "Quarterly report",
        )?.files?.[0]?.libraryPath,
      ).toBeUndefined(),
    );
  });

  it("saves a second file in the same chat after Allow with no card", async () => {
    const fake = streamingAnthropicSend();
    renderApp(makeDeps({ send: fake.send }));
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    typeInComposer("Quarterly report");
    await attachFromMac([{ name: "unit-3-notes.pdf", base64: pdfBase64() }]);
    await sendCurrent();
    const card = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(".rd-write");
      if (!found) throw new Error("No move card");
      return found;
    });
    fireEvent.click(within(card).getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(fake.bodies).toHaveLength(1));
    await waitFor(() => expect(mem.has("Quarterly report/unit-3-notes.pdf")).toBe(true));
    await waitFor(() => expect(document.querySelector(".rd-write")).toBeNull());

    typeInComposer("Second file");
    await attachFromMac([
      { name: "unit-4-notes.pdf", base64: pdfBase64("%PDF-1.7\nunit 4 notes") },
    ]);
    await sendCurrent();
    await waitFor(() => expect(fake.bodies).toHaveLength(2));
    await waitFor(() => expect(mem.has("Quarterly report/unit-4-notes.pdf")).toBe(true));
    expect(document.querySelector(".rd-write")).toBeNull();
    await waitFor(() =>
      expect(
        savedChat("Quarterly report/Quarterly report.grapple.json").messages.find(
          (message) => message.text === "Second file",
        )?.files?.[0]?.libraryPath,
      ).toBe("Quarterly report/unit-4-notes.pdf"),
    );
  });

  it("does not copy a file chosen from this folder", async () => {
    mem.seedFolder("Project");
    mem.seedFile("Project/notes.txt", "hello from folder\n");
    seedChatFile("Project/Notes.grapple.json", "Notes");
    const fake = streamingAnthropicSend();
    renderApp(makeDeps({ send: fake.send }));
    await openChatFromHome("Project", "Notes");
    typeInComposer("Read this");
    await attachFromFolder(
      "Project/notes.txt",
      "notes.txt",
      bytesToBase64(new TextEncoder().encode("hello from folder\n")),
    );
    await sendCurrent();
    await waitFor(() => expect(fake.bodies).toHaveLength(1));
    await waitFor(() =>
      expect(
        savedChat("Project/Notes.grapple.json").messages.find(
          (message) => message.text === "Read this",
        )?.files?.[0]?.libraryPath,
      ).toBe("Project/notes.txt"),
    );
    expect(vi.mocked(libraryPutBytes)).not.toHaveBeenCalled();
    expect(mem.writes.filter((write) => write.path === "Project/notes.txt")).toHaveLength(0);
  });

  it("does not save a pasted image and does not move a Chats chat with only one", async () => {
    const fake = streamingAnthropicSend();
    renderApp(makeDeps({ send: fake.send }));
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    typeInComposer("Screenshot");
    const image = new File([pngBytes() as BlobPart], "ignored.png", { type: "image/png" });
    await act(async () => {
      fireEvent.paste(composerInput(), {
        clipboardData: { files: [image], getData: () => "" },
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(document.querySelectorAll(".rd-attach")).toHaveLength(1));
    await sendCurrent();
    await waitFor(() => expect(fake.bodies).toHaveLength(1));
    await waitFor(() => expect(document.querySelector(".rd-made")).toBeNull());
    const chatFiles = [...mem.nodes.keys()].filter((key) => key.endsWith(".grapple.json"));
    expect(chatFiles.some((key) => key.startsWith("Chats/"))).toBe(true);
    expect(chatFiles.some((key) => key.startsWith("Screenshot/"))).toBe(false);
    expect(vi.mocked(libraryPutBytes)).not.toHaveBeenCalled();
    const chatPath = chatFiles.find((key) => key.startsWith("Chats/"));
    if (chatPath === undefined) throw new Error("No chat file");
    await waitFor(() =>
      expect(
        savedChat(chatPath).messages.find((message) => message.text === "Screenshot")?.images?.[0]
          ?.libraryPath,
      ).toBeUndefined(),
    );
  });

  it("still sends when the file write fails and renders the failed-save span", async () => {
    mem.seedFolder("Project");
    seedChatFile("Project/Notes.grapple.json", "Notes");
    const fake = streamingAnthropicSend();
    renderApp(makeDeps({ send: fake.send }));
    await openChatFromHome("Project", "Notes");
    const content = "%PDF-1.7\nunit 3 notes";
    const bytes = new TextEncoder().encode(content);
    const base64 = bytesToBase64(bytes);
    typeInComposer("Read it");
    await attachFromMac([{ name: "unit-3-notes.pdf", base64 }]);
    vi.mocked(libraryPutBytes).mockRejectedValueOnce({
      kind: "internal",
      message: "Write failed.",
    });
    await sendCurrent();
    await waitFor(() => expect(fake.bodies).toHaveLength(1));
    const span = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(".rd-msg-imgs span.rd-attach--file");
      if (!found) throw new Error("No failed-save span");
      return found;
    });
    expect(span.getAttribute("title")).toBe(
      `unit-3-notes.pdf, ${bytes.length} B. Couldn't save it to the folder.`,
    );
    await waitFor(() =>
      expect(
        savedChat("Project/Notes.grapple.json").messages.find(
          (message) => message.text === "Read it",
        )?.files?.[0]?.libraryPath,
      ).toBeUndefined(),
    );
  });
});
