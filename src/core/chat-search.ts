import { titleFromFileName, threadPath } from "./chat-file";
import type { ChatFile } from "./chat-file";
import { baseName } from "./paths";
import {
  CHAT_SEARCH_MAX_CHATS,
  CHAT_SEARCH_SNIPPET_CONTEXT,
  CHAT_SEARCH_SNIPPET_LEAD,
} from "./config";

export interface FoldMap {
  folded: string;
  starts: number[];
  ends: number[];
}

export interface PlainMap {
  text: string;
  starts: number[];
  ends: number[];
}

export interface TextRange {
  start: number;
  end: number;
}

/** Case and accent folding with a map from every folded code unit back to the original. */
export function foldWithMap(text: string): FoldMap {
  let folded = "";
  const starts: number[] = [];
  const ends: number[] = [];
  let pendingSpace: { start: number; end: number } | null = null;
  for (let index = 0; index < text.length; ) {
    const codePoint = text.codePointAt(index);
    if (codePoint === undefined) break;
    const char = String.fromCodePoint(codePoint);
    const next = index + char.length;
    if (/\s/u.test(char)) {
      if (pendingSpace === null) pendingSpace = { start: index, end: next };
      else pendingSpace.end = next;
      index = next;
      continue;
    }
    if (pendingSpace !== null) {
      folded += " ";
      starts.push(pendingSpace.start);
      ends.push(pendingSpace.end);
      pendingSpace = null;
    }
    const normalized = char
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toLowerCase();
    if (normalized.length === 0) {
      let at = ends.length - 1;
      while (at >= 0 && ends[at] === index) {
        ends[at] = next;
        at -= 1;
      }
    }
    for (let offset = 0; offset < normalized.length; offset += 1) {
      folded += normalized[offset]!;
      starts.push(index);
      ends.push(next);
    }
    index = next;
  }
  return { folded, starts, ends };
}

export function foldText(text: string): string {
  return foldWithMap(text).folded;
}

class MappedBuilder {
  text = "";
  starts: number[] = [];
  ends: number[] = [];

  push(value: string, start: number, end: number): void {
    for (let offset = 0; offset < value.length; offset += 1) {
      this.text += value[offset]!;
      this.starts.push(start);
      this.ends.push(end);
    }
  }

  raw(markdown: string, from: number, to: number): void {
    for (let index = from; index < to; index += 1) {
      this.text += markdown[index]!;
      this.starts.push(index);
      this.ends.push(index + 1);
    }
  }
}

function normalizeWhitespace(builder: MappedBuilder): PlainMap {
  let text = "";
  const starts: number[] = [];
  const ends: number[] = [];
  let pendingSpace: { start: number; end: number } | null = null;
  for (let index = 0; index < builder.text.length; index += 1) {
    const char = builder.text[index]!;
    if (/\s/.test(char)) {
      if (pendingSpace === null) {
        pendingSpace = { start: builder.starts[index]!, end: builder.ends[index]! };
      } else {
        pendingSpace.end = builder.ends[index]!;
      }
      continue;
    }
    if (pendingSpace !== null) {
      if (text.length > 0) {
        text += " ";
        starts.push(pendingSpace.start);
        ends.push(pendingSpace.end);
      }
      pendingSpace = null;
    }
    text += char;
    starts.push(builder.starts[index]!);
    ends.push(builder.ends[index]!);
  }
  return { text, starts, ends };
}

interface LinkParts {
  labelStart: number;
  labelEnd: number;
  labelClose: number;
  urlEnd: number;
}

