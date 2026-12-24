import { useEffect, useRef } from "react";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { search, searchKeymap } from "@codemirror/search";
import { Annotation, EditorState } from "@codemirror/state";
import {
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from "@codemirror/view";

const external = Annotation.define<boolean>();

interface CodeEditorProps {
  path: string;
  text: string;
  label: string;
  active: boolean;
  readOnly?: boolean;
  onChange: (text: string) => void;
  onSaveNow: () => void;
}

/** One CodeMirror 6 view for one file. Styling lives in readout.css section 36. */
export default function CodeEditor(props: CodeEditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const callbacks = useRef({ onChange: props.onChange, onSaveNow: props.onSaveNow });
  callbacks.current = { onChange: props.onChange, onSaveNow: props.onSaveNow };

  useEffect(() => {
    const parent = host.current;
    if (!parent) return;
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc: props.text,
        extensions: [
          lineNumbers(),
          highlightActiveLine(),
          highlightActiveLineGutter(),
          history(),
          search(),
          EditorView.lineWrapping,
          EditorState.readOnly.of(props.readOnly === true),
          EditorView.editable.of(props.readOnly !== true),
          keymap.of([
            {
              key: "Mod-s",
              preventDefault: true,
              run: () => {
                callbacks.current.onSaveNow();
                return true;
              },
            },
            ...defaultKeymap,
            ...historyKeymap,
            ...searchKeymap,
          ]),
          EditorView.updateListener.of((update) => {
            if (!update.docChanged) return;
            if (update.transactions.some((tr) => tr.annotation(external))) return;
            callbacks.current.onChange(update.state.doc.toString());
          }),
          EditorView.contentAttributes.of({
            "aria-label": props.label,
            autocorrect: "off",
            autocapitalize: "off",
            spellcheck: "false",
          }),
        ],
      }),
    });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // One view per file; callbacks are read through a ref.
  }, [props.path, props.label]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current === props.text) return;
    const top = view.scrollDOM.scrollTop;
    view.dispatch({
      changes: { from: 0, to: current.length, insert: props.text },
      annotations: external.of(true),
    });
    view.scrollDOM.scrollTop = top;
  }, [props.text]);

  useEffect(() => {
    if (props.active) viewRef.current?.requestMeasure();
  }, [props.active]);

  return <div className="rd-doc-cm" ref={host} />;
}
