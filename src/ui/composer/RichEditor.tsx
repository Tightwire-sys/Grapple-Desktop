import { useEffect, useImperativeHandle, useMemo, useRef } from "react";
import type { ReactNode, Ref } from "react";
import {
  $createParagraphNode,
  $createTextNode,
  $findMatchingParent,
  $getNodeByKey,
  $getRoot,
  $getSelection,
  $isElementNode,
  $isLineBreakNode,
  $isRangeSelection,
  $isTextNode,
  COMMAND_PRIORITY_HIGH,
  FORMAT_TEXT_COMMAND,
  HISTORY_MERGE_TAG,
  HISTORY_PUSH_TAG,
  KEY_ENTER_COMMAND,
  PASTE_COMMAND,
  SKIP_DOM_SELECTION_TAG,
  type EditorState,
  type EditorThemeClasses,
  type LexicalEditor,
  type LexicalNode,
  type TextFormatType,
  type UpdateTag,
} from "lexical";
import { $setBlocksType } from "@lexical/selection";
import { $createCodeNode, $isCodeNode, CodeHighlightNode, CodeNode } from "@lexical/code";
import {
  $isListNode,
  $isListItemNode,
  INSERT_UNORDERED_LIST_COMMAND,
  ListItemNode,
  ListNode,
  REMOVE_LIST_COMMAND,
} from "@lexical/list";
import { $createLinkNode, $isLinkNode, LinkNode, TOGGLE_LINK_COMMAND } from "@lexical/link";
import { $convertFromMarkdownString, $convertToMarkdownString } from "@lexical/markdown";
import { HeadingNode, QuoteNode } from "@lexical/rich-text";
import { LexicalComposer } from "@lexical/react/LexicalComposer";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { ContentEditable } from "@lexical/react/LexicalContentEditable";
import { LexicalErrorBoundary } from "@lexical/react/LexicalErrorBoundary";
import { HistoryPlugin } from "@lexical/react/LexicalHistoryPlugin";
import { LinkPlugin } from "@lexical/react/LexicalLinkPlugin";
import { ListPlugin } from "@lexical/react/LexicalListPlugin";
import { MarkdownShortcutPlugin } from "@lexical/react/LexicalMarkdownShortcutPlugin";
import { RichTextPlugin } from "@lexical/react/LexicalRichTextPlugin";
import { PROMPT_TRANSFORMERS } from "./transformers";
import { registerComposer, unregisterComposer } from "./editor-registry";
import { tidyEscapes } from "../../core/markdown-escapes";
import { joinDictation } from "../../core/voice";

interface RichEditorProps {
  value: string;
  onChange: (markdown: string) => void;
  onSubmit: () => void;
  disabled?: boolean;
  placeholder?: ReactNode;
  ariaLabel: string;
  ariaExpanded?: boolean;
  ariaControls?: string;
  ariaActivedescendant?: string;
  onPasteFiles?: (files: File[]) => void;
  /** Called when the person changes or deletes the live dictation text. */
  onDictationEdit?: () => void;
  ref?: Ref<RichEditorHandle>;
}

export interface ComposerFormats {
  bold: boolean;
  italic: boolean;
  code: boolean;
  link: boolean;
  list: boolean;
  codeBlock: boolean;
}

export interface RichEditorHandle {
  focus(at?: "start" | "end"): void;
  element(): HTMLElement | null;
  text(): string;
  insertText(text: string): void;
  showLive(text: string, tail: string): void;
  finishLive(text: string): void;
  clearLive(): void;
  endLive(): void;
  formats(): ComposerFormats;
  subscribeFormats(listener: (formats: ComposerFormats) => void): () => void;
  toggleFormat(format: TextFormatType): void;
  toggleList(): void;
  toggleCodeBlock(): void;
  setLink(url: string | null): void;
  currentLink(): string | null;
}

const EMPTY_FORMATS: ComposerFormats = {
  bold: false,
  italic: false,
  code: false,
  link: false,
  list: false,
  codeBlock: false,
};

