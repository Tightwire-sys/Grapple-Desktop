import { useEffect, useRef, useState } from "react";
import { CACHE_TTL_MINUTES, OPENAI_CACHE_TTL_MINUTES } from "../core/config";
import { formatCents } from "../core/cost";
import { chatSizeTokensForReceipt } from "../core/model-limits";
import type { CacheCause, Receipt, ReceiptCache } from "../core/types";
import { CacheIcon, CacheRing } from "./icons/CacheIcons";
import type { CacheIconName } from "./icons/CacheIcons";

const CAUSE_LABELS: Record<CacheCause, string> = {
  summary: "summary",
  model: "model",
  mcp: "MCP tools",
  tools: "tools",
  memory: "memory",
  about: "folder instructions",
  skills: "skills",
  system: "Grapple's instructions",
  effort: "effort",
  thinking: "the model's thinking",
  history: "an earlier message",
  route: "provider",
  expired: "time",
};

export function cacheCauseLabel(cause: CacheCause): string {
  return CAUSE_LABELS[cause];
}

const CAUSE_COPY: Record<
  Exclude<CacheCause, "expired">,
  { heading: string; text: string; icon: CacheIconName }
> = {
  summary: {
    heading: "Earlier messages summarized",
    text: "The chat now starts with a summary, so the model read it from the beginning.",
    icon: "doc",
  },
  model: {
    heading: "Model switched",
    text: "Each model keeps its own cache, so this one read the whole chat for the first time.",
    icon: "model",
  },
  mcp: {
    heading: "MCP tools changed",
    text: "The tools come first in every prompt, so the model read the whole chat again.",
    icon: "tools",
  },
  tools: {
    heading: "Tools changed",
    text: "The tools come first in every prompt, so the model read the whole chat again.",
    icon: "tools",
  },
  memory: {
    heading: "Memory changed",
    text: "It comes before the chat, so the model read the whole chat again.",
    icon: "memory",
  },
  about: {
    heading: "Folder instructions changed",
    text: "They come before the chat, so the model read the whole chat again.",
    icon: "doc",
  },
  skills: {
    heading: "Skills changed",
    text: "They come before the chat, so the model read the whole chat again.",
    icon: "skill",
  },
  system: {
    heading: "Grapple's instructions changed",
    text: "They come before the chat, so the model read the whole chat again.",
    icon: "doc",
  },
  effort: {
    heading: "Effort changed",
    text: "Changing the effort starts a new cache.",
    icon: "effort",
  },
  thinking: {
    heading: "The model's thinking was left out",
    text: "Grapple doesn't keep a model's private thinking after a reply, so that reply's tool steps were read again.",
    icon: "edit",
  },
  history: {
    heading: "An earlier message changed",
    text: "The model reused everything before that message and read the rest again.",
    icon: "edit",
  },
  route: {
    heading: "Another provider answered",
    text: "OpenRouter used a different provider, which didn't have this chat ready.",
    icon: "route",
  },
};

export function cachePercent(cache: ReceiptCache): number {
  if (cache.promptTokens <= 0) return 0;
  const pct = Math.floor((cache.cachedTokens / cache.promptTokens) * 100);
  return Math.max(0, Math.min(100, pct));
}

