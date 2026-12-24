import {
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  CSSProperties,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  ReactNode,
} from "react";
import {
  ABOUT_FILE,
  CHAT_FILE_SUFFIX,
  fileNameForTitle,
  titleFromFileName,
} from "../../core/chat-file";
import {
  CHATS_FOLDER,
  UNDO_BAR_MS,
} from "../../core/config";
import {
  formatTokens,
  messageTime,
} from "../../core/library-view";
import { folderLayout } from "../../core/layout";
import {
  clickSelect,
  selectAll,
} from "../../core/list-selection";
import type { ListSelection } from "../../core/list-selection";
import type {
  BoxColor,
  FolderLayout,
  Layout,
  SortKey,
  SortSpec,
} from "../../core/layout";
import { validLibraryName } from "../../core/links";
import {
  baseName,
  edgeName,
  folderLabel,
  parentOf,
} from "../../core/paths";
import {
  libraryList,
  libraryUntrash,
} from "../../ipc/library";
import type {
  Entry,
  TrashItem,
} from "../../ipc/library";
import { getChatFacts } from "../files/chat-facts";
import { CloudMark } from "../files/cloud";
import {
  conflictMarksForEntries,
  conflictOriginalPath,
  orderEntriesWithMarks,
} from "../files/conflicts";
import type { ConflictMark } from "../files/conflicts";
import Confirm from "../primitives/Confirm";
import type { CachedChatFacts } from "../files/chat-facts";
import {
  ChatGlyph,
  FolderSmallIcon,
  NoteGlyph,
} from "../icons/FileIcons";
import FileKindIcon from "../pixels/FileKindIcon";
import {
  isMenuKey,
  isTextInput,
  useContextMenu,
} from "../menu/ContextMenu";
import type { MenuItem } from "../menu/ContextMenu";
import {
  newChatIn,
  openChatPath,
} from "../files/open-chat";
import type { TabOpener } from "../files/open-chat";
import {
  createFolderEntry,
  deleteConflictCopy,
  keepConflictVersion,
  moveEntries,
  moveEntry,
  renameChatEntry,
  trashEntries,
} from "../files/library-ops";
import type { LibraryOpsContext } from "../files/library-ops";
import TrashView from "../files/TrashView";
import { useReplyDeps } from "../reply-deps";
import {
  canDropInto,
  elementAt,
  useListDrag,
} from "../files/useListDrag";
import type { DragTarget } from "../files/useListDrag";
import { useListMarquee } from "../files/useListMarquee";
import OverflowText from "../primitives/OverflowText";

export function displayName(entry: Entry, path: string): string {
  return entry.kind === "chat" ? titleFromFileName(baseName(path)) : entry.name;
}

export function folderColorFor(layout: Layout, path: string, name: string): BoxColor | undefined {
  if (path === CHATS_FOLDER) return "gray";
  const parent = folderLayout(layout, parentOf(path));
  return parent.colors?.[path] ?? (name === CHATS_FOLDER && parentOf(path) === "" ? "gray" : undefined);
}

function isChatsFolder(dir: string, entry: Entry): boolean {
  return dir === "" && entry.kind === "folder" && entry.name === CHATS_FOLDER;
}

function sortValue(
  entry: Entry,
  path: string,
  key: SortKey,
  facts: Record<string, CachedChatFacts>,
): string | number | null {
  if (key === "name" || key === "kind" || key === "model") return displayName(entry, path).toLowerCase();
  if (key === "modified") return entry.modified;
  if (entry.kind !== "chat") return null;
  const fact = facts[path];
  if (!fact) return null;
  if (key === "tokens") return fact.tokens;
  return null;
}

function effectiveSort(sort: SortSpec | null): SortSpec | null {
  if (sort?.key === "cost") return { key: "tokens", direction: sort.direction };
  return sort;
}

function sortEntries(
  entries: Entry[],
  dir: string,
  sort: SortSpec | null,
  facts: Record<string, CachedChatFacts>,
): Entry[] {
  const normalized = effectiveSort(sort);
  const key = normalized?.key ?? "name";
  const direction = normalized?.direction === "desc" ? -1 : 1;
  return [...entries].sort((left, right) => {
    const leftFolder = left.kind === "folder";
    const rightFolder = right.kind === "folder";
    if (leftFolder && !rightFolder) return -1;
    if (rightFolder && !leftFolder) return 1;
    if (leftFolder && rightFolder && dir === "") {
      const leftChats = left.name === CHATS_FOLDER;
      const rightChats = right.name === CHATS_FOLDER;
      if (leftChats && !rightChats) return -1;
      if (rightChats && !leftChats) return 1;
    }
    const leftPath = edgeName(dir, left.name);
    const rightPath = edgeName(dir, right.name);
    const a = sortValue(left, leftPath, key, facts);
    const b = sortValue(right, rightPath, key, facts);
    if (a === null && b === null) return left.name.localeCompare(right.name, undefined, { numeric: true });
    if (a === null) return 1;
    if (b === null) return -1;
    const compared =
      typeof a === "number" && typeof b === "number"
        ? a - b
        : String(a).localeCompare(String(b), undefined, { numeric: true });
    if (compared !== 0) return compared * direction;
    return left.name.localeCompare(right.name, undefined, { numeric: true });
  });
}

