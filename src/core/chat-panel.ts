import { base64ToBytes, imageRefOf } from "./images";
import { storedFileRef } from "./attachments";
import { DEMO_MODEL } from "./config";
import { costFor, formatCents } from "./cost";
import { costTotalTitle, costTotals } from "./library-view";
import { prefixReasonsForReceipt } from "./prefix";
import { deniedResult } from "./tools/execute";
import { ABOUT_FILE, pathToMessage, threadPath } from "./chat-file";
import type { ChatFile, ChatMessage } from "./chat-file";
import type {
  FileRef,
  ImageRef,
  LoadedImage,
  Message,
  ModelRef,
  Receipt,
  ToolCall,
  ToolRound,
  ToolRoundView,
} from "./types";

export function costText(receipt: Receipt, namingReceipt?: Receipt): string | null {
  let cents = 0;
  for (const item of namingReceipt === undefined ? [receipt] : [receipt, namingReceipt]) {
    const cost = costFor(item);
    if (cost.kind === "unknown") return null;
    if (cost.kind === "known") cents += cost.cents;
  }
  return formatCents(cents);
}

export function copyHelper(
  helper: ToolCall["helper"],
): ToolCall["helper"] {
  if (helper === undefined) return undefined;
  return {
    ...helper,
    model: { ...helper.model },
    route: { ...helper.route },
  };
}

export function copyRounds(rounds: ToolRound[]): ToolRound[] {
  return rounds.map((round) => ({
    text: round.text,
    calls: round.calls.map((call) => {
      const helper = copyHelper(call.helper);
      return {
        ...call,
        input: { ...call.input },
        result: {
          ...call.result,
          ...(call.result.images === undefined
            ? {}
            : { images: call.result.images.map((image) => ({ ...image })) }),
        },
        ...(helper === undefined ? {} : { helper }),
      };
    }),
  }));
}

export function toMessage(message: ChatMessage): Message {
  return {
    id: message.id,
    role: message.role,
    text: message.text,
    createdAt: message.createdAt,
    ...(message.receiptId === undefined ? {} : { receiptId: message.receiptId }),
    ...(message.images === undefined || message.images.length === 0
      ? {}
      : { images: message.images.map(imageRefOf) }),
    ...(message.files === undefined || message.files.length === 0
      ? {}
      : { files: message.files.map(storedFileRef) }),
    ...(message.rounds === undefined || message.rounds.length === 0
      ? {}
      : { rounds: copyRounds(message.rounds) }),
    ...(message.sources === undefined || message.sources.length === 0
      ? {}
      : { sources: message.sources.map((source) => ({ ...source })) }),
    ...(message.citations === undefined || message.citations.length === 0
      ? {}
      : { citations: message.citations.map((mark) => ({ ...mark })) }),
    ...(message.movedTo === undefined ? {} : { movedTo: message.movedTo }),
    ...(message.namingReceiptId === undefined
      ? {}
      : { namingReceiptId: message.namingReceiptId }),
    ...(message.namedFrom === undefined ? {} : { namedFrom: message.namedFrom }),
    ...(message.namedTo === undefined ? {} : { namedTo: message.namedTo }),
    ...(message.reasoning === undefined || message.reasoning.length === 0
      ? {}
      : { reasoning: message.reasoning }),
    ...(message.now === undefined ? {} : { now: message.now }),
    ...(message.research === undefined
      ? {}
      : {
          research: {
            ...message.research,
            ...(message.research.earlierReceiptIds === undefined
              ? {}
              : { earlierReceiptIds: [...message.research.earlierReceiptIds] }),
            parts: message.research.parts.map((part) => ({ ...part })),
          },
        }),
  };
}

export interface VersionInfo {
  index: number;
  count: number;
  ids: string[];
}

export const NO_VERSIONS: VersionInfo = { index: 0, count: 0, ids: [] };

/** All version groups for a thread, keyed by message id, in one pass per render. */
export function versionMapFor(chat: ChatFile, threadId: string): Map<string, VersionInfo> {
  const thread = chat.threads.find((item) => item.id === threadId);
  const reachable = new Set<string>();
  if (thread) {
    for (const message of pathToMessage(chat, thread.head)) reachable.add(message.id);
    for (const tip of thread.tips ?? []) {
      for (const message of pathToMessage(chat, tip)) reachable.add(message.id);
    }
  }
  const groups = new Map<string, Array<{ id: string; createdAt: string; at: number }>>();
  chat.messages.forEach((message, at) => {
    if (reachable.size > 0 && !reachable.has(message.id)) return;
    const first = message.versionOf ?? message.id;
    const list = groups.get(first) ?? [];
    list.push({ id: message.id, createdAt: message.createdAt, at });
    groups.set(first, list);
  });
  const out = new Map<string, VersionInfo>();
  for (const group of groups.values()) {
    group.sort((left, right) => {
      const byTime = left.createdAt.localeCompare(right.createdAt);
      return byTime !== 0 ? byTime : left.at - right.at;
    });
    const ids = group.map((item) => item.id);
    ids.forEach((id, index) => out.set(id, { index, count: ids.length, ids }));
  }
  return out;
}

