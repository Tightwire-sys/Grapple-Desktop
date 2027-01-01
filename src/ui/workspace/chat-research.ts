import {
  commitBranch,
  fileNameForTitle,
  pathToMessage,
  threadName,
  threadPath,
} from "../../core/chat-file";
import type { ChatFile, ChatMessage, ChatSummary } from "../../core/chat-file";
import type { HelperUpdate } from "../../core/helpers/run-helper";
import type { ChatMovePlan } from "../../core/chat-move";
import type { ReplyDeps } from "../../core/run-reply";
import {
  RESEARCH_LIMIT_DEFAULT_CENTS,
  RESEARCH_MAX_PAGES,
  RESEARCH_MAX_PAGES_NO_PRICE,
  RESEARCH_MAX_QUESTIONS,
} from "../../core/config";
import { researchCanSearch } from "../../core/helpers/run-helper";
import { parsePlanQuestions, planConversation } from "../../core/research/plan";
import { runResearchParts } from "../../core/research/helpers";
import { buildReportInput, reportConversation } from "../../core/research/report";
import {
  createResearchSpend,
  researchModelPricing,
  researchReportEstimateCents,
  researchSpentForMessage,
} from "../../core/research/spend";
import {
  finalizeReport,
  helperPagesFromRounds,
  helperResearchData,
  mergePartSources,
  rewriteHelperFindings,
} from "../../core/research/sources";
import { costTotalTitle, costTotals } from "../../core/library-view";
import { insertCitationMarks } from "../../core/web-search";
import { titleFromMessage } from "../../core/conversation";
import { effortForModelChange } from "../../core/effort";
import { bytesToBase64 } from "../../core/images";
import { contextWindowFor } from "../../core/model-limits";
import { storedNowLine } from "../../core/now";
import { createReplySession } from "../../core/reply-session";
import { estimateNextPromptTokens, shouldSummarize, summaryForMessages } from "../../core/summary";
import type { ToolHost } from "../../core/tools/execute";
import { ownEngineOf } from "../../core/web-search";
import type { Message, ModelRef, Receipt, ResearchInfo, ResearchPart } from "../../core/types";
import {
  PLACEHOLDER_MODEL,
  appendAssistant,
  localTimeZone,
  selectionFor,
  toMessage,
  withPreparedImages,
} from "../../core/chat-panel";
import { attachmentGet, attachmentPut } from "../../ipc/attachments";
import { libraryList, libraryPutBytes } from "../../ipc/library";
import { cancelSend } from "../../ipc/send";
import { searchKeyStatus, webFetch, webSearchOwn } from "../../ipc/web";
import { buildDocument } from "../files/doc-build";
import { encodeImageWithCanvas, prepareImagesForSend } from "../files/image-fit";
import type { PreparedImages } from "../files/image-fit";
import type { LibraryOpsContext } from "../files/library-ops";
import { loadHelpers, loadSearchChoice, recordModelUse } from "../prefs";
import type { ActiveResearchRun, ChatActionsContext } from "./chat-actions";

/** The chat's own state and setters, and the send steps research shares with a normal message. */
interface ResearchActionsContext
  extends Pick<
    ChatActionsContext,
    | "workspace"
    | "deps"
    | "researchRunRef"
    | "setResearchLive"
    | "initialModel"
    | "onThreadChange"
    | "preparing"
    | "streaming"
    | "draft"
    | "setChat"
    | "persist"
    | "maybeNameChat"
    | "clearStreamSchedule"
    | "flushStream"
    | "scheduleStreamFlush"
    | "updateLiveRounds"
    | "storeResearchHelper"
    | "projectDirFor"
    | "toolCatalog"
    | "effortCatalog"
    | "catalogReadyFor"
    | "waitForToolCatalog"
    | "notesForModel"
    | "usesOwnFolder"
    | "plannedToolRootFor"
    | "planFirstMove"
    | "setDraftState"
    | "setOpenThread"
    | "cancelSpacerSettle"
    | "setAttachmentFiles"
    | "setAttachments"
    | "setDraft"
    | "setEditing"
    | "setPreparing"
    | "setQuotes"
    | "setSelectedReceiptId"
    | "setSendError"
    | "setSpacerSettled"
    | "setStats"
    | "setStreaming"
    | "setUndoError"
    | "setUsage"
    | "setSummaryUi"
    | "summaryRunningRef"
    | "summaryRetryRef"
    | "setWordCount"
    | "activeMessage"
    | "activeModel"
    | "activeSendIds"
    | "activeThread"
    | "aliveRef"
    | "chatRef"
    | "draftBranchRef"
    | "entryRef"
    | "finished"
    | "helperSnapshotsRef"
    | "openThreadRef"
    | "pendingScrollId"
    | "pinnedFinishedRef"
    | "pinnedUserId"
    | "sendingRef"
    | "spacerSettledRef"
    | "streamPendingReasoning"
    | "streamPendingText"
    | "streamRoundText"
    | "streamingRef"
  > {
  patchChat: (updater: (chat: ChatFile) => ChatFile) => ChatFile;
  runSummary: (options: {
    baseChat: ChatFile;
    model: ModelRef;
    pathMessages: Message[];
    newMessageId: string | null;
    manual: boolean;
    retry: () => void;
  }) => Promise<
    | { kind: "ok"; chat: ChatFile; summary: ChatSummary }
    | { kind: "failed" }
    | { kind: "stopped" }
    | {
        kind: "skipped";
        reason: "nothing" | "too-short" | "longer";
        chat?: ChatFile;
      }
  >;
  loadMessagesForSend: (messages: Message[]) => Promise<Message[]>;
  moveChatIntoFolder: (plan: ChatMovePlan, ops: LibraryOpsContext) => Promise<string | null>;
}