interface FlatRow {
  entry: Entry;
  path: string;
  dir: string;
  depth: number;
  locked: boolean;
}

function flatten(
  dir: string,
  depth: number,
  folders: Record<string, Entry[]>,
  facts: Record<string, CachedChatFacts>,
  layout: Layout,
  expanded: Set<string>,
  marksByDir: Record<string, Map<string, ConflictMark>>,
): FlatRow[] {
  const entries = folders[dir];
  if (!entries) return [];
  const sort = folderLayout(layout, dir).sort;
  const marks = marksByDir[dir] ?? new Map<string, ConflictMark>();
  const ordered = orderEntriesWithMarks(sortEntries(entries, dir, sort, facts), marks);
  const out: FlatRow[] = [];
  for (const entry of ordered) {
    const path = edgeName(dir, entry.name);
    const locked = isChatsFolder(dir, entry);
    out.push({ entry, path, dir, depth, locked });
    if (entry.kind === "folder" && expanded.has(path)) {
      out.push(...flatten(path, depth + 1, folders, facts, layout, expanded, marksByDir));
    }
  }
  return out;
}

interface FileViewerProps {
  active: boolean;
  opener: TabOpener;
  dir: string;
  inTrash: boolean;
  trashItems: TrashItem[];
  trashNote: string | null;
  trashError: boolean;
  retentionDays: number;
  nowMs: number;
  layout: Layout;
  libraryRev: number;
  ops: LibraryOpsContext;
  trashButtonRef: React.RefObject<HTMLButtonElement | null>;
  importDropFolder?: string | null;
  importPill?: ReactNode;
  onNavigate: (dir: string) => void;
  onUpdateFolder: (target: string, change: Partial<FolderLayout>) => void;
  onPinPaths: (paths: string[], point: { clientX: number; clientY: number; target: Element | null } | null) => void;
  onExportChat?: (path: string) => void;
  exportDisabled?: (path: string) => boolean;
  onNotice: (message: string | null) => void;
  onTrashDropActive: (active: boolean) => void;
  onRestore: (trashNames: string[]) => void;
  onAskDelete: (trashNames: string[]) => void;
  onAskEmpty: () => void;
  startNaming: number;
}

