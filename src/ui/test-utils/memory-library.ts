import { parentOf } from "../../core/paths";
import type { Entry, TrashItem } from "../../ipc/library";

export interface MemoryNode {
  kind: "folder" | "file";
  text: string;
  modified: number;
}

export interface MemoryReply {
  cents?: number;
  input?: number;
  output?: number;
  provider?: "demo" | "anthropic";
}

/** A valid chat file, with one user message and one assistant reply per entry. */
export function makeChatText(
  title: string,
  replies: MemoryReply[] = [{ cents: 0, input: 8, output: 45, provider: "demo" }],
  model: { provider: string; id: string } = { provider: "demo", id: "grapple-demo" },
  longText = false,
): string {
  const messages: Array<Record<string, unknown>> = [];
  const receipts: Record<string, unknown> = {};
  const filler = longText ? `\n${"Detail ".repeat(800)}` : "";
  replies.forEach((reply, index) => {
    const user = `m-${index * 2 + 1}`;
    const assistant = `m-${index * 2 + 2}`;
    messages.push({
      id: user,
      parentId: index === 0 ? null : `m-${index * 2}`,
      role: "user",
      text: `Question ${index + 1}${filler}`,
      createdAt: "2026-12-01T10:00:00.000Z",
    });
    messages.push({
      id: assistant,
      parentId: user,
      role: "assistant",
      text: `Reply ${index + 1}${filler}`,
      createdAt: "2026-12-01T10:00:01.000Z",
      receiptId: `r-${index + 1}`,
    });
    const provider = reply.provider ?? ((reply.cents ?? 0) > 0 ? "anthropic" : "demo");
    receipts[`r-${index + 1}`] = {
      id: `r-${index + 1}`,
      provider,
      model: provider === "demo" ? "grapple-demo" : "claude-haiku-5-5",
      startedAt: "2026-12-01T10:00:00.500Z",
      finishedAt: "2026-12-01T10:00:01.000Z",
      request: { url: provider === "demo" ? "demo://grapple/v1/messages" : "https://api.anthropic.com/v1/messages", headers: {}, body: "{}" },
      response: { stopReason: "end_turn" },
      usage: {
        inputTokens: reply.input ?? 8,
        ...(reply.output === undefined ? {} : { outputTokens: reply.output }),
      },
      cost: {
        actualCents: reply.cents ?? 0,
        priceFileDate: provider === "demo" ? "demo" : "2026-11-03",
      },
    };
  });
  const last = messages[messages.length - 1];
  return JSON.stringify({
    grapple: 1,
    id: `chat-${title}`,
    title,
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:01.000Z",
    model,
    head: last ? last.id : null,
    messages,
    receipts,
  });
}

export class MemoryLibrary {
  nodes = new Map<string, MemoryNode>([["", { kind: "folder", text: "", modified: 0 }]]);
  layoutText = "";
  desktopText = "";
  memoryText = "";
  memoryWrites: string[] = [];
  trashIndex = new Map<string, { originalPath: string; trashedAt: number }>();
  cloud = new Set<string>();
  writes: Array<{ path: string; contents: string }> = [];
  clock = 1000;
  trashCalls: string[] = [];
  renameCalls: Array<{ from: string; to: string }> = [];
  private trashCounter = 0;

  seedFolder(path: string, modified?: number): void {
    this.nodes.set(path, { kind: "folder", text: "", modified: modified ?? this.clock++ });
  }

  seedFile(path: string, text: string, modified?: number): void {
    this.nodes.set(path, { kind: "file", text, modified: modified ?? this.clock++ });
  }

  seedChat(
    path: string,
    title: string,
    replies?: MemoryReply[],
    modified?: number,
    model?: { provider: string; id: string },
    longText = false,
  ): void {
    this.seedFile(path, makeChatText(title, replies, model, longText), modified);
  }

  has(path: string): boolean {
    return this.nodes.has(path);
  }

  listEntries(dir: string): Entry[] {
    const node = this.nodes.get(dir);
    if (!node || node.kind !== "folder") throw { kind: "not_found", message: "No such folder." };
    const prefix = dir.length > 0 ? `${dir}/` : "";
    const out: Entry[] = [];
    for (const [path, item] of this.nodes) {
      if (path === "" || !path.startsWith(prefix)) continue;
      const rest = path.slice(prefix.length);
      if (rest.length === 0 || rest.includes("/")) continue;
      const kind =
        item.kind === "folder"
          ? "folder"
          : rest === "about.md"
            ? "about"
            : rest.endsWith(".grapple.json")
              ? "chat"
              : "other";
      out.push({
        name: rest,
        kind,
        modified: item.modified,
        ...(this.cloud.has(path) ? { cloud: true } : {}),
      });
    }
    return out.sort((left, right) => left.name.localeCompare(right.name));
  }

  read(path: string): string {
    const node = this.nodes.get(path);
    if (!node || node.kind !== "file") throw { kind: "internal", message: "No such file." };
    return node.text;
  }

