import OverflowText from "./primitives/OverflowText";
import Confirm from "./primitives/Confirm";
import { useState } from "react";
import type {
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
} from "react";
import { ageLabel } from "../core/library-view";
import { recentTag } from "../core/recent";
import type { RecentItem } from "../core/recent";
import { ChatGlyph } from "./icons/FileIcons";
import { isMenuKey, isTextInput, useContextMenu } from "./menu/ContextMenu";
import { useReplyDeps } from "./reply-deps";
import type { MenuItem } from "./menu/ContextMenu";

interface RecentChatsProps {
  items: RecentItem[];
  hideWhenEmpty?: boolean;
  /** The active tab's folder, or null on the New tab page where every row is tagged. */
  activeFolder: string | null;
  selectedPath: string | null;
  onOpen: (path: string, newTab: boolean) => void;
  /** Show a folder name without the ~/ root prefix on this list. */
  shortTags?: boolean;
  /** Show a chat icon at the start of each row (the New tab only). */
  rowIcon?: boolean;
  /** Marks this list as a collider for the New tab's hanging chain. */
  chainCollider?: boolean;
  onReveal: (path: string) => void;
  onRename: (item: RecentItem, title: string) => Promise<string | null>;
  onExport?: (path: string) => void;
  exportDisabled?: (path: string) => boolean;
  onTrash: (path: string) => Promise<string | null>;
  onKeepConflict?: (
    originalPath: string,
    copyPath: string,
    copyName: string,
  ) => Promise<string | null>;
  onDeleteCopy?: (copyPath: string) => Promise<string | null>;
  busyPaths?: ReadonlySet<string>;
  unseenPaths?: ReadonlySet<string>;
  needsPaths?: ReadonlySet<string>;
  pickedPaths?: ReadonlySet<string>;
  draggingPaths?: ReadonlySet<string>;
  onRowPointerDown?: (path: string, event: ReactPointerEvent) => void;
  onRowClick?: (path: string, event: ReactMouseEvent, open: () => void) => void;
  onRowAuxClick?: (path: string, event: ReactMouseEvent) => void;
}

const EMPTY_PATHS: ReadonlySet<string> = new Set<string>();

