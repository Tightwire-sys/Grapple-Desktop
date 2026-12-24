/**
 * The top row's tabs, as data. One tab is one chat or one New tab page. The
 * active tab may also be Home, which is no tab at all. Pure: it knows paths
 * and titles, never messages, drafts or receipts.
 */

import { titleFromFileName } from "./chat-file";
import { CHATS_FOLDER } from "./config";
import { baseName, parentOf } from "./paths";
import { isRecord } from "./is-record";

export type Tab =
  | {
      kind: "chat";
      id: string;
      path: string | null;
      dir: string;
      title: string;
      /** The open thread, omitted for main. */
      thread?: string;
      /** The file open in this tab's right pane, if any. */
      file?: string;
    }
  | { kind: "new"; id: string };

export interface TabsState {
  tabs: Tab[];
  /** null means Home is showing. */
  activeId: string | null;
}

interface OpenOptions {
  /** Open in a new tab even when the active one could be replaced. */
  newTab?: boolean;
  /** The active tab's reply is still streaming, so it must not be replaced. */
  activeBusy?: boolean;
  /** Open a particular thread of the chat; omitted means the chat's main thread. */
  thread?: string;
}

let counter = 0;

function nextId(prefix: string): string {
  counter += 1;
  return `${prefix}:${counter}`;
}

function chatTitle(path: string): string {
  return titleFromFileName(baseName(path));
}

function pathInside(path: string, from: string): boolean {
  return path === from || path.startsWith(`${from}/`);
}

function activeIndex(state: TabsState): number {
  if (state.activeId === null) return -1;
  return state.tabs.findIndex((tab) => tab.id === state.activeId);
}

/** Insert a tab right after the active one; Home sits at the first position. */
function insertAfterActive(state: TabsState, tab: Tab): TabsState {
  const index = activeIndex(state);
  const at = index === -1 ? 0 : index + 1;
  const tabs = [...state.tabs.slice(0, at), tab, ...state.tabs.slice(at)];
  return { tabs, activeId: tab.id };
}

function replaceActive(state: TabsState, tab: Tab): TabsState {
  const index = activeIndex(state);
  if (index === -1) return insertAfterActive(state, tab);
  return {
    tabs: state.tabs.map((item, at) => (at === index ? tab : item)),
    activeId: tab.id,
  };
}

function appendTab(state: TabsState, tab: Tab): TabsState {
  return { tabs: [...state.tabs, tab], activeId: tab.id };
}

export function defaultTabs(): TabsState {
  return { tabs: [], activeId: null };
}

function chatTab(path: string, thread?: string): Tab {
  return {
    kind: "chat",
    id: nextId("chat"),
    path,
    dir: parentOf(path),
    title: chatTitle(path),
    ...(thread !== undefined ? { thread } : {}),
  };
}

export function openChat(state: TabsState, path: string, options: OpenOptions = {}): TabsState {
  const thread = options.thread;
  const existing = state.tabs.find(
    (tab) => tab.kind === "chat" && tab.path === path && tab.thread === thread,
  );
  if (existing) return { ...state, activeId: existing.id };

  const tab = chatTab(path, thread);
  const newTab = options.newTab === true || state.activeId === null || options.activeBusy === true;
  return newTab ? insertAfterActive(state, tab) : replaceActive(state, tab);
}

/** A new, unsaved chat appends at the far right. */
export function newChat(state: TabsState, dir: string): TabsState {
  return appendTab(state, {
    kind: "chat",
    id: nextId("chat"),
    path: null,
    dir,
    title: "New chat",
  });
}

/** A New tab page appends at the far right. */
export function newPage(state: TabsState): TabsState {
  return appendTab(state, { kind: "new", id: nextId("new") });
}

/** Starting a chat from an active New tab page turns that page into the chat in place. */
export function newChatFromPage(state: TabsState, dir: string): TabsState {
  const index = activeIndex(state);
  const active = index === -1 ? undefined : state.tabs[index];
  if (!active || active.kind !== "new") return newChat(state, dir);
  const tab: Tab = { kind: "chat", id: active.id, path: null, dir, title: "New chat" };
  return {
    tabs: state.tabs.map((item, at) => (at === index ? tab : item)),
    activeId: tab.id,
  };
}

export function closeTab(state: TabsState, id: string): TabsState {
  const index = state.tabs.findIndex((tab) => tab.id === id);
  if (index === -1) return state;
  const tabs = state.tabs.filter((tab) => tab.id !== id);
  if (state.activeId !== id) return { tabs, activeId: state.activeId };
  const right = tabs[index];
  const left = tabs[index - 1];
  return { tabs, activeId: right?.id ?? left?.id ?? null };
}

export function moveTab(state: TabsState, id: string, toIndex: number): TabsState {
  const from = state.tabs.findIndex((tab) => tab.id === id);
  if (from === -1) return state;
  const tabs = [...state.tabs];
  const [tab] = tabs.splice(from, 1);
  if (!tab) return state;
  const at = Math.max(0, Math.min(tabs.length, toIndex));
  tabs.splice(at, 0, tab);
  return { ...state, tabs };
}

export function displayTitle(tab: Tab): string {
  if (tab.kind === "new") return "New tab";
  return tab.title;
}

/** A rename or move updates every tab whose path is the item or lies inside it. */
export function renamePath(state: TabsState, from: string, to: string): TabsState {
  if (from === to || from.length === 0) return state;
  const tabs = state.tabs.map((tab): Tab => {
    if (tab.kind === "new") return tab;
    let next: Tab = tab;
    if (tab.path !== null && pathInside(tab.path, from)) {
      const path = `${to}${tab.path.slice(from.length)}`;
      next = { ...next, path, dir: parentOf(path), title: chatTitle(path) };
    }
    if (tab.file !== undefined && pathInside(tab.file, from)) {
      next = { ...next, file: `${to}${tab.file.slice(from.length)}` };
    }
    return next;
  });
  return { ...state, tabs };
}

