import { describe, expect, it } from "vitest";
import type { ChatFile, ChatMessage, ChatThread } from "./chat-file";
import { THREAD_MAP_DIAG_PX, THREAD_MAP_LANE_PX, THREAD_MAP_ROW_PX } from "./config";
import { threadMap } from "./thread-map";
import type { ThreadMap } from "./thread-map";

const MODEL = { provider: "demo", id: "grapple-demo" } as const;
const FIRST_ROW_Y = 10;
const X0 = 10;
const Y0 = 4;
const RING_W = 14;

function message(
  id: string,
  parentId: string | null,
  role: "user" | "assistant" = "assistant",
): ChatMessage {
  return { id, parentId, role, text: id, createdAt: "2026-12-01T10:00:00.000Z" };
}

function thread(id: string, name: string, head: string, forkedFrom: string | null): ChatThread {
  return {
    id,
    name,
    head,
    forkedFrom,
    model: MODEL,
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:01.000Z",
  };
}

function chatOf(
  id: string,
  threads: ChatThread[],
  messages: ChatMessage[],
): ChatFile {
  return {
    grapple: 2,
    id,
    title: id,
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:01.000Z",
    threads,
    messages,
    receipts: {},
  };
}

function oneThreadChat(): ChatFile {
  return chatOf(
    "one",
    [thread("main", "main", "m2", null)],
    [message("m1", null, "user"), message("m2", "m1")],
  );
}

function threeSiblingsChat(): ChatFile {
  const messages = [
    message("m1", null, "user"),
    message("m2", "m1"),
    message("m3", "m2", "user"),
    message("m4", "m3"),
  ];
  const threads = [thread("main", "main", "m4", null)];
  for (const index of [1, 2, 3]) {
    messages.push(
      message(`u${index}`, "m2", "user"),
      message(`a${index}`, `u${index}`),
    );
    threads.push(thread(`s${index}`, `s${index}`, `a${index}`, "m2"));
  }
  return chatOf("siblings", threads, messages);
}

function branchOffBranchChat(): ChatFile {
  return chatOf(
    "nested",
    [
      thread("main", "main", "m4", null),
      thread("a", "A", "sa2", "m2"),
      thread("b", "B", "sb2", "sa2"),
    ],
    [
      message("m1", null, "user"),
      message("m2", "m1"),
      message("m3", "m2", "user"),
      message("m4", "m3"),
      message("sa1", "m2", "user"),
      message("sa2", "sa1"),
      message("sb1", "sa2", "user"),
      message("sb2", "sb1"),
    ],
  );
}

function lastReplyBranchChat(): ChatFile {
  return chatOf(
    "last-reply",
    [
      thread("main", "main", "m2", null),
      thread("side", "Side", "s2", "m2"),
    ],
    [
      message("m1", null, "user"),
      message("m2", "m1"),
      message("s1", "m2", "user"),
      message("s2", "s1"),
    ],
  );
}

function prototypeChat(): ChatFile {
  const parents: Record<string, string | null> = {
    r1: null,
    r2: "r1",
    r3: "r2",
    r4: "r3",
    r5: "r4",
    r6: "r5",
    a2: "r1",
    a3: "a2",
    b2: "r1",
    c4: "r3",
    c5: "c4",
    d3: "a2",
  };
  const messages = Object.entries(parents).map(([id, parentId]) => message(id, parentId));
  return chatOf(
    "prototype",
    [
      thread("main", "Literature review outline", "r6", null),
      thread("a", "Two databases for naps", "a3", "r1"),
      thread("b", "Shorter outline, 2 sections", "b2", "r1"),
      thread("c", "Methods in plain words", "c5", "r3"),
      thread("d", "Only PubMed", "d3", "a2"),
    ],
    messages,
  );
}

function ringRect(ring: ThreadMap["rings"][number]) {
  return { x: ring.x - 6, y: ring.y - 6, w: RING_W, h: RING_W };
}

function overlaps(
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number },
): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

function rowY(map: ThreadMap, key: number): number {
  return FIRST_ROW_Y + map.rows.indexOf(key) * THREAD_MAP_ROW_PX;
}

