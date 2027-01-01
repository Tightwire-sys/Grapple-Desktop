import type {
  Dispatch,
  RefObject,
  SetStateAction,
} from "react";

import {
  ABOUT_FILE,
  commitBranch,
  commitEdit,
  commitRedo,
  pathToMessage,
  showVersion,
  startRedo,
  threadName,
  threadPath,
  uniqueLibraryFileName,
} from "../../core/chat-file";
import { buildSkills } from "../../core/skills";
import {
  cacheSessionFor,
  computeReceiptCache,
  previousReceiptWithUsageForMessage,
} from "../../core/cache";
import type {
  BranchDraft,
  ChatFile,
  ChatMessage,
  ChatSummary,
  LibraryFileEntry,
} from "../../core/chat-file";
import { messageWithQuotes } from "../../core/asides";
import { aboutPrompt } from "../../core/about";
import type {
  HelperReplyOptions,
  HelperUpdate,
} from "../../core/helpers/run-helper";
import type { ReplyDeps } from "../../core/run-reply";
import type { ChatMovePlan } from "../../core/chat-move";
import {
  ABOUT_MAX_TOKENS,
  ATTACH_FILE_MAX_BYTES,
  CHATS_FOLDER,
  FILE_DOC_MAX_BYTES,
  SUMMARY_MIN_TOKENS,
  TOOL_DOWNLOAD_WAIT_MS,
  TOOLS_DEFAULT_ON,
  WEB_SEARCH_DEFAULT_ON,
} from "../../core/config";
import type { createResearchSpend } from "../../core/research/spend";
import {
  CLOUD_ABOUT_SEND_ERROR,
  CLOUD_MEMORY_SEND_ERROR,
  isDownloadError,
} from "../../core/cloud";
import {
  pendingFileRef,
  storedFileRef,
} from "../../core/attachments";
import type { PendingFile } from "../../core/attachments";
import { titleFromMessage } from "../../core/conversation";
import { documentFormat } from "../../core/documents/source";
import { effortForModelChange } from "../../core/effort";
import type { OllamaShowInfo } from "../../core/effort";
import {
  bytesToBase64,
  imageRefOf,
} from "../../core/images";
import { isLinkedToolPath } from "../../core/links";
import type { LinkedFolder } from "../../core/links";
import { contextWindowFor, maxOutputTokensFor } from "../../core/model-limits";
import type { OpenRouterModel } from "../../core/openrouter-models";
import {
  MEMORY_FILE_PATH,
  estimateTokens,
  forgetFact,
  memoryPrompt,
  normalizeFact,
  parseMemory,
} from "../../core/memory";
import {
  notesIndexPrompt,
  parseNote,
} from "../../core/notes";
import { storedNowLine } from "../../core/now";
import { createReplySession } from "../../core/reply-session";
import {
  SUMMARY_LONGER_MESSAGE,
  SUMMARY_NOTHING_MESSAGE,
  SUMMARY_TOO_SHORT_MESSAGE,
  checkSummaryAnswer,
  estimateNextPromptTokens,
  planSummary,
  planSummaryParts,
  shouldSummarize,
  summaryAfterTokens,
  summaryConversation,
  summaryForMessages,
} from "../../core/summary";
import { computeReceiptSaved } from "../../core/savings";
import type {
  ReplySession,
  ReplyStats,
} from "../../core/reply-session";
import { sha256Hex } from "../../core/sha256";
import { canUseTools } from "../../core/tools/availability";
import {
  deniedResult,
  parseNoteUndo,
  parseSkillUndo,
  parseThemeUndo,
  restoreDocumentUndo,
  undoTheme,
} from "../../core/tools/execute";
import { buildConversationSkills, type RawSkillEntry } from "../../core/skills";
import { buildConversationMcp, type ConversationMcp, type McpServerView } from "../../core/mcp";
import type {
  PreparedWrite,
  ToolHost,
  ToolPermissionDecision,
} from "../../core/tools/execute";
import { resolveToolPath } from "../../core/tools/paths";
import { searchWithDocuments } from "../../core/tools/search-docs";
import { ownEngineOf } from "../../core/web-search";
import type {
  AboutTooLong,
  Conversation,
  FileRef,
  ImageRef,
  LoadedImage,
  Message,
  ModelRef,
  Receipt,
  ReceiptAbout,
  ReceiptMemory,
  ToolCall,
  ToolRoundView,
} from "../../core/types";
import {
  PLACEHOLDER_MODEL,
  appendAssistant,
  attachmentSaveCandidates,
  localTimeZone,
  markFilesNotSaved,
  newestReceiptId,
  selectionFor,
  storedRoundsFromViews,
  toMessage,
  withPreparedImages,
} from "../../core/chat-panel";
import {
  attachmentGet,
  attachmentPut,
} from "../../ipc/attachments";
import {
  libraryCloud,
  libraryCreateFolder,
  libraryList,
  libraryPutBytes,
  libraryRead,
  libraryReadBytes,
  libraryTrash,
  libraryUntrash,
  memoryRead,
  memoryWrite,
  notesList as ipcNotesList,
  notesRead as ipcNotesRead,
  notesTrash as ipcNotesTrash,
  notesWrite as ipcNotesWrite,
  toolWrite,
  undoGet,
  undoPut,
} from "../../ipc/library";
import {
  linkCloud,
  linkList,
  linkPutBytes,
  linkRead,
  linkReadBytes,
  linkTrash,
  linkWrite,
  projectLinks,
} from "../../ipc/links";
import { toolSearch } from "../../ipc/search";
import {
  toolSearchDocPut,
  toolSearchDocsPending,
  toolSearchDocUnreadable,
  toolSearchValidate,
} from "../../ipc/search-docs";
import { cancelSend } from "../../ipc/send";
import {
  searchKeyStatus,
  webFetch,
  webSearchOwn,
} from "../../ipc/web";
import type { ChatStoreEntry } from "../files/chat-store";
import {
  buildDocument,
  readDocumentSource,
} from "../files/doc-build";
import {
  renderPage as renderDocumentPage,
  readDocument,
} from "../files/doc-tools";
import {
  loadStoredFile,
  MISSING_FILE_DATA,
} from "../files/attachments";
import {
  encodeImageWithCanvas,
  prepareImagesForSend,
} from "../files/image-fit";
import type { PreparedImages } from "../files/image-fit";
import {
  createFolderEntry,
  moveEntry,
  renameChatEntry,
} from "../files/library-ops";
import type { LibraryOpsContext } from "../files/library-ops";
import { bumpMemory } from "../memory-live";
import {
  loadAccent,
  loadHelpers,
  loadSearchChoice,
  loadSkillsOff,
  loadThemeState,
  recordModelUse,
  restoreSavedLook,
  saveAccent,
  saveThemeState,
} from "../prefs";
import { bumpSkills, enableSavedSkill } from "../skills-live";
import {
  mcpCall as ipcMcpCall,
  mcpCancelCall as ipcMcpCancelCall,
  mcpList as ipcMcpList,
  mcpServerReady as ipcMcpServerReady,
} from "../../ipc/mcp";
import {
  skillsList as ipcSkillsList,
  skillsRead as ipcSkillsRead,
  skillsTrash as ipcSkillsTrash,
  skillsWrite as ipcSkillsWrite,
} from "../../ipc/skills";
import type { Accent } from "../prefs";
import { createResearchActions } from "./chat-research";
import type { WorkspaceContextValue } from "./workspace-context";

export interface SummaryUiState {
  phase: "running" | "failed";
  manual: boolean;
  messageId?: string;
  error?: string;
}

export interface ResearchLiveState {
  messageId: string;
  spentCents: number;
  atLeast: boolean;
  pages: number;
  writeNow?: boolean;
  partsText: Record<string, string>;
}

export interface ActiveResearchRun {
  messageId: string;
  cancelled: boolean;
  stopRequested: boolean;
  writeNow: boolean;
  listeners: Set<() => void>;
  spend: ReturnType<typeof createResearchSpend> | null;
  pages: Set<string>;
  wakeReport?: () => void;
  reportSession?: ReplySession | null;
}

