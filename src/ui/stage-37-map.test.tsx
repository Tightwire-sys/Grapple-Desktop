// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { parseChat } from "../core/chat-file";
import type { ChatFile } from "../core/chat-file";
import { threadMap } from "../core/thread-map";
import ThreadsPane from "./workspace/ThreadsPane";
import { WorkspaceContext } from "./workspace/workspace-context";
import type { WorkspaceContextValue } from "./workspace/workspace-context";

const V2 = `${process.cwd()}/tests/fixtures/chat-v2-branched.grapple.json`;

function loadChat(): ChatFile {
  const parsed = parseChat(readFileSync(V2, "utf8"));
  if (!parsed.ok) throw new Error(parsed.error.message);
  return parsed.chat;
}

function contextFor(chat: ChatFile, openThreadId: string): WorkspaceContextValue {
  const noop = vi.fn();
  return {
    dir: "Chats",
    libraryRev: 0,
    ops: {
      bumpLibrary: noop,
      waitForWrites: async () => {},
      openSettings: noop,
      registerStop: noop,
      onOpenPath: noop,
      setOpenPaths: noop,
      trashCloser: { current: null },
    } as unknown as WorkspaceContextValue["ops"],
    trackWrite: noop,
    activePath: "Chats/Chat.grapple.json",
    openPaths: [],
    selectedReceipt: null,
    chatView: { chat, openThreadId, draftFrom: null },
    receiptVisible: false,
    onCloseReceipt: noop,
    memoryOff: false,
    setMemoryOff: noop,
    onChatView: noop,
    selectThread: noop,
    openThreadInNewTab: noop,
    promoteThread: async () => null,
    removeThread: async () => null,
    renameThread: async () => null,
    todayRev: 0,
    initialModel: { provider: "demo", id: "grapple-demo" },
    noProviderConnected: false,
    recent: [],
    onOpenPath: noop,
    onNewChat: noop,
    onRevealInHome: noop,
    onRevealFolder: noop,
    onOpenSettings: noop,
    onChatTitle: noop,
    onChatSaved: noop,
    onChatReceipt: noop,
    onChatActive: noop,
    onOpenReceipt: noop,
    onReplySettled: noop,
    pressedReceiptId: null,
    onReplyFinished: noop,
    onReceiptPressed: noop,
    onChatModel: noop,
    onModelChosen: noop,
    onBusy: noop,
    onNeedsYou: noop,
    onRecentTouch: noop,
  };
}

class MockResizeObserver {
  static instances: MockResizeObserver[] = [];
  callback: ResizeObserverCallback;
  target: Element | null = null;
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    MockResizeObserver.instances.push(this);
  }
  observe(target: Element): void {
    this.target = target;
  }
  unobserve(): void {}
  disconnect(): void {}
  trigger(): void {
    if (!this.target) return;
    this.callback(
      [{ target: this.target } as ResizeObserverEntry],
      this as unknown as ResizeObserver,
    );
  }
}

let mapClientWidth = 0;
let originalObserver: typeof ResizeObserver;

function renderPane(chat: ChatFile, openThreadId = "main") {
  return render(
    <WorkspaceContext.Provider value={contextFor(chat, openThreadId)}>
      <ThreadsPane />
    </WorkspaceContext.Provider>,
  );
}

beforeEach(() => {
  MockResizeObserver.instances = [];
  mapClientWidth = 0;
  originalObserver = globalThis.ResizeObserver;
  globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return this.classList.contains("rd-tmap") ? mapClientWidth : 0;
    },
  });
});

afterEach(() => {
  cleanup();
  globalThis.ResizeObserver = originalObserver;
  delete (HTMLElement.prototype as { clientWidth?: unknown }).clientWidth;
  vi.clearAllMocks();
});

function resize(nextWidth: number): void {
  mapClientWidth = nextWidth;
  act(() => {
    for (const observer of MockResizeObserver.instances) observer.trigger();
  });
}

