import type {
  Dispatch,
  RefObject,
  SetStateAction,
} from "react";
import type { MouseEvent as ReactMouseEvent } from "react";
import {
  CHAT_FILE_SUFFIX,
  continueAsideInThread,
  fileNameForTitle,
  startBranch,
} from "../../core/chat-file";
import type {
  Aside,
  BranchDraft,
  ChatFile,
} from "../../core/chat-file";
import {
  asideConversation,
  occurrenceForSelection,
  passageFromSelection,
} from "../../core/asides";
import {
  cleanChatName,
  namingConversation,
} from "../../core/chat-naming";
import { chooseNamingModel } from "../../core/helpers/route";
import { describeErrorFor } from "../../core/errors";
import { titleFromMessage } from "../../core/conversation";
import { effortForModelChange, effortModelKnown } from "../../core/effort";
import type { EffortLevel } from "../../core/effort";
import { costTotals } from "../../core/library-view";
import { parentOf } from "../../core/paths";
import { createReplySession } from "../../core/reply-session";
import {
  selectionFor,
  toMessage,
} from "../../core/chat-panel";
import { canUseTools } from "../../core/tools/availability";
import {
  countBranchImages,
  definitelyNoVision,
} from "../../core/vision";
import type {
  Conversation,
  Message,
  ModelRef,
  Receipt,
} from "../../core/types";
import type { ReplyDeps } from "../../core/run-reply";
import type { PopoverAnchor } from "../primitives/Popover";
import {
  loadChatNaming,
  loadHelpers,
} from "../prefs";
import { renameChatEntry } from "../files/library-ops";
import type { ChatStoreEntry } from "../files/chat-store";
import { threadPath } from "../../core/chat-file";
import type {
  AskTarget,
  PendingAsideView,
} from "./AskPopover";
import type { WorkspaceContextValue } from "./workspace-context";

export interface SelectionBarState {
  messageId: string;
  rawText: string;
  passage: string;
  occurrence: number;
  replyText: string;
  anchor: PopoverAnchor;
  left: number;
  top: number;
}

interface ChatExtrasContext {
  workspace: WorkspaceContextValue;
  deps: ReplyDeps;
  model: ModelRef;
  streaming: boolean;
  chatRef: RefObject<ChatFile>;
  entryRef: RefObject<ChatStoreEntry | null>;
  keyRef: RefObject<string>;
  openThreadRef: RefObject<string>;
  threadRef: RefObject<HTMLDivElement | null>;
  chatRootRef: RefObject<HTMLElement | null>;
  askTargetRef: RefObject<AskTarget | null>;
  activeThread: RefObject<string>;
  aliveRef: RefObject<boolean>;
  namingInFlightRef: RefObject<Set<string>>;
  selectedReceiptRef: RefObject<string | null>;
  streamWaitersRef: RefObject<Array<() => void>>;
  streamingRef: RefObject<boolean>;
  draftBranchRef: RefObject<BranchDraft | null>;
  pickedModel: RefObject<boolean>;
  effortCatalog: () => {
    openRouterModels: import("../../core/openrouter-models").OpenRouterModel[];
    ollama: Record<string, import("../../core/effort").OllamaShowInfo>;
  };
  visionCatalog: () => {
    openRouterModels: import("../../core/openrouter-models").OpenRouterModel[];
    ollamaCapabilities: Record<string, string[]>;
  };
  toolCatalog: () => {
    openRouterModels: import("../../core/openrouter-models").OpenRouterModel[];
    ollamaCapabilities: Record<string, string[]>;
  };
  saveChatEntryPersist: () => Promise<void>;
  setChat: (next: ChatFile) => void;
  setDraftState: (next: BranchDraft | null) => void;
  setOpenThread: (next: string) => void;
  setAskTarget: Dispatch<SetStateAction<AskTarget | null>>;
  setFocusToken: Dispatch<SetStateAction<number>>;
  setPendingAsides: Dispatch<SetStateAction<Record<string, PendingAsideView>>>;
  setSelectedReceiptId: Dispatch<SetStateAction<string | null>>;
  setSelectionBar: Dispatch<SetStateAction<SelectionBarState | null>>;
  setNamedGlow: Dispatch<SetStateAction<boolean>>;
  setTitleEditing: Dispatch<SetStateAction<boolean>>;
  setTitleNotice: Dispatch<SetStateAction<string | null>>;
  setModelChosen: Dispatch<SetStateAction<boolean>>;
  setSendError: Dispatch<SetStateAction<string | null>>;
  setVisionNotice: Dispatch<SetStateAction<{ model: ModelRef; previous: ModelRef; count: number } | null>>;
  titleDraft: string;
  displayMessages: Message[];
  onThreadChange?: (thread: string | undefined) => void;
}