export interface ChatActionsContext {
  workspace: WorkspaceContextValue;
  deps: ReplyDeps;
  researchRunRef: RefObject<ActiveResearchRun | null>;
  setResearchLive: Dispatch<SetStateAction<ResearchLiveState | null>>;
  initialModel: ModelRef | null;
  composerModel: ModelRef | null;
  onThreadChange?: (thread: string | undefined) => void;
  maxOutputTokens: number;
  preparing: boolean;
  streaming: boolean;
  quotes: string[];
  draft: string;
  attachments: LoadedImage[];
  attachmentFiles: PendingFile[];
  setChat: (next: ChatFile) => void;
  persist: () => Promise<void>;
  maybeNameChat: (base: ChatFile, replyReceipt: Receipt, replyMessageId: string) => Promise<void>;
  releaseStreamWaiters: () => void;
  clearStreamSchedule: () => void;
  flushStream: () => void;
  scheduleStreamFlush: () => void;
  updateLiveRounds: (next: ToolRoundView[]) => void;
  onHelperUpdate: (update: HelperUpdate) => void;
  storeResearchHelper: (
    update: HelperUpdate,
    helperOf: { threadId: string; messageId: string },
  ) => void;
  freezeRunningHelpers: () => void;
  setMovePlanBoth: (next: ChatMovePlan | null) => void;
  projectDirFor: () => string;
  toolCatalog: () => { openRouterModels: OpenRouterModel[]; ollamaCapabilities: Record<string, string[]> };
  effortCatalog: () => { openRouterModels: OpenRouterModel[]; ollama: Record<string, OllamaShowInfo> };
  catalogReadyFor: (model: ModelRef) => boolean;
  needsToolCatalog: (
    model: ModelRef,
    filesOn: boolean,
    webOn: boolean,
    hasEffort?: boolean,
  ) => boolean;
  waitForToolCatalog: (model: ModelRef) => Promise<"ready" | "timeout" | "cancelled">;
  modelSeesImages: (model: ModelRef) => boolean;
  notesForModel: (messages: Message[], model: ModelRef) => Message[];
  usesOwnFolder: () => boolean;
  currentToolRoot: () => string;
  plannedToolRootFor: (chat: ChatFile) => Promise<string>;
  planFirstMove: (chat: ChatFile, toolRoot: string) => Promise<ChatMovePlan | null>;
  setDraftState: (next: BranchDraft | null) => void;
  setOpenThread: (next: string) => void;
  cancelSpacerSettle: () => void;
  setAllowWrites: Dispatch<SetStateAction<boolean>>;
  setAllowWritesFirstId: Dispatch<SetStateAction<string | null>>;
  setAttachMovePrompt: Dispatch<SetStateAction<{ messageId: string; plan: ChatMovePlan; count: number } | null>>;
  setAttachmentFiles: Dispatch<SetStateAction<PendingFile[]>>;
  setAttachments: Dispatch<SetStateAction<LoadedImage[]>>;
  setDraft: Dispatch<SetStateAction<string>>;
  setEditing: Dispatch<SetStateAction<{ messageId: string; text: string } | null>>;
  setPreparing: Dispatch<SetStateAction<boolean>>;
  setQuotes: Dispatch<SetStateAction<string[]>>;
  setSelectedReceiptId: Dispatch<SetStateAction<string | null>>;
  setSendError: Dispatch<SetStateAction<string | null>>;
  setSpacerSettled: Dispatch<SetStateAction<boolean>>;
  setStats: Dispatch<SetStateAction<ReplyStats>>;
  setStreaming: Dispatch<SetStateAction<boolean>>;
  setUndoError: Dispatch<SetStateAction<string | null>>;
  setUsage: Dispatch<SetStateAction<{ inputTokens: number; cacheReadTokens?: number; cacheWriteTokens?: number } | null>>;
  setWaiting: Dispatch<SetStateAction<boolean>>;
  setSummaryUi: Dispatch<SetStateAction<SummaryUiState | null>>;
  activeSummaryRef: RefObject<{ id: string; beforeTokens: number; afterTokens: number } | null>;
  summarySessionRef: RefObject<ReplySession | null>;
  summaryRunningRef: RefObject<boolean>;
  summaryCancelledRef: RefObject<boolean>;
  summaryWakeRef: RefObject<(() => void) | null>;
  summaryRetryRef: RefObject<(() => void) | null>;
  setWordCount: Dispatch<SetStateAction<number>>;
  activeMessage: RefObject<string | null>;
  activeModel: RefObject<ModelRef>;
  activeSendIds: RefObject<Set<string>>;
  activeThread: RefObject<string>;
  aliveRef: RefObject<boolean>;
  allowWritesRef: RefObject<boolean>;
  mcpAllowedRef: RefObject<Set<string>>;
  attachMoveResolve: RefObject<((decision: "allow" | "deny") => void) | null>;
  chatRef: RefObject<ChatFile>;
  draftBranchRef: RefObject<BranchDraft | null>;
  entryRef: RefObject<ChatStoreEntry | null>;
  finished: RefObject<boolean>;
  helperSnapshotsRef: RefObject<Map<string, HelperUpdate>>;
  liveRoundsRef: RefObject<ToolRoundView[]>;
  modelPickerRef: RefObject<((onChoose: (model: ModelRef) => void) => void) | null>;
  movePlanRef: RefObject<ChatMovePlan | null>;
  openThreadRef: RefObject<string>;
  pendingScrollId: RefObject<string | null>;
  pendingWriteRef: RefObject<{
    callId: string;
    resolve: (decision: ToolPermissionDecision) => void;
    mcpKey?: string;
  } | null>;
  pinnedFinishedRef: RefObject<boolean>;
  pinnedUserId: RefObject<string | null>;
  plannedToolRootRef: RefObject<string | null>;
  preparingCancelRef: RefObject<(() => void) | null>;
  sendingRef: RefObject<boolean>;
  sessionRef: RefObject<ReplySession | null>;
  spacerSettledRef: RefObject<string | null>;
  streamPendingReasoning: RefObject<string>;
  streamPendingText: RefObject<string>;
  streamRoundText: RefObject<string>;
  streamingRef: RefObject<boolean>;
}

