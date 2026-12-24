// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { $getRoot, $getSelection, $isRangeSelection } from "lexical";
import RichEditor from "./RichEditor";
import { composerRegistry } from "./editor-registry";

function selectionState(): {
  range: boolean;
  collapsed: boolean;
  inRoot: boolean;
  atEnd: boolean;
} {
  const editor = composerRegistry().editor;
  return editor.getEditorState().read(() => {
    const selection = $getSelection();
    if (!$isRangeSelection(selection)) {
      return { range: false, collapsed: false, inRoot: false, atEnd: false };
    }
    const root = $getRoot();
    const node = selection.anchor.getNode();
    const inRoot = node === root || root.isParentOf(node);
    let atEnd = false;
    if (inRoot) {
      if (node === root) {
        atEnd = selection.anchor.offset === root.getChildrenSize();
      } else {
        const last = root.getLastDescendant();
        atEnd =
          node === last && selection.anchor.offset === node.getTextContentSize();
      }
    }
    return { range: true, collapsed: selection.isCollapsed(), inRoot, atEnd };
  });
}

afterEach(cleanup);

describe("stage 40: the caret after a reply", () => {
  it("restores a collapsed selection at the end when disabled goes true then false", async () => {
    const props = { value: "Draft", onChange: () => {}, onSubmit: () => {}, ariaLabel: "Message" };
    const { rerender } = render(<RichEditor {...props} disabled={false} />);
    const input = document.querySelector(".t-composer-input") as HTMLElement;
    await act(async () => {
      input.focus();
      composerRegistry().handle.focus("start");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(selectionState()).toMatchObject({ range: true, collapsed: true, inRoot: true });
    expect(selectionState().atEnd).toBe(false);

    rerender(<RichEditor {...props} disabled={true} />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    rerender(<RichEditor {...props} disabled={false} />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(selectionState()).toEqual({
      range: true,
      collapsed: true,
      inRoot: true,
      atEnd: true,
    });
  });
});
