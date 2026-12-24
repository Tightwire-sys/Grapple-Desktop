import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  pathToMessage,
  threadPath,
} from "../../core/chat-file";
import type {
  BranchDraft,
  ChatFile,
  ChatMessage,
  ChatThread,
} from "../../core/chat-file";
import { quotePassage } from "../../core/asides";
import { computeReceiptCache, newestCacheReceipt } from "../../core/cache";
import { describeErrorFor } from "../../core/errors";
import {
  researchModelPricing,
  researchReportEstimateCents,
  researchSpentForMessage,
} from "../../core/research/spend";
import { researchPagesRead } from "../../core/research/sources";
import { helperCallFromUpdate } from "../../core/helpers/run-helper";
import type { HelperUpdate } from "../../core/helpers/run-helper";
import {
  chatMoveNotice,
  legacyFolderName,
  moveFolderName,
} from "../../core/chat-move";
import type { ChatMovePlan } from "../../core/chat-move";
import {
  CHATS_FOLDER,
  CLOUD_FAIL_MS,
  CLOUD_SLOW_MS,
  EMPTY_STATE_SCALE,
  QUOTE_MAX,
  RESEARCH_LIMIT_DEFAULT_CENTS,
  STREAM_FLUSH_MS,
  SYNC_POLL_MS,
  TOOL_CATALOG_WAIT_MS,
  TOOLS_DEFAULT_ON,
  WEB_SEARCH_DEFAULT_ON,
} from "../../core/config";
import { pendingFileRef } from "../../core/attachments";
import type { PendingFile } from "../../core/attachments";
import type { OllamaShowInfo } from "../../core/effort";
import { messageTime } from "../../core/library-view";
import { contextWindowFor, maxOutputTokensFor } from "../../core/model-limits";
import { computeReceiptSaved } from "../../core/savings";
import {
  composerPlaceholder,
  modelButtonName,
} from "../../core/model-display";
import {
  modelDisplayLabel,
  useOpenRouterModelCatalog,
} from "../model-names";
import OverflowText from "../primitives/OverflowText";
import type {
  ReplySession,
  ReplyStats,
} from "../../core/reply-session";
import { parentOf } from "../../core/paths";
import {
  projectFolderOf,
  projectOf,
} from "../../core/tabs";
import type { ToolPermissionDecision } from "../../core/tools/execute";
import {
  UNKNOWN_VISION_REASON,
  canSeeImages,
  imagesAsNotes,
} from "../../core/vision";
import type {
  FileRef,
  ImageRef,
  LoadedImage,
  Message,
  ModelRef,
  Receipt,
  ToolRoundView,
} from "../../core/types";
import { countWords } from "../../core/words";
import {
  NO_VERSIONS,
  PLACEHOLDER_MODEL,
  copyRounds,
  attachmentMoveSentence,
  emptyChat,
  isAboutFile,
  newestReceiptId,
  sameVersions,
  selectionFor,
  summaryReceiptSelection,
  toMessage,
  versionMapFor,
} from "../../core/chat-panel";
import type { VersionInfo } from "../../core/chat-panel";
import { useMetaMeasure } from "./use-meta-measure";
import { libraryList } from "../../ipc/library";
import {
  createChatKey,
  getChatEntry,
  loadChatEntry,
  reloadChatEntry,
  releaseChatEntry,
  retainChatEntry,
  retryChatDownload,
  setChatEntry,
  useChatEntry,
} from "../files/chat-store";
import { CloudWait } from "../files/cloud";
import type { ChatStoreEntry } from "../files/chat-store";
import {
  chatDraftKey,
  folderDraftKey,
} from "../../core/drafts";
import {
  claimDraftKey,
  flushDrafts,
  getDraft,
  putDraft,
  useDraftsReady,
} from "../files/drafts";
import type { DraftClaim } from "../files/drafts";
import { pollChanges } from "../files/sync-api";
import { applyFindHighlight, clearFindHighlight } from "../files/search-highlight";
import type { FindJump } from "./find-jump";
import { FolderSmallIcon } from "../icons/FileIcons";
import type { MarkdownMark } from "../Markdown";
import AskPopover from "./AskPopover";
import CacheReadout from "../CacheReadout";
import type {
  AskTarget,
  PendingAsideView,
} from "./AskPopover";
import PromptComposer from "../composer/PromptComposer";
import PixelArt from "../pixels/PixelArt";
import IconV2 from "../pixels/IconV2";
import { useReplyDeps } from "../reply-deps";
import { useContextMenu } from "../menu/ContextMenu";
import { isTextInput } from "../menu/ContextMenu";
import {
  copyText,
  useCopyFeedback,
} from "../menu/clipboard";
import {
  AssistantMessage,
  FragmentWithBranch,
  MessageAttachments,
  VersionSwitcher,
} from "./ChatMessages";
import Markdown from "../Markdown";
import { createChatActions } from "./chat-actions";
import type {
  ActiveResearchRun,
  ResearchLiveState,
  SummaryUiState,
} from "./chat-actions";
import type { ResearchCardProps } from "./ResearchCard";
import { summaryForMessages } from "../../core/summary";
import { createChatExtras } from "./chat-extras";
import type { SelectionBarState } from "./chat-extras";
import { createChatThreads } from "./chat-threads";
import { useChatScroll } from "./use-chat-scroll";
import { useChatStatus } from "./use-chat-status";
import { useWorkspace } from "./workspace-context";
import type { ChatView } from "./workspace-context";
import type { ExportChatRequest } from "../export-target";