const THEME: EditorThemeClasses = {
  text: {
    bold: "t-rt-bold",
    italic: "t-rt-italic",
    strikethrough: "t-rt-strike",
    code: "t-rt-code",
  },
  heading: {
    h1: "t-rt-h",
    h2: "t-rt-h",
    h3: "t-rt-h",
    h4: "t-rt-h",
    h5: "t-rt-h",
    h6: "t-rt-h",
  },
  quote: "t-rt-quote",
  list: {
    ul: "t-rt-ul",
    ol: "t-rt-ol",
    listitem: "t-rt-li",
    nested: { listitem: "t-rt-li--nested" },
  },
  link: "t-rt-link",
  code: "t-rt-codeblock",
};

/** Links stay inert in the prompt, and only these schemes are accepted. */
function isAllowedUrl(url: string): boolean {
  try {
    const protocol = new URL(url).protocol;
    return protocol === "http:" || protocol === "https:" || protocol === "mailto:";
  } catch {
    return false;
  }
}

function $formats(): ComposerFormats {
  const selection = $getSelection();
  if (!$isRangeSelection(selection)) return EMPTY_FORMATS;
  const node = selection.anchor.getNode();
  const link = $isLinkNode(node) ? node : $findMatchingParent(node, $isLinkNode);
  return {
    bold: selection.hasFormat("bold"),
    italic: selection.hasFormat("italic"),
    code: selection.hasFormat("code"),
    link: link !== null,
    list: $findMatchingParent(node, $isListNode) !== null,
    codeBlock: $findMatchingParent(node, $isCodeNode) !== null,
  };
}

function $currentLink(): string | null {
  const selection = $getSelection();
  if (!$isRangeSelection(selection)) return null;
  const node = selection.anchor.getNode();
  const link = $isLinkNode(node) ? node : $findMatchingParent(node, $isLinkNode);
  return link?.getURL() ?? null;
}

const WORD_CHAR = /[\p{L}\p{N}_]/u;

/** True when a collapsed caret sits next to a letter, digit or underscore. */
function $caretInWord(selection: import("lexical").RangeSelection): boolean {
  const node = selection.anchor.getNode();
  if (!$isTextNode(node)) return false;
  const text = node.getTextContent();
  const offset = selection.anchor.offset;
  return WORD_CHAR.test(text[offset - 1] ?? "") || WORD_CHAR.test(text[offset] ?? "");
}

/** Markdown in, Markdown out. This is the only export door in the composer. */
function markdownOfState(state: EditorState): string {
  return tidyEscapes(
    state.read(() => $convertToMarkdownString(PROMPT_TRANSFORMERS, undefined, true)),
  );
}

function markdownOf(editor: LexicalEditor): string {
  return markdownOfState(editor.getEditorState());
}

/** The paragraph, heading, list item, quote or code block around the cursor. */
function blockFor(anchor: LexicalNode): import("lexical").ElementNode | null {
  let node: LexicalNode | null = anchor;
  while (node !== null) {
    if ($isElementNode(node)) {
      const type = node.getType();
      if (
        type === "paragraph" ||
        type === "heading" ||
        type === "listitem" ||
        type === "quote" ||
        type === "code"
      ) {
        return node;
      }
      if (type === "root") return null;
    }
    node = node.getParent();
  }
  return null;
}

/** Where the anchor's offset sits in its block's text. */
function offsetInBlock(
  block: import("lexical").ElementNode,
  target: LexicalNode,
  offset: number,
): number | null {
  let seen = 0;
  let found: number | null = null;
  const walk = (node: LexicalNode): void => {
    if (found !== null) return;
    if (node === target) {
      if (node === block) {
        let before = 0;
        const children = block.getChildren();
        for (let index = 0; index < Math.min(offset, children.length); index += 1) {
          before += children[index]?.getTextContentSize() ?? 0;
        }
        found = before;
      } else {
        found = seen + offset;
      }
      return;
    }
    if ($isTextNode(node)) {
      seen += node.getTextContentSize();
      return;
    }
    if ($isLineBreakNode(node)) {
      seen += 1;
      return;
    }
    if ($isElementNode(node)) {
      for (const child of node.getChildren()) walk(child);
    }
  };
  walk(block);
  return found;
}

const DICTATION_TAG = "grapple-dictation";

interface LiveNode {
  key: string;
  shown: string;
  full: string;
  tail: string;
  tailStart: number;
  tailEnd: number;
}

function tailRange(shown: string, tail: string): { start: number; end: number } {
  if (tail.length === 0) return { start: 0, end: 0 };
  const end = shown.endsWith(" ") ? shown.length - 1 : shown.length;
  return { start: Math.max(0, end - tail.length), end };
}