export function createResearchActions(ctx: ResearchActionsContext) {
  const {
    workspace,
    deps,
    researchRunRef,
    setResearchLive,
    initialModel,
    onThreadChange,
    preparing,
    streaming,
    draft,
    setChat,
    persist,
    maybeNameChat,
    clearStreamSchedule,
    flushStream,
    scheduleStreamFlush,
    updateLiveRounds,
    storeResearchHelper,
    projectDirFor,
    toolCatalog,
    effortCatalog,
    catalogReadyFor,
    waitForToolCatalog,
    notesForModel,
    usesOwnFolder,
    plannedToolRootFor,
    planFirstMove,
    setDraftState,
    setOpenThread,
    cancelSpacerSettle,
    setAttachmentFiles,
    setAttachments,
    setDraft,
    setEditing,
    setPreparing,
    setQuotes,
    setSelectedReceiptId,
    setSendError,
    setSpacerSettled,
    setStats,
    setStreaming,
    setUndoError,
    setUsage,
    setSummaryUi,
    summaryRunningRef,
    summaryRetryRef,
    setWordCount,
    activeMessage,
    activeModel,
    activeSendIds,
    activeThread,
    aliveRef,
    chatRef,
    draftBranchRef,
    entryRef,
    finished,
    helperSnapshotsRef,
    openThreadRef,
    pendingScrollId,
    pinnedFinishedRef,
    pinnedUserId,
    sendingRef,
    spacerSettledRef,
    streamPendingReasoning,
    streamPendingText,
    streamRoundText,
    streamingRef,
    runSummary,
    loadMessagesForSend,
    moveChatIntoFolder,
    patchChat,
  } = ctx;

function patchResearch(
  messageId: string,
  updater: (info: ResearchInfo, message: ChatMessage) => ResearchInfo,
): ChatFile {
  return patchChat((chat) => ({
    ...chat,
    updatedAt: deps.now(),
    messages: chat.messages.map((message) =>
      message.id === messageId && message.research !== undefined
        ? { ...message, research: updater(message.research, message) }
        : message,
    ),
  }));
}

function addEarlierReceiptIds(
  info: ResearchInfo,
  ids: Array<string | undefined>,
): ResearchInfo {
  const list = [...(info.earlierReceiptIds ?? [])];
  for (const id of ids) {
    if (id !== undefined && id.length > 0 && !list.includes(id)) list.push(id);
  }
  return list.length === 0 ? info : { ...info, earlierReceiptIds: list };
}

function partReceiptId(chat: ChatFile, part: ResearchPart | undefined): string | undefined {
  if (part?.threadId === undefined) return undefined;
  const thread = chat.threads.find((item) => item.id === part.threadId);
  const head = thread === undefined ? undefined : chat.messages.find((item) => item.id === thread.head);
  return head?.receiptId;
}

function researchBusy(): boolean {
  return streaming || preparing || sendingRef.current || summaryRunningRef.current;
}

function threadForMessage(chat: ChatFile, messageId: string): string {
  for (const thread of chat.threads) {
    if (threadPath(chat, thread.id).some((message) => message.id === messageId)) {
      return thread.id;
    }
  }
  return openThreadRef.current;
}

async function researchSetup(model: ModelRef): Promise<{
  resolvedChoice: NonNullable<ReplyDeps["searchChoice"]>;
  ownSearchKey: boolean;
  helperSettings: ReturnType<typeof loadHelpers>;
  canSearch: boolean;
}> {
  const resolvedChoice = deps.searchChoice ?? deps.searchEngine ?? loadSearchChoice();
  const ownEngine = ownEngineOf(resolvedChoice);
  const ownSearchKey =
    deps.ownSearchKey ??
    (ownEngine === null ? false : await searchKeyStatus(ownEngine).catch(() => false));
  const helperSettings = loadHelpers();
  const catalog = toolCatalog();
  const canChat = researchCanSearch(
    model,
    catalog,
    resolvedChoice,
    ownSearchKey,
  );
  const canHelper = helperSettings.models.some((candidate) =>
    researchCanSearch(candidate, catalog, resolvedChoice, ownSearchKey),
  );
  return {
    resolvedChoice,
    ownSearchKey,
    helperSettings,
    canSearch: canChat || canHelper,
  };
}

function researchHost(): ToolHost {
  const unavailable = async (): Promise<never> => {
    throw new Error("That tool isn't available.");
  };
  return {
    list: async () => [],
    read: unavailable,
    write: unavailable,
    trash: unavailable,
    undoPut: async () => {},
    undoGet: async () => "",
    permission: async () => "deny",
    webFetch: (url) => webFetch(url),
    ownSearch: (engine, query) => webSearchOwn(engine, query),
  };
}

function finishResearchRun(): void {
  researchRunRef.current = null;
  setResearchLive(null);
  setStreaming(false);
  streamingRef.current = false;
  workspace.onBusy(false);
  workspace.onNeedsYou(false);
}

async function finalizeResearchStopped(messageId: string): Promise<void> {
  patchResearch(messageId, (info) => ({
    ...info,
    state: "stopped",
    parts: info.parts.map((part) =>
      part.state === "running" ? { ...part, state: "waiting" } : part,
    ),
  }));
  patchChat((chat) => ({
    ...chat,
    messages: chat.messages.map((message) =>
      message.id === messageId ? { ...message, text: "" } : message,
    ),
  }));
  finishResearchRun();
  try {
    await persist();
    workspace.ops.bumpLibrary();
  } catch {
    // The next save retries.
  }
}

async function startResearch(
  text: string,
  onStopped?: () => void,
): Promise<void> {
  if (streaming || preparing || sendingRef.current || summaryRunningRef.current) {
    onStopped?.();
    return;
  }
  if (text.trim().length === 0) return;
  setSendError(null);
  setSummaryUi(null);
  summaryRetryRef.current = null;
  const base = chatRef.current;
  const draft = draftBranchRef.current;
  const sentAt = deps.now();
  const userMessage: Message = {
    id: deps.newId(),
    role: "user",
    text,
    createdAt: sentAt,
    now: storedNowLine(new Date(sentAt), localTimeZone()),
  };
  const baseMainId = base.threads[0]?.id ?? "main";
  const firstMain =
    draft === null &&
    openThreadRef.current === baseMainId &&
    threadPath(base, baseMainId).length === 0;
  const baseThreadId = draft ? null : openThreadRef.current;
  const threadForModel = draft
    ? undefined
    : base.threads.find((item) => item.id === baseThreadId);
  if (!draft && !threadForModel) {
    onStopped?.();
    return;
  }
  const targetModel =
    draft?.model ?? threadForModel?.model ?? initialModel ?? PLACEHOLDER_MODEL;
  const pathBefore: Message[] = draft
    ? pathToMessage(base, draft.forkedFrom).map(toMessage)
    : threadPath(base, baseThreadId ?? "").map(toMessage);
  if (
    (targetModel.provider === "openrouter" ||
      targetModel.provider === "ollama" ||
      targetModel.provider === "ollama-cloud") &&
    !catalogReadyFor(targetModel)
  ) {
    activeModel.current = targetModel;
    setPreparing(true);
    const outcome = await waitForToolCatalog(targetModel);
    setPreparing(false);
    if (!aliveRef.current) return;
    if (outcome === "cancelled") {
      onStopped?.();
      return;
    }
  }
  sendingRef.current = true;
  let loadedMessages: Message[];
  try {
    loadedMessages = await loadMessagesForSend([...pathBefore, userMessage]);
  } catch (error: unknown) {
    sendingRef.current = false;
    setSendError(error instanceof Error ? error.message : "Missing image");
    onStopped?.();
    return;
  }
  let prepared: PreparedImages;
  try {
    prepared = await prepareImagesForSend(
      notesForModel(loadedMessages, targetModel),
      targetModel,
      {
        load: (sha256, ext) => attachmentGet(sha256, ext),
        put: (base64) => attachmentPut(base64),
      },
      encodeImageWithCanvas,
    );
  } catch (error: unknown) {
    sendingRef.current = false;
    setSendError(error instanceof Error ? error.message : "Couldn't prepare that image.");
    onStopped?.();
    return;
  }
  const refsAfterSend = new Map(prepared.refsById);
  refsAfterSend.delete(userMessage.id);
  const baseWithRefs = withPreparedImages(base, refsAfterSend);
  const storedUser: Message = {
    ...userMessage,
    ...(prepared.refsById.get(userMessage.id) === undefined
      ? {}
      : { images: prepared.refsById.get(userMessage.id) }),
  };
  const assistantId = deps.newId();
  let next: ChatFile;
  let threadId: string;
  if (draft) {
    next = commitBranch(baseWithRefs, draft, storedUser, threadName(text) || "branch");
    threadId = next.threads[next.threads.length - 1]!.id;
    setDraftState(null);
    setOpenThread(threadId);
    onThreadChange?.(threadId);
  } else {
    threadId = baseThreadId ?? openThreadRef.current;
    const thread = baseWithRefs.threads.find((item) => item.id === threadId);
    if (!thread) {
      sendingRef.current = false;
      onStopped?.();
      return;
    }
    const stored: ChatMessage = { ...storedUser, parentId: thread.head };
    next = {
      ...baseWithRefs,
      updatedAt: userMessage.createdAt,
      messages: [...baseWithRefs.messages, stored],
      threads: baseWithRefs.threads.map((item) =>
        item.id === threadId
          ? { ...item, head: stored.id, updatedAt: userMessage.createdAt }
          : item,
      ),
    };
  }
  if (firstMain && text.trim().length > 0) {
    const title = titleFromMessage(text);
    next = { ...next, title };
    workspace.onChatTitle(title);
  }
  const pricing = researchModelPricing(targetModel, {
    openRouterModels: toolCatalog().openRouterModels,
  });
  const placeholder: ChatMessage = {
    id: assistantId,
    parentId: null,
    role: "assistant",
    text: "",
    createdAt: sentAt,
    research: {
      question: text,
      state: "plan",
      limitCents: pricing === "known" ? RESEARCH_LIMIT_DEFAULT_CENTS : null,
      parts: [],
    },
  };
  next = appendAssistant(next, threadId, placeholder, sentAt);
  pendingScrollId.current = userMessage.id;
  pinnedUserId.current = userMessage.id;
  pinnedFinishedRef.current = false;
  spacerSettledRef.current = null;
  setSpacerSettled(false);
  cancelSpacerSettle();
  setDraft("");
  setQuotes([]);
  setAttachments([]);
  setAttachmentFiles([]);
  setEditing(null);
  setChat(next);
  sendingRef.current = false;

  const setup = await researchSetup(targetModel);
  if (!aliveRef.current) return;
  if (!setup.canSearch) {
    patchResearch(assistantId, (info) => ({ ...info, state: "failed", needsSearch: true }));
    try {
      await persist();
    } catch {
      // The next save retries.
    }
    return;
  }
  const active: ActiveResearchRun = {
    messageId: assistantId,
    cancelled: false,
    stopRequested: false,
    writeNow: false,
    listeners: new Set(),
    spend: null,
    pages: new Set(),
  };
  researchRunRef.current = active;
  activeThread.current = threadId;
  activeMessage.current = assistantId;
  activeModel.current = targetModel;
  finished.current = false;
  clearStreamSchedule();
  streamPendingText.current = "";
  streamPendingReasoning.current = "";
  streamRoundText.current = "";
  setStats({ requestBytes: null, headMs: null });
  setUsage(null);
  setWordCount(0);
  updateLiveRounds([]);
  helperSnapshotsRef.current = new Map();
  setStreaming(true);
  streamingRef.current = true;
  workspace.onBusy(true);
  workspace.onChatActive();
  const tracked: ReplyDeps["send"] = (request, onEvent) => {
    activeSendIds.current.add(request.sendId);
    let promise: Promise<void>;
    try {
      promise = deps.send(request, onEvent);
    } catch (error: unknown) {
      activeSendIds.current.delete(request.sendId);
      throw error;
    }
    return promise.finally(() => {
      activeSendIds.current.delete(request.sendId);
    });
  };
  let planBaseChat = chatRef.current;
  let chosenSummary = summaryForMessages(planBaseChat.summaries, prepared.messages);
  if (!summaryRunningRef.current) {
    const limit = contextWindowFor(targetModel, toolCatalog().openRouterModels);
    const estimated = estimateNextPromptTokens({
      chat: planBaseChat,
      pathMessages: prepared.messages,
      newMessage: userMessage,
      ...(chosenSummary === undefined ? {} : { summary: chosenSummary }),
    });
    if (shouldSummarize(estimated, limit)) {
      const outcome = await runSummary({
        baseChat: planBaseChat,
        model: targetModel,
        pathMessages: prepared.messages,
        newMessageId: userMessage.id,
        manual: false,
        retry: () => {
          void retryResearch(assistantId);
        },
      });
      if (!aliveRef.current) return;
      if (outcome.kind === "failed" || outcome.kind === "stopped") {
        if (outcome.kind === "failed") {
          patchResearch(assistantId, (info) => ({ ...info, state: "failed" }));
        }
        finishResearchRun();
        return;
      }
      if (outcome.kind === "ok") {
        planBaseChat = outcome.chat;
        chosenSummary = outcome.summary;
      } else if (outcome.kind === "skipped" && outcome.chat !== undefined) {
        planBaseChat = outcome.chat;
      }
    }
  }
  const planEffort =
    draft !== null
      ? draft.effort
      : catalogReadyFor(targetModel)
        ? effortForModelChange(
            threadForModel?.effort,
            targetModel,
            effortCatalog(),
          )
        : undefined;
  const planConversationInput = planConversation({
    id: planBaseChat.id,
    title: planBaseChat.title,
    model: targetModel,
    messages: prepared.messages,
    ...(planEffort === undefined ? {} : { effort: planEffort }),
    ...(chosenSummary === undefined
      ? {}
      : {
          summary: {
            id: chosenSummary.id,
            upTo: chosenSummary.upTo,
            text: chosenSummary.text,
            beforeTokens: chosenSummary.beforeTokens,
            afterTokens: chosenSummary.afterTokens,
          },
        }),
  });
  const planSession = createReplySession(planConversationInput, {
    ...deps,
    send: tracked,
    searchChoice: setup.resolvedChoice,
    ownSearchKey: setup.ownSearchKey,
    isCancelled: () => active.cancelled || active.stopRequested || !aliveRef.current,
  });
  let planText = "";
  let planReceipt: Receipt;
  try {
    for (;;) {
      const step = await planSession.next();
      if (step.done) {
        planReceipt = step.value;
        break;
      }
      if (step.value.type === "text") planText += step.value.text;
    }
  } catch (error: unknown) {
    planReceipt = active.cancelled || active.stopRequested
      ? planSession.stop(deps.now())
      : planSession.fail(error, deps.now());
  }
  if (!aliveRef.current) return;
  if (active.cancelled || active.stopRequested) {
    const marked: Receipt = { ...planReceipt, research: "plan" };
    patchChat((chat) => ({
      ...chat,
      updatedAt: deps.now(),
      receipts: { ...chat.receipts, [marked.id]: marked },
    }));
    if (msgResearch(assistantId)?.planReceiptId === undefined) {
      patchResearch(assistantId, (info) => ({
        ...info,
        state: "cancelled",
        planReceiptId: marked.id,
      }));
    }
    finishResearchRun();
    try {
      await persist();
      workspace.ops.bumpLibrary();
    } catch {
      // The next save retries.
    }
    return;
  }
  const marked: Receipt = { ...planReceipt, research: "plan" };
  if (planReceipt.response.error !== undefined) {
    patchChat((chat) => ({
      ...chat,
      updatedAt: deps.now(),
      receipts: { ...chat.receipts, [marked.id]: marked },
      messages: chat.messages.map((message) =>
        message.id === assistantId && message.research !== undefined
          ? {
              ...message,
              research: {
                ...message.research,
                state: "failed",
                planReceiptId: marked.id,
              },
            }
          : message,
      ),
    }));
    finishResearchRun();
    try {
      await persist();
    } catch {
      // The next save retries.
    }
    return;
  }
  const questions = parsePlanQuestions(planText, text);
  const parts: ResearchPart[] = questions.map((question) => ({
    id: deps.newId(),
    question,
    state: "waiting",
    pages: 0,
  }));
  const updated = patchChat((chat) => ({
    ...chat,
    updatedAt: deps.now(),
    receipts: { ...chat.receipts, [marked.id]: marked },
    messages: chat.messages.map((message) =>
      message.id === assistantId && message.research !== undefined
        ? {
            ...message,
            research: {
              ...message.research,
              state: "plan",
              planReceiptId: marked.id,
              parts,
            },
          }
        : message,
    ),
  }));
  finishResearchRun();
  setSelectedReceiptId(marked.id);
  workspace.onChatReceipt({
    receipt: marked,
    replyNumber: 1,
    replyTime: sentAt,
    chatTotal: costTotals(updated.messages, updated.receipts),
    chatTotalTitle: costTotalTitle(updated.messages, updated.receipts),
    threadName: null,
    prefixReasons: [],
  });
  workspace.onChatActive();
  try {
    await persist();
    workspace.ops.bumpLibrary();
  } catch {
    // The next save retries.
  }
  activeThread.current = threadId;
  activeMessage.current = assistantId;
  void maybeNameChat(updated, marked, assistantId);
}

function msgResearch(messageId: string): ResearchInfo | undefined {
  return chatRef.current.messages.find((message) => message.id === messageId)?.research;
}

function cancelResearchPlan(messageId: string, returnToBox = true): void {
  const message = chatRef.current.messages.find((item) => item.id === messageId);
  if (message?.research === undefined || message.research.state !== "plan") return;
  const question = message.research.question;
  patchResearch(messageId, (info) => ({ ...info, state: "cancelled" }));
  if (returnToBox && draft.trim().length === 0) setDraft(question);
  void persist();
}

function updateResearchQuestion(messageId: string, partId: string, text: string): void {
  patchResearch(messageId, (info) => ({
    ...info,
    parts: info.parts.map((part) =>
      part.id === partId && part.state !== "done"
        ? { ...part, question: text }
        : part,
    ),
  }));
}

function removeResearchPart(messageId: string, partId: string): void {
  patchResearch(messageId, (info) => {
    const part = info.parts.find((item) => item.id === partId);
    const receiptId = partReceiptId(chatRef.current, part);
    const next: ResearchInfo = {
      ...info,
      parts: info.parts.filter((item) => item.id !== partId),
    };
    return receiptId === undefined ? next : addEarlierReceiptIds(next, [receiptId]);
  });
}

function addResearchPart(messageId: string): void {
  patchResearch(messageId, (info) => {
    if (info.parts.length >= RESEARCH_MAX_QUESTIONS) return info;
    return {
      ...info,
      parts: [
        ...info.parts,
        { id: deps.newId(), question: "", state: "waiting" as const, pages: 0 },
      ],
    };
  });
}

function setResearchLimit(messageId: string, cents: number | null): void {
  patchResearch(messageId, (info) => ({ ...info, limitCents: cents }));
}

function storeHelperThreadFor(
  update: HelperUpdate,
  helperOf: { threadId: string; messageId: string },
): void {
  storeResearchHelper(update, helperOf);
}

function gatherResearchEntries(
  chat: ChatFile,
  message: ChatMessage,
  threadId: string,
): Array<{
  question: string;
  findings: string;
  data: ReturnType<typeof helperResearchData>;
  receipt?: Receipt;
}> {
  const entries: Array<{
    question: string;
    findings: string;
    data: ReturnType<typeof helperResearchData>;
    receipt?: Receipt;
  }> = [];
  const seenThreads = new Set<string>();
  const addPart = (part: ResearchPart): void => {
    if (part.threadId === undefined || seenThreads.has(part.threadId)) return;
    seenThreads.add(part.threadId);
    const thread = chat.threads.find((item) => item.id === part.threadId);
    const head = thread === undefined ? undefined : chat.messages.find((m) => m.id === thread.head);
    if (head === undefined) return;
    const findings = head.text;
    if (findings.trim().length === 0) return;
    const receipt = head.receiptId === undefined ? undefined : chat.receipts[head.receiptId];
    const data = helperResearchData({
      findings,
      rounds: head.rounds ?? [],
      ...(receipt === undefined ? {} : { receipt }),
    });
    entries.push({
      question: part.question,
      findings,
      data,
      ...(receipt === undefined ? {} : { receipt }),
    });
  };
  // Earlier research replies in this thread contribute findings to a continued report.
  const path = threadPath(chat, threadId);
  const currentIndex = path.findIndex((item) => item.id === message.id);
  for (const [index, item] of path.entries()) {
    if (currentIndex !== -1 && index >= currentIndex) break;
    if (item.role !== "assistant" || item.research === undefined) continue;
    const earlierReceipt =
      item.receiptId === undefined ? undefined : chat.receipts[item.receiptId];
    if (earlierReceipt === undefined || item.research.state !== "done") continue;
    for (const part of item.research.parts) {
      if (part.state === "done") addPart(part);
    }
  }
  for (const part of message.research?.parts ?? []) addPart(part);
  return entries;
}

function pushResearchLive(
  active: ActiveResearchRun,
  spent: ReturnType<typeof createResearchSpend>,
  partsText: Record<string, string>,
): void {
  setResearchLive({
    messageId: active.messageId,
    spentCents: spent.spentCents,
    atLeast: spent.atLeast,
    pages: active.pages.size,
    ...(active.writeNow ? { writeNow: true } : {}),
    partsText: { ...partsText },
  });
}

async function executeResearch(messageId: string): Promise<void> {
  if (researchRunRef.current !== null) return;
  if (researchBusy()) return;
  const initialChat = chatRef.current;
  const message = initialChat.messages.find((item) => item.id === messageId);
  if (message?.research === undefined) return;
  const threadId = threadForMessage(initialChat, messageId);
  const thread = initialChat.threads.find((item) => item.id === threadId);
  if (thread === undefined) return;
  const model = thread.model;
  const active: ActiveResearchRun = {
    messageId,
    cancelled: false,
    stopRequested: false,
    writeNow: false,
    listeners: new Set(),
    spend: null,
    pages: new Set(),
  };
  // Claim the run before the first await so a quick double press runs once.
  researchRunRef.current = active;
  const release = (): void => {
    if (researchRunRef.current === active) researchRunRef.current = null;
  };
  const setup = await researchSetup(model);
  if (!aliveRef.current) {
    release();
    return;
  }
  if (!setup.canSearch) {
    release();
    patchResearch(messageId, (info) => ({ ...info, state: "failed", needsSearch: true }));
    try {
      await persist();
    } catch {
      // The next save retries.
    }
    return;
  }
  const catalog = { openRouterModels: toolCatalog().openRouterModels };
  const pricing = researchModelPricing(model, catalog);
  const limitCents =
    pricing === "known"
      ? (message.research.limitCents ?? RESEARCH_LIMIT_DEFAULT_CENTS)
      : null;
  const maxPages = pricing === "none" ? RESEARCH_MAX_PAGES_NO_PRICE : RESEARCH_MAX_PAGES;
  const seed = researchSpentForMessage(initialChat, message, catalog);
  const reportEstimate = researchReportEstimateCents(model, catalog);
  if (
    limitCents !== null &&
    (message.research.state === "plan" || message.research.state === "stopped") &&
    seed.cents + reportEstimate >= limitCents
  ) {
    release();
    return;
  }
  let parts: ResearchPart[] = message.research.parts.map((part) =>
    part.state === "done" ? { ...part } : { ...part, state: "waiting" as const },
  );
  const spend = createResearchSpend({
    limitCents,
    reportEstimateCents: reportEstimate,
    initialSpentCents: seed.cents,
    initialAtLeast: seed.atLeast,
    catalog,
  });
  active.spend = spend;
  const partsText: Record<string, string> = {};
  for (const part of parts) {
    partsText[part.id] =
      part.state === "done" ? `${part.pages} pages` : "waiting";
  }
  activeThread.current = threadId;
  activeMessage.current = messageId;
  activeModel.current = model;
  finished.current = false;
  clearStreamSchedule();
  streamPendingText.current = "";
  streamPendingReasoning.current = "";
  streamRoundText.current = "";
  setStats({ requestBytes: null, headMs: null });
  setUsage(null);
  setWordCount(0);
  setUndoError(null);
  updateLiveRounds([]);
  helperSnapshotsRef.current = new Map();
  patchResearch(messageId, (info) => {
    const { hitLimit: _hitLimit, needsSearch: _needsSearch, ...rest } = info;
    return {
      ...rest,
      state: "running",
      limitCents,
      parts,
    };
  });
  setStreaming(true);
  streamingRef.current = true;
  workspace.onBusy(true);
  workspace.onChatActive();
  pushResearchLive(active, spend, partsText);
  const tracked: ReplyDeps["send"] = (request, onEvent) => {
    activeSendIds.current.add(request.sendId);
    let promise: Promise<void>;
    try {
      promise = deps.send(request, onEvent);
    } catch (error: unknown) {
      activeSendIds.current.delete(request.sendId);
      throw error;
    }
    return promise.finally(() => {
      activeSendIds.current.delete(request.sendId);
    });
  };
  const webHost = researchHost();
  const childDeps: ReplyDeps = {
    now: deps.now,
    sleep: deps.sleep,
    newId: deps.newId,
    send: tracked,
    tools: webHost,
    searchChoice: setup.resolvedChoice,
    ownSearchKey: setup.ownSearchKey,
    isCancelled: () => active.cancelled || active.stopRequested || !aliveRef.current,
    subscribeCancel: (listener) => {
      active.listeners.add(listener);
      return () => {
        active.listeners.delete(listener);
      };
    },
    onCallReceipt: () => {
      pushResearchLive(active, spend, partsText);
    },
    helpers: {
      on: setup.helperSettings.on,
      models: setup.helperSettings.models,
      catalog: toolCatalog(),
    },
  };
  const partsToRun = parts
    .filter((part) => part.state !== "done")
    .map((part) => ({ id: part.id, question: part.question }));
  if (partsToRun.length > 0) {
    await runResearchParts({
      parent: { id: initialChat.id, title: initialChat.title, model, messages: [] },
      question: message.research.question,
      date: deps.now().slice(0, 10),
      parts: partsToRun,
      deps: childDeps,
      spend,
      pages: active.pages,
      maxPages,
      mayStart: () =>
        !active.cancelled && !active.stopRequested && !active.writeNow,
      onPartStart: (partId, prepared) => {
        const oldPart = parts.find((part) => part.id === partId);
        const oldReceiptId = partReceiptId(chatRef.current, oldPart);
        parts = parts.map((part) =>
          part.id === partId
            ? { ...part, state: "running" as const, threadId: prepared.initial.threadId }
            : part,
        );
        partsText[partId] = "searching";
        storeHelperThreadFor(prepared.initial, { threadId, messageId });
        patchResearch(messageId, (info) => {
          const withParts: ResearchInfo = { ...info, parts };
          return oldReceiptId === undefined
            ? withParts
            : addEarlierReceiptIds(withParts, [oldReceiptId]);
        });
        pushResearchLive(active, spend, partsText);
      },
      onPartUpdate: (partId, update) => {
        const pages = helperPagesFromRounds(update.rounds);
        parts = parts.map((part) =>
          part.id === partId
            ? { ...part, threadId: update.threadId, pages }
            : part,
        );
        let status = "searching";
        if (update.state === "running") {
          if (update.lastVerb !== undefined) {
            const verb = update.lastVerb.toLowerCase();
            status =
              verb === "reading" && pages > 0 ? `reading page ${pages}` : verb;
          }
        } else if (update.state === "done") {
          status = `${pages} pages`;
        } else if (update.state === "error") {
          status = "error";
        } else {
          status = "stopped";
        }
        partsText[partId] = status;
        patchResearch(messageId, (info) => ({ ...info, parts }));
        pushResearchLive(active, spend, partsText);
      },
      onPartEnd: (partId, outcome) => {
        const state =
          outcome.state === "done"
            ? outcome.limitStopped === true
              ? ("unfinished" as const)
              : ("done" as const)
            : outcome.state === "stopped"
              ? ("waiting" as const)
              : ("error" as const);
        const pages = helperPagesFromRounds(outcome.update.rounds);
        parts = parts.map((part) =>
          part.id === partId
            ? { ...part, state, threadId: outcome.update.threadId, pages }
            : part,
        );
        partsText[partId] =
          state === "done"
            ? `${pages} pages`
            : state === "error"
              ? "error"
              : state === "unfinished"
                ? "not finished"
                : "waiting";
        storeHelperThreadFor(outcome.update, { threadId, messageId });
        patchResearch(messageId, (info) => ({ ...info, parts }));
        pushResearchLive(active, spend, partsText);
        if (entryRef.current?.path != null) {
          void persist().catch(() => {});
        }
      },
    });
  }
  if (!aliveRef.current) {
    release();
    return;
  }
  if (active.cancelled || active.stopRequested) {
    await finalizeResearchStopped(messageId);
    return;
  }
  const chatNow = chatRef.current;
  const currentMessage =
    chatNow.messages.find((item) => item.id === messageId) ?? message;
  const entries = gatherResearchEntries(chatNow, currentMessage, threadId);
  if (entries.length === 0) {
    parts = parts.map((part) =>
      part.state === "done" ? part : { ...part, state: "unfinished" as const },
    );
    patchResearch(messageId, (info) => {
      const { hitLimit: _hitLimit, ...rest } = info;
      return { ...rest, state: "failed", parts };
    });
    finishResearchRun();
    try {
      await persist();
      workspace.ops.bumpLibrary();
    } catch {
      // The next save retries.
    }
    return;
  }
  parts = parts.map((part) =>
    part.state === "done" ? part : { ...part, state: "unfinished" as const },
  );
  const hitLimit =
    limitCents !== null &&
    spend.limitHit &&
    parts.some((part) => part.state === "unfinished");
  patchChat((chat) => ({
    ...chat,
    updatedAt: deps.now(),
    messages: chat.messages.map((item) =>
      item.id === messageId && item.research !== undefined
        ? {
            ...item,
            text: "",
            research: (() => {
              const { hitLimit: _hitLimit, ...rest } = item.research;
              return {
                ...rest,
                state: "writing",
                parts,
                ...(hitLimit ? { hitLimit: true as const } : {}),
              };
            })(),
          }
        : item,
    ),
  }));
  pushResearchLive(active, spend, partsText);
  const merged = mergePartSources(entries.map((entry) => entry.data));
  const rewrittenParts = entries.map((entry, index) => ({
    question: entry.question,
    findings: rewriteHelperFindings({
      findings: entry.findings,
      part: entry.data,
      map: merged.maps[index] ?? [],
      ...(entry.receipt === undefined ? {} : { receipt: entry.receipt }),
    }),
  }));
  const reportInput = buildReportInput({
    question: message.research.question,
    parts: rewrittenParts,
    sources: merged.sources,
    model,
    catalog: { openRouterModels: toolCatalog().openRouterModels },
  });
  const reportMessageId = deps.newId();
  const reportEffort = catalogReadyFor(model)
    ? effortForModelChange(thread.effort, model, effortCatalog())
    : undefined;
  const reportConversationInput = reportConversation({
    id: chatNow.id,
    title: chatNow.title,
    model,
    messageId: reportMessageId,
    createdAt: deps.now(),
    text: reportInput,
    ...(reportEffort === undefined ? {} : { effort: reportEffort }),
  });
  const reportSession = createReplySession(reportConversationInput, {
    ...deps,
    send: tracked,
    isCancelled: () => active.cancelled || active.stopRequested || !aliveRef.current,
  });
  active.reportSession = reportSession;
  let reportText = "";
  let reportReceipt: Receipt;
  try {
    for (;;) {
      if (active.cancelled || active.stopRequested) {
        reportReceipt = reportSession.stop(deps.now());
        break;
      }
      let wake: (() => void) | null = null;
      const stopSignal = new Promise<{ kind: "stop" }>((resolve) => {
        wake = () => resolve({ kind: "stop" });
        if (active.cancelled || active.stopRequested) resolve({ kind: "stop" });
      });
      active.wakeReport = () => wake?.();
      const raced = await Promise.race([
        reportSession.next().then((step) => ({ kind: "next" as const, step })),
        stopSignal,
      ]);
      active.wakeReport = undefined;
      if (raced.kind === "stop" || active.cancelled || active.stopRequested) {
        reportReceipt = reportSession.stop(deps.now());
        break;
      }
      if (raced.step.done) {
        reportReceipt = raced.step.value;
        break;
      }
      if (raced.step.value.type === "text") {
        reportText += raced.step.value.text;
        streamRoundText.current = reportText;
        streamPendingText.current += raced.step.value.text;
        scheduleStreamFlush();
      }
    }
  } catch (error: unknown) {
    reportReceipt =
      active.cancelled || active.stopRequested
        ? reportSession.stop(deps.now())
        : reportSession.fail(error, deps.now());
  }
  flushStream();
  active.reportSession = null;
  active.wakeReport = undefined;
  if (!aliveRef.current) {
    release();
    return;
  }
  if (active.cancelled || active.stopRequested) {
    patchChat((chat) => ({
      ...chat,
      updatedAt: deps.now(),
      receipts: { ...chat.receipts, [reportReceipt.id]: reportReceipt },
      messages: chat.messages.map((item) => {
        if (item.id !== messageId || item.research === undefined) return item;
        const { receiptId: _receiptId, ...rest } = item;
        return {
          ...rest,
          text: "",
          research: addEarlierReceiptIds(item.research, [reportReceipt.id]),
        };
      }),
    }));
    await finalizeResearchStopped(messageId);
    return;
  }
  if (reportReceipt.response.error !== undefined) {
    const failed = patchChat((chat) => ({
      ...chat,
      updatedAt: deps.now(),
      receipts: { ...chat.receipts, [reportReceipt.id]: reportReceipt },
      messages: chat.messages.map((item) =>
        item.id === messageId && item.research !== undefined
          ? {
              ...item,
              text: reportText,
              receiptId: reportReceipt.id,
              research: { ...item.research, state: "failed", parts },
            }
          : item,
      ),
    }));
    setSelectedReceiptId(reportReceipt.id);
    const selectedPath = threadPath(failed, threadId).map((item) => toMessage(item));
    workspace.onChatReceipt(selectionFor(failed, selectedPath, reportReceipt.id));
    workspace.onReplyFinished(reportReceipt.id);
    finishResearchRun();
    try {
      await persist();
      workspace.ops.bumpLibrary();
    } catch {
      // The next save retries.
    }
    return;
  }
  const final = finalizeReport(reportText, merged.sources);
  const completed = patchChat((chat) => ({
    ...chat,
    updatedAt: reportReceipt.finishedAt ?? deps.now(),
    receipts: { ...chat.receipts, [reportReceipt.id]: reportReceipt },
    messages: chat.messages.map((item) =>
      item.id === messageId && item.research !== undefined
        ? {
            ...item,
            text: final.text,
            receiptId: reportReceipt.id,
            ...(final.citations.length === 0 ? {} : { citations: final.citations }),
            ...(final.sources.length === 0 ? {} : { sources: final.sources }),
            research: { ...item.research, state: "done", parts },
          }
        : item,
    ),
  }));
  setSelectedReceiptId(reportReceipt.id);
  const selectedPath = threadPath(completed, threadId).map((item) => toMessage(item));
  workspace.onChatReceipt(selectionFor(completed, selectedPath, reportReceipt.id));
  workspace.onReplyFinished(reportReceipt.id);
  recordModelUse(model, reportReceipt);
  finishResearchRun();
  try {
    await persist();
    workspace.ops.bumpLibrary();
  } catch {
    // The next save retries.
  }
}

function startResearchRun(messageId: string): void {
  if (researchBusy()) return;
  const message = chatRef.current.messages.find((item) => item.id === messageId);
  if (message?.research === undefined) return;
  if (message.research.state !== "plan" && message.research.state !== "stopped") {
    return;
  }
  const filtered = message.research.parts
    .map((part) => ({ ...part, question: part.question.trim() }))
    .filter((part) => part.question.length > 0);
  if (filtered.length === 0) return;
  patchResearch(messageId, (info) => ({ ...info, parts: filtered }));
  void executeResearch(messageId);
}

function writeResearchNow(): void {
  const active = researchRunRef.current;
  if (active === null) return;
  active.writeNow = true;
  active.spend?.setWriteNow();
  const live = { ...active };
  const spend = active.spend;
  if (spend !== null) {
    setResearchLive((current) =>
      current === null
        ? null
        : {
            ...current,
            spentCents: spend.spentCents,
            atLeast: spend.atLeast,
            pages: live.pages.size,
            writeNow: true,
          },
    );
  }
}

function stopResearchRun(): void {
  const active = researchRunRef.current;
  if (active === null) return;
  active.stopRequested = true;
  active.cancelled = true;
  for (const listener of [...active.listeners]) listener();
  for (const sendId of [...activeSendIds.current]) void cancelSend(sendId);
  active.wakeReport?.();
}

function retryResearch(messageId: string): void {
  if (researchBusy()) return;
  const message = chatRef.current.messages.find((item) => item.id === messageId);
  if (message?.research === undefined) return;
  if (message.research.parts.length === 0) {
    // The plan call failed: rerun it from the same user message.
    const current = chatRef.current;
    const threadId = threadForMessage(current, messageId);
    const thread = current.threads.find((item) => item.id === threadId);
    if (thread === undefined) return;
    const path = threadPath(current, threadId);
    const index = path.findIndex((item) => item.id === messageId);
    const lastUser = [...path.slice(0, index < 0 ? path.length : index)]
      .reverse()
      .find((item) => item.role === "user");
    if (lastUser === undefined) return;
    const oldPlanId = message.research.planReceiptId;
    patchResearch(messageId, (info) => {
      const {
        planReceiptId: _planReceiptId,
        hitLimit: _hitLimit,
        needsSearch: _needsSearch,
        ...rest
      } = info;
      const next: ResearchInfo = { ...rest, state: "plan", parts: [] };
      return oldPlanId === undefined
        ? next
        : addEarlierReceiptIds(next, [oldPlanId]);
    });
    void rerunPlanOnly(messageId, threadId, lastUser.text, thread.model);
    return;
  }
  patchChat((current) => ({
    ...current,
    updatedAt: deps.now(),
    messages: current.messages.map((item) => {
      if (item.id !== messageId || item.research === undefined) return item;
      const { receiptId: oldReceiptId, ...withoutReceipt } = item;
      const { hitLimit: _hitLimit, needsSearch: _needsSearch, ...rest } = item.research;
      const nextInfo: ResearchInfo = {
        ...rest,
        state: "running",
        parts: rest.parts.map((part) =>
          part.state === "done" ? part : { ...part, state: "waiting" as const },
        ),
      };
      return {
        ...withoutReceipt,
        text: "",
        research: addEarlierReceiptIds(nextInfo, [oldReceiptId]),
      };
    }),
  }));
  void executeResearch(messageId);
}

async function rerunPlanOnly(
  messageId: string,
  threadId: string,
  text: string,
  model: ModelRef,
): Promise<void> {
  if (researchRunRef.current !== null) return;
  if (researchBusy()) return;
  const active: ActiveResearchRun = {
    messageId,
    cancelled: false,
    stopRequested: false,
    writeNow: false,
    listeners: new Set(),
    spend: null,
    pages: new Set(),
  };
  // Claim the run before the first await so a quick double press runs once.
  researchRunRef.current = active;
  const release = (): void => {
    if (researchRunRef.current === active) researchRunRef.current = null;
  };
  const setup = await researchSetup(model);
  if (!aliveRef.current) {
    release();
    return;
  }
  if (!setup.canSearch) {
    release();
    patchResearch(messageId, (info) => ({ ...info, state: "failed", needsSearch: true }));
    try {
      await persist();
    } catch {
      // The next save retries.
    }
    return;
  }
  const chart = chatRef.current;
  const assistantId = messageId;
  activeThread.current = threadId;
  activeMessage.current = assistantId;
  activeModel.current = model;
  setStreaming(true);
  streamingRef.current = true;
  workspace.onBusy(true);
  const tracked: ReplyDeps["send"] = (request, onEvent) => {
    activeSendIds.current.add(request.sendId);
    let promise: Promise<void>;
    try {
      promise = deps.send(request, onEvent);
    } catch (error: unknown) {
      activeSendIds.current.delete(request.sendId);
      throw error;
    }
    return promise.finally(() => {
      activeSendIds.current.delete(request.sendId);
    });
  };
  void text;
  const thread = chart.threads.find((item) => item.id === threadId);
  if (thread === undefined) {
    finishResearchRun();
    return;
  }
  const pathMessages = threadPath(chart, threadId)
    .filter((item) => item.id !== assistantId)
    .map(toMessage);
  const prepared = await loadMessagesForSend(pathMessages).catch(() => pathMessages);
  const rerunEffort = catalogReadyFor(model)
    ? effortForModelChange(thread.effort, model, effortCatalog())
    : undefined;
  const conversation = planConversation({
    id: chart.id,
    title: chart.title,
    model,
    messages: prepared,
    ...(rerunEffort === undefined ? {} : { effort: rerunEffort }),
  });
  const session = createReplySession(conversation, {
    ...deps,
    send: tracked,
    searchChoice: setup.resolvedChoice,
    ownSearchKey: setup.ownSearchKey,
    isCancelled: () => active.cancelled || active.stopRequested,
  });
  let planText = "";
  let receipt: Receipt;
  try {
    for (;;) {
      const step = await session.next();
      if (step.done) {
        receipt = step.value;
        break;
      }
      if (step.value.type === "text") planText += step.value.text;
    }
  } catch (error: unknown) {
    receipt =
      active.cancelled || active.stopRequested
        ? session.stop(deps.now())
        : session.fail(error, deps.now());
  }
  if (!aliveRef.current) {
    finishResearchRun();
    return;
  }
  if (active.cancelled || active.stopRequested) {
    const marked: Receipt = { ...receipt, research: "plan" };
    patchChat((chat) => ({
      ...chat,
      updatedAt: deps.now(),
      receipts: { ...chat.receipts, [marked.id]: marked },
    }));
    patchResearch(messageId, (info) => ({
      ...info,
      state: "cancelled",
      planReceiptId: marked.id,
    }));
    finishResearchRun();
    try {
      await persist();
      workspace.ops.bumpLibrary();
    } catch {
      // The next save retries.
    }
    return;
  }
  const marked: Receipt = { ...receipt, research: "plan" };
  if (receipt.response.error !== undefined) {
    patchChat((chat) => ({
      ...chat,
      updatedAt: deps.now(),
      receipts: { ...chat.receipts, [marked.id]: marked },
      messages: chat.messages.map((item) =>
        item.id === assistantId && item.research !== undefined
          ? { ...item, research: { ...item.research, state: "failed", planReceiptId: marked.id } }
          : item,
      ),
    }));
    finishResearchRun();
    try {
      await persist();
      workspace.ops.bumpLibrary();
    } catch {
      // The next save retries.
    }
    return;
  }
  const questions = parsePlanQuestions(planText, text);
  const parts: ResearchPart[] = questions.map((question) => ({
    id: deps.newId(),
    question,
    state: "waiting",
    pages: 0,
  }));
  const updated = patchChat((chat) => ({
    ...chat,
    updatedAt: deps.now(),
    receipts: { ...chat.receipts, [marked.id]: marked },
    messages: chat.messages.map((item) => {
      if (item.id !== assistantId || item.research === undefined) return item;
      const { hitLimit: _hitLimit, needsSearch: _needsSearch, ...rest } = item.research;
      return {
        ...item,
        research: { ...rest, state: "plan", planReceiptId: marked.id, parts },
      };
    }),
  }));
  finishResearchRun();
  try {
    await persist();
    workspace.ops.bumpLibrary();
  } catch {
    // The next save retries.
  }
  void maybeNameChat(updated, marked, assistantId);
}

function continueResearch(previousMessageId: string): void {
  if (researchBusy()) return;
  const chat = chatRef.current;
  const previous = chat.messages.find((item) => item.id === previousMessageId);
  if (previous?.research === undefined) return;
  const unfinished = previous.research.parts.filter(
    (part) => part.state !== "done" && part.question.trim().length > 0,
  );
  if (unfinished.length === 0) return;
  const threadId = threadForMessage(chat, previousMessageId);
  const thread = chat.threads.find((item) => item.id === threadId);
  if (thread === undefined) return;
  const sentAt = deps.now();
  const userMessage: ChatMessage = {
    id: deps.newId(),
    parentId: thread.head,
    role: "user",
    text: "Continue the research with $1.00 more.",
    createdAt: sentAt,
    now: storedNowLine(new Date(sentAt), localTimeZone()),
  };
  const newThreadId = threadForMessage(chat, previousMessageId);
  const newAssistantId = deps.newId();
  const newAssistant: ChatMessage = {
    id: newAssistantId,
    parentId: userMessage.id,
    role: "assistant",
    text: "",
    createdAt: sentAt,
    research: {
      question: previous.research.question,
      state: "running",
      limitCents:
        previous.research.limitCents === null
          ? null
          : previous.research.limitCents + 100,
      parts: unfinished.map((part) => ({
        id: deps.newId(),
        question: part.question,
        state: "waiting" as const,
        pages: 0,
      })),
    },
  };
  patchChat((current) => ({
    ...current,
    updatedAt: sentAt,
    messages: [...current.messages, userMessage, newAssistant],
    threads: current.threads.map((item) =>
      item.id === newThreadId
        ? { ...item, head: newAssistantId, updatedAt: sentAt }
        : item,
    ),
  }));
  void (async () => {
    try {
      await persist();
      workspace.ops.bumpLibrary();
    } catch {
      // The next save retries.
    }
    await executeResearch(newAssistantId);
  })();
}

async function saveResearchDocument(messageId: string): Promise<void> {
  const chat = chatRef.current;
  const message = chat.messages.find((item) => item.id === messageId);
  if (message?.research === undefined || message.text.trim().length === 0) return;
  const withMarks = insertCitationMarks(message.text, message.citations ?? []);
  const plainMarks = withMarks.replace(/\[(\d+)\]\(grapple-cite:\1\)/g, "[$1]");
  const sources = message.sources ?? [];
  const sourceText =
    sources.length === 0
      ? ""
      : `\n\nSources\n\n${sources
          .map((source, index) =>
            source.title !== undefined && source.title.length > 0
              ? `${index + 1}. ${source.title} — ${source.url}`
              : `${index + 1}. ${source.url}`,
          )
          .join("\n")}`;
  const markdown = `${plainMarks}${sourceText}\n`;
  const headingLine =
    message.text
      .split(/\r?\n/)
      .find((line) => /^#{1,6}\s+/.test(line)) ?? "";
  const heading =
    headingLine
      .replace(/^#{1,6}\s+/, "")
      .replace(/\[(\d+)\]\([^)]*\)/g, "")
      .replace(/[*_`]/g, "")
      .trim() || "Research report";
  const baseName = fileNameForTitle(heading);
  let root: string;
  try {
    root = usesOwnFolder()
      ? await plannedToolRootFor(chatRef.current)
      : projectDirFor();
    if (usesOwnFolder()) {
      const plan = await planFirstMove(chatRef.current, root);
      if (plan !== null) {
        const moved = await moveChatIntoFolder(plan, workspace.ops);
        if (moved !== null) root = moved;
      }
    }
  } catch {
    setSendError("Couldn't find where to save the document.");
    return;
  }
  let entries: Array<{ name: string }>;
  try {
    entries = await libraryList(root);
  } catch {
    setSendError("Couldn't save this document.");
    return;
  }
  const existingNames = new Set(entries.map((entry) => entry.name.toLowerCase()));
  let name = `${baseName}.docx`;
  let counter = 2;
  while (existingNames.has(name.toLowerCase())) {
    name = `${baseName} ${counter}.docx`;
    counter += 1;
  }
  try {
    const bytes = await buildDocument("docx", markdown, heading);
    const path = root.length > 0 ? `${root}/${name}` : name;
    await libraryPutBytes(path, bytesToBase64(bytes));
    const current = chatRef.current;
    const threadId = threadForMessage(current, messageId);
    const made = current.made ?? [];
    patchChat((c) => ({
      ...c,
      updatedAt: deps.now(),
      ...(made.some((item) => item.path === path)
        ? {}
        : {
            made: [
              ...made,
              { path, threadId, messageId },
            ],
          }),
    }));
    workspace.ops.bumpLibrary();
    await persist();
  } catch {
    setSendError("Couldn't save this document.");
  }
}

  return {
    startResearch,
    cancelResearchPlan,
    updateResearchQuestion,
    removeResearchPart,
    addResearchPart,
    setResearchLimit,
    startResearchRun,
    writeResearchNow,
    stopResearchRun,
    retryResearch,
    continueResearch,
    saveResearchDocument,
  };
}