/** One open chat: its chat file, open thread, prompt, stream and selected reply. */
export default function ChatPanel({
  panelId,
  file,
  initialThread,
  initialModel,
  noProviderConnected,
  renameToken = 0,
  initialPrompt,
  initialImages,
  initialFiles,
  initialTools,
  initialEffort,
  initialResearch,
  active = false,
  onExportChat,
  onRegisterStop,
  onChatView,
  onRegisterThreadSelect,
  onRegisterThreadPromote,
  onRegisterThreadRemove,
  onRegisterThreadRename,
  onRegisterMemoryToggle,
  onRegisterChatRename,
  onThreadChange,
  onDraftChange,
  findJump,
  onFindJumpDone,
  findClear,
}: {
  panelId: string;
  file: string | null;
  initialThread?: string;
  initialModel: ModelRef | null;
  noProviderConnected?: boolean;
  renameToken?: number;
  initialPrompt?: string;
  initialImages?: LoadedImage[];
  initialFiles?: PendingFile[];
  initialTools?: ChatFile["tools"];
  initialEffort?: import("../../core/effort").EffortLevel;
  initialResearch?: boolean;
  active?: boolean;
  onExportChat?: (request: ExportChatRequest) => void;
  onRegisterStop?: (stop: (() => void) | null) => void;
  onChatView?: (view: ChatView | null) => void;
  onRegisterThreadSelect?: (select: ((threadId: string) => void) | null) => void;
  onRegisterThreadPromote?: (
    promote: ((threadId: string) => Promise<string | null>) | null,
  ) => void;
  onRegisterThreadRemove?: (
    remove: ((threadId: string) => Promise<string | null>) | null,
  ) => void;
  onRegisterThreadRename?: (
    rename: ((threadId: string, name: string) => Promise<string | null>) | null,
  ) => void;
  onRegisterMemoryToggle?: (toggle: ((off: boolean) => void) | null) => void;
  onRegisterChatRename?: (rename: ((title: string) => Promise<boolean>) | null) => void;
  onThreadChange?: (thread: string | undefined) => void;
  onDraftChange?: (hasDraft: boolean) => void;
  findJump?: FindJump | null;
  onFindJumpDone?: (token: number) => void;
  findClear?: number | null;
}) {
  const workspace = useWorkspace();
  const workspaceRef = useRef(workspace);
  workspaceRef.current = workspace;
  const closeReceipt = useCallback(() => workspaceRef.current.onCloseReceipt(), []);
  const deps = useReplyDeps();
  const chatIdRef = useRef<string | null>(null);
  const createdAtRef = useRef<string | null>(null);
  if (chatIdRef.current === null) chatIdRef.current = deps.newId();
  if (createdAtRef.current === null) createdAtRef.current = deps.now();
  const keyRef = useRef<string>(file ?? createChatKey(panelId));
  const entryRef = useRef<ChatStoreEntry | null>(null);
  if (
    file !== null &&
    entryRef.current !== null &&
    entryRef.current.path === file &&
    keyRef.current !== file
  ) {
    keyRef.current = file;
  } else if (
    entryRef.current !== null &&
    getChatEntry(keyRef.current) === undefined &&
    entryRef.current.path !== null
  ) {
    keyRef.current = entryRef.current.path;
  }
  const entry = useChatEntry(keyRef.current, () =>
    emptyChat(
      chatIdRef.current ?? panelId,
      createdAtRef.current ?? deps.now(),
      initialModel ?? PLACEHOLDER_MODEL,
      initialTools,
      initialEffort,
    ),
  );
  entryRef.current = entry;
  const chatState = entry.chat;
  const chatRef = useRef<ChatFile>(chatState);
  chatRef.current = chatState;
  const openError = file !== null && !isAboutFile(file) ? entry.error : null;
  const cloudDownloading =
    file !== null && !isAboutFile(file) && !entry.loaded && entry.download === "downloading";
  const cloudFailedState =
    file !== null && !isAboutFile(file) && !entry.loaded && entry.download === "failed";
  const [cloudSlow, setCloudSlow] = useState(false);
  const [cloudTimedOut, setCloudTimedOut] = useState(false);
  const historyReady = file === null || isAboutFile(file) || entry.loaded || entry.error !== null;
  const initializedEntry = useRef<ChatStoreEntry | null>(null);
  const [openThreadId, setOpenThreadId] = useState("main");
  const [draftBranch, setDraftBranch] = useState<BranchDraft | null>(null);
  const [focusToken, setFocusToken] = useState(0);
  const [draft, setDraftRaw] = useState("");
  const [draftAdopt, setDraftAdopt] = useState(0);
  const [quotes, setQuotesRaw] = useState<string[]>([]);
  const draftRef = useRef(draft);
  const quotesRef = useRef(quotes);
  draftRef.current = draft;
  quotesRef.current = quotes;
  const findOwner = useRef({});
  const findActiveRef = useRef(false);
  const appliedFindTokenRef = useRef<number | null>(null);
  const prevThreadIdRef = useRef(openThreadId);
  const prevBranchRef = useRef<string | null>(draftBranch?.forkedFrom ?? null);
  const skipThreadClearRef = useRef<string | null>(null);
  const seenFindClearRef = useRef<number | null>(null);
  const clearFind = useCallback(() => {
    if (!findActiveRef.current) return;
    findActiveRef.current = false;
    clearFindHighlight(findOwner.current);
  }, []);
  const draftKeyRef = useRef<string | null>(null);
  const draftBoundKeyRef = useRef<string | null>(null);
  const draftOwnerRef = useRef(false);
  const draftTouchedRef = useRef(false);
  const draftClaimRef = useRef<DraftClaim | null>(null);
  const draftSkipLoadRef = useRef(
    (initialPrompt !== undefined && initialPrompt.trim().length > 0) ||
      (initialImages !== undefined && initialImages.length > 0) ||
      (initialFiles !== undefined && initialFiles.length > 0),
  );
  const draftsReady = useDraftsReady();
  function persistDraft(key: string | null, text: string, quoteList: string[]): void {
    if (key === null || !draftOwnerRef.current) return;
    putDraft(key, text, quoteList);
  }
  function setDraft(action: string | ((current: string) => string)): void {
    const next = typeof action === "function" ? action(draftRef.current) : action;
    if (next === draftRef.current) return;
    draftTouchedRef.current = true;
    draftRef.current = next;
    setDraftRaw(next);
    persistDraft(draftKeyRef.current, next, quotesRef.current);
  }
  function setQuotes(action: string[] | ((current: string[]) => string[])): void {
    const next = typeof action === "function" ? action(quotesRef.current) : action;
    if (next === quotesRef.current) return;
    draftTouchedRef.current = true;
    quotesRef.current = next;
    setQuotesRaw(next);
    persistDraft(draftKeyRef.current, draftRef.current, next);
  }
  const draftChangeRef = useRef(onDraftChange);
  draftChangeRef.current = onDraftChange;
  useEffect(() => {
    draftChangeRef.current?.(draft.trim().length > 0 || quotes.length > 0);
  }, [draft, quotes]);
  useEffect(() => () => draftChangeRef.current?.(false), []);
  const [selectionBar, setSelectionBar] = useState<SelectionBarState | null>(null);
  const [askTarget, setAskTarget] = useState<AskTarget | null>(null);
  const askTargetRef = useRef<AskTarget | null>(null);
  askTargetRef.current = askTarget;
  const [pendingAsides, setPendingAsides] = useState<Record<string, PendingAsideView>>({});
  const chatRootRef = useRef<HTMLElement>(null);
  const [attachments, setAttachments] = useState<LoadedImage[]>([]);
  const [attachmentFiles, setAttachmentFiles] = useState<PendingFile[]>([]);
  const [sendError, setSendError] = useState<string | null>(null);
  const [modelChosen, setModelChosen] = useState(initialModel !== null);
  const [modelName, setModelName] = useState(() => modelButtonName(initialModel, null));
  const pickedModel = useRef(false);
  const [streaming, setStreaming] = useState(false);
  // Honest retries: the provider layer has no retry yet, so this stays false.
  const [retrying] = useState(false);
  const [selectedReceiptId, setSelectedReceiptId] = useState<string | null>(null);
  const selectedReceiptRef = useRef<string | null>(selectedReceiptId);
  selectedReceiptRef.current = selectedReceiptId;
  const [namedGlow, setNamedGlow] = useState(false);
  const titleRef = useRef<HTMLSpanElement>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  const [conflictNotice, setConflictNotice] = useState<{
    copyName: string;
    display: string;
  } | null>(null);
  const [titleEditing, setTitleEditing] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [titleNotice, setTitleNotice] = useState<string | null>(null);
  const [stats, setStats] = useState<ReplyStats>({ requestBytes: null, headMs: null });
  const [usage, setUsage] = useState<{
    inputTokens: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
  } | null>(null);
  const [wordCount, setWordCount] = useState(0);
  const [liveRounds, setLiveRounds] = useState<ToolRoundView[]>([]);
  const [allowWrites, setAllowWrites] = useState(false);
  const [allowWritesFirstId, setAllowWritesFirstId] = useState<string | null>(null);
  const [movePlan, setMovePlan] = useState<ChatMovePlan | null>(null);
  const movePlanRef = useRef<ChatMovePlan | null>(null);
  const [attachMovePrompt, setAttachMovePrompt] = useState<{
    messageId: string;
    plan: ChatMovePlan;
    count: number;
  } | null>(null);
  const attachMoveResolve = useRef<((decision: "allow" | "deny") => void) | null>(null);
  const [undoError, setUndoError] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ messageId: string; text: string } | null>(null);
  const modelPickerRef = useRef<((onChoose: (model: ModelRef) => void) => void) | null>(null);
  const [ollamaInfo, setOllamaInfo] = useState<Record<string, OllamaShowInfo>>({});
  const [visionNotice, setVisionNotice] = useState<{
    model: ModelRef;
    previous: ModelRef;
    count: number;
  } | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const preparingCancelRef = useRef<(() => void) | null>(null);
  const catalog = useOpenRouterModelCatalog();
  const catalogRef = useRef(catalog);
  catalogRef.current = catalog;
  const ollamaInfoRef = useRef(ollamaInfo);
  ollamaInfoRef.current = ollamaInfo;
  const catalogWaitersRef = useRef(new Set<{ model: ModelRef; finish: () => void }>());
  const [maxOutputTokens, setMaxOutputTokens] = useState(
    () => maxOutputTokensFor(initialModel ?? PLACEHOLDER_MODEL),
  );

  const finished = useRef(false);
  const streamingRef = useRef(false);
  const streamWaitersRef = useRef<Array<() => void>>([]);
  const namingInFlightRef = useRef<Set<string>>(new Set());
  const sessionRef = useRef<ReplySession | null>(null);
  const activeSummaryRef = useRef<{ id: string; beforeTokens: number; afterTokens: number } | null>(null);
  const summarySessionRef = useRef<ReplySession | null>(null);
  const summaryRunningRef = useRef(false);
  const summaryCancelledRef = useRef(false);
  const summaryWakeRef = useRef<(() => void) | null>(null);
  const summaryRetryRef = useRef<(() => void) | null>(null);
  const [summaryUi, setSummaryUi] = useState<SummaryUiState | null>(null);
  const researchRunRef = useRef<ActiveResearchRun | null>(null);
  const [researchLive, setResearchLive] = useState<ResearchLiveState | null>(null);
  const [researchOn, setResearchOn] = useState(false);
  const liveRoundsRef = useRef<ToolRoundView[]>([]);
  const helperSnapshotsRef = useRef<Map<string, HelperUpdate>>(new Map());
  const activeSendIds = useRef<Set<string>>(new Set());
  const pendingWriteRef = useRef<{
    callId: string;
    resolve: (decision: ToolPermissionDecision) => void;
    mcpKey?: string;
  } | null>(null);
  const allowWritesRef = useRef(false);
  const mcpAllowedRef = useRef<Set<string>>(new Set());
  const activeMessage = useRef<string | null>(null);
  const activeThread = useRef("main");
  const activeModel = useRef<ModelRef>(initialModel ?? PLACEHOLDER_MODEL);
  const lastRename = useRef(renameToken);
  const sentInitial = useRef(false);
  const sendingRef = useRef(false);
  const aliveRef = useRef(true);
  const nowMs = Date.parse(deps.now());

  const openThreadRef = useRef(openThreadId);
  const draftBranchRef = useRef<BranchDraft | null>(draftBranch);
  const pollBusyRef = useRef(false);
  const streamPendingText = useRef("");
  const streamPendingReasoning = useRef("");
  const streamRoundText = useRef("");
  const streamFrameRef = useRef<number | null>(null);
  const streamTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const plannedToolRootRef = useRef<string | null>(null);

  pollBusyRef.current =
    streaming ||
    preparing ||
    waiting ||
    sendingRef.current ||
    pendingWriteRef.current !== null ||
    attachments.length > 0 ||
    attachmentFiles.length > 0;

  function setChat(next: ChatFile): void {
    const current = entryRef.current;
    if (!current) return;
    chatRef.current = next;
    setChatEntry(current, next);
  }

  function clearStreamSchedule(): void {
    if (streamFrameRef.current !== null) {
      cancelAnimationFrame(streamFrameRef.current);
      streamFrameRef.current = null;
    }
    if (streamTimerRef.current !== null) {
      clearTimeout(streamTimerRef.current);
      streamTimerRef.current = null;
    }
  }

  /** Writes collected text and reasoning deltas, word count and stats in one state update. */
  function flushStream(): void {
    clearStreamSchedule();
    const pendingText = streamPendingText.current;
    const pendingReasoning = streamPendingReasoning.current;
    streamPendingText.current = "";
    streamPendingReasoning.current = "";
    const session = sessionRef.current;
    if (session) setStats(session.stats());
    if (pendingText.length === 0 && pendingReasoning.length === 0) return;
    const messageId = activeMessage.current;
    if (!messageId) return;
    if (pendingText.length > 0) setWordCount(countWords(streamRoundText.current));
    const current = chatRef.current;
    setChat({
      ...current,
      messages: current.messages.map((message) =>
        message.id === messageId
          ? {
              ...message,
              ...(pendingText.length === 0 ? {} : { text: message.text + pendingText }),
              ...(pendingReasoning.length === 0
                ? {}
                : { reasoning: `${message.reasoning ?? ""}${pendingReasoning}` }),
            }
          : message,
      ),
    });
  }

  function scheduleStreamFlush(): void {
    if (streamFrameRef.current !== null || streamTimerRef.current !== null) return;
    if (typeof requestAnimationFrame === "function") {
      streamFrameRef.current = requestAnimationFrame(() => {
        streamFrameRef.current = null;
        flushStream();
      });
    }
    streamTimerRef.current = setTimeout(() => {
      streamTimerRef.current = null;
      if (streamFrameRef.current !== null) {
        cancelAnimationFrame(streamFrameRef.current);
        streamFrameRef.current = null;
      }
      flushStream();
    }, STREAM_FLUSH_MS);
  }

  function updateLiveRounds(next: ToolRoundView[]): void {
    liveRoundsRef.current = next;
    setLiveRounds(next);
  }

  function updateLiveHelper(update: HelperUpdate): void {
    const nextHelper = helperCallFromUpdate(update);
    let changed = false;
    const next = liveRoundsRef.current.map((round) => ({
      ...round,
      calls: round.calls.map((call) => {
        if (call.id !== update.callId && call.helper?.threadId !== update.threadId) {
          return call;
        }
        const current = call.helper;
        if (
          current !== undefined &&
          current.state === nextHelper.state &&
          current.steps === nextHelper.steps &&
          current.lastVerb === nextHelper.lastVerb
        ) {
          return call;
        }
        changed = true;
        return {
          ...call,
          helper: {
            ...nextHelper,
            model: { ...nextHelper.model },
            route: { ...nextHelper.route },
          },
        };
      }),
    }));
    if (!changed) return;
    liveRoundsRef.current = next;
    setLiveRounds(next);
  }

  function storeHelperThread(
    update: HelperUpdate,
    helperOfOverride?: { threadId: string; messageId: string },
  ): void {
    const current = chatRef.current;
    const existing = current.threads.find((thread) => thread.id === update.threadId);
    const helperReceipt =
      update.receipt === undefined
        ? undefined
        : (() => {
            const baseReceipt =
              update.receipt.cache === undefined
                ? (() => {
                    const cache = computeReceiptCache(undefined, update.receipt, {
                      openRouterModels: catalogRef.current ?? [],
                    });
                    return cache === undefined ? update.receipt : { ...update.receipt, cache };
                  })()
                : update.receipt;
            const saved = computeReceiptSaved({
              receipt: baseReceipt,
              rounds: update.rounds,
              openRouterModels: catalogRef.current ?? [],
            });
            return saved === undefined ? baseReceipt : { ...baseReceipt, saved };
          })();
    const taskMessage: ChatMessage = {
      id: update.taskMessageId,
      parentId: null,
      role: "user",
      text: update.task,
      createdAt: update.startedAt,
    };
    const replyMessage: ChatMessage = {
      id: update.replyMessageId,
      parentId: update.taskMessageId,
      role: "assistant",
      text: update.text,
      createdAt: update.startedAt,
      ...(helperReceipt === undefined ? {} : { receiptId: helperReceipt.id }),
      ...(update.rounds.length === 0 ? {} : { rounds: copyRounds(update.rounds) }),
    };
    const helperOf =
      existing?.helperOf ??
      helperOfOverride ?? {
        threadId: activeThread.current,
        messageId: activeMessage.current ?? "",
      };
    const thread: ChatThread = {
      id: update.threadId,
      name: update.name,
      head: update.replyMessageId,
      forkedFrom: null,
      model: { ...update.model },
      createdAt: update.startedAt,
      updatedAt: update.updatedAt,
      helperOf,
      ...(existing?.tips === undefined ? {} : { tips: existing.tips }),
    };
    const receipts =
      helperReceipt === undefined
        ? current.receipts
        : { ...current.receipts, [helperReceipt.id]: helperReceipt };
    let messages: ChatMessage[];
    if (existing === undefined) {
      messages = [...current.messages, taskMessage, replyMessage];
    } else {
      const hasTask = current.messages.some((message) => message.id === taskMessage.id);
      const hasReply = current.messages.some((message) => message.id === replyMessage.id);
      messages = current.messages.map((message) =>
        message.id === taskMessage.id
          ? taskMessage
          : message.id === replyMessage.id
            ? replyMessage
            : message,
      );
      if (!hasTask) messages.push(taskMessage);
      if (!hasReply) messages.push(replyMessage);
    }
    const next: ChatFile = {
      ...current,
      updatedAt: update.updatedAt,
      threads:
        existing === undefined
          ? [...current.threads, thread]
          : current.threads.map((item) => (item.id === update.threadId ? thread : item)),
      messages,
      receipts,
    };
    setChat(next);
    if (update.state !== "running" && entryRef.current?.path != null) void persist();
  }

  function onHelperUpdate(update: HelperUpdate): void {
    helperSnapshotsRef.current.set(update.callId, update);
    updateLiveHelper(update);
    if (update.state !== "running") storeHelperThread(update);
  }

  function freezeRunningHelpers(): void {
    for (const [callId, snapshot] of [...helperSnapshotsRef.current]) {
      if (snapshot.state !== "running") continue;
      const stopped: HelperUpdate = { ...snapshot, state: "stopped", updatedAt: deps.now() };
      helperSnapshotsRef.current.set(callId, stopped);
      updateLiveHelper(stopped);
      storeHelperThread(stopped);
    }
    const current = liveRoundsRef.current;
    let changed = false;
    const next = current.map((round) => ({
      ...round,
      calls: round.calls.map((call) => {
        if (call.helper?.state !== "running") return call;
        changed = true;
        const { lastVerb: _lastVerb, ...helper } = call.helper;
        return { ...call, helper: { ...helper, state: "stopped" as const } };
      }),
    }));
    if (changed) {
      liveRoundsRef.current = next;
      setLiveRounds(next);
    }
  }

  function setMovePlanBoth(next: ChatMovePlan | null): void {
    movePlanRef.current = next;
    setMovePlan(next);
  }

  function projectDirFor(): string {
    const current = entryRef.current;
    const path = current?.path ?? null;
    if (path !== null) return projectOf(path);
    return projectFolderOf(workspace.dir);
  }

  function ollamaCapabilities() {
    return Object.fromEntries(
      Object.entries(ollamaInfoRef.current).map(([id, info]) => [id, info.capabilities]),
    ) as Record<string, string[]>;
  }

  function toolCatalog() {
    return {
      openRouterModels: catalogRef.current ?? [],
      ollamaCapabilities: ollamaCapabilities(),
    };
  }

  function visionCatalog() {
    return {
      openRouterModels: catalogRef.current ?? [],
      ollamaCapabilities: ollamaCapabilities(),
    };
  }

  function effortCatalog() {
    return {
      openRouterModels: catalogRef.current ?? [],
      ollama: ollamaInfoRef.current,
    };
  }

  function catalogReadyFor(model: ModelRef): boolean {
    if (model.provider === "openrouter") return catalogRef.current !== null;
    if (model.provider === "ollama" || model.provider === "ollama-cloud") {
      return ollamaInfoRef.current[model.id] !== undefined;
    }
    return true;
  }

  function needsToolCatalog(
    model: ModelRef,
    filesOn: boolean,
    webOn: boolean,
    hasEffort = false,
  ): boolean {
    if (model.provider === "openrouter") return filesOn || webOn || hasEffort;
    if (model.provider === "ollama" || model.provider === "ollama-cloud") {
      return filesOn || webOn || (hasEffort && model.provider === "ollama");
    }
    return false;
  }

  function waitForToolCatalog(
    model: ModelRef,
  ): Promise<"ready" | "timeout" | "cancelled"> {
    if (catalogReadyFor(model)) return Promise.resolve("ready");
    return new Promise((resolve) => {
      let finished = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      let waiter: { model: ModelRef; finish: () => void } | null = null;
      const finish = (result: "ready" | "timeout" | "cancelled"): void => {
        if (finished) return;
        finished = true;
        if (timer !== null) clearTimeout(timer);
        if (waiter !== null) catalogWaitersRef.current.delete(waiter);
        if (preparingCancelRef.current === cancel) preparingCancelRef.current = null;
        resolve(result);
      };
      const cancel = (): void => finish("cancelled");
      waiter = { model, finish: () => finish("ready") };
      catalogWaitersRef.current.add(waiter);
      preparingCancelRef.current = cancel;
      timer = setTimeout(() => finish("timeout"), TOOL_CATALOG_WAIT_MS);
    });
  }

  useEffect(() => {
    for (const waiter of [...catalogWaitersRef.current]) {
      if (catalogReadyFor(waiter.model)) waiter.finish();
    }
  }, [catalog, ollamaInfo]);

  function modelSeesImages(model: ModelRef): boolean {
    return canSeeImages(model, visionCatalog()).canSee;
  }

  function notesForModel(messages: Message[], model: ModelRef): Message[] {
    const check = canSeeImages(model, visionCatalog());
    if (check.canSee || check.reason === UNKNOWN_VISION_REASON) return messages;
    return imagesAsNotes(messages, modelDisplayLabel(model.provider, model.id, catalog));
  }

  function usesOwnFolder(): boolean {
    const path = entryRef.current?.path ?? null;
    if (path !== null) return projectOf(path) === CHATS_FOLDER;
    return workspace.dir === CHATS_FOLDER;
  }

  function currentToolRoot(): string {
    if (!usesOwnFolder()) return projectDirFor();
    const chat = chatRef.current;
    if (chat.filesDir !== undefined && chat.filesDir.length > 0) return chat.filesDir;
    if (plannedToolRootRef.current !== null) return plannedToolRootRef.current;
    return projectDirFor();
  }

  async function topLevelNames(): Promise<string[]> {
    try {
      return (await libraryList("")).map((entry) => entry.name);
    } catch {
      return [];
    }
  }

  async function plannedToolRootFor(chat: ChatFile): Promise<string> {
    if (!usesOwnFolder()) return projectDirFor();
    if (chat.filesDir !== undefined && chat.filesDir.length > 0) return chat.filesDir;
    const names = await topLevelNames();
    return moveFolderName(names, chat.title);
  }

  async function planFirstMove(chat: ChatFile, toolRoot: string): Promise<ChatMovePlan | null> {
    if (!usesOwnFolder()) return null;
    if (chat.filesDir !== undefined && chat.filesDir.length > 0) {
      const names = await topLevelNames();
      const folder = legacyFolderName(names, chat.filesDir);
      const parts = chat.filesDir.split("/").filter((part) => part.length > 0);
      return {
        kind: "migrate",
        folder,
        filesDir: chat.filesDir,
        filesDirName: parts[parts.length - 1] ?? chat.filesDir,
      };
    }
    return { kind: "new", folder: toolRoot };
  }

  useEffect(() => {
    retainChatEntry(entry);
    return () => releaseChatEntry(entry);
  }, [entry]);

  function setDraftState(next: BranchDraft | null): void {
    draftBranchRef.current = next;
    setDraftBranch(next);
  }

  function setOpenThread(next: string): void {
    openThreadRef.current = next;
    setOpenThreadId(next);
  }

  const currentThread =
    chatState.threads.find((thread) => thread.id === openThreadId) ??
    chatState.threads[0]!;
  const composerChatKey = draftBranch
    ? `${panelId}:draft:${draftBranch.forkedFrom}:${draftBranch.createdAt}`
    : `${panelId}:${openThreadId}`;
  const isAboutDraft = file !== null && isAboutFile(file);
  const draftExclusive = file === null;
  const draftReady =
    file === null || (entry.loaded && entry.error === null && !isAboutDraft);
  const draftKey = !draftReady
    ? null
    : draftExclusive
      ? folderDraftKey(workspace.dir)
      : chatDraftKey(chatState.id, openThreadId);

  useEffect(() => {
    if (!draftsReady) return;
    if (draftKey === null) {
      draftKeyRef.current = null;
      draftOwnerRef.current = false;
      return;
    }
    const previous = draftBoundKeyRef.current;
    if (previous !== null && previous !== draftKey) {
      draftTouchedRef.current = false;
    }
    if (draftSkipLoadRef.current) {
      draftSkipLoadRef.current = false;
      draftKeyRef.current = null;
      draftOwnerRef.current = false;
      draftBoundKeyRef.current = draftKey;
      return;
    }
    const claim = draftExclusive
      ? claimDraftKey(draftKey, () => {
          draftOwnerRef.current = true;
          if (draftTouchedRef.current) {
            putDraft(draftKey, draftRef.current, quotesRef.current);
          }
        })
      : null;
    draftClaimRef.current = claim;
    draftOwnerRef.current = draftExclusive ? claim!.granted : true;
    draftKeyRef.current = draftKey;
    draftBoundKeyRef.current = draftKey;
    if (!draftOwnerRef.current) {
      draftTouchedRef.current = false;
      draftRef.current = "";
      quotesRef.current = [];
      setDraftRaw("");
      setQuotesRaw([]);
    } else if (draftTouchedRef.current) {
      putDraft(draftKey, draftRef.current, quotesRef.current);
    } else {
      const saved = getDraft(draftKey);
      const text = saved?.text ?? "";
      const savedQuotes = saved?.quotes ?? [];
      draftRef.current = text;
      quotesRef.current = savedQuotes;
      setDraftRaw(text);
      setQuotesRaw(savedQuotes);
    }
    return () => {
      void flushDrafts();
      if (claim !== null) claim.release();
      if (draftClaimRef.current === claim) draftClaimRef.current = null;
      if (draftKeyRef.current === draftKey) draftKeyRef.current = null;
      draftOwnerRef.current = false;
    };
  }, [draftKey, draftExclusive, draftsReady, draftAdopt]);

  const model = draftBranch ? draftBranch.model : currentThread.model;
  const composerModel = file !== null || modelChosen ? model : null;

  const messageCacheRef = useRef(new WeakMap<ChatMessage, Message>());
  const displayPath = useMemo(
    () =>
      draftBranch
        ? pathToMessage(chatState, draftBranch.forkedFrom)
        : threadPath(chatState, openThreadId),
    [chatState, openThreadId, draftBranch],
  );
  const displayMessages = useMemo(
    () =>
      displayPath.map((message) => {
        const cached = messageCacheRef.current.get(message);
        if (cached !== undefined) return cached;
        const next = toMessage(message);
        messageCacheRef.current.set(message, next);
        return next;
      }),
    [displayPath],
  );
  const activeSummary = useMemo(
    () => summaryForMessages(chatState.summaries, displayPath),
    [chatState.summaries, displayPath],
  );
  const lastReply = [...displayMessages].reverse().find((message) => message.role === "assistant");
  const lastReplyError =
    lastReply?.receiptId === undefined
      ? undefined
      : chatState.receipts[lastReply.receiptId]?.response.error;
  const canStartThread =
    lastReply !== undefined && !streaming && !preparing && lastReplyError === undefined;
  const findLandingToken =
    findJump != null &&
    historyReady &&
    entry.loaded &&
    entry.error === null &&
    chatState.threads.some((thread) => thread.id === findJump.threadId) &&
    threadPath(chatState, findJump.threadId).some((message) => message.id === findJump.messageId)
      ? findJump.token
      : null;
  const scroll = useChatScroll({
    active,
    historyReady,
    streaming,
    chatState,
    messages: displayMessages,
    aliveRef,
    clearSelection: () => setSelectionBar(null),
    landingToken: findLandingToken,
  });
  const {
    threadRef,
    footRef,
    spacerFrameRef,
    spacerAnimatingRef,
    spacerSettledRef,
    spacerFollowBottomRef,
    pendingScrollId,
    pinnedUserId,
    pinnedFinishedRef,
    scrollRestoreRef,
    jumpVisible,
    spacerHeight,
    setSpacerHeight,
    spacerSettled,
    setSpacerSettled,
    cancelSpacerSettle,
    scrollToLatest,
    scrollFindTo,
    handleThreadScroll,
  } = scroll;

  const threads = createChatThreads({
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
  });
  const {
    persist,
    promoteAction,
    renameAction,
    removeAction,
    openThreadById,
    openHelperThread,
    backToMainReply,
  } = threads;

  const extras = createChatExtras({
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
    saveChatEntryPersist: threads.persist,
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
  });
  const {
    select,
    captureSelection,
    handleThreadClick,
    startAside,
    showAsideReceipt,
    continueAside,
    beginBranch,
    releaseStreamWaiters,
    renameChatTitle,
    commitTitleRename,
    maybeNameChat,
    changeModel,
    changeEffort,
  } = extras;
  const cacheReceipt = newestCacheReceipt(chatState, openThreadId);
  function showCacheReceipt(receiptId: string): void {
    setSelectedReceiptId(receiptId);
    const current = chatRef.current;
    const pathMessages = threadPath(current, openThreadId).map(toMessage);
    workspace.onChatReceipt(selectionFor(current, pathMessages, receiptId));
    workspace.onOpenReceipt();
    workspace.onChatActive();
  }
  function showSummaryReceipt(receiptId: string): void {
    const current = chatRef.current;
    const pathMessages = threadPath(current, openThreadId).map(toMessage);
    const selection = summaryReceiptSelection(current, pathMessages, receiptId);
    if (selection === null) return;
    setSelectedReceiptId(receiptId);
    workspace.onChatReceipt(selection);
    workspace.onOpenReceipt();
    workspace.onChatActive();
  }
  const actions = createChatActions({
    workspace,
    deps,
    researchRunRef,
    setResearchLive,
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
    storeResearchHelper: (update, helperOf) => storeHelperThread(update, helperOf),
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
  });
  const summaryRunning = summaryUi?.phase === "running";
  const canExport =
    !streaming &&
    !preparing &&
    !summaryRunning &&
    displayMessages.length > 0 &&
    openError === null &&
    !isAboutDraft;
  const exportChat = (): void => {
    if (!canExport) return;
    onExportChat?.({
      chat: chatRef.current,
      path: entryRef.current?.path ?? file,
      threadId: openThreadRef.current,
      title: chatRef.current.title,
    });
  };
  const slashActions = {
    ...(workspace.onNewChatCommand === undefined
      ? {}
      : { newChat: workspace.onNewChatCommand }),
    ...(canStartThread && lastReply !== undefined
      ? { newThread: () => beginBranch(lastReply.id) }
      : {}),
    ...(workspace.onNewTab === undefined ? {} : { newTab: workspace.onNewTab }),
    ...(!streaming && !preparing && !summaryRunning
      ? { compact: () => void actions.compact() }
      : {}),
    ...(canExport && onExportChat !== undefined ? { export: exportChat } : {}),
    ...(workspace.onOpenSearch === undefined ? {} : { search: workspace.onOpenSearch }),
  };

  useLayoutEffect(() => {
    const jump = findJump ?? null;
    if (jump === null) return;
    if (appliedFindTokenRef.current === jump.token) return;
    if (!historyReady || !entry.loaded || entry.error !== null) return;
    if (!chatState.threads.some((thread) => thread.id === jump.threadId)) {
      appliedFindTokenRef.current = jump.token;
      clearFind();
      onFindJumpDone?.(jump.token);
      return;
    }
    const path = threadPath(chatState, jump.threadId);
    if (!path.some((message) => message.id === jump.messageId)) {
      appliedFindTokenRef.current = jump.token;
      clearFind();
      onFindJumpDone?.(jump.token);
      return;
    }
    if (!active || openThreadId !== jump.threadId) return;
    const thread = threadRef.current;
    if (thread === null) return;
    const article = [...thread.querySelectorAll<HTMLElement>("[data-message-id]")].find(
      (element) => element.dataset.messageId === jump.messageId,
    );
    if (article === undefined) return;
    appliedFindTokenRef.current = jump.token;
    const ranges = applyFindHighlight(findOwner.current, article, jump.query);
    findActiveRef.current = ranges.length > 0;
    skipThreadClearRef.current = openThreadId;
    let target = ranges[0]?.getBoundingClientRect?.();
    if (!target || (target.width === 0 && target.height === 0)) {
      target = article.getBoundingClientRect();
    }
    const threadRect = thread.getBoundingClientRect();
    const contentTop = target.top - threadRect.top + thread.scrollTop;
    scrollFindTo(contentTop - thread.clientHeight / 3);
    onFindJumpDone?.(jump.token);
  }, [
    findJump,
    historyReady,
    entry.loaded,
    entry.error,
    chatState,
    openThreadId,
    active,
    displayMessages,
    scrollFindTo,
    clearFind,
    onFindJumpDone,
  ]);

  useEffect(
    () => () => {
      findActiveRef.current = false;
      clearFindHighlight(findOwner.current);
    },
    [],
  );

  useEffect(() => {
    if (streaming) clearFind();
  }, [streaming, clearFind]);

  useEffect(() => {
    if (findClear === null || findClear === undefined) return;
    if (seenFindClearRef.current === findClear) return;
    seenFindClearRef.current = findClear;
    clearFind();
  }, [findClear, clearFind]);

  const versionsByMessage = useMemo(
    () => versionMapFor(chatState, openThreadId),
    [chatState, openThreadId],
  );
  const marksByMessage = useMemo(() => {
    const out = new Map<string, MarkdownMark[]>();
    const counts = new Map<string, number>();
    for (const aside of chatState.asides ?? []) {
      if (aside.continuedTo !== undefined) continue;
      const n = (counts.get(aside.messageId) ?? 0) + 1;
      counts.set(aside.messageId, n);
      const list = out.get(aside.messageId) ?? [];
      list.push({
        id: aside.id,
        passage: aside.passage,
        occurrence: aside.occurrence,
        n,
      });
      out.set(aside.messageId, list);
    }
    return out;
  }, [chatState.asides]);
  useEffect(() => {
    if (initializedEntry.current === entry) return;
    if (file === null) {
      initializedEntry.current = entry;
      return;
    }
    if (isAboutFile(file)) {
      initializedEntry.current = entry;
      workspace.onChatReceipt(null);
      return;
    }
    if (!entry.loaded) {
      if (entry.download === "failed") return;
      void loadChatEntry(entry, file, {
        onCloudResolved: () => workspaceRef.current.ops.bumpLibrary(),
      });
      return;
    }
    initializedEntry.current = entry;
    if (entry.error) {
      workspace.onChatReceipt(null);
      return;
    }
    const loaded = entry.chat;
    chatIdRef.current = loaded.id;
    createdAtRef.current = loaded.createdAt;
    const loadedMainId = loaded.threads[0]?.id ?? "main";
    const requested =
      initialThread !== undefined &&
      loaded.threads.some((thread) => thread.id === initialThread)
        ? initialThread
        : loadedMainId;
    setOpenThread(requested);
    setDraftState(null);
    if (initialThread !== undefined && requested === loadedMainId) {
      onThreadChange?.(undefined);
    }
    pinnedUserId.current = null;
    pinnedFinishedRef.current = false;
    spacerSettledRef.current = null;
    spacerFollowBottomRef.current = false;
    spacerAnimatingRef.current = false;
    if (spacerFrameRef.current !== null) cancelAnimationFrame(spacerFrameRef.current);
    spacerFrameRef.current = null;
    setSpacerSettled(false);
    setSpacerHeight(0);
    const pathMessages = threadPath(loaded, requested).map(toMessage);
    const receiptId = newestReceiptId(loaded, requested);
    setSelectedReceiptId(receiptId);
    workspace.onChatReceipt(selectionFor(loaded, pathMessages, receiptId));
    workspace.onChatTitle(loaded.title);
    const thread = loaded.threads.find((item) => item.id === requested);
    if (thread) workspace.onChatModel(thread.model);
    // The panel is one chat. A save keeps the same panel; a new chat is a new panel.
  }, [entry, entry.loaded, entry.error, file, initialThread]);

  useEffect(() => {
    if (!cloudDownloading) {
      setCloudSlow(false);
      setCloudTimedOut(false);
      return;
    }
    setCloudSlow(false);
    setCloudTimedOut(false);
    const slowTimer = setTimeout(() => setCloudSlow(true), CLOUD_SLOW_MS);
    const failTimer = setTimeout(() => setCloudTimedOut(true), CLOUD_FAIL_MS);
    return () => {
      clearTimeout(slowTimer);
      clearTimeout(failTimer);
    };
  }, [cloudDownloading, file]);

  useEffect(() => {
    if (!entry.loaded || entry.error !== null || file === null || isAboutFile(file)) return;
    const chat = entry.chat;
    const main = chat.threads[0];
    if (!main) return;
    if (chat.threads.some((thread) => thread.id === openThreadRef.current)) return;
    setDraftState(null);
    setOpenThread(main.id);
    onThreadChange?.(undefined);
    workspace.onChatModel(main.model);
    const pathMessages = threadPath(chat, main.id).map(toMessage);
    const receiptId = newestReceiptId(chat, main.id);
    setSelectedReceiptId(receiptId);
    workspace.onChatReceipt(selectionFor(chat, pathMessages, receiptId));
  }, [entry, chatState.threads, openThreadId, file]);

  useEffect(() => {
    if (renameToken === lastRename.current) return;
    lastRename.current = renameToken;
    startTitleRename();
  }, [renameToken]);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      // Closing a chat stops nothing it did not already stop; the send ends with the panel.
      aliveRef.current = false;
      const pending = pendingWriteRef.current;
      pendingWriteRef.current = null;
      pending?.resolve("deny");
      const pendingAttachMove = attachMoveResolve.current;
      attachMoveResolve.current = null;
      pendingAttachMove?.("deny");
      allowWritesRef.current = false;
      mcpAllowedRef.current.clear();
      if (summaryRunningRef.current) actions.stop();
      summarySessionRef.current = null;
      sessionRef.current = null;
      if (spacerFrameRef.current !== null) cancelAnimationFrame(spacerFrameRef.current);
      spacerFrameRef.current = null;
      spacerAnimatingRef.current = false;
      spacerFollowBottomRef.current = false;
      clearStreamSchedule();
      releaseStreamWaiters();
      workspace.onNeedsYou(false);
      workspace.onBusy(false);
    };
  }, []);

  useEffect(() => {
    if (file !== null || pickedModel.current) return;
    const current = chatRef.current;
    if (current.messages.length > 0) return;
    const main = current.threads[0];
    if (!main) return;
    if (initialModel === null) {
      setModelChosen(false);
      return;
    }
    setModelChosen(true);
    if (main.model.provider === initialModel.provider && main.model.id === initialModel.id) {
      return;
    }
    setChat({
      ...current,
      threads: current.threads.map((thread) =>
        thread.id === main.id ? { ...thread, model: initialModel } : thread,
      ),
    });
    workspace.onChatModel(initialModel);
  }, [initialModel, file]);

  useEffect(() => {
    if (!onChatView) return;
    if (openError) {
      onChatView(null);
      return;
    }
    onChatView({
      chat: chatState,
      openThreadId,
      draftFrom: draftBranch?.forkedFrom ?? null,
    });
  }, [chatState, openThreadId, draftBranch, openError, onChatView]);

  useEffect(() => {
    if (!onRegisterThreadSelect) return;
    onRegisterThreadSelect((threadId: string) => openThreadById(threadId));
    return () => onRegisterThreadSelect(null);
  });

  useEffect(() => {
    if (!onRegisterThreadPromote) return;
    onRegisterThreadPromote(promoteAction);
    return () => onRegisterThreadPromote(null);
  });

  useEffect(() => {
    if (!onRegisterThreadRemove) return;
    onRegisterThreadRemove(removeAction);
    return () => onRegisterThreadRemove(null);
  });

  useEffect(() => {
    if (!onRegisterThreadRename) return;
    onRegisterThreadRename(renameAction);
    return () => onRegisterThreadRename(null);
  });

  function setMemoryOff(off: boolean): void {
    const current = chatRef.current;
    if ((current.memory === "off") === off) return;
    let next: ChatFile;
    if (off) {
      next = { ...current, memory: "off" };
    } else {
      const { memory: _memory, ...rest } = current;
      next = rest;
    }
    setChat(next);
    if (entryRef.current?.path != null) void persist();
  }

  useEffect(() => {
    if (!onRegisterMemoryToggle) return;
    onRegisterMemoryToggle(setMemoryOff);
    return () => onRegisterMemoryToggle(null);
  });

  useEffect(() => {
    if (!onRegisterChatRename) return;
    onRegisterChatRename((title) => renameChatTitle(title));
    return () => onRegisterChatRename(null);
  });

  useEffect(() => {
    if (!namedGlow) return;
    const element = titleRef.current;
    if (!element) return;
    const done = (): void => setNamedGlow(false);
    element.addEventListener("animationend", done);
    return () => element.removeEventListener("animationend", done);
  }, [namedGlow]);

  useEffect(() => {
    if (file === null || isAboutFile(file)) return;
    let cancelled = false;
    let running = false;
    const poll = async (): Promise<void> => {
      if (cancelled || running) return;
      running = true;
      try {
        const results = await pollChanges([file]);
        if (cancelled) return;
        const hit = results.find((item) => item.path === file && item.changed && !item.missing);
        if (!hit || pollBusyRef.current) return;
        const current = entryRef.current;
        if (!current || current.path !== file) return;
        scrollRestoreRef.current = threadRef.current?.scrollTop ?? null;
        await reloadChatEntry(current, file);
      } finally {
        running = false;
      }
    };
    const timer = window.setInterval(() => void poll(), SYNC_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [file]);

  useEffect(() => {
    if (!draftBranch || !active) return;
    function onKey(event: KeyboardEvent): void {
      if (event.key !== "Escape" || isTextInput(event.target)) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest(".t-composer") != null) return;
      event.preventDefault();
      setDraftState(null);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [draftBranch, active]);

  useEffect(() => {
    setSelectionBar(null);
    setAskTarget(null);
    const branch = draftBranch?.forkedFrom ?? null;
    const threadChanged = prevThreadIdRef.current !== openThreadId;
    const branchChanged = prevBranchRef.current !== branch;
    prevThreadIdRef.current = openThreadId;
    prevBranchRef.current = branch;
    if (!threadChanged && !branchChanged) return;
    if (threadChanged) {
      setSummaryUi(null);
      summaryRetryRef.current = null;
    }
    if (threadChanged && !branchChanged && skipThreadClearRef.current === openThreadId) {
      skipThreadClearRef.current = null;
      return;
    }
    skipThreadClearRef.current = null;
    clearFind();
  }, [openThreadId, draftBranch?.forkedFrom, clearFind]);

  useEffect(() => {
    function onPointerUp(event: Event): void {
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest(".rd-selbar, .rd-ask, .context-menu, .context-menu-positioner") != null) {
        return;
      }
      captureSelection();
    }
    function onKeyUp(event: KeyboardEvent): void {
      if (event.key === "Escape") return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest(".rd-ask, .rd-selbar, .context-menu, .context-menu-positioner") != null) {
        return;
      }
      captureSelection();
    }
    function onSelectionChange(): void {
      const selection = window.getSelection();
      if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
        setSelectionBar(null);
      }
    }
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key === "Escape") setSelectionBar(null);
    }
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("keyup", onKeyUp);
    document.addEventListener("selectionchange", onSelectionChange);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("keyup", onKeyUp);
      document.removeEventListener("selectionchange", onSelectionChange);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  useEffect(() => {
    if (sentInitial.current) return;
    if (
      (initialPrompt === undefined || initialPrompt.trim().length === 0) &&
      (initialImages === undefined || initialImages.length === 0) &&
      (initialFiles === undefined || initialFiles.length === 0)
    ) {
      return;
    }
    sentInitial.current = true;
    const prompt = initialPrompt ?? "";
    const images = initialImages ?? [];
    const files = initialFiles ?? [];
    const fileRefs = files
      .map((file) => pendingFileRef(file))
      .filter((file): file is FileRef => file !== null);
    clearFind();
    const restore = (): void => {
      if (!aliveRef.current) return;
      if (prompt.trim().length > 0) {
        setDraft(prompt);
        setDraftAdopt((value) => value + 1);
      }
      if (images.length > 0) setAttachments(images);
      if (files.length > 0) setAttachmentFiles(files);
    };
    if (initialResearch === true && images.length === 0 && files.length === 0) {
      void actions.startResearch(prompt, restore);
    } else {
      void actions.sendText(prompt, images, fileRefs, restore);
    }
    // A New tab page hands its prompt to the new chat once.
  }, []);

  useEffect(() => {
    if (!onRegisterStop) return;
    onRegisterStop(actions.stop);
    return () => onRegisterStop(null);
  });

  function startTitleRename(): void {
    setTitleDraft(chatRef.current.title);
    setTitleEditing(true);
    setTitleNotice(null);
  }

  const titleMenu = useContextMenu(
    [
      { label: "Rename", onSelect: startTitleRename },
      {
        label: "Export…",
        shortcut: "⇧⌘E",
        disabled: !canExport,
        onSelect: exportChat,
      },
    ],
    "Chat menu",
  );

  useEffect(() => {
    if (researchOn && (attachments.length > 0 || attachmentFiles.length > 0)) {
      setResearchOn(false);
    }
  }, [researchOn, attachments, attachmentFiles]);

  function researchSpentFor(message: Message): { cents: number; atLeast: boolean } {
    return researchSpentForMessage(chatState, message as ChatMessage, {
      openRouterModels: catalogRef.current ?? [],
    });
  }

  function researchErrorTextFor(message: Message): string | null {
    const info = message.research;
    if (info === undefined) return null;
    const receipts: Receipt[] = [];
    if (message.receiptId !== undefined) {
      const receipt = chatState.receipts[message.receiptId];
      if (receipt !== undefined) receipts.push(receipt);
    }
    if (info.planReceiptId !== undefined) {
      const receipt = chatState.receipts[info.planReceiptId];
      if (receipt !== undefined) receipts.push(receipt);
    }
    for (const part of info.parts) {
      if (part.threadId === undefined) continue;
      const thread = chatState.threads.find((item) => item.id === part.threadId);
      const head =
        thread === undefined
          ? undefined
          : chatState.messages.find((item) => item.id === thread.head);
      if (head?.receiptId !== undefined && chatState.receipts[head.receiptId] !== undefined) {
        receipts.push(chatState.receipts[head.receiptId]!);
      }
    }
    for (const receipt of receipts) {
      const error = receipt.response.error;
      if (error !== undefined) {
        return describeErrorFor(receipt, error.kind, error.message);
      }
    }
    return null;
  }

  function researchCardFor(message: Message): ResearchCardProps | null {
    const info = message.research;
    if (info === undefined) return null;
    const ownerThread = chatState.threads.find((thread) =>
      threadPath(chatState, thread.id).some((item) => item.id === message.id),
    );
    const researchModel = ownerThread?.model ?? currentThread.model;
    const pageIds: Array<string | undefined> = [];
    for (const item of threadPath(chatState, openThreadId)) {
      if (item.role !== "assistant" || item.research === undefined) continue;
      for (const part of item.research.parts) pageIds.push(part.threadId);
      if (item.id === message.id) break;
    }
    for (const part of info.parts) {
      if (!pageIds.includes(part.threadId)) pageIds.push(part.threadId);
    }
    const pagesRead = researchPagesRead(chatState, pageIds);
    const spent = researchSpentFor(message);
    const live =
      researchLive !== null && researchLive.messageId === message.id
        ? researchLive
        : null;
    const spendCatalog = { openRouterModels: catalogRef.current ?? [] };
    const pricing = researchModelPricing(researchModel, spendCatalog);
    const limitCents = info.limitCents ?? RESEARCH_LIMIT_DEFAULT_CENTS;
    const reportOverLimit =
      pricing === "known" &&
      spent.cents + researchReportEstimateCents(researchModel, spendCatalog) >=
        limitCents;
    return {
      info,
      modelName: modelDisplayLabel(
        researchModel.provider,
        researchModel.id,
        catalogRef.current ?? [],
      ),
      pricing,
      pagesRead,
      spentCents: spent.cents,
      spentAtLeast: spent.atLeast,
      busy: streaming || preparing || summaryRunning,
      reportOverLimit,
      ...(live === null ? {} : { live }),
      errorText: researchErrorTextFor(message),
      onStart: () => actions.startResearchRun(message.id),
      onCancel: () => actions.cancelResearchPlan(message.id, true),
      onChangeQuestion: (partId, text) =>
        actions.updateResearchQuestion(message.id, partId, text),
      onRemovePart: (partId) => actions.removeResearchPart(message.id, partId),
      onAddPart: () => actions.addResearchPart(message.id),
      onSetLimit: (cents) => actions.setResearchLimit(message.id, cents),
      onWriteNow: () => actions.writeResearchNow(),
      onStop: () => actions.stop(),
      onContinue: () => actions.continueResearch(message.id),
      onRetry: () => actions.retryResearch(message.id),
      onSaveDocument: () => void actions.saveResearchDocument(message.id),
      onOpenHelper: (threadId) => openHelperThread(threadId),
      onOpenSettings: () => workspace.onOpenSettings(),
      onChooseModel: () => {
        modelPickerRef.current?.((chosen) => changeModel(chosen, true));
      },
    };
  }

  const {
    liveStatus,
    folderChipName,
    asideUsableHelpers,
    asideTargetAside,
    asideTargetReceipt,
    pendingTarget,
    noticeModelLabel,
    noticePreviousLabel,
    noticePreviousSees,
    helperLead,
    leadMessageId,
    helperBanner,
  } = useChatStatus({
    streaming,
    waiting,
    preparing,
    retrying,
    model,
    activeModel,
    stats,
    usage,
    wordCount,
    workspaceDir: workspace.dir,
    askTarget,
    toolCatalog,
    chatState,
    pendingAsides,
    visionNotice,
    catalog,
    visionCatalog,
    draftBranch,
    currentThread,
    displayMessages,
  });

  return (
    <main
      ref={chatRootRef}
      className="t-chat"
      data-chat-panel={panelId}
      onPointerDown={() => workspace.onChatActive()}
      onFocusCapture={() => workspace.onChatActive()}
      onClick={() => clearFind()}
    >
      {cloudDownloading || cloudFailedState ? (
        <CloudWait
          kind="chat"
          phase={
            cloudFailedState || cloudTimedOut
              ? "failed"
              : cloudSlow
                ? "slow"
                : "waiting"
          }
          onRetry={() => {
            if (file === null) return;
            setCloudSlow(false);
            setCloudTimedOut(false);
            void retryChatDownload(entry, file, {
              onCloudResolved: () => workspaceRef.current.ops.bumpLibrary(),
            });
          }}
        />
      ) : openError ? (
        <p className="t-sec" data-testid="chat-notice">
          {openError.message}
        </p>
      ) : (
        <>
          <div
            className="t-chat-head"
            onContextMenu={(event) => {
              if (isTextInput(event.target)) return;
              event.preventDefault();
              titleMenu.openAt(event.clientX, event.clientY);
            }}
          >
            {titleEditing ? (
              <input
                className="t-field t-title-input"
                aria-label="Chat title"
                autoFocus
                value={titleDraft}
                onChange={(event) => setTitleDraft(event.target.value)}
                onFocus={(event) => event.currentTarget.select()}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void commitTitleRename();
                  }
                  if (event.key === "Escape") {
                    event.preventDefault();
                    setTitleEditing(false);
                  }
                }}
              />
            ) : (
              <OverflowText
                ref={titleRef}
                className={namedGlow ? "t-title is-named" : "t-title"}
                text={chatState.title}
                onDoubleClick={startTitleRename}
              />
            )}
            <span className="rd-fchip">
              <FolderSmallIcon />
              <OverflowText text={folderChipName} />
            </span>
            {cacheReceipt?.cache === undefined ? null : (
              <CacheReadout
                resetKey={`${chatState.id}:${openThreadId}:${cacheReceipt.id}`}
                receipt={cacheReceipt}
                contextWindow={contextWindowFor(
                  { provider: cacheReceipt.provider, id: cacheReceipt.model },
                  catalog,
                )}
                onShowReceipt={() => showCacheReceipt(cacheReceipt.id)}
              />
            )}
          </div>
          {conflictNotice !== null ? (
            <div className="rd-notice" role="status">
              <span>
                {`This chat changed on another device. Your version is saved as “${conflictNotice.display}”.`}
              </span>
              <button
                type="button"
                className="rd-notice-btn"
                onClick={() => {
                  const dir = file === null ? "" : parentOf(file);
                  const copyPath =
                    dir.length === 0 ? conflictNotice.copyName : `${dir}/${conflictNotice.copyName}`;
                  workspace.onOpenPath(copyPath, true);
                }}
              >
                Open copy
              </button>
              <button
                type="button"
                className="rd-notice-close"
                aria-label="Dismiss"
                onClick={() => setConflictNotice(null)}
              >
                ×
              </button>
            </div>
          ) : null}
          {titleNotice ? (
            <p className="error-text" role="alert">
              {titleNotice}
            </p>
          ) : null}
          <div
            className={spacerSettled ? "t-thread is-settled" : "t-thread"}
            ref={threadRef}
            onScroll={handleThreadScroll}
          >
            <div className="rd-thread" onClick={handleThreadClick}>
              {helperBanner !== null ? (
                <div className="rd-helper-banner">
                  <span className="rd-step-ico">
                    <IconV2 icon="helper-16" />
                  </span>
                  <span className="rd-helper-banner-title">{helperBanner.title}</span>
                  <span
                    className="rd-helper-model"
                    title={helperBanner.routeTitle.length > 0 ? helperBanner.routeTitle : undefined}
                  >
                    {helperBanner.modelLabel}
                  </span>
                  <p className="rd-helper-banner-text">
                    It could look, search and read, but not change anything. Only its last
                    message went back to the main reply.
                  </p>
                </div>
              ) : null}
              {displayMessages.length === 0 ? (
                <div className="t-empty-chat">
                  <PixelArt sprite="emptyNewTab" scale={EMPTY_STATE_SCALE} />
                  <p className="t-sec">Throw a message to start.</p>
                </div>
              ) : null}
              {displayMessages.map((message) => {
                const versions = versionsByMessage.get(message.id) ?? NO_VERSIONS;
                const summaryBefore =
                  summaryUi !== null && summaryUi.messageId === message.id ? (
                    <SummaryRunFold
                      key={`summary-before-${message.id}`}
                      state={summaryUi}
                      onRetry={() => summaryRetryRef.current?.()}
                    />
                  ) : null;
                const summaryAfter =
                  activeSummary !== undefined && activeSummary.upTo === message.id ? (
                    <SummaryFold
                      key={`summary-after-${message.id}`}
                      summary={activeSummary}
                      onShowReceipt={showSummaryReceipt}
                    />
                  ) : null;
                if (message.role === "user") {
                  const editingThis = editing?.messageId === message.id;
                  const editText = editingThis ? (editing?.text ?? message.text) : message.text;
                  const userNode = (
                    <UserMessage
                      key={message.id}
                      messageId={message.id}
                      text={message.text}
                      images={message.images}
                      files={message.files}
                      onOpenFile={(path) => workspace.onOpenPath(path, false)}
                      time={messageTime(Date.parse(message.createdAt), nowMs)}
                      lead={
                        leadMessageId === message.id
                          ? (helperLead?.label ?? null)
                          : undefined
                      }
                      onSelect={() => select(message)}
                      versions={versions}
                      onShowVersion={actions.switchVersion}
                      canEdit={!streaming}
                      onStartEdit={() => actions.beginEdit(message.id)}
                      editing={editingThis}
                      editText={editText}
                      onEditTextChange={(next) =>
                        setEditing((current) =>
                          current === null ? current : { ...current, text: next },
                        )
                      }
                      editNote={
                        editingThis
                          ? `Throwing makes version ${versions.count + 1}. Version ${versions.index + 1} and its replies are kept.`
                          : ""
                      }
                      editThrowDisabled={
                        editingThis &&
                        (editText === message.text ||
                          (editText.trim().length === 0 &&
                            (message.images?.length ?? 0) === 0 &&
                            (message.files?.length ?? 0) === 0))
                      }
                      onCancelEdit={() => setEditing(null)}
                      onThrowEdit={() => void actions.startEditReply(message.id, editText)}
                    />
                  );
                  if (attachMovePrompt?.messageId !== message.id) {
                    if (summaryBefore === null && summaryAfter === null) return userNode;
                    return (
                      <Fragment key={message.id}>
                        {summaryBefore}
                        {userNode}
                        {summaryAfter}
                      </Fragment>
                    );
                  }
                  const prompt = attachMovePrompt;
                  return (
                    <Fragment key={message.id}>
                      {summaryBefore}
                      {userNode}
                      <div className="rd-write">
                        {prompt.plan.kind === "new" ? (
                          <div className="rd-move-card">
                            <span className="rd-move-ico">
                              <FolderSmallIcon />
                            </span>
                            <div className="rd-move-heading">New folder for this chat</div>
                            <div className="rd-move-folder">{`${prompt.plan.folder}/`}</div>
                            <p className="rd-write-move">{attachmentMoveSentence(prompt.count)}</p>
                          </div>
                        ) : (
                          <p className="rd-write-move">
                            {chatMoveNotice(
                              prompt.plan,
                              prompt.count === 1
                                ? "the attached file"
                                : `the ${prompt.count} attached files`,
                            )}
                          </p>
                        )}
                        <div className="rd-write-acts">
                          <button
                            type="button"
                            className="t-btn t-btn--primary"
                            onClick={(event) => {
                              event.stopPropagation();
                              actions.decideAttachMove("allow");
                            }}
                          >
                            Allow
                          </button>
                          <button
                            type="button"
                            className="t-btn t-btn--quiet"
                            onClick={(event) => {
                              event.stopPropagation();
                              actions.decideAttachMove("deny");
                            }}
                          >
                            Deny
                          </button>
                          <span className="rd-write-why">You see every change before it's saved.</span>
                        </div>
                      </div>
                      {summaryAfter}
                    </Fragment>
                  );
                }
                const live = streaming && activeMessage.current === message.id;
                const messageReceipt = message.receiptId
                  ? chatState.receipts[message.receiptId]
                  : undefined;
                const messageNamingReceipt = message.namingReceiptId
                  ? chatState.receipts[message.namingReceiptId]
                  : undefined;
                const replyModel: ModelRef = {
                  provider: messageReceipt?.provider ?? model.provider,
                  id: messageReceipt?.model ?? model.id,
                };
                const reply = (
                  <AssistantMessage
                    key={message.id}
                    message={message}
                    receipt={messageReceipt}
                    namingReceipt={messageNamingReceipt}
                    modelId={replyModel.id}
                    modelProvider={replyModel.provider}
                    time={messageTime(Date.parse(message.createdAt), nowMs)}
                    streaming={live}
                    status={live ? liveStatus : undefined}
                    selected={selectedReceiptId !== null && message.receiptId === selectedReceiptId}
                    receiptShown={
                      selectedReceiptId !== null &&
                      message.receiptId === selectedReceiptId &&
                      workspace.receiptVisible
                    }
                    onCloseReceipt={closeReceipt}
                    branchedHere={draftBranch?.forkedFrom === message.id}
                    rounds={live ? liveRounds : message.rounds}
                    allowWritesInChat={allowWrites}
                    allowedForChatCallId={allowWritesFirstId}
                    movePlan={movePlan}
                    project={currentToolRoot()}
                    libraryRev={workspace.libraryRev}
                    marks={marksByMessage.get(message.id)}
                    versions={versions}
                    onShowVersion={actions.switchVersion}
                    canRedo={!streaming}
                    onRedo={(targetModel) => void actions.startRedoReply(message.id, targetModel)}
                    onRedoOther={() => actions.openRedoModelPicker(message.id)}
                    onDecideWrite={actions.decideWrite}
                    onUndo={(call) => void actions.undoCall(message.id, call)}
                    onOpenFile={(path) => workspace.onOpenPath(path, false)}
                    onRevealFolder={(path) => workspace.onRevealFolder(path)}
                    onSelect={() => select(message)}
                    onBranch={() => beginBranch(message.id)}
                    onOpenHelper={openHelperThread}
                    onOpenSettings={workspace.onOpenSettings}
                    research={researchCardFor(message)}
                  />
                );
                if (draftBranch?.forkedFrom === message.id) {
                  const branched = (
                    <FragmentWithBranch
                      key={message.id}
                      reply={reply}
                      mark="branched here"
                    />
                  );
                  if (summaryBefore === null && summaryAfter === null) return branched;
                  return (
                    <Fragment key={message.id}>
                      {summaryBefore}
                      {branched}
                      {summaryAfter}
                    </Fragment>
                  );
                }
                if (summaryBefore === null && summaryAfter === null) return reply;
                return (
                  <Fragment key={message.id}>
                    {summaryBefore}
                    {reply}
                    {summaryAfter}
                  </Fragment>
                );
              })}
              {summaryUi !== null && summaryUi.messageId === undefined ? (
                <SummaryRunFold
                  state={summaryUi}
                  onRetry={() => summaryRetryRef.current?.()}
                />
              ) : null}
              {!streaming && (waiting || preparing) ? (
                <div className="rd-msg rd-msg--reply">{liveStatus}</div>
              ) : null}
            </div>
            <div
              className="t-thread-spacer"
              data-testid="thread-spacer"
              style={{ height: spacerHeight }}
              aria-hidden="true"
            />
          </div>
          {selectionBar !== null ? (
            <div
              className="rd-selbar"
              style={{ left: selectionBar.left, top: selectionBar.top }}
            >
              <button
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  const bar = selectionBar;
                  setSelectionBar(null);
                  setAskTarget({
                    kind: "new",
                    messageId: bar.messageId,
                    passage: bar.passage,
                    occurrence: bar.occurrence,
                    replyText: bar.replyText,
                    anchor: bar.anchor,
                  });
                }}
              >
                <IconV2 icon="ask-16" className="ask" />
                Ask
              </button>
              <span className="rd-selbar-sep" />
              <button
                type="button"
                disabled={quotes.length >= QUOTE_MAX}
                title={
                  quotes.length >= QUOTE_MAX
                    ? `You can quote up to ${QUOTE_MAX} passages`
                    : undefined
                }
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  const bar = selectionBar;
                  setSelectionBar(null);
                  const passage = quotePassage(bar.rawText);
                  setQuotes((current) =>
                    current.includes(passage) || current.length >= QUOTE_MAX
                      ? current
                      : [...current, passage],
                  );
                  setFocusToken((value) => value + 1);
                }}
              >
                Quote
              </button>
              <span className="rd-selbar-sep" />
              <button
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  const bar = selectionBar;
                  setSelectionBar(null);
                  void copyText(bar.rawText);
                }}
              >
                Copy
              </button>
            </div>
          ) : null}
          {askTarget !== null ? (
            <AskPopover
              key={
                askTarget.kind === "new"
                  ? `new:${askTarget.messageId}:${askTarget.occurrence}:${askTarget.passage}`
                  : askTarget.kind === "pending"
                    ? `pending:${askTarget.pendingId}`
                    : `aside:${askTarget.asideId}`
              }
              target={askTarget}
              pending={pendingTarget}
              aside={asideTargetAside}
              receipt={asideTargetReceipt}
              usableHelpers={asideUsableHelpers}
              chatModel={model}
              onAsk={startAside}
              onClose={() => setAskTarget(null)}
              onOpenReceipt={showAsideReceipt}
              onContinue={continueAside}
            />
          ) : null}
          <div className="rd-chat-foot" ref={footRef}>
            {helperBanner !== null ? (
              helperBanner.canBack ? (
                <button
                  type="button"
                  className="t-btn"
                  onClick={() => backToMainReply(helperBanner.helperOf)}
                >
                  Back to the main reply
                </button>
              ) : null
            ) : (
              <>
            {visionNotice !== null ? (
              <div className="rd-vnote" role="status">
                <span className="rd-vnote-ico">
                  <IconV2 icon="image-16" />
                </span>
                <span className="rd-vnote-title">{`${noticeModelLabel} has no image vision`}</span>
                <p className="rd-vnote-text">
                  {`This chat has ${visionNotice.count} ${
                    visionNotice.count === 1 ? "image" : "images"
                  }, and this model can't see images at all. Grapple will send a short note in place of each one, so the model knows an image was there. Switch back to a model with vision to include them.`}
                </p>
                <div className="rd-vnote-acts">
                  {noticePreviousSees ? (
                    <button
                      type="button"
                      className="t-btn"
                      onClick={() => changeModel(visionNotice.previous, false)}
                    >
                      {`Switch back to ${noticePreviousLabel}`}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="t-btn t-btn--quiet"
                    onClick={() => setVisionNotice(null)}
                  >
                    {`Keep ${noticeModelLabel}`}
                  </button>
                </div>
              </div>
            ) : null}
            {jumpVisible ? (
              <button type="button" className="rd-jump" onClick={scrollToLatest}>
                <svg
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M8 3v10M4 9l4 4 4-4" />
                </svg>
                Latest
              </button>
            ) : null}
            <PromptComposer
              value={draft}
              onChange={setDraft}
              onSubmit={() => {
                clearFind();
                const wanted = researchOn;
                setResearchOn(false);
                actions.sendMessage(wanted);
              }}
              active={active}
              chatKey={composerChatKey}
              quotes={quotes}
              onRemoveQuote={(index) =>
                setQuotes((current) => current.filter((_, item) => item !== index))
              }
              disabled={
                streaming || preparing || summaryRunning
              }
              runNote={
                summaryRunning
                  ? "Summarizing the older messages."
                  : waiting
                    ? "Waiting for you. Answer the card above."
                    : streaming || preparing
                      ? `${modelName} is replying.`
                      : null
              }
              placeholder={composerPlaceholder(modelName, displayMessages.length > 0)}
              model={composerModel}
              effort={draftBranch ? (draftBranch.effort ?? null) : (currentThread.effort ?? null)}
              onEffortChange={changeEffort}
              noProviderConnected={noProviderConnected}
              streaming={streaming || preparing || summaryRunning}
              onStop={actions.stop}
              slash={slashActions}
              onModelNameChange={setModelName}
              onModelChange={(choice) => changeModel(choice, true)}
              onOpenSettings={workspace.onOpenSettings}
              focusOnActive={active}
              focusToken={focusToken}
              attachments={attachments}
              onAttachmentsChange={(next) => {
                setAttachments(next);
                setSendError(null);
              }}
              files={attachmentFiles}
              onFilesChange={(next) => {
                setAttachmentFiles(next);
                setSendError(null);
              }}
              fromFolder={workspace.dir}
              toolsEnabled={(chatState.tools?.files ?? TOOLS_DEFAULT_ON) === true}
              onToolsChange={(enabled) => {
                const current = chatRef.current;
                setChat({ ...current, tools: { ...current.tools, files: enabled } });
                if (entryRef.current?.path != null) void persist();
              }}
              webEnabled={(chatState.tools?.web ?? WEB_SEARCH_DEFAULT_ON) === true}
              onWebChange={(enabled) => {
                const current = chatRef.current;
                setChat({ ...current, tools: { ...current.tools, web: enabled } });
                if (entryRef.current?.path != null) void persist();
              }}
              researchEnabled={researchOn}
              onResearchChange={setResearchOn}
              onOllamaInfoChange={setOllamaInfo}
              onMaxOutputTokensChange={setMaxOutputTokens}
              onRegisterModelPicker={(open) => {
                modelPickerRef.current = open;
              }}
              error={sendError}
            />
              </>
            )}
          </div>
          {saveFailed ? (
            <p className="error-text" role="alert">
              Couldn't save this chat.
            </p>
          ) : null}
          {undoError ? (
            <p className="error-text" role="alert">
              {undoError}
            </p>
          ) : null}
        </>
      )}
      {titleMenu.menu}
    </main>
  );
}

