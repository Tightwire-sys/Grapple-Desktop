// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import App from "./App";
import { ReplyDepsProvider } from "./reply-deps";
import type { ReplyDeps } from "../core/run-reply";
import { ATTACH_IMAGE_MAX_BYTES, ATTACH_MAX_PER_MESSAGE } from "../core/config";
import { base64ToBytes, bytesToBase64, sniffImage } from "../core/images";
import { fitSize } from "../core/image-fit";
import type { SendEvent, SendRequest } from "../core/providers/send-events";
import type { ImageRef } from "../core/types";
import type { ImageEncodeRequest } from "./files/image-fit";
import { UserMessage } from "./workspace/ChatPanel";
import { getAppInfo } from "../ipc/app";
import { deleteKey, keyStatus, saveKey } from "../ipc/keys";
import { cancelSend } from "../ipc/send";
import { openRouterModels } from "../ipc/openrouter";
import {
  attachmentGet,
  attachmentPick,
  attachmentPut,
  attachmentPutPath,
} from "../ipc/attachments";
import type {
  AttachmentPickResult,
  AttachmentPutResult,
  PickedAttachment,
} from "../ipc/attachments";
import {
  libraryCreateFolder,
  libraryDesktopRead,
  libraryDesktopWrite,
  libraryLayoutRead,
  libraryLayoutWrite,
  libraryList,
  libraryPutBytes,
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
  profilesRead,
  profilesWrite,
  settingsRead,
  settingsWrite,
} from "../ipc/library";
import { parseChat } from "../core/chat-file";
import { clearChatFactsCache } from "./files/chat-facts";
import { clearThreadSummaryCache } from "./files/thread-summary";
import { resetPrefsForTests } from "./prefs";
import { MemoryLibrary } from "./test-utils/memory-library";
import { streamingAnthropicSend, TEST_LAST_MODEL, TEST_REPLY } from "./test-utils/fake-anthropic";
import { composerInput, pressInComposer, typeInComposer } from "./test-utils/composer";