export function createChatExtras(ctx: ChatExtrasContext) {
  const {
    workspace,
    deps,
    model,
    streaming,
    chatRef,
    entryRef,
    keyRef,
    openThreadRef,
    threadRef,
    chatRootRef,
    askTargetRef,
    activeThread,
    aliveRef,
    namingInFlightRef,
    selectedReceiptRef,
    streamWaitersRef,
    streamingRef,
    draftBranchRef,
    pickedModel,
    effortCatalog,
    visionCatalog,
    toolCatalog,
    saveChatEntryPersist,
    setChat,
    setDraftState,
    setOpenThread,
    setAskTarget,
    setFocusToken,
    setPendingAsides,
    setSelectedReceiptId,
    setSelectionBar,
    setNamedGlow,
    setTitleEditing,
    setTitleNotice,
    setModelChosen,
    setSendError,
    setVisionNotice,
    titleDraft,
    displayMessages,
    onThreadChange,
  } = ctx;

  const persist = saveChatEntryPersist;

function select(message: Message): void {
  if (!message.receiptId) return;
  setSelectedReceiptId(message.receiptId);
  const current = chatRef.current;
  workspace.onChatReceipt(
    selectionFor(current, threadPath(current, openThreadRef.current).map(toMessage), message.receiptId),
  );
  workspace.onChatActive();
  workspace.onOpenReceipt();
}

function captureSelection(): void {
  const thread = threadRef.current;
  if (!thread || askTargetRef.current !== null) {
    setSelectionBar(null);
    return;
  }
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
    setSelectionBar(null);
    return;
  }
  const range = selection.getRangeAt(0);
  if (!thread.contains(range.startContainer) || !thread.contains(range.endContainer)) {
    setSelectionBar(null);
    return;
  }
  const bodyFor = (node: Node): HTMLElement | null => {
    const element = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
    return element?.closest<HTMLElement>(".rd-msg-body") ?? null;
  };
  const startBody = bodyFor(range.startContainer);
  const endBody = bodyFor(range.endContainer);
  if (!startBody || !endBody || startBody !== endBody) {
    setSelectionBar(null);
    return;
  }
  const article = startBody.closest<HTMLElement>("article.rd-msg--reply");
  if (
    !article ||
    article.hasAttribute("data-streaming") ||
    !article.dataset.messageId
  ) {
    setSelectionBar(null);
    return;
  }
  const rawText = selection.toString();
  const passage = passageFromSelection(rawText);
  if (passage.length === 0) {
    setSelectionBar(null);
    return;
  }
  let beforeText = "";
  try {
    const beforeRange = document.createRange();
    beforeRange.selectNodeContents(startBody);
    beforeRange.setEnd(range.startContainer, range.startOffset);
    beforeText = beforeRange.toString();
  } catch {
    beforeText = "";
  }
  const occurrence = occurrenceForSelection(
    startBody.textContent ?? "",
    passage,
    beforeText,
  );
  const rects =
    typeof range.getClientRects === "function"
      ? Array.from(range.getClientRects())
      : [];
  const fallback =
    typeof range.getBoundingClientRect === "function"
      ? range.getBoundingClientRect()
      : startBody.getBoundingClientRect();
  const first = rects[0] ?? fallback;
  const last = rects[rects.length - 1] ?? fallback;
  const rectSnapshot = {
    top: last.top,
    left: last.left,
    bottom: last.bottom,
    right: last.right,
    width: last.width,
    height: last.height,
    x: last.x ?? last.left,
    y: last.y ?? last.top,
    toJSON: () => ({}),
  } as DOMRect;
  const anchor: PopoverAnchor = {
    getBoundingClientRect: () => rectSnapshot,
  };
  const host = chatRootRef.current;
  const hostRect = host?.getBoundingClientRect();
  const threadRect = thread.getBoundingClientRect();
  const hostLeft = hostRect?.left ?? 0;
  const hostTop = hostRect?.top ?? 0;
  const minLeft = threadRect.left - hostLeft;
  const maxRight = threadRect.right - hostLeft;
  const minTop = threadRect.top - hostTop;
  const maxBottom = threadRect.bottom - hostTop;
  let left = first.left - hostLeft;
  left = Math.max(minLeft, Math.min(left, Math.max(minLeft, maxRight - 210)));
  let top = first.top - hostTop - 40;
  top = Math.max(minTop, Math.min(top, Math.max(minTop, maxBottom - 32)));
  const message = chatRef.current.messages.find(
    (item) => item.id === article.dataset.messageId,
  );
  setSelectionBar({
    messageId: article.dataset.messageId,
    rawText,
    passage,
    occurrence,
    replyText: message?.text ?? "",
    anchor,
    left,
    top,
  });
}

