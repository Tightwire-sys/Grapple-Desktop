import {
  useEffect,
  useState,
} from "react";
import type {
  Dispatch,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  RefObject,
  SetStateAction,
} from "react";
import type { Layout } from "../../core/layout";
import type { LinkedFolder } from "../../core/links";
import { parentOf } from "../../core/paths";
import type { ListSelection } from "../../core/list-selection";
import { libraryList } from "../../ipc/library";
import {
  deleteConflictCopy,
  keepConflictVersion,
} from "../files/library-ops";
import {
  useImportDrop,
  ImportPill,
} from "../files/useImportDrop";
import { newChatIn } from "../files/open-chat";
import { LinkedFolderIcon } from "../icons/FileIcons";
import { useContextMenu } from "../menu/ContextMenu";
import IconV2 from "../pixels/IconV2";
import OverflowText from "../primitives/OverflowText";
import RecentChats from "../RecentChats";
import type {
  WorkspaceProps,
  MenuTarget,
  SidebarUndo,
} from "./Workspace";
import Directory from "./Directory";

const EMPTY_PATHS: ReadonlySet<string> = new Set<string>();

function ItemCount({ dir, libraryRev }: { dir: string; libraryRev: number }) {
  const [count, setCount] = useState(0);
  useEffect(() => {
    let cancelled = false;
    void libraryList(dir).then(
      (entries) => {
        if (!cancelled) setCount(entries.filter((entry) => entry.kind !== "about").length);
      },
      () => {
        if (!cancelled) setCount(0);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [dir, libraryRev]);
  return <>{count}</>;
}

interface SidebarLocals {
  clearNotice: () => void;
  notice: string | null;
  setNotice: Dispatch<SetStateAction<string | null>>;
  sidebarUndo: SidebarUndo | null;
  undoSidebar: () => Promise<void>;
  naming: boolean;
  setNaming: Dispatch<SetStateAction<boolean>>;
  folderDraft: string;
  setFolderDraft: Dispatch<SetStateAction<string>>;
  commitNewFolder: () => Promise<void>;
  leftRef: RefObject<HTMLElement | null>;
  projectDir: string;
  projectName: string;
  sectionLabel: string;
  dirRef: RefObject<HTMLDivElement | null>;
  treeMarquee: ReturnType<typeof import("../files/useListMarquee").useListMarquee>;
  menu: ReturnType<typeof useContextMenu>;
  setTarget: Dispatch<SetStateAction<MenuTarget | null>>;
  layout: Layout;
  hiddenRows: Set<string>;
  setHiddenRows: Dispatch<SetStateAction<Set<string>>>;
  expanded: Set<string>;
  expandedChats: Set<string>;
  activeChatPath: string | null;
  openThreadId: string | null;
  mainThreadId: string;
  renaming: string | null;
  renameDraft: string;
  setRenameDraft: (value: string) => void;
  renamingThread: { path: string; threadId: string } | null;
  threadDraft: string;
  setThreadDraft: (value: string) => void;
  toggle: (path: string) => void;
  openPath: (path: string, newTab: boolean) => void;
  openMenu: (
    path: string,
    kind: "chat" | "folder" | "about" | "file",
    x: number,
    y: number,
    anchor: HTMLElement,
  ) => void;
  renameKey: (event: ReactKeyboardEvent<HTMLInputElement>) => void;
  threadRenameKey: (event: ReactKeyboardEvent<HTMLInputElement>) => void;
  moreMenu: (
    path: string,
    kind: "chat" | "folder" | "about" | "file",
    element: HTMLElement,
  ) => void;
  threadMenu: (
    path: string,
    threadId: string,
    name: string,
    x: number,
    y: number,
    anchor: HTMLElement,
  ) => void;
  threadMoreMenu: (
    path: string,
    threadId: string,
    name: string,
    element: HTMLElement,
  ) => void;
  openThread: (chatPath: string, threadId: string) => void;
  toggleChat: (path: string) => void;
  treeSelection: ListSelection;
  dragList: "tree" | "recent";
  sidebarDrag: ReturnType<typeof import("../files/useListDrag").useListDrag>;
  importDrop: ReturnType<typeof useImportDrop>;
  importNotice: { text: string; undo?: () => void } | null;
  handleTreePointerDown: (path: string, event: ReactPointerEvent) => void;
  handleTreeRowClick: (path: string, event: ReactMouseEvent, open: () => void) => void;
  links: LinkedFolder[];
  openLinkedRow: (link: LinkedFolder) => void;
  openLinkedMenu: (
    link: LinkedFolder,
    x: number,
    y: number,
    anchor: HTMLElement,
  ) => Promise<void>;
  pickLinkFolder: () => Promise<void>;
  renameRecentItem: (item: import("../../core/recent").RecentItem, title: string) => Promise<string | null>;
  trashItem: (path: string) => Promise<string | null>;
  recentSelection: ListSelection;
  handleRecentPointerDown: (path: string, event: ReactPointerEvent) => void;
  handleRecentRowClick: (path: string, event: ReactMouseEvent, open: () => void) => void;
  trashCount: number;
  inert?: boolean;
}

export default function WorkspaceSidebar(props: WorkspaceProps & SidebarLocals) {
  const {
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
  } = props;

  return (
        <aside className="rd-left" aria-label="Project" ref={leftRef} inert={props.inert}>
          <div className="rd-toolbar" role="toolbar" aria-label="Project tools">
            <button
              type="button"
              className="rd-tool"
              aria-label="New chat"
              title="New chat ⌘N"
              onClick={() => {
                clearNotice();
                newChatIn(props.opener, props.dir);
              }}
            >
              <IconV2 icon="new-chat-16" />
            </button>
            <button
              type="button"
              className="rd-tool"
              aria-label="New folder"
              title="New folder"
              onClick={() => {
                clearNotice();
                setFolderDraft("");
                setNaming(true);
              }}
            >
              <IconV2 icon="new-folder-16" />
            </button>
            <button
              type="button"
              className="rd-tool"
              aria-label="Link a folder"
              title="Link a folder"
              onClick={() => {
                clearNotice();
                void pickLinkFolder();
              }}
            >
              <LinkedFolderIcon />
            </button>
            <span className="rd-tool-sep" />
            <button
              type="button"
              className={`rd-tool${sidebarDrag.target?.kind === "trash" ? " is-trash-drop" : ""}`}
              data-drop-trash="true"
              aria-label={
                trashCount > 0
                  ? `Trash, ${trashCount} ${trashCount === 1 ? "item" : "items"}`
                  : "Trash"
              }
              title="Trash"
              onClick={() => {
                clearNotice();
                props.onShowTrash();
              }}
            >
              <IconV2 icon="trash-full-16" />
              {trashCount > 0 ? <span className="rd-tool-count">{trashCount}</span> : null}
            </button>
          </div>
          {importNotice ? (
            <div className="rd-notice" role="status">
              {importNotice.text}
              {importNotice.undo ? (
                <button type="button" className="rd-notice-btn" onClick={importNotice.undo}>
                  Undo
                </button>
              ) : null}
              <button
                type="button"
                className="rd-notice-close"
                aria-label="Dismiss"
                onClick={importDrop.clearNotice}
              >
                ×
              </button>
            </div>
          ) : notice ? (
            <div className="rd-notice" role="status">
              {notice}
              <button
                type="button"
                className="rd-notice-close"
                aria-label="Dismiss"
                onClick={() => setNotice(null)}
              >
                ×
              </button>
            </div>
          ) : null}
          {importDrop.pill?.pane === "sidebar" ? <ImportPill pill={importDrop.pill} /> : null}
          {sidebarUndo ? (
            <div className="undo-bar" role="status">
              <span>
                {sidebarUndo.kind === "move"
                  ? `Moved ${sidebarUndo.items.length} ${sidebarUndo.items.length === 1 ? "item" : "items"} to ${sidebarUndo.folder}.`
                  : `Moved ${sidebarUndo.items.length} ${sidebarUndo.items.length === 1 ? "item" : "items"} to Trash.`}
              </span>
              <button type="button" onClick={() => void undoSidebar()}>
                Undo
              </button>
            </div>
          ) : null}
          {naming ? (
            <input
              className="rd-rename rd-newfolder"
              aria-label="Folder name"
              autoFocus
              value={folderDraft}
              onChange={(event) => setFolderDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void commitNewFolder();
                }
                if (event.key === "Escape") {
                  event.preventDefault();
                  setNaming(false);
                }
              }}
            />
          ) : null}
          <div className="rd-left-split">
            <section aria-label="Project directory" data-drop-dir={projectDir}>
              <div
                className="rd-sec"
                data-drop-folder={projectDir}
                data-drop-label={projectDir.length > 0 ? projectName : "Grapple"}
                data-drop-section="true"
              >
                <span className="rd-sec-name">{sectionLabel}</span>
                <span className="rd-sec-rule" />
                <span className="rd-sec-note" data-testid="tree-count">
                  <ItemCount dir={projectDir} libraryRev={props.libraryRev} />
                </span>
              </div>
              <div
                ref={dirRef}
                className="rd-dir"
                role="tree"
                aria-label={projectName || "Grapple"}
                onPointerDown={treeMarquee.onPointerDown}
                onContextMenu={(event) => {
                  if (
                    event.target instanceof Element &&
                    event.target.closest(".rd-row, input, button, textarea")
                  ) {
                    return;
                  }
                  event.preventDefault();
                  clearNotice();
                  setTarget({ kind: "empty" });
                  menu.openAt(event.clientX, event.clientY);
                }}
              >
                <Directory
                  dir={projectDir}
                  depth={0}
                  ancestorLast={[]}
                  libraryRev={props.libraryRev}
                  layout={layout}
                  hidden={hiddenRows}
                  expanded={expanded}
                  expandedChats={expandedChats}
                  activePath={props.path}
                  activeChatPath={activeChatPath}
                  openThreadId={openThreadId}
                  mainThreadId={mainThreadId}
                  renaming={renaming}
                  renameDraft={renameDraft}
                  setRenameDraft={setRenameDraft}
                  renamingThread={renamingThread}
                  threadDraft={threadDraft}
                  setThreadDraft={setThreadDraft}
                  onToggle={toggle}
                  onOpen={openPath}
                  onMenu={openMenu}
                  onRenameKey={renameKey}
                  onThreadRenameKey={threadRenameKey}
                  onMore={moreMenu}
                  onThreadMenu={threadMenu}
                  onThreadMore={threadMoreMenu}
                  onOpenThread={openThread}
                  onToggleChat={toggleChat}
                  busyPaths={props.busyPaths ?? EMPTY_PATHS}
                  unseenPaths={props.unseenPaths ?? EMPTY_PATHS}
                  needsPaths={props.needsPaths ?? EMPTY_PATHS}
                  onListed={(listedDir) =>
                    setHiddenRows((current) => {
                      if (current.size === 0) return current;
                      let changed = false;
                      const next = new Set(current);
                      for (const path of current) {
                        if (parentOf(path) === listedDir) {
                          next.delete(path);
                          changed = true;
                        }
                      }
                      return changed ? next : current;
                    })
                  }
                  pickedPaths={new Set(treeSelection.selected)}
                  draggingPaths={new Set(dragList === "tree" ? sidebarDrag.dragging : [])}
                  dropPath={
                    sidebarDrag.target?.kind === "folder"
                      ? (sidebarDrag.target.path ?? null)
                      : importDrop.dropFolder
                  }
                  onRowPointerDown={handleTreePointerDown}
                  onRowClick={handleTreeRowClick}
                />
                {treeMarquee.rect ? (
                  <div className="selection-rect" style={treeMarquee.rect} />
                ) : null}
              </div>
            </section>
            {links.length > 0 ? (
              <section className="rd-linked" aria-label="Linked folders">
                <div className="rd-sec">
                  <span className="rd-sec-name">Linked</span>
                  <span className="rd-sec-rule" />
                  <span className="rd-sec-note">{links.length}</span>
                </div>
                <div role="tree" aria-label="Linked folders">
                  {links.map((link) => (
                    <div
                      key={link.name}
                      className={
                        link.exists
                          ? "rd-row rd-linked-row"
                          : "rd-row rd-linked-row rd-link-missing"
                      }
                      role="treeitem"
                      tabIndex={0}
                      data-link={link.name}
                      onClick={() => openLinkedRow(link)}
                      onKeyDown={(event) => {
                        if (event.key !== "Enter" && event.key !== " ") return;
                        event.preventDefault();
                        openLinkedRow(link);
                      }}
                      onContextMenu={(event) => {
                        event.preventDefault();
                        void openLinkedMenu(
                          link,
                          event.clientX,
                          event.clientY,
                          event.currentTarget,
                        );
                      }}
                    >
                      <span className="rd-row-ico">
                        <LinkedFolderIcon />
                      </span>
                      <OverflowText className="rd-row-name" text={link.name} />
                      <span
                        className="rd-link-note"
                        data-mode={link.exists ? link.mode : undefined}
                      >
                        {link.exists ? (link.mode === "edit" ? "Can edit" : "Read only") : "Not found"}
                      </span>
                    </div>
                  ))}
                </div>
                <button
                  type="button"
                  className="rd-link-add"
                  onClick={() => void pickLinkFolder()}
                >
                  <span className="rd-link-add-plus">+</span>Link a folder…
                </button>
              </section>
            ) : null}
            <div className="rd-hr" />
            <RecentChats
              items={props.recent}
              activeFolder={props.dir}
              shortTags
              selectedPath={props.path}
              onOpen={openPath}
              onReveal={props.onRevealInHome}
              onRename={renameRecentItem}
              {...(props.onExportChat === undefined
                ? {}
                : { onExport: (path: string) => props.onExportChat?.({ path }) })}
              {...(props.canExportChat === undefined
                ? {}
                : { exportDisabled: props.canExportChat })}
              onTrash={(path) => trashItem(path)}
              onKeepConflict={async (originalPath, copyPath, _copyName) => {
                const result = await keepConflictVersion(originalPath, copyPath, props.ops);
                return result.ok ? null : (result.message ?? "That version could not be kept.");
              }}
              onDeleteCopy={async (copyPath) => {
                const result = await deleteConflictCopy(copyPath, props.ops);
                return result.ok ? null : (result.message ?? "That copy could not be moved to Trash.");
              }}
              busyPaths={props.busyPaths}
              unseenPaths={props.unseenPaths}
              needsPaths={props.needsPaths}
              pickedPaths={new Set(recentSelection.selected)}
              draggingPaths={new Set(dragList === "recent" ? sidebarDrag.dragging : [])}
              onRowPointerDown={handleRecentPointerDown}
              onRowClick={handleRecentRowClick}
              onRowAuxClick={(path) => openPath(path, true)}
            />
          </div>
        </aside>
  );
}
