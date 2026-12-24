import { afterEach, describe, expect, it, vi } from "vitest";

const webview = vi.hoisted(() => ({
  handler: null as ((event: { payload: unknown }) => void) | null,
  unlisten: vi.fn(async () => {}),
}));

vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: (handler: (event: { payload: unknown }) => void) => {
      webview.handler = handler;
      return Promise.resolve(webview.unlisten);
    },
  }),
}));

import { onNativeDragDrop } from "./drag-drop";

afterEach(() => {
  vi.clearAllMocks();
});

describe("the native drag-drop wrapper", () => {
  it("forwards each payload and returns the unlisten function", async () => {
    const received: unknown[] = [];
    const unlisten = await onNativeDragDrop((event) => received.push(event));
    expect(webview.handler).toBeTypeOf("function");
    const payload = { type: "enter", paths: ["/tmp/a"], position: { x: 10, y: 20 } };
    webview.handler?.({ payload });
    expect(received).toEqual([payload]);
    unlisten();
    expect(webview.unlisten).toHaveBeenCalledTimes(1);
  });
});
