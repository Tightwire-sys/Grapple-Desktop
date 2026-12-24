import {
  useEffect,
  useRef,
  useState,
} from "react";
import {
  costFor,
  estimateImageInputTokens,
  formatCents,
  formatEstimateCents,
  formatReceiptCost,
  formatTokenEstimate,
  receiptCostSummary,
} from "../core/cost";
import type { ReceiptCostSummary } from "../core/cost";
import { formatByteSize } from "../core/format-bytes";
import OverflowText from "./primitives/OverflowText";
import { extensionOf } from "../core/attachments";
import {
  describeErrorFor,
  outcomeLabel,
} from "../core/errors";
import {
  effortFromBody,
  effortLabel,
} from "../core/effort";
import { idParts } from "../core/model-display";
import { makerIcon } from "../core/openrouter-models";
import { isDeepSeekPeak } from "../core/prices/deepseek";
import { OPENAI_LONG_PROMPT_TOKENS } from "../core/prices/openai";
import { deepSeekThinkingOff } from "../core/providers/deepseek";
import { formatCostTotal } from "../core/library-view";
import type { CostTotal } from "../core/library-view";
import { durationText } from "../core/receipt";
import { cacheCauseLabel, cachePercent, isClaudeReceipt } from "./CacheReadout";
import { helperRouteText } from "../core/helpers/route";
import { replyTotal } from "../core/reply-total";
import {
  estimateTokens,
  factCountText,
} from "../core/memory";
import { receiptTimeLabel } from "../core/now";
import { searchPriceText } from "../core/web-search";
import { OWN_SEARCH_ENGINES } from "../core/config";
import { tokenEstimateText } from "../core/tools/steps";
import type {
  ModelRef,
  Receipt,
  ReceiptCall,
  ReceiptStep,
} from "../core/types";
import {
  modelDisplayLabel,
  useOpenRouterModelCatalog,
} from "./model-names";
import { exactRequestBody } from "./files/receipt-request";
import { MARK_16 } from "./Logo";
import { useReducedMotion } from "./brand/ScenePlayer";
import FileKindIcon from "./pixels/FileKindIcon";
import MakerIcon from "./pixels/MakerIcon";
import PixelArt from "./pixels/PixelArt";
import SlipEdge from "./pixels/SlipEdge";
import Trajectory from "./Trajectory";
import { copyText } from "./menu/clipboard";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function outcomeText(receipt: Receipt): string {
  return outcomeLabel(receipt.response);
}

function two(value: number): string {
  return String(value).padStart(2, "0");
}

function slipTime(iso: string): { date: string; time: string } {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return { date: iso, time: "" };
  return {
    date: `${MONTHS[date.getMonth()]} ${date.getDate()} ${date.getFullYear()}`,
    time: `${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`,
  };
}

function countText(tokens: number): string {
  return new Intl.NumberFormat("en-US").format(tokens);
}

function receiptFileKind(file: { kind: string; name: string }): string {
  if (file.kind === "pdf") return "PDF";
  if (file.kind === "docx") return "Word";
  return (extensionOf(file.name) || "TXT").toUpperCase();
}

function imageKind(mediaType: string): string {
  switch (mediaType.toLowerCase()) {
    case "image/png":
      return "PNG";
    case "image/jpeg":
      return "JPEG";
    case "image/gif":
      return "GIF";
    case "image/webp":
      return "WebP";
    default:
      return mediaType;
  }
}

function exactBytes(bytes: number): string {
  return `${new Intl.NumberFormat("en-US").format(bytes)} B`;
}

/** "2026-12-02" reads as "Dec 2, 2026", the same date the slip shows. */
function priceDateText(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!match) return iso;
  const month = MONTHS[Number(match[2]) - 1] ?? match[2];
  return `${month} ${Number(match[3])}, ${match[1]}`;
}

function rateText(usd: number): string {
  const value = new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  }).format(usd);
  return `$${value} / MTok`;
}

function shortId(id: string): string {
  return id.length > 12 ? `${id.slice(0, 12)}…` : id;
}

/** The pretty view, or null when the body is not JSON. */
function formattedBody(body: string): string | null {
  try {
    return JSON.stringify(JSON.parse(body), null, 2);
  } catch {
    return null;
  }
}

function CopyButton(props: {
  text?: string;
  getText?: () => Promise<string>;
  label: string;
  testId: string;
}) {
  const [failed, setFailed] = useState(false);

  return (
    <span className="copy-control">
      <button
        type="button"
        className="t-btn t-btn--quiet"
        data-testid={props.testId}
        onClick={() => {
          setFailed(false);
          void (async () => {
            try {
              const text = props.getText ? await props.getText() : (props.text ?? "");
              if (!(await copyText(text))) setFailed(true);
            } catch {
              setFailed(true);
            }
          })();
        }}
      >
        {props.label}
      </button>
      {failed ? <span className="error-text">{"Couldn't copy."}</span> : null}
    </span>
  );
}

function callCostText(cost: ReceiptCall["cost"]): string {
  if (cost?.actualCents !== undefined) return formatCents(cost.actualCents);
  if (cost?.estimatedCents !== undefined) return formatEstimateCents(cost.estimatedCents);
  return "?";
}

function callTokens(usage: ReceiptCall["usage"]): string {
  const parts = [
    `${usage?.inputTokens === undefined ? "unknown" : countText(usage.inputTokens)} in`,
    `${usage?.outputTokens === undefined ? "unknown" : countText(usage.outputTokens)} out`,
  ];
  if ((usage?.cacheReadTokens ?? 0) > 0) {
    parts.push(`${countText(usage?.cacheReadTokens ?? 0)} cached`);
  }
  return parts.join(" ");
}

function UsageLine(props: { label: string; value: number | undefined; testId: string }) {
  return (
    <div className="t-line">
      <span className="k">{props.label}</span>
      <span className="lead" />
      <span className="v" data-testid={props.testId}>
        {props.value === undefined ? "unknown" : countText(props.value)}
      </span>
    </div>
  );
}

function costCellText(value: number | CostTotal | null | undefined): string {
  if (value === null || value === undefined) return "?";
  if (typeof value === "number") return formatCents(value);
  return formatCostTotal(value);
}

export interface ReceiptHelperLine {
  threadId: string;
  receiptId: string;
  model: ModelRef;
  steps: number;
  receipt: Receipt;
}

