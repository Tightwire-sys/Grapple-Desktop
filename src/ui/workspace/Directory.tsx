import {
  Fragment,
  useEffect,
  useState,
} from "react";
import type {
  CSSProperties,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  ReactNode,
} from "react";
import {
  ABOUT_FILE,
  titleFromFileName,
} from "../../core/chat-file";
import type {
  MadeFile,
  ThreadSummaryItem,
} from "../../core/chat-file";
import type { Layout } from "../../core/layout";
import {
  baseName,
  edgeName,
} from "../../core/paths";
import type { Entry } from "../../ipc/library";
import { libraryList } from "../../ipc/library";
import {
  getChatMade,
  getThreadSummary,
} from "../files/thread-summary";
import { CloudMark } from "../files/cloud";
import {
  conflictMarksForEntries,
  orderEntriesWithMarks,
} from "../files/conflicts";
import type { ConflictMark } from "../files/conflicts";
import {
  ChatGlyph,
  FolderSmallIcon,
  NoteGlyph,
} from "../icons/FileIcons";
import FileKindIcon from "../pixels/FileKindIcon";
import { isTextInput } from "../menu/ContextMenu";
import { folderColorFor } from "../home/FileViewer";
import IconV2 from "../pixels/IconV2";
import OverflowText from "../primitives/OverflowText";

function pathLine(ancestorLast: boolean[], last: boolean): string {
  return `${ancestorLast.map((done) => (done ? "  " : "│ ")).join("")}${last ? "└─" : "├─"}`;
}

interface Row {
  entry: Entry;
  path: string;
}

interface TreeProps {
  dir: string;
  depth: number;
  ancestorLast: boolean[];
  libraryRev: number;
  layout: Layout;
  hidden: Set<string>;
  expanded: Set<string>;
  expandedChats: Set<string>;
  activePath: string | null;
  activeChatPath: string | null;
  openThreadId: string | null;
  mainThreadId: string;
  renaming: string | null;
  renameDraft: string;
  setRenameDraft: (value: string) => void;
  renamingThread: { path: string; threadId: string } | null;
  threadDraft: string;
  setThreadDraft: (value: string) => void;
  onToggle: (path: string) => void;
  onOpen: (path: string, newTab: boolean) => void;
  onMenu: (
    path: string,
    kind: "chat" | "folder" | "about" | "file",
    x: number,
    y: number,
    anchor: HTMLElement,
  ) => void;
  onRenameKey: (event: React.KeyboardEvent<HTMLInputElement>) => void;
  onThreadRenameKey: (event: React.KeyboardEvent<HTMLInputElement>) => void;
  onMore: (path: string, kind: "chat" | "folder" | "about" | "file", element: HTMLElement) => void;
  onThreadMenu: (
    path: string,
    threadId: string,
    name: string,
    x: number,
    y: number,
    anchor: HTMLElement,
  ) => void;
  onThreadMore: (
    path: string,
    threadId: string,
    name: string,
    element: HTMLElement,
  ) => void;
  onOpenThread: (path: string, threadId: string) => void;
  onToggleChat: (path: string) => void;
  onListed: (dir: string) => void;
  busyPaths: ReadonlySet<string>;
  unseenPaths: ReadonlySet<string>;
  needsPaths: ReadonlySet<string>;
  madePaths?: ReadonlySet<string>;
  pickedPaths: ReadonlySet<string>;
  draggingPaths: ReadonlySet<string>;
  dropPath: string | null;
  onRowPointerDown: (path: string, event: ReactPointerEvent) => void;
  onRowClick: (path: string, event: ReactMouseEvent, open: () => void) => void;
}