export default function FileViewer(props: FileViewerProps) {
  const { now } = useReplyDeps();
  const nowMs = Date.parse(now());
  const [folders, setFolders] = useState<Record<string, Entry[]>>({});
  const [facts, setFacts] = useState<Record<string, CachedChatFacts>>({});
  const [conflicts, setConflicts] = useState<Record<string, Map<string, ConflictMark>>>({});
  const [confirmKeep, setConfirmKeep] = useState<{
    originalPath: string;
    copyPath: string;
    copyName: string;
  } | null>(null);
  const [selection, setSelection] = useState<ListSelection>({ selected: [], anchor: null });
  const selected = selection.selected;
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [naming, setNaming] = useState(false);
  const [folderDraft, setFolderDraft] = useState("");
  const [menuTarget, setMenuTarget] = useState<FlatRow | null>(null);
  const [undo, setUndo] = useState<Array<{ path: string; trashName: string }> | null>(null);
  const [moveUndo, setMoveUndo] = useState<{
    items: Array<{ from: string; to: string }>;
    folder: string;
  } | null>(null);
  const listContainerRef = useRef<HTMLDivElement | null>(null);

  const folderSort = effectiveSort(folderLayout(props.layout, props.dir).sort);

  useEffect(() => {
    if (props.startNaming === 0) return;
    setNaming(true);
    setFolderDraft("");
    setRenaming(null);
  }, [props.startNaming]);

  async function loadFolder(target: string, isCancelled: () => boolean): Promise<void> {
    let list: Entry[];
    try {
      list = await libraryList(target);
    } catch {
      if (!isCancelled()) setFolders((prev) => ({ ...prev, [target]: [] }));
      return;
    }
    const nextFacts: Record<string, CachedChatFacts> = {};
    await Promise.all(
      list
        .filter((entry) => entry.kind === "chat")
        .map(async (entry) => {
          const path = edgeName(target, entry.name);
          nextFacts[path] = await getChatFacts(path, entry.modified, entry.cloud === true);
        }),
    );
    if (isCancelled()) return;
    const marks = await conflictMarksForEntries(target, list);
    if (isCancelled()) return;
    setFolders((prev) => ({ ...prev, [target]: list }));
    setFacts((prev) => ({ ...prev, ...nextFacts }));
    setConflicts((prev) => ({ ...prev, [target]: marks }));
  }

  useEffect(() => {
    if (!props.active) return;
    let cancelled = false;
    void loadFolder(props.dir, () => cancelled);
    return () => {
      cancelled = true;
    };
  }, [props.active, props.dir, props.libraryRev]);

  const expandedKey = [...expanded].sort().join("\n");
  useEffect(() => {
    if (!props.active) return;
    let cancelled = false;
    for (const path of expanded) {
      void loadFolder(path, () => cancelled);
    }
    return () => {
      cancelled = true;
    };
  }, [props.active, props.libraryRev, expandedKey]);

  useEffect(() => {
    setSelection({ selected: [], anchor: null });
    setRenaming(null);
    setNaming(false);
    setMenuTarget(null);
    setExpanded(new Set());
  }, [props.dir, props.inTrash]);

  useEffect(() => {
    if (!undo) return;
    const timer = setTimeout(() => setUndo(null), UNDO_BAR_MS);
    return () => clearTimeout(timer);
  }, [undo]);

  useEffect(() => {
    if (!moveUndo) return;
    const timer = setTimeout(() => setMoveUndo(null), UNDO_BAR_MS);
    return () => clearTimeout(timer);
  }, [moveUndo]);

  const rows = useMemo(
    () => flatten(props.dir, 0, folders, facts, props.layout, expanded, conflicts),
    [props.dir, folders, facts, props.layout, expanded, conflicts],
  );
  const rowByPath = useMemo(() => new Map(rows.map((row) => [row.path, row])), [rows]);
  const directCount = folders[props.dir]?.length ?? 0;

  function clearNotice(): void {
    props.onNotice(null);
  }

  function navigate(target: string): void {
    clearNotice();
    props.onNavigate(target);
  }

  function openRow(row: FlatRow): void {
    clearNotice();
    if (row.entry.kind === "folder") {
      navigate(row.path);
    } else if (row.entry.kind === "chat") {
      openChatPath(props.opener, row.path, true);
    } else {
      props.opener.openFile(row.path, true);
    }
  }

  function selectRow(path: string, event: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }): void {
    clearNotice();
    setSelection(
      clickSelect(
        selection,
        path,
        { shift: event.shiftKey, toggle: event.metaKey || event.ctrlKey },
        rows.map((row) => row.path),
      ),
    );
  }

  function toggleExpanded(path: string): void {
    clearNotice();
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  function updateSort(key: SortKey): void {
    clearNotice();
    const current = folderSort;
    const next: SortSpec =
      current?.key === key
        ? { key, direction: current.direction === "asc" ? "desc" : "asc" }
        : { key, direction: "asc" };
    props.onUpdateFolder(props.dir, { sort: next });
  }

  function startRename(row: FlatRow): void {
    clearNotice();
    if (row.locked) return;
    setRenaming(row.path);
    setRenameDraft(
      row.entry.kind === "chat"
        ? titleFromFileName(row.entry.name)
        : row.entry.kind === "about"
          ? ABOUT_FILE
          : row.entry.name,
    );
    setMenuTarget(null);
  }

  async function commitRename(): Promise<void> {
    const path = renaming;
    if (!path) return;
    const row = rowByPath.get(path);
    if (!row) {
      setRenaming(null);
      return;
    }
    const title = renameDraft.trim();
    if (title.length === 0) {
      setRenaming(null);
      return;
    }
    const nextName =
      row.entry.kind === "chat" ? fileNameForTitle(title) + CHAT_FILE_SUFFIX : title;
    if (!validLibraryName(nextName)) {
      props.onNotice("That name can't be used.");
      setRenaming(null);
      return;
    }
    const nextPath = edgeName(row.dir, nextName);
    setRenaming(null);
    if (nextPath === path) return;
    if (rows.some((candidate) => candidate.dir === row.dir && candidate.entry.name === nextName)) {
      props.onNotice(`There's already an item named "${title}" in ${folderLabel(row.dir)}.`);
      return;
    }
    try {
      if (row.entry.kind === "chat") {
        const renamed = await renameChatEntry(path, nextPath, title, props.ops);
        if (!renamed.ok) {
          props.onNotice(renamed.message);
          return;
        }
      } else {
        await moveEntry(path, nextPath, props.ops);
      }
      setSelection({ selected: [nextPath], anchor: nextPath });
    } catch (error: unknown) {
      props.onNotice(error instanceof Error ? error.message : "That name could not be saved.");
    }
  }

  async function movePathsToFolder(
    sources: string[],
    folder: string,
    label = folderLabel(folder),
  ): Promise<void> {
    clearNotice();
    const outcome = await moveEntries(sources, folder, props.ops);
    if (outcome.refused) props.onNotice(outcome.refused);
    if (outcome.notice) props.onNotice(outcome.notice);
    if (outcome.error) props.onNotice(outcome.error);
    if (outcome.moved.length > 0) {
      setSelection({ selected: [], anchor: null });
      setMoveUndo({ items: outcome.moved, folder: label });
    }
  }

  async function undoMove(): Promise<void> {
    const current = moveUndo;
    if (!current) return;
    setMoveUndo(null);
    clearNotice();
    for (const item of current.items) {
      try {
        await moveEntry(item.to, item.from, props.ops);
      } catch (error: unknown) {
        props.onNotice(error instanceof Error ? error.message : "That item could not be moved.");
      }
    }
  }

  function removePathsOptimistically(paths: string[]): void {
    const set = new Set(paths);
    setFolders((prev) => {
      const next: Record<string, Entry[]> = {};
      for (const [key, list] of Object.entries(prev)) {
        if (paths.some((path) => key === path || key.startsWith(`${path}/`))) continue;
        next[key] = list.filter((entry) => !set.has(edgeName(key, entry.name)));
      }
      return next;
    });
    setSelection({ selected: [], anchor: null });
    setRenaming(null);
    setExpanded((current) => {
      const next = new Set(current);
      for (const path of current) {
        if (paths.some((removed) => path === removed || path.startsWith(`${removed}/`))) next.delete(path);
      }
      return next;
    });
  }

  async function trashPaths(paths: string[]): Promise<void> {
    if (paths.length === 0) return;
    clearNotice();
    const result = await trashEntries(paths, props.ops);
    if (result.refused) {
      props.onNotice(result.refused);
      return;
    }
    if (result.moved.length > 0) {
      removePathsOptimistically(result.moved.map((item) => item.path));
      setUndo(result.moved);
    }
    if (result.error) props.onNotice(result.error);
  }

  async function undoTrash(): Promise<void> {
    if (!undo) return;
    const items = undo;
    setUndo(null);
    for (const item of items) {
      try {
        await libraryUntrash(item.trashName, item.path);
      } catch (error: unknown) {
        props.onNotice(error instanceof Error ? error.message : "That item could not be restored.");
      }
    }
    props.ops.bumpLibrary();
  }

  function overTrash(clientX: number, clientY: number): boolean {
    const element = props.trashButtonRef.current;
    if (!element) return false;
    const rect = element.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return false;
    return (
      clientX >= rect.left &&
      clientX <= rect.right &&
      clientY >= rect.top &&
      clientY <= rect.bottom
    );
  }

  const selectedFor = (row: FlatRow): string[] =>
    selected.includes(row.path) ? [...selected] : [row.path];

  const targetConflict = menuTarget?.dir !== undefined
    ? conflicts[menuTarget.dir]?.get(menuTarget.entry.name)
    : undefined;
  const menuItems: MenuItem[] = menuTarget
    ? targetConflict !== undefined
      ? [
          {
            label: "Keep this version",
            onSelect: () => {
              setConfirmKeep({
                originalPath: conflictOriginalPath(menuTarget.dir, targetConflict),
                copyPath: menuTarget.path,
                copyName: menuTarget.entry.name,
              });
              setMenuTarget(null);
            },
          },
          {
            label: "Delete copy",
            onSelect: () => {
              const path = menuTarget.path;
              setMenuTarget(null);
              void deleteConflictCopy(path, props.ops).then((result) => {
                if (!result.ok) props.onNotice(result.message ?? "That copy could not be moved to Trash.");
              });
            },
          },
        ]
      : [
        { label: "Open", onSelect: () => openRow(menuTarget) },
        ...(menuTarget.entry.kind === "folder"
          ? [{ label: "New chat here", onSelect: () => newChatIn(props.opener, menuTarget.path) }]
          : []),
        ...(menuTarget.entry.kind === "folder" || menuTarget.entry.kind === "chat"
          ? [
              {
                label: "Pin to desktop",
                onSelect: () => props.onPinPaths(selectedFor(menuTarget), null),
              },
            ]
          : []),
        {
          label: "Rename",
          disabled: menuTarget.locked,
          onSelect: () => startRename(menuTarget),
        },
        ...(menuTarget.entry.kind === "chat"
          ? [
              {
                label: "Export…",
                shortcut: "⇧⌘E",
                disabled: props.exportDisabled?.(menuTarget.path) === true,
                onSelect: () => props.onExportChat?.(menuTarget.path),
              },
            ]
          : []),
        { separator: true },
        {
          label: "Move to Trash",
          disabled: menuTarget.locked,
          onSelect: () => void trashPaths(selectedFor(menuTarget)),
        },
      ]
    : [];
  const menu = useContextMenu(menuItems, "Row menu");

  const trashMenuItems: MenuItem[] = [
    {
      label: "Restore",
      onSelect: () => {
        const names = selected.length > 0 ? [...selected] : [];
        if (names.length > 0) props.onRestore(names);
      },
    },
    {
      label: "Delete…",
      onSelect: () => {
        if (selected.length > 0) props.onAskDelete([...selected]);
      },
    },
  ];
  const trashMenu = useContextMenu(trashMenuItems, "Trash item menu");

  function nameForPath(path: string): string {
    const row = rowByPath.get(path);
    return row ? displayName(row.entry, path) : baseName(path);
  }

  function toggleExpandedPath(path: string): void {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  function resolveHomeDrop(
    clientX: number,
    clientY: number,
    fallback: Element | null,
    sources: string[],
  ): DragTarget | null {
    if (overTrash(clientX, clientY)) return { kind: "trash", label: "Trash" };
    const element = elementAt(clientX, clientY, fallback);
    if (!element) return null;
    const trashEl = element.closest("[data-drop-trash]");
    if (trashEl && trashEl === props.trashButtonRef.current) {
      return { kind: "trash", label: "Trash" };
    }
    const folderEl = element.closest<HTMLElement>("[data-drop-folder]");
    if (folderEl) {
      const folder = folderEl.dataset.dropFolder ?? "";
      if (folder === props.dir || !canDropInto(sources, folder)) return null;
      const label = folderEl.dataset.dropLabel ?? folderLabel(folder);
      const collapsed =
        folderEl.classList.contains("rd-frow") &&
        folderEl.getAttribute("aria-expanded") === "false";
      return {
        kind: "folder",
        path: folder,
        label,
        ...(collapsed ? { expand: () => toggleExpandedPath(folder) } : {}),
      };
    }
    if (element.closest('[data-testid="files-home"], .rd-desk')) {
      return { kind: "desktop", label: "" };
    }
    return null;
  }

  const drag = useListDrag({
    resolve: resolveHomeDrop,
    onDrop: (sources, target, details) => {
      if (!target) return;
      if (target.kind === "trash") {
        void trashPaths(sources);
        return;
      }
      if (target.kind === "folder" && target.path !== undefined) {
        void movePathsToFolder(sources, target.path, target.label);
        return;
      }
      if (target.kind === "desktop") {
        props.onPinPaths(sources, {
          clientX: details.clientX,
          clientY: details.clientY,
          target: details.target,
        });
      }
    },
    onStart: (sources) => {
      clearNotice();
      setSelection((current) => ({
        selected: sources,
        anchor:
          current.anchor !== null && sources.includes(current.anchor)
            ? current.anchor
            : (sources[0] ?? null),
      }));
    },
    nameFor: nameForPath,
  });

  const marquee = useListMarquee({
    containerRef: listContainerRef,
    rowSelector: ".rd-frow[data-path], .rd-gitem[data-path]",
    pathOf: (element) => element.dataset.path ?? null,
    ignoreSelector:
      ".rd-frow, .rd-gitem, button, input, textarea, [contenteditable='true']",
    base: selection.selected,
    onSelect: (paths) =>
      setSelection((current) => ({
        selected: paths,
        anchor:
          current.anchor !== null && paths.includes(current.anchor)
            ? current.anchor
            : (paths[0] ?? null),
      })),
  });

  const emptyMenu = useContextMenu(
    [
      {
        label: "New chat here",
        onSelect: () => {
          clearNotice();
          newChatIn(props.opener, props.dir);
        },
      },
      {
        label: "New folder",
        onSelect: () => {
          clearNotice();
          setFolderDraft("");
          setNaming(true);
        },
      },
      { separator: true },
      {
        label: "Select all",
        onSelect: () => selectAllVisible(),
      },
    ],
    "Folder menu",
  );

  useEffect(() => {
    props.onTrashDropActive(drag.target?.kind === "trash");
  }, [drag.target?.kind, props.onTrashDropActive]);

  function selectAllVisible(): void {
    const container = listContainerRef.current;
    if (!container) return;
    const order = [...container.querySelectorAll<HTMLElement>("[data-path]")]
      .map((element) => element.dataset.path ?? null)
      .filter((path): path is string => path !== null);
    setSelection(selectAll(order));
  }

  function listKeyDown(event: ReactKeyboardEvent): void {
    if (
      (event.metaKey || event.ctrlKey) &&
      event.key.toLowerCase() === "a" &&
      !isTextInput(event.target)
    ) {
      event.preventDefault();
      selectAllVisible();
    }
  }

  function openEmptyMenu(event: ReactMouseEvent): void {
    if (
      event.target instanceof Element &&
      event.target.closest(".rd-frow, .rd-gitem, input, button, textarea")
    ) {
      return;
    }
    event.preventDefault();
    clearNotice();
    emptyMenu.openAt(event.clientX, event.clientY);
  }

  function onRowPointerDown(row: FlatRow, event: ReactPointerEvent): void {
    if (event.button !== 0 || row.locked) return;
    const target = event.target;
    if (target instanceof Element && target.closest("input, button, textarea")) return;
    const selectedUnlocked = selected.filter((path) => !rowByPath.get(path)?.locked);
    const isSelected = selectedUnlocked.includes(row.path);
    const sources = isSelected ? selectedUnlocked : [row.path];
    if (sources.length === 0) return;
    drag.beginDrag(event, sources);
  }

  function rowKeyDown(row: FlatRow, event: ReactKeyboardEvent): void {
    if (isMenuKey(event)) {
      event.preventDefault();
      event.stopPropagation();
      if (!selected.includes(row.path)) {
        setSelection({ selected: [row.path], anchor: row.path });
      }
      setMenuTarget(row);
      menu.openForElement(event.currentTarget as HTMLElement);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      openRow(row);
      return;
    }
    if (event.key === "ArrowRight" && row.entry.kind === "folder" && !expanded.has(row.path)) {
      event.preventDefault();
      toggleExpanded(row.path);
      return;
    }
    if (event.key === "ArrowLeft" && row.entry.kind === "folder" && expanded.has(row.path)) {
      event.preventDefault();
      toggleExpanded(row.path);
    }
  }

  function commitNewFolder(): void {
    const typed = folderDraft.trim();
    setNaming(false);
    setFolderDraft("");
    if (typed.length === 0) return;
    if (!validLibraryName(typed)) {
      props.onNotice("That name can't be used.");
      return;
    }
    const existing = (folders[props.dir] ?? []).map((entry) => entry.name);
    let name = typed;
    let counter = 2;
    while (existing.includes(name)) {
      name = `${typed} ${counter}`;
      counter += 1;
    }
    const path = edgeName(props.dir, name);
    void createFolderEntry(path, props.ops).catch((error: unknown) => {
      props.onNotice(error instanceof Error ? error.message : "That folder could not be made.");
    });
  }

  function handleFilesPointerDown(event: ReactPointerEvent<HTMLElement>): void {
    if (event.button !== 0) return;
    const target = event.target;
    if (
      target instanceof Element &&
      target.closest(".rd-frow, .rd-gitem, .rd-path, .rd-cols, button, input, textarea, [role='menu']")
    ) {
      return;
    }
    setSelection({ selected: [], anchor: null });
    if (renaming) void commitRename();
    if (naming) commitNewFolder();
  }

  if (props.inTrash) {
    return (
      <>
        <TrashView
          items={props.trashItems}
          retentionDays={props.retentionDays}
          nowMs={props.nowMs}
          selected={[...selected]}
          note={props.trashNote}
          errorLine={props.trashError ? "Couldn't clear old items from the Trash." : null}
          onSelect={(trashName, additive) =>
            setSelection((current) => ({
              selected: additive
                ? current.selected.includes(trashName)
                  ? current.selected.filter((item) => item !== trashName)
                  : [...current.selected, trashName]
                : [trashName],
              anchor: trashName,
            }))
          }
          onRestore={props.onRestore}
          onAskDelete={props.onAskDelete}
          onAskEmpty={props.onAskEmpty}
          onNavigate={navigate}
          onContextMenu={(trashName, x, y) => {
            if (!selected.includes(trashName)) {
              setSelection({ selected: [trashName], anchor: trashName });
            }
            trashMenu.openAt(x, y);
          }}
        />
        {trashMenu.menu}
      </>
    );
  }

  const crumbs = props.dir.split("/").filter((part) => part.length > 0);
  const nowDate = nowMs;

  return (
    <>
      <section
        className="rd-files"
        aria-label="Files"
        data-drop-dir={props.dir}
        onKeyDown={listKeyDown}
        onPointerDown={handleFilesPointerDown}
      >
        <nav className="rd-path" aria-label="Path">
          <button
            type="button"
            className={`rd-path-seg${
              (drag.target?.kind === "folder" && drag.target.path === "") ||
              props.importDropFolder === ""
                ? " is-drop"
                : ""
            }`}
            data-drop-folder=""
            data-drop-label="Grapple"
            aria-current={crumbs.length === 0 ? "page" : undefined}
            onClick={() => navigate("")}
          >
            Library
          </button>
          {crumbs.map((part, index) => {
            const path = crumbs.slice(0, index + 1).join("/");
            return (
              <span key={path} style={{ display: "contents" }}>
                <span className="rd-path-sep">/</span>
                <button
                  type="button"
                  className={`rd-path-seg${
                    (drag.target?.kind === "folder" && drag.target.path === path) ||
                    props.importDropFolder === path
                      ? " is-drop"
                      : ""
                  }`}
                  data-drop-folder={path}
                  data-drop-label={part}
                  aria-current={index === crumbs.length - 1 ? "page" : undefined}
                  onClick={() => navigate(path)}
                >
                  {part}
                </button>
              </span>
            );
          })}
          <span className="rd-path-tail">{`${directCount} ${directCount === 1 ? "item" : "items"}`}</span>
        </nav>

        <div role="grid" aria-label={props.dir.length === 0 ? "Grapple" : baseName(props.dir)} style={{ display: "flex", flexDirection: "column", minHeight: 0, flex: 1 }}>
          {folderLayout(props.layout, props.dir).view === "icons" ? (
            <div
              ref={listContainerRef}
              className="rd-grid"
              role="listbox"
              aria-label={props.dir.length === 0 ? "Grapple" : baseName(props.dir)}
              onPointerDown={marquee.onPointerDown}
              onContextMenu={openEmptyMenu}
            >
              {marquee.rect ? <div className="selection-rect" style={marquee.rect} /> : null}
              {naming ? (
                <div className="rd-gitem">
                  <FolderSmallIcon />
                  <input
                    className="file-rename rd-rename"
                    aria-label="Folder name"
                    autoFocus
                    value={folderDraft}
                    onChange={(event) => setFolderDraft(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        commitNewFolder();
                      }
                      if (event.key === "Escape") {
                        event.preventDefault();
                        setNaming(false);
                        setFolderDraft("");
                      }
                    }}
                  />
                </div>
              ) : null}
              {rows
                .filter((row) => row.depth === 0)
                .map((row) => {
                  const selectedNow = selected.includes(row.path);
                  const fact = facts[row.path];
                  const conflictHere = conflicts[row.dir]?.has(row.entry.name) === true;
                  const sub = conflictHere
                    ? "Conflict copy"
                    : row.entry.kind === "chat"
                      ? fact
                        ? `${fact.tokens === null ? "?" : formatTokens(fact.tokens)} tokens`
                        : ""
                      : "";
                  return (
                    <div
                      key={row.path}
                      role="option"
                      aria-selected={selectedNow}
                      tabIndex={0}
                      className={`rd-gitem${
                        (drag.target?.kind === "folder" && drag.target.path === row.path) ||
                        props.importDropFolder === row.path
                          ? " is-drop"
                          : ""
                      }${drag.dragging.includes(row.path) ? " is-dragging" : ""}`}
                      data-path={row.path}
                      data-drop-folder={row.entry.kind === "folder" ? row.path : undefined}
                      data-drop-label={row.entry.kind === "folder" ? row.entry.name : undefined}
                      title={fact?.unknownTitle ?? undefined}
                      onPointerDown={(event) => onRowPointerDown(row, event)}
                      onClick={(event) => {
                        if (drag.justDragged()) return;
                        selectRow(row.path, event);
                      }}
                      onDoubleClick={() => openRow(row)}
                      onContextMenu={(event) => {
                        event.preventDefault();
                        if (!selected.includes(row.path)) {
                          setSelection({ selected: [row.path], anchor: row.path });
                        }
                        setMenuTarget(row);
                        menu.openAt(event.clientX, event.clientY, event.currentTarget);
                      }}
                      onKeyDown={(event) => rowKeyDown(row, event)}
                    >
                      {
                        row.entry.kind === "folder" ? (
                          <FolderSmallIcon color={folderColorFor(props.layout, row.path, row.entry.name)} />
                        ) : row.entry.kind === "about" ? (
                          <NoteGlyph />
                        ) : row.entry.kind === "chat" ? (
                          <ChatGlyph />
                        ) : (
                          <FileKindIcon name={row.entry.name} />
                        )
                      }
                      <OverflowText className="rd-gitem-name" text={displayName(row.entry, row.path)} />
                      <span className="rd-gitem-sub">{sub}</span>
                    </div>
                  );
                })}
            </div>
          ) : (
            <>
                <div className="rd-cols" role="row">
              <span />
              {(
                [
                  ["name", "name"],
                  ["modified", "modified"],
                  ["tokens", "tokens"],
                ] as Array<[SortKey, string]>
              ).map(([key, label]) => {
                const active = (folderSort?.key ?? "name") === key;
                const direction = folderSort?.direction ?? "asc";
                return (
                  <button
                    key={key}
                    type="button"
                    className={key === "name" ? "rd-col" : "rd-col rd-col--num"}
                    role="columnheader"
                    aria-sort={active ? (direction === "asc" ? "ascending" : "descending") : "none"}
                    onClick={() => updateSort(key)}
                  >
                    {label}
                    {active ? (direction === "asc" ? " ↑" : " ↓") : ""}
                  </button>
                );
              })}
          </div>

              <div
                ref={listContainerRef}
                className="rd-list"
                onPointerDown={marquee.onPointerDown}
                onContextMenu={openEmptyMenu}
              >
              {marquee.rect ? <div className="selection-rect" style={marquee.rect} /> : null}
              {naming ? (
                <div className="rd-frow" role="row" style={{ "--depth": 0 } as CSSProperties}>
                  <span className="rd-frow-ico">
                    <FolderSmallIcon />
                  </span>
                  <span className="rd-frow-name">
                    <span className="rd-frow-twist" aria-hidden="true" />
                    <input
                      className="file-rename rd-rename"
                      aria-label="Folder name"
                      autoFocus
                      value={folderDraft}
                      onChange={(event) => setFolderDraft(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          commitNewFolder();
                        }
                        if (event.key === "Escape") {
                          event.preventDefault();
                          setNaming(false);
                          setFolderDraft("");
                        }
                      }}
                    />
                  </span>
                  <span className="rd-frow-num">—</span>
                  <span className="rd-frow-num">—</span>
                </div>
              ) : null}
              {rows.map((row) => {
                const { entry, path, depth, locked } = row;
                const isFolder = entry.kind === "folder";
                const isExpanded = expanded.has(path);
                const selectedNow = selected.includes(path);
                const drop =
                  (drag.target?.kind === "folder" && drag.target.path === path) ||
                  props.importDropFolder === path;
                const fact = facts[path];
                const factCell =
                  entry.kind !== "chat" ? (
                    "—"
                  ) : fact === undefined ? (
                    ""
                  ) : (
                    <span className="rd-frow-tok">
                      {fact.tokens === null ? "?" : formatTokens(fact.tokens)}
                    </span>
                  );
                const classes = [
                  "rd-frow",
                  drop ? "is-drop" : "",
                  locked ? "is-locked" : "",
                  drag.dragging.includes(path) ? "is-dragging" : "",
                ]
                  .filter((name) => name.length > 0)
                  .join(" ");
                return (
                  <div
                    key={path}
                    role="row"
                    tabIndex={0}
                    aria-selected={selectedNow}
                    aria-expanded={isFolder ? isExpanded : undefined}
                    className={classes}
                    data-path={path}
                    data-drop-folder={isFolder ? path : undefined}
                    data-drop-label={isFolder ? entry.name : undefined}
                    style={{ "--depth": depth } as CSSProperties}
                    onPointerDown={(event) => onRowPointerDown(row, event)}
                    onClick={(event) => {
                      if (drag.justDragged()) return;
                      selectRow(path, event);
                    }}
                    onDoubleClick={() => openRow(row)}
                    onContextMenu={(event) => {
                      if (event.target instanceof HTMLElement && (event.target.tagName === "INPUT" || event.target.tagName === "TEXTAREA")) return;
                      event.preventDefault();
                      if (!selected.includes(path)) {
                        setSelection({ selected: [path], anchor: path });
                      }
                      setMenuTarget(row);
                      menu.openAt(event.clientX, event.clientY, event.currentTarget);
                    }}
                    onKeyDown={(event) => {
                      if (renaming === path) return;
                      rowKeyDown(row, event);
                    }}
                  >
                    <span className="rd-frow-ico">
                      {isFolder ? (
                        <FolderSmallIcon color={folderColorFor(props.layout, path, entry.name)} />
                      ) : entry.kind === "about" ? (
                        <NoteGlyph />
                      ) : entry.kind === "chat" ? (
                        <ChatGlyph />
                      ) : (
                        <FileKindIcon name={entry.name} />
                      )}
                    </span>
                    <span className="rd-frow-name">
                      {isFolder ? (
                        <button
                          type="button"
                          className="rd-frow-twist"
                          aria-label={`${isExpanded ? "Collapse" : "Expand"} ${entry.name}`}
                          aria-expanded={isExpanded}
                          onClick={(event) => {
                            event.stopPropagation();
                            toggleExpanded(path);
                          }}
                        >
                          {isExpanded ? "▾" : "▸"}
                        </button>
                      ) : (
                        <span className="rd-frow-twist" aria-hidden="true" />
                      )}
                      {renaming === path ? (
                        <input
                          className="file-rename rd-rename"
                          aria-label="Name"
                          autoFocus
                          value={renameDraft}
                          onClick={(event) => event.stopPropagation()}
                          onFocus={(event) => event.currentTarget.select()}
                          onChange={(event) => setRenameDraft(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === "Enter") {
                              event.preventDefault();
                              void commitRename();
                            }
                            if (event.key === "Escape") {
                              event.preventDefault();
                              setRenaming(null);
                            }
                          }}
                        />
                      ) : (
                        <>
                          <OverflowText
                            text={isFolder ? `${entry.name}/` : displayName(entry, path)}
                          />
                          <CloudMark path={path} cloud={entry.cloud} />
                        </>
                      )}
                    </span>
                    {conflicts[row.dir]?.has(entry.name) ? (
                      <span className="rd-link-note rd-conflict-note" data-mode="read">
                        Conflict copy
                      </span>
                    ) : (
                      <span className="rd-frow-num">
                        {entry.modified > 0 ? messageTime(entry.modified, nowDate) : "—"}
                      </span>
                    )}
                    <span className="rd-frow-num" title={fact?.unknownTitle ?? undefined}>
                      {factCell}
                    </span>
                  </div>
                );
              })}
              </div>
            </>
          )}
        </div>
        {undo ? (
          <div className="undo-bar" role="status">
            <span>
              Moved {undo.length} {undo.length === 1 ? "item" : "items"} to Trash.
            </span>
            <button type="button" onClick={() => void undoTrash()}>
              Undo
            </button>
          </div>
        ) : null}

        {moveUndo ? (
          <div className="undo-bar" role="status">
            <span>
              Moved {moveUndo.items.length} {moveUndo.items.length === 1 ? "item" : "items"} to{" "}
              {moveUndo.folder}.
            </span>
            <button type="button" onClick={() => void undoMove()}>
              Undo
            </button>
          </div>
        ) : null}
        {props.importPill}
      </section>

      {menu.menu}
      {trashMenu.menu}
      {emptyMenu.menu}
      {drag.chip}
      {confirmKeep !== null ? (
        <Confirm
          title={`Keep “${confirmKeep.copyName}”?`}
          detail="The original moves to Trash."
          confirmLabel="Keep this version"
          onCancel={() => setConfirmKeep(null)}
          onConfirm={() => {
            const pending = confirmKeep;
            setConfirmKeep(null);
            void keepConflictVersion(pending.originalPath, pending.copyPath, props.ops).then(
              (result) => {
                if (!result.ok) {
                  props.onNotice(result.message ?? "That version could not be kept.");
                }
              },
            );
          }}
        />
      ) : null}
    </>
  );
}
