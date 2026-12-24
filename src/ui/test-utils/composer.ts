import { act, fireEvent } from "@testing-library/react";
import { composerRegistry } from "../composer/editor-registry";
import { selectAllInEditor, typeIntoEditor } from "../composer/editor-api";
import type { RichEditorHandle } from "../composer/RichEditor";

function composerHandle(): RichEditorHandle {
  return composerRegistry().handle;
}

export function composerInput(): HTMLElement {
  const element = composerHandle().element();
  if (!element) throw new Error("The composer editor is not mounted.");
  return element;
}

export function composerEditable(): boolean {
  return composerInput().getAttribute("contenteditable") !== "false";
}

export function composerText(): string {
  return composerHandle().text();
}

function focusComposer(): void {
  composerInput().focus();
  composerHandle().focus();
}

/** Type into an empty prompt, character by character so Markdown shortcuts run. */
export function typeInComposer(text: string): void {
  if (!composerEditable()) return;
  const editor = composerRegistry().editor;
  act(() => {
    focusComposer();
    typeIntoEditor(editor, text, true);
  });
}

/** Type at the current caret, character by character. */
export function typeMoreInComposer(text: string): void {
  if (!composerEditable()) return;
  const editor = composerRegistry().editor;
  act(() => typeIntoEditor(editor, text, false));
}

export function selectAllInComposer(): void {
  act(() => {
    focusComposer();
    selectAllInEditor(composerRegistry().editor);
  });
}

/** Returns true when the event was not prevented. */
export function pressInComposer(key: string, init: KeyboardEventInit = {}): boolean {
  return fireEvent.keyDown(composerInput(), { key, ...init });
}

/** Let Lexical's queued updates (commands, shortcuts, paste) finish. */
export async function settleComposer(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}
