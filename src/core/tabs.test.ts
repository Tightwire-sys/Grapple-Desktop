import { describe, expect, it } from "vitest";
import {
  closeTab,
  defaultTabs,
  moveTab,
  newChat,
  newChatFromPage,
  newPage,
  openChat,
  parseTabs,
  removePath,
  renamePath,
  serializeTabs,
  tabLabel,
  type TabsState,
} from "./tabs";

function chatPaths(state: TabsState): Array<string | null> {
  return state.tabs.map((tab) => (tab.kind === "chat" ? tab.path : tab.kind));
}

function ids(state: TabsState): string[] {
  return state.tabs.map((tab) => tab.id);
}

describe("opening a chat", () => {
  it("switches to an already open chat and never makes a second tab", () => {
    let state = openChat(defaultTabs(), "Alpha/One.grapple.json");
    state = openChat(state, "Alpha/Two.grapple.json", { newTab: true });
    const second = state.activeId;

    state = openChat(state, "Alpha/One.grapple.json", { newTab: true });

    expect(state.tabs).toHaveLength(2);
    expect(state.activeId).not.toBe(second);
    expect(state.tabs.filter((tab) => tab.kind === "chat" && tab.path === "Alpha/One.grapple.json"))
      .toHaveLength(1);
    expect(state.tabs.find((tab) => tab.id === state.activeId)?.kind).toBe("chat");
  });

  it("replaces what the active tab shows on a plain open", () => {
    let state = openChat(defaultTabs(), "Alpha/One.grapple.json");
    state = openChat(state, "Alpha/Two.grapple.json");

    expect(state.tabs).toHaveLength(1);
    expect(chatPaths(state)).toEqual(["Alpha/Two.grapple.json"]);
  });

  it("opens a new tab right after the active one for newTab", () => {
    let state = openChat(defaultTabs(), "Alpha/One.grapple.json");
    state = openChat(state, "Alpha/Two.grapple.json", { newTab: true });
    state = openChat(state, "Alpha/Three.grapple.json", { newTab: true });

    expect(chatPaths(state)).toEqual([
      "Alpha/One.grapple.json",
      "Alpha/Two.grapple.json",
      "Alpha/Three.grapple.json",
    ]);
    expect(chatPaths(state)[1]).toBe("Alpha/Two.grapple.json");
  });

  it("opens a new tab when Home is showing", () => {
    let state = openChat(defaultTabs(), "Alpha/One.grapple.json", { newTab: true });
    state = { ...state, activeId: null };
    state = openChat(state, "Alpha/Two.grapple.json");

    expect(state.tabs).toHaveLength(2);
    expect(chatPaths(state)[0]).toBe("Alpha/Two.grapple.json");
  });

  it("opens a new tab when the active tab's reply is still streaming", () => {
    let state = openChat(defaultTabs(), "Alpha/One.grapple.json");
    const first = state.activeId;
    state = openChat(state, "Alpha/Two.grapple.json", { activeBusy: true });

    expect(state.tabs).toHaveLength(2);
    expect(state.tabs.some((tab) => tab.id === first)).toBe(true);
    expect(chatPaths(state)).toEqual(["Alpha/One.grapple.json", "Alpha/Two.grapple.json"]);
  });

});

describe("new chats", () => {
  it("appends a new unsaved chat at the far right", () => {
    let state = openChat(defaultTabs(), "Alpha/One.grapple.json");
    state = openChat(state, "Alpha/Two.grapple.json", { newTab: true });
    state = { ...state, activeId: state.tabs[0]?.id ?? null };
    state = newChat(state, "Alpha");

    expect(state.tabs).toHaveLength(3);
    const tab = state.tabs[2];
    expect(tab).toMatchObject({ kind: "chat", path: null, dir: "Alpha", title: "New chat" });
    expect(state.activeId).toBe(tab?.id);
  });

  it("turns an active New tab page into the chat in place", () => {
    let state = openChat(defaultTabs(), "Alpha/One.grapple.json");
    state = newPage(state);
    const pageId = state.activeId;
    state = newChatFromPage(state, "Alpha");

    expect(state.tabs).toHaveLength(2);
    expect(state.tabs[1]).toMatchObject({
      kind: "chat",
      id: pageId,
      path: null,
      dir: "Alpha",
      title: "New chat",
    });
    expect(state.activeId).toBe(pageId);
  });

  it("appends a New tab page at the far right", () => {
    let state = openChat(defaultTabs(), "Alpha/One.grapple.json");
    state = openChat(state, "Alpha/Two.grapple.json", { newTab: true });
    state = { ...state, activeId: state.tabs[0]?.id ?? null };
    state = newPage(state);

    expect(state.tabs.map((tab) => tab.kind)).toEqual(["chat", "chat", "new"]);
    expect(state.activeId).toBe(state.tabs[2]?.id);
  });
});