export function createChatActions(ctx: ChatActionsContext) {
  const {
    workspace,
    deps,
    researchRunRef,
    initialModel,
    composerModel,
    onThreadChange,
    maxOutputTokens,
    preparing,
    streaming,
    quotes,
    draft,
    attachments,
    attachmentFiles,
    setChat,
    persist,
    maybeNameChat,
    releaseStreamWaiters,
    clearStreamSchedule,
    flushStream,
    scheduleStreamFlush,
    updateLiveRounds,
    onHelperUpdate,
    freezeRunningHelpers,
    setMovePlanBoth,
    projectDirFor,
    toolCatalog,
    effortCatalog,
    catalogReadyFor,
    needsToolCatalog,
    waitForToolCatalog,
    modelSeesImages,
    notesForModel,
    usesOwnFolder,
    currentToolRoot,
    plannedToolRootFor,
    planFirstMove,
    setDraftState,
    setOpenThread,
    cancelSpacerSettle,
    setAllowWrites,
    setAllowWritesFirstId,
    setAttachMovePrompt,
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
    setWaiting,
    setSummaryUi,
    activeSummaryRef,
    summarySessionRef,
    summaryRunningRef,
    summaryCancelledRef,
    summaryWakeRef,
    summaryRetryRef,
    setWordCount,
    activeMessage,
    activeModel,
    activeSendIds,
    activeThread,
    aliveRef,
    allowWritesRef,
    mcpAllowedRef,
    attachMoveResolve,
    chatRef,
    draftBranchRef,
    entryRef,
    finished,
    helperSnapshotsRef,
    liveRoundsRef,
    modelPickerRef,
    movePlanRef,
    openThreadRef,
    pendingScrollId,
    pendingWriteRef,
    pinnedFinishedRef,
    pinnedUserId,
    plannedToolRootRef,
    preparingCancelRef,
    sendingRef,
    sessionRef,
    spacerSettledRef,
    streamPendingReasoning,
    streamPendingText,
    streamRoundText,
    streamingRef,
  } = ctx;
  const {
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
  } = createResearchActions({ ...ctx, runSummary, loadMessagesForSend, moveChatIntoFolder, patchChat });

function settle(receipt: Receipt): void {
  if (finished.current) return;
  finished.current = true;
  pinnedFinishedRef.current = true;
  const messageId = activeMessage.current;
  if (!messageId) return;
  const current = chatRef.current;
  const rounds = storedRoundsFromViews(liveRoundsRef.current);
  const activeSummary = activeSummaryRef.current;
  const receiptWithSummary: Receipt =
    activeSummary === null ? receipt : { ...receipt, summaryId: activeSummary.id };
  const previousReceipt = previousReceiptWithUsageForMessage(
    current,
    activeThread.current,
    messageId,
  );
  const cache = computeReceiptCache(previousReceipt, receiptWithSummary, {
    openRouterModels: toolCatalog().openRouterModels,
  });
  const withCache: Receipt =
    cache === undefined ? receiptWithSummary : { ...receiptWithSummary, cache };
  const saved = computeReceiptSaved({
    receipt: withCache,
    rounds,
    ...(activeSummary === null
      ? {}
      : {
          summary: {
            beforeTokens: activeSummary.beforeTokens,
            afterTokens: activeSummary.afterTokens,
          },
        }),
    openRouterModels: toolCatalog().openRouterModels,
  });
  const storedReceipt: Receipt =
    saved === undefined ? withCache : { ...withCache, saved };
  activeSummaryRef.current = null;
  const project = currentToolRoot();
  const priorMade = current.made ?? [];
  const made = [...priorMade];
  for (const round of rounds) {
    for (const call of round.calls) {
      if (
        (call.name !== "create_file" && call.name !== "create_document") ||
        call.state !== "done"
      ) {
        continue;
      }
      const raw = typeof call.input.path === "string" ? call.input.path : "";
      try {
        const path = resolveToolPath(project, raw);
        if (!made.some((item) => item.path === path)) {
          made.push({ path, threadId: activeThread.current, messageId });
        }
      } catch {
        // The path was already checked before the write.
      }
    }
  }
  const next: ChatFile = {
    ...current,
    updatedAt: storedReceipt.finishedAt ?? deps.now(),
    ...(made.length === 0 ? {} : { made }),
    receipts: { ...current.receipts, [storedReceipt.id]: storedReceipt },
    messages: current.messages.map((message) =>
      message.id === messageId
        ? {
            ...message,
            receiptId: storedReceipt.id,
            ...(rounds.length === 0 ? {} : { rounds }),
            ...(storedReceipt.sources === undefined || storedReceipt.sources.length === 0
              ? {}
              : { sources: storedReceipt.sources.map((source) => ({ ...source })) }),
            ...(storedReceipt.citations === undefined || storedReceipt.citations.length === 0
              ? {}
              : { citations: storedReceipt.citations.map((mark) => ({ ...mark })) }),
          }
        : message,
    ),
  };
  setChat(next);
  updateLiveRounds([]);
  setStreaming(false);
  streamingRef.current = false;
  releaseStreamWaiters();
  setWaiting(false);
  workspace.onNeedsYou(false);
  workspace.onBusy(false);
  setSelectedReceiptId(storedReceipt.id);
  const pathMessages = threadPath(next, activeThread.current).map(toMessage);
  workspace.onChatReceipt(selectionFor(next, pathMessages, storedReceipt.id));
  workspace.onReplyFinished(storedReceipt.id);
  workspace.onChatActive();
  recordModelUse(activeModel.current, storedReceipt);
  plannedToolRootRef.current = null;
  setMovePlanBoth(null);
  void persist()
    .then(
      () => workspace.ops.bumpLibrary(),
      () => workspace.ops.bumpLibrary(),
    )
    .finally(() => workspace.onReplySettled());
  void maybeNameChat(next, storedReceipt, messageId);
}

async function consume(session: ReplySession, messageId: string): Promise<void> {
  try {
    for (;;) {
      const next = await session.next();
      if (finished.current) return;
      if (next.done) {
        flushStream();
        settle(next.value);
        return;
      }
      const event = next.value;
      if (event.type === "text") {
        streamRoundText.current += event.text;
        streamPendingText.current += event.text;
        scheduleStreamFlush();
      } else if (event.type === "reasoning") {
        streamPendingReasoning.current += event.text;
        scheduleStreamFlush();
      } else if (event.type === "start" && event.inputTokens !== undefined) {
        setStats(session.stats());
        setUsage({
          inputTokens: event.inputTokens,
          ...(event.cacheReadTokens === undefined
            ? {}
            : { cacheReadTokens: event.cacheReadTokens }),
          ...(event.cacheWriteTokens === undefined
            ? {}
            : { cacheWriteTokens: event.cacheWriteTokens }),
        });
      } else if (event.type === "tool_round") {
        flushStream();
        updateLiveRounds(event.rounds);
        if (event.keepText !== true) {
          streamRoundText.current = "";
          setWordCount(0);
          const current = chatRef.current;
          setChat({
            ...current,
            messages: current.messages.map((message) =>
              message.id === messageId ? { ...message, text: "" } : message,
            ),
          });
        }
        const project = currentToolRoot();
        const beforeMade = chatRef.current.made ?? [];
        const made = [...beforeMade];
        let added = false;
        for (const round of event.rounds) {
          for (const call of round.calls) {
            if (
              (call.name !== "create_file" && call.name !== "create_document") ||
              call.state !== "done"
            ) {
              continue;
            }
            const raw = typeof call.input.path === "string" ? call.input.path : "";
            try {
              const path = resolveToolPath(project, raw);
              if (!made.some((item) => item.path === path)) {
                made.push({ path, threadId: activeThread.current, messageId });
                added = true;
              }
            } catch {
              // The path was already checked before the write.
            }
          }
        }
        if (added) {
          setChat({ ...chatRef.current, made });
          if (entryRef.current?.path != null) {
            void persist().then(
              () => workspace.ops.bumpLibrary(),
              () => workspace.ops.bumpLibrary(),
            );
          }
        }
      }
    }
  } catch (error: unknown) {
    if (!finished.current) {
      flushStream();
      settle(session.fail(error, deps.now()));
    }
  }
}

function summaryReceiptCharged(receipt: Receipt): boolean {
  const usage = receipt.usage;
  if (
    usage !== undefined &&
    ((usage.inputTokens ?? 0) > 0 || (usage.outputTokens ?? 0) > 0)
  ) {
    return true;
  }
  return receipt.cost !== undefined;
}

async function runSummary(options: {
  baseChat: ChatFile;
  model: ModelRef;
  pathMessages: Message[];
  newMessageId: string | null;
  manual: boolean;
  retry: () => void;
}): Promise<
  | { kind: "ok"; chat: ChatFile; summary: ChatSummary }
  | { kind: "failed" }
  | { kind: "stopped" }
  | {
      kind: "skipped";
      reason: "nothing" | "too-short" | "longer";
      chat?: ChatFile;
    }
> {
  const { baseChat, model, pathMessages, newMessageId, manual, retry } = options;
  const catalogModels = toolCatalog().openRouterModels;
  const limit = contextWindowFor(model, catalogModels);
  const plan = planSummary({
    messages: pathMessages,
    ...(baseChat.summaries === undefined ? {} : { summaries: baseChat.summaries }),
    newMessageId,
    limit,
  });
  if (plan === null) return { kind: "skipped", reason: "nothing" };
  if (plan.beforeTokens < SUMMARY_MIN_TOKENS) {
    return { kind: "skipped", reason: "too-short" };
  }
  const partsPlan = planSummaryParts(plan.inputText, limit);
  if (!partsPlan.ok) {
    setSummaryUi({
      phase: "failed",
      manual,
      ...(newMessageId === null ? {} : { messageId: newMessageId }),
      error: partsPlan.error,
    });
    summaryRetryRef.current = retry;
    return { kind: "failed" };
  }
  summaryRunningRef.current = true;
  summaryCancelledRef.current = false;
  summarySessionRef.current = null;
  setSendError(null);
  setSummaryUi({
    phase: "running",
    manual,
    ...(newMessageId === null ? {} : { messageId: newMessageId }),
  });
  workspace.onBusy(true);
  const allReceipts: Receipt[] = [];
  const chargedReceipts: Receipt[] = [];

  function saveReceipts(receipts: Receipt[], summary?: ChatSummary): ChatFile {
    const current = chatRef.current;
    let next: ChatFile = current;
    if (receipts.length > 0) {
      next = {
        ...next,
        receipts: {
          ...next.receipts,
          ...Object.fromEntries(receipts.map((item) => [item.id, item])),
        },
      };
    }
    if (summary !== undefined) {
      next = { ...next, summaries: [...(next.summaries ?? []), summary] };
    }
    setChat(next);
    return next;
  }

  async function finishStoppedOrFailed(receipts: Receipt[], error?: string): Promise<void> {
    saveReceipts(receipts);
    summarySessionRef.current = null;
    summaryRunningRef.current = false;
    summaryCancelledRef.current = false;
    workspace.onBusy(false);
    if (error !== undefined) {
      setSummaryUi({
        phase: "failed",
        manual,
        ...(newMessageId === null ? {} : { messageId: newMessageId }),
        error,
      });
      summaryRetryRef.current = retry;
    } else {
      setSummaryUi(null);
    }
    try {
      await persist();
    } catch {
      // The next save will retry.
    }
  }

  async function finishStopped(): Promise<{ kind: "stopped" }> {
    await finishStoppedOrFailed(chargedReceipts);
    return { kind: "stopped" };
  }

  let previous = "";
  let finalText = "";
  for (let index = 0; index < partsPlan.parts.length; index += 1) {
    if (summaryCancelledRef.current) return finishStopped();
    const part = partsPlan.parts[index]!;
    const partInput =
      index === 0 ? part : `Earlier summary:\n${previous}\n\n${part}`;
    const conversation = summaryConversation({
      id: baseChat.id,
      title: baseChat.title,
      model,
      messageId: deps.newId(),
      createdAt: deps.now(),
      text: partInput,
      beforeTokens: plan.beforeTokens,
      catalog: effortCatalog(),
    });
    const trackedSend: ReplyDeps["send"] = (request, onEvent) => {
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
    const session = createReplySession(conversation, {
      ...deps,
      send: trackedSend,
      isCancelled: () => summaryCancelledRef.current,
    });
    summarySessionRef.current = session;
    let partText = "";
    let partReceipt: Receipt | null = null;
    try {
      for (;;) {
        let wake: (() => void) | null = null;
        const cancelPromise = new Promise<{ kind: "cancel" }>((resolve) => {
          wake = () => resolve({ kind: "cancel" });
          if (summaryCancelledRef.current) resolve({ kind: "cancel" });
        });
        summaryWakeRef.current = () => {
          wake?.();
        };
        const raced = await Promise.race([
          session.next().then((res) => ({ kind: "next" as const, res })),
          cancelPromise,
        ]);
        summaryWakeRef.current = null;
        if (raced.kind === "cancel" || summaryCancelledRef.current) {
          partReceipt = session.stop(deps.now());
          break;
        }
        if (raced.res.done) {
          partReceipt = raced.res.value;
          break;
        }
        if (raced.res.value.type === "text") partText += raced.res.value.text;
      }
    } catch (error: unknown) {
      partReceipt = summaryCancelledRef.current
        ? session.stop(deps.now())
        : session.fail(error, deps.now());
    }
    summaryWakeRef.current = null;
    summarySessionRef.current = null;
    if (partReceipt === null) {
      partReceipt = session.stop(deps.now());
    }
    const marked: Receipt = { ...partReceipt, summary: true };
    allReceipts.push(marked);
    if (summaryReceiptCharged(marked)) chargedReceipts.push(marked);
    if (summaryCancelledRef.current) return finishStopped();
    const problem = checkSummaryAnswer(marked, partText);
    if (problem !== null) {
      await finishStoppedOrFailed(chargedReceipts, problem);
      return { kind: "failed" };
    }
    previous = partText.trim();
    finalText = previous;
  }
  const afterTokens = summaryAfterTokens(finalText);
  if (afterTokens >= plan.beforeTokens) {
    const nextChat = saveReceipts(allReceipts);
    summarySessionRef.current = null;
    summaryRunningRef.current = false;
    summaryCancelledRef.current = false;
    setSummaryUi(null);
    workspace.onBusy(false);
    try {
      await persist();
    } catch {
      // The reply's own save retries.
    }
    return { kind: "skipped", reason: "longer", chat: nextChat };
  }
  const summary: ChatSummary = {
    id: deps.newId(),
    upTo: plan.upTo,
    text: finalText,
    model: { provider: model.provider, id: model.id },
    receiptIds: allReceipts.map((item) => item.id),
    beforeTokens: plan.beforeTokens,
    afterTokens,
    createdAt: deps.now(),
  };
  const nextChat = saveReceipts(allReceipts, summary);
  summarySessionRef.current = null;
  summaryRunningRef.current = false;
  summaryCancelledRef.current = false;
  setSummaryUi(null);
  workspace.onBusy(false);
  try {
    await persist();
  } catch {
    // The reply's own save retries.
  }
  return { kind: "ok", chat: nextChat, summary };
}

function stopSummary(): void {
  summaryCancelledRef.current = true;
  const session = summarySessionRef.current;
  if (session) {
    const ids = new Set(activeSendIds.current);
    const id = session.sendId();
    if (id) ids.add(id);
    for (const sendId of ids) void cancelSend(sendId);
  }
  const wake = summaryWakeRef.current;
  summaryWakeRef.current = null;
  wake?.();
}

async function compact(): Promise<void> {
  if (streaming || preparing || sendingRef.current || summaryRunningRef.current) return;
  setSendError(null);
  const base = chatRef.current;
  const threadId = openThreadRef.current;
  const thread = base.threads.find((item) => item.id === threadId) ?? base.threads[0];
  if (thread === undefined) {
    setSendError(SUMMARY_NOTHING_MESSAGE);
    return;
  }
  const pathMessages = threadPath(base, thread.id).map(toMessage);
  if (pathMessages.length === 0) {
    setSendError(SUMMARY_NOTHING_MESSAGE);
    return;
  }
  const outcome = await runSummary({
    baseChat: base,
    model: thread.model,
    pathMessages,
    newMessageId: null,
    manual: true,
    retry: () => {
      void compact();
    },
  });
  if (outcome.kind === "skipped") {
    setSendError(
      outcome.reason === "too-short"
        ? SUMMARY_TOO_SHORT_MESSAGE
        : outcome.reason === "longer"
          ? SUMMARY_LONGER_MESSAGE
          : SUMMARY_NOTHING_MESSAGE,
    );
  }
}

async function loadMessagesForSend(messages: Message[]): Promise<Message[]> {
  const out: Message[] = [];
  for (const message of messages) {
    let next = message;
    if (message.images !== undefined && message.images.length > 0) {
      const loaded: LoadedImage[] = [];
      for (const image of message.images) {
        let base64: string;
        try {
          base64 = await attachmentGet(image.sha256, image.ext);
        } catch {
          throw new Error("Missing image");
        }
        loaded.push({ ...image, base64 });
      }
      next = { ...next, images: loaded };
    }
    if (message.files !== undefined && message.files.length > 0) {
      const loadedFiles = [];
      for (const file of message.files) {
        let base64: string;
        try {
          base64 = await attachmentGet(file.sha256, file.ext);
        } catch {
          throw new Error(MISSING_FILE_DATA);
        }
        try {
          loadedFiles.push(await loadStoredFile(file, base64));
        } catch {
          throw new Error(MISSING_FILE_DATA);
        }
      }
      next = { ...next, files: loadedFiles };
    }
    out.push(next);
  }
  return out;
}

async function readWithCloudLimit<T>(path: string, task: () => Promise<T>): Promise<T> {
  let cloud = false;
  try {
    cloud = await libraryCloud(path);
  } catch {
    cloud = false;
  }
  if (!cloud) return task();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      task(),
      new Promise<T>((_, reject) => {
        timer = setTimeout(
          () => reject({ kind: "not_downloaded", message: "This file is still in iCloud." }),
          TOOL_DOWNLOAD_WAIT_MS,
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function readSendContext(base: ChatFile): Promise<{
  memory?: ReceiptMemory;
  about?: ReceiptAbout;
  aboutTooLong?: AboutTooLong;
  skills?: NonNullable<Conversation["skills"]>;
  mcp?: ConversationMcp;
  memoryOff: boolean;
}> {
  let memory: ReceiptMemory | undefined;
  const memoryOff = base.memory === "off";
  if (!memoryOff) {
    let facts = 0;
    let prompt: string | null = null;
    try {
      const raw = await readWithCloudLimit(MEMORY_FILE_PATH, () => memoryRead());
      const parsed = parseMemory(raw).facts;
      facts = parsed.length;
      prompt = memoryPrompt(parsed);
    } catch (error: unknown) {
      if (isDownloadError(error)) throw new Error(CLOUD_MEMORY_SEND_ERROR);
      // Unreadable memory sends nothing rather than blocking the message.
    }
    let index: string | null = null;
    try {
      if (typeof ipcNotesList === "function") {
        const files = await ipcNotesList();
        if (Array.isArray(files)) {
          index = notesIndexPrompt(
            files.map((file) => parseNote(file.text, file.slug)),
          );
        }
      }
    } catch {
      // Unreadable notes send no index rather than blocking the message.
    }
    const parts = [...(prompt === null ? [] : [prompt]), ...(index === null ? [] : [index])];
    if (parts.length > 0) memory = { facts, text: parts.join("\n\n") };
  }
  let about: ReceiptAbout | undefined;
  let aboutTooLong: AboutTooLong | undefined;
  const project = await plannedToolRootFor(base);
  const aboutPath = project.length > 0 ? `${project}/${ABOUT_FILE}` : ABOUT_FILE;
  try {
    const raw = await readWithCloudLimit(aboutPath, () => libraryRead(aboutPath));
    const prompt = aboutPrompt(raw);
    if (prompt !== null) {
      const tokens = estimateTokens(prompt);
      if (tokens > ABOUT_MAX_TOKENS) {
        aboutTooLong = { path: aboutPath, tokens };
      } else {
        about = { path: aboutPath, text: prompt };
      }
    }
  } catch (error: unknown) {
    if (isDownloadError(error)) throw new Error(CLOUD_ABOUT_SEND_ERROR);
    // An unreadable about.md sends nothing and does not block the message.
  }
  let skills: Conversation["skills"];
  const skillsToolsOn = (base.tools?.files ?? TOOLS_DEFAULT_ON) === true;
  if (skillsToolsOn) {
    try {
      if (typeof ipcSkillsList === "function") {
        const entries = (await ipcSkillsList()) as RawSkillEntry[];
        if (Array.isArray(entries)) {
          skills = buildConversationSkills(buildSkills(entries, loadSkillsOff()));
        }
      }
    } catch {
      // Unreadable skills send no list rather than blocking the message.
    }
  }
  let mcp: ConversationMcp | undefined;
  if (skillsToolsOn) {
    try {
      if (typeof ipcMcpList === "function") {
        const response = await ipcMcpList();
        if (response.configError === undefined || response.configError === null) {
          const servers = Array.isArray(response.servers) ? (response.servers as McpServerView[]) : [];
          mcp = buildConversationMcp(servers);
        }
      }
    } catch {
      // Unreadable servers send no server tools rather than blocking the message.
    }
  }
  return {
    ...(memory === undefined ? {} : { memory }),
    ...(about === undefined ? {} : { about }),
    ...(aboutTooLong === undefined ? {} : { aboutTooLong }),
    ...(skills === undefined ? {} : { skills }),
    ...(mcp === undefined ? {} : { mcp }),
    memoryOff,
  };
}

async function startReply(options: {
  baseChat: ChatFile;
  threadId: string;
  targetModel: ModelRef;
  preparedMessages: Message[];
  newMessageId?: string | null;
  memory?: ReceiptMemory;
  about?: ReceiptAbout;
  aboutTooLong?: AboutTooLong;
  skills?: Conversation["skills"];
  mcp?: Conversation["mcp"];
  memoryOff: boolean;
  movedTo?: string;
  updateWorkspaceModel: boolean;
  commitAssistant: (
    chat: ChatFile,
    assistant: ChatMessage,
    startedAt: string,
  ) => ChatFile;
}): Promise<void> {
  let { baseChat } = options;
  const { threadId, targetModel } = options;
  const filesOn = (baseChat.tools?.files ?? TOOLS_DEFAULT_ON) === true;
  const webOn = (baseChat.tools?.web ?? WEB_SEARCH_DEFAULT_ON) === true;
  const threadForSend = baseChat.threads.find((item) => item.id === threadId);
  const hasEffort = threadForSend?.effort !== undefined;
  if (
    needsToolCatalog(targetModel, filesOn, webOn, hasEffort) &&
    !catalogReadyFor(targetModel)
  ) {
    activeModel.current = targetModel;
    setPreparing(true);
    const outcome = await waitForToolCatalog(targetModel);
    setPreparing(false);
    if (!aliveRef.current) return;
    if (outcome === "cancelled") return;
  }
  const newMessage =
    options.preparedMessages[options.preparedMessages.length - 1] ?? null;
  let chosenSummary = summaryForMessages(baseChat.summaries, options.preparedMessages);
  if (newMessage !== null && !summaryRunningRef.current) {
    const limit = contextWindowFor(targetModel, toolCatalog().openRouterModels);
    const estimated = estimateNextPromptTokens({
      chat: baseChat,
      pathMessages: options.preparedMessages,
      newMessage,
      ...(chosenSummary === undefined ? {} : { summary: chosenSummary }),
    });
    if (shouldSummarize(estimated, limit)) {
      const outcome = await runSummary({
        baseChat,
        model: targetModel,
        pathMessages: options.preparedMessages,
        newMessageId: options.newMessageId ?? newMessage.id,
        manual: false,
        retry: () => {
          void startReply({ ...options, baseChat: chatRef.current });
        },
      });
      if (outcome.kind === "failed" || outcome.kind === "stopped") return;
      if (outcome.kind === "ok") {
        baseChat = outcome.chat;
        chosenSummary = outcome.summary;
      } else if (outcome.kind === "skipped" && outcome.chat !== undefined) {
        baseChat = outcome.chat;
      }
    }
  }
  const toolsEnabled = filesOn && supportsToolsFor(targetModel);
  const webEnabled = webOn && supportsWebFor(targetModel);
  const toolRoot = await plannedToolRootFor(baseChat);
  plannedToolRootRef.current = toolRoot;
  const plan = await planFirstMove(baseChat, toolRoot);
  setMovePlanBoth(plan);
  const linksForProject = async (project: string): Promise<LinkedFolder[]> => {
    try {
      return await projectLinks(project);
    } catch {
      return [];
    }
  };
  const host: ToolHost = {
    project: toolRoot,
    list: async (dir) => {
      try {
        if (dir.startsWith("@")) return await linkList(host.project ?? toolRoot, dir);
        return await libraryList(dir);
      } catch (error: unknown) {
        if (usesOwnFolder()) {
          const root = host.project ?? toolRoot;
          const exists = await libraryList(root).then(
            () => true,
            () => false,
          );
          if (!exists) return [];
        }
        throw error;
      }
    },
    read: (path) =>
      isLinkedToolPath(path) ? linkRead(host.project ?? toolRoot, path) : libraryRead(path),
    cloud: async (path) => {
      try {
        return isLinkedToolPath(path)
          ? await linkCloud(host.project ?? toolRoot, path)
          : await libraryCloud(path);
      } catch {
        return false;
      }
    },
    write: async (path, contents) => {
      if (isLinkedToolPath(path)) await linkWrite(host.project ?? toolRoot, path, contents);
      else await toolWrite(path, contents);
      workspace.ops.bumpLibrary();
    },
    createFolder: async (path) => {
      await libraryCreateFolder(path);
      workspace.ops.bumpLibrary();
    },
    beforeCommitWrite: async (prepared: PreparedWrite) => {
      const pendingPlan = movePlanRef.current;
      if (pendingPlan === null) return { ok: true };
      try {
        let currentPath = entryRef.current?.path ?? null;
        if (currentPath === null) {
          await persist();
          currentPath = entryRef.current?.path ?? null;
        }
        if (currentPath === null) {
          return { ok: false, reason: "Couldn't save this chat before moving it." };
        }
        const slash = currentPath.lastIndexOf("/");
        const fileName = slash === -1 ? currentPath : currentPath.slice(slash + 1);
        const target = `${pendingPlan.folder}/${fileName}`;
        if (pendingPlan.kind === "migrate") {
          const oldDir = pendingPlan.filesDir ?? "";
          if (oldDir.length === 0) {
            return { ok: false, reason: "This chat's folder is missing." };
          }
          await moveEntry(oldDir, pendingPlan.folder, workspace.ops);
          const moved = await renameChatEntry(
            currentPath,
            target,
            chatRef.current.title,
            workspace.ops,
          );
          if (!moved.ok) return { ok: false, reason: moved.message };
          if (prepared.resolvedPath.startsWith(`${oldDir}/`)) {
            prepared.resolvedPath = `${pendingPlan.folder}${prepared.resolvedPath.slice(oldDir.length)}`;
          }
          if (prepared.build !== undefined && prepared.build.docPath.startsWith(`${oldDir}/`)) {
            prepared.build.docPath = `${pendingPlan.folder}${prepared.build.docPath.slice(oldDir.length)}`;
          }
          if (
            prepared.adoptSidecar !== undefined &&
            prepared.adoptSidecar.path.startsWith(`${oldDir}/`)
          ) {
            prepared.adoptSidecar.path = `${pendingPlan.folder}${prepared.adoptSidecar.path.slice(oldDir.length)}`;
          }
        } else {
          await createFolderEntry(pendingPlan.folder, workspace.ops);
          const moved = await renameChatEntry(
            currentPath,
            target,
            chatRef.current.title,
            workspace.ops,
          );
          if (!moved.ok) return { ok: false, reason: moved.message };
        }
        host.project = pendingPlan.folder;
        plannedToolRootRef.current = pendingPlan.folder;
        if (chatRef.current.filesDir !== undefined) {
          const { filesDir: _filesDir, ...rest } = chatRef.current;
          setChat(rest);
          await persist();
        }
        setMovePlanBoth(null);
        return {
          ok: true,
          moved: true,
          noteFolder: pendingPlan.folder,
          ...(pendingPlan.kind === "new" ? { folder: pendingPlan.folder } : {}),
        };
      } catch (error: unknown) {
        const reason =
          error instanceof Error ? error.message : "The folder or chat couldn't be moved.";
        return { ok: false, reason };
      }
    },
    trash: (path) =>
      isLinkedToolPath(path)
        ? linkTrash(host.project ?? toolRoot, path)
        : libraryTrash(path),
    links: () => linksForProject(host.project ?? toolRoot),
    undoPut: (id, text) => undoPut(id, text),
    undoGet: (id) => undoGet(id),
    memoryRead: () => memoryRead(),
    memoryWrite: async (contents) => {
      const result = await memoryWrite(contents);
      if (result?.conflict !== undefined) {
        throw new Error(
          `This file changed on another device. Your version is saved as “${result.conflict}”.`,
        );
      }
      bumpMemory();
    },
    notesList: async () => {
      if (typeof ipcNotesList !== "function") return [];
      const files = await ipcNotesList();
      return Array.isArray(files) ? files : [];
    },
    notesRead: (slug) => ipcNotesRead(slug),
    notesWrite: async (slug, contents) => {
      const result = await ipcNotesWrite(slug, contents);
      if (result?.conflict !== undefined) {
        throw new Error(
          `This note changed on another device. Your version is saved as “${result.conflict}”.`,
        );
      }
      bumpMemory();
    },
    notesTrash: async (slug) => {
      const name = await ipcNotesTrash(slug);
      bumpMemory();
      return name;
    },
    today: () => deps.now().slice(0, 10),
    readDocument: (path) => readDocument(path, undefined, host.project ?? toolRoot),
    readBytes: async (path) =>
      new Uint8Array(
        isLinkedToolPath(path)
          ? await linkReadBytes(host.project ?? toolRoot, path, FILE_DOC_MAX_BYTES)
          : await libraryReadBytes(path, FILE_DOC_MAX_BYTES),
      ),
    readDocumentSource: (path, bytes) => readDocumentSource(path, bytes),
    buildDocument: (format, source, title) => buildDocument(format, source, title),
    writeBytes: async (path, bytes) => {
      if (isLinkedToolPath(path)) {
        await linkPutBytes(host.project ?? toolRoot, path, bytesToBase64(bytes));
        workspace.ops.bumpLibrary();
      } else {
        await libraryPutBytes(path, bytesToBase64(bytes));
      }
    },
    ...(modelSeesImages(targetModel)
      ? {
          renderPage: async (path: string, page: number) => {
            const rendered = await renderDocumentPage(path, page);
            try {
              await attachmentPut(rendered.base64);
            } catch {
              // The receipt keeps the image markers; the library is untouched.
            }
            return rendered;
          },
        }
      : {}),
    movePending: () => movePlanRef.current !== null,
    looseChat: () => movePlanRef.current?.kind === "new",
    permission: (request) =>
      new Promise<ToolPermissionDecision>((resolve) => {
        const mcpKey =
          request.mcp === undefined
            ? undefined
            : `${request.mcp.serverId}\0${request.mcp.tool}\0${request.mcp.signature}`;
        if (mcpKey !== undefined) {
          if (mcpAllowedRef.current.has(mcpKey)) {
            resolve("allow-chat");
            return;
          }
        } else if (
          allowWritesRef.current &&
          movePlanRef.current === null &&
          request.name !== "save_note" &&
          request.name !== "create_theme" &&
          request.name !== "save_skill" &&
          !isLinkedToolPath(request.path)
        ) {
          resolve("allow-chat");
          return;
        }
        pendingWriteRef.current = {
          callId: request.callId,
          resolve,
          ...(mcpKey === undefined ? {} : { mcpKey }),
        };
        setWaiting(true);
        workspace.onNeedsYou(true);
      }),
    autoAllowsWrites: () => allowWritesRef.current,
    webFetch: (url) => webFetch(url),
    ownSearch: (engine, query) => webSearchOwn(engine, query),
    themeState: async () => {
      const state = loadThemeState();
      return { current: state.current, own: state.own, accent: loadAccent() };
    },
    themeSave: async (state, accent) => {
      saveThemeState(state);
      saveAccent(accent as Accent);
      restoreSavedLook();
    },
    themeId: () => `own-${crypto.randomUUID()}`,
    skillsList: async () => {
      if (typeof ipcSkillsList !== "function") return [];
      const entries = await ipcSkillsList();
      return Array.isArray(entries) ? entries : [];
    },
    skillsOff: () => loadSkillsOff(),
    skillsReadFile: async (folder, file) => {
      const raw = await ipcSkillsRead(folder, file);
      return typeof raw === "string" ? raw : raw.contents;
    },
    skillsWrite: async (folder, contents, fingerprint) => {
      const result = await ipcSkillsWrite(folder, contents, fingerprint);
      if (result?.conflict !== undefined) {
        throw new Error(
          "That file changed since the diff was shown. Ask again to see the new diff.",
        );
      }
      return result;
    },
    skillsEnable: (folder) => {
      enableSavedSkill(folder);
    },
    skillsTrash: async (folder) => {
      const name = await ipcSkillsTrash(folder);
      bumpSkills();
      return name;
    },
    mcpReady: async (serverId, tool) => {
      try {
        const ready = await ipcMcpServerReady(serverId, tool);
        if (ready.ok && typeof ready.signature === "string") {
          return { ok: true, signature: ready.signature };
        }
        return { ok: false, error: ready.error ?? "That tool isn't available." };
      } catch {
        return { ok: false, error: "That server isn't available." };
      }
    },
    mcpCall: async (request) => {
      try {
        const response = await ipcMcpCall({
          callId: request.callId,
          serverId: request.serverId,
          tool: request.toolName,
          arguments: request.input,
          timeoutMs: request.timeoutMs,
        });
        if (response.ok && response.reply !== undefined) {
          return {
            ok: true,
            reply: {
              content: response.reply.content,
              ...(response.reply.structuredContent === undefined
                ? {}
                : { structuredContent: response.reply.structuredContent }),
              isError: response.reply.isError === true,
            },
          };
        }
        return { ok: false, error: response.error ?? "The server didn't answer." };
      } catch (error: unknown) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : "The server didn't answer.",
        };
      }
    },
    mcpCancel: (callId) => {
      void ipcMcpCancelCall(callId).catch(() => {});
    },
    search: async (root, path, query, glob, options) => {
      const searchOptions = options ?? { regex: false, words: [] };
      try {
        return await searchWithDocuments(root, path, query, glob, searchOptions, {
          validatePattern: (pattern) => toolSearchValidate(pattern),
          pendingDocs: async (searchRoot, searchPath, searchGlob) => {
            try {
              return await toolSearchDocsPending(searchRoot, searchPath, searchGlob);
            } catch {
              return [];
            }
          },
          putDoc: (searchRoot, docPath, size, modified, pages) =>
            toolSearchDocPut(searchRoot, docPath, size, modified, pages),
          unreadableDoc: (searchRoot, docPath, size, modified) =>
            toolSearchDocUnreadable(searchRoot, docPath, size, modified),
          readDocument: (docPath) =>
            readDocument(docPath, undefined, host.project ?? toolRoot, {
              download: false,
            }),
          now: () => Date.now(),
          toolSearch: (searchRoot, searchPath, searchQuery, searchGlob, opts) =>
            toolSearch(
              searchRoot,
              searchPath,
              searchQuery,
              searchGlob,
              opts.regex,
              opts.words,
            ),
        });
      } catch (error: unknown) {
        const kind =
          typeof error === "object" && error !== null && "kind" in error
            ? (error as { kind?: unknown }).kind
            : null;
        if (kind === "bad_pattern") throw error;
        if (usesOwnFolder()) {
          const project = host.project ?? toolRoot;
          const exists = await libraryList(project).then(
            () => true,
            () => false,
          );
          if (!exists) return { hits: [], stopped: false };
        }
        throw error;
      }
    },
  };
  const helperSettings = loadHelpers();
  const helperCatalog = toolCatalog();
  const helperConfig: HelperReplyOptions =
    deps.helpers === undefined
      ? {
          on: helperSettings.on,
          models: helperSettings.models,
          catalog: helperCatalog,
        }
      : {
          ...deps.helpers,
          catalog: deps.helpers.catalog ?? helperCatalog,
        };
  const delegateOffered =
    toolsEnabled &&
    helperConfig.on &&
    supportsToolsFor(targetModel);
  const effort = catalogReadyFor(targetModel)
    ? effortForModelChange(threadForSend?.effort, targetModel, effortCatalog())
    : undefined;
  const projectLinksList = toolsEnabled ? await linksForProject(toolRoot) : [];
  const replyConversation: Conversation = {
    id: baseChat.id,
    title: baseChat.title,
    model: targetModel,
    threadId,
    promptCache: { session: cacheSessionFor(baseChat.id, threadId) },
    ...(effort === undefined ? {} : { effort }),
    tools: {
      files: toolsEnabled,
      vision: toolsEnabled && modelSeesImages(targetModel),
      web: webEnabled,
      delegate: delegateOffered,
    },
    projectName: projectDirFor() || CHATS_FOLDER,
    ...(projectLinksList.length === 0 ? {} : { links: projectLinksList }),
    ...(options.memory === undefined ? {} : { memory: options.memory }),
    ...(options.about === undefined ? {} : { about: options.about }),
    ...(options.aboutTooLong === undefined ? {} : { aboutTooLong: options.aboutTooLong }),
    ...(toolsEnabled && options.skills !== undefined ? { skills: options.skills } : {}),
    ...(toolsEnabled && options.mcp !== undefined ? { mcp: options.mcp } : {}),
    ...(options.memoryOff ? { memoryOff: true } : {}),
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
    maxOutputTokens:
      targetModel.provider === "openrouter" ? maxOutputTokens : maxOutputTokensFor(targetModel),
    messages: options.preparedMessages,
  };
  const messageId = deps.newId();
  const startedAt = deps.now();
  activeMessage.current = messageId;
  activeThread.current = threadId;
  activeModel.current = targetModel;
  activeSummaryRef.current =
    chosenSummary === undefined
      ? null
      : {
          id: chosenSummary.id,
          beforeTokens: chosenSummary.beforeTokens,
          afterTokens: chosenSummary.afterTokens,
        };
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
  const assistantStored: ChatMessage = {
    id: messageId,
    parentId: null,
    role: "assistant",
    text: "",
    createdAt: startedAt,
    ...(options.movedTo === undefined ? {} : { movedTo: options.movedTo }),
  };
  const withAssistant = options.commitAssistant(baseChat, assistantStored, startedAt);
  setChat(withAssistant);
  if (options.updateWorkspaceModel) workspace.onChatModel(targetModel);
  void persist();
  setStreaming(true);
  streamingRef.current = true;
  workspace.onBusy(true);
  workspace.onChatActive();
  const trackedSend: ReplyDeps["send"] = (request, onEvent) => {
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
  const resolvedChoice = deps.searchChoice ?? deps.searchEngine ?? loadSearchChoice();
  const ownEngine = ownEngineOf(resolvedChoice);
  const ownSearchKey =
    deps.ownSearchKey ?? (ownEngine === null ? false : await searchKeyStatus(ownEngine).catch(() => false));
  const session = createReplySession(
    replyConversation,
    {
      ...deps,
      send: trackedSend,
      tools: host,
      searchChoice: resolvedChoice,
      ownSearchKey,
      helpers: {
        ...helperConfig,
        onUpdate: (update) => {
          helperConfig.onUpdate?.(update);
          onHelperUpdate(update);
        },
      },
    },
    setStats,
  );
  sessionRef.current = session;
  void consume(session, messageId);
}

function supportsToolsFor(model: ModelRef): boolean {
  return canUseTools(model, toolCatalog()).canUse;
}

function supportsWebFor(model: ModelRef): boolean {
  return canUseTools(model, toolCatalog()).canUse;
}

function joinLibraryPath(dir: string, name: string): string {
  return dir.length > 0 ? `${dir}/${name}` : name;
}

function withAttachmentLibraryPaths(
  chat: ChatFile,
  messageId: string,
  imagePaths: Map<number, string>,
  filePaths: Map<number, string>,
): ChatFile {
  if (imagePaths.size === 0 && filePaths.size === 0) return chat;
  return {
    ...chat,
    messages: chat.messages.map((message) => {
      if (message.id !== messageId) return message;
      return {
        ...message,
        ...(message.images === undefined || imagePaths.size === 0
          ? {}
          : {
              images: message.images.map((image, index) => {
                const libraryPath = imagePaths.get(index);
                return libraryPath === undefined ? image : { ...image, libraryPath };
              }),
            }),
        ...(message.files === undefined || filePaths.size === 0
          ? {}
          : {
              files: message.files.map((file, index) => {
                const libraryPath = filePaths.get(index);
                return libraryPath === undefined ? file : { ...file, libraryPath };
              }),
            }),
      };
    }),
  };
}

async function moveChatIntoFolder(
  plan: ChatMovePlan,
  ops: LibraryOpsContext,
): Promise<string | null> {
  let currentPath = entryRef.current?.path ?? null;
  if (currentPath === null) {
    await persist();
    currentPath = entryRef.current?.path ?? null;
  }
  if (currentPath === null) return null;
  const slash = currentPath.lastIndexOf("/");
  const fileName = slash === -1 ? currentPath : currentPath.slice(slash + 1);
  const target = joinLibraryPath(plan.folder, fileName);
  try {
    if (plan.kind === "migrate") {
      const oldDir = plan.filesDir ?? "";
      if (oldDir.length === 0) return null;
      await moveEntry(oldDir, plan.folder, ops);
    } else {
      await createFolderEntry(plan.folder, ops);
    }
    const moved = await renameChatEntry(currentPath, target, chatRef.current.title, ops);
    if (!moved.ok) return null;
    plannedToolRootRef.current = plan.folder;
    if (chatRef.current.filesDir !== undefined) {
      const { filesDir: _filesDir, ...rest } = chatRef.current;
      setChat(rest);
      await persist();
    }
    return plan.folder;
  } catch {
    return null;
  }
}

async function saveSentAttachments(
  chat: ChatFile,
  loadedUser: Message | undefined,
  pendingImages: ImageRef[],
  pendingFiles: FileRef[],
  planOverride?: ChatMovePlan,
): Promise<{
  imagePaths: Map<number, string>;
  filePaths: Map<number, string>;
  movedTo?: string;
  needsBump: boolean;
}> {
  const imagePaths = new Map<number, string>();
  const filePaths = new Map<number, string>();
  let needsBump = false;
  const quietOps: LibraryOpsContext = {
    ...workspace.ops,
    bumpLibrary: () => {
      needsBump = true;
    },
  };
  const toSave = attachmentSaveCandidates(loadedUser, pendingImages, pendingFiles);
  if (toSave.length === 0) return { imagePaths, filePaths, needsBump };

  let root: string;
  let movedTo: string | undefined;
  try {
    if (usesOwnFolder()) {
      const toolRoot = await plannedToolRootFor(chat);
      const plan = planOverride ?? (await planFirstMove(chat, toolRoot));
      if (plan === null) {
        root = currentToolRoot();
      } else {
        const moved = await moveChatIntoFolder(plan, quietOps);
        if (moved === null) return { imagePaths, filePaths, needsBump };
        root = moved;
        movedTo = moved;
      }
    } else {
      root = projectDirFor();
    }
  } catch {
    return { imagePaths, filePaths, needsBump };
  }

  let entries: Array<{ name: string; kind: string }> = [];
  try {
    entries = await libraryList(root);
  } catch {
    entries = [];
  }
  const existing: LibraryFileEntry[] = entries
    .filter((entry) => entry.kind !== "folder")
    .map((entry) => ({ name: entry.name }));
  let wrote = false;
  for (const item of toSave) {
    const same = existing.find((entry) => entry.name === item.name);
    if (same !== undefined && same.sha256 === undefined) {
      try {
        const buffer = await libraryReadBytes(
          joinLibraryPath(root, item.name),
          ATTACH_FILE_MAX_BYTES,
        );
        same.sha256 = sha256Hex(new Uint8Array(buffer));
      } catch {
        same.sha256 = null;
      }
    }
    const chosen = uniqueLibraryFileName(existing, item.name, item.sha256);
    const path = joinLibraryPath(root, chosen.name);
    if (!chosen.reuse) {
      try {
        await libraryPutBytes(path, item.base64);
        wrote = true;
      } catch {
        continue;
      }
      existing.push({ name: chosen.name, sha256: item.sha256 });
    }
    if (item.type === "image") imagePaths.set(item.index, path);
    else filePaths.set(item.index, path);
  }
  if (wrote) needsBump = true;
  return {
    imagePaths,
    filePaths,
    ...(movedTo === undefined ? {} : { movedTo }),
    needsBump,
  };
}

function patchChat(updater: (chat: ChatFile) => ChatFile): ChatFile {
  const next = updater(chatRef.current);
  setChat(next);
  return next;
}

async function sendText(
  text: string,
  pendingImages: ImageRef[] = [],
  pendingFiles: FileRef[] = [],
  onStopped?: () => void,
): Promise<void> {
  if (streaming || preparing || sendingRef.current || summaryRunningRef.current) {
    onStopped?.();
    return;
  }
  if (
    text.trim().length === 0 &&
    pendingImages.length === 0 &&
    pendingFiles.length === 0
  ) {
    return;
  }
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
    ...(pendingImages.length === 0 ? {} : { images: pendingImages.map(imageRefOf) }),
    ...(pendingFiles.length === 0
      ? {}
      : { files: pendingFiles.map(storedFileRef) }),
  };
  const baseMainId = base.threads[0]?.id ?? "main";
  const firstMain =
    draft === null &&
    openThreadRef.current === baseMainId &&
    threadPath(base, baseMainId).length === 0;
  const baseThreadId = draft ? null : openThreadRef.current;
  const threadForModel = draft ? undefined : base.threads.find((item) => item.id === baseThreadId);
  if (!draft && !threadForModel) {
    onStopped?.();
    return;
  }
  const targetModel = draft?.model ?? threadForModel?.model ?? initialModel ?? PLACEHOLDER_MODEL;
  const pathBefore: Message[] = draft
    ? pathToMessage(base, draft.forkedFrom).map(toMessage)
    : threadPath(base, baseThreadId ?? "").map(toMessage);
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
  let context: Awaited<ReturnType<typeof readSendContext>>;
  try {
    context = await readSendContext(base);
  } catch (error: unknown) {
    sendingRef.current = false;
    setSendError(error instanceof Error ? error.message : "Couldn't read this folder.");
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
  const loadedUser = loadedMessages[loadedMessages.length - 1];
  const toSave = attachmentSaveCandidates(loadedUser, pendingImages, pendingFiles);
  let movePlanForSave: ChatMovePlan | undefined;
  let saveDenied = false;
  if (toSave.length > 0 && usesOwnFolder()) {
    const toolRoot = await plannedToolRootFor(next);
    const plan = await planFirstMove(next, toolRoot);
    if (plan !== null) {
      setAttachMovePrompt({
        messageId: userMessage.id,
        plan,
        count: toSave.length,
      });
      const decision = await new Promise<"allow" | "deny">((resolve) => {
        attachMoveResolve.current = resolve;
      });
      if (!aliveRef.current) {
        setAttachMovePrompt(null);
        attachMoveResolve.current = null;
        sendingRef.current = false;
        return;
      }
      if (decision === "allow") {
        movePlanForSave = plan;
      } else {
        saveDenied = true;
        next = markFilesNotSaved(next, userMessage.id, toSave);
        if (next !== chatRef.current) setChat(next);
      }
    }
  }
  let movedTo: string | undefined;
  let needsBump = false;
  if (!saveDenied) {
    try {
      const saved = await saveSentAttachments(
        next,
        loadedUser,
        pendingImages,
        pendingFiles,
        movePlanForSave,
      );
      movedTo = saved.movedTo;
      needsBump = saved.needsBump;
      next = withAttachmentLibraryPaths(next, userMessage.id, saved.imagePaths, saved.filePaths);
      if (next !== chatRef.current) setChat(next);
    } catch {
      // A failed save never blocks the send; the tile falls back to its failed-save title.
    }
  }
  sendingRef.current = false;
  await startReply({
    baseChat: next,
    threadId,
    targetModel,
    preparedMessages: prepared.messages,
    newMessageId: userMessage.id,
    ...context,
    ...(movedTo === undefined ? {} : { movedTo }),
    updateWorkspaceModel: true,
    commitAssistant: (chat, assistant, startedAt) =>
      appendAssistant(chat, threadId, assistant, startedAt),
  });
  if (needsBump) {
    await persist();
    workspace.ops.bumpLibrary();
  }
  if (draft) workspace.ops.bumpLibrary();
}

async function startRedoReply(replyId: string, targetModel: ModelRef): Promise<void> {
  if (streaming || preparing || sendingRef.current || summaryRunningRef.current) return;
  setSendError(null);
  setSummaryUi(null);
  summaryRetryRef.current = null;
  const base = chatRef.current;
  const threadId = openThreadRef.current;
  let pathMessages: Message[];
  try {
    pathMessages = startRedo(base, threadId, replyId).map(toMessage);
  } catch {
    return;
  }
  sendingRef.current = true;
  let loadedMessages: Message[];
  try {
    loadedMessages = await loadMessagesForSend(pathMessages);
  } catch (error: unknown) {
    sendingRef.current = false;
    setSendError(error instanceof Error ? error.message : "Missing image");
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
    return;
  }
  let context: Awaited<ReturnType<typeof readSendContext>>;
  try {
    context = await readSendContext(base);
  } catch (error: unknown) {
    sendingRef.current = false;
    setSendError(error instanceof Error ? error.message : "Couldn't read this folder.");
    return;
  }
  sendingRef.current = false;
  const baseWithRefs = withPreparedImages(base, new Map(prepared.refsById));
  setEditing(null);
  const redoMessageId = pathMessages[pathMessages.length - 1]?.id ?? null;
  await startReply({
    baseChat: baseWithRefs,
    threadId,
    targetModel,
    preparedMessages: prepared.messages,
    newMessageId: redoMessageId,
    ...context,
    updateWorkspaceModel: false,
    commitAssistant: (chat, assistant) => commitRedo(chat, threadId, replyId, assistant),
  });
}

async function startEditReply(messageId: string, text: string): Promise<void> {
  if (streaming || preparing || sendingRef.current || summaryRunningRef.current) return;
  setSendError(null);
  setSummaryUi(null);
  summaryRetryRef.current = null;
  const base = chatRef.current;
  const threadId = openThreadRef.current;
  const original = base.messages.find((message) => message.id === messageId);
  if (!original || original.role !== "user") return;
  const thread = base.threads.find((item) => item.id === threadId);
  if (!thread) return;
  const targetModel = composerModel ?? thread.model;
  const editAt = deps.now();
  const newId = deps.newId();
  let next: ChatFile;
  try {
    next = commitEdit(base, threadId, messageId, text, {
      id: newId,
      createdAt: editAt,
      line: storedNowLine(new Date(editAt), localTimeZone()),
    });
  } catch {
    return;
  }
  const pathMessages = pathToMessage(next, newId).map(toMessage);
  sendingRef.current = true;
  let loadedMessages: Message[];
  try {
    loadedMessages = await loadMessagesForSend(pathMessages);
  } catch (error: unknown) {
    sendingRef.current = false;
    setSendError(error instanceof Error ? error.message : "Missing image");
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
    return;
  }
  let context: Awaited<ReturnType<typeof readSendContext>>;
  try {
    context = await readSendContext(base);
  } catch (error: unknown) {
    sendingRef.current = false;
    setSendError(error instanceof Error ? error.message : "Couldn't read this folder.");
    return;
  }
  sendingRef.current = false;
  next = withPreparedImages(next, new Map(prepared.refsById));
  pendingScrollId.current = newId;
  pinnedUserId.current = newId;
  pinnedFinishedRef.current = false;
  spacerSettledRef.current = null;
  setSpacerSettled(false);
  cancelSpacerSettle();
  setEditing(null);
  await startReply({
    baseChat: next,
    threadId,
    targetModel,
    preparedMessages: prepared.messages,
    newMessageId: newId,
    ...context,
    updateWorkspaceModel: true,
    commitAssistant: (chat, assistant, startedAt) =>
      appendAssistant(chat, threadId, assistant, startedAt),
  });
}

function beginEdit(messageId: string): void {
  if (streaming) return;
  const message = chatRef.current.messages.find((item) => item.id === messageId);
  if (!message || message.role !== "user") return;
  setSummaryUi(null);
  summaryRetryRef.current = null;
  setEditing({ messageId, text: message.text });
}

function switchVersion(messageId: string): void {
  if (streaming) return;
  const current = chatRef.current;
  let next: ChatFile;
  try {
    next = showVersion(current, openThreadRef.current, messageId);
  } catch {
    return;
  }
  if (next === current) return;
  setChat(next);
  void persist();
  const target = next.messages.find((message) => message.id === messageId);
  const receiptId =
    target?.role === "assistant" && target.receiptId
      ? target.receiptId
      : newestReceiptId(next, openThreadRef.current);
  const pathMessages = threadPath(next, openThreadRef.current).map(toMessage);
  setSelectedReceiptId(receiptId);
  workspace.onChatReceipt(selectionFor(next, pathMessages, receiptId));
  workspace.ops.bumpLibrary();
}

function openRedoModelPicker(replyId: string): void {
  const picker = modelPickerRef.current;
  if (!picker) return;
  picker((chosen) => {
    void startRedoReply(replyId, chosen);
  });
}

function sendMessage(research = false): void {
  if (composerModel === null) return;
  if (composerModel.provider === "demo") {
    setSendError("Demo was removed. Pick a model to continue.");
    return;
  }
  if (quotes.length > 0 && draft.trim().length === 0) return;
  const waitingPlan = threadPath(chatRef.current, openThreadRef.current).find(
    (message) => message.research?.state === "plan" && message.research.parts.length > 0,
  );
  if (waitingPlan !== undefined) cancelResearchPlan(waitingPlan.id, false);
  const fileRefs = attachmentFiles
    .map((file) => pendingFileRef(file))
    .filter((file): file is FileRef => file !== null);
  const text = quotes.length > 0 ? messageWithQuotes(quotes, draft) : draft;
  if (research && attachments.length === 0 && fileRefs.length === 0) {
    void startResearch(text);
    return;
  }
  void sendText(text, attachments, fileRefs);
}

function stop(): void {
  if (researchRunRef.current !== null) {
    stopResearchRun();
    return;
  }
  const cancelPreparing = preparingCancelRef.current;
  if (cancelPreparing !== null) {
    preparingCancelRef.current = null;
    cancelPreparing();
    return;
  }
  if (summaryRunningRef.current) {
    stopSummary();
    return;
  }
  if (!streaming || finished.current) return;
  flushStream();
  const session = sessionRef.current;
  const pending = pendingWriteRef.current;
  if (pending !== null) {
    pendingWriteRef.current = null;
    const denied = liveRoundsRef.current.map((round) => ({
      ...round,
      calls: round.calls.map((call) =>
        call.id === pending.callId && call.state === "pending"
          ? {
              ...call,
              state: "denied" as const,
              result: deniedResult(),
            }
          : call,
      ),
    }));
    updateLiveRounds(denied);
    pending.resolve("deny");
  }
  setWaiting(false);
  workspace.onNeedsYou(false);
  const stoppingModel = activeModel.current;
  if (
    stoppingModel.provider === "anthropic" ||
    stoppingModel.provider === "openai" ||
    stoppingModel.provider === "deepseek" ||
    stoppingModel.provider === "openrouter" ||
    stoppingModel.provider === "ollama" ||
    stoppingModel.provider === "ollama-cloud"
  ) {
    const ids = new Set(activeSendIds.current);
    const id = session?.sendId();
    if (id) ids.add(id);
    for (const sendId of ids) void cancelSend(sendId);
  }
  if (session) {
    const stopped = session.stop(deps.now());
    freezeRunningHelpers();
    settle(stopped);
  }
}

function decideWrite(callId: string, decision: ToolPermissionDecision): void {
  const pending = pendingWriteRef.current;
  if (!pending || pending.callId !== callId) return;
  pendingWriteRef.current = null;
  setWaiting(false);
  workspace.onNeedsYou(false);
  if (decision === "allow-chat") {
    if (pending.mcpKey !== undefined) {
      mcpAllowedRef.current.add(pending.mcpKey);
    } else {
      allowWritesRef.current = true;
      setAllowWrites(true);
      setAllowWritesFirstId(callId);
    }
  }
  pending.resolve(decision);
}

function decideAttachMove(decision: "allow" | "deny"): void {
  const resolve = attachMoveResolve.current;
  if (resolve === null) return;
  attachMoveResolve.current = null;
  setAttachMovePrompt(null);
  resolve(decision);
}

function updateCallState(messageId: string, callId: string, state: ToolCall["state"]): void {
  const current = chatRef.current;
  setChat({
    ...current,
    messages: current.messages.map((message) =>
      message.id !== messageId || message.rounds === undefined
        ? message
        : {
            ...message,
            rounds: message.rounds.map((round) => ({
              ...round,
              calls: round.calls.map((call) =>
                call.id === callId ? { ...call, state } : call,
              ),
            })),
          },
    ),
  });
  if (activeMessage.current === messageId) {
    updateLiveRounds(
      liveRoundsRef.current.map((round) => ({
        ...round,
        calls: round.calls.map((call) =>
          call.id === callId ? { ...call, state } : call,
        ),
      })),
    );
  }
}

async function undoCall(messageId: string, call: ToolCall): Promise<void> {
  setUndoError(null);
  try {
    const project = currentToolRoot();
    if (call.name === "save_note") {
      if (call.undoId === undefined) throw new Error("No undo copy.");
      const stored = await undoGet(call.undoId);
      const payload = parseNoteUndo(stored);
      if (payload === null) throw new Error("No undo copy.");
      if (payload.isNew) {
        await ipcNotesTrash(payload.slug);
      } else {
        const current = await ipcNotesRead(payload.slug);
        if (current !== payload.written) {
          setUndoError("This note changed after the save. Undo would lose those changes.");
          return;
        }
        const restored = await ipcNotesWrite(payload.slug, payload.previous);
        if (restored?.conflict !== undefined) {
          setUndoError("This note changed after the save. Undo would lose those changes.");
          return;
        }
      }
      updateCallState(messageId, call.id, "undone");
      bumpMemory();
      workspace.ops.bumpLibrary();
      await persist();
      return;
    }
    if (call.name === "save_skill") {
      if (call.undoId === undefined) throw new Error("No undo copy.");
      const stored = await undoGet(call.undoId);
      const payload = parseSkillUndo(stored);
      if (payload === null) throw new Error("No undo copy.");
      if (payload.isNew) {
        let current: string | null = null;
        try {
          const raw = await ipcSkillsRead(payload.folder, "SKILL.md");
          current = typeof raw === "string" ? raw : raw.contents;
        } catch {
          current = null;
        }
        if (current === null || current !== payload.written) {
          setUndoError("This skill changed after the save. Undo would lose those changes.");
          return;
        }
        await ipcSkillsTrash(payload.folder);
      } else {
        let raw: Awaited<ReturnType<typeof ipcSkillsRead>>;
        try {
          raw = await ipcSkillsRead(payload.folder, "SKILL.md");
        } catch {
          setUndoError("This skill changed after the save. Undo would lose those changes.");
          return;
        }
        const current = typeof raw === "string" ? raw : raw.contents;
        if (current !== payload.written) {
          setUndoError("This skill changed after the save. Undo would lose those changes.");
          return;
        }
        const fingerprint = typeof raw === "string" ? null : raw.fingerprint;
        let restored: Awaited<ReturnType<typeof ipcSkillsWrite>>;
        try {
          restored = await ipcSkillsWrite(payload.folder, payload.previous, fingerprint);
        } catch (error: unknown) {
          const message =
            typeof error === "object" &&
            error !== null &&
            "message" in error &&
            typeof (error as { message?: unknown }).message === "string"
              ? (error as { message: string }).message
              : "";
          if (message.includes("changed since the diff was shown")) {
            setUndoError("This skill changed after the save. Undo would lose those changes.");
            return;
          }
          throw error;
        }
        if (restored?.conflict !== undefined) {
          setUndoError("This skill changed after the save. Undo would lose those changes.");
          return;
        }
      }
      updateCallState(messageId, call.id, "undone");
      bumpSkills();
      await persist();
      return;
    }
    if (call.name === "create_theme") {
      if (call.undoId === undefined) throw new Error("No undo copy.");
      const stored = await undoGet(call.undoId);
      const payload = parseThemeUndo(stored);
      if (payload === null) throw new Error("No undo copy.");
      const current = loadThemeState();
      const outcome = undoTheme(payload, current);
      if (!outcome.ok) {
        setUndoError(outcome.error);
        return;
      }
      saveThemeState(outcome.state);
      if (outcome.restoreAccent !== null) {
        saveAccent(outcome.restoreAccent as Accent);
        restoreSavedLook();
      }
      updateCallState(messageId, call.id, "undone");
      await persist();
      return;
    }
    if (call.name === "remember") {
      const raw = typeof call.input.fact === "string" ? call.input.fact : "";
      const checked = normalizeFact(raw);
      if (!checked.ok) throw new Error("Invalid fact.");
      const fresh = await memoryRead();
      const target = parseMemory(fresh).facts.find((fact) => fact.text === checked.text);
      if (!target) throw new Error("No fact.");
      const restored = await memoryWrite(forgetFact(fresh, target.line));
      if (restored?.conflict !== undefined) {
        setUndoError("This note changed after the save. Undo would lose those changes.");
        return;
      }
      updateCallState(messageId, call.id, "undone");
      bumpMemory();
      await persist();
      return;
    }
    if (call.name === "create_file" || call.name === "create_document") {
      const raw = typeof call.input.path === "string" ? call.input.path : "";
      const resolved = resolveToolPath(project, raw);
      const removed = new Set<string>([resolved]);
      if (isLinkedToolPath(resolved)) await linkTrash(project, resolved);
      else await libraryTrash(resolved);
      updateCallState(messageId, call.id, "undone");
      const afterUndo = chatRef.current;
      const made = afterUndo.made?.filter((item) => !removed.has(item.path));
      if (made === undefined || made.length === 0) {
        const { made: _made, ...rest } = afterUndo;
        setChat(rest);
      } else {
        setChat({ ...afterUndo, made });
      }
      workspace.ops.bumpLibrary();
      await persist();
      workspace.ops.bumpLibrary();
      return;
    }
    if (
      call.name === "edit_file" ||
      call.name === "update_about" ||
      call.name === "replace_file"
    ) {
      if (call.undoId === undefined) throw new Error("No undo copy.");
      const previous = await undoGet(call.undoId);
      const raw =
        call.name === "update_about"
          ? "about.md"
          : typeof call.input.path === "string"
            ? call.input.path
            : "";
      const resolved = resolveToolPath(project, raw);
      if (documentFormat(resolved) !== null && call.name !== "update_about") {
        await restoreDocumentUndo(previous, resolved, {
          putBytes: async (path, bytes) => {
            if (isLinkedToolPath(path)) {
              await linkPutBytes(project, path, bytesToBase64(bytes));
            } else {
              await libraryPutBytes(path, bytesToBase64(bytes));
            }
          },
          untrash: async (trashName, path) => {
            if (isLinkedToolPath(path)) throw new Error("A linked sidecar can't be restored.");
            await libraryUntrash(trashName, path);
          },
        });
        updateCallState(messageId, call.id, "undone");
        workspace.ops.bumpLibrary();
        await persist();
        workspace.ops.bumpLibrary();
        return;
      }
      const currentText = isLinkedToolPath(resolved)
        ? await linkRead(project, resolved)
        : await libraryRead(resolved);
      let written: string;
      if (call.name === "update_about" || call.name === "replace_file") {
        written = typeof call.input.content === "string" ? call.input.content : "";
      } else {
        const oldText = typeof call.input.old_text === "string" ? call.input.old_text : "";
        const newText = typeof call.input.new_text === "string" ? call.input.new_text : "";
        const index = oldText.length > 0 ? previous.indexOf(oldText) : -1;
        if (index === -1 || index !== previous.lastIndexOf(oldText)) {
          throw new Error("changed");
        }
        written = previous.slice(0, index) + newText + previous.slice(index + oldText.length);
      }
      if (currentText !== written) {
        setUndoError("This file changed after the edit. Undo would lose those changes.");
        return;
      }
      if (isLinkedToolPath(resolved)) await linkWrite(project, resolved, previous);
      else await toolWrite(resolved, previous);
      updateCallState(messageId, call.id, "undone");
      workspace.ops.bumpLibrary();
      await persist();
      workspace.ops.bumpLibrary();
    }
  } catch {
    setUndoError("That change could not be undone.");
  }
}


  return {
    compact,
    sendText,
    startResearch,
    stop,
    beginEdit,
    switchVersion,
    openRedoModelPicker,
    sendMessage,
    decideWrite,
    decideAttachMove,
    undoCall,
    startRedoReply,
    startEditReply,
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