/** Closing the tabs of a chat or folder moved to the Trash, with closeTab's rules. */
export function removePath(state: TabsState, path: string): TabsState {
  const removed = new Set(
    state.tabs
      .filter((tab) => tab.kind === "chat" && tab.path !== null && pathInside(tab.path, path))
      .map((tab) => tab.id),
  );
  if (removed.size === 0) return state;
  const tabs = state.tabs
    .filter((tab) => !removed.has(tab.id))
    .map((tab): Tab => {
      if (tab.kind !== "chat" || tab.file === undefined || !pathInside(tab.file, path)) {
        return tab;
      }
      const { file: _file, ...rest } = tab;
      return rest;
    });
  if (state.activeId === null || !removed.has(state.activeId)) {
    return { tabs, activeId: state.activeId };
  }
  const index = state.tabs.findIndex((tab) => tab.id === state.activeId);
  const right = state.tabs.slice(index + 1).find((tab) => !removed.has(tab.id));
  const left = [...state.tabs.slice(0, index)].reverse().find((tab) => !removed.has(tab.id));
  return { tabs, activeId: right?.id ?? left?.id ?? null };
}

/** The folder that holds a chat; a chat left at the root reads ~. */
export function tabLabel(path: string | null, dir: string): string {
  const folder = path === null ? dir : parentOf(path);
  if (folder.length === 0) return "~";
  return baseName(folder);
}

/** The top-level folder a path belongs to. A root item belongs to "". */
export function projectOf(path: string): string {
  const parts = path.split("/").filter((part) => part.length > 0);
  if (parts.length <= 1) return "";
  if (parts[0] === CHATS_FOLDER && parts.length >= 3) {
    return `${CHATS_FOLDER}/${parts[1] ?? ""}`;
  }
  return parts[0] ?? "";
}

/** The project folder that holds a chat's directory. */
export function projectFolderOf(dir: string): string {
  if (dir.length === 0) return "";
  return projectOf(`${dir}/_`);
}

interface SavedTab {
  kind: "chat" | "new";
  path?: string;
  dir?: string;
  thread?: string;
  file?: string;
}

interface SavedState {
  version: 1;
  active: number | null;
  tabs: SavedTab[];
}

export function serializeTabs(state: TabsState): string {
  const saved: SavedState = {
    version: 1,
    active: activeIndex(state) === -1 ? null : activeIndex(state),
    tabs: state.tabs.map((tab): SavedTab => {
      if (tab.kind === "new") return { kind: "new" };
      const thread = tab.thread;
      const file = tab.file;
      if (tab.path === null) {
        return {
          kind: "chat",
          dir: tab.dir,
          ...(thread === undefined ? {} : { thread }),
          ...(file === undefined ? {} : { file }),
        };
      }
      return {
        kind: "chat",
        path: tab.path,
        ...(thread === undefined ? {} : { thread }),
        ...(file === undefined ? {} : { file }),
      };
    }),
  };
  return JSON.stringify(saved);
}

export function parseTabs(text: string): TabsState {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return defaultTabs();
  }
  if (!isRecord(parsed) || parsed.version !== 1) return defaultTabs();
  if (!Array.isArray(parsed.tabs)) return defaultTabs();
  if (parsed.active !== null && typeof parsed.active !== "number") return defaultTabs();
  if (
    typeof parsed.active === "number" &&
    (!Number.isInteger(parsed.active) || parsed.active < 0 || parsed.active >= parsed.tabs.length)
  ) {
    return defaultTabs();
  }

  const tabs: Array<{ tab: Tab; savedIndex: number }> = [];
  for (let index = 0; index < parsed.tabs.length; index += 1) {
    const entry: unknown = parsed.tabs[index];
    if (!isRecord(entry)) return defaultTabs();
    if (entry.kind === "note") continue;
    if (entry.kind === "new") {
      tabs.push({ tab: { kind: "new", id: nextId("new") }, savedIndex: index });
      continue;
    }
    if (entry.kind === "chat") {
      if (entry.thread !== undefined && (typeof entry.thread !== "string" || entry.thread.length === 0)) {
        return defaultTabs();
      }
      if (entry.file !== undefined && (typeof entry.file !== "string" || entry.file.length === 0)) {
        return defaultTabs();
      }
      if (typeof entry.path === "string" && entry.path.length > 0) {
        tabs.push({
          tab: {
            ...chatTab(entry.path, entry.thread),
            ...(entry.file === undefined ? {} : { file: entry.file }),
          },
          savedIndex: index,
        });
        continue;
      }
      if (typeof entry.dir === "string") {
        tabs.push({
          tab: {
            kind: "chat",
            id: nextId("chat"),
            path: null,
            dir: entry.dir,
            title: "New chat",
            ...(entry.thread !== undefined ? { thread: entry.thread } : {}),
            ...(entry.file === undefined ? {} : { file: entry.file }),
          },
          savedIndex: index,
        });
        continue;
      }
      return defaultTabs();
    }
    return defaultTabs();
  }

  if (tabs.length === 0) return defaultTabs();
  const activeEntry =
    typeof parsed.active === "number"
      ? tabs.find((item) => item.savedIndex === parsed.active)
      : undefined;
  return { tabs: tabs.map((item) => item.tab), activeId: activeEntry?.tab.id ?? null };
}