describe("closing tabs", () => {
  it("activates the right neighbor, then the left one, then Home", () => {
    let state = openChat(defaultTabs(), "Alpha/One.grapple.json");
    state = openChat(state, "Alpha/Two.grapple.json", { newTab: true });
    state = openChat(state, "Alpha/Three.grapple.json", { newTab: true });

    const [one, two, three] = ids(state);
    const atTwo = { ...state, activeId: two ?? null };
    const afterTwo = closeTab(atTwo, two ?? "");
    expect(afterTwo.activeId).toBe(three);

    const atThree = { ...state, activeId: three ?? null };
    expect(closeTab(atThree, three ?? "").activeId).toBe(two);

    const onlyOne = openChat(defaultTabs(), "Alpha/One.grapple.json");
    expect(closeTab(onlyOne, ids(onlyOne)[0] ?? "").activeId).toBeNull();
    expect(one).toBeTruthy();
  });
});

describe("moving tabs", () => {
  it("reorders the tabs", () => {
    let state = openChat(defaultTabs(), "Alpha/One.grapple.json");
    state = openChat(state, "Alpha/Two.grapple.json", { newTab: true });
    state = openChat(state, "Alpha/Three.grapple.json", { newTab: true });
    const [one, two, three] = ids(state);

    const moved = moveTab(state, three ?? "", 0);
    expect(ids(moved)).toEqual([three, one, two]);
  });
});

describe("renaming and moving paths", () => {
  it("updates a chat's path and title", () => {
    const state = openChat(defaultTabs(), "Alpha/Old.grapple.json");
    const next = renamePath(state, "Alpha/Old.grapple.json", "Alpha/New.grapple.json");
    const tab = next.tabs[0];

    expect(tab).toMatchObject({ kind: "chat", path: "Alpha/New.grapple.json", title: "New" });
  });

  it("updates both chats inside a renamed folder", () => {
    let state = openChat(defaultTabs(), "Alpha/One.grapple.json");
    state = openChat(state, "Alpha/Two.grapple.json", { newTab: true });
    state = openChat(state, "Alpha/Sub/Three.grapple.json", { newTab: true });

    const next = renamePath(state, "Alpha", "Beta");
    expect(chatPaths(next)).toEqual([
      "Beta/One.grapple.json",
      "Beta/Two.grapple.json",
      "Beta/Sub/Three.grapple.json",
    ]);
    expect(next.tabs.map((tab) => (tab.kind === "chat" ? tab.dir : ""))).toEqual([
      "Beta",
      "Beta",
      "Beta/Sub",
    ]);
  });
});

describe("removing a path", () => {
  it("closes the tabs of a folder moved to the Trash", () => {
    let state = openChat(defaultTabs(), "Alpha/One.grapple.json");
    state = openChat(state, "Alpha/Sub/Two.grapple.json", { newTab: true });
    state = openChat(state, "Beta/Three.grapple.json", { newTab: true });
    const alphaIndex = state.tabs.findIndex(
      (tab) => tab.kind === "chat" && tab.path === "Alpha/One.grapple.json",
    );
    state = { ...state, activeId: state.tabs[alphaIndex]?.id ?? null };

    const next = removePath(state, "Alpha");

    expect(chatPaths(next)).toEqual(["Beta/Three.grapple.json"]);
    expect(next.activeId).toBe(next.tabs[0]?.id);
  });
});