function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function randomChat(seed: number): ChatFile {
  const random = seeded(seed);
  const pick = <T,>(items: T[]): T => items[Math.floor(random() * items.length)]!;
  const messages: ChatMessage[] = [];
  const threads: ChatThread[] = [];
  const mainLength = 2 * (1 + Math.floor(random() * 4));
  let parent: string | null = null;
  for (let index = 0; index < mainLength; index += 1) {
    const id = `m${index + 1}`;
    messages.push(message(id, parent, index % 2 === 0 ? "user" : "assistant"));
    parent = id;
  }
  threads.push(thread("main", "main", parent!, null));
  const sideCount = Math.floor(random() * 6);
  for (let side = 0; side < sideCount; side += 1) {
    const replies = messages.filter((item) => item.role === "assistant");
    const fork = pick(replies);
    let last = fork.id;
    const length = 1 + Math.floor(random() * 3);
    for (let step = 0; step < length; step += 1) {
      const userId = `s${side}u${step}`;
      const assistantId = `s${side}a${step}`;
      messages.push(message(userId, last, "user"));
      messages.push(message(assistantId, userId, "assistant"));
      last = assistantId;
    }
    threads.push(thread(`t${side}`, `t${side}`, last, fork.id));
  }
  return chatOf(`random-${seed}`, threads, messages);
}

function checkGeometry(map: ThreadMap): void {
  for (let left = 0; left < map.rings.length; left += 1) {
    for (let right = left + 1; right < map.rings.length; right += 1) {
      expect(
        overlaps(ringRect(map.rings[left]!), ringRect(map.rings[right]!)),
        `rings overlap in ${map.rings[left]!.threadId} and ${map.rings[right]!.threadId}`,
      ).toBe(false);
    }
  }
  for (const segment of map.segments) {
    for (const ring of map.rings) {
      if (!overlaps(segment, ringRect(ring))) continue;
      // A thread's own vertical lane meets its ring; no other segment crosses it.
      const ownLine = segment.w === 2 && segment.x === ring.x;
      expect(
        ownLine,
        `${segment.kind} segment ${JSON.stringify(segment)} crosses ring ${ring.threadId}`,
      ).toBe(true);
    }
  }
}

function checkRule71(map: ThreadMap): void {
  for (const lane of map.lanes) {
    if (lane.forkKey < 0) continue;
    const ring = map.rings.find((item) => item.threadId === lane.threadId);
    expect(ring).toBeTruthy();
    expect(
      ring!.y,
      `ring ${lane.threadId} is not below its branch point`,
    ).toBeGreaterThan(rowY(map, lane.forkKey));
  }
  const branchRows = new Set(
    map.rows.filter((key) => key % 2 === 1).map((key) => rowY(map, key)),
  );
  for (const segment of map.segments) {
    if (segment.kind === "joint") {
      expect(branchRows.has(segment.y + 2)).toBe(true);
      expect((segment.x - (X0 + 2)) % THREAD_MAP_LANE_PX).toBe(0);
      continue;
    }
    if (segment.h === 2 && segment.w > 2) {
      expect(
        branchRows.has(segment.y),
        `horizontal segment ${JSON.stringify(segment)} is not on a branch row`,
      ).toBe(true);
    }
  }
  for (const lane of map.lanes) {
    const ring = map.rings.find((item) => item.threadId === lane.threadId);
    expect(ring).toBeTruthy();
    const laneX = X0 + lane.lane * THREAD_MAP_LANE_PX + 4;
    const startY = lane.forkKey < 0 ? Y0 : rowY(map, lane.forkKey);
    const nextStartY = Math.min(
      Infinity,
      ...map.lanes
        .filter((other) => other !== lane && other.lane === lane.lane)
        .map((other) => (other.forkKey < 0 ? Y0 : rowY(map, other.forkKey)))
        .filter((y) => y > startY),
    );
    const onLane = map.segments.filter(
      (segment) =>
        segment.x <= laneX &&
        laneX < segment.x + segment.w &&
        segment.y >= startY &&
        segment.y < nextStartY,
    );
    expect(onLane.length).toBeGreaterThan(0);
    expect(
      Math.max(...onLane.map((segment) => segment.y + segment.h)),
      `ring ${lane.threadId} is not the lowest point on its lane`,
    ).toBe(ring!.y);
  }
}