export { AssistantMessage } from "./ChatMessages";

function SummaryFold({
  summary,
  onShowReceipt,
}: {
  summary: { text: string; beforeTokens: number; afterTokens: number; receiptIds: string[] };
  onShowReceipt: (receiptId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const count = (value: number) => new Intl.NumberFormat("en-US").format(value);
  return (
    <div className="rd-fold" data-testid="summary-fold">
      <button
        type="button"
        className="rd-fold-line"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <b>Earlier messages summarized</b>
      </button>
      {open ? (
        <div className="rd-fold-card">
          <Markdown text={summary.text} />
          <div className="rd-fold-foot">
            <span>
              {`${count(summary.beforeTokens)} tok became ${count(
                summary.afterTokens,
              )}. The model reads this in place of the messages above. They're still saved here.`}
            </span>
            <button
              type="button"
              className="rd-live-btn"
              onClick={() => {
                const first = summary.receiptIds[0];
                if (first !== undefined) onShowReceipt(first);
              }}
            >
              Show receipt
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function SummaryRunFold({
  state,
  onRetry,
}: {
  state: SummaryUiState;
  onRetry: () => void;
}) {
  if (state.phase === "running") {
    return (
      <div className="rd-fold" role="status" data-testid="summary-running">
        <div className="rd-fold-line">
          <b>Summarizing earlier messages…</b>
        </div>
      </div>
    );
  }
  return (
    <div className="rd-fold" data-testid="summary-failure">
      <div className="rd-fold-card">
        <h4>Couldn't summarize the earlier messages</h4>
        <p>
          {state.manual
            ? "This chat is almost too long for the model, and the summary call failed. Nothing was changed."
            : "This chat is almost too long for the model, and the summary call failed. Your message wasn't sent, and nothing was changed."}
        </p>
        <div className="rd-fold-foot">
          <span>{state.error ?? ""}</span>
          <button type="button" className="rd-live-btn" onClick={onRetry}>
            Try again
          </button>
        </div>
      </div>
    </div>
  );
}

interface UserMessageProps {
  messageId?: string;
  text: string;
  images?: ImageRef[];
  files?: FileRef[];
  onOpenFile?: (path: string) => void;
  time?: string;
  lead?: string | null;
  onSelect?: () => void;
  versions?: VersionInfo;
  onShowVersion?: (messageId: string) => void;
  canEdit?: boolean;
  onStartEdit?: () => void;
  editing?: boolean;
  editText?: string;
  onEditTextChange?: (text: string) => void;
  editNote?: string;
  editThrowDisabled?: boolean;
  onCancelEdit?: () => void;
  onThrowEdit?: () => void;
}

function sameUserProps(left: UserMessageProps, right: UserMessageProps): boolean {
  return (
    left.messageId === right.messageId &&
    left.text === right.text &&
    left.images === right.images &&
    left.files === right.files &&
    left.time === right.time &&
    left.lead === right.lead &&
    sameVersions(left.versions, right.versions) &&
    left.canEdit === right.canEdit &&
    left.editing === right.editing &&
    left.editText === right.editText &&
    left.editNote === right.editNote &&
    left.editThrowDisabled === right.editThrowDisabled
  );
}

function UserMessageImpl(props: UserMessageProps) {
  const { note, copy } = useCopyFeedback();
  const metaRef = useMetaMeasure([
    props.time,
    props.versions?.index,
    props.versions?.count,
    props.canEdit,
    props.editing,
  ]);
  const editArea = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!props.editing) return;
    const area = editArea.current;
    if (!area) return;
    area.focus();
    area.setSelectionRange(area.value.length, area.value.length);
  }, [props.editing]);
  const menu = useContextMenu(
    [
      { label: "Copy text", onSelect: () => copy(props.text) },
      ...(props.canEdit === true
        ? [{ label: "Edit", onSelect: () => props.onStartEdit?.() }]
        : []),
    ],
    "Message menu",
  );

  if (props.editing === true) {
    return (
      <div
        className="rd-msg rd-msg--you"
        data-testid="user-message"
        data-message-id={props.messageId}
        data-editing="true"
      >
        <div className="rd-msg-meta" ref={metaRef}>
          editing
          {props.time ? <span className="rd-msg-fact">{props.time}</span> : null}
        </div>
        {((props.images?.length ?? 0) > 0 || (props.files?.length ?? 0) > 0) ? (
          <MessageAttachments
            images={props.images}
            files={props.files}
            onOpenFile={props.onOpenFile}
          />
        ) : null}
        <textarea
          ref={editArea}
          className="rd-msg-body"
          rows={2}
          aria-label="Edit message"
          value={props.editText ?? ""}
          onChange={(event) => props.onEditTextChange?.(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              if (props.editThrowDisabled !== true) props.onThrowEdit?.();
            } else if (event.key === "Escape") {
              event.preventDefault();
              props.onCancelEdit?.();
            }
          }}
        />
        <div className="rd-msg-edit-acts">
          <span className="rd-msg-edit-note">{props.editNote}</span>
          <button
            type="button"
            className="t-btn t-btn--quiet"
            onClick={props.onCancelEdit}
          >
            Cancel
          </button>
          <button
            type="button"
            className="t-btn t-btn--primary"
            disabled={props.editThrowDisabled === true}
            onClick={props.onThrowEdit}
          >
            Throw
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      className="rd-msg rd-msg--you"
      data-testid="user-message"
      data-message-id={props.messageId}
      onClick={props.onSelect}
      onContextMenu={(event) => menu.onContextMenu(event)}
    >
      <div className="rd-msg-meta" ref={metaRef}>
        {props.versions ? (
          <VersionSwitcher
            messageId={props.messageId ?? ""}
            versions={props.versions}
            onShowVersion={props.onShowVersion}
          />
        ) : null}
        {props.canEdit === true ? (
          <button
            type="button"
            className="rd-msg-act"
            onClick={(event) => {
              event.stopPropagation();
              props.onStartEdit?.();
            }}
          >
            edit
          </button>
        ) : null}
        {props.lead === undefined ? (
          <span className="t-sr">you</span>
        ) : (
          <span className="rd-msg-lead">
            <IconV2 icon="helper-16" />
            {props.lead === null ? (
              "lead"
            ) : (
              <>
                <b>{props.lead}</b>
                {" \u00b7 lead"}
              </>
            )}
          </span>
        )}
        {props.time ? <span className="rd-msg-fact">{props.time}</span> : null}
      </div>
      {((props.images?.length ?? 0) > 0 || (props.files?.length ?? 0) > 0) ? (
        <MessageAttachments
          images={props.images}
          files={props.files}
          onOpenFile={props.onOpenFile}
        />
      ) : null}
      {props.text.trim().length > 0 ? (
        <div className="rd-msg-body">
          <Markdown text={props.text} />
          {note ? (
            <span className="md-note" role="status">
              {note}
            </span>
          ) : null}
        </div>
      ) : null}
      {menu.menu}
    </div>
  );
}

export const UserMessage = memo(UserMessageImpl, sameUserProps);