/** One recent-chats list shared by the left column and the New tab page. */
export default function RecentChats(props: RecentChatsProps) {
  const { now } = useReplyDeps();
  const nowMs = Date.parse(now());
  const busyPaths = props.busyPaths ?? EMPTY_PATHS;
  const unseenPaths = props.unseenPaths ?? EMPTY_PATHS;
  const needsPaths = props.needsPaths ?? EMPTY_PATHS;
  const [renaming, setRenaming] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [target, setTarget] = useState<RecentItem | null>(null);
  const [keepTarget, setKeepTarget] = useState<RecentItem | null>(null);

  async function commitRename(item: RecentItem): Promise<void> {
    const title = draft.trim();
    setRenaming(null);
    if (title.length === 0) return;
    setError(null);
    const message = await props.onRename(item, title);
    if (message) setError(message);
  }

  const menuItems: MenuItem[] = target
    ? target.conflictCopy === true
      ? [
          { label: "Keep this version", onSelect: () => setKeepTarget(target) },
          {
            label: "Delete copy",
            onSelect: () => {
              setError(null);
              void props.onDeleteCopy?.(target.path).then((message) => {
                if (message) setError(message);
              });
            },
          },
        ]
      : [
        { label: "Open", onSelect: () => props.onOpen(target.path, false) },
        { label: "Open in new tab", onSelect: () => props.onOpen(target.path, true) },
        { label: "Reveal in Home", onSelect: () => props.onReveal(target.path) },
        {
          label: "Rename",
          onSelect: () => {
            setError(null);
            setRenaming(target.path);
            setDraft(target.title);
          },
        },
        {
          label: "Export…",
          shortcut: "⇧⌘E",
          disabled: props.exportDisabled?.(target.path) === true,
          onSelect: () => props.onExport?.(target.path),
        },
        {
          label: "Move to Trash",
          onSelect: () => {
            setError(null);
            void props.onTrash(target.path).then((message) => {
              if (message) setError(message);
            });
          },
        },
      ]
    : [];
  const menu = useContextMenu(menuItems, "Recent chat menu");

  function openMenu(event: ReactMouseEvent, item: RecentItem): void {
    if (isTextInput(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
    setTarget(item);
    menu.openAt(event.clientX, event.clientY);
  }

  if (props.hideWhenEmpty === true && props.items.length === 0) return null;
  return (
    <section
      className="rd-recent"
      aria-label="Recent chats"
      data-chain-collider={props.chainCollider ? "true" : undefined}
    >
      <div className="rd-sec">
        <span className="rd-sec-name">recent chats</span>
        <span className="rd-sec-rule" />
        <span className="rd-sec-note">all folders</span>
      </div>
      {error ? (
        <p className="error-text" role="alert">
          {error}
        </p>
      ) : null}
      <div className="rd-recent-list" role="listbox" aria-label="Recent chats">
        {props.items.map((item) => {
          const selected = props.selectedPath === item.path;
          const rawTag = recentTag(item, props.activeFolder);
          const tag =
            rawTag !== null && props.shortTags === true ? rawTag.replace(/^~\//, "") : rawTag;
          const isRenaming = renaming === item.path;
          const working = busyPaths.has(item.path);
          const needs = needsPaths.has(item.path);
          const done = !working && !needs && unseenPaths.has(item.path);
          const picked = props.pickedPaths?.has(item.path) ?? false;
          const dragging = props.draggingPaths?.has(item.path) ?? false;
          const classes = ["rd-row", dragging ? "is-dragging" : ""].filter(Boolean).join(" ");
          return (
            <div
              key={item.path}
              className={classes}
              role="option"
              aria-selected={selected}
              data-picked={picked ? "" : undefined}
              tabIndex={selected ? 0 : -1}
              data-testid="recent-chat"
              data-name={item.title}
              data-path={item.path}
              onPointerDown={(event) => {
                if (isRenaming) return;
                props.onRowPointerDown?.(item.path, event);
              }}
              onClick={(event) => {
                if (isRenaming) return;
                if (props.onRowClick) {
                  props.onRowClick(item.path, event, () => props.onOpen(item.path, false));
                } else {
                  props.onOpen(item.path, event.metaKey || event.ctrlKey);
                }
              }}
              onAuxClick={(event) => {
                if (isRenaming) return;
                if (event.button === 1) {
                  event.preventDefault();
                  props.onRowAuxClick?.(item.path, event);
                }
              }}
              onContextMenu={(event) => openMenu(event, item)}
              onKeyDown={(event) => {
                if (isRenaming) return;
                if (isMenuKey(event)) {
                  event.preventDefault();
                  setTarget(item);
                  menu.openForElement(event.currentTarget);
                  return;
                }
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  if (props.onRowClick) {
                    props.onRowClick(item.path, event as unknown as ReactMouseEvent, () =>
                      props.onOpen(item.path, false),
                    );
                  } else {
                    props.onOpen(item.path, event.metaKey || event.ctrlKey);
                  }
                }
              }}
            >
              {props.rowIcon ? (
                <span className="rd-row-ico" aria-hidden="true">
                  <ChatGlyph />
                </span>
              ) : null}
              {needs ? (
                <span className="rd-row-state rd-row-state--needs" role="img" aria-label="Needs you" />
              ) : working ? (
                <span className="rd-row-state rd-row-state--working" role="img" aria-label="Replying" />
              ) : done ? (
                <span className="rd-row-state rd-row-state--done" role="img" aria-label="New reply" />
              ) : null}
              {isRenaming ? (
                <input
                  className="rd-rename"
                  aria-label="Name"
                  autoFocus
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  onClick={(event) => event.stopPropagation()}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      void commitRename(item);
                    }
                    if (event.key === "Escape") {
                      event.preventDefault();
                      setRenaming(null);
                    }
                  }}
                />
              ) : (
                <OverflowText className="rd-row-name" text={item.title} />
              )}
              {tag !== null ? <OverflowText className="rd-row-tag" text={tag} /> : null}
              {item.conflictCopy === true ? (
                <span className="rd-link-note" data-mode="read">
                  Conflict copy
                </span>
              ) : (
                <span className="rd-row-meta">{ageLabel(item.lastActivity, nowMs)}</span>
              )}
            </div>
          );
        })}
      </div>
      {menu.menu}
      {keepTarget !== null ? (
        <Confirm
          title={`Keep “${keepTarget.title}”?`}
          detail="The original moves to Trash."
          confirmLabel="Keep this version"
          onCancel={() => setKeepTarget(null)}
          onConfirm={() => {
            const pending = keepTarget;
            setKeepTarget(null);
            const original = pending.conflictOriginalPath;
            if (original === undefined || props.onKeepConflict === undefined) return;
            setError(null);
            void props.onKeepConflict(original, pending.path, pending.title).then((message) => {
              if (message) setError(message);
            });
          }}
        />
      ) : null}
    </section>
  );
}
