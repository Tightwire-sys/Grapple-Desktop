import { useMemo } from "react";
import type { RefObject } from "react";
import type {
  BranchDraft,
  ChatFile,
  ChatThread,
} from "../../core/chat-file";
import { pathToMessage } from "../../core/chat-file";
import { helperRouteText } from "../../core/helpers/route";
import { baseName } from "../../core/paths";
import { canUseTools } from "../../core/tools/availability";
import { canSeeImages } from "../../core/vision";
import type { OpenRouterModel } from "../../core/openrouter-models";
import type { ReplyStats } from "../../core/reply-session";
import type {
  Message,
  ModelRef,
} from "../../core/types";
import { modelDisplayLabel } from "../model-names";
import GrapplingStatus from "../GrapplingStatus";
import type { StatusStats } from "../GrapplingStatus";
import { loadHelpers } from "../prefs";
import type {
  AskTarget,
  PendingAsideView,
} from "./AskPopover";

interface ChatStatusOptions {
  streaming: boolean;
  waiting: boolean;
  preparing: boolean;
  retrying: boolean;
  model: ModelRef;
  activeModel: RefObject<ModelRef>;
  stats: ReplyStats;
  usage: {
    inputTokens: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
  } | null;
  wordCount: number;
  workspaceDir: string;
  askTarget: AskTarget | null;
  toolCatalog: () => {
    openRouterModels: OpenRouterModel[];
    ollamaCapabilities: Record<string, string[]>;
  };
  chatState: ChatFile;
  pendingAsides: Record<string, PendingAsideView>;
  visionNotice: { model: ModelRef; previous: ModelRef; count: number } | null;
  catalog: OpenRouterModel[] | null;
  visionCatalog: () => {
    openRouterModels: OpenRouterModel[];
    ollamaCapabilities: Record<string, string[]>;
  };
  draftBranch: BranchDraft | null;
  currentThread: ChatThread;
  displayMessages: Message[];
}

export function useChatStatus({
  streaming,
  waiting,
  preparing,
  retrying,
  model,
  activeModel,
  stats,
  usage,
  wordCount,
  workspaceDir,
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
}: ChatStatusOptions) {
  const statusStats = useMemo<StatusStats>(
    () => ({
      provider: streaming ? model.provider : null,
      requestBytes: stats.requestBytes,
      headMs: stats.headMs,
      inputTokens: usage?.inputTokens ?? null,
      cacheReadTokens: usage?.cacheReadTokens ?? null,
      cacheWriteTokens: usage?.cacheWriteTokens ?? null,
      wordCount,
    }),
    [
      streaming,
      model.provider,
      stats.requestBytes,
      stats.headMs,
      usage?.inputTokens,
      usage?.cacheReadTokens,
      usage?.cacheWriteTokens,
      wordCount,
    ],
  );
  const liveStatus = useMemo(
    () =>
      streaming || waiting || preparing ? (
        <GrapplingStatus
          model={activeModel.current}
          retrying={retrying}
          waiting={waiting}
          stats={statusStats}
        />
      ) : undefined,
    [
      streaming,
      retrying,
      waiting,
      preparing,
      statusStats,
      activeModel.current.provider,
      activeModel.current.id,
    ],
  );
  const folderChipName = workspaceDir.length > 0 ? baseName(workspaceDir) : "Library";
  const asideUsableHelpers =
    askTarget === null
      ? []
      : loadHelpers().models.filter((item) => canUseTools(item, toolCatalog()).canUse);
  const asideTargetAside =
    askTarget?.kind === "aside"
      ? chatState.asides?.find((item) => item.id === askTarget.asideId)
      : undefined;
  const asideTargetReceipt = asideTargetAside
    ? chatState.receipts[asideTargetAside.receiptId]
    : undefined;
  const pendingTarget =
    askTarget?.kind === "pending" ? pendingAsides[askTarget.pendingId] : undefined;
  const noticeModelLabel = visionNotice === null ? "" : modelDisplayLabel(
    visionNotice.model.provider,
    visionNotice.model.id,
    catalog,
  );
  const noticePreviousLabel = visionNotice === null ? "" : modelDisplayLabel(
    visionNotice.previous.provider,
    visionNotice.previous.id,
    catalog,
  );
  const noticePreviousSees =
    visionNotice !== null && canSeeImages(visionNotice.previous, visionCatalog()).canSee;
  const helperLead = (() => {
    if (draftBranch !== null || currentThread.helperOf === undefined) return null;
    const helperOf = currentThread.helperOf;
    const reply = chatState.messages.find((item) => item.id === helperOf.messageId);
    if (reply === undefined) return { label: null as string | null };
    const receipt = reply.receiptId ? chatState.receipts[reply.receiptId] : undefined;
    if (receipt !== undefined) {
      return { label: modelDisplayLabel(receipt.provider, receipt.model, catalog) };
    }
    const sender = chatState.threads.find((thread) => thread.id === helperOf.threadId);
    if (sender !== undefined) {
      return { label: modelDisplayLabel(sender.model.provider, sender.model.id, catalog) };
    }
  return { label: null as string | null };
})();
const leadMessageId =
  draftBranch === null && currentThread.helperOf !== undefined
    ? displayMessages.find((message) => message.role === "user")?.id
    : undefined;
const helperBanner = (() => {
  if (draftBranch !== null || currentThread.helperOf === undefined) return null;
  const helperOf = currentThread.helperOf;
  const senderThread = chatState.threads.find((thread) => thread.id === helperOf.threadId);
  const senderReply = chatState.messages.find((item) => item.id === helperOf.messageId);
  const promptUser =
    senderReply === undefined
      ? undefined
      : [...pathToMessage(chatState, senderReply.parentId)]
          .reverse()
          .find((item) => item.role === "user");
  const chars = Array.from(promptUser?.text ?? "");
  const cut = chars.slice(0, 40).join("");
  const titleText = chars.length > 40 ? `${cut}…` : cut;
  const head =
    currentThread.head === null
      ? undefined
      : chatState.messages.find((item) => item.id === currentThread.head);
  let route = head?.receiptId ? chatState.receipts[head.receiptId]?.route : undefined;
  if (route === undefined) {
    for (const message of chatState.messages) {
      for (const round of message.rounds ?? []) {
        for (const call of round.calls) {
          if (call.name === "delegate" && call.helper?.threadId === currentThread.id) {
            route = call.helper.route;
            break;
          }
        }
        if (route !== undefined) break;
      }
      if (route !== undefined) break;
    }
  }
  return {
    helperOf,
    title: `Helper for "${titleText}"`,
    modelLabel: modelDisplayLabel(
      currentThread.model.provider,
      currentThread.model.id,
      catalog,
    ),
    routeTitle: route === undefined ? "" : helperRouteText(route),
    canBack: senderThread !== undefined && senderReply !== undefined,
  };
})();


  return {
    statusStats,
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
  };
}