function handleThreadClick(event: ReactMouseEvent<HTMLDivElement>): void {
  const target =
    event.target instanceof Element ? event.target.closest<HTMLElement>(".rd-asked") : null;
  if (!target) return;
  const asideId = target.dataset.asideId;
  if (!asideId) return;
  event.stopPropagation();
  const aside = chatRef.current.asides?.find((item) => item.id === asideId);
  if (!aside) return;
  setSelectionBar(null);
  setAskTarget({ kind: "aside", asideId, anchor: target });
}

function startAside(input: {
  messageId: string;
  passage: string;
  occurrence: number;
  replyText: string;
  question: string;
  model: ModelRef;
}): void {
  const currentTarget = askTargetRef.current;
  if (!currentTarget || currentTarget.kind !== "new") return;
  const anchor = currentTarget.anchor;
  const asideId = `aside-${deps.newId()}`;
  const createdAt = deps.now();
  const messageId = `aside-user-${deps.newId()}`;
  const pending: PendingAsideView = {
    id: asideId,
    messageId: input.messageId,
    passage: input.passage,
    occurrence: input.occurrence,
    question: input.question,
    answer: "",
    model: { provider: input.model.provider, id: input.model.id },
    phase: "streaming",
    createdAt,
  };
  setPendingAsides((current) => ({ ...current, [asideId]: pending }));
  setAskTarget({ kind: "pending", pendingId: asideId, anchor });
  const conversation = asideConversation({
    id: chatRef.current.id,
    title: chatRef.current.title,
    model: input.model,
    messageId,
    createdAt,
    replyText: input.replyText,
    passage: input.passage,
    question: input.question,
    catalog: effortCatalog(),
  });
  void runAside(pending, conversation);
}

