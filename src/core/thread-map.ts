import type { ChatFile, ChatThread } from "./chat-file";
import {
  THREAD_MAP_DIAG_PX,
  THREAD_MAP_LABEL_GAP_PX,
  THREAD_MAP_LABEL_MAX_PX,
  THREAD_MAP_LABEL_MIN_PX,
  THREAD_MAP_LANE_PX,
  THREAD_MAP_ROW_PX,
} from "./config";

export type ThreadMapSegmentKind = "main" | "line" | "on" | "joint";

interface ThreadMapLane {
  threadId: string;
  lane: number;
  forkKey: number;
  tipKey: number;
  fromThreadId: string | null;
  forkMessageId: string | null;
}

interface ThreadMapSegment {
  x: number;
  y: number;
  w: number;
  h: number;
  kind: ThreadMapSegmentKind;
}

interface ThreadMapRing {
  threadId: string;
  x: number;
  y: number;
  open: boolean;
}

export interface ThreadMap {
  lanes: ThreadMapLane[];
  rows: number[];
  segments: ThreadMapSegment[];
  rings: ThreadMapRing[];
  width: number;
  height: number;
}

interface ThreadMapOptions {
  labels?: boolean;
}

export function threadMapRoom(paneInnerWidth: number, mapWidth: number): number {
  return paneInnerWidth - mapWidth;
}

export function threadMapLabelsVisible(paneInnerWidth: number, mapWidth: number): boolean {
  return threadMapRoom(paneInnerWidth, mapWidth) >= THREAD_MAP_LABEL_MIN_PX;
}

export function threadMapLabelMaxWidth(paneInnerWidth: number, mapWidth: number): number {
  return Math.max(
    0,
    Math.min(
      THREAD_MAP_LABEL_MAX_PX,
      threadMapRoom(paneInnerWidth, mapWidth) - THREAD_MAP_LABEL_GAP_PX * 2,
    ),
  );
}

const X0 = 10;
const Y0 = 4;
const LINE = 2;
const JOINT = 6;

interface Placed {
  thread: ChatThread;
  path: string[];
  lane: number;
  forkDepth: number;
  fromLane: number;
  from: Placed | null;
}

function forkKey(placed: Placed): number {
  return placed.forkDepth * 2 + 1;
}

function baseTipKey(placed: Placed): number {
  return (placed.path.length - 1) * 2;
}

