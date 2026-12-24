import {
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  CSSProperties,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  TransitionEvent as ReactTransitionEvent,
} from "react";
import {
  CHAT_FILE_SUFFIX,
  fileNameForTitle,
  titleFromFileName,
} from "../../core/chat-file";
import type { ChatFile } from "../../core/chat-file";
import {
  CHAT_MIN_W,
  CHAT_SELECT_EDGE_PX,
  CHAT_SELECT_SCROLL_MAX_PX,
  UNDO_BAR_MS,
  PANE_FILE_MAX,
  PANE_FILE_MIN,
  PANE_LEFT_MAX,
  PANE_LEFT_MIN,
  PANE_LEFT_W,
  PANE_RAIL_W,
  PANE_RIGHT_MAX,
  PANE_RIGHT_MIN,
  WORK_GAP,
  WORK_PAD,
} from "../../core/config";
import { solveWorkspace } from "../../core/layout";
import type { Layout } from "../../core/layout";
import {
  paneLimitsFor,
  paneWidthFor,
} from "../../core/panes";
import type {
  PaneFit,
  PaneSizes,
  PaneTab,
} from "../../core/panes";
import type { RecentItem } from "../../core/recent";
import {
  baseName,
  edgeName,
  parentOf,
} from "../../core/paths";
import {
  clickSelect,
  selectAll,
} from "../../core/list-selection";
import type { ListSelection } from "../../core/list-selection";
import {
  projectFolderOf,
  projectOf,
} from "../../core/tabs";
import type { PendingFile } from "../../core/attachments";
import type { LoadedImage, ModelRef } from "../../core/types";
import { validLibraryName } from "../../core/links";
import type {
  LinkedFolder,
  LinkMode,
} from "../../core/links";
import {
  linkPath,
  linkPickFolder,
  linkRelink,
  linkSetMode,
  linkShowInFinder,
  linkUnlink,
  projectLinks,
} from "../../ipc/links";
import {
  libraryTrashList,
  libraryUntrash,
} from "../../ipc/library";
import {
  createFolderEntry,
  deleteConflictCopy,
  keepConflictVersion,
  moveEntry,
  moveEntries,
  renameChatEntry,
  trashEntries,
} from "../files/library-ops";
import type { LibraryOpsContext } from "../files/library-ops";
import { useImportDrop } from "../files/useImportDrop";
import { useSelectionDismiss } from "../files/useSelectionDismiss";
import { overlayCount } from "../overlays";
import {
  canDropInto,
  elementAt,
  useListDrag,
} from "../files/useListDrag";
import type { DragTarget } from "../files/useListDrag";
import { errorText } from "../../core/errors";
import { useListMarquee } from "../files/useListMarquee";
import WorkspaceSidebar from "./WorkspaceSidebar";
import WorkspaceRightPane from "./WorkspaceRightPane";
import { createFrameQueue } from "../raf-queue";
import {
  newChatIn,
  openChatPath,
} from "../files/open-chat";
import type { TabOpener } from "../files/open-chat";
import {
  removeThreadAtPath,
  renameThreadAtPath,
} from "../files/chat-store";
import { conflictForPath } from "../files/conflicts";
import {
  isTextInput,
  useContextMenu,
} from "../menu/ContextMenu";
import type { MenuItem } from "../menu/ContextMenu";
import Confirm from "../primitives/Confirm";
import {
  loadExpandedChats,
  saveExpandedChats,
  subscribeExpandedChats,
} from "../prefs";
import ChatPanel from "./ChatPanel";
import type { FindJump } from "./find-jump";
import type { ExportChatRequest } from "../export-target";
import { WorkspaceContext } from "./workspace-context";
import type {
  ChatView,
  ReceiptSelection,
  WorkspaceContextValue,
} from "./workspace-context";

export interface WorkspaceProps {
  tabId: string;
  kind: "chat";
  /** The folder the tab's chat is in. */
  dir: string;
  /** The saved chat path. Null for an unsaved chat. */
  path: string | null;
  /** The file open in this tab's right pane, if any. */
  openFile?: string | null;
  /** Clears the open file and restores the pane's earlier tab. */
  onCloseFile?: () => void;
  initialThread?: string;
  initialModel: ModelRef | null;
  noProviderConnected?: boolean;
  active: boolean;
  opener: TabOpener;
  panes: PaneSizes;
  libraryRev: number;
  layout?: Layout;
  ops: LibraryOpsContext;
  onTrackWrite: (promise: Promise<void>) => void;
  openPaths: string[];
  onPanesChange: (next: PaneSizes) => void;
  onRevealInHome: (path: string) => void;
  onShowTrash: () => void;
  onOpenSettings: () => void;
  onExportChat?: (request: ExportChatRequest) => void;
  canExportChat?: (path: string) => boolean;
  onNewChatCommand?: () => void;
  onNewTab?: () => void;
  onOpenSearch?: () => void;
  onTabPathChange: (path: string) => void;
  onTitleChange: (title: string) => void;
  onThreadChange: (thread: string | undefined) => void;
  onModelChange: (model: ModelRef) => void;
  onModelChosen: (model: ModelRef) => void;
  onBusyChange: (busy: boolean) => void;
  onNeedsYouChange?: (needs: boolean) => void;
  findJump?: FindJump | null;
  onFindJumpDone?: (token: number) => void;
  findClear?: number | null;
  onDraftChange?: (hasDraft: boolean) => void;
  renameToken?: number;
  recent: RecentItem[];
  onRecentTouch: (item: RecentItem) => void;
  initialPrompt?: string;
  initialImages?: LoadedImage[];
  initialFiles?: PendingFile[];
  initialTools?: ChatFile["tools"];
  initialEffort?: import("../../core/effort").EffortLevel;
  initialResearch?: boolean;
  busyPaths?: ReadonlySet<string>;
  unseenPaths?: ReadonlySet<string>;
  needsPaths?: ReadonlySet<string>;
  onRegisterStop?: (tabId: string, stop: (() => void) | null) => void;
}

const EMPTY_LAYOUT: Layout = { version: 1, folders: {} };

function solveAt(windowWidth: number, input: PaneSizes): PaneFit {
  const tab = input.tab ?? "receipt";
  const limits = paneLimitsFor(tab);
  const preferredRight = paneWidthFor(tab, input);
  const preferredLeft = Math.min(
    PANE_LEFT_MAX,
    Math.max(PANE_LEFT_MIN, input.left),
  );
  const rightPreferred = input.open
    ? Math.min(limits.max, Math.max(limits.min, preferredRight))
    : PANE_RAIL_W;
  const width =
    windowWidth > 0
      ? windowWidth
      : 2 * WORK_PAD + 2 * WORK_GAP + CHAT_MIN_W + preferredLeft + rightPreferred;
  const solved = solveWorkspace({
    width,
    left: input.left,
    right: preferredRight,
    rightMin: limits.min,
    rightMax: limits.max,
    collapsed: !input.open,
  });
  return { left: solved.left, right: solved.right, rail: solved.rightCollapsed };
}

function itemTitle(path: string): string {
  return path.endsWith(CHAT_FILE_SUFFIX) ? titleFromFileName(baseName(path)) : baseName(path);
}

export type MenuTarget =
  | { path: string; kind: "chat" | "folder" | "about" | "file" }
  | { path: string; kind: "thread"; threadId: string; name: string }
  | { kind: "empty" };

export type SidebarUndo =
  | { kind: "move"; items: Array<{ from: string; to: string }>; folder: string }
  | { kind: "trash"; items: Array<{ path: string; trashName: string }> };