interface HighlightRegistryLike {
  delete(name: string): void;
  set(name: string, value: unknown): void;
}

interface HighlightGlobal {
  CSS?: { highlights?: HighlightRegistryLike };
  Highlight?: new (...ranges: Range[]) => unknown;
}

function clearDictationHighlight(): void {
  try {
    (globalThis as unknown as HighlightGlobal).CSS?.highlights?.delete("dictation-tail");
  } catch {
    // The CSS Custom Highlight API is optional.
  }
}

function applyDictationHighlight(
  editor: LexicalEditor,
  key: string,
  start: number,
  end: number,
): void {
  const scope = globalThis as unknown as HighlightGlobal;
  const registry = scope.CSS?.highlights;
  const HighlightCtor = scope.Highlight;
  if (!registry || typeof HighlightCtor !== "function") return;
  if (end <= start) {
    clearDictationHighlight();
    return;
  }
  const target = editor.getElementByKey(key) as unknown as Node | null;
  let textNode: Text | null = null;
  if (target && target.nodeType === 3) {
    textNode = target as Text;
  } else if (target) {
    textNode = document.createTreeWalker(target, NodeFilter.SHOW_TEXT).nextNode() as Text | null;
  }
  if (!textNode) return;
  const length = textNode.nodeValue?.length ?? 0;
  const from = Math.max(0, Math.min(length, start));
  const to = Math.max(from, Math.min(length, end));
  if (to <= from) {
    clearDictationHighlight();
    return;
  }
  const range = document.createRange();
  range.setStart(textNode, from);
  range.setEnd(textNode, to);
  try {
    registry.set("dictation-tail", new HighlightCtor(range));
  } catch {
    // Older implementations may not accept a Range in the constructor.
  }
}

function insertJoinedText(editor: LexicalEditor, text: string, tags?: UpdateTag[]): void {
  editor.update(
    () => {
      const insertJoined = (selection: import("lexical").RangeSelection): void => {
        if (selection.isCollapsed() || selection.getTextContent().length === 0) {
          const anchor = selection.anchor.getNode();
          let block = blockFor(anchor);
          let offset =
            block === null ? null : offsetInBlock(block, anchor, selection.anchor.offset);
          if (block === null) {
            const last = $getRoot().getLastChild();
            if (last !== null && $isElementNode(last)) {
              block = last;
              offset = last.getTextContentSize();
            } else {
              selection.insertText(joinDictation("", text, ""));
              return;
            }
          } else if (offset === null) {
            offset = block.getTextContentSize();
          }
          if (block !== null && offset !== null) {
            const whole = block.getTextContent();
            const before = whole.slice(0, offset);
            const after = whole.slice(offset);
            const joined = joinDictation(before, text, after);
            const inserted = joined.slice(before.length, joined.length - after.length);
            selection.insertText(inserted);
            return;
          }
        }
        selection.insertText(text);
      };
      let selection = $getSelection();
      if (!$isRangeSelection(selection)) {
        $getRoot().selectEnd();
        selection = $getSelection();
      }
      if ($isRangeSelection(selection)) insertJoined(selection);
    },
    { discrete: true, ...(tags === undefined ? {} : { tag: tags }) },
  );
}

