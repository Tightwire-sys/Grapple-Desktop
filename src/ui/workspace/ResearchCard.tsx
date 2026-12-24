import { useState } from "react";
import {
  RESEARCH_LIMITS_CENTS,
  RESEARCH_MAX_PAGES,
  RESEARCH_MAX_PAGES_NO_PRICE,
  RESEARCH_MAX_QUESTIONS,
} from "../../core/config";
import { formatCents } from "../../core/cost";
import type { ResearchModelPricing } from "../../core/research/spend";
import type { ResearchInfo, ResearchPart } from "../../core/types";
import Popover from "../primitives/Popover";
import type { ResearchLiveState } from "./chat-actions";

function compactCents(cents: number): string {
  return formatCents(cents).replace(/\.00¢$/, "¢");
}

function dollars(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

export interface ResearchCardProps {
  info: ResearchInfo;
  modelName: string;
  pricing: ResearchModelPricing;
  pagesRead: number;
  spentCents: number;
  spentAtLeast: boolean;
  busy?: boolean;
  reportOverLimit?: boolean;
  live?: ResearchLiveState | null;
  errorText?: string | null;
  onStart: () => void;
  onCancel: () => void;
  onChangeQuestion: (partId: string, text: string) => void;
  onRemovePart: (partId: string) => void;
  onAddPart: () => void;
  onSetLimit: (cents: number) => void;
  onWriteNow: () => void;
  onStop: () => void;
  onContinue: () => void;
  onRetry: () => void;
  onSaveDocument: () => void;
  onOpenHelper: (threadId: string) => void;
  onOpenSettings: () => void;
  onChooseModel: () => void;
}

function partStatusText(
  part: ResearchPart,
  live: ResearchLiveState | null | undefined,
): string {
  if (part.state === "done") return `${part.pages} pages`;
  if (part.state === "running") {
    return live?.partsText[part.id] ?? (part.pages > 0 ? `reading page ${part.pages}` : "searching");
  }
  if (part.state === "error") return "error";
  if (part.state === "unfinished") return "not finished";
  return "waiting";
}

function PartRows(props: {
  info: ResearchInfo;
  live?: ResearchLiveState | null;
  onOpenHelper: (threadId: string) => void;
  onlyUnfinished?: boolean;
  onlyWithThread?: boolean;
}) {
  const parts = props.onlyUnfinished
    ? props.info.parts.filter((part) => part.state !== "done")
    : props.onlyWithThread
      ? props.info.parts.filter((part) => part.threadId !== undefined)
      : props.info.parts;
  return (
    <>
      {parts.map((part) => (
        <button
          key={part.id}
          type="button"
          className="rd-rs-part"
          data-state={
            part.state === "waiting"
              ? "wait"
              : part.state === "unfinished"
                ? "error"
                : part.state
          }
          disabled={part.threadId === undefined}
          onClick={() => {
            if (part.threadId !== undefined) props.onOpenHelper(part.threadId);
          }}
        >
          <i className="rd-rs-dot" />
          <span>{part.question}</span>
          <span>
            {props.onlyUnfinished
              ? "not finished"
              : partStatusText(part, props.live)}
          </span>
        </button>
      ))}
    </>
  );
}

function LimitPicker(props: {
  limitCents: number | null;
  onSetLimit: (cents: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const current = props.limitCents ?? 100;
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      trigger={
        <button type="button" className="rd-btn2" aria-haspopup="menu" aria-expanded={open}>
          {`${dollars(current)} ▾`}
        </button>
      }
      className="rd-effort-menu t-popover"
      ariaLabel="Spending limit"
      side="top"
      align="start"
      sideOffset={8}
    >
      <div role="menu" aria-label="Spending limit">
        {RESEARCH_LIMITS_CENTS.map((cents) => (
          <button
            key={cents}
            type="button"
            role="menuitemradio"
            aria-checked={current === cents}
            onClick={() => {
              props.onSetLimit(cents);
              setOpen(false);
            }}
          >
            <span className="tick">{current === cents ? "✓" : ""}</span>
            {dollars(cents)}
          </button>
        ))}
      </div>
    </Popover>
  );
}

export function ResearchCard(props: ResearchCardProps) {
  const { info, pricing } = props;
  if (info.state === "cancelled") {
    return <p className="t-sec">Research canceled.</p>;
  }
  if (info.state === "failed") {
    if (info.needsSearch === true) {
      return (
        <div className="rd-rs" data-testid="research-needs-search">
          <h4>Research needs web search</h4>
          <p>
            {`${props.modelName} can't search the web by itself. Add a search key, or pick a Claude or OpenRouter model.`}
          </p>
          <div className="rd-rs-foot">
            <button type="button" className="rd-btn2 rd-btn2--primary" onClick={props.onOpenSettings}>
              Add a search key
            </button>
            <button type="button" className="rd-btn2" onClick={props.onChooseModel}>
              Choose a model
            </button>
          </div>
        </div>
      );
    }
    const fallbackError =
      info.parts.length > 0
        ? "No question could be answered, so there's no report."
        : "The research couldn't finish.";
    return (
      <div className="rd-rs" data-testid="research-failed">
        <h4>Research failed</h4>
        <p>{props.errorText ?? fallbackError}</p>
        <div className="rd-rs-foot">
          <button
            type="button"
            className="rd-btn2"
            disabled={props.busy === true}
            onClick={props.onRetry}
          >
            Try again
          </button>
        </div>
      </div>
    );
  }
  if (info.state === "plan" || info.state === "stopped") {
    if (info.state === "plan" && info.parts.length === 0) return null;
    const allEmpty = info.parts.every((part) => part.question.trim().length === 0);
    const stoppedLine = `Stopped. ${
      props.spentAtLeast ? "at least " : ""
    }${compactCents(props.spentCents)} spent. Questions already answered won't be researched again.`;
    return (
      <div className="rd-rs" data-testid="research-plan">
        <h4>Here's the plan</h4>
        <p>
          {props.reportOverLimit === true
            ? "This model's report alone could pass your limit. Raise the limit, or pick another model."
            : info.state === "stopped"
              ? stoppedLine
              : "One helper looks into each question. Change anything before you start."}
        </p>
        {info.parts.map((part, index) => (
          <div className="rd-rs-q" key={part.id}>
            <input
              value={part.question}
              aria-label={`Question ${index + 1}`}
              readOnly={part.state === "done"}
              onChange={(event) => props.onChangeQuestion(part.id, event.target.value)}
            />
            {info.parts.length > 1 ? (
              <button
                type="button"
                className="rd-rs-x"
                aria-label={`Remove question ${index + 1}`}
                onClick={() => props.onRemovePart(part.id)}
              >
                ×
              </button>
            ) : null}
          </div>
        ))}
        {info.parts.length < RESEARCH_MAX_QUESTIONS ? (
          <button type="button" className="rd-rs-add" onClick={props.onAddPart}>
            Add a question
          </button>
        ) : null}
        <div className="rd-rs-foot">
          {pricing === "known" ? (
            <label title="Grapple checks before each call, so the total can end slightly above this.">
              Stop at
              <LimitPicker limitCents={info.limitCents} onSetLimit={props.onSetLimit} />
            </label>
          ) : pricing === "none" ? (
            <p className="rd-rs-note">
              No price is listed for this model, so research stops after 40 pages.
            </p>
          ) : (
            <span />
          )}
          <button
            type="button"
            className="rd-btn2"
            onClick={props.onCancel}
          >
            Cancel
          </button>
          <button
            type="button"
            className="rd-btn2 rd-btn2--primary"
            disabled={allEmpty || info.parts.length === 0 || props.busy === true}
            onClick={props.onStart}
          >
            Start
          </button>
        </div>
      </div>
    );
  }
  if (info.state === "running" || info.state === "writing") {
    const live = props.live;
    const pages = live?.pages ?? props.pagesRead;
    const spent = live?.spentCents ?? props.spentCents;
    const atLeast = live?.atLeast ?? props.spentAtLeast;
    const maxPages = pricing === "none" ? RESEARCH_MAX_PAGES_NO_PRICE : RESEARCH_MAX_PAGES;
    const percent =
      info.limitCents !== null && info.limitCents > 0
        ? Math.min(100, Math.max(0, (spent / info.limitCents) * 100))
        : Math.min(100, Math.max(0, (pages / maxPages) * 100));
    const nowText =
      info.limitCents !== null
        ? `${pages} pages read. ${atLeast ? "at least " : ""}${compactCents(spent)} of ${dollars(info.limitCents)}.`
        : `${pages} pages read. ${pages} of ${maxPages} pages.`;
    const finished = info.parts.filter(
      (part) => part.state === "done" || part.state === "error",
    );
    const lastFinished = finished[finished.length - 1];
    return (
      <div className="rd-rs" data-testid="research-running">
        <h4>Researching</h4>
        <p>You can open other chats. It keeps going while this tab is open.</p>
        <PartRows info={info} live={live} onOpenHelper={props.onOpenHelper} />
        <div className="rd-rs-bar">
          <i style={{ width: `${percent}%` }} />
        </div>
        <div className="rd-rs-now">
          <span>{nowText}</span>
          <span
            role="status"
            style={{
              position: "absolute",
              width: 1,
              height: 1,
              overflow: "hidden",
              clip: "rect(0 0 0 0)",
              whiteSpace: "nowrap",
            }}
          >
            {lastFinished === undefined
              ? ""
              : `${finished.length} of ${info.parts.length} questions finished.`}
          </span>
          <button
            type="button"
            className="rd-btn2"
            disabled={pages < 1 || live?.writeNow === true}
            onClick={props.onWriteNow}
          >
            Write it now
          </button>
          <button type="button" className="rd-btn2" onClick={props.onStop}>
            Stop
          </button>
        </div>
      </div>
    );
  }
  if (info.state === "done" && info.hitLimit === true) {
    const unfinishedCount = info.parts.filter((part) => part.state !== "done").length;
    return (
      <div className="rd-rs" data-testid="research-limit">
        <h4>{`Stopped at your ${info.limitCents === null ? "$1.00" : dollars(info.limitCents)} limit`}</h4>
        <p>
          {unfinishedCount === 1
            ? "The report uses what was found by then. One question wasn't finished."
            : `The report uses what was found by then. ${unfinishedCount} questions weren't finished.`}
        </p>
        <PartRows
          info={info}
          onOpenHelper={props.onOpenHelper}
          onlyUnfinished
        />
        <div className="rd-rs-foot">
          <label />
          <button
            type="button"
            className="rd-btn2"
            disabled={props.busy === true}
            onClick={props.onContinue}
          >
            Continue with $1.00 more
          </button>
        </div>
      </div>
    );
  }
  return null;
}

export function ResearchReportFooter(props: ResearchCardProps) {
  const [showHelpers, setShowHelpers] = useState(false);
  if (props.info.state !== "done") return null;
  return (
    <>
      {showHelpers ? (
        <div className="rd-rs" data-testid="research-helpers">
          <PartRows
            info={props.info}
            onOpenHelper={props.onOpenHelper}
            onlyWithThread
          />
        </div>
      ) : null}
      <div className="rd-rs-foot">
        <button type="button" className="rd-btn2" onClick={props.onSaveDocument}>
          Save as a document
        </button>
        <button
          type="button"
          className="rd-btn2"
          aria-expanded={showHelpers}
          onClick={() => setShowHelpers((value) => !value)}
        >
          {showHelpers ? "Hide helpers" : "Show helpers"}
        </button>
      </div>
    </>
  );
}