export interface ReceiptNamingLine {
  receipt: Receipt;
  canRestore: boolean;
  namedFrom?: string;
}

export interface ReceiptSummaryLine {
  receipts: Receipt[];
}

export interface ReceiptResearchInfo {
  plan?: Receipt;
  report?: Receipt;
  helpers: ReceiptHelperLine[];
  earlier?: Receipt[];
  searches: { count: number; cents: number; own: boolean };
  running?: boolean;
}

function summaryNetCents(summary: ReceiptCostSummary, netSearch: boolean): number {
  return netSearch
    ? Math.max(0, summary.knownCents - summary.webSearchCents)
    : summary.knownCents;
}

function summaryCostText(summary: ReceiptCostSummary, netSearch: boolean): string {
  const cents = summaryNetCents(summary, netSearch);
  if (summary.unknown) return cents > 0 ? `at least ${formatCents(cents)}` : "?";
  return formatCents(cents);
}

export default function ReceiptPanel({
  receipt,
  replyNumber = 1,
  replyTime,
  threadName = null,
  chatCents = null,
  todayCents = null,
  chatCentsTitle = null,
  todayCentsTitle = null,
  prefixReasons = [],
  helpers = [],
  naming = null,
  summary = null,
  research,
  press = false,
  onPressConsumed,
  onOpenHelperReceipt,
  onOpenNamingReceipt,
  onOpenSummaryReceipt,
  onOpenResearchReceipt,
  onUseOldName,
}: {
  receipt: Receipt;
  replyNumber?: number;
  replyTime?: string;
  threadName?: string | null;
  chatCents?: number | CostTotal | null;
  todayCents?: number | CostTotal | null;
  chatCentsTitle?: string | null;
  todayCentsTitle?: string | null;
  prefixReasons?: string[];
  helpers?: ReceiptHelperLine[];
  naming?: ReceiptNamingLine | null;
  summary?: ReceiptSummaryLine | null;
  research?: ReceiptResearchInfo | null;
  press?: boolean;
  onPressConsumed?: () => void;
  onOpenHelperReceipt?: (line: ReceiptHelperLine) => void;
  onOpenNamingReceipt?: (receipt: Receipt) => void;
  onOpenSummaryReceipt?: (receipt: Receipt) => void;
  onOpenResearchReceipt?: (receipt: Receipt) => void;
  onUseOldName?: () => void;
}) {
  const [view, setView] = useState<"raw" | "formatted">("raw");
  const catalog = useOpenRouterModelCatalog();
  const [pressing, setPressing] = useState(false);
  const reduced = useReducedMotion();
  const pressConsumed = useRef(false);
  const sentRef = useRef<HTMLDetailsElement>(null);
  const callsRef = useRef<HTMLDetailsElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  function openCall(index: number): void {
    const calls = callsRef.current;
    if (!calls) return;
    calls.open = true;
    const target = calls.querySelectorAll<HTMLDetailsElement>(".rd-call")[index];
    if (!target) return;
    target.open = true;
    target.scrollIntoView?.({ block: "nearest" });
  }

  useEffect(() => {
    if (!press || pressConsumed.current) return;
    pressConsumed.current = true;
    onPressConsumed?.();
    if (reduced) return;
    setPressing(true);
  }, [press, reduced, onPressConsumed]);

  useEffect(() => {
    if (!pressing) return;
    const stamps = [...(rootRef.current?.querySelectorAll<HTMLElement>(".rd-stamp") ?? [])];
    const done = (): void => setPressing(false);
    for (const stamp of stamps) stamp.addEventListener("animationend", done);
    return () => {
      for (const stamp of stamps) stamp.removeEventListener("animationend", done);
    };
  }, [pressing]);
  const cost = costFor(receipt);
  const isOllama = receipt.provider === "ollama" || receipt.provider === "ollama-cloud";
  const ownSearches = (receipt.steps ?? []).flatMap((step: ReceiptStep) =>
    step.kind === "tool" && step.webSearch !== undefined
      ? [{ callId: step.callId, webSearch: step.webSearch }]
      : [],
  );
  const fetches = (receipt.steps ?? []).flatMap((step: ReceiptStep) =>
    step.kind === "tool" && step.fetch !== undefined
      ? [{ callId: step.callId, fetch: step.fetch }]
      : [],
  );
  let helperKnownCents = 0;
  let helperUnknownCount = 0;
  for (const line of helpers) {
    const helperCost = costFor(line.receipt);
    if (helperCost.kind === "known") helperKnownCents += helperCost.cents;
    else if (helperCost.kind === "unknown") helperUnknownCount += 1;
  }
  let summaryKnownCents = 0;
  let summaryUnknown = false;
  for (const item of summary?.receipts ?? []) {
    const itemCost = costFor(item);
    if (itemCost.kind === "known") summaryKnownCents += itemCost.cents;
    else if (itemCost.kind === "unknown") summaryUnknown = true;
  }
  const helperTotalText = formatCostTotal({
    knownCents: helperKnownCents,
    unknownCount: helperUnknownCount,
  });
  const earlierReceipts = research?.earlier ?? [];
  const researchTotal =
    research === undefined || research === null
      ? null
      : (() => {
          const reportReceipt =
            research.report ??
            (research.plan !== undefined && receipt.id === research.plan.id
              ? undefined
              : receipt);
          const base = reportReceipt ?? research.plan ?? receipt;
          const extra: Receipt[] = [];
          if (research.plan !== undefined && research.plan.id !== base.id) {
            extra.push(research.plan);
          }
          for (const item of earlierReceipts) extra.push(item);
          if (reportReceipt === undefined && receipt.id !== base.id) {
            extra.push(receipt);
          }
          return replyTotal({
            receipt: base,
            helpers: research.helpers.map((line) => line.receipt),
            naming: naming?.receipt ?? null,
            summary: summary?.receipts ?? [],
            extra,
          });
        })();
  const total =
    researchTotal ??
    replyTotal({
      receipt,
      helpers: helpers.map((line) => line.receipt),
      naming: naming?.receipt ?? null,
      summary: summary?.receipts ?? [],
    });
  const totalUnknown = total.unknown;
  const totalCents = total.knownCents;
  const allFree = total.allFree;
  const totalText =
    research !== undefined && research !== null && totalUnknown
      ? `at least ${formatCents(totalCents)}`
      : totalUnknown
        ? "Unknown"
        : allFree
          ? "Free"
          : isOllama
            ? `≈ ${formatEstimateCents(totalCents)}`
            : formatCents(totalCents);
  const formatted = formattedBody(receipt.request.body);
  const json = JSON.stringify(receipt, null, 2);
  const duration = durationText(receipt);
  const requestId = receipt.response.requestId;
  const error = receipt.response.error;
  const started = slipTime(receipt.startedAt);
  const reply = slipTime(replyTime ?? receipt.startedAt);
  const outcome = outcomeLabel(receipt.response);
  const sent = receipt.request.url.replace(/^https?:\/\//, "");
  const cacheRead = receipt.usage?.cacheReadTokens;
  const modelId = receipt.answeredModel ?? receipt.model;
  const maker =
    receipt.provider === "openrouter"
      ? makerIcon(modelId)
      : receipt.provider === "anthropic"
        ? "anthropic"
        : receipt.provider === "openai"
          ? "openai"
          : receipt.provider === "deepseek"
            ? "deepseek"
          : receipt.provider === "ollama"
            ? "provider-local-16"
            : receipt.provider === "ollama-cloud"
              ? "provider-cloud-16"
              : null;
  const deepSeekRefusedFallback =
    receipt.provider === "deepseek" &&
    receipt.calls !== undefined &&
    receipt.calls.length > 1 &&
    receipt.calls[0]?.response.status === 400 &&
    /reasoning_content/.test(
      `${receipt.calls[0].response.raw ?? ""} ${receipt.calls[0].response.error?.message ?? ""}`,
    );
  const deepSeekOff =
    receipt.provider === "deepseek" && deepSeekThinkingOff(receipt.request.body);
  const deepSeekThinking = deepSeekRefusedFallback
    ? "off, DeepSeek refused replies from other models"
    : deepSeekOff
      ? "off, other models replied earlier"
      : "on";
  const deepSeekPeak = receipt.provider === "deepseek" && isDeepSeekPeak(receipt.startedAt);
  const effort = effortFromBody(receipt.provider, receipt.request.body);
  const parts = idParts(modelId);
  const ollamaVia =
    receipt.provider === "ollama" && receipt.ranOn === "ollama-cloud"
      ? "Ollama Cloud, through this Mac"
      : receipt.provider === "ollama"
        ? "Ollama on this Mac"
        : "Ollama Cloud";
  const tokenRows: Array<{ label: string; value: string }> = [
    {
      label: "Tokens in",
      value:
        receipt.usage?.inputTokens === undefined
          ? "unknown"
          : countText(receipt.usage.inputTokens),
    },
    ...((receipt.usage?.cacheReadTokens ?? 0) > 0 && receipt.cache === undefined
      ? [{ label: "Cached", value: countText(receipt.usage?.cacheReadTokens ?? 0) }]
      : []),
    ...((receipt.usage?.cacheWriteTokens ?? 0) > 0
      ? [{ label: "Cache write", value: countText(receipt.usage?.cacheWriteTokens ?? 0) }]
      : []),
    {
      label: "Tokens out",
      value:
        receipt.usage?.outputTokens === undefined
          ? "unknown"
          : countText(receipt.usage.outputTokens),
    },
    ...((receipt.usage?.reasoningTokens ?? 0) > 0
      ? [{ label: "Reasoning", value: countText(receipt.usage?.reasoningTokens ?? 0) }]
      : []),
  ];
  const cache = receipt.cache;
  const cachePct = cache === undefined ? 0 : cachePercent(cache);
  const cacheRows: Array<{ label: string; value: string }> = [];
  if (cache !== undefined) {
    cacheRows.push({
      label: "Cached",
      value:
        cachePct === 0
          ? "0%"
          : `${cachePct}%, ${countText(cache.cachedTokens)}`,
    });
    if (cache.state === "ok") {
      cacheRows.push({
        label: "New",
        value: countText(cache.promptTokens - cache.cachedTokens),
      });
    } else {
      if (cache.state === "unexplained") {
        cacheRows.push({ label: "Cache missed", value: "cause unknown" });
      } else if (cache.causes.length === 1 && cache.causes[0] === "expired") {
        cacheRows.push({
          label: "Cache expired",
          value: isClaudeReceipt(receipt)
            ? "after 5 minutes"
            : receipt.provider === "openai"
              ? "after 30 minutes"
              : "probably",
        });
      } else {
        cacheRows.push({
          label: "Cache rebuilt",
          value: cache.causes.map(cacheCauseLabel).join(", "),
        });
      }
      if (cache.readAgainTokens > 0) {
        cacheRows.push({ label: "Read again", value: countText(cache.readAgainTokens) });
      }
      if (cache.extraCents !== undefined) {
        cacheRows.push({
          label: "Extra, estimated",
          value: `≈${formatCents(cache.extraCents)}`,
        });
      }
    }
  }

  const saved = receipt.saved;
  const savedRows: Array<{ label: string; meta: string; value: string }> = [];
  if (saved !== undefined) {
    if (saved.cache !== undefined) {
      const cacheSaved = saved.cache;
      const meta = cacheSaved.reused
        ? `${countText(cacheSaved.tokens)} tok reused`
        : `${countText(cacheSaved.tokens)} tok stored`;
      if (cacheSaved.cents !== undefined) {
        savedRows.push({
          label: "Prompt caching",
          meta,
          value: cacheSaved.reused
            ? `≈${formatCents(cacheSaved.cents)}`
            : `≈${formatCents(cacheSaved.cents)} now`,
        });
      } else {
        savedRows.push({ label: "Prompt caching", meta: "", value: meta });
      }
    }
    if (saved.cleaned !== undefined) {
      const meta = `${countText(saved.cleaned.tokensSaved)} tok left out`;
      if (saved.cleaned.cents !== undefined) {
        savedRows.push({
          label: "Cleaned tool results",
          meta,
          value: `≈${formatCents(saved.cleaned.cents)}`,
        });
      } else {
        savedRows.push({ label: "Cleaned tool results", meta: "", value: meta });
      }
    }
    if (saved.summary !== undefined) {
      savedRows.push({
        label: "Summary",
        meta: "left out",
        value: `${countText(saved.summary.tokensSaved)} tok`,
      });
    }
  }
  const savedHeading = saved?.setUpToSave === true ? "Set up to save" : "Saved with Grapple";
  const savedTotal =
    saved?.totalCents === undefined ? "" : `≈${formatCents(saved.totalCents)}`;
  const savedNote = saved?.totalCents !== undefined;

  return (
    <div ref={rootRef}>
      <div className="t-slip">
        <SlipEdge where="top" />
        <SlipEdge where="bottom" />
        <div className="t-slip-brand">
          <svg
            width={16}
            height={16}
            viewBox="0 0 16 16"
            shapeRendering="crispEdges"
            aria-hidden="true"
            focusable="false"
          >
            {MARK_16}
          </svg>
          <span>Grapple</span>
        </div>
        <div className="rd-slip-title">
          <span>{`Receipt #${replyNumber}`}</span>
          <span>{reply.time}</span>
        </div>
        <p className="t-slip-sub">
          <span>{started.date}</span>
          <span>{started.time}</span>
        </p>
        <hr className="t-rule" />
        <div className="t-line">
          <span className="k">Model</span>
          <span className="lead" />
          <span className="v t-model-line">
            {receipt.provider === "demo" ? (
              <PixelArt sprite="providerDemo" scale={1} />
            ) : maker ? (
              <MakerIcon icon={maker} />
            ) : null}
            {parts.map((part, index) => (
              <span className="t-id-part" key={`${part}-${index}`}>
                {part}
              </span>
            ))}
          </span>
        </div>
        {receipt.route ? (
          <div className="t-line" data-testid="receipt-route">
            <span className="k">Model chosen</span>
            <span className="lead" />
            <span className="v">{helperRouteText(receipt.route)}</span>
          </div>
        ) : null}
        {receipt.time ? (
          <div className="t-line" data-testid="receipt-time">
            <span className="k">Time</span>
            <span className="lead" />
            <span className="v">{receiptTimeLabel(receipt.time)}</span>
          </div>
        ) : null}
        {receipt.provider === "deepseek" ? (
          <div className="t-line" data-testid="receipt-thinking">
            <span className="k">Thinking</span>
            <span className="lead" />
            <span className="v">{deepSeekThinking}</span>
          </div>
        ) : null}
        {effort !== null ? (
          <div className="t-line" data-testid="receipt-effort">
            <span className="k">Effort</span>
            <span className="lead" />
            <span className="v">{effortLabel(effort)}</span>
          </div>
        ) : null}
        {threadName ? (
          <div className="t-line">
            <span className="k">Thread</span>
            <span className="lead" />
            <span className="v">{threadName}</span>
          </div>
        ) : null}
        {((receipt.images?.length ?? 0) > 0 || (receipt.files?.length ?? 0) > 0) ? (
          <div className="rd-rcpt-atts" data-testid="receipt-attachments">
            <p className="rd-rcpt-atts-title">Attachments</p>
            {(receipt.images ?? []).map((image, index) => {
              const tokens =
                receipt.provider === "anthropic" || receipt.provider === "demo"
                  ? estimateImageInputTokens(
                      receipt.provider,
                      [image],
                      receipt.answeredModel ?? receipt.model,
                    )
                  : null;
              const sent = image.sent ?? image;
              const fitName =
                image.fitTo ??
                (receipt.provider === "anthropic"
                  ? "Claude"
                  : receipt.provider === "openai"
                    ? "OpenAI"
                    : receipt.provider);
              const sentText =
                image.sent === undefined
                  ? "sent as image"
                  : `sent as a ${sent.width}px copy for ${fitName} (${sent.mediaType}, ${sent.bytes} B, ${sent.width}×${sent.height}, ${sent.sha256.slice(0, 12)})`;
              const kind = imageKind(image.mediaType);
              const ownName = image.name.length > 0 && image.name !== "Pasted image";
              const displayName = ownName
                ? image.name
                : `${kind} image, ${image.width}×${image.height}`;
              const sub = [
                ...(ownName ? [`${kind}, ${image.width}×${image.height}`] : []),
                sentText,
                tokens === null
                  ? "tokens est. unknown"
                  : `${countText(tokens)} tokens est.`,
                image.sha256.slice(0, 12),
              ];
              return (
                <div className="rd-rcpt-att" key={`att-img-${image.sha256}-${index}`}>
                  <div className="rd-rcpt-att-top">
                    <span className="rd-rcpt-att-name">
                      <OverflowText text={displayName} />
                    </span>
                    <span className="rd-rcpt-att-size">{exactBytes(image.bytes)}</span>
                  </div>
                  <p className="rd-rcpt-att-sub">{sub.join(" · ")}</p>
                </div>
              );
            })}
            {(receipt.files ?? []).map((file, index) => {
              const sub = [
                receiptFileKind(file),
                file.sentAs === "pdf" ? "sent as PDF" : "sent as text",
                file.tokens === undefined
                  ? "est. unknown"
                  : `${formatTokenEstimate(file.tokens)} est.`,
              ];
              return (
                <div className="rd-rcpt-att" key={`att-file-${file.sha256}-${index}`}>
                  <div className="rd-rcpt-att-top">
                    <span className="rd-rcpt-att-name">
                      <FileKindIcon name={file.name} />
                      <OverflowText text={file.name} />
                    </span>
                    <span className="rd-rcpt-att-size">{formatByteSize(file.bytes)}</span>
                  </div>
                  <p className="rd-rcpt-att-sub">{sub.join(" · ")}</p>
                </div>
              );
            })}
          </div>
        ) : null}
        {receipt.provider === "openrouter" && receipt.answeredModel && receipt.answeredModel !== receipt.model ? (
          <div className="t-line">
            <span className="k">Asked for</span>
            <span className="lead" />
            <span className="v">{receipt.model}</span>
          </div>
        ) : null}
        {receipt.via === "openrouter" ? (
          <div className="t-line">
            <span className="k">Via</span>
            <span className="lead" />
            <span className="v t-via">
              <MakerIcon icon="routes" />
              OpenRouter
            </span>
          </div>
        ) : isOllama ? (
          <div className="t-line">
            <span className="k">Via</span>
            <span className="lead" />
            <span className="v t-via">
              <MakerIcon icon={maker} />
              {ollamaVia}
            </span>
          </div>
        ) : null}
        {receipt.provider === "openrouter" ? (
          <div className="t-line">
            <span className="k">Served by</span>
            <span className="lead" />
            <span className="v">{receipt.servedBy ?? "Not reported"}</span>
          </div>
        ) : null}
        {outcome ? (
          <div className="t-line">
            <span className="k">Outcome</span>
            <span className="lead" />
            <span className="v">{outcome}</span>
          </div>
        ) : null}
        {duration ? (
          <div className="t-line">
            <span className="k">Took</span>
            <span className="lead" />
            <span className="v">{duration}</span>
          </div>
        ) : null}
        <hr className="t-rule" />
        {receipt.provider === "openrouter" || isOllama ? (
          <>
            {tokenRows.map((row) => (
              <div className="t-line" key={row.label}>
                <span className="k">{row.label}</span>
                <span className="lead" />
                <span className="v">{row.value}</span>
              </div>
            ))}
          </>
        ) : cost.kind === "known" ? (
          <div data-testid="cost-lines">
            {cost.lines.map((line) => (
              <div className="t-line" key={line.label}>
                <span className="k">
                  {line.label}
                  <small>
                    {cost.rateKind === "mixed"
                      ? `${countText(line.tokens)} tok`
                      : receipt.provider === "openai"
                        ? `${countText(line.tokens)} tok × $${line.ratePerMTokUsd.toFixed(2)}`
                        : `${countText(line.tokens)} tok × ${rateText(line.ratePerMTokUsd)}`}
                  </small>
                </span>
                <span className="lead" />
                <span className="v">{formatCents(line.cents)}</span>
              </div>
            ))}
          </div>
        ) : null}
        {cost.kind === "known" && cost.webSearch !== undefined ? (
          <div className="t-line" data-testid="web-search-cost">
            <span className="k">
              Web search
              <small>
                {cost.webSearch.perResultUsd !== undefined
                  ? `${cost.webSearch.count} × $${searchPriceText(cost.webSearch.unitUsd)} + $${searchPriceText(cost.webSearch.perResultUsd)} per result`
                  : `${cost.webSearch.count} × $${String(cost.webSearch.unitUsd)}`}
              </small>
            </span>
            <span className="lead" />
            <span className="v">
              {cost.webSearch.from === true
                ? `from ${formatCents(cost.webSearch.cents)}`
                : formatCents(cost.webSearch.cents)}
            </span>
          </div>
        ) : null}
        {ownSearches.map(({ callId, webSearch }, index) => {
          const info = OWN_SEARCH_ENGINES[webSearch.engine];
          const count = webSearch.results;
          return (
            <div
              key={`own-search-${callId}-${index}`}
              className="t-line--detail"
              data-testid="own-search-line"
            >
              <div className="t-line">
                <span className="k">
                  Web search
                  <small>
                    {`${webSearch.query} · ${count} ${count === 1 ? "result" : "results"}`}
                  </small>
                </span>
                <span className="lead" />
                <span className="v">{`on your ${info.planName} plan`}</span>
              </div>
              <details className="t-sent" data-testid={`own-search-request-${index}`}>
                <summary>Request</summary>
                <dl className="t-hdr">
                  <dt>{webSearch.request.method}</dt>
                  <dd>{webSearch.request.url}</dd>
                  {Object.entries(webSearch.request.headers).map(([name, value]) => (
                    <span key={name} style={{ display: "contents" }}>
                      <dt>{name}</dt>
                      <dd>{value}</dd>
                    </span>
                  ))}
                </dl>
                {webSearch.request.body.length > 0 ? (
                  <pre className="t-body">{webSearch.request.body}</pre>
                ) : null}
              </details>
            </div>
          );
        })}
        {fetches.map(({ callId, fetch }, index) => (
          <div
            className="t-line t-line--detail"
            key={`fetch-${callId}-${index}`}
            data-testid="receipt-fetch-line"
          >
            <span className="k">
              Read
              <small>
                {`${fetch.url} · ${tokenEstimateText(fetch.tokens)} · ${formatByteSize(fetch.bytes)}`}
              </small>
            </span>
            <span className="lead" />
            <span className="v">free</span>
          </div>
        ))}
        {saved?.cleaned !== undefined ? (
          <div className="t-line" data-testid="receipt-tool-results">
            <span className="k">Tool results</span>
            <span className="lead" />
            <span className="v">
              {`${countText(saved.cleaned.originalTokens)}, cleaned to ${countText(
                saved.cleaned.sentTokens,
              )}`}
            </span>
          </div>
        ) : null}
        {cacheRows.map((row) => (
          <div className="t-line" data-testid="receipt-cache-row" key={row.label}>
            <span className="k">{row.label}</span>
            <span className="lead" />
            <span className="v">{row.value}</span>
          </div>
        ))}
        {research !== undefined && research !== null ? (
          <>
            {research.plan !== undefined ? (
              <div className="t-line" data-testid="receipt-research-plan">
                <span className="k">
                  <button
                    type="button"
                    className="t-num"
                    title="Open the plan request"
                    onClick={() => onOpenResearchReceipt?.(research.plan!)}
                  >
                    Plan
                  </button>
                </span>
                <span className="lead" />
                <span className="v">
                  {summaryCostText(receiptCostSummary(research.plan), false)}
                </span>
              </div>
            ) : null}
            {research.helpers.map((line, index) => {
              const netText = summaryCostText(receiptCostSummary(line.receipt), true);
              return (
                <div
                  key={`${line.threadId}:${line.receiptId}`}
                  className="t-line"
                  data-testid="receipt-research-helper"
                >
                  <span className="k">
                    <button
                      type="button"
                      className="t-num"
                      title="Open this helper's receipt"
                      onClick={() => onOpenHelperReceipt?.(line)}
                    >
                      {`Helper ${index + 1}`}
                    </button>
                    <small>
                      {modelDisplayLabel(line.model.provider, line.model.id, catalog)}
                    </small>
                  </span>
                  <span className="lead" />
                  <span className="v">{netText}</span>
                </div>
              );
            })}
            {earlierReceipts.length > 0 ? (
              <div className="t-line" data-testid="receipt-research-earlier">
                <span className="k">Earlier tries</span>
                <span className="lead" />
                <span className="v">
                  {summaryCostText(
                    (() => {
                      let knownCents = 0;
                      let unknown = false;
                      let allFree = true;
                      let webSearchCount = 0;
                      let webSearchCents = 0;
                      for (const item of earlierReceipts) {
                        const summary = receiptCostSummary(item);
                        knownCents += summary.knownCents;
                        if (summary.unknown) unknown = true;
                        if (!summary.allFree) allFree = false;
                        webSearchCount += summary.webSearchCount;
                        webSearchCents += summary.webSearchCents;
                      }
                      return { knownCents, unknown, allFree, webSearchCount, webSearchCents };
                    })(),
                    true,
                  )}
                </span>
              </div>
            ) : null}
            <div className="t-line" data-testid="receipt-research-searches">
              <span className="k">Web searches</span>
              <span className="lead" />
              <span className="v">
                {research.searches.own
                  ? String(research.searches.count)
                  : `${research.searches.count}, ${formatCents(research.searches.cents)}`}
              </span>
            </div>
            {research.report !== undefined ? (
              <div className="t-line" data-testid="receipt-research-report">
                <span className="k">Report</span>
                <span className="lead" />
                <span className="v">
                  {summaryCostText(receiptCostSummary(research.report), false)}
                </span>
              </div>
            ) : null}
          </>
        ) : null}
        {helpers.length > 0 && (research === undefined || research === null) ? (
          <>
            <div className="t-line" data-testid="receipt-helpers">
              <span className="k">
                Helpers
                <small>{helpers.length}</small>
              </span>
              <span className="lead" />
              <span className="v">{helperTotalText}</span>
            </div>
            {helpers.map((line, index) => {
              const modelText = modelDisplayLabel(
                line.model.provider,
                line.model.id,
                catalog,
              );
              const stepsText = `${line.steps} ${line.steps === 1 ? "step" : "steps"}`;
              return (
                <div
                  key={`${line.threadId}:${line.receiptId}`}
                  className="t-line"
                  data-testid="receipt-helper"
                >
                  <span className="k">
                    <button
                      type="button"
                      className="t-num"
                      title="Open this helper's receipt"
                      onClick={() => onOpenHelperReceipt?.(line)}
                    >
                      {`Helper ${index + 1}`}
                    </button>
                    <small>{`${modelText} · ${stepsText}`}</small>
                  </span>
                  <span className="lead" />
                  <span className="v">{formatReceiptCost(line.receipt)}</span>
                </div>
              );
            })}
          </>
        ) : null}
        {naming !== null ? (
          <div className="t-line" data-testid="receipt-naming">
            <span className="k">
              <button
                type="button"
                className="t-num"
                title="Open the chat name request"
                onClick={() => onOpenNamingReceipt?.(naming.receipt)}
              >
                Chat name
              </button>
              <small>
                {modelDisplayLabel(naming.receipt.provider, naming.receipt.model, catalog)}
              </small>
            </span>
            <span className="lead" />
            <span className="v">
              {formatReceiptCost(naming.receipt)}
              {naming.canRestore && naming.namedFrom !== undefined ? (
                <>
                  {" "}
                  <button
                    type="button"
                    className="rd-receipt-link"
                    onClick={() => onUseOldName?.()}
                  >
                    Use the old name
                  </button>
                </>
              ) : null}
            </span>
          </div>
        ) : null}
        {summary !== null && summary.receipts.length > 0 ? (
          <div className="t-line" data-testid="receipt-summary">
            <span className="k">
              <button
                type="button"
                className="t-num"
                title="Open the summary request"
                onClick={() => onOpenSummaryReceipt?.(summary.receipts[0]!)}
              >
                Summary
              </button>
            </span>
            <span className="lead" />
            <span className="v">
              {summaryUnknown ? "?" : formatCents(summaryKnownCents)}
            </span>
          </div>
        ) : null}
        <hr className="t-rule" />
        <div className="t-total">
          <span className="k">
            {research !== undefined && research !== null && research.running === true
              ? "So far"
              : "Total"}
          </span>
          <span className="v" data-testid="cost-amount">
            {totalText}
          </span>
        </div>
        {isOllama ? (
          cost.kind === "free" ? (
            <p className="t-slip-sub">Ran on this Mac</p>
          ) : cost.kind === "known" ? (
            receipt.estimate?.offPeak ? (
              <p className="t-slip-sub">
                Estimated at the off-peak rate,
                <br />
                from Ollama's prices of{" "}
                {priceDateText(receipt.estimate?.priceDate ?? cost.priceFileDate)}
              </p>
            ) : (
              <p className="t-slip-sub">
                Estimated from Ollama's prices
                <br />
                of {priceDateText(receipt.estimate?.priceDate ?? cost.priceFileDate)}
              </p>
            )
          ) : cost.reason === "Ollama hasn't listed a price for this model yet." ? (
            <p className="t-slip-sub">
              Ollama hasn't listed a price
              <br />
              for this model yet
            </p>
          ) : (
            <p className="t-slip-sub">{cost.reason}</p>
          )
        ) : cost.kind === "unknown" ? (
          <p className="t-slip-sub">{cost.reason}</p>
        ) : null}
        {receipt.provider === "openrouter" ? (
          <p className="t-slip-sub">Charged by OpenRouter</p>
        ) : null}
        {saved !== undefined && savedRows.length > 0 ? (
          <>
            <div className="rd-saved" data-testid="receipt-saved">
              <div className="t-total">
                <span className="k">{savedHeading}</span>
                <span className="v">{savedTotal}</span>
              </div>
              {savedRows.map((row) => (
                <div className="t-line" key={row.label}>
                  <span className="k">
                    {row.label}
                    {row.meta.length > 0 ? <small>{row.meta}</small> : null}
                  </span>
                  <span className="lead" />
                  <span className="v">{row.value}</span>
                </div>
              ))}
            </div>
            {savedNote ? (
              <p className="t-slip-sub">Estimated from list prices</p>
            ) : null}
          </>
        ) : null}
        <div className="rd-stamps">
          {cacheRead !== undefined && cacheRead > 0 ? (
            <span className={pressing ? "rd-stamp is-pressing" : "rd-stamp"}>
              <PixelArt sprite="stampCacheHit" scale={1} />
              cache hit
            </span>
          ) : null}
          {receipt.memory ? (
            <span className={pressing ? "rd-stamp rd-stamp--info is-pressing" : "rd-stamp rd-stamp--info"}>
              <PixelArt sprite="stampMemoryUsed" scale={1} />
              memory used
            </span>
          ) : null}
          <span className={pressing ? "rd-stamp is-pressing" : "rd-stamp"}>
            <PixelArt sprite="stampKeyRedacted" scale={1} />
            key guard on
          </span>
        </div>
        {receipt.memory ? (
          <div className="t-line" data-testid="receipt-memory">
            <span className="k">Memory</span>
            <span className="lead" />
            <span className="v">
              {`${factCountText(receipt.memory.facts)}, ≈${countText(estimateTokens(receipt.memory.text))} tok`}
            </span>
          </div>
        ) : null}
        {receipt.skills ? (
          <div className="t-line" data-testid="receipt-skills">
            <span className="k">Skills</span>
            <span className="lead" />
            <span className="v">
              {`${receipt.skills.listed} listed${
                receipt.skills.cloud > 0 ? `, ${receipt.skills.cloud} still in iCloud` : ""
              }, ≈${countText(estimateTokens(receipt.skills.text))} tok`}
            </span>
          </div>
        ) : null}
        {receipt.mcp ? (
          <div className="t-line" data-testid="receipt-mcp">
            <span className="k">MCP tools</span>
            <span className="lead" />
            <span className="v">
              {`${receipt.mcp.count} from ${receipt.mcp.servers} ${
                receipt.mcp.servers === 1 ? "server" : "servers"
              }, ≈${countText(receipt.mcp.tokens)} tok`}
            </span>
          </div>
        ) : null}
        {receipt.aboutTooLong ? (
          <div className="t-line" data-testid="receipt-about-too-long">
            <span className="k">Folder instructions</span>
            <span className="lead" />
            <span className="v">
              {`not sent, too long (≈${countText(receipt.aboutTooLong.tokens)} tok, limit ${countText(4000)})`}
            </span>
          </div>
        ) : null}
        {prefixReasons.length > 0 && receipt.cache === undefined ? (
          <div className="t-line" data-testid="receipt-prefix">
            <span className="k">Prefix</span>
            <span className="lead" />
            <span className="v">{prefixReasons.join(", ")}</span>
          </div>
        ) : null}
        {receipt.provider === "demo" ? (
          <p className="t-slip-sub">
            <PixelArt sprite="stampDemoFree" scale={1} />
            Built on this computer
          </p>
        ) : null}
        {requestId ? (
          <>
            <hr className="t-rule" />
            <div className="t-line">
              <span className="k">Request</span>
              <span className="lead" />
              <button
                type="button"
                className="t-num"
                title={`Copy ${requestId}`}
                data-testid="receipt-request-id"
                onClick={() => void copyText(requestId)}
              >
                {shortId(requestId)}
              </button>
            </div>
          </>
        ) : null}
        {cost.kind === "known" && receipt.provider === "deepseek" ? (
          <>
            <p className="t-slip-foot">
              {`List prices as of ${cost.priceFileDate}, ${deepSeekPeak ? "peak" : "off-peak"} rate`}
            </p>
            {deepSeekPeak ? (
              <p className="t-slip-sub">
                Off-peak on Chinese public holidays, which Grapple can't see.
              </p>
            ) : null}
          </>
        ) : cost.kind === "known" && receipt.provider === "openai" ? (
          <>
            <p className="t-slip-foot">
              {cost.rateKind === "mixed"
                ? `List prices as of ${cost.priceFileDate}, long prompt rate for some calls`
                : cost.rateKind === "long"
                  ? `List prices as of ${cost.priceFileDate}, long prompt rate`
                  : `List prices as of ${cost.priceFileDate}.`}
            </p>
            {cost.rateKind !== undefined ? (
              <p className="t-slip-sub">
                {`OpenAI charges more for the whole call when a prompt passes ${new Intl.NumberFormat("en-US").format(OPENAI_LONG_PROMPT_TOKENS)} tokens.`}
              </p>
            ) : null}
          </>
        ) : cost.kind === "known" && receipt.provider !== "openrouter" ? (
          <p className="t-slip-foot">List prices as of {cost.priceFileDate}.</p>
        ) : null}
      </div>

      {receipt.calls !== undefined && receipt.calls.length > 1 ? (
        <details className="t-sent rd-calls" data-testid="receipt-calls" ref={callsRef}>
          <summary>Calls</summary>
          {receipt.calls.map((call, index) => (
            <details className="t-sent rd-call" key={`${call.startedAt}-${index}`}>
              <summary className="rd-call-row">
                <span className="t-num">{`#${index + 1}`}</span>
                <span className="rd-call-tokens">{callTokens(call.usage)}</span>
                <span className="rd-call-cost">{callCostText(call.cost)}</span>
              </summary>
              <dl className="t-hdr" data-testid={`call-headers-${index}`}>
                <dt>POST</dt>
                <dd>{call.request.url.replace(/^https?:\/\//, "")}</dd>
                {Object.entries(call.request.headers).map(([name, value]) => (
                  <span key={name} style={{ display: "contents" }}>
                    <dt>{name}</dt>
                    <dd>{value}</dd>
                  </span>
                ))}
              </dl>
              <pre className="t-body" data-testid={`call-request-body-${index}`}>
                {call.request.body}
              </pre>
              <div className="t-line">
                <span className="k">Status</span>
                <span className="lead" />
                <span className="v">
                  {call.response.status === undefined ? "none" : call.response.status}
                </span>
              </div>
              <div className="t-line">
                <span className="k">Outcome</span>
                <span className="lead" />
                <span className="v">{outcomeLabel(call.response)}</span>
              </div>
              <UsageLine label="Input" value={call.usage?.inputTokens} testId={`call-usage-input-${index}`} />
              <UsageLine
                label="Output"
                value={call.usage?.outputTokens}
                testId={`call-usage-output-${index}`}
              />
              {(call.usage?.webSearchRequests ?? 0) > 0 ? (
                <UsageLine
                  label="Web search"
                  value={call.usage?.webSearchRequests}
                  testId={`call-web-search-${index}`}
                />
              ) : null}
              <CopyButton
                getText={() =>
                  exactRequestBody({
                    request: call.request,
                    images: receipt.images,
                    files: receipt.files,
                  })
                }
                label="Copy request"
                testId={`copy-call-${index}`}
              />
            </details>
          ))}
        </details>
      ) : null}

      <div className="rd-ledger">
        <div className="rd-ledger-row">
          <span>chat total</span>
          <span className="rd-ledger-v" title={chatCentsTitle ?? undefined}>
            {costCellText(chatCents)}
          </span>
        </div>
        <div className="rd-ledger-row">
          <span>today</span>
          <span className="rd-ledger-v" title={todayCentsTitle ?? undefined}>
            {costCellText(todayCents)}
          </span>
        </div>
        <div className="rd-ledger-row">
          <span>sent payload</span>
          <button
            type="button"
            className="rd-ledger-open"
            onClick={() => {
              const details = sentRef.current;
              if (!details) return;
              details.open = true;
              details.querySelector("summary")?.focus();
            }}
          >
            open
          </button>
        </div>
      </div>

      {receipt.steps !== undefined && receipt.steps.length > 0 ? (
        <Trajectory receipt={receipt} steps={receipt.steps} onOpenCall={openCall} />
      ) : null}

      {receipt.memory ? (
        <details className="t-sent" open data-testid="memory-sent">
          <summary>Memory sent</summary>
          <pre className="t-body">{receipt.memory.text}</pre>
        </details>
      ) : null}

      {receipt.skills ? (
        <details className="t-sent" open data-testid="skills-sent">
          <summary>Skills sent</summary>
          <pre className="t-body">{receipt.skills.text}</pre>
        </details>
      ) : null}

      {receipt.mcp ? (
        <details className="t-sent" open data-testid="mcp-sent">
          <summary>MCP tools sent</summary>
          <pre className="t-body">
            {receipt.mcp.sent
              .map(
                (server) =>
                  `${server.host === undefined ? server.name : `${server.name} (${server.host})`}: ${server.tools.join(", ")}`,
              )
              .join("\n")}
          </pre>
        </details>
      ) : null}
      {receipt.about ? (
        <details className="t-sent" open data-testid="about-sent">
          <summary>Folder instructions sent</summary>
          <p className="t-sec">
            {`${receipt.about.path} · ≈${countText(estimateTokens(receipt.about.text))} tok`}
          </p>
          <pre className="t-body">{receipt.about.text}</pre>
        </details>
      ) : null}

      <details className="t-sent" open ref={sentRef}>
        <summary>What was sent</summary>
        {receipt.request.url === "" ? (
          <p className="t-sec">Nothing was sent.</p>
        ) : (
          <>
            <dl className="t-hdr" data-testid="request-headers">
              <dt>POST</dt>
              <dd>{sent}</dd>
              {Object.entries(receipt.request.headers).map(([name, value]) => (
                <span key={name} style={{ display: "contents" }}>
                  <dt>{name}</dt>
                  <dd>{value}</dd>
                </span>
              ))}
            </dl>
            {receipt.provider === "demo" ? null : (
              <p className="t-sec">
                The HTTP library also adds host, content-length and accept: */*.
              </p>
            )}
            <div className="composer-row">
              <button
                type="button"
                className="t-btn t-btn--quiet"
                aria-pressed={view === "raw"}
                onClick={() => setView("raw")}
              >
                Raw
              </button>
              <button
                type="button"
                className="t-btn t-btn--quiet"
                aria-pressed={view === "formatted"}
                disabled={formatted === null}
                onClick={() => setView("formatted")}
              >
                Formatted
              </button>
            </div>
            <pre className="t-body" data-testid="request-body">
              {view === "formatted" && formatted !== null ? formatted : receipt.request.body}
            </pre>
            {view === "formatted" && formatted !== null ? (
              <p className="t-sec">
                Formatted for reading. These are not the bytes that were sent.
              </p>
            ) : null}
            {receipt.provider === "demo" ? null : (
              <p className="t-sec">{outcomeText(receipt)}</p>
            )}
            <CopyButton
              getText={() => exactRequestBody(receipt)}
              label="Copy request"
              testId="copy-body"
            />
          </>
        )}
      </details>

      <details className="t-sent">
        <summary>What came back</summary>
        <div className="t-line">
          <span className="k">Status</span>
          <span className="lead" />
          <span className="v">
            {receipt.response.status === undefined ? "none" : receipt.response.status}
          </span>
        </div>
        <div className="t-line">
          <span className="k">Outcome</span>
          <span className="lead" />
          <span className="v" data-testid="receipt-outcome">
            {outcomeText(receipt)}
          </span>
        </div>
        {receipt.response.stopReason ? (
          <div className="t-line">
            <span className="k">Provider's code</span>
            <span className="lead" />
            <span className="v" data-testid="response-stop-reason">
              {receipt.response.stopReason}
            </span>
          </div>
        ) : null}
        {error ? (
          <div className="t-line">
            <span className="k">Provider's code</span>
            <span className="lead" />
            <span className="v" data-testid="response-error-kind">
              {error.kind}
            </span>
          </div>
        ) : null}
        {error ? (
          <p className={error.kind === "cancelled" ? "t-sec" : "error-text"}>
            {describeErrorFor(receipt, error.kind, error.message)}
          </p>
        ) : null}
        {receipt.reasoning ? (
          <>
            <div className="t-line">
              <span className="k">Reasoning</span>
              <span className="lead" />
            </div>
            <pre className="t-body" data-testid="response-reasoning">
              {receipt.reasoning}
            </pre>
          </>
        ) : null}
        <hr className="t-rule" />
        <UsageLine
          label="Input"
          value={
            receipt.provider === "openai" && receipt.usage?.inputTokens !== undefined
              ? Math.max(
                  0,
                  receipt.usage.inputTokens -
                    (receipt.usage.cacheReadTokens ?? 0) -
                    (receipt.usage.cacheWriteTokens ?? 0),
                )
              : receipt.usage?.inputTokens
          }
          testId="usage-input"
        />
        <UsageLine
          label="Cache read"
          value={receipt.usage?.cacheReadTokens}
          testId="usage-cache-read"
        />
        {receipt.provider === "deepseek" ? (
          <UsageLine
            label="Cache miss"
            value={receipt.usage?.cacheMissTokens}
            testId="usage-cache-miss"
          />
        ) : null}
        <UsageLine
          label="Cache write"
          value={receipt.usage?.cacheWriteTokens}
          testId="usage-cache-write"
        />
        <UsageLine label="Output" value={receipt.usage?.outputTokens} testId="usage-output" />
        {receipt.response.raw !== undefined ? (
          <>
            <pre className="t-body" data-testid="response-raw">
              {receipt.response.raw}
            </pre>
            {receipt.response.rawTruncated === true ? (
              <p className="t-sec">Cut at 2 MB</p>
            ) : null}
          </>
        ) : null}
      </details>

      <CopyButton text={json} label="Copy receipt as JSON" testId="copy-receipt" />
    </div>
  );
}