export default function Directory(props: TreeProps): ReactNode {
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [summaries, setSummaries] = useState<Record<string, ThreadSummaryItem[]>>({});
  const [madeByChat, setMadeByChat] = useState<Record<string, MadeFile[]>>({});
  const [madeCloud, setMadeCloud] = useState<Record<string, boolean>>({});
  const [conflicts, setConflicts] = useState<Map<string, ConflictMark>>(new Map());

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const list = await libraryList(props.dir);
        const next: Record<string, number> = {};
        const nextSummaries: Record<string, ThreadSummaryItem[]> = {};
        const nextMade: Record<string, MadeFile[]> = {};
        const nextMadeCloud: Record<string, boolean> = {};
        await Promise.all(
          list.map(async (entry) => {
            const path = edgeName(props.dir, entry.name);
            if (entry.kind === "folder") {
              try {
                const insideList = await libraryList(path);
                next[entry.name] = insideList.filter(
                  (item) => item.kind !== "about" && item.kind !== "folder",
                ).length;
              } catch {
                next[entry.name] = 0;
              }
            } else if (entry.kind === "chat") {
              nextSummaries[path] = await getThreadSummary(
                path,
                entry.modified,
                props.libraryRev,
                entry.cloud === true,
              );
              const made = await getChatMade(
                path,
                entry.modified,
                props.libraryRev,
                entry.cloud === true,
              );
              const present: MadeFile[] = [];
              for (const item of made) {
                const slash = item.path.lastIndexOf("/");
                const dir = slash === -1 ? "" : item.path.slice(0, slash);
                const name = slash === -1 ? item.path : item.path.slice(slash + 1);
                try {
                  const siblings = await libraryList(dir);
                  const sibling = siblings.find((candidate) => candidate.name === name);
                  if (sibling !== undefined) {
                    present.push(item);
                    if (sibling.cloud === true) nextMadeCloud[item.path] = true;
                  }
                } catch {
                  // A missing folder hides its made file too.
                }
              }
              nextMade[path] = present;
            }
          }),
        );
        const marks = await conflictMarksForEntries(props.dir, list);
        if (cancelled) return;
        setEntries(list);
        setCounts(next);
        setSummaries(nextSummaries);
        setMadeByChat(nextMade);
        setMadeCloud(nextMadeCloud);
        setConflicts(marks);
        props.onListed(props.dir);
      } catch {
        if (!cancelled) {
          setEntries([]);
          setSummaries({});
          setMadeByChat({});
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [props.dir, props.libraryRev]);

  if (!entries) return null;

  const localMadePaths = new Set<string>();
  for (const list of Object.values(madeByChat)) {
    for (const item of list) localMadePaths.add(item.path);
  }
  const allMadePaths = new Set<string>([...(props.madePaths ?? []), ...localMadePaths]);
  const visible = entries.filter(
    (entry) =>
      !props.hidden.has(edgeName(props.dir, entry.name)) &&
      !(entry.kind === "other" && allMadePaths.has(edgeName(props.dir, entry.name))),
  );
  const about = visible.find((entry) => entry.kind === "about");
  const chats = orderEntriesWithMarks(
    visible.filter((entry) => entry.kind === "chat").sort((left, right) => right.modified - left.modified),
    conflicts,
  );
  const folders = visible
    .filter((entry) => entry.kind === "folder")
    .sort((left, right) => left.name.localeCompare(right.name));
  const files = orderEntriesWithMarks(
    visible.filter((entry) => entry.kind === "other").sort((left, right) => left.name.localeCompare(right.name)),
    conflicts,
  );
  const children: Array<{ row: Row; kind: "chat" | "folder" | "about" | "file" }> = [
    ...(about ? [{ row: { entry: about, path: edgeName(props.dir, about.name) }, kind: "about" as const }] : []),
    ...chats.map((entry) => ({
      row: { entry, path: edgeName(props.dir, entry.name) },
      kind: "chat" as const,
    })),
    ...folders.map((entry) => ({
      row: { entry, path: edgeName(props.dir, entry.name) },
      kind: "folder" as const,
    })),
    ...files.map((entry) => ({
      row: { entry, path: edgeName(props.dir, entry.name) },
      kind: "file" as const,
    })),
  ];

  function madeRow(
    made: MadeFile,
    depthAncestors: boolean[],
    lastMade: boolean,
  ): ReactNode {
    const name = baseName(made.path);
    const picked = props.pickedPaths.has(made.path);
    const dragging = props.draggingPaths.has(made.path);
    return (
      <div
        key={`made:${made.path}:${made.messageId}`}
        className={`rd-row rd-row--made${dragging ? " is-dragging" : ""}`}
        role="treeitem"
        aria-selected={false}
        data-picked={picked ? "" : undefined}
        tabIndex={-1}
        data-made-path={made.path}
        style={{ "--depth": String(depthAncestors.length) } as CSSProperties}
        onPointerDown={(event) => props.onRowPointerDown(made.path, event)}
        onClick={(event) => {
          if (isTextInput(event.target)) return;
          props.onRowClick(made.path, event, () => props.onOpen(made.path, false));
        }}
        onAuxClick={(event) => {
          if (event.button !== 1 || isTextInput(event.target)) return;
          event.preventDefault();
          props.onOpen(made.path, true);
        }}
        onContextMenu={(event) => {
          if (isTextInput(event.target)) return;
          event.preventDefault();
          props.onMenu(made.path, "file", event.clientX, event.clientY, event.currentTarget);
        }}
      >
        <span className="rd-row-lines" aria-hidden="true">
          {pathLine(depthAncestors, lastMade)}
        </span>
        <span className="rd-row-ico">
          <FileKindIcon name={name} />
        </span>
        {props.renaming === made.path ? (
          <input
            className="rd-rename"
            aria-label="Name"
            autoFocus
            value={props.renameDraft}
            onChange={(event) => props.setRenameDraft(event.target.value)}
            onKeyDown={props.onRenameKey}
            onClick={(event) => event.stopPropagation()}
          />
        ) : (
          <>
            <OverflowText className="rd-row-name" text={name} />
            <CloudMark path={made.path} cloud={madeCloud[made.path] === true} />
            <button
              type="button"
              className="rd-row-more"
              aria-label={`More for ${name}`}
              tabIndex={-1}
              onClick={(event) => {
                event.stopPropagation();
                props.onMore(made.path, "file", event.currentTarget);
              }}
            >
              ⋯
            </button>
          </>
        )}
      </div>
    );
  }

  return (
    <>
      {children.map(({ row, kind }, index) => {
        const last = index === children.length - 1;
        const folder = kind === "folder";
        const expanded = folder && props.expanded.has(row.path);
        const label =
          kind === "about"
            ? ABOUT_FILE
            : folder
              ? `${row.entry.name}/`
              : kind === "file"
                ? row.entry.name
                : titleFromFileName(row.entry.name);
        const chatSummary = kind === "chat" ? (summaries[row.path] ?? []) : [];
        const chatMainId = chatSummary[0]?.id ?? props.mainThreadId;
        const sideThreads = chatSummary.slice(1);
        const chatMade = kind === "chat" ? (madeByChat[row.path] ?? []) : [];
        const mainMade = chatMade.filter((item) => item.threadId === chatMainId);
        const showThreads =
          kind === "chat" &&
          sideThreads.length > 0 &&
          (props.expandedChats.has(row.path) || props.activeChatPath === row.path);
        const sideOpen =
          kind === "chat" &&
          props.activeChatPath === row.path &&
          props.openThreadId !== null &&
          sideThreads.some((thread) => thread.id === props.openThreadId);
        const selected = props.activePath === row.path && !sideOpen;
        const picked = props.pickedPaths.has(row.path);
        const dragging = props.draggingPaths.has(row.path);
        const drop = folder && props.dropPath === row.path;
        const rowClasses = [
          "rd-row",
          drop ? "is-drop" : "",
          dragging ? "is-dragging" : "",
        ]
          .filter((name) => name.length > 0)
          .join(" ");
        return (
          <div key={row.path}>
            <div
              className={rowClasses}
              role="treeitem"
              data-tree-path={row.path}
              style={{ "--depth": String(props.depth) } as CSSProperties}
              data-picked={picked ? "" : undefined}
              data-drop-folder={folder ? row.path : undefined}
              data-drop-label={folder ? row.entry.name : undefined}
              aria-selected={selected}
              aria-expanded={folder ? expanded : undefined}
              tabIndex={selected ? 0 : -1}
              onPointerDown={(event) => props.onRowPointerDown(row.path, event)}
              onClick={(event) => {
                if (isTextInput(event.target)) return;
                props.onRowClick(row.path, event, () => {
                  if (folder) props.onToggle(row.path);
                  else props.onOpen(row.path, false);
                });
              }}
              onAuxClick={(event) => {
                if (event.button !== 1 || isTextInput(event.target)) return;
                event.preventDefault();
                if (!folder) props.onOpen(row.path, true);
              }}
              onContextMenu={(event) => {
                if (isTextInput(event.target)) return;
                event.preventDefault();
                props.onMenu(row.path, kind, event.clientX, event.clientY, event.currentTarget);
              }}
            >
              <span className="rd-row-lines" aria-hidden="true">
                {pathLine(props.ancestorLast, last)}
              </span>
              <span className="rd-row-ico">
                {folder ? (
                  <FolderSmallIcon
                    color={folderColorFor(props.layout, row.path, row.entry.name)}
                  />
                ) : kind === "about" ? (
                  <NoteGlyph />
                ) : kind === "file" ? (
                  <FileKindIcon name={row.entry.name} />
                ) : (
                  <ChatGlyph />
                )}
              </span>
              {kind === "chat" && props.needsPaths.has(row.path) ? (
                <span className="rd-row-state rd-row-state--needs" role="img" aria-label="Needs you" />
              ) : kind === "chat" && props.busyPaths.has(row.path) ? (
                <span className="rd-row-state rd-row-state--working" role="img" aria-label="Replying" />
              ) : kind === "chat" && props.unseenPaths.has(row.path) ? (
                <span className="rd-row-state rd-row-state--done" role="img" aria-label="New reply" />
              ) : null}
              <OverflowText className="rd-row-name" text={label} />
              {props.renaming === row.path ? (
                <input
                  className="rd-rename"
                  aria-label="Name"
                  autoFocus
                  value={props.renameDraft}
                  onChange={(event) => props.setRenameDraft(event.target.value)}
                  onKeyDown={props.onRenameKey}
                  onClick={(event) => event.stopPropagation()}
                />
              ) : folder ? (
                <>
                  <CloudMark path={row.path} cloud={row.entry.cloud} />
                  <span className="rd-row-meta">{counts[row.entry.name] ?? 0}</span>
                </>
              ) : (
                <>
                {conflicts.has(row.entry.name) ? (
                  <span className="rd-link-note" data-mode="read">
                    Conflict copy
                  </span>
                ) : null}
                  <CloudMark path={row.path} cloud={row.entry.cloud} />
                  <button
                    type="button"
                    className="rd-row-more"
                    aria-label={`More for ${label}`}
                    tabIndex={-1}
                    onClick={(event) => {
                      event.stopPropagation();
                      props.onMore(row.path, kind, event.currentTarget);
                    }}
                  >
                    ⋯
                  </button>
                  {kind === "chat" && sideThreads.length > 0 && !showThreads ? (
                    <button
                      type="button"
                      className="rd-row-threads"
                      aria-label={`Show ${sideThreads.length} side threads`}
                      title="Show side threads"
                      onClick={(event) => {
                        event.stopPropagation();
                        props.onToggleChat(row.path);
                      }}
                    >
                      <IconV2 icon="branch-16" />
                      {sideThreads.length}
                    </button>
                  ) : null}
                </>
              )}
            </div>
            {mainMade.map((item, madeIndex) =>
              madeRow(
                item,
                [...props.ancestorLast, last],
                madeIndex === mainMade.length - 1 && !showThreads,
              ),
            )}
            {kind === "chat" && showThreads
              ? sideThreads.map((thread, threadIndex) => {
                  const renamingThis =
                    props.renamingThread?.path === row.path &&
                    props.renamingThread.threadId === thread.id;
                  const selectedThread =
                    props.activeChatPath === row.path && props.openThreadId === thread.id;
                  const lastThread = threadIndex === sideThreads.length - 1;
                  const threadMade = chatMade.filter((item) => item.threadId === thread.id);
                  return (
                    <Fragment key={`${row.path}::${thread.id}`}>
                      <div
                        className="rd-row rd-row--thread"
                        role="treeitem"
                        aria-selected={selectedThread}
                        style={{ "--depth": String(props.depth + 1) } as CSSProperties}
                        tabIndex={selectedThread ? 0 : -1}
                        onClick={(event) => {
                          if (isTextInput(event.target)) return;
                          props.onOpenThread(row.path, thread.id);
                        }}
                        onContextMenu={(event) => {
                          if (isTextInput(event.target)) return;
                          event.preventDefault();
                          props.onThreadMenu(
                            row.path,
                            thread.id,
                            thread.name,
                            event.clientX,
                            event.clientY,
                            event.currentTarget,
                          );
                        }}
                      >
                        <span className="rd-row-lines" aria-hidden="true">
                          {pathLine([...props.ancestorLast, last], lastThread)}
                        </span>
                        <span className="rd-row-ico">
                          <IconV2 icon="branch-16" />
                        </span>
                        {renamingThis ? (
                          <input
                            className="rd-rename"
                            aria-label="Thread name"
                            autoFocus
                            value={props.threadDraft}
                            onChange={(event) => props.setThreadDraft(event.target.value)}
                            onKeyDown={props.onThreadRenameKey}
                            onClick={(event) => event.stopPropagation()}
                          />
                        ) : (
                          <OverflowText className="rd-row-name" text={thread.name} />
                        )}
                        {renamingThis ? null : (
                          <button
                            type="button"
                            className="rd-row-more"
                            aria-label={`More for ${thread.name}`}
                            tabIndex={-1}
                            onClick={(event) => {
                              event.stopPropagation();
                              props.onThreadMore(
                                row.path,
                                thread.id,
                                thread.name,
                                event.currentTarget,
                              );
                            }}
                          >
                            ⋯
                          </button>
                        )}
                      </div>
                      {threadMade.map((item, madeIndex) =>
                        madeRow(
                          item,
                          [...props.ancestorLast, last, lastThread],
                          madeIndex === threadMade.length - 1,
                        ),
                      )}
                    </Fragment>
                  );
                })
              : null}
            {folder && expanded ? (
              <Directory
                {...props}
                dir={row.path}
                depth={props.depth + 1}
                ancestorLast={[...props.ancestorLast, last]}
                madePaths={allMadePaths}
              />
            ) : null}
          </div>
        );
      })}
    </>
  );
}