/** The thread map: only branch points and thread ends, top to bottom. Pure layout data. */
export function threadMap(
  chat: ChatFile,
  openThreadId: string,
  options: ThreadMapOptions = {},
): ThreadMap {
  const labels = options.labels === true;
  const byId = new Map(chat.messages.map((message) => [message.id, message]));
  function pathOf(head: string | null): string[] {
    const path: string[] = [];
    const seen = new Set<string>();
    let id = head;
    while (id !== null && !seen.has(id)) {
      seen.add(id);
      const message = byId.get(id);
      if (!message) break;
      path.push(message.id);
      id = message.parentId;
    }
    path.reverse();
    return path;
  }

  const main = chat.threads[0];
  if (!main) {
    return { lanes: [], rows: [], segments: [], rings: [], width: X0 + 10, height: Y0 + 6 };
  }
  const mainPlaced: Placed = {
    thread: main,
    path: pathOf(main.head),
    lane: 0,
    forkDepth: -1,
    fromLane: 0,
    from: null,
  };
  const placed: Placed[] = [mainPlaced];
  const rest = chat.threads.slice(1).filter((thread) => thread.helperOf === undefined);

  while (rest.length > 0) {
    let pick: Placed | null = null;
    for (const thread of rest) {
      const path = pathOf(thread.head);
      let forkDepth = -1;
      let from: Placed | null = null;
      for (const other of placed) {
        let shared = 0;
        while (shared < path.length && path[shared] === other.path[shared]) shared += 1;
        if (shared - 1 > forkDepth) {
          forkDepth = shared - 1;
          from = other;
        }
      }
      if (pick === null || forkDepth < pick.forkDepth) {
        pick = { thread, path, lane: 0, forkDepth, fromLane: 0, from };
      }
    }
    if (pick === null) break;
    placed.push(pick);
    rest.splice(rest.indexOf(pick.thread), 1);
  }

  const tips = new Map<Placed, number>();
  for (const item of placed) {
    let key = baseTipKey(item);
    if (item.forkDepth >= 0) key = Math.max(key, forkKey(item) + 1);
    for (const child of placed) {
      if (child.from === item && child.forkDepth >= 0) {
        key = Math.max(key, forkKey(child) + 1);
      }
    }
    tips.set(item, key);
  }
  function tipKey(placedItem: Placed): number {
    return tips.get(placedItem) ?? baseTipKey(placedItem);
  }

  const assigned: Placed[] = [];
  for (const item of placed) {
    if (item === mainPlaced) {
      assigned.push(item);
      continue;
    }
    let lane = (item.from?.lane ?? item.fromLane) + 1;
    while (
      assigned.some((other) => {
        if (other.lane !== lane) return false;
        const endedAbove = tipKey(other) < forkKey(item);
        const startsBelow = forkKey(other) > tipKey(item);
        return !(endedAbove || startsBelow);
      })
    ) {
      lane += 1;
    }
    item.lane = lane;
    item.fromLane = item.from?.lane ?? item.fromLane;
    assigned.push(item);
  }

  function ringTipKey(item: Placed): number {
    return labels ? tipKey(item) + item.lane / 1000 : tipKey(item);
  }

  const keySet = new Set<number>();
  for (const item of placed) {
    if (item.forkDepth >= 0) keySet.add(forkKey(item));
    keySet.add(ringTipKey(item));
  }
  const rows = [...keySet].sort((left, right) => left - right);
  function rowY(key: number): number {
    let index = 0;
    while (index < rows.length && rows[index]! < key) index += 1;
    return Y0 + 6 + index * THREAD_MAP_ROW_PX;
  }

  const maxLane = Math.max(...placed.map((item) => item.lane));
  const width = X0 + (maxLane + 1) * THREAD_MAP_LANE_PX + 10;
  const height = Y0 + 6 + rows.length * THREAD_MAP_ROW_PX;
  const segments: ThreadMapSegment[] = [];

  function lineOf(item: Placed, endY: number, kind: ThreadMapSegmentKind): void {
    const x = X0 + item.lane * THREAD_MAP_LANE_PX + 4;
    if (item.forkDepth < 0) {
      segments.push({ x, y: Y0, w: LINE, h: endY - Y0, kind });
      return;
    }
    const fromX = X0 + item.fromLane * THREAD_MAP_LANE_PX + 4;
    const forkY = rowY(forkKey(item));
    const diagX = x - THREAD_MAP_DIAG_PX;
    const nextY = forkY + THREAD_MAP_DIAG_PX;
    segments.push({ x: fromX + LINE, y: forkY, w: diagX - fromX, h: LINE, kind });
    for (let step = 1; step <= THREAD_MAP_DIAG_PX / 2; step += 1) {
      segments.push({
        x: diagX + step * 2,
        y: forkY + step * 2,
        w: 2,
        h: 2,
        kind,
      });
    }
    if (endY > nextY) {
      segments.push({ x, y: nextY, w: LINE, h: endY - nextY, kind });
    }
  }

  for (const item of placed) {
    lineOf(item, rowY(ringTipKey(item)), item.forkDepth < 0 ? "main" : "line");
  }

  const open = placed.find((item) => item.thread.id === openThreadId);
  let child: Placed | null = null;
  for (let item = open ?? null; item !== null; child = item, item = item.from) {
    lineOf(item, child ? rowY(forkKey(child)) : rowY(ringTipKey(item)), "on");
  }

  const joints = new Set<string>();
  for (const item of placed) {
    if (item.forkDepth < 0) continue;
    const x = X0 + item.fromLane * THREAD_MAP_LANE_PX + 2;
    const y = rowY(forkKey(item)) - 2;
    const key = `${x},${y}`;
    if (joints.has(key)) continue;
    joints.add(key);
    segments.push({ x, y, w: JOINT, h: JOINT, kind: "joint" });
  }

  return {
    lanes: placed.map((item) => ({
      threadId: item.thread.id,
      lane: item.lane,
      forkKey: item.forkDepth < 0 ? -1 : forkKey(item),
      tipKey: ringTipKey(item),
      fromThreadId: item.from?.thread.id ?? null,
      forkMessageId: item.forkDepth >= 0 ? (item.path[item.forkDepth] ?? null) : null,
    })),
    rows,
    segments,
    rings: placed.map((item) => ({
      threadId: item.thread.id,
      x: X0 + item.lane * THREAD_MAP_LANE_PX + 4,
      y: rowY(ringTipKey(item)),
      open: item.thread.id === openThreadId,
    })),
    width,
    height,
  };
}