describe("stage 31 Part A: thread map layout", () => {
  it("uses the locked map sizes from config", () => {
    expect(THREAD_MAP_ROW_PX).toBe(34);
    expect(THREAD_MAP_LANE_PX).toBe(26);
    expect(THREAD_MAP_DIAG_PX).toBe(16);
  });

  it("draws one thread as a single vertical line and a ring", () => {
    expect(threadMap(oneThreadChat(), "main")).toEqual({
      lanes: [
        {
          threadId: "main",
          lane: 0,
          forkKey: -1,
          tipKey: 2,
          fromThreadId: null,
          forkMessageId: null,
        },
      ],
      rows: [2],
      segments: [
        { x: 14, y: 4, w: 2, h: 6, kind: "main" },
        { x: 14, y: 4, w: 2, h: 6, kind: "on" },
      ],
      rings: [{ threadId: "main", x: 14, y: 10, open: true }],
      width: 46,
      height: 44,
    });
  });

  it("lays out three siblings off one reply in lanes 1, 2 and 3", () => {
    const map = threadMap(threeSiblingsChat(), "s2");
    expect(map.lanes).toEqual([
      { threadId: "main", lane: 0, forkKey: -1, tipKey: 6, fromThreadId: null, forkMessageId: null },
      { threadId: "s1", lane: 1, forkKey: 3, tipKey: 6, fromThreadId: "main", forkMessageId: "m2" },
      { threadId: "s2", lane: 2, forkKey: 3, tipKey: 6, fromThreadId: "main", forkMessageId: "m2" },
      { threadId: "s3", lane: 3, forkKey: 3, tipKey: 6, fromThreadId: "main", forkMessageId: "m2" },
    ]);
    expect(map.rows).toEqual([3, 6]);
    expect(map.rings).toEqual([
      { threadId: "main", x: 14, y: 44, open: false },
      { threadId: "s1", x: 40, y: 44, open: false },
      { threadId: "s2", x: 66, y: 44, open: true },
      { threadId: "s3", x: 92, y: 44, open: false },
    ]);
    expect(map.width).toBe(124);
    expect(map.height).toBe(78);
    expect(map.segments.filter((segment) => segment.kind === "joint")).toEqual([
      { x: 12, y: 8, w: 6, h: 6, kind: "joint" },
    ]);
    expect(map.segments.filter((segment) => segment.kind === "on")).toEqual([
      { x: 16, y: 10, w: 36, h: 2, kind: "on" },
      { x: 52, y: 12, w: 2, h: 2, kind: "on" },
      { x: 54, y: 14, w: 2, h: 2, kind: "on" },
      { x: 56, y: 16, w: 2, h: 2, kind: "on" },
      { x: 58, y: 18, w: 2, h: 2, kind: "on" },
      { x: 60, y: 20, w: 2, h: 2, kind: "on" },
      { x: 62, y: 22, w: 2, h: 2, kind: "on" },
      { x: 64, y: 24, w: 2, h: 2, kind: "on" },
      { x: 66, y: 26, w: 2, h: 2, kind: "on" },
      { x: 66, y: 26, w: 2, h: 18, kind: "on" },
      { x: 14, y: 4, w: 2, h: 6, kind: "on" },
    ]);
    expect(map.segments.filter((segment) => segment.kind === "line")).toHaveLength(30);
    expect(map.segments.find((segment) => segment.kind === "main")).toEqual({
      x: 14,
      y: 4,
      w: 2,
      h: 40,
      kind: "main",
    });
  });

  it("places a branch off a branch in lane 2 and lights its path to the top", () => {
    const map = threadMap(branchOffBranchChat(), "b");
    expect(map.lanes).toEqual([
      { threadId: "main", lane: 0, forkKey: -1, tipKey: 6, fromThreadId: null, forkMessageId: null },
      { threadId: "a", lane: 1, forkKey: 3, tipKey: 8, fromThreadId: "main", forkMessageId: "m2" },
      { threadId: "b", lane: 2, forkKey: 7, tipKey: 10, fromThreadId: "a", forkMessageId: "sa2" },
    ]);
    expect(map.rows).toEqual([3, 6, 7, 8, 10]);
    expect(map.rings).toEqual([
      { threadId: "main", x: 14, y: 44, open: false },
      { threadId: "a", x: 40, y: 112, open: false },
      { threadId: "b", x: 66, y: 146, open: true },
    ]);
    expect(map.width).toBe(98);
    expect(map.height).toBe(180);
    expect(map.segments.filter((segment) => segment.kind === "joint")).toEqual([
      { x: 12, y: 8, w: 6, h: 6, kind: "joint" },
      { x: 38, y: 76, w: 6, h: 6, kind: "joint" },
    ]);
    expect(map.segments.filter((segment) => segment.kind === "on")).toEqual([
      { x: 42, y: 78, w: 10, h: 2, kind: "on" },
      { x: 52, y: 80, w: 2, h: 2, kind: "on" },
      { x: 54, y: 82, w: 2, h: 2, kind: "on" },
      { x: 56, y: 84, w: 2, h: 2, kind: "on" },
      { x: 58, y: 86, w: 2, h: 2, kind: "on" },
      { x: 60, y: 88, w: 2, h: 2, kind: "on" },
      { x: 62, y: 90, w: 2, h: 2, kind: "on" },
      { x: 64, y: 92, w: 2, h: 2, kind: "on" },
      { x: 66, y: 94, w: 2, h: 2, kind: "on" },
      { x: 66, y: 94, w: 2, h: 52, kind: "on" },
      { x: 16, y: 10, w: 10, h: 2, kind: "on" },
      { x: 26, y: 12, w: 2, h: 2, kind: "on" },
      { x: 28, y: 14, w: 2, h: 2, kind: "on" },
      { x: 30, y: 16, w: 2, h: 2, kind: "on" },
      { x: 32, y: 18, w: 2, h: 2, kind: "on" },
      { x: 34, y: 20, w: 2, h: 2, kind: "on" },
      { x: 36, y: 22, w: 2, h: 2, kind: "on" },
      { x: 38, y: 24, w: 2, h: 2, kind: "on" },
      { x: 40, y: 26, w: 2, h: 2, kind: "on" },
      { x: 40, y: 26, w: 2, h: 52, kind: "on" },
      { x: 14, y: 4, w: 2, h: 6, kind: "on" },
    ]);
  });

  it("puts main's ring below a branch off its last reply and stops main's segments there", () => {
    const map = threadMap(lastReplyBranchChat(), "side");
    const mainLane = map.lanes.find((lane) => lane.threadId === "main")!;
    const sideLane = map.lanes.find((lane) => lane.threadId === "side")!;
    const mainRing = map.rings.find((ring) => ring.threadId === "main")!;
    const branchY = rowY(map, sideLane.forkKey);
    expect(mainLane.tipKey).toBe(sideLane.forkKey + 1);
    expect(mainRing.y).toBeGreaterThan(branchY);
    const mainX = X0 + mainLane.lane * THREAD_MAP_LANE_PX + 4;
    const pastMainRing = map.segments.filter(
      (segment) =>
        (segment.kind === "main" || segment.kind === "on") &&
        segment.x <= mainX &&
        mainX < segment.x + segment.w &&
        segment.y + segment.h > mainRing.y,
    );
    expect(pastMainRing).toEqual([]);
  });

  it("matches the prototype's five-thread chat ring coordinates", () => {
    const map = threadMap(prototypeChat(), "a");
    expect(map.lanes).toEqual([
      { threadId: "main", lane: 0, forkKey: -1, tipKey: 10, fromThreadId: null, forkMessageId: null },
      { threadId: "a", lane: 1, forkKey: 1, tipKey: 4, fromThreadId: "main", forkMessageId: "r1" },
      { threadId: "b", lane: 2, forkKey: 1, tipKey: 2, fromThreadId: "main", forkMessageId: "r1" },
      { threadId: "d", lane: 2, forkKey: 3, tipKey: 4, fromThreadId: "a", forkMessageId: "a2" },
      { threadId: "c", lane: 1, forkKey: 5, tipKey: 8, fromThreadId: "main", forkMessageId: "r3" },
    ]);
    expect(map.rows).toEqual([1, 2, 3, 4, 5, 8, 10]);
    expect(map.rings).toEqual([
      { threadId: "main", x: 14, y: 214, open: false },
      { threadId: "a", x: 40, y: 112, open: true },
      { threadId: "b", x: 66, y: 44, open: false },
      { threadId: "d", x: 66, y: 112, open: false },
      { threadId: "c", x: 40, y: 180, open: false },
    ]);
    expect(map.width).toBe(98);
    expect(map.height).toBe(248);
    expect(map.segments.filter((segment) => segment.kind === "joint")).toEqual([
      { x: 12, y: 8, w: 6, h: 6, kind: "joint" },
      { x: 38, y: 76, w: 6, h: 6, kind: "joint" },
      { x: 12, y: 144, w: 6, h: 6, kind: "joint" },
    ]);
    const aVertical = map.segments.find(
      (segment) =>
        segment.kind === "on" && segment.x === 40 && segment.y === 26 && segment.h === 86,
    );
    expect(aVertical).toBeTruthy();
    const mainOn = map.segments.find(
      (segment) => segment.kind === "on" && segment.x === 14 && segment.y === 4,
    );
    expect(mainOn).toEqual({ x: 14, y: 4, w: 2, h: 6, kind: "on" });
  });

  it("never overlaps rings or crosses another ring, on the goldens and 200 seeded trees", () => {
    const goldens: Array<[ChatFile, string]> = [
      [oneThreadChat(), "main"],
      [threeSiblingsChat(), "s2"],
      [branchOffBranchChat(), "b"],
      [lastReplyBranchChat(), "side"],
      [prototypeChat(), "a"],
    ];
    for (const [chat, open] of goldens) {
      const map = threadMap(chat, open);
      checkGeometry(map);
      checkRule71(map);
    }
    for (let seed = 1; seed <= 200; seed += 1) {
      const chat = randomChat(seed);
      const open = chat.threads[Math.floor(seeded(seed * 97)() * chat.threads.length)]!.id;
      const map = threadMap(chat, open);
      checkGeometry(map);
      checkRule71(map);
    }
  });

  it("keeps every ring at or above its own end row and every lane aligned", () => {
    for (let seed = 1; seed <= 200; seed += 1) {
      const chat = randomChat(seed);
      const map = threadMap(chat, chat.threads[0]!.id);
      for (let index = 0; index < map.rings.length; index += 1) {
        const ring = map.rings[index]!;
        const lane = map.lanes.find((item) => item.threadId === ring.threadId)!;
        expect(ring.x).toBe(X0 + lane.lane * THREAD_MAP_LANE_PX + 4);
        expect(ring.y).toBe(rowY(map, lane.tipKey));
        expect(ring.y).toBeGreaterThanOrEqual(Y0);
        for (const segment of map.segments) {
          if (segment.w === 2 && segment.h > 2) {
            expect((segment.x - (X0 + 4)) % THREAD_MAP_LANE_PX).toBe(0);
          }
        }
      }
    }
  });

  it("labels mode gives rings at the same depth one row each, in lane order", () => {
    const map = threadMap(threeSiblingsChat(), "s2", { labels: true });
    expect(map.lanes.map((lane) => lane.tipKey)).toEqual([6, 6.001, 6.002, 6.003]);
    expect(map.rows).toEqual([3, 6, 6.001, 6.002, 6.003]);
    expect(map.rings).toEqual([
      { threadId: "main", x: 14, y: 44, open: false },
      { threadId: "s1", x: 40, y: 78, open: false },
      { threadId: "s2", x: 66, y: 112, open: true },
      { threadId: "s3", x: 92, y: 146, open: false },
    ]);
    expect(map.width).toBe(124);
    expect(map.height).toBe(180);
  });

  it("labels mode keeps the one-thread golden unchanged", () => {
    const plain = threadMap(oneThreadChat(), "main");
    expect(threadMap(oneThreadChat(), "main", { labels: true })).toEqual(plain);
  });

  it("labels mode never shares a ring row and keeps rule 71 on 200 random trees", () => {
    for (let seed = 1; seed <= 200; seed += 1) {
      const chat = randomChat(seed);
      const open = chat.threads[Math.floor(seeded(seed * 97)() * chat.threads.length)]!.id;
      const map = threadMap(chat, open, { labels: true });
      const ys = map.rings.map((ring) => ring.y);
      expect(new Set(ys).size, `seed ${seed} shares a ring row`).toBe(ys.length);
      for (let left = 0; left < map.rings.length; left += 1) {
        for (let right = left + 1; right < map.rings.length; right += 1) {
          const a = map.rings[left]!;
          const b = map.rings[right]!;
          const aLane = map.lanes.find((lane) => lane.threadId === a.threadId)!.lane;
          const bLane = map.lanes.find((lane) => lane.threadId === b.threadId)!.lane;
          if (a.y === b.y) {
            expect(aLane, "shared ring rows must be ordered by lane").toBeLessThan(bLane);
          }
        }
      }
      checkGeometry(map);
      checkRule71(map);
    }
  });
});
