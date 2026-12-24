import { lazy, Suspense, useEffect, useRef, useState } from "react";
import type { MutableRefObject } from "react";
import {
  FILE_SAVE_DEBOUNCE_MS,
  MEMORY_TOKEN_BUDGET,
  MEMORY_UNDO_MS,
  NOTES_INDEX_TOKEN_BUDGET,
} from "../../core/config";
import {
  MEMORY_FILE_PATH,
  addFact,
  editFact,
  estimateTokens,
  factCountText,
  forgetFact,
  memoryPrompt,
  normalizeFact,
  parseMemory,
} from "../../core/memory";
import type { MemoryFact } from "../../core/memory";
import {
  normalizeKeywords,
  noteCountText,
  noteSizeText,
  notesIndexPrompt,
  parseNote,
  sortNotes,
  uniqueSlug,
  writeNote,
} from "../../core/notes";
import type { Note } from "../../core/notes";
import {
  memoryRead,
  memoryWrite,
  notesList as ipcNotesList,
  notesRead as ipcNotesRead,
  notesTrash as ipcNotesTrash,
  notesWrite as ipcNotesWrite,
} from "../../ipc/library";
import { bumpMemory, useMemoryRevision } from "../memory-live";
import Markdown from "../Markdown";
import OverflowText from "../primitives/OverflowText";
import { useWorkspace } from "./workspace-context";
import { registerRestartSave } from "./restart-save";

const CodeEditor = lazy(() => import("./CodeEditor"));

const STALE = "memory.md changed on disk. Try again.";
const numberText = new Intl.NumberFormat("en-US");

function todayString(): string {
  return new Date().toISOString().slice(0, 10);
}

interface UndoState {
  before: string;
  after: string;
  line: number;
  timer: ReturnType<typeof setTimeout>;
}

function EditingFact(props: {
  fact: MemoryFact;
  elementRef: MutableRefObject<HTMLSpanElement | null>;
  onSave: (value: string) => void;
  onCancel: () => void;
}) {
  useEffect(() => {
    const element = props.elementRef.current;
    if (!element) return;
    element.focus();
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }, [props.elementRef]);
  return (
    <span
      ref={props.elementRef}
      className="rd-mem-tx"
      contentEditable
      suppressContentEditableWarning
      autoCorrect="off"
      autoCapitalize="off"
      spellCheck={false}
      onBlur={(event) => {
        const value = event.currentTarget.textContent ?? "";
        if (value !== props.fact.text) props.onSave(value);
        else props.onCancel();
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          props.onSave(event.currentTarget.textContent ?? "");
        } else if (event.key === "Escape") {
          event.preventDefault();
          props.onCancel();
        }
      }}
    >
      {props.fact.text}
    </span>
  );
}