function minutesText(minutes: number): string {
  return `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
}

function expiredBetweenCalls(receipt: Receipt): boolean {
  const calls = receipt.calls;
  if (calls === undefined || calls.length < 2) return false;
  const ttlMinutes =
    receipt.provider === "openai" ? OPENAI_CACHE_TTL_MINUTES : CACHE_TTL_MINUTES;
  for (let index = 0; index + 1 < calls.length; index += 1) {
    const before = Date.parse(calls[index]!.startedAt);
    const after = Date.parse(calls[index + 1]!.startedAt);
    if (
      Number.isFinite(before) &&
      Number.isFinite(after) &&
      after - before > ttlMinutes * 60_000
    ) {
      return true;
    }
  }
  return false;
}

export function isClaudeReceipt(receipt: Pick<Receipt, "provider" | "model">): boolean {
  return (
    receipt.provider === "anthropic" ||
    (receipt.provider === "openrouter" && receipt.model.startsWith("anthropic/"))
  );
}

function causeCopy(
  cause: CacheCause,
  receipt: Receipt,
  gapMinutes: number | undefined,
): { heading: string; text: string; icon: CacheIconName } {
  if (cause === "expired") {
    const claude = isClaudeReceipt(receipt);
    const openai = receipt.provider === "openai";
    const first = claude
      ? "Claude keeps a chat ready for 5 minutes."
      : openai
        ? "OpenAI keeps a chat ready for 30 minutes."
        : "This provider doesn't promise how long it keeps a chat ready.";
    const gap = gapMinutes === undefined ? 0 : gapMinutes;
    const second = expiredBetweenCalls(receipt)
      ? `${minutesText(gap)} passed between two calls in this reply.`
      : `Your last message was ${minutesText(gap)} ago.`;
    return {
      heading: claude || openai ? "The cache expired" : "The cache probably expired",
      text: `${first} ${second}`,
      icon: "time",
    };
  }
  return CAUSE_COPY[cause];
}

function countText(tokens: number): string {
  return new Intl.NumberFormat("en-US").format(tokens);
}

function rowIcon(label: string): CacheIconName {
  if (label === "Cached") return "kept";
  if (label === "New") return "fresh";
  if (label === "Read again") return "again";
  if (label === "Chat size") return "doc";
  return "cost";
}

export default function CacheReadout({
  receipt,
  resetKey,
  onShowReceipt,
  contextWindow,
}: {
  receipt: Receipt;
  resetKey?: string;
  onShowReceipt: () => void;
  contextWindow?: number | null;
}) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const cache = receipt.cache;

  useEffect(() => {
    setOpen(false);
  }, [resetKey]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target instanceof Node ? event.target : null;
      if (target === null) return;
      if (buttonRef.current?.contains(target) === true) return;
      if (cardRef.current?.contains(target) === true) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  if (cache === undefined) return null;

  const pct = cachePercent(cache);
  const hasCached = pct > 0;
  const cost =
    cache.extraCents === undefined ? undefined : `≈${formatCents(cache.extraCents)}`;
  const tone =
    cache.state === "ok" ? undefined : cache.state === "explained" ? "warn" : "miss";
  const firstCause = cache.causes[0];
  const primary =
    cache.state === "ok"
      ? null
      : cache.state === "unexplained"
        ? {
            heading: "The provider missed its cache",
            text: "Nothing earlier in the prompt changed, and the cache should still have been there.",
            icon: "miss" as CacheIconName,
          }
        : firstCause === undefined
          ? null
          : causeCopy(firstCause, receipt, cache.gapMinutes);

  const showRing = cache.state === "ok" || hasCached;
  const summaryFirst =
    cache.state === "explained" && cache.causes[0] === "summary";
  const words =
    summaryFirst
      ? "Chat summarized"
      : cache.state === "ok"
        ? `${pct}% cached`
        : cache.state === "unexplained"
          ? hasCached
            ? `${pct}% cached`
            : "Cache missed"
          : hasCached
            ? `${pct}% cached`
            : (primary?.heading ?? "Cache missed");
  const buttonIcon: CacheIconName = primary?.icon ?? "miss";
  const causeLabel =
    cache.state === "explained"
      ? cache.causes
          .map((cause) => causeCopy(cause, receipt, cache.gapMinutes).heading)
          .join(", ")
      : cache.state === "unexplained"
        ? "Provider missed its cache"
        : "";
  const ariaLabel = `${words}${cost === undefined ? "" : `, extra cost estimated ${cost}`}${causeLabel.length > 0 ? `, ${causeLabel}` : ""}`;

  const rows: Array<[string, string]> = [];
  if (cache.state === "ok") {
    if (cache.cachedTokens > 0) {
      rows.push(["Cached", `${countText(cache.cachedTokens)} tok`]);
    }
    rows.push(["New", `${countText(cache.promptTokens - cache.cachedTokens)} tok`]);
  } else {
    if (cache.cachedTokens > 0) {
      rows.push(["Cached", `${countText(cache.cachedTokens)} tok`]);
    }
    if (cache.readAgainTokens > 0) {
      rows.push(["Read again", `${countText(cache.readAgainTokens)} tok`]);
    }
    if (cost !== undefined) rows.push(["Extra cost, estimated", cost]);
  }
  const chatSize = chatSizeTokensForReceipt(receipt);
  if (
    contextWindow !== undefined &&
    contextWindow !== null &&
    chatSize !== null &&
    contextWindow > 0
  ) {
    const share = Math.floor((chatSize / contextWindow) * 100);
    rows.push([
      "Chat size",
      share < 1
        ? "under 1%"
        : `${share}% of ${countText(contextWindow)} tok`,
    ]);
  }

  const cardHeading =
    cache.state === "ok"
      ? `${pct}% of this prompt was cached`
      : (primary?.heading ?? "The provider missed its cache");
  const cardText =
    cache.state === "ok"
      ? "The model reused what it read last time."
      : (primary?.text ?? "");
  const alsoChanged =
    cache.state === "explained" && cache.causes.length > 1
      ? cache.causes.slice(1).map(cacheCauseLabel).join(", ")
      : null;

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="rd-cache"
        aria-expanded={open}
        aria-label={ariaLabel}
        data-tone={tone}
        onClick={() => setOpen((value) => !value)}
      >
        {showRing ? <CacheRing rate={pct} size={15} /> : <CacheIcon name={buttonIcon} />}
        {words}
        {cost === undefined || summaryFirst ? null : (
          <span className="rd-cache-cost">{cost}</span>
        )}
      </button>
      {open ? (
        <div ref={cardRef} className="rd-cache-card" data-tone={tone}>
          <div className="rd-cache-top">
            <div className="rd-cache-dial">
              <CacheRing rate={pct} size={44} />
              <span>{`${pct}%`}</span>
            </div>
            <div>
              <b>{cardHeading}</b>
              <p>{cardText}</p>
              {alsoChanged === null ? null : <p>{`Also changed: ${alsoChanged}.`}</p>}
            </div>
          </div>
          <dl>
            {rows.map(([label, value]) => (
              <span key={label} style={{ display: "contents" }}>
                <dt>
                  <CacheIcon name={rowIcon(label)} />
                  {label}
                </dt>
                <dd>{value}</dd>
              </span>
            ))}
          </dl>
          {cost === undefined ? null : (
            <p>Compared with a cache hit. The receipt has what you were charged.</p>
          )}
          <button
            type="button"
            className="rd-live-btn"
            onClick={() => {
              setOpen(false);
              onShowReceipt();
            }}
          >
            Show receipt
          </button>
        </div>
      ) : null}
    </>
  );
}
