import { useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import {
  THREAD_MAP_LABEL_GAP_PX,
  THREAD_MAP_PAD_PX,
} from "../../core/config";
import {
  threadMap,
  threadMapLabelMaxWidth,
  threadMapLabelsVisible,
} from "../../core/thread-map";
import type { ThreadMapSegmentKind } from "../../core/thread-map";
import Confirm from "../primitives/Confirm";
import OverflowText from "../primitives/OverflowText";
import { useContextMenu } from "../menu/ContextMenu";
import type { MenuItem } from "../menu/ContextMenu";
import { isMenuKey } from "../menu/ContextMenu";
import { useWorkspace } from "./workspace-context";
import { createFrameQueue } from "../raf-queue";

const HINT = "Branch from any reply to try another direction. The main thread stays as it is.";
const RING = ["..###..", ".#...#.", "#.....#", "#.....#", "#.....#", ".#...#.", "..###.."];
const SEGMENT_CLASS: Record<ThreadMapSegmentKind, string> = {
  main: "rd-tmap-main",
  line: "rd-tmap-line",
  on: "rd-tmap-line--on",
  joint: "rd-tmap-joint",
};

export default function ThreadsPane() {
  const workspace = useWorkspace();
  const view = workspace.chatView;
  const [targetId, setTargetId] = useState<string | null>(null);
  const [tip, setTip] = useState<{ name: string; x: number; y: number } | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [paneInnerWidth, setPaneInnerWidth] = useState(0);
  const mapRef = useRef<HTMLDivElement>(null);

  const chat = view?.chat ?? null;
  const mainId = chat?.threads[0]?.id ?? null;
  const targetIsMain = targetId !== null && targetId === mainId;
  const chatId = chat?.id ?? null;

  useEffect(() => {
    const element = mapRef.current;
    if (element === null) return;
    const measure = (): void => {
      setPaneInnerWidth(Math.max(0, element.clientWidth - THREAD_MAP_PAD_PX * 2));
      setTip(null);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const queue = createFrameQueue(measure);
    const observer = new ResizeObserver(() => queue.schedule());
    observer.observe(element);
    return () => {
      observer.disconnect();
      queue.cancel();
    };
  }, [chatId]);

  async function runPromote(threadId: string): Promise<void> {
    setError(null);
    setRenamingId(null);
    const message = await workspace.promoteThread(threadId);
    if (message) setError(message);
  }

  async function runDelete(threadId: string): Promise<void> {
    setError(null);
    setRenamingId(null);
    const message = await workspace.removeThread(threadId);
    if (message) setError(message);
  }

  function askDelete(threadId: string): void {
    setError(null);
    setConfirmId(threadId);
  }

  function startRename(threadId: string, name: string): void {
    setError(null);
    setTip(null);
    setRenamingId(threadId);
    setRenameDraft(name);
  }

  async function commitRename(): Promise<void> {
    const threadId = renamingId;
    if (!threadId) return;
    const name = renameDraft.trim();
    if (name.length === 0) {
      setRenamingId(null);
      return;
    }
    setError(null);
    const message = await workspace.renameThread(threadId, name);
    if (message) {
      setError(message);
      return;
    }
    setRenamingId(null);
    setRenameDraft("");
  }

  const items: MenuItem[] = targetId
    ? [
        {
          label: "Open in new tab",
          onSelect: () => {
            const threadId = targetId;
            if (!threadId) return;
            workspace.openThreadInNewTab(threadId === mainId ? undefined : threadId);
          },
        },
        ...(targetIsMain
          ? []
          : [
              {
                label: "Rename",
                onSelect: () => {
                  const threadId = targetId;
                  if (!threadId) return;
                  const thread = chat?.threads.find((item) => item.id === threadId);
                  if (thread) startRename(threadId, thread.name);
                },
              },
              {
                label: "Promote to main",
                onSelect: () => {
                  if (targetId) void runPromote(targetId);
                },
              },
              {
                label: "Delete thread",
                onSelect: () => {
                  if (targetId) askDelete(targetId);
                },
              },
            ]),
      ]
    : [];
  const menu = useContextMenu(items, "Thread menu");

  if (!view || !chat) {
    return (
      <div className="rd-tmap-wrap">
        <p className="rd-threads-hint">{HINT}</p>
      </div>
    );
  }

  const plainMap = threadMap(chat, view.openThreadId);
  const labelsVisible = threadMapLabelsVisible(paneInnerWidth, plainMap.width);
  const map = labelsVisible ? threadMap(chat, view.openThreadId, { labels: true }) : plainMap;
  const openThread =
    chat.threads.find((thread) => thread.id === view.openThreadId) ?? chat.threads[0];
  const isMainOpen = openThread?.id === mainId;
  const rowOrder = [...map.rings]
    .sort((left, right) => left.y - right.y || left.x - right.x)
    .map((ring) => ring.threadId);
  const confirmThread =
    confirmId !== null
      ? (chat.threads.find((thread) => thread.id === confirmId) ?? null)
      : null;
  const renameRing =
    renamingId !== null ? (map.rings.find((item) => item.threadId === renamingId) ?? null) : null;

  function selectThread(threadId: string): void {
    setError(null);
    setTip(null);
    setRenamingId(null);
    workspace.selectThread(threadId);
  }

  function focusThread(threadId: string): void {
    const nodes = mapRef.current?.querySelectorAll<HTMLElement>(".rd-tmap-node") ?? [];
    for (const node of nodes) {
      if (node.dataset.threadId === threadId) {
        node.focus();
        return;
      }
    }
  }

  return (
    <div className="rd-tmap-wrap">
      <div className={labelsVisible ? "rd-tmap has-labels" : "rd-tmap"} ref={mapRef}>
        <svg
          width={map.width}
          height={map.height}
          viewBox={`0 0 ${map.width} ${map.height}`}
          shapeRendering="crispEdges"
        >
          <g>
            {map.segments.map((segment, index) => (
              <rect
                key={index}
                x={segment.x}
                y={segment.y}
                width={segment.w}
                height={segment.h}
                className={SEGMENT_CLASS[segment.kind]}
              />
            ))}
          </g>
          {labelsVisible ? (
            <g>
              {map.rings.flatMap((ring) => {
                const dashes = [];
                for (let x = ring.x + 10; x < map.width; x += 4) {
                  dashes.push(
                    <rect
                      key={`${ring.threadId}-${x}`}
                      x={x}
                      y={ring.y}
                      width={2}
                      height={1}
                      className="rd-tmap-lead"
                    />,
                  );
                }
                return dashes;
              })}
            </g>
          ) : null}
          <g>
            {map.rings.map((ring) => {
              const thread = chat.threads.find((item) => item.id === ring.threadId);
              if (!thread) return null;
              const open = view.openThreadId === ring.threadId;
              const isMain = ring.threadId === mainId;
              const index = rowOrder.indexOf(ring.threadId);
              return (
                <g
                  key={ring.threadId}
                  className="rd-tmap-node"
                  data-thread-id={ring.threadId}
                  role="button"
                  tabIndex={0}
                  aria-label={thread.name + (isMain ? " (main)" : "")}
                  aria-current={open ? "true" : undefined}
                  onClick={() => selectThread(ring.threadId)}
                  onMouseEnter={() => {
                    if (!labelsVisible) setTip({ name: thread.name, x: ring.x, y: ring.y });
                  }}
                  onMouseLeave={() => setTip(null)}
                  onFocus={() => {
                    if (!labelsVisible) setTip({ name: thread.name, x: ring.x, y: ring.y });
                  }}
                  onBlur={() => setTip(null)}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    setTargetId(ring.threadId);
                    menu.openAt(event.clientX, event.clientY, event.currentTarget);
                  }}
                  onKeyDown={(event) => {
                    if (isMenuKey(event)) {
                      event.preventDefault();
                      setTargetId(ring.threadId);
                      menu.openForElement(event.currentTarget as unknown as HTMLElement);
                      return;
                    }
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      selectThread(ring.threadId);
                      return;
                    }
                    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
                      event.preventDefault();
                      const nextIndex =
                        event.key === "ArrowDown"
                          ? Math.min(rowOrder.length - 1, index + 1)
                          : Math.max(0, index - 1);
                      const nextId = rowOrder[nextIndex];
                      if (nextId !== undefined) focusThread(nextId);
                    }
                  }}
                >
                  <rect
                    className="rd-tmap-hit"
                    x={ring.x - 10}
                    y={ring.y - 10}
                    width={22}
                    height={22}
                  />
                  <g className="rd-tmap-ring">
                    {RING.map((row, rowIndex) =>
                      [...row].map((cell, cellIndex) =>
                        cell === "#" ? (
                          <rect
                            key={`${rowIndex}-${cellIndex}`}
                            x={ring.x - 6 + cellIndex * 2}
                            y={ring.y - 6 + rowIndex * 2}
                            width={2}
                            height={2}
                          />
                        ) : null,
                      ),
                    )}
                  </g>
                  <rect
                    className="rd-tmap-core"
                    x={ring.x - 2}
                    y={ring.y - 2}
                    width={6}
                    height={6}
                  />
                </g>
              );
            })}
          </g>
        </svg>
        {labelsVisible
          ? map.rings.map((ring) => {
              const thread = chat.threads.find((item) => item.id === ring.threadId);
              if (!thread) return null;
              const open = view.openThreadId === ring.threadId;
              const maxWidth = threadMapLabelMaxWidth(paneInnerWidth, map.width);
              return (
                <span
                  key={ring.threadId}
                  className="rd-tmap-label"
                  aria-hidden="true"
                  aria-current={open ? "true" : undefined}
                  style={
                    {
                      left: THREAD_MAP_PAD_PX + map.width + THREAD_MAP_LABEL_GAP_PX,
                      top: THREAD_MAP_PAD_PX + ring.y - 7,
                      "--label-max": `${maxWidth}px`,
                    } as CSSProperties
                  }
                >
                  <OverflowText text={thread.name} />
                </span>
              );
            })
          : null}
        {renamingId !== null && renameRing ? (
          <div
            className="rd-tmap-tip"
            style={{ left: renameRing.x + 24, top: renameRing.y + 2 } as CSSProperties}
          >
            <input
              className="rd-rename"
              aria-label="Thread name"
              autoFocus
              style={{ pointerEvents: "auto" }}
              value={renameDraft}
              onChange={(event) => setRenameDraft(event.target.value)}
              onClick={(event) => event.stopPropagation()}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void commitRename();
                }
                if (event.key === "Escape") {
                  event.preventDefault();
                  setRenamingId(null);
                  setRenameDraft("");
                }
              }}
            />
          </div>
        ) : tip && !labelsVisible ? (
          <div
            className="rd-tmap-tip"
            role="tooltip"
            style={{ left: tip.x + 24, top: tip.y + 2 } as CSSProperties}
          >
            {tip.name}
          </div>
        ) : null}
      </div>
      {chat.threads.filter((thread) => thread.helperOf === undefined).length === 1 ? (
        <p className="rd-threads-hint">{HINT}</p>
      ) : null}
      <div className="rd-tmap-foot">
        <div className="rd-tmap-open">
          <span className="rd-tmap-open-key">open</span>
          <OverflowText
            className="rd-tmap-open-name"
            text={`${openThread?.name ?? ""}${isMainOpen ? " (main)" : ""}`}
          />
        </div>
        {error ? (
          <p className="error-text" role="alert">
            {error}
          </p>
        ) : null}
        <div className="rd-tmap-acts">
          <button
            type="button"
            className="t-btn"
            disabled={isMainOpen}
            onClick={() => {
              if (openThread) void runPromote(openThread.id);
            }}
          >
            Promote to main
          </button>
          <button
            type="button"
            className="t-btn t-btn--danger"
            disabled={isMainOpen}
            title={
              isMainOpen
                ? "The main thread can't be deleted. Promote another thread first."
                : undefined
            }
            onClick={() => {
              if (openThread) askDelete(openThread.id);
            }}
          >
            Delete thread
          </button>
        </div>
      </div>
      {menu.menu}
      {confirmThread ? (
        <Confirm
          title={`Delete "${confirmThread.name}"? Its own messages go to Trash as a chat you can restore.`}
          note={null}
          confirmLabel="Delete thread"
          onCancel={() => setConfirmId(null)}
          onConfirm={() => {
            const threadId = confirmThread.id;
            setConfirmId(null);
            void runDelete(threadId);
          }}
        />
      ) : null}
    </div>
  );
}