export function sameVersions(left?: VersionInfo, right?: VersionInfo): boolean {
  if (left === right) return true;
  if (left === undefined || right === undefined) return false;
  if (left.index !== right.index || left.count !== right.count) return false;
  if (left.ids.length !== right.ids.length) return false;
  return left.ids.every((id, index) => id === right.ids[index]);
}

export function sameMessage(left: Message, right: Message): boolean {
  if (left === right) return true;
  return (
    left.id === right.id &&
    left.role === right.role &&
    left.text === right.text &&
    left.createdAt === right.createdAt &&
    left.receiptId === right.receiptId &&
    left.reasoning === right.reasoning &&
    left.now === right.now &&
    left.images === right.images &&
    left.files === right.files &&
    left.rounds === right.rounds &&
    left.sources === right.sources &&
    left.citations === right.citations &&
    left.movedTo === right.movedTo &&
    left.namingReceiptId === right.namingReceiptId &&
    left.namedFrom === right.namedFrom &&
    left.namedTo === right.namedTo &&
    left.research === right.research
  );
}

export function storedRoundsFromViews(rounds: ToolRoundView[]): ToolRound[] {
  return rounds
    .map((round) => ({
      text: round.text,
      calls: round.calls.map((call): ToolCall => {
        const images =
          call.images ??
          call.result.images?.map((image) => ({
            mediaType: image.mediaType,
            bytes: base64ToBytes(image.base64).length,
          }));
        const helper = copyHelper(call.helper);
        return {
          id: call.id,
          name: call.name,
          input: call.input,
          ...(call.rawArguments === undefined ? {} : { rawArguments: call.rawArguments }),
          result: {
            content:
              call.state === "pending"
                ? deniedResult().content
                : call.result.content,
            isError: call.state === "pending" ? true : call.result.isError,
          },
          state: call.state === "pending" ? "denied" : call.state,
          ...(call.undoId === undefined ? {} : { undoId: call.undoId }),
          ...(images === undefined || images.length === 0 ? {} : { images }),
          ...(call.cleaned === undefined
            ? {}
            : {
                cleaned: {
                  original: call.cleaned.original,
                  originalTokens: call.cleaned.originalTokens,
                  ...(call.cleaned.uncleanedTokens === undefined
                    ? {}
                    : { uncleanedTokens: call.cleaned.uncleanedTokens }),
                  sentTokens: call.cleaned.sentTokens,
                  ...(call.cleaned.cut === true ? { cut: true as const } : {}),
                },
              }),
          ...(call.movedTo === undefined ? {} : { movedTo: call.movedTo }),
          ...(helper === undefined ? {} : { helper }),
        };
      }),
    }))
    .filter((round) => round.calls.length > 0 || round.text.length > 0);
}

export const PLACEHOLDER_MODEL: ModelRef = { provider: "demo", id: DEMO_MODEL };

export function emptyChat(
  id: string,
  createdAt: string,
  model: ModelRef,
  tools?: ChatFile["tools"],
  effort?: import("./effort").EffortLevel,
): ChatFile {
  return {
    grapple: 2,
    id,
    title: "New chat",
    createdAt,
    updatedAt: createdAt,
    ...(tools === undefined ? {} : { tools: { ...tools } }),
    threads: [
      {
        id: "main",
        name: "main",
        head: null,
        forkedFrom: null,
        model,
        ...(effort === undefined ? {} : { effort }),
        createdAt,
        updatedAt: createdAt,
      },
    ],
    messages: [],
    receipts: {},
  };
}

export function selectionFor(
  chat: ChatFile,
  messages: Message[],
  receiptId: string | null,
) {
  if (receiptId === null) return null;
  const receipts = chat.receipts;
  const receipt = receipts[receiptId];
  if (!receipt) return null;
  const replies = messages.filter((message) => message.role === "assistant");
  const index = replies.findIndex(
    (message) => message.receiptId === receiptId || message.namingReceiptId === receiptId,
  );
  const message = index === -1 ? undefined : replies[index];
  const thread =
    chat.threads.find((item) => item.id === (receipt.threadId ?? chat.threads[0]?.id)) ??
    chat.threads[0];
  return {
    receipt,
    replyNumber: index === -1 ? 1 : index + 1,
    replyTime: message?.createdAt ?? receipt.startedAt,
    chatTotal: costTotals(chat.messages, receipts),
    chatTotalTitle: costTotalTitle(chat.messages, receipts),
    threadName: chat.threads.length > 1 ? (thread?.name ?? "main") : null,
    prefixReasons: prefixReasonsForReceipt(chat, receiptId),
  };
}