function NoteEditor(props: {
  slug: string;
  active: boolean;
  onBack: () => void;
  onChanged: () => void;
  onDeleted: () => void;
}) {
  const [note, setNote] = useState<Note | null>(null);
  const [mode, setMode] = useState<"read" | "edit">("read");
  const [title, setTitle] = useState("");
  const [keywordsText, setKeywordsText] = useState("");
  const [body, setBody] = useState("");
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  const dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const noteRef = useRef<Note | null>(null);
  const latest = useRef({ title: "", keywordsText: "", body: "" });
  const restartFlushRef = useRef<() => Promise<boolean>>(async () => true);
  latest.current = { title, keywordsText, body };
  noteRef.current = note;

  useEffect(() => registerRestartSave(() => restartFlushRef.current()), []);

  useEffect(() => {
    mounted.current = true;
    let cancelled = false;
    void (async () => {
      try {
        const raw = await ipcNotesRead(props.slug);
        if (cancelled) return;
        const parsed = parseNote(raw, props.slug);
        setNote(parsed);
        setTitle(parsed.title);
        setKeywordsText(parsed.keywords.join(", "));
        setBody(parsed.body);
        dirty.current = false;
        setError(null);
      } catch {
        if (!cancelled) setError("Couldn't read that note.");
      }
    })();
    return () => {
      cancelled = true;
      mounted.current = false;
      if (timer.current !== null) clearTimeout(timer.current);
    };
  }, [props.slug]);

  function clearTimer(): void {
    if (timer.current !== null) {
      clearTimeout(timer.current);
      timer.current = null;
    }
  }

  async function flush(): Promise<boolean> {
    clearTimer();
    if (!dirty.current || noteRef.current === null) return true;
    dirty.current = false;
    const values = latest.current;
    const current = noteRef.current;
    const nextTitle =
      values.title.replace(/\r\n|\r|\n/g, " ").trim() || current.title;
    const content = writeNote({
      title: nextTitle,
      keywords: normalizeKeywords(values.keywordsText),
      updated: todayString(),
      body: values.body,
    });
    try {
      const result = await ipcNotesWrite(props.slug, content);
      if (result?.conflict !== undefined) {
        const fresh = await ipcNotesRead(props.slug).catch(() => null);
        if (fresh !== null && mounted.current) {
          const parsed = parseNote(fresh, props.slug);
          setNote(parsed);
          setTitle(parsed.title);
          setKeywordsText(parsed.keywords.join(", "));
          setBody(parsed.body);
        }
        if (mounted.current) {
          setError(
            `This note changed on another device. Your version is saved as “${result.conflict}”.`,
          );
        }
        props.onChanged();
        return false;
      }
      if (mounted.current) {
        setNote(parseNote(content, props.slug));
        setError(null);
      }
      props.onChanged();
      return true;
    } catch {
      if (mounted.current) setError("Couldn't save that note.");
      return false;
    }
  }

  restartFlushRef.current = flush;

  function markDirty(): void {
    dirty.current = true;
    clearTimer();
    timer.current = setTimeout(() => {
      timer.current = null;
      void flush();
    }, FILE_SAVE_DEBOUNCE_MS);
  }

  function changeTitle(value: string): void {
    latest.current = { ...latest.current, title: value };
    setTitle(value);
    markDirty();
  }

  function changeKeywords(value: string): void {
    latest.current = { ...latest.current, keywordsText: value };
    setKeywordsText(value);
    markDirty();
  }

  function changeBody(value: string): void {
    latest.current = { ...latest.current, body: value };
    setBody(value);
    markDirty();
  }

  async function showRead(): Promise<void> {
    await flush();
    if (mounted.current) setMode("read");
  }

  async function goBack(): Promise<void> {
    await flush();
    props.onBack();
  }

  async function remove(): Promise<void> {
    clearTimer();
    dirty.current = false;
    try {
      await ipcNotesTrash(props.slug);
      props.onDeleted();
    } catch {
      if (mounted.current) setError("Couldn't delete that note.");
    }
  }

  if (note === null) {
    return (
      <div className="rd-note-editor">
        <div className="rd-doc-bar rd-note-bar">
          <button
            type="button"
            className="rd-note-back"
            aria-label="Back to notes"
            onClick={() => void goBack()}
          >
            ←
          </button>
          {error !== null ? <span role="alert">{error}</span> : null}
        </div>
      </div>
    );
  }

  return (
    <div className="rd-note-editor">
      <div className="rd-doc-bar rd-note-bar">
        <button
          type="button"
          className="rd-note-back"
          aria-label="Back to notes"
          onClick={() => void goBack()}
        >
          ←
        </button>
        <span className="rd-doc-path">Note</span>
        <div className="rd-seg" role="group" aria-label="View">
          <button
            type="button"
            aria-pressed={mode === "read"}
            onClick={() => void showRead()}
          >
            Read
          </button>
          <button
            type="button"
            aria-pressed={mode === "edit"}
            onClick={() => setMode("edit")}
          >
            Edit
          </button>
        </div>
        <button
          type="button"
          className="t-btn t-btn--danger rd-note-delete"
          onClick={() => void remove()}
        >
          Delete
        </button>
      </div>
      {error !== null ? (
        <p className="rd-mem-foot" role="alert">
          {error}
        </p>
      ) : null}
      {mode === "read" ? (
        <div className="rd-note-read">
          <OverflowText className="rd-note-edit-title" text={note.title} />
          <div className="rd-note-keys">
            {note.keywords.map((keyword) => (
              <span className="rd-note-key" key={keyword}>
                {keyword}
              </span>
            ))}
          </div>
          <div className="rd-doc-scroll">
            <article className="rd-doc-read">
              <Markdown text={note.body} />
            </article>
          </div>
        </div>
      ) : (
        <div className="rd-note-edit">
          <label className="rd-note-field">
            <span>Title</span>
            <input
              className="t-field"
              aria-label="Note title"
              value={title}
              autoCorrect="off"
              autoCapitalize="off"
              onChange={(event) => changeTitle(event.target.value)}
            />
          </label>
          <label className="rd-note-field">
            <span>Keywords</span>
            <input
              className="t-field"
              aria-label="Keywords"
              value={keywordsText}
              autoCorrect="off"
              autoCapitalize="off"
              placeholder="survey, sampling, IRB"
              onChange={(event) => changeKeywords(event.target.value)}
            />
          </label>
          <div className="rd-note-body">
            <Suspense fallback={null}>
              <CodeEditor
                path={`note:${props.slug}`}
                text={body}
                label="Note body"
                active={props.active}
                onChange={changeBody}
                onSaveNow={() => void flush()}
              />
            </Suspense>
          </div>
        </div>
      )}
    </div>
  );
}