function parseLink(markdown: string, open: number, end: number): LinkParts | null {
  let depth = 0;
  let close = -1;
  for (let index = open; index < end; index += 1) {
    const char = markdown[index];
    if (char === "\\") {
      index += 1;
      continue;
    }
    if (char === "[") depth += 1;
    else if (char === "]") {
      depth -= 1;
      if (depth === 0) {
        close = index;
        break;
      }
    }
  }
  if (close === -1 || markdown[close + 1] !== "(") return null;
  let parens = 1;
  let urlEnd = -1;
  for (let index = close + 2; index < end; index += 1) {
    const char = markdown[index];
    if (char === "\\") {
      index += 1;
      continue;
    }
    if (char === "(") parens += 1;
    else if (char === ")") {
      parens -= 1;
      if (parens === 0) {
        urlEnd = index + 1;
        break;
      }
    }
  }
  if (urlEnd === -1) return null;
  return { labelStart: open + 1, labelEnd: close, labelClose: close, urlEnd };
}

function emitInline(
  markdown: string,
  start: number,
  end: number,
  out: MappedBuilder,
): void {
  let index = start;
  while (index < end) {
    const char = markdown[index]!;
    if (char === "\\" && index + 1 < end && /[!-/:-@[-`{-~]/.test(markdown[index + 1]!)) {
      out.push(markdown[index + 1]!, index + 1, index + 2);
      index += 2;
      continue;
    }
    if (char === "`") {
      let run = 1;
      while (markdown[index + run] === "`") run += 1;
      let close = -1;
      for (let search = index + run; search < end; ) {
        if (markdown[search] === "`") {
          let closeRun = 1;
          while (markdown[search + closeRun] === "`") closeRun += 1;
          if (closeRun === run) {
            close = search;
            break;
          }
          search += closeRun;
        } else {
          search += 1;
        }
      }
      if (close !== -1) {
        out.raw(markdown, index + run, close);
        index = close + run;
        continue;
      }
      out.push("`".repeat(run), index, index + run);
      index += run;
      continue;
    }
    if (char === "!" && markdown[index + 1] === "[") {
      const link = parseLink(markdown, index + 1, end);
      if (link !== null) {
        out.push("[image: ", index, index + 2);
        emitInline(markdown, link.labelStart, link.labelEnd, out);
        out.push("]", link.labelClose, link.labelClose + 1);
        index = link.urlEnd;
        continue;
      }
    }
    if (char === "[") {
      const link = parseLink(markdown, index, end);
      if (link !== null) {
        emitInline(markdown, link.labelStart, link.labelEnd, out);
        index = link.urlEnd;
        continue;
      }
    }
    if (char === "<") {
      const tag = /^<[^>]*>/.exec(markdown.slice(index, end));
      if (tag !== null) {
        const inner = tag[0].slice(1, -1);
        if (/^(?:https?:\/\/|mailto:|\/\/)/.test(inner)) {
          out.raw(markdown, index + 1, index + tag[0].length - 1);
        } else if (/^\/?[A-Za-z][\w-]*(?:\s[^>]*)?\/?$/.test(inner)) {
          // Raw HTML is skipped by the Markdown renderer.
        } else {
          out.raw(markdown, index, index + tag[0].length);
        }
        index += tag[0].length;
        continue;
      }
    }
    if (char === "*") {
      // With a space on both sides it can't be formatting. A star that opens the line is a bullet.
      if (
        markdown[index - 1] === " " &&
        index + 1 < end &&
        markdown[index + 1] === " " &&
        markdown.slice(start, index).trim().length > 0
      ) {
        out.push("*", index, index + 1);
      }
      index += 1;
      continue;
    }
    if (char === "_") {
      const previous = index > 0 ? markdown[index - 1] : undefined;
      const next = index + 1 < markdown.length ? markdown[index + 1] : undefined;
      if (
        previous !== undefined &&
        next !== undefined &&
        /[A-Za-z0-9]/.test(previous) &&
        /[A-Za-z0-9]/.test(next)
      ) {
        out.push("_", index, index + 1);
      }
      index += 1;
      continue;
    }
    if (char === "~") {
      let run = 1;
      while (markdown[index + run] === "~") run += 1;
      if (run >= 2) {
        index += run;
        continue;
      }
    }
    if (char === "|" && /^\s*\|.*\|\s*$/.test(markdown.slice(start, end))) {
      index += 1;
      continue;
    }
    out.push(char, index, index + 1);
    index += 1;
  }
}

/** The visible text of Markdown, with a map back to the original source offsets. */
export function plainTextWithMap(markdown: string): PlainMap {
  const out = new MappedBuilder();
  const length = markdown.length;
  let index = 0;
  let fence: { char: string; length: number } | null = null;
  while (index < length) {
    const lineEndIndex = markdown.indexOf("\n", index);
    const lineEnd = lineEndIndex === -1 ? length : lineEndIndex;
    const line = markdown.slice(index, lineEnd);
    const fenceMatch = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (fence !== null) {
      if (
        fenceMatch !== null &&
        fenceMatch[1]![0] === fence.char &&
        fenceMatch[1]!.length >= fence.length
      ) {
        fence = null;
      } else {
        out.raw(markdown, index, lineEnd);
      }
      if (lineEndIndex !== -1) {
        out.push(" ", lineEnd, lineEnd + 1);
        index = lineEnd + 1;
      } else {
        index = length;
      }
      continue;
    }
    if (fenceMatch !== null) {
      fence = { char: fenceMatch[1]![0]!, length: fenceMatch[1]!.length };
      if (lineEndIndex !== -1) {
        out.push(" ", lineEnd, lineEnd + 1);
        index = lineEnd + 1;
      } else {
        index = length;
      }
      continue;
    }

    let start = index;
    while (true) {
      const quote = /^[ \t]{0,3}>\s?/.exec(markdown.slice(start, lineEnd));
      if (quote === null) break;
      start += quote[0].length;
    }
    const lineText = markdown.slice(start, lineEnd);
    if (/^[ \t]{0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/.test(lineText)) {
      if (lineEndIndex !== -1) {
        out.push(" ", lineEnd, lineEnd + 1);
        index = lineEnd + 1;
      } else {
        index = length;
      }
      continue;
    }
    if (
      /^[ \t]*\|?[ \t]*:?-{1,}:?[ \t]*(?:\|[ \t]*:?-{1,}:?[ \t]*)+\|?[ \t]*$/.test(
        lineText,
      )
    ) {
      if (lineEndIndex !== -1) {
        out.push(" ", lineEnd, lineEnd + 1);
        index = lineEnd + 1;
      } else {
        index = length;
      }
      continue;
    }
    const heading = /^[ \t]{0,3}#{1,6}(?:[ \t]+|$)/.exec(lineText);
    if (heading !== null) {
      start += heading[0].length;
    } else {
      const list = /^[ \t]{0,3}(?:[-+*]|\d+[.)])[ \t]+/.exec(lineText);
      if (list !== null) start += list[0].length;
    }
    emitInline(markdown, start, lineEnd, out);
    if (lineEndIndex !== -1) {
      out.push(" ", lineEnd, lineEnd + 1);
      index = lineEnd + 1;
    } else {
      index = length;
    }
  }
  return normalizeWhitespace(out);
}

export function plainText(markdown: string): string {
  return plainTextWithMap(markdown).text;
}

function queryParts(query: string): { phrase: string; words: string[] } {
  const phrase = foldText(query).trim();
  if (phrase.length === 0) return { phrase: "", words: [] };
  return {
    phrase,
    words: [...new Set(phrase.split(" ").filter((word) => word.length > 0))],
  };
}

function occurrences(folded: string, needle: string): Array<[number, number]> {
  const found: Array<[number, number]> = [];
  if (needle.length === 0) return found;
  for (let at = folded.indexOf(needle); at >= 0; at = folded.indexOf(needle, at + needle.length)) {
    found.push([at, at + needle.length]);
  }
  return found;
}

/** Ranges in the original text: the whole phrase where it appears, else each word. */
export function findHighlightRanges(text: string, query: string): TextRange[] {
  const { phrase, words } = queryParts(query);
  if (phrase.length === 0) return [];
  const map = foldWithMap(text);
  let foldedRanges = occurrences(map.folded, phrase);
  if (foldedRanges.length === 0) {
    foldedRanges = words
      .flatMap((word) => occurrences(map.folded, word))
      .sort((left, right) => left[0] - right[0] || right[1] - left[1]);
    const kept: Array<[number, number]> = [];
    for (const range of foldedRanges) {
      const previous = kept[kept.length - 1];
      if (previous === undefined || range[0] >= previous[1]) kept.push(range);
    }
    foldedRanges = kept;
  }
  return foldedRanges
    .map(([start, end]) => {
      const originalStart = map.starts[start];
      const originalEnd = map.ends[end - 1];
      return originalStart === undefined || originalEnd === undefined
        ? null
        : { start: originalStart, end: originalEnd };
    })
    .filter((range): range is TextRange => range !== null);
}

export function searchSnippet(
  text: string,
  query: string,
  cut = false,
): { text: string; ranges: TextRange[] } {
  const ranges = findHighlightRanges(text, query);
  if (!cut || ranges.length === 0 || ranges[0]!.start <= CHAT_SEARCH_SNIPPET_LEAD) {
    return { text, ranges };
  }
  const space = text.lastIndexOf(" ", ranges[0]!.start - CHAT_SEARCH_SNIPPET_CONTEXT);
  const from = space + 1;
  if (from <= 0) return { text, ranges };
  const prefix = "…";
  const shown = prefix + text.slice(from);
  const shifted = ranges
    .filter((range) => range.end > from)
    .map((range) => ({
      start: Math.max(range.start, from) - from + prefix.length,
      end: range.end - from + prefix.length,
    }));
  return { text: shown, ranges: shifted };
}

export interface SearchMessage {
  id: string;
  role: "user" | "assistant";
  /** The visible, Markdown-stripped text. */
  text: string;
  folded: string;
  threadId: string;
  /** Only on messages outside the main thread. */
  threadName?: string;
  index: number;
}

export interface SearchChat {
  path: string;
  id: string;
  title: string;
  folder: string;
  updatedAt: number;
  mainThreadId: string;
  foldedTitle: string;
  messages: SearchMessage[];
}

export interface SearchChatMeta {
  path: string;
  folder: string;
  updatedAt: number;
}

export function titleOnlySearchChat(title: string, meta: SearchChatMeta): SearchChat {
  return {
    path: meta.path,
    id: meta.path,
    title,
    folder: meta.folder,
    updatedAt: meta.updatedAt,
    mainThreadId: "main",
    foldedTitle: foldText(title).trim(),
    messages: [],
  };
}

export function buildSearchChat(chat: ChatFile, meta: SearchChatMeta): SearchChat {
  const mainThreadId = chat.threads[0]?.id ?? "main";
  const owner = new Map<string, { id: string; name: string }>();
  for (const thread of chat.threads) {
    for (const message of threadPath(chat, thread.id)) {
      if (owner.has(message.id)) continue;
      owner.set(message.id, { id: thread.id, name: thread.name });
    }
  }
  const messages: SearchMessage[] = [];
  chat.messages.forEach((message, index) => {
    const assigned = owner.get(message.id);
    if (assigned === undefined) return;
    if (message.role !== "user" && message.role !== "assistant") return;
    const text = plainText(message.text);
    if (text.trim().length === 0) return;
    messages.push({
      id: message.id,
      role: message.role,
      text,
      folded: foldText(text),
      threadId: assigned.id,
      ...(assigned.id === mainThreadId ? {} : { threadName: assigned.name }),
      index,
    });
  });
  const title = titleFromFileName(baseName(meta.path));
  return {
    path: meta.path,
    id: chat.id,
    title,
    folder: meta.folder,
    updatedAt: meta.updatedAt,
    mainThreadId,
    foldedTitle: foldText(plainText(title)).trim(),
    messages,
  };
}

export interface SearchHit {
  messageId: string;
  role: "user" | "assistant";
  text: string;
  threadId: string;
  threadName?: string;
}

export interface SearchChatResult {
  path: string;
  id: string;
  title: string;
  folder: string;
  updatedAt: number;
  titleMatch: boolean;
  phraseMatch: boolean;
  hits: SearchHit[];
}

export interface ChatSearchResults {
  chats: SearchChatResult[];
  totalChats: number;
  totalMessages: number;
  limited: boolean;
  maxChats: number;
}

export function searchChats(
  chats: readonly SearchChat[],
  query: string,
  maxChats: number = CHAT_SEARCH_MAX_CHATS,
): ChatSearchResults {
  const { phrase, words } = queryParts(query);
  if (words.length === 0 || phrase.length === 0) {
    return { chats: [], totalChats: 0, totalMessages: 0, limited: false, maxChats };
  }
  const matched: Array<SearchChatResult & { order: number }> = [];
  chats.forEach((chat, order) => {
    const titleHasAll = words.every((word) => chat.foldedTitle.includes(word));
    const titleOrMessages = (word: string): boolean =>
      chat.foldedTitle.includes(word) ||
      chat.messages.some((message) => message.folded.includes(word));
    if (!words.every(titleOrMessages)) return;
    const counts = chat.messages.map((message) => ({
      message,
      count: words.filter((word) => message.folded.includes(word)).length,
      phrase: message.folded.includes(phrase),
    }));
    const phraseMatches = counts.filter((item) => item.phrase).map((item) => item.message);
    let best: SearchMessage[];
    if (phraseMatches.length > 0) {
      best = phraseMatches;
    } else {
      const top = counts.reduce((highest, item) => Math.max(highest, item.count), 0);
      best =
        top > 0
          ? counts.filter((item) => item.count === top).map((item) => item.message)
          : [];
    }
    best.sort((left, right) => left.index - right.index);
    const phraseMatch = chat.foldedTitle.includes(phrase) || phraseMatches.length > 0;
    matched.push({
      path: chat.path,
      id: chat.id,
      title: chat.title,
      folder: chat.folder,
      updatedAt: chat.updatedAt,
      titleMatch: titleHasAll,
      phraseMatch,
      hits: best.map((message) => ({
        messageId: message.id,
        role: message.role,
        text: message.text,
        threadId: message.threadId,
        ...(message.threadName === undefined ? {} : { threadName: message.threadName }),
      })),
      order,
    });
  });
  matched.sort(
    (left, right) =>
      Number(right.titleMatch) - Number(left.titleMatch) ||
      Number(right.phraseMatch) - Number(left.phraseMatch) ||
      right.updatedAt - left.updatedAt ||
      left.order - right.order,
  );
  const totalMessages = matched.reduce((total, item) => total + item.hits.length, 0);
  return {
    chats: matched.slice(0, maxChats).map(({ order: _order, ...item }) => item),
    totalChats: matched.length,
    totalMessages,
    limited: matched.length > maxChats,
    maxChats,
  };
}

export function resultCountText(messages: number, chats: number): string {
  if (chats === 0) return "";
  return `${messages} ${messages === 1 ? "message" : "messages"} in ${chats} ${
    chats === 1 ? "chat" : "chats"
  }`;
}

export function cloudSkippedText(count: number): string | null {
  if (count <= 0) return null;
  return count === 1
    ? "1 chat is in iCloud and wasn't searched"
    : `${count} chats are in iCloud and weren't searched`;
}

export function unreadableChatsText(count: number): string | null {
  if (count <= 0) return null;
  return count === 1 ? "1 chat couldn't be read" : `${count} chats couldn't be read`;
}