async function runAside(
  pending: PendingAsideView,
  conversation: Conversation,
): Promise<void> {
  const id = pending.id;
  const update = (patch: Partial<PendingAsideView>): void => {
    setPendingAsides((current) =>
      current[id] === undefined ? current : { ...current, [id]: { ...current[id]!, ...patch } },
    );
  };
  const session = createReplySession(conversation, { ...deps, send: deps.send });
  let text = "";
  let receipt: Receipt;
  try {
    for (;;) {
      const next = await session.next();
      if (next.done) {
        receipt = next.value;
        break;
      }
      if (next.value.type === "text") {
        text += next.value.text;
        update({ answer: text });
      }
    }
  } catch (error: unknown) {
    receipt = session.fail(error, deps.now());
  }
  if (!aliveRef.current) return;
  if (receipt.response.error !== undefined) {
    const failure = receipt.response.error;
    update({
      phase: "error",
      error: describeErrorFor(receipt, failure.kind, failure.message),
    });
    return;
  }
  const finalReceipt: Receipt = { ...receipt, aside: true };
  const aside: Aside = {
    id,
    messageId: pending.messageId,
    passage: pending.passage,
    occurrence: pending.occurrence,
    question: pending.question,
    answer: text,
    model: { provider: pending.model.provider, id: pending.model.id },
    receiptId: finalReceipt.id,
    createdAt: pending.createdAt,
  };
  const current = chatRef.current;
  const next: ChatFile = {
    ...current,
    asides: [...(current.asides ?? []), aside],
    receipts: { ...current.receipts, [finalReceipt.id]: finalReceipt },
  };
  setChat(next);
  setPendingAsides((currentPending) => {
    if (currentPending[id] === undefined) return currentPending;
    const { [id]: _done, ...rest } = currentPending;
    return rest;
  });
  setAskTarget((currentTarget) =>
    currentTarget !== null &&
    currentTarget.kind === "pending" &&
    currentTarget.pendingId === id
      ? { kind: "aside", asideId: id, anchor: currentTarget.anchor }
      : currentTarget,
  );
  if (entryRef.current?.path != null) {
    void persist().then(
      () => workspace.ops.bumpLibrary(),
      () => workspace.ops.bumpLibrary(),
    );
  }
}

function showAsideReceipt(receiptId: string): void {
  const current = chatRef.current;
  const receipt = current.receipts[receiptId];
  if (!receipt) return;
  setSelectedReceiptId(receiptId);
  const pathMessages = threadPath(current, openThreadRef.current).map(toMessage);
  workspace.onChatReceipt(selectionFor(current, pathMessages, receiptId));
  workspace.onOpenReceipt();
  workspace.onChatActive();
}

function continueAside(asideId: string): void {
  const current = chatRef.current;
  const aside = current.asides?.find((item) => item.id === asideId);
  if (!aside) return;
  let branched: { chat: ChatFile; threadId: string };
  try {
    branched = continueAsideInThread(
      current,
      aside,
      { userId: deps.newId(), assistantId: deps.newId() },
      deps.now(),
    );
  } catch {
    return;
  }
  const { chat: next, threadId } = branched;
  setChat(next);
  setAskTarget(null);
  setSelectionBar(null);
  setDraftState(null);
  setOpenThread(threadId);
  onThreadChange?.(threadId);
  workspace.onChatModel(aside.model);
  const pathMessages = threadPath(next, threadId).map(toMessage);
  setSelectedReceiptId(aside.receiptId);
  workspace.onChatReceipt(selectionFor(next, pathMessages, aside.receiptId));
  if (entryRef.current?.path != null) {
    void persist().then(
      () => workspace.ops.bumpLibrary(),
      () => workspace.ops.bumpLibrary(),
    );
  }
}

function beginBranch(replyId: string): void {
  if (streaming) return;
  try {
    const draft = startBranch(chatRef.current, replyId, deps.now(), openThreadRef.current);
    setDraftState(draft);
    workspace.onChatModel(draft.model);
    setFocusToken((value) => value + 1);
  } catch {
    // Only replies can branch; the action is hidden on everything else.
  }
}


function releaseStreamWaiters(): void {
  const waiters = streamWaitersRef.current;
  streamWaitersRef.current = [];
  for (const release of waiters) release();
}

function waitForStreamingIdle(): Promise<void> {
  if (!streamingRef.current) return Promise.resolve();
  return new Promise((resolve) => {
    streamWaitersRef.current.push(resolve);
  });
}