export default function Workspace(props: WorkspaceProps) {
  const [selectedReceipt, setSelectedReceipt] = useState<ReceiptSelection | null>(null);
  const [chatView, setChatView] = useState<ChatView | null>(null);
  const threadSelect = useRef<((threadId: string) => void) | null>(null);
  const threadPromote = useRef<((threadId: string) => Promise<string | null>) | null>(null);
  const threadRemove = useRef<((threadId: string) => Promise<string | null>) | null>(null);
  const threadRename = useRef<((threadId: string, name: string) => Promise<string | null>) | null>(
    null,
  );
  const memoryToggle = useRef<((off: boolean) => void) | null>(null);
  const chatRename = useRef<((title: string) => Promise<boolean>) | null>(null);
  const [pressedReceiptId, setPressedReceiptId] = useState<string | null>(null);
  const [todayRev, setTodayRev] = useState(0);
  const [wideFile, setWideFile] = useState(false);
  const [needsYou, setNeedsYou] = useState(false);
  const [paneMoving, setPaneMoving] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [expandedChats, setExpandedChats] = useState<Set<string>>(
    () => new Set(loadExpandedChats()),
  );

  useEffect(
    () => subscribeExpandedChats(() => setExpandedChats(new Set(loadExpandedChats()))),
    [],
  );
  const [hiddenRows, setHiddenRows] = useState<Set<string>>(new Set());
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [renamingThread, setRenamingThread] = useState<{
    path: string;
    threadId: string;
  } | null>(null);
  const [threadDraft, setThreadDraft] = useState("");
  const [confirmThreadDelete, setConfirmThreadDelete] = useState<{
    path: string;
    threadId: string;
    name: string;
  } | null>(null);
  const layout = props.layout ?? EMPTY_LAYOUT;
  const [naming, setNaming] = useState(false);
  const [folderDraft, setFolderDraft] = useState("");
  const [links, setLinks] = useState<LinkedFolder[]>([]);
  const [linkedView, setLinkedView] = useState<{ name: string; path: string } | null>(null);
  const [linkMenuTarget, setLinkMenuTarget] = useState<{
    link: LinkedFolder;
    path: string;
  } | null>(null);
  const [allowEditsLink, setAllowEditsLink] = useState<LinkedFolder | null>(null);
  const [unlinkLink, setUnlinkLink] = useState<LinkedFolder | null>(null);
  const [confirmKeepConflict, setConfirmKeepConflict] = useState<{
    originalPath: string;
    copyPath: string;
    copyName: string;
  } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [sidebarUndo, setSidebarUndo] = useState<SidebarUndo | null>(null);
  const [treeSelection, setTreeSelection] = useState<ListSelection>({ selected: [], anchor: null });
  const [recentSelection, setRecentSelection] = useState<ListSelection>({
    selected: [],
    anchor: null,
  });
  const [dragList, setDragList] = useState<"tree" | "recent">("tree");
  const [revealTarget, setRevealTarget] = useState<{ path: string; token: number } | null>(null);
  const [trashCount, setTrashCount] = useState(0);
  const [segSliding, setSegSliding] = useState(false);
  const segSlideIntent = useRef(false);
  const [, setRailVersion] = useState(0);
  const widthRef = useRef(0);
  const railRef = useRef(false);
  const paneInputRef = useRef(props.panes);
  const activePaneTabRef = useRef<PaneTab>("receipt");
  const fitRef = useRef<{ left: number; right: number; rail: boolean }>({
    left: props.panes.left,
    right: props.panes.right,
    rail: !props.panes.open,
  });
  const leftSashRef = useRef<HTMLSpanElement>(null);
  const rightSashRef = useRef<HTMLSpanElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const leftRef = useRef<HTMLElement>(null);
  const dirRef = useRef<HTMLDivElement>(null);
  const segtabsRef = useRef<HTMLDivElement>(null);
  const segIndRef = useRef<HTMLSpanElement>(null);
  const segQueueRef = useRef<ReturnType<typeof createFrameQueue> | null>(null);
  const hasFileRef = useRef(false);
  const sidebarDragPending = useRef<{
    list: "tree" | "recent";
    path: string;
    sources: string[];
  } | null>(null);
  const selectionPointer = useRef<{ x: number; y: number } | null>(null);

  function clearNotice(): void {
    setNotice(null);
  }

  function clearPicks(): void {
    setTreeSelection({ selected: [], anchor: null });
    setRecentSelection({ selected: [], anchor: null });
  }

  useEffect(() => {
    clearPicks();
  }, [props.path]);

  useEffect(() => {
    if (!props.active) clearPicks();
  }, [props.active]);

  useEffect(() => {
    if (!sidebarUndo) return;
    const timer = setTimeout(() => setSidebarUndo(null), UNDO_BAR_MS);
    return () => clearTimeout(timer);
  }, [sidebarUndo]);

  const projectDir = useMemo(() => {
    if (props.dir.length > 0) return projectFolderOf(props.dir);
    if (props.path !== null) return projectOf(props.path);
    return "";
  }, [props.dir, props.path]);
  const projectName = projectDir.length > 0 ? baseName(projectDir) : "";
  const sectionLabel = projectDir.length > 0 ? projectName : "Library";

  useEffect(() => {
    let cancelled = false;
    if (projectDir.length === 0) {
      setLinks([]);
      return;
    }
    void projectLinks(projectDir).then(
      (list) => {
        if (!cancelled) setLinks(list);
      },
      () => {
        if (!cancelled) setLinks([]);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [projectDir, props.libraryRev]);

  useEffect(() => {
    setLinkedView(null);
    setLinkMenuTarget(null);
  }, [projectDir]);

  async function reloadLinks(): Promise<void> {
    try {
      setLinks(await projectLinks(projectDir));
    } catch {
      setLinks([]);
    }
  }

  async function pickLinkFolder(): Promise<void> {
    clearNotice();
    try {
      const picked = await linkPickFolder(projectDir);
      if (picked !== null) await reloadLinks();
    } catch (error: unknown) {
      setNotice(errorText(error, "That folder couldn't be linked."));
    }
  }

  async function relinkFolder(link: LinkedFolder): Promise<void> {
    clearNotice();
    try {
      const updated = await linkRelink(projectDir, link.name);
      if (updated !== null) {
        await reloadLinks();
        if (linkedView?.name === updated.name) {
          setLinkedView({ name: updated.name, path: `@${updated.name}` });
        }
      }
    } catch (error: unknown) {
      setNotice(errorText(error, "That folder couldn't be found."));
    }
  }

  async function changeLinkMode(link: LinkedFolder, mode: LinkMode): Promise<void> {
    clearNotice();
    try {
      await linkSetMode(projectDir, link.name, mode);
      await reloadLinks();
    } catch (error: unknown) {
      setNotice(errorText(error, "That linked folder couldn't be changed."));
    }
  }

  async function confirmUnlink(link: LinkedFolder): Promise<void> {
    clearNotice();
    try {
      await linkUnlink(projectDir, link.name);
      await reloadLinks();
      if (linkedView?.name === link.name) {
        setLinkedView(null);
        if (props.openFile === undefined || props.openFile === null) {
          setSizes({ tab: "receipt" });
        }
      }
    } catch (error: unknown) {
      setNotice(errorText(error, "That linked folder couldn't be unlinked."));
    }
  }

  async function showLinkInFinder(link: LinkedFolder): Promise<void> {
    clearNotice();
    try {
      await linkShowInFinder(projectDir, link.name);
    } catch (error: unknown) {
      setNotice(errorText(error, "That linked folder couldn't be opened."));
    }
  }

  async function openLinkedMenu(
    link: LinkedFolder,
    x: number,
    y: number,
    anchor: HTMLElement,
  ): Promise<void> {
    clearNotice();
    let path = link.name;
    try {
      path = await linkPath(projectDir, link.name);
    } catch {
      // The stored path is only a menu note; keep the folder name if it isn't available.
    }
    setLinkMenuTarget({ link, path });
    linkMenu.openAt(x, y, anchor);
  }

  function openLinkedRow(link: LinkedFolder): void {
    clearNotice();
    clearPicks();
    props.onCloseFile?.();
    setLinkedView({ name: link.name, path: `@${link.name}` });
    setSizes({ open: true, tab: "file" });
  }

  function openLinkedFile(path: string): void {
    setLinkedView(null);
    props.opener.openFile(path, false);
  }

  function closeLinkedView(): void {
    setWideFile(false);
    setLinkedView(null);
    setSizes({ tab: "receipt" });
  }

  const importDrop = useImportDrop({ ops: props.ops, panes: ["sidebar"] });
  const importNotice = importDrop.notice;
  useSelectionDismiss({
    active: treeSelection.selected.length > 0 || recentSelection.selected.length > 0,
    onClear: clearPicks,
    containerRef: leftRef,
    insideSelector: ".rd-row, button, input, textarea, a, [contenteditable='true'], [role='button']",
  });

  function paintSegtabs(): void {
    const segtabs = segtabsRef.current;
    const ind = segIndRef.current;
    if (segtabs === null || ind === null) return;
    const selected = segtabs.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    ind.style.left = `${selected?.offsetLeft ?? 0}px`;
    ind.style.width = `${selected?.offsetWidth ?? 0}px`;
  }

  useEffect(() => {
    void libraryTrashList().then(
      (items) => setTrashCount(items.length),
      () => setTrashCount(0),
    );
  }, [props.libraryRev]);

  useEffect(() => {
    if (props.path === null) return;
    const parts = props.path.split("/");
    parts.pop();
    const ancestors: string[] = [];
    let current = "";
    for (const part of parts) {
      current = current.length > 0 ? `${current}/${part}` : part;
      if (current.length > projectDir.length) ancestors.push(current);
    }
    if (ancestors.length === 0) return;
    setExpanded((currentSet) => {
      const next = new Set(currentSet);
      for (const ancestor of ancestors) next.add(ancestor);
      return next;
    });
  }, [props.path, projectDir]);

  useEffect(() => {
    let frame: number | null = null;
    const clamp = (value: number, min: number, max: number): number =>
      Math.min(Math.max(value, min), max);
    const isSelecting = (): boolean =>
      root.current?.classList.contains("is-selecting-chat") === true;

    function geometry(): {
      thread: HTMLElement;
      top: number;
      bottom: number;
      left: number;
      right: number;
    } | null {
      const rootEl = root.current;
      if (!rootEl) return null;
      const thread = rootEl.querySelector<HTMLElement>(".t-thread");
      if (!thread) return null;
      const rect = thread.getBoundingClientRect();
      const foot = rootEl.querySelector<HTMLElement>(".rd-chat-foot");
      const footTop = foot?.getBoundingClientRect().top;
      const bottom = footTop === undefined ? rect.bottom : Math.min(rect.bottom, footTop);
      if (bottom <= rect.top) return null;
      return { thread, top: rect.top, bottom, left: rect.left, right: rect.right };
    }

    function stopFrame(): void {
      if (frame !== null) {
        cancelAnimationFrame(frame);
        frame = null;
      }
    }

    function extendAtPointer(): void {
      if (!isSelecting()) return;
      const pointer = selectionPointer.current;
      if (!pointer) return;
      const area = geometry();
      if (!area) return;
      const x = clamp(pointer.x, area.left + 1, Math.max(area.left + 1, area.right - 1));
      const y = clamp(pointer.y, area.top + 1, Math.max(area.top + 1, area.bottom - 1));
      const caretDoc = document as Document & {
        caretRangeFromPoint?: (x: number, y: number) => Range | null;
      };
      const range = caretDoc.caretRangeFromPoint?.(x, y) ?? null;
      if (!range) return;
      const selection = window.getSelection();
      if (!selection) return;
      try {
        selection.extend(range.startContainer, range.startOffset);
      } catch {
        // Some caret positions cannot extend a selection.
      }
    }

    function needsPointer(pointer: { x: number; y: number }, area: ReturnType<typeof geometry>): boolean {
      if (!area) return false;
      const insideX = pointer.x >= area.left && pointer.x <= area.right;
      const insideY = pointer.y >= area.top && pointer.y <= area.bottom;
      if (!insideX || !insideY) return true;
      return (
        pointer.y < area.top + CHAT_SELECT_EDGE_PX ||
        pointer.y > area.bottom - CHAT_SELECT_EDGE_PX
      );
    }

    function scrollSpeed(y: number, area: NonNullable<ReturnType<typeof geometry>>): number {
      const topZone = area.top + CHAT_SELECT_EDGE_PX;
      const bottomZone = area.bottom - CHAT_SELECT_EDGE_PX;
      if (y < topZone) return -Math.min(CHAT_SELECT_SCROLL_MAX_PX, topZone - y);
      if (y > bottomZone) return Math.min(CHAT_SELECT_SCROLL_MAX_PX, y - bottomZone);
      return 0;
    }

    function schedule(): void {
      if (frame !== null || typeof requestAnimationFrame !== "function") return;
      frame = requestAnimationFrame(step);
    }

    function step(): void {
      frame = null;
      if (!isSelecting()) {
        selectionPointer.current = null;
        return;
      }
      const pointer = selectionPointer.current;
      if (!pointer) return;
      const area = geometry();
      if (!area || !needsPointer(pointer, area)) return;
      const speed = scrollSpeed(pointer.y, area);
      if (speed !== 0) {
        area.thread.scrollTop = Math.max(0, area.thread.scrollTop + speed);
      }
      extendAtPointer();
      if (speed !== 0) schedule();
    }

    function onPointerMove(event: PointerEvent): void {
      if (!isSelecting()) return;
      if (event.pointerType && event.pointerType !== "mouse") return;
      const pointer = { x: event.clientX, y: event.clientY };
      selectionPointer.current = pointer;
      const area = geometry();
      if (!area) return;
      if (!needsPointer(pointer, area)) {
        stopFrame();
        return;
      }
      schedule();
    }

    function endSelection(): void {
      root.current?.classList.remove("is-selecting-chat");
      selectionPointer.current = null;
      stopFrame();
    }

    function onScroll(event: Event): void {
      if (!isSelecting()) return;
      const target = event.target;
      if (!(target instanceof Element) || !target.classList.contains("t-thread")) return;
      extendAtPointer();
    }

    window.addEventListener("pointerup", endSelection);
    window.addEventListener("pointercancel", endSelection);
    window.addEventListener("pointermove", onPointerMove);
    document.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("pointerup", endSelection);
      window.removeEventListener("pointercancel", endSelection);
      window.removeEventListener("pointermove", onPointerMove);
      document.removeEventListener("scroll", onScroll, true);
      endSelection();
    };
  }, []);

  const requestedPaneTab = props.panes.tab ?? "receipt";
  const openFile = props.openFile ?? null;
  const activePaneTab: PaneTab =
    requestedPaneTab === "file" && openFile === null && linkedView === null
      ? "receipt"
      : requestedPaneTab;
  const hasFile = openFile !== null || linkedView !== null;
  hasFileRef.current = hasFile;
  const paneInput = { ...props.panes, tab: activePaneTab };
  paneInputRef.current = paneInput;
  activePaneTabRef.current = activePaneTab;
  const drawn = solveAt(widthRef.current, paneInput);
  fitRef.current = drawn;
  railRef.current = drawn.rail;
  const paneOpen = props.panes.open && !drawn.rail;

  useEffect(() => {
    const segtabs = segtabsRef.current;
    if (segtabs === null) return;
    const queue = createFrameQueue(paintSegtabs);
    segQueueRef.current = queue;
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => queue.schedule());
    observer?.observe(segtabs);
    queue.schedule();
    return () => {
      observer?.disconnect();
      queue.cancel();
      if (segQueueRef.current === queue) segQueueRef.current = null;
    };
  }, [paneOpen]);

  useEffect(() => {
    segQueueRef.current?.schedule();
    if (!segSlideIntent.current) setSegSliding(false);
    segSlideIntent.current = false;
  }, [activePaneTab, openFile, props.path]);

  useEffect(() => {
    if (!props.active) setSegSliding(false);
  }, [props.active]);

  function clickPaneTab(tab: PaneTab): void {
    if (tab !== "file") setWideFile(false);
    if (tab !== activePaneTab) {
      segSlideIntent.current = true;
      setSegSliding(true);
    }
    setSizes({ tab });
  }

  function onSegTabsTransitionEnd(event: ReactTransitionEvent<HTMLDivElement>): void {
    if (event.target !== segIndRef.current) return;
    if (event.propertyName === "left" || event.propertyName === "width") {
      setSegSliding(false);
    }
  }

  useEffect(() => {
    const element = root.current;
    if (element === null) return;
    const paint = (): void => {
      const width = element.clientWidth;
      widthRef.current = width;
      const next = solveAt(width, paneInputRef.current);
      fitRef.current = next;
      element.style.setProperty("--rd-pad", `${WORK_PAD}px`);
      element.style.setProperty("--rd-gap", `${WORK_GAP}px`);
      element.style.setProperty("--rd-left-w", `${next.left}px`);
      element.style.setProperty("--rd-right-w", `${next.right}px`);
      leftSashRef.current?.setAttribute("aria-valuenow", String(Math.round(next.left)));
      rightSashRef.current?.setAttribute("aria-valuenow", String(Math.round(next.right)));
      paintSegtabs();
      if (next.rail !== railRef.current) {
        railRef.current = next.rail;
        setRailVersion((value) => value + 1);
      }
    };
    paint();
    const queue = createFrameQueue(paint);
    const onResize = (): void => queue.schedule();
    window.addEventListener("resize", onResize);
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(onResize);
    observer?.observe(element);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", onResize);
      queue.cancel();
    };
  }, []);

  function setSizes(next: Partial<PaneSizes>): void {
    if (next.open === false) setPressedReceiptId(null);
    props.onPanesChange({ ...props.panes, ...next });
  }

  function renameKey(event: React.KeyboardEvent<HTMLInputElement>): void {
    if (event.key === "Escape") {
      event.preventDefault();
      setRenaming(null);
      return;
    }
    if (event.key !== "Enter" || renaming === null) return;
    event.preventDefault();
    void commitRename();
  }

  async function commitRename(): Promise<void> {
    const from = renaming;
    if (!from) return;
    const title = renameDraft.trim();
    if (title.length === 0) {
      setRenaming(null);
      return;
    }
    const nextName = from.endsWith(CHAT_FILE_SUFFIX)
      ? fileNameForTitle(title) + CHAT_FILE_SUFFIX
      : title;
    if (!validLibraryName(nextName)) {
      setNotice("That name can't be used.");
      setRenaming(null);
      return;
    }
    const parent = parentOf(from);
    const to = parent.length > 0 ? `${parent}/${nextName}` : nextName;
    clearNotice();
    try {
      if (from.endsWith(CHAT_FILE_SUFFIX)) {
        const renamed = await renameChatEntry(from, to, title, props.ops);
        if (!renamed.ok) {
          setNotice(renamed.message);
          setRenaming(null);
          return;
        }
      } else if (to !== from) {
        await moveEntry(from, to, props.ops);
      }
      setRenaming(null);
    } catch {
      setNotice("That name could not be saved.");
      setRenaming(null);
    }
  }

  async function commitNewFolder(): Promise<void> {
    const name = folderDraft.trim();
    if (name.length === 0) {
      setNaming(false);
      return;
    }
    if (!validLibraryName(name)) {
      setNotice("That name can't be used.");
      return;
    }
    clearNotice();
    try {
      await createFolderEntry(edgeName(projectDir, name), props.ops);
      setNaming(false);
      setFolderDraft("");
    } catch {
      setNotice("That folder could not be made.");
    }
  }

  async function trashItem(path: string): Promise<string | null> {
    return trashPathsSidebar([path]);
  }

  async function renameRecentItem(item: RecentItem, title: string): Promise<string | null> {
    clearNotice();
    const nextName = fileNameForTitle(title) + CHAT_FILE_SUFFIX;
    const index = item.path.lastIndexOf("/");
    const to = index === -1 ? nextName : `${item.path.slice(0, index + 1)}${nextName}`;
    try {
      const renamed = await renameChatEntry(item.path, to, title, props.ops);
      if (!renamed.ok) {
        setNotice(renamed.message);
        return renamed.message;
      }
      return null;
    } catch {
      setNotice("That name could not be saved.");
      return "That name could not be saved.";
    }
  }

  const [target, setTarget] = useState<MenuTarget | null>(null);
  const targetConflict =
    target !== null && "path" in target ? conflictForPath(target.path) : null;
  const menuItems: MenuItem[] = target
    ? targetConflict !== null && "path" in target
      ? [
          {
            label: "Keep this version",
            onSelect: () => {
              const copyPath = target.path;
              setConfirmKeepConflict({
                originalPath: edgeName(parentOf(copyPath), targetConflict.original),
                copyPath,
                copyName: baseName(copyPath),
              });
            },
          },
          {
            label: "Delete copy",
            onSelect: () => {
              const copyPath = target.path;
              clearNotice();
              void deleteConflictCopy(copyPath, props.ops).then((result) => {
                if (!result.ok) setNotice(result.message ?? "That copy could not be moved to Trash.");
              });
            },
          },
        ]
    : target.kind === "empty"
      ? [
          {
            label: "New chat here",
            onSelect: () => {
              clearNotice();
              clearPicks();
              newChatIn(props.opener, projectDir);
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
          {
            label: "Link a folder…",
            onSelect: () => {
              void pickLinkFolder();
            },
          },
          { separator: true },
          {
            label: "Select all",
            onSelect: () => {
              clearNotice();
              setRecentSelection({ selected: [], anchor: null });
              setTreeSelection(selectAll(treeOrder()));
            },
          },
        ]
      : target.kind === "folder"
      ? [
          {
            label: "New chat here",
            onSelect: () => {
              clearNotice();
              newChatIn(props.opener, target.path);
            },
          },
          { label: "Rename", onSelect: () => startRename(target.path) },
          { label: "Move to Trash", onSelect: () => void trashItem(target.path) },
          {
            label: "Reveal in Home",
            onSelect: () => {
              clearNotice();
              props.onRevealInHome(target.path);
            },
          },
        ]
      : target.kind === "thread"
        ? [
            {
              label: "Open",
              onSelect: () => {
                clearNotice();
                openChatPath(props.opener, target.path, false, target.threadId);
              },
            },
            {
              label: "Open in new tab",
              onSelect: () => {
                clearNotice();
                openChatPath(props.opener, target.path, true, target.threadId);
              },
            },
            {
              label: "Rename",
              onSelect: () =>
                startThreadRename(target.path, target.threadId, target.name),
            },
            {
              label: "Delete thread",
              onSelect: () => askDeleteThread(target.path, target.threadId, target.name),
            },
          ]
        : [
            {
              label: "Open",
              onSelect: () => {
                clearNotice();
                if (target.path.endsWith(CHAT_FILE_SUFFIX)) {
                  openChatPath(props.opener, target.path, false);
                } else {
                  props.opener.openFile(target.path, false);
                }
              },
            },
            {
              label: "Open in new tab",
              onSelect: () => {
                clearNotice();
                if (target.path.endsWith(CHAT_FILE_SUFFIX)) {
                  openChatPath(props.opener, target.path, true);
                } else {
                  props.opener.openFile(target.path, false);
                }
              },
            },
            { label: "Rename", onSelect: () => startRename(target.path) },
            ...(target.path.endsWith(CHAT_FILE_SUFFIX)
              ? [
                  {
                    label: "Export…",
                    shortcut: "⇧⌘E",
                    disabled: props.canExportChat?.(target.path) === false,
                    onSelect: () => props.onExportChat?.({ path: target.path }),
                  },
                ]
              : []),
            { label: "Move to Trash", onSelect: () => void trashItem(target.path) },
            {
              label: "Reveal in Home",
              onSelect: () => {
                clearNotice();
                props.onRevealInHome(target.path);
              },
            },
          ]
    : [];
  const menu = useContextMenu(menuItems, "File menu");

  function chooseLinkMode(link: LinkedFolder, mode: LinkMode): void {
    if (link.mode === mode) return;
    if (mode === "edit") {
      setAllowEditsLink(link);
      return;
    }
    void changeLinkMode(link, mode);
  }

  const linkMenuItems: MenuItem[] = linkMenuTarget
    ? [
        { note: linkMenuTarget.path },
        {
          label: "Read only",
          checked: linkMenuTarget.link.mode === "read",
          onSelect: () => chooseLinkMode(linkMenuTarget.link, "read"),
        },
        {
          label: "Allow edits",
          checked: linkMenuTarget.link.mode === "edit",
          onSelect: () => chooseLinkMode(linkMenuTarget.link, "edit"),
        },
        { separator: true },
        ...(linkMenuTarget.link.exists
          ? [
              {
                label: "Show in Finder",
                onSelect: () => void showLinkInFinder(linkMenuTarget.link),
              } as MenuItem,
            ]
          : [
              {
                label: "Find it…",
                onSelect: () => void relinkFolder(linkMenuTarget.link),
              } as MenuItem,
            ]),
        { separator: true },
        {
          label: "Unlink",
          onSelect: () => setUnlinkLink(linkMenuTarget.link),
        },
      ]
    : [];
  const linkMenu = useContextMenu(linkMenuItems, "Linked folder menu");

  function startRename(path: string): void {
    clearNotice();
    setRenaming(path);
    setRenameDraft(itemTitle(path));
  }

  function startThreadRename(path: string, threadId: string, name: string): void {
    clearNotice();
    setRenamingThread({ path, threadId });
    setThreadDraft(name);
  }

  function threadRenameKey(event: React.KeyboardEvent<HTMLInputElement>): void {
    if (event.key === "Escape") {
      event.preventDefault();
      setRenamingThread(null);
      return;
    }
    if (event.key !== "Enter") return;
    event.preventDefault();
    void commitThreadRename();
  }

  async function renameThreadAt(
    chatPath: string,
    threadId: string,
    name: string,
  ): Promise<string | null> {
    if (props.path === chatPath && threadRename.current) {
      return await threadRename.current(threadId, name);
    }
    const result = await renameThreadAtPath(chatPath, threadId, name).catch(() => ({
      ok: false,
      changed: false,
      error: "That thread could not be renamed.",
    }));
    if (!result.ok) return result.error ?? "That thread could not be renamed.";
    if (result.changed) props.ops.bumpLibrary();
    return null;
  }

  async function commitThreadRename(): Promise<void> {
    const current = renamingThread;
    if (!current) return;
    const name = threadDraft.trim();
    if (name.length === 0) {
      setRenamingThread(null);
      return;
    }
    clearNotice();
    try {
      const message = await renameThreadAt(current.path, current.threadId, name);
      setRenamingThread(null);
      if (message) setNotice(message);
    } catch {
      setRenamingThread(null);
      setNotice("That thread could not be renamed.");
    }
  }

  function askDeleteThread(path: string, threadId: string, name: string): void {
    clearNotice();
    setConfirmThreadDelete({ path, threadId, name });
  }

  async function deleteThreadAt(chatPath: string, threadId: string): Promise<string | null> {
    if (props.path === chatPath && threadRemove.current) {
      return await threadRemove.current(threadId);
    }
    const result = await removeThreadAtPath(chatPath, threadId).catch(() => ({
      ok: false,
      changed: false,
      error: "That thread could not be deleted.",
    }));
    if (!result.ok) return result.error ?? "That thread could not be deleted.";
    props.ops.bumpLibrary();
    return null;
  }

  function toggleChat(path: string): void {
    clearNotice();
    const next = new Set(loadExpandedChats());
    if (next.has(path)) next.delete(path);
    else next.add(path);
    saveExpandedChats(next);
  }

  function openThread(chatPath: string, threadId: string): void {
    clearNotice();
    clearPicks();
    openChatPath(props.opener, chatPath, false, threadId);
  }

  function openMenu(
    path: string,
    kind: "chat" | "folder" | "about" | "file",
    x: number,
    y: number,
    anchor: HTMLElement,
  ): void {
    setTarget({ path, kind });
    menu.openAt(x, y, anchor);
  }

  function moreMenu(
    path: string,
    kind: "chat" | "folder" | "about" | "file",
    element: HTMLElement,
  ): void {
    setTarget({ path, kind });
    menu.openForElement(element);
  }

  function threadMenu(
    path: string,
    threadId: string,
    name: string,
    x: number,
    y: number,
    anchor: HTMLElement,
  ): void {
    setTarget({ path, kind: "thread", threadId, name });
    menu.openAt(x, y, anchor);
  }

  function threadMoreMenu(
    path: string,
    threadId: string,
    name: string,
    element: HTMLElement,
  ): void {
    setTarget({ path, kind: "thread", threadId, name });
    menu.openForElement(element);
  }

  function toggle(path: string): void {
    clearNotice();
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  function revealFolder(path: string): void {
    clearNotice();
    setExpanded((current) => new Set(current).add(path));
    setRevealTarget({ path, token: Date.now() });
  }

  useEffect(() => {
    if (revealTarget === null) return;
    const rows = root.current?.querySelectorAll<HTMLElement>("[data-tree-path]");
    if (!rows) return;
    for (const row of rows) {
      if (row.dataset.treePath === revealTarget.path) {
        row.scrollIntoView?.({ block: "nearest" });
        break;
      }
    }
  }, [revealTarget, expanded, props.libraryRev]);

  function openPath(path: string, newTab: boolean): void {
    clearNotice();
    clearPicks();
    if (path.endsWith(CHAT_FILE_SUFFIX)) openChatPath(props.opener, path, newTab);
    else props.opener.openFile(path, false);
  }

  function closeFile(): void {
    clearNotice();
    setWideFile(false);
    props.onCloseFile?.();
  }

  useEffect(() => {
    if (!props.active) return;
    function onKey(event: KeyboardEvent): void {
      if ((event.metaKey || event.ctrlKey) && event.altKey && event.key.toLowerCase() === "r") {
        event.preventDefault();
        if (wideFile) {
          setWideFile(false);
          setSizes({ open: true, tab: "receipt" });
        } else {
          setSizes({ open: !props.panes.open });
        }
        return;
      }
      if (event.key !== "Escape" || !wideFile) return;
      if (overlayCount() > 0) return;
      if (isTextInput(event.target) || isTextInput(document.activeElement)) return;
      event.preventDefault();
      setWideFile(false);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [props.active, props.panes.open, wideFile]);

  useEffect(() => {
    if (wideFile && (activePaneTab !== "file" || !hasFile)) setWideFile(false);
  }, [wideFile, activePaneTab, hasFile]);

  function dragSash(side: "left" | "right", event: React.PointerEvent<HTMLSpanElement>): void {
    event.preventDefault();
    const element = root.current;
    if (element === null) return;
    const sash = event.currentTarget;
    const startX = event.clientX;
    const start = side === "left" ? fitRef.current.left : fitRef.current.right;
    const fileSide = side === "right" && activePaneTab === "file";
    const limits = fileSide
      ? { min: PANE_FILE_MIN, max: PANE_FILE_MAX }
      : { min: PANE_RIGHT_MIN, max: PANE_RIGHT_MAX };
    const inputFor = (value: number): PaneSizes =>
      side === "left"
        ? { ...paneInputRef.current, left: value }
        : fileSide
          ? { ...paneInputRef.current, fileRight: value }
          : { ...paneInputRef.current, right: value };
    const setVars = (solved: PaneFit): void => {
      element.style.setProperty("--rd-pad", `${WORK_PAD}px`);
      element.style.setProperty("--rd-gap", `${WORK_GAP}px`);
      element.style.setProperty("--rd-left-w", `${solved.left}px`);
      element.style.setProperty("--rd-right-w", `${solved.right}px`);
      fitRef.current = solved;
      leftSashRef.current?.setAttribute("aria-valuenow", String(Math.round(solved.left)));
      rightSashRef.current?.setAttribute("aria-valuenow", String(Math.round(solved.right)));
    };
    let latest = start;
    let frame: number | null = null;
    const paint = (): void => {
      frame = null;
      const width = element.clientWidth || widthRef.current;
      const solved = solveAt(width, inputFor(latest));
      setVars(solved);
      if (side === "left") {
        sash.style.left = `calc(var(--rd-pad) + ${solved.left}px)`;
      } else {
        sash.style.left = `calc(100% - var(--rd-pad) - ${solved.right}px - var(--rd-gap))`;
      }
    };
    const move = (moveEvent: PointerEvent): void => {
      const delta = moveEvent.clientX - startX;
      const min = side === "left" ? PANE_LEFT_MIN : limits.min;
      const max = side === "left" ? PANE_LEFT_MAX : limits.max;
      const wanted = Math.min(max, Math.max(min, side === "left" ? start + delta : start - delta));
      const width = element.clientWidth || widthRef.current;
      const solved = solveAt(width, inputFor(wanted));
      latest = side === "left" ? solved.left : solved.right;
      if (frame !== null) return;
      frame = requestAnimationFrame(paint);
    };
    const up = (): void => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      if (frame !== null) {
        cancelAnimationFrame(frame);
        frame = null;
      }
      paint();
      sash.style.left =
        side === "left"
          ? "calc(var(--rd-pad) + var(--rd-left-w))"
          : "calc(100% - var(--rd-pad) - var(--rd-right-w) - var(--rd-gap))";
      if (side === "left") setSizes({ left: latest });
      else if (fileSide) setSizes({ fileRight: latest });
      else setSizes({ right: latest });
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  function sashKey(side: "left" | "right", event: React.KeyboardEvent<HTMLSpanElement>): void {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const delta = event.key === "ArrowRight" ? 8 : -8;
    if (side === "left") {
      setSizes({ left: Math.min(PANE_LEFT_MAX, Math.max(PANE_LEFT_MIN, fitRef.current.left + delta)) });
    } else if (activePaneTab === "file") {
      const limits = paneLimitsFor("file");
      setSizes({
        fileRight: Math.min(limits.max, Math.max(limits.min, fitRef.current.right - delta)),
      });
    } else {
      setSizes({ right: Math.min(PANE_RIGHT_MAX, Math.max(PANE_RIGHT_MIN, fitRef.current.right - delta)) });
    }
  }
  function treeOrder(): string[] {
    const rootEl = root.current;
    if (!rootEl) return [];
    return [...rootEl.querySelectorAll<HTMLElement>(".rd-dir .rd-row")]
      .map((row) => row.dataset.treePath ?? row.dataset.madePath ?? null)
      .filter((path): path is string => path !== null);
  }

  function handleTreeRowClick(path: string, event: ReactMouseEvent, open: () => void): void {
    if (sidebarDrag.justDragged()) return;
    clearNotice();
    if (event.shiftKey || event.metaKey || event.ctrlKey) {
      setRecentSelection({ selected: [], anchor: null });
      setTreeSelection(
        clickSelect(
          treeSelection,
          path,
          { shift: event.shiftKey, toggle: event.metaKey || event.ctrlKey },
          treeOrder(),
        ),
      );
      return;
    }
    clearPicks();
    open();
  }

  function handleRecentRowClick(path: string, event: ReactMouseEvent, open: () => void): void {
    if (sidebarDrag.justDragged()) return;
    clearNotice();
    if (event.shiftKey || event.metaKey || event.ctrlKey) {
      setTreeSelection({ selected: [], anchor: null });
      setRecentSelection(
        clickSelect(
          recentSelection,
          path,
          { shift: event.shiftKey, toggle: event.metaKey || event.ctrlKey },
          props.recent.map((item) => item.path),
        ),
      );
      return;
    }
    clearPicks();
    open();
  }

  function handleTreePointerDown(path: string, event: ReactPointerEvent): void {
    if (event.button !== 0) return;
    if (event.target instanceof Element && event.target.closest("input, button, textarea")) return;
    const selected = treeSelection.selected;
    const sources = selected.includes(path) ? [...selected] : [path];
    sidebarDragPending.current = { list: "tree", path, sources };
    setDragList("tree");
    sidebarDrag.beginDrag(event, sources);
  }

  function handleRecentPointerDown(path: string, event: ReactPointerEvent): void {
    if (event.button !== 0) return;
    if (event.target instanceof Element && event.target.closest("input, button, textarea")) return;
    const selected = recentSelection.selected;
    const sources = selected.includes(path) ? [...selected] : [path];
    sidebarDragPending.current = { list: "recent", path, sources };
    setDragList("recent");
    sidebarDrag.beginDrag(event, sources);
  }

  function resolveSidebarDrop(
    clientX: number,
    clientY: number,
    fallback: Element | null,
    sources: string[],
  ): DragTarget | null {
    const element = elementAt(clientX, clientY, fallback);
    const rootEl = root.current;
    if (!element || !rootEl || !rootEl.contains(element)) return null;
    const trashEl = element.closest<HTMLElement>("[data-drop-trash]");
    if (trashEl && rootEl.contains(trashEl)) return { kind: "trash", label: "Trash" };
    const folderEl = element.closest<HTMLElement>("[data-drop-folder]");
    if (folderEl && rootEl.contains(folderEl)) {
      const folder = folderEl.dataset.dropFolder ?? "";
      const label =
        folderEl.dataset.dropLabel ?? (folder.length > 0 ? baseName(folder) : "Grapple");
      if (!canDropInto(sources, folder)) return null;
      if (folderEl.dataset.dropSection === "true") {
        return { kind: "section", path: folder, label };
      }
      const collapsed = folderEl.getAttribute("aria-expanded") === "false";
      return {
        kind: "folder",
        path: folder,
        label,
        ...(collapsed ? { expand: () => toggle(folder) } : {}),
      };
    }
    return null;
  }

  async function moveSidebarPaths(
    sources: string[],
    folder: string,
    label: string,
  ): Promise<void> {
    clearNotice();
    const outcome = await moveEntries(sources, folder, props.ops);
    if (outcome.refused) setNotice(outcome.refused);
    if (outcome.notice) setNotice(outcome.notice);
    if (outcome.error) setNotice(outcome.error);
    if (outcome.moved.length > 0) {
      clearPicks();
      setSidebarUndo({ kind: "move", items: outcome.moved, folder: label });
    }
  }

  async function trashPathsSidebar(paths: string[]): Promise<string | null> {
    clearNotice();
    const result = await trashEntries(paths, props.ops);
    if (result.refused) {
      setNotice(result.refused);
      return result.refused;
    }
    if (result.moved.length > 0) {
      setHiddenRows((current) => {
        const next = new Set(current);
        for (const item of result.moved) next.add(item.path);
        return next;
      });
      clearPicks();
      setSidebarUndo({ kind: "trash", items: result.moved });
    }
    if (result.error) {
      setNotice(result.error);
      return result.error;
    }
    return null;
  }

  async function sidebarDrop(
    sources: string[],
    target: DragTarget | null,
    _details: { clientX: number; clientY: number; target: Element | null },
  ): Promise<void> {
    if (!target) return;
    if (target.kind === "trash") {
      await trashPathsSidebar(sources);
      return;
    }
    if ((target.kind === "folder" || target.kind === "section") && target.path !== undefined) {
      await moveSidebarPaths(sources, target.path, target.label);
    }
  }

  async function undoSidebar(): Promise<void> {
    const current = sidebarUndo;
    if (!current) return;
    setSidebarUndo(null);
    clearNotice();
    if (current.kind === "move") {
      for (const item of current.items) {
        try {
          await moveEntry(item.to, item.from, props.ops);
        } catch (error: unknown) {
          setNotice(error instanceof Error ? error.message : "That item could not be moved.");
        }
      }
      return;
    }
    for (const item of current.items) {
      try {
        await libraryUntrash(item.trashName, item.path);
      } catch (error: unknown) {
        setNotice(error instanceof Error ? error.message : "That item could not be restored.");
      }
    }
    props.ops.bumpLibrary();
  }

  const sidebarDrag = useListDrag({
    resolve: resolveSidebarDrop,
    onDrop: (sources, target, details) => {
      void sidebarDrop(sources, target, details);
    },
    onStart: (sources) => {
      clearNotice();
      const pending = sidebarDragPending.current;
      if (!pending) return;
      if (pending.list === "tree") {
        setRecentSelection({ selected: [], anchor: null });
        setTreeSelection((current) => ({
          selected: sources,
          anchor:
            current.anchor !== null && sources.includes(current.anchor)
              ? current.anchor
              : pending.path,
        }));
      } else {
        setTreeSelection({ selected: [], anchor: null });
        setRecentSelection((current) => ({
          selected: sources,
          anchor:
            current.anchor !== null && sources.includes(current.anchor)
              ? current.anchor
              : pending.path,
        }));
      }
    },
    nameFor: (path) => itemTitle(path),
  });

  const treeMarquee = useListMarquee({
    containerRef: dirRef,
    rowSelector: ".rd-row[data-tree-path], .rd-row[data-made-path]",
    pathOf: (element) =>
      element.dataset.treePath ?? element.dataset.madePath ?? null,
    base: treeSelection.selected,
    ignoreSelector:
      ".rd-row, button, input, textarea, [contenteditable='true']",
    onSelect: (paths) => {
      setRecentSelection({ selected: [], anchor: null });
      setTreeSelection((current) => ({ selected: paths, anchor: current.anchor }));
    },
  });

  useEffect(() => {
    function onKey(event: KeyboardEvent): void {
      const rootEl = root.current;
      if (!rootEl) return;
      if (
        (event.metaKey || event.ctrlKey) &&
        event.key.toLowerCase() === "a" &&
        !isTextInput(event.target)
      ) {
        const targetEl = event.target instanceof Element ? event.target : null;
        const activeEl = document.activeElement instanceof Element ? document.activeElement : null;
        const list =
          targetEl?.closest(".rd-dir, .rd-recent-list") ??
          activeEl?.closest(".rd-dir, .rd-recent-list");
        if (!list || !rootEl.contains(list)) return;
        event.preventDefault();
        if (list.classList.contains("rd-dir")) {
          setRecentSelection({ selected: [], anchor: null });
          setTreeSelection(selectAll(treeOrder()));
        } else {
          setTreeSelection({ selected: [], anchor: null });
          setRecentSelection(selectAll(props.recent.map((item) => item.path)));
        }
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [treeSelection.selected, recentSelection.selected, props.recent]);

  const activeChatPath = props.active ? props.path : null;
  const openThreadId = props.active && chatView ? chatView.openThreadId : null;
  const mainThreadId = chatView?.chat.threads[0]?.id ?? "main";

  const context: WorkspaceContextValue = {
    dir: props.dir,
    projectDir,
    libraryRev: props.libraryRev,
    ops: props.ops,
    trackWrite: props.onTrackWrite,
    activePath: props.path,
    openPaths: props.openPaths,
    selectedReceipt,
    chatView,
    receiptVisible: props.panes.open && activePaneTab === "receipt",
    onCloseReceipt: () => setSizes({ open: false }),
    memoryOff: chatView?.chat.memory === "off",
    setMemoryOff: (off) => memoryToggle.current?.(off),
    onChatView: setChatView,
    selectThread: (threadId) => threadSelect.current?.(threadId),
    openThreadInNewTab: (threadId) => {
      if (props.path === null) return;
      openChatPath(props.opener, props.path, true, threadId);
    },
    promoteThread: async (threadId) =>
      threadPromote.current
        ? await threadPromote.current(threadId)
        : "That thread could not be updated.",
    removeThread: async (threadId) =>
      threadRemove.current
        ? await threadRemove.current(threadId)
        : "That thread could not be updated.",
    renameThread: async (threadId, name) =>
      threadRename.current
        ? await threadRename.current(threadId, name)
        : "That thread could not be updated.",
    todayRev,
    initialModel: props.initialModel,
    noProviderConnected: props.noProviderConnected === true,
    recent: props.recent,
    onOpenPath: openPath,
    onNewChat: (dir) => newChatIn(props.opener, dir),
    onRevealInHome: props.onRevealInHome,
    onRevealFolder: revealFolder,
    onOpenSettings: props.onOpenSettings,
    ...(props.onNewChatCommand === undefined
      ? {}
      : { onNewChatCommand: props.onNewChatCommand }),
    ...(props.onNewTab === undefined ? {} : { onNewTab: props.onNewTab }),
    ...(props.onOpenSearch === undefined ? {} : { onOpenSearch: props.onOpenSearch }),
    onChatTitle: props.onTitleChange,
    renameChatTitle: async (title) =>
      chatRename.current ? await chatRename.current(title) : false,
    onChatSaved: props.onTabPathChange,
    onChatReceipt: setSelectedReceipt,
    onChatActive: () => {},
    onOpenReceipt: () => setSizes({ open: true, tab: "receipt" }),
    onReplySettled: () => setTodayRev((value) => value + 1),
    pressedReceiptId,
    onReplyFinished: (receiptId) => {
      setPressedReceiptId(props.active && props.panes.open ? receiptId : null);
    },
    onReceiptPressed: () => setPressedReceiptId(null),
    onChatModel: props.onModelChange,
    onModelChosen: props.onModelChosen,
    onBusy: props.onBusyChange,
    onNeedsYou: (needs) => {
      setNeedsYou(needs);
      (props.onNeedsYouChange ?? (() => {}))(needs);
    },
    onRecentTouch: props.onRecentTouch,
  };

  const style = {
    "--rd-left-w": `${drawn.left}px`,
    "--rd-right-w": `${drawn.right}px`,
    "--rd-pad": `${WORK_PAD}px`,
    "--rd-gap": `${WORK_GAP}px`,
  } as CSSProperties;
  const workClass = [
    "rd-work",
    drawn.rail || !props.panes.open ? "is-collapsed" : "",
    hasFile ? "has-file" : "",
    wideFile ? "is-wide" : "",
  ]
    .filter((name) => name.length > 0)
    .join(" ");

  const sidebarProps = {
    clearNotice,
    notice,
    setNotice,
    sidebarUndo,
    undoSidebar,
    naming,
    setNaming,
    folderDraft,
    setFolderDraft,
    commitNewFolder,
    leftRef,
    projectDir,
    projectName,
    sectionLabel,
    dirRef,
    treeMarquee,
    menu,
    setTarget,
    layout,
    hiddenRows,
    setHiddenRows,
    expanded,
    expandedChats,
    activeChatPath,
    openThreadId,
    mainThreadId,
    renaming,
    renameDraft,
    setRenameDraft,
    renamingThread,
    threadDraft,
    setThreadDraft,
    toggle,
    openPath,
    openMenu,
    renameKey,
    threadRenameKey,
    moreMenu,
    threadMenu,
    threadMoreMenu,
    openThread,
    toggleChat,
    treeSelection,
    dragList,
    sidebarDrag,
    importDrop,
    importNotice,
    handleTreePointerDown,
    handleTreeRowClick,
    links,
    openLinkedRow,
    openLinkedMenu,
    pickLinkFolder,
    renameRecentItem,
    trashItem,
    recentSelection,
    handleRecentPointerDown,
    handleRecentRowClick,
    trashCount,
    inert: wideFile,
  };
  const rightPaneProps = {
    drawn,
    rightSashRef,
    setSizes,
    activePaneTab,
    segSliding,
    segtabsRef,
    segIndRef,
    onSegTabsTransitionEnd,
    clickPaneTab,
    openFile,
    closeFile,
    linkedView,
    setLinkedView,
    closeLinkedView,
    projectDir,
    openLinkedFile,
    dragSash,
    sashKey,
    wideFile,
    setWideFile,
    needsYou,
    paneMoving,
  };

  return (
    <WorkspaceContext.Provider value={context}>
      <div
        ref={root}
        className={workClass}
        style={style}
        data-testid="workspace"
        onTransitionStart={(event) => {
          if (event.target === event.currentTarget && event.propertyName === "grid-template-columns") {
            setPaneMoving(true);
          }
        }}
        onTransitionEnd={(event) => {
          if (event.target === event.currentTarget && event.propertyName === "grid-template-columns") {
            setPaneMoving(false);
          }
        }}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          if (event.pointerType && event.pointerType !== "mouse") return;
          const target = event.target;
          if (target instanceof Element && target.closest(".t-thread")) {
            root.current?.classList.add("is-selecting-chat");
            selectionPointer.current = { x: event.clientX, y: event.clientY };
          }
        }}
      >
        <WorkspaceSidebar {...props} {...sidebarProps} />

        <span
          ref={leftSashRef}
          className="rd-sash"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize project column"
          inert={wideFile}
          aria-valuenow={Math.round(drawn.left)}
          aria-valuemin={PANE_LEFT_MIN}
          aria-valuemax={PANE_LEFT_MAX}
          tabIndex={0}
          style={{ left: "calc(var(--rd-pad) + var(--rd-left-w))" }}
          onPointerDown={(event) => dragSash("left", event)}
          onDoubleClick={() => setSizes({ left: PANE_LEFT_W })}
          onKeyDown={(event) => sashKey("left", event)}
        />

        <div className="rd-center" inert={wideFile}>
          <ChatPanel
            panelId={props.tabId}
            file={props.path}
            initialThread={props.initialThread}
            initialModel={props.initialModel}
            noProviderConnected={props.noProviderConnected}
            renameToken={props.renameToken}
            initialPrompt={props.initialPrompt}
            initialImages={props.initialImages}
            initialFiles={props.initialFiles}
            initialTools={props.initialTools}
            initialEffort={props.initialEffort}
            initialResearch={props.initialResearch}
            active={props.active}
            {...(props.onExportChat === undefined
              ? {}
              : { onExportChat: props.onExportChat })}
            onRegisterStop={(stop) => props.onRegisterStop?.(props.tabId, stop)}
            onChatView={setChatView}
            onRegisterThreadSelect={(select) => {
              threadSelect.current = select;
            }}
            onRegisterThreadPromote={(promote) => {
              threadPromote.current = promote;
            }}
            onRegisterThreadRemove={(remove) => {
              threadRemove.current = remove;
            }}
            onRegisterThreadRename={(rename) => {
              threadRename.current = rename;
            }}
            onRegisterMemoryToggle={(toggle) => {
              memoryToggle.current = toggle;
            }}
            onRegisterChatRename={(rename) => {
              chatRename.current = rename;
            }}
            onThreadChange={props.onThreadChange}
            onDraftChange={props.onDraftChange}
            findJump={props.findJump}
            onFindJumpDone={props.onFindJumpDone}
            findClear={props.findClear}
          />
        </div>

        <WorkspaceRightPane {...props} {...rightPaneProps} />
        {menu.menu}
        {linkMenu.menu}
        {sidebarDrag.chip}
        {allowEditsLink ? (
          <Confirm
            title={`Let the agent change files in ${allowEditsLink.name}? Each change still asks you first.`}
            note={null}
            confirmLabel="Allow edits"
            onCancel={() => setAllowEditsLink(null)}
            onConfirm={() => {
              const pending = allowEditsLink;
              setAllowEditsLink(null);
              void changeLinkMode(pending, "edit");
            }}
          />
        ) : null}
        {confirmKeepConflict ? (
          <Confirm
            title={`Keep “${confirmKeepConflict.copyName}”?`}
            detail="The original moves to Trash."
            confirmLabel="Keep this version"
            onCancel={() => setConfirmKeepConflict(null)}
            onConfirm={() => {
              const pending = confirmKeepConflict;
              setConfirmKeepConflict(null);
              void keepConflictVersion(pending.originalPath, pending.copyPath, props.ops).then(
                (result) => {
                  if (!result.ok) setNotice(result.message ?? "That version could not be kept.");
                },
              );
            }}
          />
        ) : null}
        {unlinkLink ? (
          <Confirm
            title={`Unlink ${unlinkLink.name}? The folder and its files stay where they are.`}
            note={null}
            confirmLabel="Unlink"
            onCancel={() => setUnlinkLink(null)}
            onConfirm={() => {
              const pending = unlinkLink;
              setUnlinkLink(null);
              void confirmUnlink(pending);
            }}
          />
        ) : null}
        {confirmThreadDelete ? (
          <Confirm
            title={`Delete "${confirmThreadDelete.name}"? Its own messages go to Trash as a chat you can restore.`}
            note={null}
            confirmLabel="Delete thread"
            onCancel={() => setConfirmThreadDelete(null)}
            onConfirm={() => {
              const pending = confirmThreadDelete;
              setConfirmThreadDelete(null);
              void deleteThreadAt(pending.path, pending.threadId).then((message) => {
                if (message) setNotice(message);
              });
            }}
          />
        ) : null}
      </div>
    </WorkspaceContext.Provider>
  );
}