function EditorBridge(props: {
  onChangeRef: { current: (markdown: string) => void };
  onSubmitRef: { current: () => void };
  applyingExternal: { current: boolean };
  handleRef: Ref<RichEditorHandle> | undefined;
  externalRef?: Ref<RichEditorHandle> | undefined;
  editorOut: { current: LexicalEditor | null };
  onPasteFiles?: (files: File[]) => void;
  onDictationEditRef: { current: (() => void) | undefined };
  disabled?: boolean;
}) {
  const [editor] = useLexicalComposerContext();
  const latest = useRef(props);
  latest.current = props;
  const formatsListeners = useRef(new Set<(formats: ComposerFormats) => void>());
  const liveRef = useRef<LiveNode | null>(null);
  const lastMarkdownRef = useRef<string | null>(null);

  const handle = useMemo<RichEditorHandle>(
    () => ({
      focus: (at = "end") => {
        const root = editor.getRootElement();
        if (root !== null && document.activeElement !== root) root.focus();
        editor.focus(
          () => {
            editor.update(
              () => {
                if (at === "start") {
                  $getRoot().selectStart();
                } else if (!$isRangeSelection($getSelection())) {
                  $getRoot().selectEnd();
                }
              },
              { discrete: true },
            );
            const current = editor.getRootElement();
            if (current !== null) {
              current.setAttribute("autocorrect", "off");
              current.setAttribute("autocapitalize", "off");
            }
          },
          { defaultSelection: at === "start" ? "rootStart" : "rootEnd" },
        );
      },
      element: () => editor.getRootElement(),
      text: () => markdownOf(editor),
      insertText: (text) => insertJoinedText(editor, text),
      showLive: (text, tail) => {
        const live = liveRef.current;
        if (live === null) {
          if (text.length === 0) return;
          let newKey: string | null = null;
          editor.update(
            () => {
              let selection = $getSelection();
              if (!$isRangeSelection(selection)) {
                $getRoot().selectEnd();
                selection = $getSelection();
              }
              if (!$isRangeSelection(selection)) return;
              let before = "";
              let after = "";
              if (selection.isCollapsed() || selection.getTextContent().length === 0) {
                const anchor = selection.anchor.getNode();
                let block = blockFor(anchor);
                let offset =
                  block === null
                    ? null
                    : offsetInBlock(block, anchor, selection.anchor.offset);
                if (block === null) {
                  const last = $getRoot().getLastChild();
                  if (last !== null && $isElementNode(last)) {
                    block = last;
                    offset = last.getTextContentSize();
                  }
                } else if (offset === null) {
                  offset = block.getTextContentSize();
                }
                if (block !== null && offset !== null) {
                  const whole = block.getTextContent();
                  before = whole.slice(0, offset);
                  after = whole.slice(offset);
                }
              }
              const joined = joinDictation(before, text, after);
              const inserted = joined.slice(before.length, joined.length - after.length);
              const node = $createTextNode(inserted).toggleUnmergeable();
              selection.insertNodes([node]);
              newKey = node.getKey();
              node.select(inserted.length, inserted.length);
              const range = tailRange(inserted, tail);
              liveRef.current = {
                key: node.getKey(),
                shown: inserted,
                full: text,
                tail,
                tailStart: range.start,
                tailEnd: range.end,
              };
            },
            {
              discrete: true,
              tag: [DICTATION_TAG, HISTORY_PUSH_TAG],
              onUpdate: () => {
                const current = liveRef.current;
                if (newKey === null || current === null || current.key !== newKey) {
                  clearDictationHighlight();
                  return;
                }
                if (current.tailEnd <= current.tailStart) {
                  clearDictationHighlight();
                  return;
                }
                applyDictationHighlight(editor, newKey, current.tailStart, current.tailEnd);
              },
            },
          );
          return;
        }
        const key = live.key;
        editor.update(
          () => {
            const node = $getNodeByKey(key);
            if (!$isTextNode(node) || node.getTextContent() !== live.shown) {
              liveRef.current = null;
              return;
            }
            const block = blockFor(node);
            const start = block === null ? null : offsetInBlock(block, node, 0);
            if (block === null || start === null) return;
            const whole = block.getTextContent();
            const before = whole.slice(0, start);
            const after = whole.slice(start + live.shown.length);
            const joined = joinDictation(before, text, after);
            const inserted = joined.slice(before.length, joined.length - after.length);
            let caret: number | null = null;
            const selection = $getSelection();
            if ($isRangeSelection(selection)) {
              const anchor = selection.anchor;
              const focus = selection.focus;
              if (anchor.key === key || focus.key === key) {
                if (selection.isCollapsed() && anchor.key === key) {
                  caret =
                    anchor.offset >= live.shown.length
                      ? inserted.length
                      : Math.min(anchor.offset, inserted.length);
                } else {
                  caret = inserted.length;
                }
              }
            }
            node.setTextContent(inserted);
            if (caret !== null) node.select(caret, caret);
            const range = tailRange(inserted, tail);
            liveRef.current = {
              key,
              shown: inserted,
              full: text,
              tail,
              tailStart: range.start,
              tailEnd: range.end,
            };
          },
          {
            discrete: true,
            tag: [DICTATION_TAG, HISTORY_MERGE_TAG],
            onUpdate: () => {
              const current = liveRef.current;
              if (current === null || current.key !== key) {
                clearDictationHighlight();
                return;
              }
              if (current.tailEnd <= current.tailStart) {
                clearDictationHighlight();
                return;
              }
              applyDictationHighlight(editor, key, current.tailStart, current.tailEnd);
            },
          },
        );
      },
      finishLive: (text) => {
        const live = liveRef.current;
        if (live === null) {
          if (text.length > 0) {
            insertJoinedText(editor, text, [DICTATION_TAG, HISTORY_PUSH_TAG]);
          } else {
            clearDictationHighlight();
          }
          return;
        }
        liveRef.current = null;
        const key = live.key;
        editor.update(
          () => {
            const node = $getNodeByKey(key);
            if (!$isTextNode(node) || node.getTextContent() !== live.shown) return;
            if (text.length === 0) {
              node.remove();
              return;
            }
            const block = blockFor(node);
            const start = block === null ? null : offsetInBlock(block, node, 0);
            if (block === null || start === null) return;
            const whole = block.getTextContent();
            const before = whole.slice(0, start);
            const after = whole.slice(start + live.shown.length);
            const joined = joinDictation(before, text, after);
            const inserted = joined.slice(before.length, joined.length - after.length);
            let caret: number | null = null;
            const selection = $getSelection();
            if (
              $isRangeSelection(selection) &&
              (selection.anchor.key === key || selection.focus.key === key)
            ) {
              caret = inserted.length;
            }
            node.setTextContent(inserted);
            if (caret !== null) node.select(caret, caret);
          },
          {
            discrete: true,
            tag: [DICTATION_TAG, HISTORY_MERGE_TAG],
            onUpdate: () => clearDictationHighlight(),
          },
        );
      },
      clearLive: () => {
        const live = liveRef.current;
        liveRef.current = null;
        clearDictationHighlight();
        if (live === null) return;
        const key = live.key;
        editor.update(
          () => {
            const node = $getNodeByKey(key);
            if ($isTextNode(node)) node.remove();
          },
          { discrete: true, tag: [DICTATION_TAG, HISTORY_MERGE_TAG] },
        );
      },
      endLive: () => {
        liveRef.current = null;
        clearDictationHighlight();
      },
      formats: () => editor.getEditorState().read($formats),
      subscribeFormats: (listener) => {
        formatsListeners.current.add(listener);
        listener(editor.getEditorState().read($formats));
        return () => formatsListeners.current.delete(listener);
      },
      toggleFormat: (format) => {
        editor.dispatchCommand(FORMAT_TEXT_COMMAND, format);
      },
      toggleList: () => {
        const inList = editor.getEditorState().read(() => {
          const selection = $getSelection();
          if (!$isRangeSelection(selection)) return false;
          return $findMatchingParent(selection.anchor.getNode(), $isListNode) !== null;
        });
        editor.dispatchCommand(
          inList ? REMOVE_LIST_COMMAND : INSERT_UNORDERED_LIST_COMMAND,
          undefined,
        );
      },
      toggleCodeBlock: () => {
        editor.update(() => {
          const selection = $getSelection();
          if (!$isRangeSelection(selection)) return;
          const node = selection.anchor.getNode();
          const inCode = $findMatchingParent(node, $isCodeNode) !== null;
          $setBlocksType(selection, () => (inCode ? $createParagraphNode() : $createCodeNode()));
        });
      },
      setLink: (url) => {
        const target = url === null || url.trim().length === 0 ? null : url.trim();
        if (target === null) {
          editor.dispatchCommand(TOGGLE_LINK_COMMAND, null);
          return;
        }
        if (!isAllowedUrl(target)) return;
        const insertUrl = editor.getEditorState().read(() => {
          const selection = $getSelection();
          return (
            $isRangeSelection(selection) &&
            selection.isCollapsed() &&
            !$caretInWord(selection)
          );
        });
        if (insertUrl) {
          editor.update(
            () => {
              const selection = $getSelection();
              if (!$isRangeSelection(selection)) return;
              const link = $createLinkNode(target);
              link.append($createTextNode(target));
              selection.insertNodes([link]);
            },
            { discrete: true },
          );
          return;
        }
        editor.dispatchCommand(TOGGLE_LINK_COMMAND, target);
      },
      currentLink: () => editor.getEditorState().read($currentLink),
    }),
    [editor],
  );

  useImperativeHandle(props.handleRef, () => handle, [handle]);
  useImperativeHandle(props.externalRef, () => handle, [handle]);

  useEffect(() => {
    latest.current.editorOut.current = editor;
    registerComposer(editor, handle);
    // Tests and the dock have more than one prompt on screen; focus names the live one.
    const markFocused = (): void => {
      registerComposer(editor, handle);
      const root = editor.getRootElement();
      if (root !== null) {
        root.setAttribute("autocorrect", "off");
        root.setAttribute("autocapitalize", "off");
      }
    };
    const unregisterRoot = editor.registerRootListener((root, previous) => {
      previous?.removeEventListener("focus", markFocused);
      root?.addEventListener("focus", markFocused);
      if (root !== null) {
        root.setAttribute("autocorrect", "off");
        root.setAttribute("autocapitalize", "off");
      }
    });
    const unregisterUpdate = editor.registerUpdateListener(({ editorState, tags }) => {
      const markdown = markdownOfState(editorState);
      if (latest.current.applyingExternal.current) {
        lastMarkdownRef.current = markdown;
      } else if (lastMarkdownRef.current === null) {
        lastMarkdownRef.current = markdown;
      } else if (markdown !== lastMarkdownRef.current) {
        lastMarkdownRef.current = markdown;
        latest.current.onChangeRef.current(markdown);
      }
      if (!tags.has(DICTATION_TAG) && liveRef.current !== null) {
        const live = liveRef.current;
        const shown = editorState.read(() => {
          const node = $getNodeByKey(live.key);
          return node !== null && $isTextNode(node) ? node.getTextContent() : null;
        });
        if (shown === null || shown !== live.shown) {
          liveRef.current = null;
          clearDictationHighlight();
          latest.current.onDictationEditRef.current?.();
        }
      }
      const next = editorState.read($formats);
      for (const listener of formatsListeners.current) listener(next);
    });
    // Command listeners already run inside an editor update, so the work happens
    // here. A nested editor.update would queue a second edit after Lexical's own
    // Enter handler and insert an extra paragraph.
    const unregisterEnter = editor.registerCommand(
      KEY_ENTER_COMMAND,
      (event) => {
        if (latest.current.disabled === true) {
          event?.preventDefault();
          return true;
        }
        if (event?.shiftKey) {
          const selection = $getSelection();
          if (!$isRangeSelection(selection)) return false;
          const anchor = selection.anchor.getNode();
          if ($findMatchingParent(anchor, $isCodeNode) !== null) {
            selection.insertLineBreak();
            event.preventDefault();
            return true;
          }
          const item = $findMatchingParent(anchor, $isListItemNode);
          if (item !== null && item.getTextContent().trim().length === 0) {
            const list = item.getParent();
            const paragraph = $createParagraphNode();
            if (list === null) item.insertAfter(paragraph);
            else {
              list.insertAfter(paragraph);
              item.remove();
              if (list.getChildrenSize() === 0) list.remove();
            }
            paragraph.selectStart();
          } else {
            selection.insertParagraph();
          }
          event.preventDefault();
          return true;
        }
        event?.preventDefault();
        latest.current.onSubmitRef.current();
        return true;
      },
      COMMAND_PRIORITY_HIGH,
    );
    const unregisterPaste = editor.registerCommand(
      PASTE_COMMAND,
      (event) => {
        if (latest.current.disabled === true) {
          event.preventDefault();
          return true;
        }
        const data = "clipboardData" in event ? event.clipboardData : null;
        const files = data?.files ? Array.from(data.files) : [];
        if (files.length > 0 && latest.current.onPasteFiles) {
          event.preventDefault();
          latest.current.onPasteFiles(files);
          return true;
        }
        const text = data?.getData("text/plain") ?? "";
        if (text.length === 0) return false;
        event.preventDefault();
        const selection = $getSelection();
        if ($isRangeSelection(selection)) selection.insertText(text);
        return true;
      },
      COMMAND_PRIORITY_HIGH,
    );
    return () => {
      unregisterUpdate();
      unregisterEnter();
      unregisterPaste();
      unregisterRoot();
      unregisterComposer(editor);
      latest.current.editorOut.current = null;
    };
  }, [editor, handle]);

  useEffect(
    () => () => {
      liveRef.current = null;
      clearDictationHighlight();
    },
    [],
  );

  return null;
}

