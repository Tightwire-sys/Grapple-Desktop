import { useEffect, useState } from "react";
import { EMPTY_STATE_SCALE } from "../../core/config";
import { libraryTodayCost } from "../files/chat-facts";
import type { TodayCost } from "../files/chat-facts";
import { exactRequestBody } from "../files/receipt-request";
import ReceiptPanel from "../ReceiptPanel";
import type {
  ReceiptHelperLine,
  ReceiptNamingLine,
  ReceiptResearchInfo,
  ReceiptSummaryLine,
} from "../ReceiptPanel";
import { receiptCostSummary } from "../../core/cost";
import { threadPath } from "../../core/chat-file";
import { summaryReceiptSelection } from "../../core/chat-panel";
import type { ChatFile } from "../../core/chat-file";
import { costTotalTitle, costTotals } from "../../core/library-view";
import type { Receipt } from "../../core/types";
import { useContextMenu } from "../menu/ContextMenu";
import type { MenuItem } from "../menu/ContextMenu";
import { useCopyFeedback } from "../menu/clipboard";
import PixelArt from "../pixels/PixelArt";
import { useReplyDeps } from "../reply-deps";
import { useWorkspace } from "./workspace-context";

function localMidnight(nowMs: number): number {
  const now = new Date(nowMs);
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
}

function helperLinesFor(chat: ChatFile | undefined, receipt: Receipt): ReceiptHelperLine[] {
  if (!chat) return [];
  const parent = chat.messages.find((message) => message.receiptId === receipt.id);
  if (!parent) return [];
  const out: ReceiptHelperLine[] = [];
  const seen = new Set<string>();
  for (const round of parent.rounds ?? []) {
    for (const call of round.calls) {
      if (call.name !== "delegate" || call.helper === undefined) continue;
      const helper = call.helper;
      if (seen.has(helper.threadId)) continue;
      seen.add(helper.threadId);
      const thread = chat.threads.find((item) => item.id === helper.threadId);
      if (!thread) continue;
      const head = chat.messages.find((message) => message.id === thread.head);
      const helperReceipt = head?.receiptId ? chat.receipts[head.receiptId] : undefined;
      if (!helperReceipt) continue;
      out.push({
        threadId: helper.threadId,
        receiptId: helperReceipt.id,
        model: helper.model,
        steps: helper.steps,
        receipt: helperReceipt,
      });
    }
  }
  return out;
}


function namingLineFor(chat: ChatFile | undefined, receipt: Receipt): ReceiptNamingLine | null {
  if (!chat) return null;
  const parent = chat.messages.find((message) => message.receiptId === receipt.id);
  if (!parent?.namingReceiptId) return null;
  const namingReceipt = chat.receipts[parent.namingReceiptId];
  if (!namingReceipt) return null;
  const namedFrom = parent.namedFrom;
  const equalsNameGiven =
    parent.namedTo === undefined
      ? chat.title !== namedFrom
      : chat.title === parent.namedTo && chat.title !== namedFrom;
  return {
    receipt: namingReceipt,
    canRestore: namedFrom !== undefined && equalsNameGiven,
    ...(namedFrom === undefined ? {} : { namedFrom }),
  };
}