function refreshSelectedReceipt(chat: ChatFile): void {
  const selected = selectedReceiptRef.current;
  if (selected === null) return;
  const pathMessages = threadPath(chat, openThreadRef.current).map(toMessage);
  workspace.onChatReceipt(selectionFor(chat, pathMessages, selected));
}

/** Saves the title in place, through the same rename path the tree uses. */
async function renameChatTitle(title: string, automatic = false): Promise<boolean> {
  if (title.length === 0 || title === chatRef.current.title) return false;

  const path = entryRef.current?.path ?? null;
  if (path) {
    const nextName = fileNameForTitle(title) + CHAT_FILE_SUFFIX;
    const index = path.lastIndexOf("/");
    const nextPath = index === -1 ? nextName : `${path.slice(0, index + 1)}${nextName}`;
    try {
      const renamed = await renameChatEntry(path, nextPath, title, workspace.ops);
      if (!renamed.ok) {
        setTitleNotice(renamed.message);
        return false;
      }
      if (nextPath !== path) {
        keyRef.current = nextPath;
        workspace.onChatSaved(nextPath);
      }
      workspace.onChatTitle(title);
    } catch {
      setTitleNotice("That name could not be saved.");
      return false;
    }
  }

  const after = entryRef.current;
  if (!after) return false;
  setChat({ ...after.chat, title });
  workspace.onChatTitle(title);
  const recentPath = after.path;
  if (recentPath) {
    const current = { ...after.chat, title };
    workspace.onRecentTouch({
      path: recentPath,
      title,
      folder: parentOf(recentPath),
      lastActivity: Date.parse(deps.now()),
      cents:
        costTotals(current.messages, current.receipts).unknownCount > 0
          ? null
          : costTotals(current.messages, current.receipts).knownCents,
    });
  }
  if (automatic) setNamedGlow(true);
  return true;
}

async function commitTitleRename(): Promise<void> {
  const title = titleDraft.trim();
  setTitleEditing(false);
  if (title.length === 0 || title === chatRef.current.title) return;
  await renameChatTitle(title);
}

async function maybeNameChat(
  base: ChatFile,
  replyReceipt: Receipt,
  replyMessageId: string,
): Promise<void> {
  if (!aliveRef.current) return;
  if (loadChatNaming() !== "auto") return;
  if (replyReceipt.response.error !== undefined) return;
  const mainId = base.threads[0]?.id;
  if (mainId === undefined || activeThread.current !== mainId) return;
  if (base.messages.some((message) => message.namingReceiptId !== undefined)) return;
  const mainPath = threadPath(base, mainId);
  const firstAssistant = mainPath.find((message) => message.role === "assistant");
  if (!firstAssistant || firstAssistant.id !== replyMessageId) return;
  if (firstAssistant.versionOf !== undefined) return;
  const firstUser = mainPath.find((message) => message.role === "user");
  if (!firstUser) return;
  const startTitle = base.title;
  if (startTitle !== titleFromMessage(firstUser.text)) return;
  if (namingInFlightRef.current.has(base.id)) return;

  const chatModel: ModelRef = {
    provider: replyReceipt.provider,
    id: replyReceipt.model,
  };
  const catalog = toolCatalog();
  const model = chooseNamingModel({
    list: loadHelpers().models,
    chatModel,
    usable: (candidate) => canUseTools(candidate, catalog).canUse,
  });
  const conversation = namingConversation({
    id: base.id,
    title: base.title,
    model,
    messageId: deps.newId(),
    createdAt: deps.now(),
    messageText: firstUser.text,
    replyText: firstAssistant.text,
  });
  namingInFlightRef.current.add(base.id);
  try {
    const session = createReplySession(conversation, { ...deps, send: deps.send });
    let text = "";
    let receipt: Receipt;
    try {
      for (;;) {
        const next = await session.next();
        if (next.done) {
          receipt = next.value;
          break;
        }
        if (next.value.type === "text") text += next.value.text;
      }
    } catch (error: unknown) {
      receipt = session.fail(error, deps.now());
    }
    if (!aliveRef.current) return;
    if (receipt.response.error !== undefined) return;
    const namingReceipt: Receipt = { ...receipt, naming: true };
    const current = chatRef.current;
    const message = current.messages.find((item) => item.id === replyMessageId);
    if (!message) return;
    const answered = cleanChatName(text);
    const canRename =
      answered.length > 0 && answered !== startTitle && current.title === startTitle;
    const withReceipt: ChatFile = {
      ...current,
      receipts: { ...current.receipts, [namingReceipt.id]: namingReceipt },
      messages: current.messages.map((item) =>
        item.id === replyMessageId
          ? { ...item, namingReceiptId: namingReceipt.id }
          : item,
      ),
    };
    setChat(withReceipt);
    refreshSelectedReceipt(withReceipt);
    await persist();
    workspace.ops.bumpLibrary();
    if (!canRename) return;
    if (streamingRef.current) await waitForStreamingIdle();
    if (!aliveRef.current) return;
    if (chatRef.current.title !== startTitle) return;
    const latest = chatRef.current;
    setChat({
      ...latest,
      messages: latest.messages.map((item) =>
        item.id === replyMessageId
          ? { ...item, namedFrom: startTitle, namedTo: answered }
          : item,
      ),
    });
    await renameChatTitle(answered, true);
  } finally {
    namingInFlightRef.current.delete(base.id);
  }
}