function MemoryPaneContent(props: { active: boolean }) {
  const workspace = useWorkspace();
  const revision = useMemoryRevision();
  const [text, setText] = useState<string | null>(null);
  const [notes, setNotes] = useState<Note[]>([]);
  const [selectedSlug, setSelectedSlug] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [newFact, setNewFact] = useState("");
  const [editing, setEditing] = useState<MemoryFact | null>(null);
  const editElement = useRef<HTMLSpanElement | null>(null);
  const [undo, setUndo] = useState<UndoState | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      setUndo((current) => {
        if (current) clearTimeout(current.timer);
        return null;
      });
    };
  }, []);

  useEffect(() => {
    if (!props.active) return;
    let cancelled = false;
    void (async () => {
      let nextText = "";
      try {
        nextText = await memoryRead();
      } catch {
        nextText = "";
      }
      let nextNotes: Note[] = [];
      try {
        if (typeof ipcNotesList === "function") {
          const files = await ipcNotesList();
          if (Array.isArray(files)) {
            nextNotes = sortNotes(
              files.map((file) => parseNote(file.text, file.slug)),
            );
          }
        }
      } catch {
        nextNotes = [];
      }
      if (cancelled) return;
      setText(nextText);
      setNotes(nextNotes);
      setNotice(null);
    })();
    return () => {
      cancelled = true;
    };
  }, [props.active, revision]);

  function beginEdit(fact: MemoryFact): void {
    clearUndo();
    setNotice(null);
    setEditing(fact);
  }

  function clearUndo(): void {
    setUndo((current) => {
      if (current) clearTimeout(current.timer);
      return null;
    });
  }

  async function writeMemoryChecked(next: string): Promise<boolean> {
    const result = await memoryWrite(next);
    if (result?.conflict === undefined) return true;
    const fresh = await memoryRead().catch(() => next);
    if (mounted.current) {
      setText(fresh);
      setEditing(null);
      setNotice(
        `memory.md changed on disk. Your version is saved as “${result.conflict}”.`,
      );
    }
    bumpMemory();
    return false;
  }

  async function saveNew(): Promise<void> {
    const checked = normalizeFact(newFact);
    if (!checked.ok) {
      setNotice(checked.error);
      return;
    }
    if (checked.text.length === 0) return;
    let fresh: string;
    try {
      fresh = await memoryRead();
    } catch {
      setNotice("Couldn't read memory.");
      return;
    }
    try {
      const next = addFact(fresh, checked.text);
      if (!(await writeMemoryChecked(next))) return;
      if (!mounted.current) return;
      clearUndo();
      setText(next);
      setNewFact("");
      setNotice(null);
      bumpMemory();
    } catch {
      if (mounted.current) setNotice("Couldn't save memory.");
    }
  }

  async function saveEdit(fact: MemoryFact, value: string): Promise<void> {
    const checked = normalizeFact(value);
    if (!checked.ok) {
      setNotice(checked.error);
      return;
    }
    if (checked.text.length === 0) {
      setEditing(null);
      return;
    }
    let fresh: string;
    try {
      fresh = await memoryRead();
    } catch {
      setNotice("Couldn't read memory.");
      return;
    }
    const target = parseMemory(fresh).facts.find(
      (item) => item.line === fact.line && item.text === fact.text,
    );
    if (!target) {
      if (!mounted.current) return;
      setText(fresh);
      setEditing(null);
      setNotice(STALE);
      return;
    }
    try {
      const next = editFact(fresh, fact.line, checked.text);
      if (!(await writeMemoryChecked(next))) return;
      if (!mounted.current) return;
      clearUndo();
      setText(next);
      setEditing(null);
      setNotice(null);
      bumpMemory();
    } catch {
      if (mounted.current) setNotice("Couldn't save memory.");
    }
  }

  async function forget(fact: MemoryFact): Promise<void> {
    let fresh: string;
    try {
      fresh = await memoryRead();
    } catch {
      setNotice("Couldn't read memory.");
      return;
    }
    const target = parseMemory(fresh).facts.find(
      (item) => item.line === fact.line && item.text === fact.text,
    );
    if (!target) {
      if (!mounted.current) return;
      setText(fresh);
      setNotice(STALE);
      return;
    }
    try {
      const next = forgetFact(fresh, fact.line);
      if (!(await writeMemoryChecked(next))) return;
      if (!mounted.current) return;
      setText(next);
      setNotice(null);
      setUndo((current) => {
        if (current) clearTimeout(current.timer);
        const timer = setTimeout(() => {
          if (mounted.current) setUndo(null);
        }, MEMORY_UNDO_MS);
        return { before: fresh, after: next, line: fact.line, timer };
      });
      bumpMemory();
    } catch {
      if (mounted.current) setNotice("Couldn't save memory.");
    }
  }

  async function undoForget(): Promise<void> {
    const current = undo;
    if (!current) return;
    clearUndo();
    let fresh: string;
    try {
      fresh = await memoryRead();
    } catch {
      setNotice("Couldn't read memory.");
      return;
    }
    if (fresh !== current.after) {
      setText(fresh);
      setNotice(STALE);
      return;
    }
    try {
      if (!(await writeMemoryChecked(current.before))) return;
      if (!mounted.current) return;
      setText(current.before);
      setNotice(null);
      bumpMemory();
    } catch {
      if (mounted.current) setNotice("Couldn't save memory.");
    }
  }

  async function createNote(): Promise<void> {
    if (typeof ipcNotesWrite !== "function") return;
    const title = "Untitled note";
    const slug = uniqueSlug(
      title,
      notes.map((note) => note.slug),
    );
    const content = writeNote({
      title,
      keywords: [],
      updated: todayString(),
      body: "",
    });
    try {
      await ipcNotesWrite(slug, content);
      if (!mounted.current) return;
      bumpMemory();
      workspace.ops.bumpLibrary();
      setSelectedSlug(slug);
    } catch {
      if (mounted.current) setNotice("Couldn't create a note.");
    }
  }

  if (text === null) return null;
  if (selectedSlug !== null) {
    return (
      <NoteEditor
        key={selectedSlug}
        slug={selectedSlug}
        active={props.active}
        onBack={() => setSelectedSlug(null)}
        onChanged={() => {
          bumpMemory();
          workspace.ops.bumpLibrary();
        }}
        onDeleted={() => {
          setSelectedSlug(null);
          setNotes((current) => current.filter((note) => note.slug !== selectedSlug));
          bumpMemory();
          workspace.ops.bumpLibrary();
        }}
      />
    );
  }

  const facts = parseMemory(text).facts;
  const prompt = memoryPrompt(facts);
  const index = notesIndexPrompt(notes);
  const systemParts = [
    ...(prompt === null ? [] : [prompt]),
    ...(index === null ? [] : [index]),
  ];
  const tokens = systemParts.length === 0 ? 0 : estimateTokens(systemParts.join("\n\n"));
  const budget =
    notes.length > 0 ? MEMORY_TOKEN_BUDGET + NOTES_INDEX_TOKEN_BUDGET : MEMORY_TOKEN_BUDGET;
  const over = tokens > budget;
  const lit = tokens === 0 ? 0 : Math.min(20, Math.ceil((tokens / budget) * 20));
  const countText =
    notes.length > 0
      ? `${factCountText(facts.length)} and ${noteCountText(notes.length)}`
      : factCountText(facts.length);
  const sizeText = over
    ? `${countText}, about ${numberText.format(tokens)} tokens, over the ${numberText.format(budget)} budget. All of it is still sent.`
    : `${countText}, about ${numberText.format(tokens)} of ${numberText.format(budget)} tokens`;
  const chatOpen = workspace.chatView !== null;

  return (
    <>
      <div className="rd-mem-top">
        <p className="rd-mem-lead">Grapple sends these to every model you chat with.</p>
        <div className="rd-mem-size" data-over={over ? "true" : undefined}>
          <span className="rd-mem-bar" aria-hidden="true">
            {Array.from({ length: 20 }, (_, index) => (
              <i
                key={index}
                className="rd-splash-cell"
                data-on={index < lit ? "true" : undefined}
              />
            ))}
          </span>
          <span>{sizeText}</span>
        </div>
        {chatOpen ? (
          <button
            type="button"
            role="switch"
            className="t-pill rd-mem-chat"
            aria-checked={!workspace.memoryOff}
            title="When off, this chat sends no memory."
            onClick={() => workspace.setMemoryOff(!workspace.memoryOff)}
          >
            <span className="rd-mem-box" data-on={!workspace.memoryOff ? "true" : "false"} aria-hidden="true">
              <svg width="12" height="12" viewBox="0 0 12 12" shapeRendering="crispEdges" aria-hidden="true" focusable="false">
                <path
                  d="M1 1h10v1H1zM1 10h10v1H1zM1 1h1v10H1zM10 1h1v10h-1z"
                  fill="currentColor"
                />
                {!workspace.memoryOff ? (
                  <path
                    d="M3 6h2v2H3zM5 6h1v1H5zM6 5h1v1H6zM7 4h1v1H7zM8 3h1v1H8zM4 7h1v1H4z"
                    fill="currentColor"
                  />
                ) : (
                  <path d="M3 5h6v2H3z" fill="currentColor" />
                )}
              </svg>
            </span>
            Use memory in this chat
          </button>
        ) : null}
      </div>
      <div className="rd-mem-scroll">
        {notice !== null ? (
          <p className="rd-mem-foot" role="alert">
            {notice}
          </p>
        ) : null}
        <div className="rd-mem-h">
          <span>Always sent</span>
          <span className="rd-mem-h-note">Short facts, sent with every chat</span>
        </div>
        {facts.length === 0 ? (
          <p className="rd-mem-empty">
            Nothing yet. Add a fact below, or ask a model to remember something.
          </p>
        ) : (
          <ul className="rd-mem-list">
            {[
              ...facts.map((fact) => ({ kind: "fact" as const, line: fact.line, fact })),
              ...(undo === null
                ? []
                : [{ kind: "undo" as const, line: undo.line + 0.5, fact: null }]),
            ]
              .sort((left, right) => left.line - right.line)
              .map((row) => {
                if (row.kind === "undo") {
                  return (
                    <li className="rd-mem-row" data-testid="memory-undo" key="undo">
                      <span className="rd-mem-tx">Forgotten</span>
                      <button
                        type="button"
                        className="rd-step-undo"
                        onClick={() => void undoForget()}
                      >
                        Undo
                      </button>
                    </li>
                  );
                }
                const fact = row.fact;
                return editing?.line === fact.line ? (
                  <li className="rd-mem-row" data-editing="true" key={fact.line}>
                    <EditingFact
                      fact={fact}
                      elementRef={editElement}
                      onSave={(value) => void saveEdit(fact, value)}
                      onCancel={() => setEditing(null)}
                    />
                    <span className="rd-mem-acts">
                      <button
                        type="button"
                        className="rd-mem-btn"
                        aria-label="Save"
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() =>
                          void saveEdit(fact, editElement.current?.textContent ?? fact.text)
                        }
                      >
                        save
                      </button>
                      <button
                        type="button"
                        className="rd-mem-btn"
                        aria-label="Cancel"
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => setEditing(null)}
                      >
                        cancel
                      </button>
                    </span>
                  </li>
                ) : (
                  <li className="rd-mem-row" key={fact.line}>
                    <span className="rd-mem-tx">{fact.text}</span>
                    <span className="rd-mem-acts">
                      <button
                        type="button"
                        className="rd-mem-btn"
                        aria-label="Edit"
                        onClick={() => beginEdit(fact)}
                      >
                        edit
                      </button>
                      <button
                        type="button"
                        className="rd-mem-btn"
                        aria-label="Forget"
                        onClick={() => void forget(fact)}
                      >
                        ×
                      </button>
                    </span>
                  </li>
                );
              })}
          </ul>
        )}
        <form
          className="rd-mem-add"
          onSubmit={(event) => {
            event.preventDefault();
            void saveNew();
          }}
        >
          <input
            className="t-field"
            aria-label="Add something to remember"
            placeholder="Add something to remember"
            autoCorrect="off"
            autoCapitalize="off"
            value={newFact}
            onChange={(event) => setNewFact(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void saveNew();
              }
            }}
          />
          <button type="submit" className="t-btn">
            Add
          </button>
        </form>
        <div className="rd-mem-h">
          <span>Notes</span>
          <span className="rd-mem-h-note">Looked up when relevant</span>
        </div>
        <ul className="rd-note-list">
          {notes.map((note) => (
            <li
              key={note.slug}
              className="rd-note-row"
              aria-selected="false"
              onClick={() => setSelectedSlug(note.slug)}
            >
              <OverflowText className="rd-note-title" text={note.title} />
              <span className="rd-note-size">{noteSizeText(note)}</span>
              <span className="rd-note-keys">
                {note.keywords.map((keyword) => (
                  <span className="rd-note-key" key={keyword}>
                    {keyword}
                  </span>
                ))}
              </span>
            </li>
          ))}
        </ul>
        <button type="button" className="rd-note-new" onClick={() => void createNote()}>
          + New note
        </button>
        <p className="rd-mem-foot">
          Saved as plain text in <code>.grapple/memory.md</code>.{" "}
          <button
            type="button"
            className="rd-mem-btn"
            onClick={() => workspace.onOpenPath(MEMORY_FILE_PATH, false)}
          >
            Open file
          </button>
        </p>
      </div>
    </>
  );
}

export default function MemoryPane(props: { active: boolean }) {
  return <MemoryPaneContent active={props.active} />;
}