function researchInfoFor(
  chat: ChatFile | undefined,
  receipt: Receipt,
): ReceiptResearchInfo | null {
  if (!chat) return null;
  const byReport = chat.messages.find(
    (item) => item.receiptId === receipt.id && item.research !== undefined,
  );
  const byPlan =
    byReport ?? chat.messages.find((item) => item.research?.planReceiptId === receipt.id);
  if (byPlan?.research === undefined) return null;
  const info = byPlan.research;
  if (
    byPlan === undefined ||
    (byReport === undefined &&
      info.state !== "running" &&
      info.state !== "writing")
  ) {
    return null;
  }
  const plan =
    info.planReceiptId === undefined ? undefined : chat.receipts[info.planReceiptId];
  const report =
    byPlan.receiptId === undefined ? undefined : chat.receipts[byPlan.receiptId];
  const helpers: ReceiptHelperLine[] = [];
  let searchCount = 0;
  let searchCents = 0;
  let ownSearch = false;
  const addSearch = (receipt: Receipt): void => {
    const summary = receiptCostSummary(receipt);
    if (summary.webSearchCount > 0) {
      searchCount += summary.webSearchCount;
      searchCents += summary.webSearchCents;
    }
    const ownSteps = (receipt.steps ?? []).filter(
      (step) => step.kind === "tool" && step.webSearch !== undefined,
    ).length;
    if (ownSteps > 0) {
      searchCount += ownSteps;
      ownSearch = true;
    }
  };
  for (const part of info.parts) {
    if (part.threadId === undefined) continue;
    const thread = chat.threads.find((item) => item.id === part.threadId);
    if (thread === undefined) continue;
    const head = chat.messages.find((item) => item.id === thread.head);
    const helperReceipt =
      head?.receiptId === undefined ? undefined : chat.receipts[head.receiptId];
    if (helperReceipt === undefined) continue;
    const steps =
      head?.rounds?.reduce((sum, round) => sum + round.calls.length, 0) ?? 0;
    helpers.push({
      threadId: part.threadId,
      receiptId: helperReceipt.id,
      model: { provider: helperReceipt.provider, id: helperReceipt.model },
      steps,
      receipt: helperReceipt,
    });
    addSearch(helperReceipt);
  }
  const currentIds = new Set<string>();
  if (plan !== undefined) currentIds.add(plan.id);
  if (report !== undefined) currentIds.add(report.id);
  for (const line of helpers) currentIds.add(line.receiptId);
  const earlier: Receipt[] = [];
  for (const id of info.earlierReceiptIds ?? []) {
    if (currentIds.has(id)) continue;
    const receipt = chat.receipts[id];
    if (receipt === undefined) continue;
    currentIds.add(id);
    earlier.push(receipt);
    addSearch(receipt);
  }
  return {
    ...(plan === undefined ? {} : { plan }),
    ...(report === undefined ? {} : { report }),
    helpers,
    earlier,
    searches: { count: searchCount, cents: searchCents, own: ownSearch },
    running: info.state === "running" || info.state === "writing",
  };
}

function summaryLineFor(chat: ChatFile | undefined, receipt: Receipt): ReceiptSummaryLine | null {
  if (!chat || receipt.summaryId === undefined) return null;
  const summary = chat.summaries?.find((item) => item.id === receipt.summaryId);
  if (!summary) return null;
  const receipts = summary.receiptIds
    .map((id) => chat.receipts[id])
    .filter((item): item is Receipt => item !== undefined);
  return receipts.length === 0 ? null : { receipts };
}