export default function RichEditor(props: RichEditorProps) {
  const onChangeRef = useRef(props.onChange);
  const onSubmitRef = useRef(props.onSubmit);
  const onDictationEditRef = useRef(props.onDictationEdit);
  const applyingExternal = useRef(false);
  const editorRef = useRef<LexicalEditor | null>(null);
  const handleRef = useRef<RichEditorHandle>(null);
  const hadFocus = useRef(false);
  const previousDisabled = useRef(props.disabled === true);
  onChangeRef.current = props.onChange;
  onSubmitRef.current = props.onSubmit;
  onDictationEditRef.current = props.onDictationEdit;

  const initialConfig = useMemo(
    () => ({
      namespace: "grapple-prompt",
      nodes: [
        HeadingNode,
        QuoteNode,
        ListNode,
        ListItemNode,
        LinkNode,
        CodeNode,
        CodeHighlightNode,
      ],
      theme: THEME,
      onError: (error: Error) => {
        throw error;
      },
      editorState: () => {
        if (props.value.length > 0) {
          $convertFromMarkdownString(props.value, PROMPT_TRANSFORMERS, undefined, true);
        } else {
          $getRoot().append($createParagraphNode());
        }
      },
    }),
    // The composer reads the value once at mount; later values load through the effect.
    [],
  );

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    const disabled = props.disabled === true;
    const wasDisabled = previousDisabled.current;
    previousDisabled.current = disabled;
    const root = editor.getRootElement();
    const active =
      root !== null &&
      (document.activeElement === root || root.contains(document.activeElement));
    if (disabled) {
      hadFocus.current = active;
      if (active && root !== null) root.setAttribute("tabindex", "-1");
      editor.setEditable(false);
      // A contenteditable that turns off would drop focus to the page body.
      if (active && root !== null && document.activeElement !== root) root.focus();
      return;
    }
    editor.setEditable(true);
    if (root !== null && root.hasAttribute("tabindex")) root.removeAttribute("tabindex");
    if (wasDisabled && hadFocus.current && root !== null && document.activeElement === root) {
      handleRef.current?.focus();
      editor.update(
        () => {
          $getRoot().selectEnd();
        },
        { discrete: true },
      );
    }
  }, [props.disabled]);

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    if (markdownOf(editor) === props.value) return;
    const root = editor.getRootElement();
    const focused =
      root !== null &&
      (document.activeElement === root || root.contains(document.activeElement));
    applyingExternal.current = true;
    editor.update(
      () => {
        $getRoot().clear();
        if (props.value.length > 0) {
          $convertFromMarkdownString(props.value, PROMPT_TRANSFORMERS, undefined, true);
        } else {
          $getRoot().append($createParagraphNode());
        }
        $getRoot().selectEnd();
      },
      { discrete: true, ...(focused ? {} : { tag: [SKIP_DOM_SELECTION_TAG] }) },
    );
    applyingExternal.current = false;
  }, [props.value]);

  return (
    <LexicalComposer initialConfig={initialConfig}>
      <RichTextPlugin
        contentEditable={
          <ContentEditable
            className="t-composer-input"
            aria-label={props.ariaLabel}
            aria-multiline="true"
            aria-expanded={
              props.ariaExpanded === undefined
                ? undefined
                : props.ariaExpanded
                  ? "true"
                  : "false"
            }
            aria-controls={props.ariaControls}
            aria-activedescendant={props.ariaActivedescendant}
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={true}
          />
        }
        placeholder={
          <div className="t-composer-placeholder">{props.placeholder ?? ""}</div>
        }
        ErrorBoundary={LexicalErrorBoundary}
      />
      <HistoryPlugin />
      <ListPlugin />
      <LinkPlugin validateUrl={isAllowedUrl} />
      <MarkdownShortcutPlugin transformers={PROMPT_TRANSFORMERS} />
      <EditorBridge
        onChangeRef={onChangeRef}
        onSubmitRef={onSubmitRef}
        applyingExternal={applyingExternal}
        handleRef={handleRef}
        externalRef={props.ref}
        editorOut={editorRef}
        onPasteFiles={props.onPasteFiles}
        onDictationEditRef={onDictationEditRef}
        disabled={props.disabled === true}
      />
    </LexicalComposer>
  );
}
