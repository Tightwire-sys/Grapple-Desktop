import type {
  Dispatch,
  RefObject,
  SetStateAction,
} from "react";
import {
  CHAT_FILE_SUFFIX,
  threadPath,
} from "../../core/chat-file";
import {
  newestReceiptId,
  selectionFor,
  toMessage,
} from "../../core/chat-panel";
import { costTotals } from "../../core/library-view";
import { parentOf } from "../../core/paths";
import type { ReplyDeps } from "../../core/run-reply";
import {
  promoteThreadAtPath,
  removeThreadAtPath,
  renameThreadAtPath,
  saveChatEntry,
} from "../files/chat-store";
import type { ChatStoreEntry } from "../files/chat-store";
import type { WorkspaceContextValue } from "./workspace-context";
import type { ChatFile } from "../../core/chat-file";
import type { BranchDraft } from "../../core/chat-file";

interface ChatThreadsContext {
  workspace: WorkspaceContextValue;
  deps: ReplyDeps;
  selectedReceiptId: string | null;
  onThreadChange?: (thread: string | undefined) => void;
  entryRef: RefObject<ChatStoreEntry | null>;
  keyRef: RefObject<string>;
  chatRef: RefObject<ChatFile>;
  threadRef: RefObject<HTMLDivElement | null>;
  scrollRestoreRef: RefObject<number | null>;
  pendingScrollId: RefObject<string | null>;
  openThreadRef: RefObject<string>;
  setSaveFailed: Dispatch<SetStateAction<boolean>>;
  setConflictNotice: Dispatch<SetStateAction<{ copyName: string; display: string } | null>>;
  setDraftState: (next: BranchDraft | null) => void;
  setOpenThread: (next: string) => void;
  setSelectedReceiptId: Dispatch<SetStateAction<string | null>>;
}

