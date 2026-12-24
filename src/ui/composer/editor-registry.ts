import type { LexicalEditor } from "lexical";
import type { RichEditorHandle } from "./RichEditor";

interface ComposerRegistry {
  editor: LexicalEditor;
  handle: RichEditorHandle;
}

let current: ComposerRegistry | null = null;

export function registerComposer(editor: LexicalEditor, handle: RichEditorHandle): void {
  current = { editor, handle };
}

export function unregisterComposer(editor: LexicalEditor): void {
  if (current?.editor === editor) current = null;
}

/** The mounted prompt, for tests only. */
export function composerRegistry(): ComposerRegistry {
  if (!current) throw new Error("The composer editor is not mounted.");
  return current;
}