/** The receipt panel's selection for a summary receipt, which hangs off no message. */
export function summaryReceiptSelection(
  chat: ChatFile,
  messages: Message[],
  receiptId: string,
) {
  const receipt = chat.receipts[receiptId];
  if (!receipt) return null;
  const summary = chat.summaries?.find((item) => item.receiptIds.includes(receiptId));
  const parent =
    summary === undefined
      ? undefined
      : chat.messages.find(
          (message) =>
            message.receiptId !== undefined &&
            chat.receipts[message.receiptId]?.summaryId === summary.id,
        );
  const owner = chat.messages.find((message) => message.receiptId === receiptId);
  const replies = messages.filter((message) => message.role === "assistant");
  const anchorId = owner?.id ?? parent?.id;
  const index = anchorId === undefined ? -1 : replies.findIndex((message) => message.id === anchorId);
  const thread =
    chat.threads.find((item) => item.id === (receipt.threadId ?? chat.threads[0]?.id)) ??
    chat.threads[0];
  return {
    receipt,
    replyNumber: index === -1 ? 1 : index + 1,
    replyTime: owner?.createdAt ?? parent?.createdAt ?? receipt.startedAt,
    chatTotal: costTotals(chat.messages, chat.receipts),
    chatTotalTitle: costTotalTitle(chat.messages, chat.receipts),
    threadName: chat.threads.length > 1 ? (thread?.name ?? "main") : null,
    prefixReasons: [],
  };
}

export function isAboutFile(path: string): boolean {
  return path === ABOUT_FILE || path.endsWith(`/${ABOUT_FILE}`);
}

export function localTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export function withPreparedImages(chat: ChatFile, refs: Map<string, ImageRef[]>): ChatFile {
  if (refs.size === 0) return chat;
  return {
    ...chat,
    messages: chat.messages.map((message) => {
      const images = refs.get(message.id);
      return images === undefined ? message : { ...message, images };
    }),
  };
}

interface AttachmentSaveCandidate {
  type: "image" | "file";
  index: number;
  name: string;
  base64: string;
  sha256: string;
}

export function attachmentSaveCandidates(
  loadedUser: Message | undefined,
  pendingImages: readonly ImageRef[],
  pendingFiles: readonly FileRef[],
): AttachmentSaveCandidate[] {
  const toSave: AttachmentSaveCandidate[] = [];
  pendingImages.forEach((image, index) => {
    if (image.libraryPath !== undefined || image.pasted === true) return;
    const loaded = (loadedUser?.images?.[index] ?? undefined) as LoadedImage | undefined;
    if (loaded?.base64 === undefined || image.sha256.length === 0) return;
    toSave.push({
      type: "image",
      index,
      name: image.name,
      base64: loaded.base64,
      sha256: image.sha256,
    });
  });
  pendingFiles.forEach((file, index) => {
    if (file.libraryPath !== undefined || file.pasted === true) return;
    const loaded = loadedUser?.files?.[index] as (FileRef & { base64?: string }) | undefined;
    if (loaded?.base64 === undefined) return;
    toSave.push({
      type: "file",
      index,
      name: file.name,
      base64: loaded.base64,
      sha256: file.sha256,
    });
  });
  return toSave;
}

export function attachmentMoveSentence(count: number): string {
  const target = count === 1 ? "the attached file" : `the ${count} attached files`;
  return `Grapple will make this folder, move this chat into it, and save ${target} there.`;
}

export function markFilesNotSaved(
  chat: ChatFile,
  messageId: string,
  candidates: readonly AttachmentSaveCandidate[],
): ChatFile {
  const indexes = new Set(
    candidates.filter((item) => item.type === "file").map((item) => item.index),
  );
  if (indexes.size === 0) return chat;
  return {
    ...chat,
    messages: chat.messages.map((message) =>
      message.id !== messageId || message.files === undefined
        ? message
        : {
            ...message,
            files: message.files.map((file, index) =>
              indexes.has(index) ? { ...file, notSaved: true } : file,
            ),
          },
    ),
  };
}

export function appendAssistant(
  chat: ChatFile,
  threadId: string,
  assistant: ChatMessage,
  startedAt: string,
): ChatFile {
  const thread = chat.threads.find((item) => item.id === threadId);
  if (!thread) return chat;
  return {
    ...chat,
    updatedAt: startedAt,
    messages: [...chat.messages, { ...assistant, parentId: thread.head }],
    threads: chat.threads.map((item) =>
      item.id === threadId ? { ...item, head: assistant.id, updatedAt: startedAt } : item,
    ),
  };
}

export function newestReceiptId(chat: ChatFile, threadId: string): string | null {
  const path = threadPath(chat, threadId);
  for (let index = path.length - 1; index >= 0; index -= 1) {
    const message = path[index];
    if (message?.role === "assistant" && message.receiptId && chat.receipts[message.receiptId]) {
      return message.receiptId;
    }
  }
  return null;
}