const encodeMock = vi.hoisted(() => vi.fn());
const nativeDrag = vi.hoisted(() => {
  const listeners = new Set<(event: unknown) => void>();
  return {
    add: (handler: (event: unknown) => void) => {
      listeners.add(handler);
      return Promise.resolve(() => {
        listeners.delete(handler);
      });
    },
    emit: (event: unknown) => {
      for (const listener of [...listeners]) listener(event);
    },
  };
});
vi.mock("../ipc/drag-drop", () => ({
  onNativeDragDrop: (handler: (event: unknown) => void) => nativeDrag.add(handler),
}));
vi.mock("./files/image-fit", async () => {
  const actual = await vi.importActual<typeof import("./files/image-fit")>("./files/image-fit");
  return { ...actual, encodeImageWithCanvas: encodeMock };
});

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
  attachmentPutPath: vi.fn(),
  attachmentGet: vi.fn(),
  attachmentPick: vi.fn(),
}));
vi.mock("../ipc/library", () => ({
  libraryRoot: vi.fn(),
  libraryList: vi.fn(),
  libraryRead: vi.fn(),
  libraryWrite: vi.fn(),
  libraryPutBytes: vi.fn(),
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
const encoder = new TextEncoder();
const CHAT_PATH = "Chats/Chat.grapple.json";

function emitNativeDrag(payload: unknown): void {
  act(() => {
    nativeDrag.emit(payload);
  });
}

function pointAt(element: Element): void {
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: () => element,
  });
}
const V2 = `${process.cwd()}/tests/fixtures/chat-v2-branched.grapple.json`;

const OPENROUTER_FIXTURE = JSON.stringify({
  data: [
    {
      id: "acme/vision",
      name: "Acme: Vision",
      pricing: { prompt: "0.000001", completion: "0.000002" },
      architecture: { input_modalities: ["text", "image"] },
    },
    {
      id: "acme/text",
      name: "Acme: Text",
      pricing: { prompt: "0.000001", completion: "0.000002" },
      architecture: { input_modalities: ["text"] },
    },
    {
      id: "acme/unknown",
      name: "Acme: Unknown",
      pricing: { prompt: "0.000001", completion: "0.000002" },
    },
  ],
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

function shaOf(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function imageRefOf(bytes: Uint8Array, name: string): ImageRef {
  const type = sniffImage(bytes);
  if (!type) throw new Error("not an image");
  return {
    sha256: shaOf(bytes),
    ext: type.ext,
    mediaType: type.mediaType,
    bytes: bytes.length,
    name,
    width: 640,
    height: 480,
  };
}

let mem: MemoryLibrary;
let settingsStore = "";
let pickQueue: PickedAttachment[] = [];
const stashed = new Map<string, { bytes: Uint8Array; ext: string }>();

function makeDeps(overrides: Partial<ReplyDeps> = {}): ReplyDeps {
  let next = 0;
  let tick = 0;
  const base = Date.parse("2026-12-02T10:00:00.000Z");
  const sleep = overrides.sleep ?? (async () => {});
  return {
    now: () => new Date(base + tick++ * 1000).toISOString(),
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

function fakeAnthropicSend() {
  const bodies: string[] = [];
  const send = async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
    bodies.push(request.body);
    onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
    onEvent({ type: "head", status: 200, requestId: "req_1" });
    const sse = [
      'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","usage":{"input_tokens":10}}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"I see it"}}\n\n',
      'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":3}}\n\n',
      "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n",
    ].join("");
    onEvent({ type: "chunk", bytes: encoder.encode(sse) });
    onEvent({ type: "end" });
  };
  return { bodies, send };
}

async function openChat(): Promise<void> {
  fireEvent.click(screen.getByRole("button", { name: "New chat" }));
}

async function tick(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function pickImages(items: PickedAttachment[]): Promise<void> {
  pickQueue.push(...items);
  fireEvent.click(screen.getByRole("button", { name: "Add files" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: /From your Mac/ }));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function chooseModel(optionName: RegExp): Promise<void> {
  const button = document.querySelector(".t-composer .t-model") as HTMLButtonElement;
  fireEvent.click(button);
  fireEvent.click(await screen.findByRole("option", { name: optionName }));
  await tick();
}

async function fileRow(name: string): Promise<HTMLElement> {
  return waitFor(() => {
    const home = screen.getByTestId("home-view");
    const found = [...home.querySelectorAll<HTMLElement>(".rd-frow")].find((row) =>
      ["", "/"].some(
        (suffix) =>
          row.querySelector(".rd-frow-name > span:last-child")?.textContent === `${name}${suffix}`,
      ),
    );
    if (!found) throw new Error(`No file row ${name}`);
    return found;
  });
}

async function openChatFromHome(folder: string, name: string): Promise<void> {
  fireEvent.doubleClick(await fileRow(folder));
  const row = await fileRow(name);
  await act(async () => {
    fireEvent.doubleClick(row);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function sendCurrent(): Promise<void> {
  await act(async () => {
    pressInComposer("Enter");
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function allowMoveCard(): Promise<void> {
  const card = await waitFor(() => {
    const found = document.querySelector<HTMLElement>(".rd-write");
    if (!found) throw new Error("No move card");
    return found;
  });
  fireEvent.click(within(card).getByRole("button", { name: "Allow" }));
}

beforeEach(() => {
  resetPrefsForTests();
  window.localStorage.clear();
  window.localStorage.setItem("grapple.chatNaming.v1", "off");
  window.localStorage.setItem("grapple.lastModel.v1", TEST_LAST_MODEL);
  clearChatFactsCache();
  clearThreadSummaryCache();
  settingsStore = "";
  pickQueue = [];
  stashed.clear();
  mem = new MemoryLibrary();
  mem.seedFolder("Chats");
  mem.desktopText = JSON.stringify({
    version: 1,
    pins: [{ path: "Chats", x: 0, y: 0 }],
    boxes: [],
  });
  vi.mocked(getAppInfo).mockResolvedValue({ name: "Grapple", version: "0.1.0" });
  vi.mocked(keyStatus).mockImplementation(async (provider: string) =>
    provider === "anthropic" || provider === "openrouter",
  );
  vi.mocked(saveKey).mockResolvedValue(undefined);
  vi.mocked(deleteKey).mockResolvedValue(undefined);
  vi.mocked(cancelSend).mockResolvedValue(undefined);
  vi.mocked(openRouterModels).mockResolvedValue(OPENROUTER_FIXTURE);
  encodeMock.mockReset();
  encodeMock.mockImplementation(async (request: ImageEncodeRequest) => ({
    bytes: pngBytes(request.width, request.height, 99, 160),
    mediaType: request.format,
    ext: request.format === "image/jpeg" ? "jpg" : "png",
    width: request.width,
    height: request.height,
  }));
  vi.mocked(attachmentPick).mockImplementation(async () => ({
    files: pickQueue.splice(0),
    errors: [],
  }));
  vi.mocked(attachmentPut).mockImplementation(
    async (base64: string): Promise<AttachmentPutResult> => {
      const bytes = base64ToBytes(base64);
      if (bytes.length > ATTACH_IMAGE_MAX_BYTES) {
        throw {
          kind: "bad_attachment",
          message: "This image is over 20 MB.",
        };
      }
      const type = sniffImage(bytes);
      if (!type) {
        throw {
          kind: "bad_attachment",
          message: "Only images for now: PNG, JPEG, GIF or WebP.",
        };
      }
      const sha256 = shaOf(bytes);
      stashed.set(`${sha256}.${type.ext}`, { bytes, ext: type.ext });
      return { sha256, bytes: bytes.length, mediaType: type.mediaType, ext: type.ext };
    },
  );
  vi.mocked(attachmentGet).mockImplementation(async (sha256: string, ext: string) => {
    const item = stashed.get(`${sha256}.${ext}`);
    if (!item) throw { kind: "bad_attachment", message: "That attachment is missing." };
    return bytesToBase64(item.bytes);
  });
  vi.mocked(libraryRoot).mockResolvedValue("/Users/test/Documents/Grapple");
  vi.mocked(libraryList).mockImplementation(async (dir) => mem.listEntries(dir));
  vi.mocked(libraryRead).mockImplementation(async (path) => mem.read(path));
  vi.mocked(libraryWrite).mockImplementation(async (path, contents) => mem.write(path, contents));
  vi.mocked(libraryPutBytes).mockImplementation(async (path, base64) => mem.write(path, base64));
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
  vi.mocked(settingsRead).mockImplementation(async () => settingsStore);
  vi.mocked(settingsWrite).mockImplementation(async (contents) => {
    settingsStore = contents;
  });
});

afterEach(() => {
  cleanup();
  resetPrefsForTests();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

function composer(): HTMLElement {
  const found = document.querySelector(".t-composer");
  if (!found) throw new Error("No composer");
  return found as HTMLElement;
}

describe("stage 34: the composer's image button and vision states", () => {
  it("is enabled for Demo and vision models", async () => {
    renderApp();
    await openChat();
    typeInComposer("hi");
    const demoButton = screen.getByRole("button", { name: "Add files" }) as HTMLButtonElement;
    expect(demoButton.disabled).toBe(false);

    await chooseModel(/Vision/);
    expect((screen.getByRole("button", { name: "Add files" }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it("stays enabled on non-vision and unknown models because files still attach", async () => {
    renderApp();
    await openChat();
    typeInComposer("hi");
    await chooseModel(/Text/);
    const textButton = screen.getByRole("button", { name: "Add files" }) as HTMLButtonElement;
    expect(textButton.disabled).toBe(false);
    expect(textButton.title).toBe("Add files");

    await chooseModel(/Unknown/);
    const unknownButton = screen.getByRole("button", { name: "Add files" }) as HTMLButtonElement;
    expect(unknownButton.disabled).toBe(false);
    expect(unknownButton.title).toBe("Add files");
  });

  it("adds picked images as thumbnails with a remove button", async () => {
    const bytes = pngBytes();
    renderApp();
    await openChat();
    typeInComposer("hi");
    await pickImages([{ name: "shot.png", base64: bytesToBase64(bytes) }]);
    await waitFor(() => expect(document.querySelectorAll(".rd-attach")).toHaveLength(1));
    const img = document.querySelector(".rd-attach img") as HTMLImageElement;
    expect(img.src).toBe(`data:image/png;base64,${bytesToBase64(bytes)}`);
    fireEvent.click(screen.getByRole("button", { name: "Remove shot.png" }));
    expect(document.querySelectorAll(".rd-attach")).toHaveLength(0);
  });

  it("adds a pasted image, and refuses a pasted .zip with a red tile", async () => {
    const bytes = pngBytes(640, 480, 2);
    renderApp();
    await openChat();
    typeInComposer("hi");
    const imageFile = new File([bytes as BlobPart], "ignored-name.png", { type: "image/png" });
    await act(async () => {
      fireEvent.paste(composerInput(), {
        clipboardData: { files: [imageFile], getData: () => "" },
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(document.querySelectorAll(".rd-attach")).toHaveLength(1));
    expect(screen.getByRole("button", { name: "Remove Pasted image" })).toBeTruthy();

    cleanup();
    renderApp();
    await openChat();
    typeInComposer("hi");
    const zipFile = new File(["PK"], "archive.zip", { type: "application/zip" });
    await act(async () => {
      fireEvent.paste(composerInput(), {
        clipboardData: { files: [zipFile], getData: () => "" },
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const tile = (await waitFor(() => {
      const found = document.querySelector(".rd-attach--file");
      if (!found) throw new Error("No red tile yet");
      return found;
    })) as HTMLElement;
    expect(tile.classList.contains("rd-attach--bad")).toBe(true);
    expect(tile.querySelector(".rd-attach-sub")?.textContent).toBe("Grapple can't read .zip");
  });

  it("adds a dropped image and refuses a dropped .zip", async () => {
    const bytes = pngBytes(640, 480, 3);
    renderApp();
    await openChat();
    typeInComposer("hi");
    pointAt(composer());
    vi.mocked(attachmentPutPath).mockImplementation(async (source: string) => {
      if (source.endsWith("dropped.png")) {
        return {
          name: "dropped.png",
          base64: bytesToBase64(bytes),
          sha256: shaOf(bytes),
          bytes: bytes.length,
          mediaType: "image/png",
          ext: "png",
        };
      }
      if (source.endsWith("bad.zip")) {
        throw { kind: "bad_attachment", message: "Grapple can't read .zip" };
      }
      throw { kind: "bad_attachment", message: "That file could not be read." };
    });
    await act(async () => {
      emitNativeDrag({
        type: "enter",
        paths: ["/Users/me/dropped.png"],
        position: { x: 10, y: 10 },
      });
      emitNativeDrag({
        type: "drop",
        paths: ["/Users/me/dropped.png"],
        position: { x: 10, y: 10 },
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(document.querySelectorAll(".rd-attach")).toHaveLength(1));
    expect(screen.getByRole("button", { name: "Remove dropped.png" })).toBeTruthy();

    await act(async () => {
      emitNativeDrag({
        type: "drop",
        paths: ["/Users/me/bad.zip"],
        position: { x: 10, y: 10 },
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(await screen.findByText("Grapple can't read .zip")).toBeTruthy();
    expect(document.querySelector(".rd-attach--bad")).toBeTruthy();
  });

  it("caps at ten images", async () => {
    renderApp();
    await openChat();
    typeInComposer("hi");
    const many: PickedAttachment[] = Array.from({ length: ATTACH_MAX_PER_MESSAGE + 1 }, (_, index) => ({
      name: `shot-${index + 1}.png`,
      base64: bytesToBase64(pngBytes(640, 480, index + 10)),
    }));
    await pickImages(many);
    await waitFor(() =>
      expect(document.querySelectorAll(".rd-attach")).toHaveLength(ATTACH_MAX_PER_MESSAGE),
    );
    expect(await screen.findByText("Up to 10 files per message.")).toBeTruthy();
  });

  it("refuses an image over twenty megabytes inline", async () => {
    renderApp();
    await openChat();
    typeInComposer("hi");
    const bigBase64 = "A".repeat(Math.ceil((ATTACH_IMAGE_MAX_BYTES + 1) / 3) * 4);
    await pickImages([{ name: "big.png", base64: bigBase64 }]);
    expect(await screen.findByText("This image is over 20 MB.")).toBeTruthy();
    expect(document.querySelectorAll(".rd-attach")).toHaveLength(0);
  });

  it("disables Throw and refuses to send when the model cannot see the attached images", async () => {
    const sent: SendRequest[] = [];
    renderApp(
      makeDeps({
        send: async (request, onEvent) => {
          sent.push(request);
          onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
          onEvent({ type: "head", status: 200, requestId: null });
          onEvent({ type: "end" });
        },
      }),
    );
    await openChat();
    typeInComposer("Look");
    await pickImages([{ name: "shot.png", base64: bytesToBase64(pngBytes()) }]);
    await waitFor(() => expect(document.querySelectorAll(".rd-attach")).toHaveLength(1));
    await chooseModel(/Text/);
    const message = await screen.findByText(
      "Text has no image vision. Remove the images or pick another model.",
    );
    expect(message.className).toBe("rd-attach-err");
    const throwButton = screen.getByRole("button", {
      name: "Throw grapple (send)",
    }) as HTMLButtonElement;
    expect(throwButton.disabled).toBe(true);
    expect(throwButton.title).toBe(
      "Text has no image vision. Remove the images or pick another model.",
    );
    await sendCurrent();
    expect(sent).toHaveLength(0);
    expect(screen.queryByTestId("user-message")).toBeNull();
  });
});

describe("stage 34: sent messages, the viewer and the receipt request", () => {
  it("shows sent thumbnails and opens the image viewer", async () => {
    const bytes = pngBytes(640, 480, 4);
    renderApp();
    await openChat();
    typeInComposer("What is this?");
    await pickImages([{ name: "shot.png", base64: bytesToBase64(bytes) }]);
    await waitFor(() => expect(document.querySelectorAll(".rd-attach")).toHaveLength(1));
    await sendCurrent();
    await allowMoveCard();
    await waitFor(() =>
      expect(document.querySelector(".rd-msg-imgs img")).toBeTruthy(),
    );
    await waitFor(() => expect(screen.getByText(TEST_REPLY)).toBeTruthy());
    const img = document.querySelector(".rd-msg-imgs img") as HTMLImageElement;
    expect(img.src).toBe(`data:image/png;base64,${bytesToBase64(bytes)}`);
    fireEvent.click(document.querySelector(".rd-msg-img") as HTMLElement);
    const viewer = await screen.findByRole("dialog", { name: "Image viewer" });
    expect(viewer.querySelector("img")?.getAttribute("src")).toBe(img.src);
  });

  it("stores the compacted body and lists receipt images for an Anthropic send", async () => {
    const bytes = pngBytes(640, 480, 5);
    const ref = imageRefOf(bytes, "shot.png");
    const fake = fakeAnthropicSend();
    renderApp(makeDeps({ send: fake.send }));
    await openChat();
    await chooseModel(/Claude Opus 5\.5/);
    if (screen.queryByRole("button", { name: "Add files" }) === null) {
      fireEvent.focus(composerInput());
      typeInComposer("What is this?");
    } else {
      typeInComposer("What is this?");
    }
    await pickImages([{ name: "shot.png", base64: bytesToBase64(bytes) }]);
    await waitFor(() => expect(document.querySelectorAll(".rd-attach")).toHaveLength(1));
    await sendCurrent();
    await allowMoveCard();
    await waitFor(() => expect(fake.bodies).toHaveLength(1));
    const exact = fake.bodies[0] ?? "";
    expect(exact).toContain(bytesToBase64(bytes));
    await waitFor(() => expect(document.querySelectorAll(".rd-rcpt-att")).toHaveLength(1));
    const raw = screen.getByTestId("request-body").textContent ?? "";
    expect(raw).not.toContain(bytesToBase64(bytes));
    expect(raw).toContain(`«grapple-image:${ref.sha256}»`);
    const line = document.querySelector(".rd-rcpt-att") as HTMLElement;
    expect(line.textContent).toContain("shot.png");
    expect(line.textContent).toContain("PNG");
    expect(line.textContent).toContain(
      `${new Intl.NumberFormat("en-US").format(bytes.length)} B`,
    );
    expect(line.textContent).toContain(ref.sha256.slice(0, 12));
  });

  it("shows Missing image on a sent thumbnail and refuses to send again from that thread", async () => {
    const missing = pngBytes(640, 480, 6);
    const ref = imageRefOf(missing, "missing.png");
    mem.seedFile(
      CHAT_PATH,
      JSON.stringify({
        grapple: 2,
        id: "chat-missing",
        title: "Missing image chat",
        createdAt: NOW,
        updatedAt: NOW,
        threads: [
          {
            id: "main",
            name: "main",
            head: "m1",
            forkedFrom: null,
            model: { provider: "anthropic", id: "claude-haiku-5-5" },
            createdAt: NOW,
            updatedAt: NOW,
          },
        ],
        messages: [
          {
            id: "m1",
            parentId: null,
            role: "user",
            text: "Old image",
            createdAt: NOW,
            images: [ref],
          },
        ],
        receipts: {},
      }),
    );
    let sent = 0;
    renderApp(makeDeps({ send: async () => void (sent += 1) }));
    await openChatFromHome("Chats", "Chat");
    await waitFor(() => expect(screen.getByText("Missing image")).toBeTruthy());
    typeInComposer("Try again");
    await sendCurrent();
    await waitFor(() =>
      expect(document.querySelector(".rd-attach-err")?.textContent).toBe("Missing image"),
    );
    expect(sent).toBe(0);
  });
});

describe("stage 34 fix round: thumbnails, message bodies and the picker", () => {
  it("keeps thumbnails uncropped: tray 60px high, chat within 240px, placeholders 120×120", () => {
    const readout = readFileSync(`${process.cwd()}/src/ui/styles/readout.css`, "utf8");
    const app = readFileSync(`${process.cwd()}/src/ui/styles/readout.css`, "utf8");
    expect(readout).toContain(
      ".rd-attach img { display: block; width: auto; min-width: 24px; object-fit: contain; height: 60px; max-width: 168px; border-radius: 12px; }",
    );
    expect(readout).toContain(
      ".rd-msg-img img { display: block; width: auto; height: auto; max-width: 240px; max-height: 240px; object-fit: contain; }",
    );
    expect(readout).not.toContain("object-fit: cover");
    expect(app).not.toContain("object-fit: cover");
    for (const kind of ["missing", "loading"]) {
      const rule = new RegExp(`\\.rd-msg-img\\.rd-msg-img--${kind}\\s*\\{([^}]*)\\}`).exec(readout)?.[1] ?? "";
      expect(rule, kind).toContain("width: 120px");
      expect(rule, kind).toContain("height: 120px");
    }
  });

  it("renders no body for an image-only message, and both parts when text is present", async () => {
    const bytes = pngBytes(640, 480, 41);
    await attachmentPut(bytesToBase64(bytes));
    const image = imageRefOf(bytes, "shot.png");
    const only = render(<UserMessage text="   " images={[image]} />);
    await waitFor(() => expect(only.container.querySelector(".rd-msg-imgs img")).toBeTruthy());
    expect(only.container.querySelector(".rd-msg-body")).toBeNull();
    only.unmount();

    const both = render(<UserMessage text="Look here" images={[image]} />);
    await waitFor(() => expect(both.container.querySelector(".rd-msg-imgs img")).toBeTruthy());
    expect(both.container.querySelector(".rd-msg-body")?.textContent).toContain("Look here");
    both.unmount();
  });

  it("keeps the composer expanded while the image picker is open, then focuses the editor", async () => {
    let resolvePick!: (value: AttachmentPickResult) => void;
    const pending = new Promise<AttachmentPickResult>((resolve) => {
      resolvePick = resolve;
    });
    vi.mocked(attachmentPick).mockReturnValueOnce(pending);
    renderApp();
    await openChat();
    const input = composerInput();
    fireEvent.focus(input);
    fireEvent.click(screen.getByRole("button", { name: "Add files" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /From your Mac/ }));
    fireEvent.blur(input, { relatedTarget: null });
    expect(screen.getByRole("button", { name: "Add files" })).toBeTruthy();

    await act(async () => {
      resolvePick({ files: [], errors: [] });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(document.activeElement).toBe(composerInput()));
  });

  it("adds the picked files that pass and reports the ones the picker refused", async () => {
    const bytes = pngBytes(640, 480, 42);
    vi.mocked(attachmentPick).mockResolvedValueOnce({
      files: [{ name: "ok.png", base64: bytesToBase64(bytes) }],
      errors: ["This image is over 20 MB."],
    });
    renderApp();
    await openChat();
    typeInComposer("hi");
    fireEvent.click(screen.getByRole("button", { name: "Add files" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /From your Mac/ }));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(document.querySelectorAll(".rd-attach")).toHaveLength(1));
    expect(screen.getByText("This image is over 20 MB.")).toBeTruthy();
  });
});

describe("stage 34 fix round: fit to the provider's maximum", () => {
  function anthropicImages(body: string): string[] {
    const parsed = JSON.parse(body) as {
      messages: Array<{
        content: string | Array<{ type?: string; source?: { data?: string } }>;
      }>;
    };
    const out: string[] = [];
    for (const message of parsed.messages) {
      if (!Array.isArray(message.content)) continue;
      for (const block of message.content) {
        if (block.type === "image" && block.source?.data) out.push(block.source.data);
      }
    }
    return out;
  }

  it("fits a large photo once, records the sent copy, and reuses it on the next send", async () => {
    const original = pngBytes(4000, 3000, 43);
    const target = fitSize(4000, 3000, "anthropic", "claude-opus-5-5", 1);
    if (!target) throw new Error("expected fit");
    encodeMock.mockImplementation(async (request: ImageEncodeRequest) => ({
      bytes: pngBytes(request.width, request.height, 44, 160),
      mediaType: request.format,
      ext: request.format === "image/jpeg" ? "jpg" : "png",
      width: request.width,
      height: request.height,
    }));
    const fitted = pngBytes(target.width, target.height, 44, 160);
    const fittedBase64 = bytesToBase64(fitted);
    const originalBase64 = bytesToBase64(original);
    const fake = fakeAnthropicSend();
    renderApp(makeDeps({ send: fake.send }));
    await openChat();
    await chooseModel(/Claude Opus 5\.5/);
    typeInComposer("Look");
    await pickImages([{ name: "phone.png", base64: originalBase64 }]);
    await waitFor(() => expect(document.querySelectorAll(".rd-attach")).toHaveLength(1));
    await sendCurrent();
    await allowMoveCard();
    await waitFor(() => expect(fake.bodies).toHaveLength(1));
    expect(encodeMock).toHaveBeenCalledTimes(1);
    expect(anthropicImages(fake.bodies[0] ?? "")).toEqual([fittedBase64]);

    await waitFor(() => expect(document.querySelector(".rd-msg-imgs img")).toBeTruthy());
    expect((document.querySelector(".rd-msg-imgs img") as HTMLImageElement).src).toBe(
      `data:image/png;base64,${originalBase64}`,
    );
    await waitFor(() => expect(document.querySelectorAll(".rd-rcpt-att")).toHaveLength(1));
    const cells = [...(document.querySelector(".rd-rcpt-att") as HTMLElement).children].map(
      (child) => child.textContent,
    );
    const lineText = cells.join(" ");
    expect(lineText).toContain(`sent as a ${target.width}px copy for Claude`);
    expect(lineText).toContain("4000×3000");
    expect(lineText).toContain(`${target.width}×${target.height}`);
    expect(lineText).toContain("160 B");
    expect(screen.getByTestId("request-body").textContent).toContain(
      `«grapple-image:${shaOf(fitted)}»`,
    );

    const chatWrite = [...mem.writes]
      .reverse()
      .find((write) => write.path.endsWith(".grapple.json") && write.contents.includes("phone.png"));
    expect(chatWrite).toBeTruthy();
    const saved = parseChat(chatWrite?.contents ?? "");
    expect(saved.ok).toBe(true);
    if (saved.ok) {
      const image = saved.chat.messages.find((message) => message.text === "Look")?.images?.[0];
      expect(image?.sha256).toBe(shaOf(original));
      expect(Object.values(image?.sent ?? {})).toEqual([
        {
          sha256: shaOf(fitted),
          ext: "png",
          mediaType: "image/png",
          bytes: 160,
          width: target.width,
          height: target.height,
        },
      ]);
    }

    typeInComposer("More");
    await sendCurrent();
    await waitFor(() => expect(fake.bodies).toHaveLength(2));
    expect(encodeMock).toHaveBeenCalledTimes(1);
    expect(anthropicImages(fake.bodies[1] ?? "")).toEqual([fittedBase64]);
  });
});

describe("stage 34: rule 72 still holds with images", () => {
  it("keeps both messages and their images when two tabs send in one chat", async () => {
    mem.seedFile(CHAT_PATH, readFileSync(V2, "utf8"));
    renderApp();

    await openChatFromHome("Chats", "Chat");
    await waitFor(() => expect(screen.getByText("Add a budget line of $500.")).toBeTruthy());

    fireEvent.contextMenu(
      [...document.querySelectorAll<HTMLElement>(".rd-row")].find((item) =>
        item.textContent?.includes("Make it shorter"),
      ) as HTMLElement,
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: "Open in new tab" }));
    await waitFor(() => expect(document.querySelectorAll(".rd-tab").length).toBeGreaterThanOrEqual(2));

    async function activeWorkspace(): Promise<HTMLElement> {
      return waitFor(() => {
        const found = screen
          .getAllByTestId("workspace")
          .find((panel) => panel.closest(".tab-panel")?.hasAttribute("hidden") === false);
        if (!found) throw new Error("No active workspace");
        return found;
      });
    }

    const bytesA = pngBytes(640, 480, 7);
    typeInComposer("With image A");
    await pickImages([{ name: "a.png", base64: bytesToBase64(bytesA) }]);
    await waitFor(() => expect(document.querySelectorAll(".rd-attach")).toHaveLength(1));
    await sendCurrent();
    await allowMoveCard();
    const movedChatPath = "Friday launch plan/Chat.grapple.json";
    await waitFor(() => expect(mem.has(movedChatPath)).toBe(true));
    await waitFor(() => {
      const parsed = parseChat(mem.read(movedChatPath));
      expect(parsed.ok && parsed.chat.messages.some((message) => message.text === "With image A")).toBe(
        true,
      );
    });

    const tabs = [...document.querySelectorAll<HTMLElement>(".rd-tab")];
    fireEvent.click(tabs[0] as HTMLElement);
    const mainWorkspace = await activeWorkspace();
    const mainInput = mainWorkspace.querySelector(".t-composer-input") as HTMLElement;
    fireEvent.focus(mainInput);
    const bytesB = pngBytes(640, 480, 8);
    typeInComposer("With image B");
    await pickImages([{ name: "b.png", base64: bytesToBase64(bytesB) }]);
    await waitFor(() => expect(document.querySelectorAll(".rd-attach")).toHaveLength(1));
    await sendCurrent();
    await waitFor(() => {
      const parsed = parseChat(mem.read(movedChatPath));
      if (!parsed.ok) throw new Error("bad chat");
      const a = parsed.chat.messages.find((message) => message.text === "With image A");
      const b = parsed.chat.messages.find((message) => message.text === "With image B");
      expect(a?.images?.map((image) => image.name)).toEqual(["a.png"]);
      expect(b?.images?.map((image) => image.name)).toEqual(["b.png"]);
    });
    expect(stashed.has(`${shaOf(bytesA)}.png`)).toBe(true);
    expect(stashed.has(`${shaOf(bytesB)}.png`)).toBe(true);
  });
});