export function createChatThreads(ctx: ChatThreadsContext) {
  const {
    workspace,
    deps,
    selectedReceiptId,
    onThreadChange,
    entryRef,
    keyRef,
    chatRef,
    threadRef,
    scrollRestoreRef,
    pendingScrollId,
    openThreadRef,
    setSaveFailed,
    setConflictNotice,
    setDraftState,
    setOpenThread,
    setSelectedReceiptId,
  } = ctx;

async function persist(): Promise<void> {
  const current = entryRef.current;
  if (!current) return;
  const scrollBefore = threadRef.current?.scrollTop ?? null;
  const result = await saveChatEntry(current, {
    dir: workspace.dir,
    trackWrite: workspace.trackWrite,
  });
  if (!result.ok || result.path === undefined) {
    setSaveFailed(true);
    return;
  }
  setSaveFailed(false);
  if (result.conflict !== undefined) {
    scrollRestoreRef.current = scrollBefore;
    const copyName = result.conflict;
    setConflictNotice({
      copyName,
      display: copyName.endsWith(CHAT_FILE_SUFFIX)
        ? copyName.slice(0, -CHAT_FILE_SUFFIX.length)
        : copyName,
    });
  } else {
    setConflictNotice(null);
  }
  const path = result.path;
  const savedChat = result.chat ?? current.chat;
  keyRef.current = path;
  workspace.onChatSaved(path);
  workspace.onChatTitle(savedChat.title);
  workspace.onRecentTouch({
    path,
    title: savedChat.title,
    folder: parentOf(path),
    lastActivity: Date.parse(deps.now()),
    cents:
      costTotals(savedChat.messages, savedChat.receipts).unknownCount > 0
        ? null
        : costTotals(savedChat.messages, savedChat.receipts).knownCents,
  });
}

async function promoteAction(threadId: string): Promise<string | null> {
  const current = entryRef.current;
  const path = current?.path ?? null;
  if (!current || path === null) return "Couldn't save this chat.";
  if (threadId === current.chat.threads[0]?.id) return null;
  const result = await promoteThreadAtPath(path, threadId, {
    trackWrite: workspace.trackWrite,
  });
  if (!result.ok) return result.error ?? "That thread could not be promoted.";
  if (result.changed === false) return null;
  const next = entryRef.current?.chat ?? current.chat;
  onThreadChange?.(undefined);
  const pathMessages = threadPath(next, threadId).map(toMessage);
  const receiptId = selectedReceiptId ?? newestReceiptId(next, threadId);
  workspace.onChatReceipt(selectionFor(next, pathMessages, receiptId));
  workspace.ops.bumpLibrary();
  return null;
}

async function renameAction(threadId: string, name: string): Promise<string | null> {
  const current = entryRef.current;
  const path = current?.path ?? null;
  if (!current || path === null) return "Couldn't save this chat.";
  const result = await renameThreadAtPath(path, threadId, name, {
    trackWrite: workspace.trackWrite,
  });
  if (!result.ok) return result.error ?? "That thread could not be renamed.";
  if (!result.changed) return null;
  const next = entryRef.current?.chat ?? current.chat;
  if (selectedReceiptId !== null) {
    const pathMessages = threadPath(next, openThreadRef.current).map(toMessage);
    workspace.onChatReceipt(selectionFor(next, pathMessages, selectedReceiptId));
  }
  workspace.ops.bumpLibrary();
  return null;
}

async function removeAction(threadId: string): Promise<string | null> {
  const current = entryRef.current;
  const path = current?.path ?? null;
  if (!current || path === null) return "Couldn't save this chat.";
  if (threadId === current.chat.threads[0]?.id) {
    return "The main thread can't be deleted. Promote another thread first.";
  }
  const result = await removeThreadAtPath(path, threadId, {
    trackWrite: workspace.trackWrite,
  });
  if (!result.ok) return result.error ?? "That thread could not be deleted.";
  const next = result.chat ?? entryRef.current?.chat ?? current.chat;
  const mainThread = next.threads[0]!;
  setDraftState(null);
  setOpenThread(mainThread.id);
  onThreadChange?.(undefined);
  workspace.onChatModel(mainThread.model);
  const pathMessages = threadPath(next, mainThread.id).map(toMessage);
  const receiptId = newestReceiptId(next, mainThread.id);
  setSelectedReceiptId(receiptId);
  workspace.onChatReceipt(selectionFor(next, pathMessages, receiptId));
  workspace.onRecentTouch({
    path,
    title: next.title,
    folder: parentOf(path),
    lastActivity: Date.parse(deps.now()),
    cents:
      costTotals(next.messages, next.receipts).unknownCount > 0
        ? null
        : costTotals(next.messages, next.receipts).knownCents,
  });
  workspace.ops.bumpLibrary();
  return null;
}

function openThreadById(threadId: string, receiptId?: string | null): void {
  const current = chatRef.current;
  const thread = current.threads.find((item) => item.id === threadId);
  if (!thread) return;
  setDraftState(null);
  setOpenThread(threadId);
  onThreadChange?.(threadId === current.threads[0]?.id ? undefined : threadId);
  workspace.onChatModel(thread.model);
  const pathMessages = threadPath(current, threadId).map(toMessage);
  const selected = receiptId !== undefined ? receiptId : newestReceiptId(current, threadId);
  setSelectedReceiptId(selected);
  workspace.onChatReceipt(selectionFor(current, pathMessages, selected));
}

function openHelperThread(threadId: string): void {
  const current = chatRef.current;
  const thread = current.threads.find((item) => item.id === threadId);
  if (!thread || thread.helperOf === undefined) return;
  const head = current.messages.find((message) => message.id === thread.head);
  const receiptId = head?.receiptId ?? newestReceiptId(current, threadId);
  openThreadById(threadId, receiptId);
}

function backToMainReply(helperOf: { threadId: string; messageId: string }): void {
  const current = chatRef.current;
  if (!current.threads.some((thread) => thread.id === helperOf.threadId)) return;
  const target = current.messages.find((message) => message.id === helperOf.messageId);
  pendingScrollId.current = helperOf.messageId;
  const receiptId = target?.receiptId ?? newestReceiptId(current, helperOf.threadId);
  openThreadById(helperOf.threadId, receiptId);
}


  return {
    persist,
    promoteAction,
    renameAction,
    removeAction,
    openThreadById,
    openHelperThread,
    backToMainReply,
  };
}