describe("stage 37 Part C: thread map names", () => {
  it("shows names from the 64px room threshold and hides them below it", async () => {
    const chat = loadChat();
    const mapWidth = threadMap(chat, "main").width;
    mapClientWidth = mapWidth + 24 + 63;
    const { container } = renderPane(chat);
    const map = container.querySelector(".rd-tmap") as HTMLElement;
    expect(container.querySelector(".rd-tmap-label")).toBeNull();
    expect(map.classList.contains("has-labels")).toBe(false);

    resize(mapWidth + 24 + 64);
    await waitFor(() => expect(container.querySelectorAll(".rd-tmap-label")).toHaveLength(2));
    expect(map.classList.contains("has-labels")).toBe(true);

    const labels = [...container.querySelectorAll<HTMLElement>(".rd-tmap-label")];
    expect(labels.map((label) => label.textContent)).toEqual(["main", "Make it shorter"]);
    expect(labels.map((label) => label.getAttribute("aria-hidden"))).toEqual(["true", "true"]);
    expect(labels[0]?.getAttribute("aria-current")).toBe("true");
    expect(labels[1]?.getAttribute("aria-current")).toBeNull();
    expect(labels[0]?.style.left).toBe(`${12 + mapWidth + 4}px`);

    // The hover tip is off while names show.
    const ring = container.querySelector<HTMLElement>(".rd-tmap-node");
    expect(ring).toBeTruthy();
    fireEvent.mouseEnter(ring!);
    fireEvent.focus(ring!);
    expect(container.querySelector(".rd-tmap-tip")).toBeNull();

    resize(mapWidth + 24 + 63);
    await waitFor(() => expect(container.querySelector(".rd-tmap-label")).toBeNull());
    expect(map.classList.contains("has-labels")).toBe(false);
    fireEvent.mouseEnter(ring!);
    expect(container.querySelector(".rd-tmap-tip")?.textContent).toBe("main");

    // Resizing wider again brings the names back live.
    resize(mapWidth + 24 + 64);
    await waitFor(() => expect(container.querySelectorAll(".rd-tmap-label")).toHaveLength(2));
  });

  it("truncates each name to the room left, at most 220px, and draws the dotted leader", async () => {
    const chat = loadChat();
    const mapWidth = threadMap(chat, "main").width;
    mapClientWidth = mapWidth + 24 + 100;
    const { container } = renderPane(chat);
    await waitFor(() => expect(container.querySelectorAll(".rd-tmap-label")).toHaveLength(2));
    const label = container.querySelector<HTMLElement>(".rd-tmap-label");
    expect(label?.style.getPropertyValue("--label-max")).toBe("92px");

    const leaders = [...container.querySelectorAll<SVGRectElement>("svg .rd-tmap-lead")];
    expect(leaders.length).toBeGreaterThan(0);
    const byRow = new Map<string, number[]>();
    for (const rect of leaders) {
      const y = rect.getAttribute("y") ?? "";
      const xs = byRow.get(y) ?? [];
      xs.push(Number(rect.getAttribute("x")));
      byRow.set(y, xs);
    }
    for (const xs of byRow.values()) {
      for (let index = 1; index < xs.length; index += 1) {
        expect(xs[index]! - xs[index - 1]!).toBe(4);
      }
    }
    expect(leaders.every((rect) => rect.getAttribute("width") === "2")).toBe(true);
    expect(leaders.every((rect) => rect.getAttribute("height") === "1")).toBe(true);

    resize(mapWidth + 24 + 500);
    await waitFor(() =>
      expect(
        container.querySelector<HTMLElement>(".rd-tmap-label")?.style.getPropertyValue("--label-max"),
      ).toBe("220px"),
    );

    const css = readFileSync(`${process.cwd()}/src/ui/styles/readout.css`, "utf8");
    const labelRule = /\.rd-tmap-label\s*\{([\s\S]*?)\}/.exec(css)?.[1] ?? "";
    expect(labelRule).toContain("text-overflow: ellipsis");
    expect(labelRule).toContain("max-width: var(--label-max");
  });

  it("keeps the open thread's label and current mark in sync", async () => {
    const chat = loadChat();
    const mapWidth = threadMap(chat, "main").width;
    mapClientWidth = mapWidth + 24 + 300;
    const { container } = renderPane(chat, "thread-make-it-shorter");
    await waitFor(() => expect(container.querySelectorAll(".rd-tmap-label")).toHaveLength(2));
    const labels = [...container.querySelectorAll<HTMLElement>(".rd-tmap-label")];
    expect(labels.map((label) => label.getAttribute("aria-current"))).toEqual([null, "true"]);
    expect(screen.getByText("Make it shorter", { selector: ".rd-tmap-open-name .rd-ovf-in" })).toBeTruthy();
  });
});
