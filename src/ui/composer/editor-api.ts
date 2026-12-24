import {
  $createParagraphNode,
  $getRoot,
  $getSelection,
  $isRangeSelection,
  $isTextNode,
  $selectAll,
  type LexicalEditor,
} from "lexical";

/** Test-only typing that goes through the editor's own update path and shortcuts. */
export function typeIntoEditor(editor: LexicalEditor, text: string, replace: boolean): void {
  if (replace) {
    editor.update(
      () => {
        $getRoot().clear();
        const paragraph = $createParagraphNode();
        $getRoot().append(paragraph);
        paragraph.selectStart();
        const selection = $getSelection();
        if ($isRangeSelection(selection)) selection.setFormat(0);
      },
      { discrete: true },
    );
  }

  for (const character of text) {
    editor.update(
      () => {
        const selection = $getSelection();
        if (!$isRangeSelection(selection)) return;
        if (character === "\n") selection.insertParagraph();
        else selection.insertText(character);
      },
      { discrete: true },
    );
  }

  // Typing leaves the caret at the end of what was typed.
  editor.update(
    () => {
      $getRoot().selectEnd();
    },
    { discrete: true },
  );
}

export function selectAllInEditor(editor: LexicalEditor): void {
  editor.update(
    () => {
      $selectAll();
    },
    { discrete: true },
  );
}

/** Test-only: place the caret at an offset in the editor's first text node. */
export function placeCaretInEditor(editor: LexicalEditor, offset: number): void {
  editor.update(
    () => {
      const node = $getRoot().getAllTextNodes()[0];
      if (node && $isTextNode(node)) node.select(offset, offset);
    },
    { discrete: true },
  );
}

/** Test-only: read the editor's text nodes and whether each is unmergeable. */
export function editorTextNodes(
  editor: LexicalEditor,
): { text: string; unmergeable: boolean }[] {
  return editor.getEditorState().read(() =>
    $getRoot()
      .getAllTextNodes()
      .map((node) => ({
        text: node.getTextContent(),
        unmergeable: node.isUnmergeable(),
      })),
  );
}

/** Test-only: type at the editor's current selection without moving it to the end. */
export function insertAtCaretInEditor(editor: LexicalEditor, text: string): void {
  editor.update(
    () => {
      const selection = $getSelection();
      if ($isRangeSelection(selection)) selection.insertText(text);
    },
    { discrete: true },
  );
}

/** Test-only: change the live dictation node the way a person editing it would. */
export function editLiveInEditor(editor: LexicalEditor, text: string): void {
  editor.update(
    () => {
      const node = $getRoot()
        .getAllTextNodes()
        .find((item) => item.isUnmergeable());
      if (node) node.setTextContent(text);
    },
    { discrete: true },
  );
}