/** The one receipt panel per project; it follows the active chat. */
export default function ReceiptDockPanel() {
  const workspace = useWorkspace();
  const deps = useReplyDeps();
  const selected = workspace.selectedReceipt;
  const [today, setToday] = useState<TodayCost | null>(null);
  const { note, copy } = useCopyFeedback();

  useEffect(() => {
    if (!selected) {
      setToday(null);
      return;
    }
    let cancelled = false;
    const midnight = localMidnight(Date.parse(deps.now()));
    void libraryTodayCost(midnight).then(
      (value) => {
        if (!cancelled) setToday(value);
      },
      () => {
        if (!cancelled) setToday(null);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [selected?.receipt.id, workspace.libraryRev, workspace.todayRev]);

  const receipt = selected?.receipt ?? null;
  const chat = workspace.chatView?.chat;
  const helperLines = selected === null ? [] : helperLinesFor(chat, selected.receipt);
  const namingLine = receipt === null ? null : namingLineFor(chat, receipt);
  const summaryLine = receipt === null ? null : summaryLineFor(chat, receipt);
  const researchInfo = receipt === null ? null : researchInfoFor(chat, receipt);
  const items: MenuItem[] = receipt
    ? [
        {
          label: "Copy request",
          onSelect: () => {
            void exactRequestBody(receipt).then(copy);
          },
        },
        {
          label: "Copy receipt as JSON",
          onSelect: () => copy(JSON.stringify(receipt, null, 2)),
        },
        ...(receipt.response.requestId
          ? [
              {
                label: "Copy request ID",
                onSelect: () => copy(receipt.response.requestId ?? ""),
              },
            ]
          : []),
      ]
    : [];
  const menu = useContextMenu(items, "Receipt menu");

  return (
    <aside
      className="t-receipt-col"
      aria-label="Receipt"
      data-testid="receipt-panel"
      onContextMenu={(event) => menu.onContextMenu(event)}
    >
      {note ? (
        <p className="t-sec" role="status">
          {note}
        </p>
      ) : null}
      <div className="t-receipt-scroll">
        {selected && receipt ? (
          <ReceiptPanel
            key={receipt.id}
            receipt={receipt}
            replyNumber={selected.replyNumber}
            replyTime={selected.replyTime}
            threadName={selected.threadName ?? null}
            chatCents={selected.chatTotal}
            chatCentsTitle={selected.chatTotalTitle}
            todayCents={today?.total ?? null}
            todayCentsTitle={today?.title ?? null}
            prefixReasons={selected.prefixReasons ?? []}
            helpers={helperLines}
            naming={namingLine}
            summary={summaryLine}
            research={researchInfo}
            onOpenResearchReceipt={(planReceipt) => {
              if (!chat) return;
              workspace.onChatReceipt({
                receipt: planReceipt,
                replyNumber: selected?.replyNumber ?? 1,
                replyTime: selected?.replyTime ?? planReceipt.startedAt,
                chatTotal: costTotals(chat.messages, chat.receipts),
                chatTotalTitle: costTotalTitle(chat.messages, chat.receipts),
                threadName: selected?.threadName ?? null,
                prefixReasons: [],
              });
              workspace.onOpenReceipt();
            }}
            onOpenHelperReceipt={(line) => {
              workspace.selectThread(line.threadId);
              workspace.onOpenReceipt();
            }}
            onOpenNamingReceipt={(namingReceipt) => {
              if (!chat) return;
              const threadId =
                workspace.chatView?.openThreadId ?? chat.threads[0]?.id ?? "main";
              const path = threadPath(chat, threadId);
              const replies = path.filter((message) => message.role === "assistant");
              const parent = chat.messages.find(
                (message) => message.namingReceiptId === namingReceipt.id,
              );
              const index = parent
                ? replies.findIndex((message) => message.id === parent.id)
                : -1;
              workspace.onChatReceipt({
                receipt: namingReceipt,
                replyNumber: index === -1 ? (selected?.replyNumber ?? 1) : index + 1,
                replyTime: parent?.createdAt ?? namingReceipt.startedAt,
                chatTotal: costTotals(chat.messages, chat.receipts),
                chatTotalTitle: costTotalTitle(chat.messages, chat.receipts),
                threadName: selected?.threadName ?? null,
                prefixReasons: [],
              });
              workspace.onOpenReceipt();
            }}
            onOpenSummaryReceipt={(summaryReceipt) => {
              if (!chat) return;
              const threadId =
                workspace.chatView?.openThreadId ?? chat.threads[0]?.id ?? "main";
              const path = threadPath(chat, threadId);
              const selection = summaryReceiptSelection(
                chat,
                path.map((message) => message),
                summaryReceipt.id,
              );
              if (selection === null) return;
              workspace.onChatReceipt(selection);
              workspace.onOpenReceipt();
            }}
            onUseOldName={() => {
              if (namingLine?.namedFrom !== undefined) {
                void workspace.renameChatTitle?.(namingLine.namedFrom);
              }
            }}
            press={workspace.pressedReceiptId === receipt.id}
            onPressConsumed={workspace.onReceiptPressed}
          />
        ) : (
          <div className="t-empty-receipt">
            <PixelArt sprite="emptyReceipt" scale={EMPTY_STATE_SCALE} />
            <p className="t-sec">Select a reply to see exactly what was sent.</p>
          </div>
        )}
      </div>
      {menu.menu}
    </aside>
  );
}