function changeModel(choice: ModelRef, warn: boolean): void {
  const previous = model;
  pickedModel.current = true;
  setModelChosen(true);
  setSendError(null);
  const catalog = effortCatalog();
  const known = effortModelKnown(choice, catalog);
  const keepOrDrop = (current: EffortLevel | undefined): EffortLevel | undefined =>
    known ? effortForModelChange(current, choice, catalog) : current;
  if (draftBranchRef.current) {
    const currentEffort = draftBranchRef.current.effort;
    const nextEffort = keepOrDrop(currentEffort);
    const { effort: _effort, ...draft } = draftBranchRef.current;
    setDraftState({
      ...draft,
      model: choice,
      ...(nextEffort === undefined ? {} : { effort: nextEffort }),
    });
  } else {
    const current = chatRef.current;
    setChat({
      ...current,
      threads: current.threads.map((thread) => {
        if (thread.id !== openThreadRef.current) return thread;
        const nextEffort = keepOrDrop(thread.effort);
        const { effort: _effort, ...rest } = thread;
        return {
          ...rest,
          model: choice,
          ...(nextEffort === undefined ? {} : { effort: nextEffort }),
        };
      }),
    });
  }
  workspace.onChatModel(choice);
  workspace.onModelChosen(choice);
  if (entryRef.current?.path != null) void persist();
  if (!warn) {
    setVisionNotice(null);
    return;
  }
  const count = countBranchImages(displayMessages);
  if (count > 0 && definitelyNoVision(choice, visionCatalog())) {
    setVisionNotice({ model: choice, previous, count });
  } else {
    setVisionNotice(null);
  }
}

function changeEffort(level: EffortLevel | null): void {
  if (draftBranchRef.current) {
    const { effort: _effort, ...draft } = draftBranchRef.current;
    setDraftState({ ...draft, ...(level === null ? {} : { effort: level }) });
    return;
  }
  const current = chatRef.current;
  setChat({
    ...current,
    threads: current.threads.map((thread) => {
      if (thread.id !== openThreadRef.current) return thread;
      const { effort: _effort, ...rest } = thread;
      return level === null ? rest : { ...rest, effort: level };
    }),
  });
  if (entryRef.current?.path != null) void persist();
}


  return {
    select,
    captureSelection,
    handleThreadClick,
    startAside,
    showAsideReceipt,
    continueAside,
    beginBranch,
    releaseStreamWaiters,
    waitForStreamingIdle,
    refreshSelectedReceipt,
    renameChatTitle,
    commitTitleRename,
    maybeNameChat,
    changeModel,
    changeEffort,
  };
}