describe("labels", () => {
  it("names the folder that holds the chat", () => {
    expect(tabLabel("Loose.grapple.json", "")).toBe("~");
    expect(tabLabel("Alpha/One.grapple.json", "Alpha")).toBe("Alpha");
    expect(tabLabel("Alpha/Sub/One.grapple.json", "Alpha/Sub")).toBe("Sub");
    expect(tabLabel(null, "Alpha/Sub")).toBe("Sub");
  });
});

describe("saving tabs", () => {
  it("round-trips tabs, their order and the active tab", () => {
    let state = openChat(defaultTabs(), "Alpha/One.grapple.json");
    state = openChat(state, "Alpha/Two.grapple.json", { newTab: true });
    state = newChat(state, "Beta");
    state = { ...state, activeId: state.tabs[1]?.id ?? null };

    const restored = parseTabs(serializeTabs(state));

    expect(restored.tabs).toHaveLength(3);
    expect(restored.tabs[0]).toMatchObject({ kind: "chat", path: "Alpha/One.grapple.json" });
    expect(restored.tabs[2]).toMatchObject({ kind: "chat", path: null, dir: "Beta" });
    expect(restored.activeId).toBe(restored.tabs[1]?.id);
  });

  it("keeps Home as the active position", () => {
    const state = openChat(defaultTabs(), "Alpha/One.grapple.json");
    const restored = parseTabs(serializeTabs({ ...state, activeId: null }));
    expect(restored.activeId).toBeNull();
  });

  it("keeps a side thread whose id is main separate from an omitted main thread", () => {
    let state = openChat(defaultTabs(), "Alpha/One.grapple.json");
    state = openChat(state, "Alpha/One.grapple.json", { newTab: true, thread: "main" });
    expect(state.tabs).toHaveLength(2);
    const mainTab = state.tabs.find((tab) => tab.kind === "chat" && tab.thread === undefined);
    const sideTab = state.tabs.find((tab) => tab.kind === "chat" && tab.thread === "main");
    expect(mainTab).toBeTruthy();
    expect(sideTab).toBeTruthy();
    expect(mainTab?.id).not.toBe(sideTab?.id);
    const restored = parseTabs(serializeTabs(state));
    expect(restored.tabs.map((tab) => (tab.kind === "chat" ? tab.thread : null))).toEqual([
      undefined,
      "main",
    ]);
  });

  it("returns the default state for anything it does not understand", () => {
    for (const text of [
      "",
      "not json",
      "{}",
      '{"version":2,"active":null,"tabs":[]}',
      '{"version":1,"active":0,"tabs":[{"kind":"chat"}]}',
      '{"version":1,"active":5,"tabs":[]}',
    ]) {
      expect(parseTabs(text)).toEqual({ tabs: [], activeId: null });
    }
  });

  it("round-trips the open file of a chat tab", () => {
    let state = openChat(defaultTabs(), "Alpha/One.grapple.json");
    state = {
      ...state,
      tabs: state.tabs.map((tab) =>
        tab.kind === "chat" ? { ...tab, file: "Alpha/notes.md" } : tab,
      ),
    };
    const restored = parseTabs(serializeTabs(state));
    expect(restored.tabs[0]).toMatchObject({ kind: "chat", file: "Alpha/notes.md" });
  });

  it("drops a saved note tab", () => {
    const saved = '{"version":1,"active":0,"tabs":[{"kind":"chat","path":"Alpha/One.grapple.json"},{"kind":"note","path":"Alpha/about.md"}]}';
    const restored = parseTabs(saved);
    expect(restored.tabs).toHaveLength(1);
    expect(restored.tabs[0]?.kind).toBe("chat");
    expect(restored.activeId).toBe(restored.tabs[0]?.id ?? null);
    const onlyNote = '{"version":1,"active":0,"tabs":[{"kind":"note","path":"Alpha/about.md"}]}';
    expect(parseTabs(onlyNote)).toEqual({ tabs: [], activeId: null });
  });
});
