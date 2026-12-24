import { ABOUT_FILE } from "../core/chat-file";
import { toolLabel } from "../core/tools/labels";
import type { Receipt, ReceiptStep } from "../core/types";
import type { OpenRouterModel } from "../core/openrouter-models";
import { modelDisplayLabel, useOpenRouterModelCatalog } from "./model-names";
import { NoteGlyph } from "./icons/FileIcons";
import FileKindIcon from "./pixels/FileKindIcon";
import IconV2 from "./pixels/IconV2";
import RedrawIcon from "./pixels/RedrawIcon";

const TRAJECTORY_COLOR_OVERRIDES = {
  G: "var(--px-hook-2)",
  A: "var(--px-hook-5)",
} as const;

function parseMs(startedAt?: string, finishedAt?: string): number | null {
  if (startedAt === undefined || finishedAt === undefined) return null;
  const start = Date.parse(startedAt);
  const end = Date.parse(finishedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  return end - start;
}

function modelNameFor(receipt: Receipt, catalog: OpenRouterModel[] | null): string {
  const id =
    receipt.provider === "openrouter" ? (receipt.answeredModel ?? receipt.model) : receipt.model;
  return modelDisplayLabel(receipt.provider, id, catalog);
}

function waitLabel(outcome: Extract<ReceiptStep, { kind: "wait" }>["outcome"]): string {
  if (outcome === "allowed-for-chat") return "allowed for this chat";
  return outcome;
}

function rowName(
  step: ReceiptStep,
  receipt: Receipt,
  catalog: OpenRouterModel[] | null,
): string {
  if (step.kind === "input") {
    if (step.images === 0) return "Your message";
    return `Your message, ${step.images} ${step.images === 1 ? "image" : "images"}`;
  }
  if (step.kind === "call") {
    return `Call ${step.index + 1}, ${modelNameFor(receipt, catalog)}`;
  }
  if (step.kind === "tool") {
    if (step.name === "web_search") {
      return step.path ? `search ${step.path}` : "search the web";
    }
    return step.path ? `${step.name} ${step.path}` : step.name;
  }
  return `Waited for you, ${waitLabel(step.outcome)}`;
}

function stepDuration(step: ReceiptStep): number | null {
  if (step.kind === "input") return null;
  return parseMs(step.startedAt, step.finishedAt);
}

function stepState(step: ReceiptStep): string | undefined {
  if (step.kind === "tool" && (step.state === "denied" || step.state === "error")) {
    return step.state;
  }
  if (step.kind === "wait" && step.outcome === "denied") return "denied";
  return undefined;
}

function ToolIcon({ name, path }: { name: string; path: string }) {
  if (name === "web_search") return <RedrawIcon icon="search-16" />;
  if (name === "list_files" || name === "search_files") return <IconV2 icon="view-list-16" />;
  if (path === ABOUT_FILE || path.endsWith(`/${ABOUT_FILE}`)) return <NoteGlyph />;
  return <FileKindIcon name={path || "file"} />;
}

function WaitIcon() {
  return <RedrawIcon icon="wait-16" />;
}

function StepIcon({ step }: { step: ReceiptStep }) {
  if (step.kind === "input") return <IconV2 icon="new-chat-16" />;
  if (step.kind === "call") return <IconV2 icon="model-16" />;
  if (step.kind === "tool") return <ToolIcon name={step.name} path={step.path ?? ""} />;
  return <WaitIcon />;
}

export default function Trajectory({
  receipt,
  steps,
  onOpenCall,
}: {
  receipt: Receipt;
  steps: readonly ReceiptStep[];
  onOpenCall?: (index: number) => void;
}) {
  const catalog = useOpenRouterModelCatalog();
  const totalMs = parseMs(receipt.startedAt, receipt.finishedAt);
  return (
    <section className="rd-traj-sec" aria-label="Trajectory">
      <h2 className="rd-traj-head">
        <IconV2 icon="trajectory-16" overrides={TRAJECTORY_COLOR_OVERRIDES} />
        <span>Trajectory</span>
      </h2>
      <ol className="rd-traj" aria-label="Trajectory">
        {steps.map((step, at) => {
        const name = rowName(step, receipt, catalog);
        const ms = stepDuration(step);
        const timeText =
          step.kind === "input" ? "" : ms === null ? "stopped" : `${(ms / 1000).toFixed(1)} s`;
        const share =
          ms !== null && ms > 0 && totalMs !== null && totalMs > 0
            ? Math.min(100, (ms / totalMs) * 100)
            : null;
        const state = stepState(step);
        const title =
          step.kind === "tool"
            ? toolLabel(step.name, {
                ...(step.path === undefined ? {} : { path: step.path }),
                ...(step.page === undefined ? {} : { page: step.page }),
              })
            : undefined;
        const content = (
          <>
            <span className="rd-traj-ico">
              <StepIcon step={step} />
            </span>
            <span className="rd-traj-name">{name}</span>
            <span className="rd-traj-time">{timeText}</span>
            <div className="rd-traj-bar">
              {share === null ? null : (
                <span className="rd-traj-fill" style={{ width: `${share}%` }} />
              )}
            </div>
          </>
        );
        const key = `${step.kind}-${at}`;
        return (
          <li key={key}>
            {step.kind === "call" ? (
              <button
                type="button"
                className="rd-traj-row"
                data-kind={step.kind}
                aria-label={name}
                {...(title === undefined ? {} : { title })}
                onClick={() => onOpenCall?.(step.index)}
              >
                {content}
              </button>
            ) : (
              <div
                className="rd-traj-row"
                data-kind={step.kind}
                {...(title === undefined ? {} : { title })}
                {...(state === undefined ? {} : { "data-state": state })}
              >
                {content}
                {step.kind === "tool" && step.reason ? (
                  <span className="rd-traj-reason">{step.reason}</span>
                ) : null}
              </div>
            )}
          </li>
          );
        })}
      </ol>
    </section>
  );
}