  write(path: string, contents: string): void {
    const parent = this.nodes.get(parentOf(path));
    if (!parent || parent.kind !== "folder") {
      throw { kind: "not_found", message: "No such folder." };
    }
    this.writes.push({ path, contents });
    this.nodes.set(path, { kind: "file", text: contents, modified: 9000 });
  }

  createFolder(path: string): void {
    if (this.nodes.has(path)) throw { kind: "internal", message: "That name is already taken." };
    this.seedFolder(path);
  }

  rename(from: string, to: string): void {
    const node = this.nodes.get(from);
    if (!node) throw { kind: "internal", message: "No such item." };
    if (this.nodes.has(to)) throw { kind: "internal", message: "That name is already taken." };
    this.renameCalls.push({ from, to });
    this.nodes.delete(from);
    this.nodes.set(to, { ...node, modified: this.clock++ });
    for (const [path, item] of [...this.nodes]) {
      if (path.startsWith(`${from}/`)) {
        this.nodes.delete(path);
        this.nodes.set(`${to}${path.slice(from.length)}`, item);
      }
    }
  }

  trash(path: string): string {
    const node = this.nodes.get(path);
    if (!node) throw { kind: "internal", message: "No such item." };
    this.trashCalls.push(path);
    const name = `${path.split("/").pop() ?? path}.${++this.trashCounter}`;
    this.nodes.delete(path);
    this.nodes.set(`.trash/${name}`, node);
    for (const [key, item] of [...this.nodes]) {
      if (key.startsWith(`${path}/`)) {
        this.nodes.delete(key);
        this.nodes.set(`.trash/${name}/${key.slice(path.length + 1)}`, item);
      }
    }
    this.trashIndex.set(name, { originalPath: path, trashedAt: Date.parse("2026-12-01T10:00:00.000Z") });
    return name;
  }

  untrash(trashName: string, toPath: string): void {
    const node = this.nodes.get(`.trash/${trashName}`);
    if (!node) throw { kind: "internal", message: "No such trashed item." };
    if (this.nodes.has(toPath)) throw { kind: "internal", message: "That name is already taken." };
    this.nodes.delete(`.trash/${trashName}`);
    this.trashIndex.delete(trashName);
    this.nodes.set(toPath, node);
  }

  trashList(): TrashItem[] {
    const out: TrashItem[] = [];
    for (const [path, node] of this.nodes) {
      if (!path.startsWith(".trash/")) continue;
      const trashName = path.slice(".trash/".length);
      if (trashName === "index.json" || trashName.startsWith(".") || trashName.includes("/")) continue;
      const entry = this.trashIndex.get(trashName);
      const originalPath = entry?.originalPath ?? null;
      const name = originalPath ? (originalPath.split("/").pop() ?? originalPath) : trashName;
      const kind =
        node.kind === "folder"
          ? "folder"
          : name === "about.md"
            ? "about"
            : name.endsWith(".grapple.json")
              ? "chat"
              : "other";
      out.push({
        trashName,
        name,
        kind,
        originalPath,
        trashedAt: entry?.trashedAt ?? node.modified,
      });
    }
    return out;
  }

  restoreTrash(trashName: string): string {
    const item = this.trashList().find((candidate) => candidate.trashName === trashName);
    if (!item) throw { kind: "internal", message: "No such trashed item." };
    let folder = item.originalPath ? parentOf(item.originalPath) : "";
    let name = item.originalPath ? (item.originalPath.split("/").pop() ?? item.originalPath) : item.name;
    if (folder.length > 0 && !this.nodes.has(folder)) {
      folder = "";
      name = item.name;
    }
    const join = (next: string): string => (folder.length > 0 ? `${folder}/${next}` : next);
    let target = join(name);
    let index = 2;
    while (this.nodes.has(target)) {
      const dot = name.lastIndexOf(".");
      const stem = dot > 0 ? name.slice(0, dot) : name;
      const extension = dot > 0 ? name.slice(dot) : "";
      target = join(`${stem} ${index}${extension}`);
      index += 1;
    }
    const node = this.nodes.get(`.trash/${trashName}`);
    if (!node) throw { kind: "internal", message: "No such trashed item." };
    this.nodes.delete(`.trash/${trashName}`);
    this.trashIndex.delete(trashName);
    this.nodes.set(target, node);
    return target;
  }

  deleteTrash(trashName: string): void {
    this.nodes.delete(`.trash/${trashName}`);
    this.trashIndex.delete(trashName);
  }

  emptyTrash(): void {
    for (const path of [...this.nodes.keys()]) {
      if (path.startsWith(".trash/")) this.nodes.delete(path);
    }
    this.trashIndex.clear();
  }

  desktopRead(): string {
    return this.desktopText;
  }

  desktopWrite(contents: string): void {
    this.desktopText = contents;
  }

  memoryRead(): string {
    return this.memoryText;
  }

  memoryWrite(contents: string): void {
    this.memoryWrites.push(contents);
    this.memoryText = contents;
  }
}
